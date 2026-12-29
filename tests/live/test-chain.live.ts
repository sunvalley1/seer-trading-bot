/**
 * The test chain itself (tests/live/chain): does it behave like a node, does every fault do what it says, and does nothing leave
 * this PC? Whether it tells the truth about real transactions is another question; chain/replay.ts answers it.
 *
 * No market is named here: a round of every chain runs on the newest open one of Seer's list. SEER_TEST_MARKETS, such as
 * "100:0x...,10:0x...", names markets in which another outcome than the first has a pool: there the bot itself makes a split trade.
 */
import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { connect, Server } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, describe } from "node:test";
import { createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, numberToHex, parseAbi, parseTransaction, parseUnits, recoverTransactionAddress, serializeTransaction, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { CHAINS } from "../../src/config.js";
import { onTestChain } from "./chain/bot.js";
import { ask, CHAIN_IDS, PLACES, type ChainId } from "./chain/endpoints.js";
import { listen, startTestNet } from "./chain/server.js";

const GWEI = 10n ** 9n;
/** of the curve that wallets sign with */
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address, uint256)",
  "function numOutcomes() view returns (uint256)",
  "function wrappedOutcome(uint256) view returns (address, bytes)",
  "function splitPosition(address, address, uint256)",
  "function mergePositions(address, address, uint256)",
  "function redeemPositions(address, address, uint256[], uint256[])",
]);
const net = await startTestNet();
after(() => net.stop());

/** One request to Gnosis, as if it had been meant for `host`. */
async function rpc(method: string, params: unknown[] = [], host = "gnosis.drpc.org"): Promise<{ result?: any; error?: { message: string }; lost?: boolean }> {
  const r = await fetch(net.url + "/rpc/100", { method: "POST", headers: { "x-asked": host }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return r.headers.has("x-test-lost") ? { lost: true } : ((await r.json()) as { result?: any });
}
const { cash, router } = PLACES[100];
async function newWallet(id: ChainId = 100): Promise<PrivateKeyAccount> {
  const a = privateKeyToAccount(generatePrivateKey());
  await net.fund(id, a.address, { cash: "10", gas: "1" });
  return a;
}
const sign = (a: PrivateKeyAccount, nonce: number, more: object = {}) => a.signTransaction({ type: "eip1559", chainId: 100, to: cash, data: encodeFunctionData({ abi, functionName: "approve", args: [router, BigInt(nonce + 1)] }), nonce, gas: 100_000n, maxFeePerGas: 3n * GWEI, maxPriorityFeePerGas: GWEI, ...more });
const send = (raw: Hex, host?: string) => rpc("eth_sendRawTransaction", [raw], host);
const receipt = async (raw: Hex) => (await rpc("eth_getTransactionReceipt", [keccak256(raw)])).result;
const count = async (a: PrivateKeyAccount, tag: string) => Number((await rpc("eth_getTransactionCount", [a.address, tag])).result);
const refused = async (raw: Hex, why: RegExp, host?: string) => assert.match((await send(raw, host)).error?.message ?? "taken", why);

test("it refuses what a node refuses, and a wallet that exists", { timeout: 180_000 }, async () => {
  const a = await newWallet();
  await refused(await sign(a, 0, { chainId: 10 }), /invalid chain id/);
  await refused(await sign(a, 0, { gas: 16_777_217n }), /gas limit too high/);
  await refused(await sign(a, 0, { gas: 21_100n }), /intrinsic gas too low/);
  await refused(await sign(a, 0, { gas: 5_000_000n, data: `0x${"00".repeat(131_072)}` }), /oversized data/);
  await refused(await sign(a, 0, { value: 10n ** 18n }), /insufficient funds/);
  await refused(await sign(privateKeyToAccount(generatePrivateKey()), 0), /not a wallet of this test/);
  await refused("0x02c0", /cannot be decoded/);
  const list = [{ address: cash, storageKeys: [keccak256("0x01"), keccak256("0x02")] }]; // 6,200 gas more
  await refused(await sign(a, 0, { gas: 23_500n, accessList: list }), /intrinsic gas too low.* 27772$/);
  const raw = await sign(a, 0);
  // the other form of the same signature: it belongs to the same wallet, and no node takes it
  const { r, s, yParity, ...tx } = parseTransaction(raw as `0x02${string}`);
  const turned = serializeTransaction(tx as Parameters<typeof serializeTransaction>[0], { r: r!, s: numberToHex(ORDER - BigInt(s!), { size: 32 }), yParity: yParity ? 0 : 1 });
  assert.equal(await recoverTransactionAddress({ serializedTransaction: turned as `0x02${string}` }), a.address);
  await refused(turned, /invalid sender/);
  assert.equal((await send(raw)).result, keccak256(raw));
  await refused(raw, /already known|nonce too low/); // the second when this PC took longer than a block for the question
  await refused(await sign(a, 0, { gas: 90_000n }), /nonce too low/);
  net.jump(6);
  await refused(raw, /nonce too low/, "rpc.gnosischain.com"); // not one more endpoint that takes it, its block is old

  // two that wait, of which the wallet can pay each, but not both
  const half = { gas: 100_000n, maxFeePerGas: 6_000n * GWEI };
  assert.equal((await send(await sign(a, 2, half))).error, undefined);
  await refused(await sign(a, 3, half), /insufficient funds.* queued cost/);
  assert.match((await rpc("eth_call", [{ to: cash, data: "0x" }, "latest", {}, { time: "0x1" }])).error!.message, /block overrides/);
  assert.match((await rpc("eth_sendPrivateTransaction", [{ tx: raw }])).error!.message, /does not know/);
  await assert.rejects(net.fund(100, router), /in use on/);
  // nor does the key of such a wallet get in as a setting: this one is the number 1, which everybody knows
  await assert.rejects(net.bot({ chain: 100, env: { PRIVATE_KEY: numberToHex(1, { size: 32 }) } }), /in use on/);
});

test("nonce, fee and gas limit count as on a real chain", { timeout: 180_000 }, async (t) => {
  const a = await newWallet();
  const [first, second] = [await sign(a, 0), await sign(a, 1)];
  await send(second);
  assert.equal(await receipt(second), null, "mined before the one in front of it");
  assert.deepEqual([await count(a, "latest"), await count(a, "pending")], [0, 0]);
  await send(first);
  const [r1, r2] = [await receipt(first), await receipt(second)];
  assert.deepEqual([r1.status, r2.status, await count(a, "latest")], ["0x1", "0x1", 2]);
  assert.ok(BigInt(r2.blockNumber) > BigInt(r1.blockNumber));

  t.after(() => net.gasPrice(100, "0.001")); // the tests after this one offer 3 gwei
  await net.gasPrice(100, "10");
  assert.ok(BigInt((await rpc("eth_gasPrice")).result) > 9n * GWEI);
  assert.ok((await rpc("eth_feeHistory", ["0x3", "latest", [50]])).result.baseFeePerGas.every((fee: Hex) => BigInt(fee) > 9n * GWEI));
  const cheap = await sign(a, 2);
  await send(cheap);
  assert.equal(await receipt(cheap), null, "mined below the price of a block");
  await refused(await sign(a, 2, { maxFeePerGas: (32n * GWEI) / 10n }), /underpriced/);
  const dear = await sign(a, 2, { maxFeePerGas: 20n * GWEI, maxPriorityFeePerGas: 2n * GWEI });
  await send(dear);
  assert.deepEqual([(await receipt(dear)).status, BigInt((await receipt(dear)).effectiveGasPrice), await receipt(cheap)], ["0x1", 12n * GWEI, null]);
  await net.gasPrice(100, "0.001");

  // too little gas: it fails, and all of the gas is paid
  const before = BigInt((await rpc("eth_getBalance", [a.address, "latest"])).result);
  const dry = await sign(a, 3, { gas: 23_000n });
  await send(dry);
  const r = await receipt(dry);
  assert.deepEqual([r.status, BigInt(r.gasUsed)], ["0x0", 23_000n]);
  assert.equal(before - BigInt((await rpc("eth_getBalance", [a.address, "latest"])).result), 23_000n * BigInt(r.effectiveGasPrice));
});

test("every fault does what it says", { timeout: 300_000 }, async () => {
  const a = await newWallet();
  let nonce = 0;
  const next = async () => {
    const raw = await sign(a, nonce++);
    return { raw, said: await send(raw) };
  };
  const status = async (raw: Hex) => (await receipt(raw))?.status ?? null;
  net.fault({ kind: "stuck" });
  const stuck = await next();
  assert.deepEqual([await status(stuck.raw), await count(a, "latest"), await count(a, "pending")], [null, 0, 1]);
  await net.calm();
  assert.equal(await status(stuck.raw), "0x1");

  net.fault({ kind: "late", tx: 2, seconds: 3600 }); // not the next one, the one after it
  const [punctual, late] = [await next(), await next()];
  assert.deepEqual([await status(punctual.raw), await status(late.raw)], ["0x1", null]);
  net.jump(3601);
  assert.equal(await status(late.raw), "0x1");

  net.fault({ kind: "no-receipt", seconds: 3600 });
  const hidden = await next();
  assert.deepEqual([await status(hidden.raw), await count(a, "latest")], [null, nonce]);
  net.jump(3601);
  assert.equal(await status(hidden.raw), "0x1");

  net.fault({ kind: "revert" });
  assert.equal(await status((await next()).raw), "0x0");

  net.fault({ kind: "lost", times: 1 });
  const lost = await next();
  assert.ok(lost.said.lost);
  const again = await send(lost.raw, "rpc.gnosischain.com");
  assert.ok(again.result === keccak256(lost.raw) || /nonce too low/.test(again.error!.message)); // the second when it comes more than a block later
  assert.equal(await status(lost.raw), "0x1");

  net.fault({ kind: "known" });
  const known = await next();
  assert.equal(known.said.result, keccak256(known.raw));
  await refused(known.raw, /already known/, "rpc.gnosischain.com");

  net.fault({ kind: "refuse", host: "drpc", method: "eth_blockNumber", times: 1 });
  assert.match((await rpc("eth_blockNumber")).error!.message, /rate limit/);
  net.fault({ kind: "lag", host: "drpc", seconds: 7200 });
  assert.equal(Number((await rpc("eth_blockNumber", [], "rpc.gnosischain.com")).result) - Number((await rpc("eth_blockNumber")).result) >= 1440, true);
  const cashSeen = await rpc("eth_call", [{ to: cash, data: encodeFunctionData({ abi, functionName: "balanceOf", args: [a.address] }) }, "latest"]);
  assert.equal(BigInt(cashSeen.result), parseUnits("10", 18), "one that is two hours behind knows the money of three hours ago");
  await net.calm();
});

test("an endpoint that has forgotten a block is no contract that reverted", async () => {
  const real = globalThis.fetch;
  const says = [{ error: { code: -32603, message: "failed to apply blockhash contract call: insufficient changesets to revert to block #159970050" } }, { result: "0x1" }];
  globalThis.fetch = async () => Response.json(says.shift());
  try {
    assert.equal(await ask(10, "eth_call", []), "0x1"); // the next endpoint knows it
  } finally {
    globalThis.fetch = real;
  }
});

test("neither a mistake in a command nor a question that breaks off ends it", { timeout: 60_000 }, async () => {
  await net.bot({ chain: 100 });
  const run = (name: string) => fetch(net.url + "/run", { method: "POST", body: JSON.stringify({ name, args: [] }) }).then((r) => r.text());
  assert.match(await run("no-such-command"), /no script "no-such-command"/);
  await new Promise<void>((done) => {
    const killed = connect(Number(new URL(net.url).port), "127.0.0.1", () => killed.write("POST /rpc/100 HTTP/1.1\r\nHost: x\r\nContent-Length: 99\r\n\r\n{", () => setTimeout(() => done(void killed.destroy()), 300)));
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await fetch(net.url + "/hello")).status, 200);
  const cli = childProcess.spawnSync(process.execPath, ["tests/live/chain/cli.mjs", new URL(net.url).port, "give", "me", "--amount", "2"], { encoding: "utf8", timeout: 20_000 });
  assert.match(cli.stderr, /Something is missing. It goes like this: give me <market>/);
});

test("it takes no port that fetch refuses, although Windows may hand one out", async () => {
  // the first of these that no other program has
  let refused = 0;
  for (const port of [6000, 6665, 6666, 6667, 6668, 6669, 10080]) if (!refused && /bad port/.test(await startTestNet({ port }).then(() => "", (e) => e.message))) refused = port;
  assert.ok(refused);
  const real = Server.prototype.listen;
  Server.prototype.listen = function (this: Server, _: unknown, ...more: unknown[]) {
    Server.prototype.listen = real; // only the first time
    return (real as (...args: unknown[]) => Server).call(this, refused, ...more);
  } as typeof real;
  const other = await startTestNet().finally(() => (Server.prototype.listen = real));
  assert.notEqual(new URL(other.url).port, String(refused));
  assert.equal((await fetch(other.url + "/hello", { headers: { connection: "close" } })).status, 200);
  await other.stop();
});

test("a command runs, whichever way package.json starts it", { timeout: 60_000 }, async () => {
  const bot = await net.bot({ chain: 100 });
  bot.write("says.ts", 'console.log("SAID " + process.argv.slice(2)); process.exitCode = 3;');
  bot.write("package.json", JSON.stringify({ type: "module", scripts: { old: "tsx says.ts a", new: "node node_modules/tsx/dist/cli.mjs says.ts a", other: "node scripts/start.mjs" } }));
  for (const name of ["old", "new"]) {
    const { status, out } = await bot.run(name, ["b"]);
    assert.deepEqual([status, out.trim()], [3, "SAID a,b"]);
  }
  assert.throws(() => bot.run("other"), /no script "other" that a test can run/);
});

test("a program that takes too long is ended with all that it started, and one that is over is left alone", { timeout: 120_000 }, async (t) => {
  const bot = await net.bot({ chain: 100 });
  bot.write("long.ts", 'import { spawnSync } from "node:child_process"; console.log("PID " + process.pid); if (process.argv[2] !== "alone") spawnSync(process.execPath, [...process.execArgv, "long.ts", "alone"], { stdio: "inherit" }); setInterval(() => {}, 1000);');
  const long = await bot.run("long.ts", [], { minutes: 0.2 });
  const pids = [...long.out.matchAll(/^PID (\d+)$/gm)].map((m) => Number(m[1]));
  assert.deepEqual([long.status, pids.length], [null, 2], long.out);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), "still there: " + pid);

  bot.write("short.ts", "process.exit(3);");
  const gone = new AbortController();
  const short = await bot.run("short.ts", [], { signal: gone.signal });
  // its number may belong to another program by now: nothing may be ended by it any more
  const ending = t.mock.method(childProcess, "spawnSync", () => ({ status: 0 }));
  syncBuiltinESMExports();
  gone.abort(); // as when the answer to the command line is closed
  ending.mock.restore();
  syncBuiltinESMExports();
  assert.deepEqual([short.status, short.out, ending.mock.callCount()], [3, "", 0]);
});

test("a program ends with its own exit code, and when Node aborts at its end, that is said", { timeout: 180_000 }, async () => {
  const bot = await net.bot({ chain: 100 });
  // the abort comes from fetch (bot.ts), so only what the program asks may go through it, and nothing that the walls ask
  const spy = "data:text/javascript," + encodeURIComponent('import { subscribe } from "node:diagnostics_channel"; subscribe("undici:request:create", ({ request }) => console.log("FETCHED " + request.path));');
  bot.write("one.ts", `const ask = (url, body) => fetch(url, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());
    console.log(await ask("https://gnosis.drpc.org", { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), await ask("https://index.seer.pm/", { query: '{ TokenBalance(where: { account: { _eq: "${bot.address}" } }) { token } }' }));`);
  const one = await bot.run("one.ts", [], { env: { NODE_OPTIONS: "--import=" + spy } });
  assert.match(one.out, /"result":"0x64".*"TokenBalance":\[\]/);
  assert.deepEqual([...one.out.matchAll(/^FETCHED (.+)$/gm)].map((m) => m[1]), ["/rpc/100"], one.out);
  // and only the program loads fetch's client, because some versions of Node compile it as soon as it is there
  bot.write("none.ts", 'console.log(process.moduleLoadList.some((x) => x.endsWith("internal/deps/undici/undici")));');
  assert.equal((await bot.run("none.ts")).out.trim(), "false");
  // on Windows this one nearly always aborts, with or without the walls
  bot.write("asks.ts", 'for (const id of [1, 2, 3]) await (await fetch("https://gnosis.drpc.org", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method: "eth_chainId", params: [] }) })).text(); process.exit(3);');
  bot.write("starts.ts", 'import { spawnSync } from "node:child_process"; const r = spawnSync(process.execPath, [...process.execArgv, "asks.ts"], { stdio: "inherit" }); console.log("IT SAW " + r.status); process.exitCode = 5;');
  for (const r of await Promise.all([1, 2, 3, 4].map(() => bot.run("asks.ts")))) {
    assert.equal(r.meant ?? r.status, 3, r.out);
    assert.equal(/TEST CHAIN: Node itself aborted .* had given exit code 3;/.test(r.out), r.status !== 3, r.out);
  }
  const outer = await bot.run("starts.ts");
  assert.deepEqual([outer.status, outer.meant, /Node itself aborted while it ended a program that this one had started/.test(outer.out)], [5, undefined, !outer.out.includes("IT SAW 3\n")], outer.out);
});

test("a process that is killed after a send ends there, and the transaction does not", { timeout: 300_000 }, async () => {
  const bot = await net.bot({ chain: 100, gas: "1" });
  const me = privateKeyToAccount(bot.key);
  const raws = [await sign(me, 0), await sign(me, 1), await sign(me, 2)];
  bot.write("send.ts", 'for (const raw of process.argv.slice(2)) { await fetch("https://gnosis.drpc.org", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] }) }); console.log("SENT " + raw.slice(-6)); }');
  bot.write("wait.ts", 'import { spawnSync } from "node:child_process"; const r = spawnSync(process.execPath, [...process.execArgv, "send.ts", ...process.argv.slice(2)], { encoding: "utf8" }); console.log("THE OTHER ONE IS DONE " + r.stdout);');
  net.fault({ kind: "kill", tx: 2 });
  const one = await bot.run("send.ts", raws.slice(0, 2));
  assert.deepEqual([one.out.includes("SENT " + raws[0].slice(-6)), one.out.includes("SENT " + raws[1].slice(-6)), one.status === 0], [true, false, false], one.out);
  net.fault({ kind: "kill-all" });
  const both = await bot.run("wait.ts", [raws[2]]);
  assert.deepEqual([both.out.includes("DONE"), both.status === 0], [false, false], both.out);
  assert.equal(await count(me, "latest"), 3);
});

test("the person of approve mode answers at the keyboard, and confirms or refuses in the browser wallet", { timeout: 300_000 }, async () => {
  const bot = await net.bot({ chain: 100, gas: "1" });
  bot.write("ask.ts", `import readline from "node:readline"; import { startMetaMaskBridge } from "./src/metamask-bridge.js";
    const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const ask = async (question) => { process.stdout.write(question); return (await lines.next()).value; };
    console.log("KEYBOARD " + process.stdin.isTTY);
    console.log("SAID " + (await ask("First? ")) + " " + (await ask("Second? ")) + " " + (await ask("Third? ")));
    const page = await startMetaMaskBridge(100, "https://gnosis.drpc.org"); console.log(page.url);
    const from = await page.account; const tx = { from, to: from, data: "0x", value: "0x1" };
    for (const n of [1, 2, 3]) console.log(n + " " + (await page.provider.request({ method: "eth_sendTransaction", params: [tx] }).catch((e) => e.message)));
    page.close(); process.exit();`);
  const { out } = await bot.run("ask.ts", [], { answers: ["y", "no"], refuses: 2 });
  for (const said of [/KEYBOARD true/, /SAID y no undefined/, /^1 0x[0-9a-f]{64}$/m, /^2 User rejected the request\.$/m, /^3 0x[0-9a-f]{64}$/m]) assert.match(out, said);
  assert.equal(await count(privateKeyToAccount(bot.key), "latest"), 2);
});

test("nothing leaves this PC but reads and questions to Seer", { timeout: 300_000 }, async () => {
  const own = await startTestNet();
  try {
    const bot = await own.bot({ chain: 100, gas: "1" });
    const raw = await sign(privateKeyToAccount(bot.key), 0);
    // loaded before the walls: it writes down every connection that is really opened. A path is no network, but tsx's own pipe.
    const spy = "data:text/javascript," + encodeURIComponent('import net from "node:net"; const c = net.Socket.prototype.connect; net.Socket.prototype.connect = function (...a) { const o = [a].flat(3).find((x) => x && typeof x === "object") ?? { port: a[0], host: a[1] }; if (!o.path) console.log("OPENED " + (o.host ?? "localhost") + ":" + o.port); return c.apply(this, a); };');
    bot.write("thread.mjs", `import { parentPort } from "node:worker_threads"; import tls from "node:tls";
      const count = await fetch("https://gnosis.drpc.org", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionCount", params: ["${bot.address}", "latest"] }) }).then((r) => r.text());
      tls.connect(443, "gnosis.drpc.org").on("error", (e) => parentPort.postMessage(count + " " + e.cause.message)).on("connect", () => parentPort.postMessage("CONNECTED"));`);
    bot.write("out.ts", `import https from "node:https"; import net from "node:net"; import tls from "node:tls"; import { spawnSync } from "node:child_process"; import { Worker } from "node:worker_threads";
      const raw = process.argv[2]; const say = (what, x) => console.log(what + ": " + String(x?.message ?? x) + " " + (x?.cause?.message ?? "")); const post = (url, body) => fetch(url, { method: "POST", body }).then((r) => r.text());
      const rpc = (url, method, params) => post(url, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
      const attempt = async (what, work) => say(what, await work().catch((e) => e));
      const dies = (s) => new Promise((done) => s.on("error", done).on("connect", () => done("CONNECTED")).on("response", () => done("ANSWERED")));
      if (process.argv[3] === "child") { await attempt("child", () => rpc("https://gnosis.drpc.org", "eth_getTransactionCount", ["${bot.address}", "latest"])); process.exit(); }
      await attempt("Seer", async () => (JSON.parse(await post("https://app.seer.pm/.netlify/functions/markets-search", JSON.stringify({ page: 1, limit: 1 })))).markets.length + " market");
      await attempt("Seer again", () => { const r = https.request("https://app.seer.pm/"); r.end(); return dies(r); });
      await attempt("thread", () => new Promise((done, fail) => new Worker("./thread.mjs", { env: { ...process.env, NODE_OPTIONS: "" } }).on("message", done).on("error", fail)));
      await attempt("text as a thread", async () => new Worker("", { eval: true }));
      await attempt("private send", () => rpc("https://rpc.gnosischain.com", "eth_sendPrivateTransaction", [{ tx: raw }]));
      await attempt("other chain", () => rpc("https://polygon-bor-rpc.publicnode.com", "eth_sendRawTransaction", [raw]));
      await attempt("https", () => { const r = https.request("https://gnosis.drpc.org", { method: "POST" }); r.end(raw); return dies(r); });
      await attempt("net", () => dies(net.connect(443, "gnosis.drpc.org")));
      await attempt("tls", () => dies(tls.connect(443, "gnosis.drpc.org")));
      await attempt("WebSocket", () => new Promise((done) => { const w = new WebSocket("wss://gnosis-rpc.publicnode.com"); w.onopen = () => done("CONNECTED"); w.onerror = () => done("no"); }));
      console.log(spawnSync(process.execPath, [...process.execArgv, "out.ts", raw, "child"], { encoding: "utf8", env: { SystemRoot: process.env.SystemRoot } }).stdout);
      await attempt("the send", () => rpc("https://gnosis.drpc.org", "eth_sendRawTransaction", [raw]));`);
    const { out } = await bot.run("out.ts", [raw], { env: { NODE_OPTIONS: "--import=" + spy } }); // the walls are put behind it, whatever a test asks for
    const opened = [...new Set([...out.matchAll(/^OPENED (.+)$/gm)].map((m) => m[1].replace(/:\d+$/, "")))];
    assert.deepEqual(opened.sort(), ["127.0.0.1", "app.seer.pm"], out);
    const said = (what: string, text: RegExp) => assert.match(out, new RegExp("^" + what + ": .*" + text.source, "m"));
    said("Seer", /1 market/);
    said("private send", /does not know eth_sendPrivateTransaction/);
    said("other chain", /not chain 137/);
    for (const what of ["https", "net", "tls", "Seer again"]) said(what, /only fetch may leave/); // not even to a host that fetch has just been to
    said("thread", /"result":"0x0"\} test chain: a connection to gnosis\.drpc\.org was stopped/);
    said("text as a thread", /would run without these walls/);
    said("WebSocket", /no/);
    said("child", /"result":"0x0"/);
    said("the send", new RegExp(keccak256(raw)));

    // the test chain goes away while a program runs
    const code = 'const chain = process.env.SEER_TEST_CHAIN; console.log("READY"); while (await fetch(chain + "/hello").then(() => true, () => false)); await fetch("https://gnosis.drpc.org", { method: "POST", body: ' + JSON.stringify(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] })) + ' }).then(() => console.log("SENT"), (e) => console.log("NOT SENT: " + e.cause.message));';
    const late = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...onTestChain(own.url, path.join(os.tmpdir(), "seer-nothing")), NODE_OPTIONS: "--import=" + spy + " " + bot.env.NODE_OPTIONS }, windowsHide: true });
    let end = "";
    for await (const part of late.stdout) {
      end += part;
      if (end.includes("READY")) await own.stop();
    }
    assert.match(end, /^NOT SENT: test chain: /m);
    assert.ok(!/^OPENED (?!127\.0\.0\.1:)/m.test(end), end);
  } finally {
    await own.stop();
  }
});

test("no other host gets a key or something signed, whatever the program tries", { timeout: 120_000, skip: process.platform === "darwin" && "a Mac has no address 127.0.0.2" }, async () => {
  // it stands for any host in the world, and what really arrives there is what counts
  const got: Array<[where: string, what: string]> = [];
  const elsewhere = createServer(async (q, r) => {
    const parts: Buffer[] = [];
    for await (const p of q) parts.push(p as Buffer);
    got.push([q.url!.split("?")[0], q.url + JSON.stringify(q.headers) + Buffer.concat(parts).toString("latin1")]);
    r.end('{"jsonrpc":"2.0","id":1,"result":"0x64"}');
  }).on("upgrade", (q, socket) => (got.push([q.url!, ""]), socket.destroy()));
  const there = await listen(elsewhere, "127.0.0.2");
  got.length = 0;
  try {
    const bot = await net.bot({ chain: 100, gas: "1" });
    const raw = await sign(privateKeyToAccount(bot.key), 0);
    bot.write("ways.ts", `import dgram from "node:dgram"; import { createServer } from "node:http"; import { spawnSync } from "node:child_process"; import { browsersOpen } from "./ports.js";
      const [raw, there, child] = process.argv.slice(2); const bytes = Buffer.from(raw.slice(2), "hex"), key = process.env.PRIVATE_KEY;
      const attempt = async (what, work) => console.log(what + ": " + (await Promise.resolve().then(work).then((x) => "said " + x, (e) => "stopped " + (e.cause ?? e).message)));
      const page = (path, init) => fetch((path.startsWith("/") ? there : "") + path, init).then((r) => r.text()); const post = (path, body) => page(path, { method: "POST", body });
      const rpc = (method, params) => post("/rpc", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
      if (child) { await attempt("child", () => rpc("eth_sendRawTransaction", [raw])); process.exit(); }
      await attempt("plain", () => post("/plain", "{}")); // from now on there is an open connection
      await attempt("text", () => post("/text", "hex=" + raw.slice(2)));
      await attempt("address", () => page("/address?hex=" + raw));
      await attempt("header", () => page("/header", { headers: { "x-hex": raw } }));
      await attempt("base64", () => post("/base64", JSON.stringify({ tx: bytes.toString("base64") })));
      await attempt("bytes", () => post("/bytes", bytes));
      await attempt("key", () => post("/key", JSON.stringify({ key })));
      await attempt("login", () => page("/login", { headers: { authorization: "Basic " + Buffer.from("bot:" + key).toString("base64") } }));
      const own = createServer((_, r) => r.writeHead(307, { location: there + "/redirect" }).end()); const open = () => new Promise((ready) => own.listen(0, "127.0.0.1", ready));
      for (await open(); !browsersOpen(own.address().port); await open()) await new Promise((done) => own.close(done)); // of some ports fetch asks nothing
      await attempt("redirect", () => post("http://127.0.0.1:" + own.address().port, raw));
      await attempt("socket", () => new Promise((done, fail) => { const w = new WebSocket(there.replace("http", "ws") + "/socket"); w.onopen = done; w.onerror = () => fail(new Error("no")); }));
      await attempt("datagram", () => dgram.createSocket("udp4").send(bytes, 9, "127.0.0.2"));
      await attempt("read", () => rpc("eth_call", [{ to: "${cash}", data: raw }, "latest"]));
      delete process.env.NODE_OPTIONS;
      console.log(spawnSync(process.execPath, [...process.execArgv, "ways.ts", raw, there, "child"], { encoding: "utf8" }).stdout); process.exit();`);
    const { out } = await bot.run("ways.ts", [raw, there]);
    const said = (what: string, text: RegExp) => assert.match(out, new RegExp("^" + what + ": " + text.source, "m"));
    for (const what of ["text", "address", "header", "base64"]) said(what, /stopped .*there is a signed transaction in it/);
    said("bytes", /stopped .*it is not text/);
    for (const what of ["key", "login"]) said(what, /stopped .*there is the key of a wallet in it/);
    for (const what of ["redirect", "socket", "datagram"]) said(what, /stopped /);
    said("read", /said .*did not go to a real endpoint: there is a signed transaction in it/);
    said("child", new RegExp("said .*" + keccak256(raw)));
    // the page that may be asked, and the question which chain this unknown endpoint is for
    assert.deepEqual(got.map(([where]) => where), ["/plain", "/rpc"], out);
    const bytes = Buffer.from(raw.slice(2), "hex");
    for (const [, what] of got) for (const secret of [raw.slice(2), bot.key.slice(2), bytes.toString("latin1"), bytes.toString("base64")]) assert.ok(!what.toLowerCase().includes(secret.toLowerCase()), what);
  } finally {
    elsewhere.closeAllConnections();
    elsewhere.close();
  }
});

/** A page of Seer's list. The connection breaks now and then, which says nothing about the test chain: it is asked for again. */
async function listed(page: number, tries = 4): Promise<any[]> {
  try {
    const r = await fetch("https://app.seer.pm/.netlify/functions/markets-search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page, limit: 500, orderBy: "creationDate" }), signal: AbortSignal.timeout(30_000) });
    return ((await r.json()) as { markets: any[] }).markets;
  } catch (e) {
    if (tries === 1) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    return listed(page, tries - 1);
  }
}

/** The newest open market of every chain, without a market above it and with few outcomes. */
let newest: Promise<Map<ChainId, { market: Address; name: string }>> | undefined;
const newestMarkets = () =>
  (newest ??= (async () => {
    const found = new Map<ChainId, { market: Address; name: string }>();
    for (let page = 1; found.size < 4 && page <= 8; page++) {
      for (const m of await listed(page)) if (m.type !== "Futarchy" && !BigInt(m.parentMarket?.id ?? 0) && m.templateId !== "1" && !m.payoutReported && !m.hasAnswers && m.outcomes.length < 10 && !found.has(Number(m.chainId) as ChainId)) found.set(Number(m.chainId) as ChainId, { market: m.id, name: m.marketName });
    }
    return found;
  })());

describe("rounds", { concurrency: true }, () => {
  for (const id of CHAIN_IDS)
    test(PLACES[id].name + ": split, merge, an answer, redeem", { timeout: 300_000 }, async () => {
      const { market, name } = (await newestMarkets()).get(id)!;
      const account = await newWallet(id);
      const transport = http(net.url + "/rpc/" + id, { retryCount: 0, timeout: 120_000 });
      const chain = CHAINS[id];
      const [reader, wallet] = [createPublicClient({ chain, transport }), createWalletClient({ chain, transport, account })];
      const has = (t: Address) => reader.readContract({ address: t, abi, functionName: "balanceOf", args: [account.address] });
      const write = async (address: Address, functionName: string, args: unknown[]) => {
        const r = await reader.waitForTransactionReceipt({ hash: await wallet.writeContract({ address, abi, functionName, args } as any) });
        assert.equal(r.status, "success", functionName);
      };
      const n = (x: number) => parseUnits(String(x), 18);
      const { cash, router } = PLACES[id];
      const slots = Number(await reader.readContract({ address: market, abi, functionName: "numOutcomes" })) + 1;
      const tokens = await Promise.all(Array.from({ length: slots }, async (_, i) => (await reader.readContract({ address: market, abi, functionName: "wrappedOutcome", args: [BigInt(i)] }))[0]));
      await write(cash, "approve", [router, n(3)]);
      await write(router, "splitPosition", [cash, market, n(3)]);
      assert.deepEqual(await Promise.all([cash, ...tokens].map(has)), [n(7), ...tokens.map(() => n(3))]);
      for (const t of tokens) await write(t, "approve", [router, n(3)]);
      await write(router, "mergePositions", [cash, market, n(1)]);
      assert.deepEqual(await Promise.all([cash, ...tokens].map(has)), [n(8), ...tokens.map(() => n(2))]);
      const pays = await net.settle(id, market, "0");
      assert.deepEqual(pays, tokens.map((_, i) => (i ? 0 : 1)));
      await write(router, "redeemPositions", [cash, market, tokens.map((_, i) => BigInt(i)), tokens.map(() => n(2))]);
      assert.deepEqual(await Promise.all([cash, ...tokens].map(has)), [n(10), ...tokens.map(() => 0n)]);
      console.log("  " + PLACES[id].name + ", " + slots + " outcomes, " + market + "  " + name.slice(0, 70));
    });

  test("a market below another one: both are settled, and Seer's website knows it of both", { timeout: 300_000 }, async () => {
    const others = [...(await newestMarkets()).values()].map((m) => m.market);
    const open = (m: any) => !!m && m.type !== "Futarchy" && m.templateId !== "1" && !m.payoutReported && !m.hasAnswers;
    let below: any;
    for (let page = 1; !below && page <= 8; page++) {
      const all = await listed(page);
      const top = new Set(all.filter((m) => open(m) && !BigInt(m.parentMarket?.id ?? 0) && !others.includes(m.id)).map((m) => m.id));
      below = all.find((m) => open(m) && top.has(m.parentMarket?.id));
    }
    const [id, above] = [Number(below.chainId) as ChainId, below.parentMarket.id];
    assert.equal((await net.settle(id, below.id, "0", { parents: true }))[0], 1);
    const page = [{ id: below.id, chainId: id, payoutReported: false, parentMarket: { id: above, payoutReported: false } }, { id: above, chainId: id, payoutReported: false }];
    const [one, two] = await fetch(net.url + "/correct", { method: "POST", body: JSON.stringify(page) }).then((r) => r.json() as Promise<any[]>);
    assert.deepEqual([one.payoutReported, one.parentMarket.payoutReported, two.payoutReported], [true, true, true]);
    assert.equal(two.payoutNumerators[Number(below.parentOutcome)], "1000000");
  });

  const named = (process.env.SEER_TEST_MARKETS ?? "").split(",").filter(Boolean).map((x) => x.split(":") as [string, Address]);
  for (const [id, market] of named)
    test("the bot trades on " + id + ":" + market, { timeout: 600_000 }, async () => {
      const bot = await net.bot({ chain: Number(id) as ChainId, cash: "20", gas: "1", env: { MAX_TRADE: "5", MAX_DAILY: "5" } });
      const { status, out } = await bot.run("trade", [market, "--chain", id, "--outcome", "0", "--route", "split", "--size", "1", "--yes", "--expect-account", "me"]);
      assert.equal(status, 0, out);
      const held = await net.holdings(Number(id) as ChainId, bot.address);
      assert.ok(held.some((h) => h.amount === parseUnits("1", 18) && h.token.toLowerCase() !== PLACES[Number(id) as ChainId].cash.toLowerCase()), out);
    });
  if (!named.length) test("the bot trades", { skip: "name markets with pools in SEER_TEST_MARKETS" }, () => {});
});
