/**
 * What the executor finds out about a trade that did not come to a clean end. The trade command of this copy sends three real
 * transactions, signed with a key that was made for this test, to a chain that exists only here (fake-mempool.ts); what becomes of
 * them, and when the PC goes off, is up to each test.
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach } from "node:test";
import { encodeAbiParameters, encodeEventTopics, isAddressEqual, parseAbi, padHex, parseEther, toFunctionSelector, zeroAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Item } from "../src/queue-file.js";
import { reasonIn } from "../src/unfinished.js";
import { codeCopy, NOTHING_SETTLED } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { FakeChain, overHttp, type FakeTx } from "./fake-mempool.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { nobodyHas } from "./gone.js";
import { inParts } from "./parts.js";

const test = inParts(6);
const KEY = generatePrivateKey(), WALLET = privateKeyToAccount(KEY).address;
const [RAIN, SNOW, SUN] = [addr(0xb1), addr(0xb2), addr(0xb3)], SDAI: Address = "0xaf204776c7245bF4147c2612BF6e5972Ee483701", USDS: Address = "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 10: { address: USDS, symbol: "sUSDS" } });
const PRICES = [0.4, 0.57];
for (const m of [RAIN, SNOW]) rpc.market(100, m), rpc.prices(100, m, PRICES);
rpc.market(10, SUN), rpc.prices(10, SUN, [0.4, 0.57]);
/** the tokens of a market here, as fake-rpc.ts numbers them: Yes, No, Invalid */
const tokens = (market: Address) => [1, 2, 3].map((i) => addr(Number(BigInt(market) % 1_000_000n) * 100 + i));
/** a market that is made from "Yes" of the first */
const POUR = addr(0xb4);
rpc.market(100, POUR, { marketName: "Will it pour?", collateralToken: tokens(RAIN)[0], parentOutcome: 0n, parentMarket: { id: RAIN, marketName: "Will it rain?", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: tokens(RAIN), conditionId: ("0x" + "0".repeat(64)) as Hex, payoutReported: false, payoutNumerators: [] } });
rpc.prices(100, POUR, PRICES);
let chain = new FakeChain(), other = new FakeChain();
const copy = codeCopy();
const closing: Array<() => Promise<void>> = [];
test.after(async () => {
  for (const close of closing) await close();
  await rpc.close();
  copy.remove();
});

copy.write(".env", "BOT_MODE=budget\nAGENTS=opus\nBANKROLL_MAX=20\nMAX_TRADE=5\nMAX_DAILY=10\nNOTIFICATIONS=off\n");
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: WALLET }));
copy.write("markets.json", JSON.stringify({ markets: [[100, RAIN], [100, SNOW], [100, POUR], [10, SUN]].map(([c, address]) => ({ ref: address, chain: c, address, kind: "market", site: "app", name: address, active: true, addedAt: "" })) }));
copy.write("src/redeem-sweep.ts", NOTHING_SETTLED);
/** the same steps as in real life, in seconds instead of minutes */
const quicker = (file: string, ...pairs: Array<[string, string]>) => {
  let text = readFileSync(path.join(copy.root, file), "utf8");
  for (const [from, to] of pairs) {
    assert.ok(text.includes(from), file + ": " + from);
    text = text.replace(from, to);
  }
  copy.write(file, text);
};
quicker("src/unfinished.ts", ["const PATIENCE_MS = 60_000;", "const PATIENCE_MS = 0;"], ["(o.patienceMs ?? 30_000)", "(o.patienceMs ?? 0)"]);
// and one thing takes longer: this process is the endpoint, and on a busy PC it does not always answer within four seconds
quicker("src/fate.ts", ["blockTag }), 4_000)", "blockTag }), 60_000)"], ["const SILENT_MS = 8_000;", "const SILENT_MS = 60_000;"]);
quicker("src/queue.ts", ["const PRICES_HOLD_MS = 10 * 60_000;", "const PRICES_HOLD_MS = 0;"]);
// AT_MONEY: a file that is there while the money for a trade is made ready, which goes on when somebody has taken it away
quicker("src/top-up.ts", ["export async function moneyFirst(item: Item, still: () => boolean): Promise<boolean> {", "$&\n  const fs = await import(\"node:fs\"), at = process.env.AT_MONEY;\n  if (at) for (fs.writeFileSync(at, \"\"); fs.existsSync(at); ) await new Promise((r) => setTimeout(r, 20));"]);
copy.write(
  "src/trade-run.ts",
  `import { createWalletClient, custom, parseAbi, toFunctionSelector } from "viem";
import { readFileSync } from "node:fs";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { getPublicClient, getWalletClient } from "./clients.js";
import { CHAINS } from "./config.js";
import { recordSpend } from "./limits.js";
import { ROOT } from "./paths.js";
import { startRunLog } from "./runlog.js";
import { notePlan } from "./steps.js";
import { PATIENCE, PATIENCE_IN_A_WALLET, sendAndWait } from "./tx.js";
for (const p of [...Object.values(PATIENCE), PATIENCE_IN_A_WALLET]) Object.assign(p, { poll: 0.2, soon: 1, end: Number(process.env.END ?? 3) });
startRunLog("trade");
// ENDS_WITH: by their sizes, the trades that end before their first step, each with a text and an exit code. WINDOWS: Windows ends it at the very last moment, with a code of its own
const ends = JSON.parse(process.env.ENDS_WITH ?? "{}")[process.argv[process.argv.indexOf("--size") + 1]];
if (ends) {
  const [text, code] = ends;
  console.error("\\nThe market was read.");
  console.error("");
  console.error(text);
  process.exit(code);
}
if (process.env.WINDOWS) process.on("exit", () => process.reallyExit(Number(process.env.WINDOWS)));
const [market, , chain] = process.argv.slice(2), id = Number(chain);
const abi = parseAbi(["function approve(address, uint256) returns (bool)", "function splitPosition(uint256) returns (bool)", "function sell(uint256) returns (bool)"]);
const call = (label, functionName, args) => ({ label, address: market, abi, functionName, args });
const leave = process.env.LEAVE_FIRST ? [call("approve No", "approve", [market, 3n])] : []; // most trades need leave to sell what they have just made
const calls = [call("approve the money", "approve", [market, 2n]), call("split 2 sDAI into complete sets", "splitPosition", [2n]), ...leave, call("sell No", "sell", [2n])];
notePlan(calls.map((c) => ({ label: c.label, to: c.address, does: toFunctionSelector(abi.find((f) => f.name === c.functionName)) })));
recordSpend({ chain: id, market, route: "split", size: 2, usd: 2 });
// in approve mode a person confirms in a wallet that has the key: NO_AT is the question that they say no to, GONE_AT the one at which the PC goes off
let asked = 0;
const theirs = () => {
  const me = privateKeyToAccount(readFileSync(process.env.THEIR_WALLET, "utf8")), node = getPublicClient(id);
  return createWalletClient({ account: me.address, chain: CHAINS[id], transport: custom({ request: async ({ method, params }) => {
    if (method !== "eth_sendTransaction") return node.request({ method, params });
    if (++asked === Number(process.env.NO_AT)) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    if (asked === Number(process.env.GONE_AT)) for (const pid of [Number(readFileSync(path.join(ROOT, "agents/opus/.queue/execute.lock"), "utf8").split(" ")[0]), process.pid]) process.kill(pid);
    const [{ to, data, gas }] = params, nonce = await node.getTransactionCount({ address: me.address, blockTag: "pending" });
    return node.sendRawTransaction({ serializedTransaction: await me.signTransaction({ to, data, gas: BigInt(gas), nonce, chainId: id, type: "eip1559", maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_000_000n }) });
  } }) });
};
const wallet = process.env.THEIR_WALLET ? theirs() : getWalletClient(id);
for (const c of calls) await sendAndWait(wallet, getPublicClient(id), id, c, c.label, console.log);
`,
);

// the end of a position goes in rounds, and only the round that begins is planned; what has settled is collected in one step
for (const [command, rounds] of [["unwind", ["sell Yes", "sell No"]], ["redeem", ["collect 2 sDAI"]]] as const)
  copy.write(
    "src/" + command + ".ts",
    `import { parseAbi, toFunctionSelector } from "viem";
import { getPublicClient, getWalletClient } from "./clients.js";
import { startRunLog } from "./runlog.js";
import { notePlan } from "./steps.js";
import { PATIENCE, sendAndWait } from "./tx.js";
for (const p of Object.values(PATIENCE)) Object.assign(p, { poll: 0.2, soon: 1, end: 3 });
startRunLog("${command}");
const [market, , chain] = process.argv.slice(2), id = Number(chain), abi = parseAbi(["function sell(uint256) returns (bool)"]);
for (const label of process.env.NOTHING_LEFT ? [] : ${JSON.stringify(rounds)}) {
  notePlan([{ label, to: market, does: toFunctionSelector(abi[0]) }]);
  await sendAndWait(getWalletClient(id), getPublicClient(id), id, { address: market, abi, functionName: "sell", args: [2n] }, label, console.log);
}
`,
  );

const queueFile = (name: string) => path.join(copy.root, "agents", "opus", ".queue", name);
const lines = (name: string) => (existsSync(queueFile(name)) ? readFileSync(queueFile(name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
/** The dollars of the trades. What the network took has lines of its own: clearedUp() looks at them. */
const spent = () => { const all = lines("spend.jsonl").filter((s) => !s.fee), undone = all.map((s) => s.undoes).filter(Boolean); return all.filter((s) => !undone.includes(s.id)).reduce((a, s) => a + s.usd, 0); };
const item = (id: string, market: Address, chain = 100): Item => ({ id, createdAt: new Date().toISOString(), agent: "opus", wallet: WALLET, chain, market, outcome: 0, route: "split", size: "2", allowAdd: true, reasons: ["--own", "0=0.9,1=0.08", "--bankroll", "20"] });
const put = (...items: Item[]) => copy.write("agents/opus/.queue/pending.jsonl", items.map((i) => JSON.stringify(i) + "\n").join(""));
const stepFiles = () => (existsSync(queueFile("steps")) ? readdirSync(queueFile("steps")).map((f) => path.join(queueFile("steps"), f)) : []);
let env: Record<string, string>, down: { is: boolean };
const queueCommand = async (args: string[], env: Record<string, string>, before?: string) => {
  const r = await copy.start("queue", [...args, "--agent", "opus"], env, before);
  nobodyHas([queueFile("execute.lock"), ...stepFiles()]);
  return r;
};
const run = (args: string[], more: Record<string, string> = {}) => queueCommand(args, { ...env, PRIVATE_KEY: KEY, LIQUIDITY_SIGNER: "key", SEER_BOT_HOME: path.join(copy.root, "home"), ...more });
const execute = (...args: string[]) => run(["execute", "--yes", ...(args.length ? args : ["--chain", "100"])]);
copy.write("their-wallet", KEY); // a key in a variable never gets as far as the trade: the bot leaves those out for its programs
/** `npm run approve` for one agent: a person at the keyboard types `types` to every question, and confirms in a wallet of their own. */
const approve = (types: string, wallet: Record<string, string> = {}, more: string[] = [], who = "keyboard.ts") =>
  queueCommand(["execute", "--yes", "--approve", "--chain", "100", ...more], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, THEIR_WALLET: path.join(copy.root, "their-wallet"), TYPED: types, SEER_BOT_HOME: path.join(copy.root, "home"), ...wallet }, who);
/** `npm run approve` itself, for when no trade waits: with one it wants a wallet in a browser. Whoever sits at its keyboard sits at that of the commands that it starts. */
const approveItself = () => copy.start("approve", ["--agent", "opus"], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, SEER_BOT_HOME: path.join(copy.root, "home"), BRIDGE_NO_BROWSER: "1", NODE_OPTIONS: "--import " + new URL("keyboard.ts", import.meta.url).href });
const lastLine = (out: string) => out.trim().split(/\r?\n/).at(-1)!;
copy.write("src/next-pass.ts", 'import { forNextPass } from "./half-done.js";\nconsole.log(JSON.stringify(await forNextPass(process.argv[2] as never, "opus", 100)));\n');
/** What the AI of the next pass is told about the trades before it. */
const toldNext = async (): Promise<string[]> => {
  const r = await copy.start("next-pass", [WALLET], env);
  return JSON.parse(r.out.trim().split("\n").at(-1) || JSON.stringify([r.err]));
};

/** What Windows was asked to show a person, who has no window of the bot open, since the last time. */
copy.write("scripts/notify.ps1", "param([string]$Title, [string]$Message)\nAdd-Content -LiteralPath (Join-Path $PSScriptRoot 'shown.txt') -Encoding UTF8 -Value ($Title + ': ' + $Message)\n");
const shownToAPerson = (): string[] => {
  const file = path.join(copy.root, "scripts", "shown.txt");
  const all = existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/) : [];
  rmSync(file, { force: true });
  return all;
};

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const transfer = (token: Address, from: Address, to: Address, amount: string) => ({ address: token, topics: encodeEventTopics({ abi: transferAbi, eventName: "Transfer", args: { from, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [parseEther(amount)]) });
/** What each of the three steps moves, once it is mined. */
function moves(tx: FakeTx): void {
  const market = tx.to, [yes, no, invalid] = tokens(market), does = tx.input.slice(0, 10);
  const above = isAddressEqual(market, POUR) ? tokens(RAIN).slice(1) : [];
  if (does === toFunctionSelector("splitPosition(uint256)")) tx.logs = [transfer(SDAI, WALLET, market, "2"), ...[...above, yes, no, invalid].map((t) => transfer(t, zeroAddress, WALLET, "2"))];
  if (does === toFunctionSelector("sell(uint256)")) tx.logs = [transfer(no, WALLET, market, "2"), transfer(SDAI, market, WALLET, "0.8")];
}
/** The programs that carry out a trade just now. */
const trading = (): number[] => stepFiles().flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l).run?.pid).filter(Boolean));
/** The PC goes off: the executor and the trade it has started end between two steps. `tradeOnly`: something ends the trade's program and no other. */
function powerCut(tradeOnly = false): void {
  const executor = Number(readFileSync(queueFile("execute.lock"), "utf8").split(" ")[0]), its = trading();
  for (const pid of new Set(tradeOnly ? its : [executor, ...its])) try { process.kill(pid); } catch { /* gone */ }
}
/** Afterwards nothing may be left that a next run would have to clear up. */
/** Nothing is left to look up, and what the network took for each transaction is written down once, whoever saw first that it was mined. */
const clearedUp = () => {
  assert.deepEqual(stepFiles(), []);
  assert.deepEqual(lines("spend.jsonl").flatMap((l) => l.fee ?? []).sort(), chain.txs.filter((t) => t.from === WALLET && t.block !== undefined).map((t) => t.hash).sort());
};
/** What the chain does with the nth transaction that it is given; those that are not named are mined. */
function fate(what: Record<number, "keep" | "revert" | "lose" | "mine, and the PC goes off" | "the PC goes off, and it waits" | "mine, and the trade is ended">): void {
  chain.fate = (tx, nth) => {
    moves(tx);
    const f = what[nth];
    if (f === "mine, and the PC goes off" || f === "the PC goes off, and it waits") powerCut();
    if (f === "mine, and the trade is ended") powerCut(true);
    return f?.startsWith("mine, ") || !f ? "mine" : f === "the PC goes off, and it waits" ? "keep" : (f as "keep" | "revert" | "lose");
  };
}

beforeEach(async () => {
  for (const f of ["pending.jsonl", "executed.jsonl", "spend.jsonl", "execute.lock"]) rmSync(queueFile(f), { force: true });
  rmSync(queueFile("steps"), { recursive: true, force: true });
  rmSync(path.join(copy.root, "home"), { recursive: true, force: true }); // the wallet has a record of its day, too
  [chain, other] = [new FakeChain(), new FakeChain()];
  fate({});
  other.fate = (tx) => (moves(tx), "mine");
  const works = Object.fromEntries(["approve(address,uint256)", "splitPosition(uint256)", "sell(uint256)"].map((f) => [toFunctionSelector(f), `0x${"1".padStart(64, "0")}`])) as Record<Hex, Hex>;
  const one = await overHttp(chain, 100, rpc.env, works), two = await overHttp(other, 10, one.env, works);
  [env, down] = [two.env, one.down];
  closing.push(one.close, two.close);
  rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "10" } });
  rpc.wallet(10, WALLET, { coin: "1", tokens: { [USDS]: "10" } });
});
const slow = { timeout: 900_000 };

test("a trade that goes through is done, counts once, and leaves nothing to clear up", slow, async () => {
  put(item("one", RAIN));
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual([chain.mined().length, lines("pending.jsonl"), lines("executed.jsonl").map((e) => [e.id, e.status, e.reason]), spent()], [3, [], [["one", "done", undefined]], 2]);
  clearedUp();
});

test("the PC goes off before any money has moved: the next run sees that on the chain and makes the trade, once", slow, async () => {
  put(item("one", RAIN));
  fate({ 1: "mine, and the PC goes off" });
  await execute();
  assert.deepEqual([chain.mined().length, lines("pending.jsonl").map((e) => !!e.startedAt), spent()], [1, [true], 2], "only the permission went through, and nobody could write anything down");
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^ {2}waits {4}one {2}nothing of it was sent before it was cut off, so it waits again like any other\r?$/m);
  assert.deepEqual([lines("executed.jsonl").map((e) => [e.id, e.status]), spent()], [[["one", "done"]], 2], "the dollars of the first try are taken back");
  assert.equal(chain.mined().filter((t) => t.input.startsWith(toFunctionSelector("splitPosition(uint256)"))).length, 1);
  clearedUp();
});

test("the PC goes off in the middle: the next run says which part went through and what the wallet holds, and sends nothing of it again", slow, async () => {
  put(item("one", RAIN), item("two", SNOW));
  fate({ 2: "mine, and the PC goes off" });
  await execute();
  assert.deepEqual([chain.mined().length, lines("executed.jsonl")], [2, []]);
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const [one, two] = lines("executed.jsonl");
  assert.deepEqual([one.id, one.status, two.id, two.status], ["one", "partial", "two", "done"]);
  assert.equal(one.reason, 'only a part of it went through. Done: split 2 sDAI into complete sets. Not done: sell No: not begun. The wallet now holds 2 "Yes", 2 "No" and 2 Invalid from it. Why it stopped: the PC went off, or its program was ended');
  assert.deepEqual([one.rest, one.left.map((h: any) => [h.token, h.name, h.amount]), one.about, one.steps[0].hashes], [["sell No"], tokens(RAIN).map((t, i) => [t, ['"Yes"', '"No"', "Invalid"][i], "2"]), "Will it rain?", [chain.txs[1].hash]]);
  assert.deepEqual([chain.mined().filter((t) => t.to.toLowerCase() === RAIN.toLowerCase()).length, spent()], [2, 4], "nothing of the first is sent again, and both count");
  assert.match(r.out, new RegExp("^ {2}to end it {2}npm run unwind -- " + RAIN + " --chain 100 --expect-account " + WALLET + " --agent opus --yes\\r?$", "m"));
  clearedUp();
});

test("the PC goes off at the last step, which goes through: the next run finds that it was done", slow, async () => {
  put(item("one", RAIN));
  fate({ 3: "mine, and the PC goes off" });
  await execute();
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual([chain.txs.length, lines("executed.jsonl").map((e) => [e.id, e.status, e.reason]), spent()], [3, [["one", "done", "it went through, although its command did not come to its end"]], 2]);
  clearedUp();
});

test("a transaction that is stuck: nothing is sent behind it, the other chain goes on, the last line and the exit code say it, and later it is known what became of it", slow, async () => {
  put(item("one", RAIN), item("two", SNOW), item("three", SUN, 10));
  // it is stuck for good, whatever is offered for it
  chain.fate = (tx, nth) => (moves(tx), nth === 1 ? "mine" : "keep");
  const r = await execute("--max", "25");
  assert.equal(r.status, 3, r.out + r.err);
  assert.deepEqual([lines("pending.jsonl").map((e) => [e.id, e.startedAt]), lines("executed.jsonl").map((e) => [e.id, e.status])], [[["two", undefined]], [["one", "unverified"], ["three", "done"]]]);
  assert.match(lines("executed.jsonl")[0].reason, /^nobody can say yet whether it goes through\. Not done: split 2 sDAI into complete sets: it was sent \(0x[0-9a-f]{64}\) and may still happen; sell No: not begun\. It is not sent again$/);
  assert.match(r.err, /^STUCK {4}A transaction of this wallet is still waiting on Gnosis, and everything new would have to wait behind it\. If it does not go through by itself, clear the way: npm run unstick -- --chain 100 --expect-account 0x\S+ --agent opus --dry-run\r?$/m);
  assert.match(lastLine(r.out), /^NOT ALL {2}Nothing more was sent on Gnosis, and what is queued there stays queued\. A transaction of this wallet is still waiting on Gnosis/);
  assert.equal(new Set(chain.waiting(WALLET).map((t) => t.nonce)).size, 1);
  assert.equal(spent(), 4, "it may still happen, so it counts");
  // the person looks, and finds the agent with the command that helps
  const status = await copy.start("status", [], { ...fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } }).env, ...env });
  assert.match(status.out, /^STUCK {4}A transaction of this wallet is still waiting on Gnosis, and everything new would have to wait behind it\. If it does not go through by itself, clear the way: npm run unstick -- --chain 100 --expect-account 0x\S+ --agent opus --dry-run\r?$/m, status.out + status.err);
  assert.equal(status.out.match(/^STUCK/gm)!.length, 1, "nothing waits on the other chain");
  // the wallet shows nothing of it, so an AI that is not told would decide the same once more
  const [point, ...others] = await toldNext();
  assert.deepEqual(others, []);
  assert.match(point, new RegExp("^- \\*\\*NOT OVER YET: queue nothing in this market in this pass\\.\\*\\* A trade that was sent for you before \\(split outcome 0, size 2\\) in \"Will it rain\\?\" \\(`" + RAIN + "`\\) at \\S+Z has not come to its end\\. Not done: split 2 sDAI into complete sets \\(it was sent \\(0x[0-9a-f]{64}\\) and may still happen\\) and sell No\\. .* Nothing new can be sent from it on Gnosis before this is over"));

  // it is still waiting: the next run asks again, and sends nothing
  const again = await execute();
  assert.deepEqual([again.status, lines("executed.jsonl").length, lines("pending.jsonl").length], [3, 2, 1], again.out + again.err);

  chain.mine(chain.waiting(WALLET).at(-1)!);
  const later = await execute();
  assert.equal(later.status, 3, "the trade of SNOW gets stuck in its turn: " + later.out + later.err);
  const record = lines("executed.jsonl").filter((e) => e.id === "one");
  assert.deepEqual(record.map((e) => e.status), ["unverified", "partial"], "a line of its own says what the chain says now");
  assert.ok(record[1].askedAt && record[1].steps.every((s: any) => s.is) && !record[1].spends);
  assert.deepEqual(await toldNext(), [], "of the trade of SNOW only a permission waits, and that is none");
  assert.match(record[1].reason, /^only a part of it went through\. Done: split 2 sDAI into complete sets\. Not done: sell No: not begun\. The wallet now holds 2 "Yes", 2 "No" and 2 Invalid from it\. Why it stopped: one of its transactions was not confirmed in time$/);
});

test("a transaction that every endpoint has lost keeps nothing waiting: the next trade takes its number, and then it can never happen", slow, async () => {
  put(item("one", RAIN));
  chain.fate = (tx, nth) => (moves(tx), nth === 1 ? "mine" : "lose");
  const r = await execute();
  assert.deepEqual([r.status, lines("executed.jsonl").map((e) => e.status), spent()], [0, ["unverified"], 2], r.out + r.err);
  assert.deepEqual(await toldNext(), [], "an AI that was told to wait for it would wait for days");
  fate({});
  put(item("two", SNOW));
  assert.equal((await execute()).status, 0);
  assert.equal((await run(["check"])).status, 0);
  assert.deepEqual([lines("executed.jsonl").map((e) => [e.id, e.status]), spent()], [[["one", "unverified"], ["two", "done"], ["one", "failed"]], 2]);
  assert.deepEqual([chain.mined().length, new Set(chain.mined().map((t) => t.nonce)).size], [4, 4]);
});

test("the last step is mined only after its trade was given up: whoever looks then is not told of half a trade", slow, async () => {
  put(item("one", RAIN));
  chain.fate = (tx, nth) => (moves(tx), nth < 3 ? "mine" : "keep");
  await run(["execute", "--yes", "--chain", "100"], { NOTIFICATIONS: "on" });
  // nobody decides about the part that is there before the rest is over, and until then nothing is sent on this chain: that has to be heard
  if (process.platform === "win32")
    assert.deepEqual(shownToAPerson(), ["Seer bot: a transaction of Opus is not through yet: Will it rain? on Gnosis: it was sent, and the network has not taken it so far. As long as it waits nothing more is sent there. npm run status says how it stands and what you can do."]);
  const [yes, no, invalid] = tokens(RAIN), status = () => copy.start("status", [], { ...fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } }).env, ...env });
  rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "8", [yes]: "2", [no]: "2", [invalid]: "2" } });
  const waiting = await status();
  assert.match(waiting.out, /^HALF {5}A trade in "Will it rain\?" on Gnosis stopped in the middle/m, waiting.out + waiting.err);
  assert.match(waiting.out, /^ {9}not done {4}sell No \(it was sent \(0x[0-9a-f]{64}\) and may still happen\)\r?$/m);
  const next = await toldNext();
  assert.equal(next.length, 1);
  assert.match(next[0], /^- \*\*NOT OVER YET: .* has not come to its end\. Done: split 2 sDAI into complete sets\. Not done: sell No \(it was sent /, "to end it, or to go on with it, would be decided too early");
  // whoever asks for it by hand hears what holds up everything else
  const asked = await run(["check"]);
  assert.equal(asked.status, 3, asked.out + asked.err);
  assert.match(asked.err, /^STUCK {4}A transaction of this wallet is still waiting on Gnosis, and everything new would have to wait behind it\. .*: npm run unstick -- /m);
  chain.mine(chain.waiting(WALLET).at(-1)!);
  rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "8.8", [yes]: "2", [invalid]: "2" } });
  const later = await status();
  assert.doesNotMatch(later.out, /^(HALF|STUCK)/m, later.out + later.err);
  assert.deepEqual(await toldNext(), []);
  assert.deepEqual(lines("executed.jsonl").map((e) => e.status), ["partial"], "whoever only looks writes nothing");
  // the scheduled run asks this when it has nothing else to do (cycle.ts)
  const r = await run(["check"]);
  assert.deepEqual([r.status, lines("executed.jsonl").map((e) => e.status)], [0, ["partial", "done"]], r.out + r.err);
  const nothingNew = await run(["check"]);
  assert.deepEqual([nothingNew.status, lastLine(nothingNew.out)], [0, "There is nothing new about earlier trades. To see all of them: npm run queue -- list"], nothingNew.out + nothingNew.err);
});

test("one that was cancelled later never happened, and what it would have spent is taken back", slow, async () => {
  put(item("one", RAIN));
  chain.fate = (tx, nth) => (moves(tx), nth === 1 ? "mine" : "keep");
  // nothing is queued behind it, and that it waits is said all the same: by this run, and by one that finds nothing to do
  const first = await execute();
  const nothingNew = await run(["execute", "--yes", "--chain", "100"], { NO_INDEX: "1" });
  assert.match(nothingNew.out, /^NOT ALL {2}Some things could not be done just now: reading what there is to collect on Gnosis\. The next run tries again\.\r?$/m);
  for (const r of [first, nothingNew]) {
    assert.equal(r.status, 3, r.out + r.err);
    assert.match(lastLine(r.out), /^NOT ALL {2}A transaction of this wallet is still waiting on Gnosis, and everything new would have to wait behind it\. .*: npm run unstick -- --chain 100 --expect-account 0x\w+ --agent opus --dry-run$/, "a command ends its line: whoever copies it takes nothing else along");
  }
  assert.deepEqual([lines("executed.jsonl").map((e) => e.status), spent()], [["unverified"], 2]);
  chain.mine(chain.other(WALLET, chain.count(WALLET)));
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual([lines("executed.jsonl").map((e) => e.status), spent()], [["unverified", "failed"], 0]);
  assert.match(lines("executed.jsonl")[1].reason, /^nothing of it went through: split 2 sDAI into complete sets: another transaction of the wallet took its place, or it was cancelled$/);
});

test("a trade whose first step the chain refuses has failed: it says why in a sentence, and nothing was spent", slow, async () => {
  put(item("one", RAIN));
  fate({ 2: "revert" });
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const [e] = lines("executed.jsonl");
  assert.deepEqual([e.status, e.exitCode, spent(), e.steps.map((s: any) => [s.label, s.is, s.hashes])], ["failed", 1, 0, [["split 2 sDAI into complete sets", "failed", [chain.txs[1].hash]]]]);
  assert.equal(e.reason, '"split 2 sDAI into complete sets" did not go through. Transaction ' + chain.txs[1].hash + " reverted.");
  assert.doesNotMatch(r.out + r.err, /\n\s+(\| +)?at .*\.ts:\d+/, "no places in the program: a person reads this");
  clearedUp();
});

test("a trade that the chain stops in the middle is half done, not failed", slow, async () => {
  put(item("one", RAIN));
  fate({ 3: "revert" });
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const [e] = lines("executed.jsonl");
  assert.deepEqual([e.status, e.rest, spent()], ["partial", ["sell No"], 2]);
  assert.match(e.reason, /Not done: sell No: the chain refused it\. The wallet now holds 2 "Yes", 2 "No" and 2 Invalid from it$/);
});

test("a trade below another market stops in the middle: the record names what is left of both markets", slow, async () => {
  put(item("one", POUR));
  fate({ 3: "revert" });
  const r = await execute(), [e] = lines("executed.jsonl");
  assert.deepEqual([r.status, e.status, e.about], [0, "partial", "Will it pour?"], r.out + r.err);
  assert.match(e.reason, /The wallet now holds 2 "Yes", 2 "No", 2 Invalid, 2 "No" of the market above and 2 Invalid of the market above from it$/);
  assert.deepEqual(e.left.map((h: any) => h.token), [...tokens(POUR), ...tokens(RAIN).slice(1)]);
});

/** Two files as anybody can write them into the folder: a command that was cut off before its first step, and a trade that was cut off before it signed one. Both say that this spending never happened. */
function comesToNothing(id: string): void {
  const at = new Date().toISOString(), label = "split 2 sDAI into complete sets";
  copy.write("agents/opus/.queue/steps/made-up.jsonl", [{ run: { pid: 999_999, at, kind: "trade", args: [RAIN] } }, { spend: id }].map((l) => JSON.stringify(l) + "\n").join(""));
  appendFileSync(queueFile("executed.jsonl"), JSON.stringify({ ...item("made-up", RAIN), startedAt: at, executedAt: at, status: "unverified", rest: [label], spends: [id], steps: [{ label, to: RAIN, does: toFunctionSelector("splitPosition(uint256)"), at, nonce: 0, hashes: [] }] }) + "\n");
}

test("once money has left for a trade no file in the folder gives its dollars back to the day, also when the trade was cut off", slow, async () => {
  put(item("one", RAIN), item("two", SNOW));
  fate({ 5: "mine, and the PC goes off" });
  await execute();
  assert.equal((await execute()).status, 0);
  assert.deepEqual([lines("executed.jsonl").map((e) => [e.id, e.status]), spent()], [[["one", "done"], ["two", "partial"]], 4]);
  for (const { id } of lines("spend.jsonl").filter((l) => l.usd === 2)) {
    comesToNothing(id);
    const r = await execute();
    assert.deepEqual([r.status, stepFiles(), lines("executed.jsonl").at(-1).status, spent()], [0, [], "failed", 4], r.out + r.err);
  }
});

test("something ends the program of a trade in its middle: the record says that, however ordinary its exit code looks", slow, async () => {
  put(item("one", RAIN));
  fate({ 2: "mine, and the trade is ended" });
  const r = await execute(), [e] = lines("executed.jsonl");
  assert.deepEqual([e?.status, e?.rest], ["partial", ["sell No"]], r.out + r.err);
  assert.match(e.stopped, /^something ended it from outside \(exit code (1|null)\)$/); // 1 is what Windows says of a program that was ended
});

test("something ends the program of a trade, or of a collection, after its last step: whoever reads along is told that all of it went through", slow, async () => {
  const whole = /^ {2}It did not come to its end\. Asking the chain what became of each step \.\.\.\r?\n {2}DONE {5}It went through, although its command did not come to its end\.\r?$/m;
  put(item("one", RAIN));
  fate({ 3: "mine, and the trade is ended" });
  const r = await execute();
  assert.deepEqual([r.status, lines("executed.jsonl").map((e) => e.status)], [0, ["done"]], r.out + r.err);
  assert.match(r.out, whole);
  fate({ [chain.txs.length + 1]: "mine, and the trade is ended" });
  const own = await run(["redeem", "--yes", "--chain", "100"], { COLLECT: RAIN });
  assert.deepEqual([own.status, lines("executed.jsonl").map((e) => e.status)], [0, ["done", "done"]], own.out + own.err);
  assert.match(own.out, whole);
  clearedUp();
});

test("a trade that somebody has typed is still being sent: the executor starts nothing beside it, and afterwards goes on as usual", slow, async () => {
  put(item("two", SNOW));
  let waits = true, sent = () => {};
  const second = new Promise<void>((r) => (sent = r));
  chain.fate = (tx, nth) => (moves(tx), nth === 2 && sent(), nth > 1 && waits ? "keep" : "mine");
  const typed = copy.start("trade-run", [RAIN, "--chain", "100", "--size", "2", "--agent", "opus", "--yes"], { ...env, PRIVATE_KEY: KEY, LIQUIDITY_SIGNER: "key", SEER_BOT_HOME: path.join(copy.root, "home"), END: "240" });
  await Promise.race([second, typed]);
  const [its] = trading(), beside = await execute();
  assert.equal(beside.status, 4, beside.out + beside.err);
  assert.match(beside.err, new RegExp("^BUSY {5}An earlier trade of this wallet is still being sent \\(PID " + its + "\\)\\. Nothing is started beside it\\. What is queued stays queued\\.\\r?$", "m"));
  assert.deepEqual([new Set(chain.waiting(WALLET).map((t) => t.nonce)).size, chain.mined().length, lines("executed.jsonl"), lines("pending.jsonl").map((e) => [e.id, e.startedAt])], [1, 1, [], [["two", undefined]]]);
  waits = false;
  chain.mine(chain.waiting(WALLET).at(-1)!);
  const own = await typed;
  assert.deepEqual([own.status, chain.mined().length], [0, 3], own.out + own.err);
  const later = await execute();
  assert.equal(later.status, 0, later.out + later.err);
  assert.deepEqual([lines("executed.jsonl").map((e) => [e.id, e.status]), chain.mined().length, spent()], [[["two", "done"]], 6, 4]);
  clearedUp();
});

test("a trade that slept through hours with its PC goes on just when a later run looks back at it: that run leaves it alone", slow, async () => {
  const at = new Date(Date.now() - 5 * 3600_000).toISOString(), one = { ...item("one", RAIN), startedAt: at }, name = "agents/opus/.queue/steps/one-" + at.replace(/[:.]/g, "-") + ".jsonl", file = path.join(copy.root, name);
  put(one);
  // as its program had left it: it was waiting for a permission, and a sale was still to come. It is this one, so it is there
  const step = (n: number, label: string, does: string, more = {}) => ({ step: n, at, label, to: RAIN, does: toFunctionSelector(does), nonce: 7 + n, chain: 100, wallet: WALLET, ...more });
  const plan = [["split 2 sDAI into complete sets", "splitPosition(uint256)"], ["approve No", "approve(address,uint256)"], ["sell No", "sell(uint256)"]] as const, its = plan.map(([label, does]) => ({ label, to: RAIN, does: toFunctionSelector(does) }));
  const write = (...all: object[]) => all.map((l) => JSON.stringify(l) + "\n").join("");
  const moved = Object.fromEntries(tokens(RAIN).map((t) => [t.toLowerCase(), "2000000000000000000"]));
  copy.write(name, write({ run: { at, kind: "trade", item: one, chain: 100, wallet: WALLET } }, { run: { pid: process.pid, up: true } }, { plan: its }, step(0, plan[0][0], plan[0][1]), { step: 0, hash: "0x" + "a1".repeat(32) }, { step: 0, is: "done", changes: moved }, step(1, plan[1][0], plan[1][1]), { step: 1, hash: "0x" + "a2".repeat(32) }));
  utimesSync(file, new Date(at), new Date(at));
  // the later run asks the chain about the permission, and in this moment the program comes to itself and begins with the sale
  const count = chain.count;
  let slept = true;
  chain.count = (...a) => {
    if (slept) appendFileSync(file, write({ step: 1, is: "done", changes: {} }, step(2, plan[2][0], plan[2][1])));
    slept = false;
    return count(...a);
  };
  const r = await execute();
  assert.equal(slept, false, "it was asked");
  assert.deepEqual([r.status, lines("executed.jsonl"), lines("pending.jsonl").map((e) => e.id), existsSync(file)], [4, [], ["one"], true], r.out + r.err);
  assert.match(r.err, new RegExp("^BUSY {5}An earlier trade of this wallet is still being sent \\(PID " + process.pid + "\\)\\. ", "m"));
});

test("a run that came while the PC of a trade slept has written down what became of it: the one that comes to itself does not write it down once more", slow, async () => {
  put(item("one", RAIN));
  const theirs = { ...item("one", RAIN), executedAt: new Date().toISOString(), status: "partial", steps: [{ label: "split 2 sDAI into complete sets", hashes: [], is: "done" }], rest: ["sell No"], left: [] };
  chain.fate = (tx, nth) => {
    moves(tx);
    if (nth === 2) {
      copy.write("agents/opus/.queue/executed.jsonl", JSON.stringify(theirs) + "\n");
      put();
      for (const f of stepFiles()) rmSync(f);
    }
    return "mine";
  };
  const r = await execute();
  assert.deepEqual([chain.mined().length, lines("executed.jsonl").map((e) => [e.id, e.status])], [2, [["one", "partial"]]], "it sends nothing more, and there is one record: " + r.out + r.err);
  assert.match(r.out, /^ {2}gone {5}one {2}another run has looked at it meanwhile and written down what became of it\r?$/m);
});

test("a command that ends without having sent anything: what it says itself decides whether the trade is tried again, not its exit code", slow, async () => {
  const ends: Array<[string, number]> = [
    // nothing is wrong with these four, and no word in front of the first one says that this is the reason
    ["the market's pools: RPC failed after 4 attempts - HTTP request failed.", 1],
    ["REFUSED  The whole trade could not be checked before sending. Try again in a few minutes. Asked: gnosis.example (HTTP request failed.).\n         Nothing was sent.", 3],
    ["REFUSED  budget limit: the limit for a day goes by the clock of this PC, and the clock of this PC is 2 hours behind. Set it right: in Windows that is Settings, Time & language, Date & time, Sync now. Then try again.\n         Nothing was sent.", 3],
    ["\"buy Yes\" was not sent, because the network fee is now 7 times what it was at the beginning, and it has not fallen for 15 minutes.\nNothing was sent.", 1],
    // against these two the command itself has decided
    ["This proposal is settled, so there is nothing to swap or to put together.\nNothing was sent.", 1],
    ["REFUSED  the fill is 17.2% worse than spot, over the 15% cap (--max-slippage 0.15).\n         Nothing was sent. Try a smaller --size, or npm run plan for one that fits.", 3],
  ];
  const sizes = ends.map((_, i) => (1 + i / 10).toFixed(1));
  put(...sizes.map((size, i) => ({ ...item("trade-" + (i + 1), RAIN), size })));
  const r = await run(["execute", "--yes", "--chain", "100"], { ENDS_WITH: JSON.stringify(Object.fromEntries(ends.map((e, i) => [sizes[i], e]))) });
  assert.deepEqual([r.status, chain.txs.length, lines("pending.jsonl").map((p) => [p.id, p.startedAt])], [8, 0, [["trade-1", undefined], ["trade-2", undefined], ["trade-3", undefined], ["trade-4", undefined]]], r.out + r.err);
  assert.ok(r.out.includes("  waits    trade-1  the market's pools: RPC failed after 4 attempts - HTTP request failed. It stays queued"), r.out);
  assert.match(r.out, /^ {2}waits {4}trade-3 {2}budget limit: .+ is 2 hours behind\. Set it right: .+ Then try again\. It stays queued\r?$/m);
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status, e.reason]), [
    ["trade-5", "failed", "This proposal is settled, so there is nothing to swap or to put together."],
    ["trade-6", "failed", "the fill is 17.2% worse than spot, over the 15% cap (--max-slippage 0.15)."],
  ]);
  assert.doesNotMatch(r.out, /Asking the chain|from outside/);
  clearedUp();
});

test("a file of the bot is damaged, so that no trade can even begin: that is said, and what was decided stays queued", slow, async () => {
  put(item("one", RAIN));
  const good = readFileSync(path.join(copy.root, "src/trade-run.ts"), "utf8");
  try {
    copy.write("src/trade-run.ts", good + "\nconst cut = \"short");
    const r = await execute();
    assert.deepEqual([r.status, lines("pending.jsonl").map((p) => [p.id, p.startedAt]), lines("executed.jsonl")], [8, [["one", undefined]], []], r.out + r.err);
    assert.match(r.out, /^ {2}waits {4}one {2}its program did not get as far as the trade \(Transform failed with 1 error\)\. It stays queued\r?$/m);
  } finally {
    copy.write("src/trade-run.ts", good);
  }
  clearedUp();
});

test("Windows ends a command that had done everything, while it was leaving: the trade is done, and nobody is told otherwise", slow, async () => {
  put(item("one", RAIN));
  const r = await run(["execute", "--yes", "--chain", "100"], { WINDOWS: "3221226505" });
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual([chain.mined().length, lines("pending.jsonl"), lines("executed.jsonl").map((e) => [e.id, e.status, e.reason, e.exitCode]), spent()], [3, [], [["one", "done", undefined, 0]], 2]);
  assert.doesNotMatch(r.out, /did not come to its end/);
  clearedUp();
});

test("the reason in what a command says last: without its first word, without what a person can do next, and without what the chain tells better", () => {
  assert.equal(reasonIn("STOPPED  This step did not go through: sell 1 No\n         The transaction was mined and failed: 0xabc.\n         Before it this went through:\n           split 1 sDAI into complete sets\nHOLDS    49 sDAI\nNEXT     To turn what is there into money again: npm run unwind"), "This step did not go through: sell 1 No. The transaction was mined and failed: 0xabc.");
  assert.equal(reasonIn("\"sell No\" would fail: Too little received\n1 transaction before that went through, so a part of it is done. Run the same command again."), "\"sell No\" would fail: Too little received");
  assert.equal(reasonIn("Nothing was sent, because something did not work:\n\nTypeError: x is not a function\n"), "x is not a function");
  assert.equal(reasonIn("Refusing to trade: this would ADD to an existing position, not replace it, and the second\nfill is always worse."), "Refusing to trade: this would ADD to an existing position, not replace it, and the second fill is always worse.");
  assert.equal(reasonIn("Nothing was sent. Say which wallet it is for."), "Nothing was sent. Say which wallet it is for.");
  assert.equal(reasonIn("STOPPED  \"split 2\" was sent (0xabc) and is not confirmed after 5 minutes: it is mined, but no endpoint shows yet what it did. Look at what the wallet holds before you go on."), "\"split 2\" was sent (0xabc) and is not confirmed after 5 minutes: it is mined, but no endpoint shows yet what it did.");
  assert.equal(reasonIn("STOPPED  \"split 2\" was sent (0xabc) and is not confirmed after 5 minutes: no endpoint knows it, and it can still happen. Do not send this trade again. To take back what waits: npm run unstick -- --chain 10 --dry-run"), "\"split 2\" was sent (0xabc) and is not confirmed after 5 minutes: no endpoint knows it, and it can still happen.");
  assert.equal(reasonIn("STOPPED  Your wallet did not say whether it has sent \"split 2\": HTTP request failed. Look there under Activity before you go on."), "Your wallet did not say whether it has sent \"split 2\": HTTP request failed.");
  assert.equal(reasonIn("  \n"), undefined);
});

test("what stopped it was no step that moves money: the record says it in the words of the command", slow, async () => {
  put(item("one", RAIN));
  fate({ 3: "revert" });
  const r = await run(["execute", "--yes", "--chain", "100"], { LEAVE_FIRST: "1" });
  const [e] = lines("executed.jsonl"), failed = '"approve No" did not go through. Transaction ' + chain.txs[2]?.hash + " reverted.";
  assert.deepEqual([e.status, e.rest, e.stopped], ["partial", ["sell No"], failed], r.out + r.err);
  assert.ok(e.reason.endsWith('Not done: sell No: not begun. The wallet now holds 2 "Yes", 2 "No" and 2 Invalid from it. Why it stopped: ' + failed), e.reason);
});

test("no endpoint answers: nothing is sent, everything stays queued, and neither the exit code nor the last line says that all is well", slow, async () => {
  put(item("one", RAIN));
  down.is = true;
  const r = await execute();
  assert.equal(r.status, 8, r.out + r.err);
  assert.deepEqual([lines("pending.jsonl").length, lines("executed.jsonl"), chain.txs.length], [1, [], 0]);
  assert.match(lastLine(r.out), /^NOT ALL {2}Nothing more was sent on Gnosis, and what is queued there stays queued\. No endpoint of Gnosis answers just now/);
});

test("a redemption that could not look says so, and does not end as if there was nothing", slow, async () => {
  const r = await run(["redeem", "--yes", "--chain", "100"], { NO_INDEX: "1" });
  assert.equal(r.status, 8, r.out + r.err);
  assert.match(r.out, /^REDEEM {3}chain 100: 0 resolved market\(s\) with something to collect, AS FAR AS IT COULD BE READ: there may be more\r?$/m);
  assert.match(r.out, /^ {2}not read {2}which settled markets the wallet holds: Seer's public index did not answer: HTTP 503\r?$/m);
  assert.match(lastLine(r.out), /^NOT ALL {2}Some things could not be done just now: reading what there is to collect on Gnosis\. The next run tries again\.$/);
  assert.equal((await run(["redeem", "--yes", "--chain", "100"])).status, 0);
});

test("a trade that was started somewhere else, where its steps are lost: what the wallet has sent since decides", slow, async () => {
  const started = new Date(Date.now() - 120_000).toISOString();
  put({ ...item("one", RAIN), startedAt: started }, { ...item("two", SNOW), startedAt: started });
  // of the first, something is on the chain; of the second, nothing
  const tx = chain.other(WALLET, chain.count(WALLET), RAIN, (toFunctionSelector("splitPosition(uint256)") + "00".repeat(32)) as Hex);
  moves(tx);
  chain.mine(tx);
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const [one, two] = lines("executed.jsonl");
  assert.deepEqual([one.id, one.status, one.left.length, one.steps[0].hashes, two.id, two.status], ["one", "unverified", 3, [tx.hash], "two", "done"]);
  assert.match(one.reason, /^it was cut off after 1 transaction in its market, and what was still to come is not known\. It is not sent again\. The wallet now holds 2 "Yes", 2 "No" and 2 Invalid from them$/);
  // what the network took for it counts for the day as well, although no record knew of it
  clearedUp();
});

test("a trade that was started somewhere else, and the endpoint that is asked for the blocks is behind the others: nobody takes that for a trade that was never sent", slow, async () => {
  put({ ...item("one", RAIN), startedAt: new Date(Date.now() - 120_000).toISOString() });
  chain.ahead = 1;
  const r = await execute();
  assert.deepEqual([chain.txs.length, lines("executed.jsonl"), lines("pending.jsonl").map((e) => !!e.startedAt)], [0, [], [true]], r.out + r.err);
  // it has caught up, and there was nothing
  chain.ahead = 0;
  await execute();
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["one", "done"]]);
});

test("a trade that was started somewhere else and came to its end there: by what the wallet has now it is done, and nobody is told of something half done", slow, async () => {
  const started = new Date(Date.now() - 120_000).toISOString();
  const happened = (market: Address, ...does: string[]) => {
    for (const f of does) {
      const tx = chain.other(WALLET, chain.count(WALLET), market, (toFunctionSelector(f) + "00".repeat(32)) as Hex);
      moves(tx);
      chain.mine(tx);
    }
  };
  put({ ...item("one", RAIN), startedAt: started });
  happened(RAIN, "splitPosition(uint256)", "sell(uint256)");
  rpc.pools(false); // nobody buys Invalid here, so a split keeps it
  try {
    const r = await execute();
    assert.equal(r.status, 0, r.out + r.err);
  } finally {
    rpc.pools(true);
  }
  const [one] = lines("executed.jsonl");
  assert.deepEqual([one.status, one.reason, one.left, one.steps.length], ["done", "it went through, although its command did not come to its end", undefined, 2]);
  // two trades in one market: which of them it was, nobody can tell
  put({ ...item("two", SNOW), startedAt: started }, { ...item("three", SNOW), startedAt: started });
  happened(SNOW, "splitPosition(uint256)", "sell(uint256)");
  rpc.pools(false);
  try {
    await execute();
  } finally {
    rpc.pools(true);
  }
  assert.deepEqual(lines("executed.jsonl").slice(1).map((e) => [e.id, e.status]), [["two", "unverified"], ["three", "unverified"]]);
});

test("a trade that the first version had begun when the PC went off: only its record of what is spent says so, and the chain is asked what became of it", slow, async () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const old = (id: string, market: Address, minutes: number): Item => { const { agent: _a, reasons: _r, ...i } = item(id, market); return { ...i, createdAt: ago(minutes) }; };
  const line = (market: Address, minutes: number) => JSON.stringify({ at: ago(minutes), chain: 100, market, route: "split", size: 2 }) + "\n";
  put(old("one", RAIN, 3), old("two", SNOW, 3));
  copy.write("agents/opus/.queue/spend.jsonl", line(RAIN, 2) + line(SNOW, 2));
  for (const f of ["splitPosition(uint256)", "sell(uint256)"]) {
    const tx = chain.other(WALLET, chain.count(WALLET), RAIN, (toFunctionSelector(f) + "00".repeat(32)) as Hex);
    moves(tx);
    chain.mine(tx);
  }
  rpc.pools(false); // nobody buys Invalid here, so a split keeps it
  try {
    const r = await execute(), [one, two] = lines("executed.jsonl");
    assert.deepEqual([one.id, one.status, one.reason, two.id, two.status], ["one", "done", "it went through, although its command did not come to its end", "two", "stale"], r.out + r.err);
    assert.match(r.out, /^ {2}waits {4}two {2}nothing of it was sent before it was cut off, so it waits again like any other\r?$/m);
    assert.match(two.reason, /^not traded: nothing says what the agent thinks of this market/);
    // the same trade had been made before, and this is the line of that one
    put(old("three", SNOW, 3));
    copy.write("agents/opus/.queue/executed.jsonl", JSON.stringify({ ...old("before", SNOW, 5), executedAt: ago(1), status: "done" }) + "\n");
    const again = await execute();
    assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["before", "done"], ["three", "stale"]], again.out + again.err);
    assert.doesNotMatch(again.out, /EARLIER/);
    assert.equal(chain.txs.length, 2, "and nothing was sent for any of them");
  } finally {
    rpc.pools(true);
  }
});

test("a trade that the first version had begun, whose transaction still waits, is left alone however old it is: nobody can say yet that it was not sent", slow, async () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString(), { agent: _a, reasons: _r, ...one } = item("one", RAIN);
  put({ ...one, createdAt: ago(200) });
  copy.write("agents/opus/.queue/spend.jsonl", JSON.stringify({ at: ago(199), chain: 100, market: RAIN, route: "split", size: 2 }) + "\n");
  const tx = chain.other(WALLET, chain.count(WALLET), RAIN, (toFunctionSelector("splitPosition(uint256)") + "00".repeat(32)) as Hex);
  const r = await execute();
  assert.deepEqual([lines("pending.jsonl").map((e) => e.id), lines("executed.jsonl")], [["one"], []], r.out + r.err);
  moves(tx);
  chain.mine(tx);
  const then = await execute(), [filed] = lines("executed.jsonl");
  assert.ok(filed && filed.status !== "stale" && filed.steps.length === 1, then.out + then.err);
  assert.equal(chain.txs.length, 1, "and nothing is sent for it");
});

test("a trade that was cut off before it had begun, right after another one in its market: what that one has sent does not make it done", slow, async () => {
  rpc.pools(false); // nobody buys Invalid here, so a split keeps it
  try {
    put(item("one", RAIN));
    assert.equal((await execute()).status, 0);
    // the chain is asked from a minute before it was started, because clocks differ: that is in the middle of the one before it
    put({ ...item("two", RAIN), startedAt: new Date().toISOString() });
    const r = await execute();
    assert.equal(r.status, 0, r.out + r.err);
    const [one, two] = lines("executed.jsonl");
    assert.deepEqual([one.status, two.id, two.status], ["done", "two", "unverified"], two.reason);
    assert.match(two.reason, /It is not sent again/);
    assert.deepEqual([chain.txs.length, spent()], [3, 2], "and nothing is sent twice for it");
  } finally {
    rpc.pools(true);
  }
});

test("a trade whose end is on the record stands in the queue once more, out of a merge or a backup: the record stays as it is, and nobody is told of half a trade", slow, async () => {
  put(item("one", RAIN));
  assert.equal((await execute()).status, 0);
  put({ ...item("one", RAIN), startedAt: new Date(Date.now() - 60_000).toISOString() });
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status, e.reason]), [["one", "done", undefined], ["one", "stale", "not traded: it has been through the queue already, or is in it twice"]], r.out);
  assert.deepEqual([chain.txs.length, lines("pending.jsonl"), spent()], [3, [], 2]);
  assert.doesNotMatch(r.out, /to end it|EARLIER/);
});

test("approve mode, a no in the wallet in the middle: the person is told at once what they have now, and the command that ends it", slow, async () => {
  put(item("one", RAIN));
  const r = await approve("y", { NO_AT: "3" });
  const [e] = lines("executed.jsonl");
  assert.deepEqual([e.status, e.rest, e.steps.map((s: any) => [s.label, s.is])], ["partial", ["sell No"], [["split 2 sDAI into complete sets", "done"], ["sell No", "declined"]]], r.out + r.err);
  const said = r.out.replace(/\r/g, "");
  assert.match(said, /\nHALF {5}A trade in "Will it rain\?" on Gnosis stopped in the middle \(today at [\d:]+\)\.\n {9}done {8}split 2 sDAI into complete sets\n {9}not done {4}sell No \(you said no to it in your wallet\)\n {9}you have {4}2 "Yes", 2 "No" and 2 Invalid from it\n/);
  assert.ok(said.includes("to end it   npm run unwind -- " + RAIN + " --chain 100 --expect-account " + WALLET + " --agent opus --yes\n"), said);
  clearedUp();
});

test("approve mode, a no to the first question: nothing was sent, and that is what is written down", slow, async () => {
  put(item("one", RAIN), item("two", SNOW));
  const r = await approve("y", { NO_AT: "1" });
  const [one, two] = lines("executed.jsonl");
  assert.deepEqual([one.status, one.reason, two?.status, spent()], ["declined", 'you said no to "approve the money" in your wallet. Nothing of this trade was sent', "declined", 0], r.out + r.err);
  assert.equal(chain.txs.length, 0);
});

test("approve mode, the window is closed while the wallet asks: the person is asked again and warned; what was confirmed all the same is in the record later", slow, async () => {
  put(item("one", RAIN));
  await approve("y", { GONE_AT: "2" });
  assert.deepEqual([chain.mined().length, lines("pending.jsonl").map((e) => !!e.startedAt), lines("executed.jsonl")], [1, [true], []]);
  // nothing sends it by itself
  const byItself = await run(["check"], { BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, PRIVATE_KEY: "" });
  assert.deepEqual([byItself.status, lines("pending.jsonl").length, chain.txs.length], [0, 1, 1], byItself.out + byItself.err);
  const r = await approve("n");
  assert.match(r.out, /CAREFUL {2}You said yes to it today at [\d:]+, your wallet was asked, and then this window was closed or the PC went off\. Look in your wallet, under Activity, whether you confirmed/);
  assert.deepEqual([lines("executed.jsonl").map((e) => e.status), lines("pending.jsonl"), chain.txs.length], [["unverified"], [], 1], "a no does not take back what may have been confirmed before: " + r.out + r.err);
  // the wallet still had the question, and the person has confirmed it
  const tx = chain.other(WALLET, chain.count(WALLET), RAIN, (toFunctionSelector("splitPosition(uint256)") + "00".repeat(32)) as Hex);
  moves(tx);
  chain.mine(tx);
  const later = await run(["check"], { BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, PRIVATE_KEY: "" });
  const record = lines("executed.jsonl");
  assert.deepEqual([record.map((e) => e.status), record.at(-1).left?.length], [["unverified", "partial"], 3], later.out + later.err);
  clearedUp();
});

test("approve mode, a wallet that sends several calls one after the other, and the PC goes off between them: the person hears what is in it, and is not asked about that trade again", slow, async () => {
  const did = (f: string) => toFunctionSelector(f + "(uint256)"), calls = [{ label: "approve the money", to: RAIN, does: toFunctionSelector("approve(address,uint256)") }, { label: "split 2 sDAI into complete sets", to: RAIN, does: did("splitPosition") }, { label: "sell No", to: RAIN, does: did("sell") }];
  const startedAt = new Date(Date.now() - 600_000).toISOString();
  put({ ...item("one", RAIN), startedAt });
  copy.write("agents/opus/.queue/steps/one-" + startedAt.replace(/[:.]/g, "-") + ".jsonl", [{ run: { at: startedAt, kind: "trade", item: { ...item("one", RAIN), startedAt }, chain: 100, wallet: WALLET } }, { run: { pid: 0, up: true } }, { plan: calls }, { step: 0, at: startedAt, label: "3 steps: sell No", to: WALLET, does: "0x", calls, next: chain.before, chain: 100, wallet: WALLET }].map((l) => JSON.stringify(l) + "\n").join(""));
  for (const c of calls.slice(0, 2)) {
    const tx = chain.other(WALLET, chain.count(WALLET), RAIN, (c.does + "00".repeat(32)) as Hex);
    moves(tx);
    chain.mine(tx);
  }
  const r = await approve("y"), [e] = lines("executed.jsonl");
  assert.deepEqual([chain.txs.length, lines("pending.jsonl")], [2, []], "a yes would have made the sets a second time: " + r.out + r.err);
  assert.deepEqual([e.status, e.rest, e.left.length], ["partial", ["sell No"], 3], r.out + r.err);
  assert.match(r.out, /not done {4}sell No \(your wallet was asked and has not answered\)\r?\n {9}you have {4}2 "Yes", 2 "No" and 2 Invalid from it/);
  // the wallet still had the rest, and the person has confirmed it
  const last = chain.other(WALLET, chain.count(WALLET), RAIN, (calls[2].does + "00".repeat(32)) as Hex);
  moves(last);
  chain.mine(last);
  const later = await run(["check"], { BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, PRIVATE_KEY: "" });
  assert.equal(lines("executed.jsonl").at(-1).status, "done", later.out + later.err);
  clearedUp();
});

test("approve mode, several calls that the wallet has sent as one, with a hash that it never named: as long as something waits it may be that, and everybody is told so", slow, async () => {
  const calls = [{ label: "split 2 sDAI into complete sets", to: RAIN, does: toFunctionSelector("splitPosition(uint256)") }, { label: "sell No", to: RAIN, does: toFunctionSelector("sell(uint256)") }];
  const at = new Date(Date.now() - 3 * 3600_000).toISOString(), step = { label: "2 steps: sell No", to: WALLET, does: "0x", calls, next: chain.before, at, hashes: [] };
  copy.write("agents/opus/.queue/executed.jsonl", JSON.stringify({ ...item("one", RAIN), startedAt: at, executedAt: at, status: "unverified", about: "Will it rain?", steps: [step], rest: calls.map((c) => c.label), reason: "nobody can say yet" }) + "\n");
  const asOne = ("0xe9ae5c53" + padHex(RAIN, { size: 32 }).slice(2)) as Hex, it = chain.other(WALLET, chain.before, WALLET, asOne), look = () => run(["check"], { BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, PRIVATE_KEY: "" });
  const waits = await look();
  assert.deepEqual([waits.status, lines("executed.jsonl").map((e) => e.status)], [3, ["unverified"]], "its time does not run out while it may still be mined: " + waits.out + waits.err);
  assert.match(waits.err, /^STUCK {4}A transaction of this wallet is still waiting on Gnosis, .+ Open your wallet and look under Activity:/m);
  assert.match((await toldNext()).join(), /^- \*\*NOT OVER YET: queue nothing in this market in this pass\.\*\* [^]* Not done: split 2 sDAI into complete sets \(the wallet was asked and has not answered\) and sell No \(the wallet was asked and has not answered\)\./);
  moves(Object.assign(it, { to: RAIN, input: calls[0].does })), Object.assign(it, { to: WALLET, input: asOne });
  it.logs = [...it.logs!, transfer(tokens(RAIN)[1], WALLET, RAIN, "2")];
  const early = await approveItself();
  assert.deepEqual([early.status, early.err.match(/^STUCK/gm)?.length], [3, 1], early.out + early.err);
  chain.mine(it);
  // the person has pressed "Speed up" in the wallet and starts it again, as they were told. No trade waits, and what they want to hear is this
  const r = await approveItself();
  assert.deepEqual([r.status, lines("executed.jsonl").map((e) => e.status), await toldNext()], [0, ["unverified", "done"], []], r.out + r.err);
  assert.match(r.out, /^EARLIER .+\r?\n {2}done {5}"Will it rain\?": it went through, although its command did not come to its end\r?\nNo trade is waiting for your approval\.\r?$/m, r.out + r.err);
});

test("approve mode, the person has cancelled the rest of a trade in the wallet: they hear once what is left of it, and why", slow, async () => {
  const at = new Date(Date.now() - 600_000).toISOString(), has = tokens(RAIN), split = toFunctionSelector("splitPosition(uint256)"), sell = toFunctionSelector("sell(uint256)");
  const sets = chain.other(WALLET, chain.before, RAIN, split);
  moves(sets), chain.mine(sets);
  chain.mine(chain.other(WALLET, chain.before + 1, WALLET, "0x"));
  rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "8", ...Object.fromEntries(has.map((t) => [t, "2"])) } });
  const steps = [{ label: "split 2 sDAI into complete sets", to: RAIN, does: split, at, hashes: [sets.hash], is: "done", changes: Object.fromEntries(has.map((t) => [t.toLowerCase(), "2000000000000000000"])) }, { label: "sell No", to: RAIN, does: sell, at, next: chain.before + 1, hashes: ["0x" + "ab".repeat(32)] }];
  copy.write("agents/opus/.queue/executed.jsonl", JSON.stringify({ ...item("one", RAIN), startedAt: at, executedAt: at, status: "partial", about: "Will it rain?", steps, rest: ["sell No"], left: has.map((token, i) => ({ token, name: ['"Yes"', '"No"', "Invalid"][i], amount: "2", decimals: 18 })), reason: "only a part of it went through" }) + "\n");
  const r = await approveItself(), all = r.out + r.err;
  assert.match(r.out, /^HALF {5}A trade in "Will it rain\?" on Gnosis .+\r?\n {9}done {8}split 2 sDAI into complete sets\r?\n {9}not done {4}sell No \(another transaction of the wallet took its place, or it was cancelled\)\r?\n {9}you have {4}2 "Yes", 2 "No" and 2 Invalid from it\r?$/m, all);
  assert.deepEqual([r.status, r.out.match(/to end it/g)?.length, lines("executed.jsonl").at(-1).steps.at(-1).is], [0, 1, "taken back"], all);
});

test("approve mode, a transaction that waits: the person is told what to do in the wallet, and no command that is not for it", slow, async () => {
  put(item("one", RAIN), item("two", SNOW));
  fate({ 1: "keep" });
  const r = await approve("y"), said = r.out + r.err;
  assert.equal(r.status, 3, said);
  assert.match(said, /^ {2}waits {8}a trade in "[^"]+": A transaction of this wallet is still waiting on Gnosis, .+ Open your wallet and look under Activity: "Speed up" sends it again with a higher fee, "Cancel" takes it back\. It stays queued\.\r?$/m);
  assert.doesNotMatch(said, /unstick/, "that is for a wallet whose key is on this PC");
});

test("approve mode, a wallet that was asked and has not answered for hours: the trade is offered again, and the person is told to say no to the old question", slow, async () => {
  put(item("one", RAIN));
  await approve("y", { GONE_AT: "2" });
  assert.deepEqual([chain.mined().length, lines("pending.jsonl").map((e) => !!e.startedAt)], [1, [true]]);
  for (const f of stepFiles()) writeFileSync(f, readFileSync(f, "utf8").replace(/"at":"([^"]+)"/g, (_, at) => '"at":"' + new Date(Date.parse(at) - 3 * 3600_000).toISOString() + '"'));
  const r = await approve("y");
  assert.match(r.out, /^ {2}waits {4}a trade in "0x\w+": your wallet was asked about "split 2 sDAI into complete sets" hours ago and has not answered \(if it still asks, say no there\), so it waits again like any other\r?$/m, r.out + r.err);
  assert.doesNotMatch(r.out, /CAREFUL/);
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["one", "done"]], r.out + r.err);
});

test("approve mode: what was typed before a question was there is no answer to it", slow, async () => {
  put(item("one", RAIN), item("two", SNOW));
  const r = await approve("y\rn"); // one key too many each time
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["one", "done"], ["two", "done"]], r.out + r.err);
});

test("approve mode, a second window: it says that the questions are in the other one, and asks and sends nothing", slow, async () => {
  put(item("one", RAIN));
  writeFileSync(queueFile("execute.lock"), process.pid + " " + new Date().toISOString());
  const r = await copy.start("queue", ["execute", "--yes", "--approve", "--chain", "100", "--agent", "opus"], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, TYPED: "y", SEER_BOT_HOME: path.join(copy.root, "home") }, "keyboard.ts");
  rmSync(queueFile("execute.lock"));
  assert.deepEqual([r.status, r.out.trim(), chain.txs.length, lines("pending.jsonl").length], [4, "", 0, 1], r.out + r.err);
  assert.match(r.err, /^BUSY {5}Another window asks about these trades already, since today at \d\d:\d\d\. Answer there: here nothing is asked and nothing is lost\.\r?$/m);
});

test("approve mode, the next morning: a person reads which trades are not offered any more and why, in words of their own", slow, async () => {
  const list = readFileSync(path.join(copy.root, "markets.json"), "utf8"), waits = (id: string, market: Address, more: object) => ({ ...item(id, market), usd: 2, prices: [0.4, 0.57, null], ...more });
  copy.write("markets.json", list.replace('"name":"' + RAIN, '"name":"Will it rain?').replace('"name":"' + SNOW, '"name":"Will it snow?'));
  put(waits("one", RAIN, { createdAt: new Date(Date.now() - 13 * 3600_000).toISOString() }), waits("two", SNOW, { prices: [0.5, 0.47, null] }), waits("three", RAIN, { wallet: addr(0xef) }));
  const r = await approve("y", {}, ["--max-age-min", "720", "--unchanged-within", "0.02"]), said = r.out.replaceAll("\r", "").trim();
  copy.write("markets.json", list);
  assert.deepEqual([r.status, chain.txs.length, lines("executed.jsonl").map((e) => [e.id, e.status])], [0, 0, [["three", "stale"], ["one", "stale"], ["two", "repriced"]]], said + r.err);
  assert.equal(said, [
    'not offered  $2.00 in "Will it rain?": it was decided for another wallet.',
    '  not offered  $2.00 in "Will it rain?": it was decided more than 12 hours ago, and its prices are from then. Opus decides again in its next round.',
    '  not offered  $2.00 in "Will it snow?": its market moved by 10.0 points after it was decided. Opus decides again in its next round.',
  ].join("\n"));
  // where nothing is left to be asked about, nobody has to connect a wallet to hear that
  put(waits("four", RAIN, { createdAt: new Date(Date.now() - 13 * 3600_000).toISOString() }));
  const alone = await approveItself();
  assert.deepEqual([alone.status, /[Cc]onnect/.test(alone.out), lines("pending.jsonl").length, lastLine(alone.out)], [0, false, 0, "Nothing else waits for you.      What you hold: npm run status"], alone.out + alone.err);
});

test("approve mode, a yes that comes hours after the question: only what would still be asked about by then is sent", slow, async () => {
  const question = path.join(copy.root, "at-question");
  /** The person says yes after so many hours, and `meanwhile` something happens. */
  const late = async (id: string, hours: number, meanwhile = () => {}) => {
    put({ ...item(id, RAIN), prices: [0.4, 0.57, null] });
    const time = chain.time, watch = setInterval(() => existsSync(question) && ((chain.time = () => time() + hours * 3600), meanwhile(), rmSync(question)), 20);
    const r = await approve("y", { LATE_MS: String(hours * 3600_000), AT_QUESTION: question }, ["--max-age-min", "720", "--unchanged-within", "0.02"], "late-answer.ts");
    clearInterval(watch);
    chain.time = time;
    const e = lines("executed.jsonl").at(-1);
    return { is: [e?.id, e?.status, chain.txs.length], reason: e?.reason, all: r.out + r.err };
  };
  const old = await late("old", 13);
  assert.deepEqual(old.is, ["old", "stale", 0], old.all);
  assert.match(old.reason, /^it was decided more than 12 hours ago, and its prices are from then\. Opus decides again in its next round$/);
  const moved = await late("moved", 1, () => rpc.prices(100, RAIN, [])); // nobody can say any more what anything costs
  rpc.prices(100, RAIN, PRICES);
  assert.deepEqual(moved.is, ["moved", "repriced", 0], moved.all);
  const good = await late("good", 1);
  assert.deepEqual(good.is, ["good", "done", 3], good.all);
  const other = await late("other", 4, () => writeFileSync(queueFile("execute.lock"), process.pid + " " + new Date().toISOString())); // a second window has taken over
  rmSync(queueFile("execute.lock"), { force: true });
  assert.match(other.all, /BUSY {5}This run is more than 3 hours old, so another one may be at work by now\. It stops here; what is left stays queued\.\r?$/m);
  assert.deepEqual([lines("pending.jsonl").map((e) => [e.id, e.startedAt]), chain.txs.length], [[["other", undefined]], 3]);
});

test("the trades before it took a while: prices are read again at a trade's turn, but not where this run has moved them itself", slow, async () => {
  const at = { prices: [0.4, 0.57, null] };
  put({ ...item("one", RAIN), ...at }, { ...item("two", SNOW), ...at }, { ...item("three", RAIN), ...at });
  // with the last step of the first trade nobody can say any more what anything costs in the second market
  const usual = chain.fate;
  chain.fate = (tx, nth) => (nth === 3 && rpc.prices(100, SNOW, []), usual(tx, nth));
  try {
    const r = await execute("--chain", "100", "--unchanged-within", "0.02");
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.out, /^PRICES {3}3 item\(s\) at the prices they were queued at, 0 not/m);
    assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["one", "done"], ["two", "repriced"], ["three", "done"]], r.out + r.err);
    assert.match(lines("executed.jsonl")[1].reason, /^the price of what it trades was not known then, or is not known now: not traded, the market needs a new pass$/);
  } finally {
    rpc.prices(100, SNOW, PRICES);
  }
});

test("making the money ready took a while, a night in which the PC slept for instance: prices are read again before the trade is begun", slow, async () => {
  put({ ...item("one", RAIN), prices: [0.4, 0.57, null] });
  const at = path.join(copy.root, "at-money"), watch = setInterval(() => existsSync(at) && (rpc.prices(100, RAIN, []), rmSync(at)), 20);
  try {
    const r = await run(["execute", "--yes", "--chain", "100", "--unchanged-within", "0.02"], { AT_MONEY: at });
    assert.deepEqual([lines("executed.jsonl").map((e) => [e.id, e.status, e.reason]), chain.txs.length], [[["one", "repriced", "the price of what it trades was not known then, or is not known now: not traded, the market needs a new pass"]], 0], r.out + r.err);
  } finally {
    clearInterval(watch);
    rpc.prices(100, RAIN, PRICES);
  }
});

test("a price that was not known when the trade was decided, or is not now, is no price that has not moved", slow, async () => {
  put({ ...item("one", RAIN), prices: [null, 0.57, null] }, { ...item("two", SNOW), prices: [0.4, null, null] }, { ...item("three", RAIN), prices: [0.4, 0.57] }, item("four", RAIN));
  const r = await execute("--chain", "100", "--unchanged-within", "0.02");
  assert.deepEqual(lines("executed.jsonl").map((e) => [e.id, e.status]), [["one", "repriced"], ["two", "done"], ["three", "repriced"], ["four", "repriced"]], r.out + r.err);
  const why = lines("executed.jsonl").map((e) => (e.reason ?? "").replace(": not traded, the market needs a new pass", ""));
  assert.deepEqual(why, ["the price of what it trades was not known then, or is not known now", "", "it was decided at the prices of something else", "no prices were recorded when it was decided"]);
});

test("approve mode: prices that nobody can read just now are no reason to throw away what a person is to be asked about", slow, async () => {
  put({ ...item("one", RAIN), prices: [0.4, 0.57, null] });
  down.is = true;
  const silent = await approve("y", {}, ["--unchanged-within", "0.02"]);
  down.is = false;
  assert.deepEqual([silent.status, lines("pending.jsonl").map((e) => e.id), lines("executed.jsonl").length, chain.txs.length], [8, ["one"], 0, 0], silent.out + silent.err);
  assert.match(silent.out, /^ {2}waits {8}a trade in "0x\w+": its prices could not be read again\. It stays queued\.\r?\nNOT ALL {2}.+ To try again in a few minutes: npm run approve\r?$/m);
  assert.match(silent.out, /^NOT ALL {2}Some things could not be done just now: .*looking at a trade that stays queued \(its prices could not be read again\)/m);
  const again = await approve("y", {}, ["--unchanged-within", "0.02"]);
  assert.deepEqual([again.status, lines("executed.jsonl").map((e) => [e.id, e.status])], [0, [["one", "done"]]], again.out + again.err);
});

test("when the time for it is over no trade is begun, and what is left stays queued", slow, async () => {
  put(item("one", RAIN));
  const r = await execute("--chain", "100", "--minutes", "0.00001");
  assert.deepEqual([r.status, lines("pending.jsonl").length, chain.txs.length], [8, 1, 0], r.out + r.err);
  assert.match(r.out, /^TIME {5}This run was given 0\.00001 minutes to begin trades, and they are over\. What is left stays queued\.\r?$/m);
  assert.match(lastLine(r.out), /^NOT ALL {2}Some things could not be done just now: sending all that was queued, because the time for it is over\. The next run tries again\.$/);
});

const exit = (id: string): Item => ({ ...item(id, RAIN), kind: "unwind", outcome: -1, route: "direct", size: "0", allowAdd: false });
const stillHolds = (market: Address, no = "2") => rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "10", [tokens(market)[1]]: no, [tokens(market)[2]]: "2" } });

test("the end of a position that the chain stops in the middle: the record says what the wallet still holds", slow, async () => {
  put(exit("out"));
  stillHolds(RAIN);
  fate({ 2: "revert" });
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const [e] = lines("executed.jsonl");
  assert.deepEqual([e.status, e.reason, spent()], ["partial", 'only a part of it went through. Done: sell Yes. Not done: sell No: the chain refused it. The wallet still holds 2 "No" and 2 Invalid', 0]);
  clearedUp();
});

test("an end of a position of which nothing is there: it is not queued, and where it was it is done, and nobody is told of a trade that was sent", slow, async () => {
  const add = (...more: string[]) => run(["add-unwind", RAIN, "--chain", "100", ...more]);
  const none = await add();
  assert.deepEqual([none.status, none.err.trim(), lines("pending.jsonl")], [1, "NOT QUEUED: the wallet holds nothing of this market, so there is no position to leave.", []], none.out);
  stillHolds(RAIN);
  const there = await add();
  assert.deepEqual([there.status, lines("pending.jsonl").length], [0, 1], there.out + there.err);
  const r = await run(["execute", "--yes", "--chain", "100"], { NOTHING_LEFT: "1" }), [e] = lines("executed.jsonl");
  assert.deepEqual([r.status, e.status, e.idle, chain.txs.length], [0, "done", true, 0], r.out + r.err);
  // what a pass wanted is counted where a person looks
  const pass = "2026-12-27T10-00-00-000Z-chain100";
  copy.write("agents/opus/.passes/" + pass + "/report.md", "I want out.\n");
  put({ ...exit("second"), pass });
  await run(["execute", "--yes", "--chain", "100"], { NOTHING_LEFT: "1" });
  copy.write("src/told.ts", 'import { tradesOf } from "./agent-news.js";\nconsole.log(JSON.stringify(tradesOf("opus", process.argv[2])));\n');
  assert.deepEqual([lines("executed.jsonl").map((x) => x.id === "second"), JSON.parse((await copy.start("told", [pass], env)).out)], [[false, true], []]);
});

test("the PC goes off between two rounds of an end: what the wallet still holds decides whether it was the end", slow, async () => {
  const whole = "it went through, although its command did not come to its end";
  for (const [holds, status, reason, sets] of [
    ["2", "partial", 'only a part of it went through. Done: sell Yes. It was cut off before its end. The wallet still holds 2 "No" and 2 Invalid. Why it stopped: the PC went off, or its program was ended'],
    ["0", "done", whole + ". What nobody buys stays until the market is settled: 2 Invalid"], // it has no pool, so no round after this one could have sold it
    [undefined, "done", whole],
    ["2", "done", whole, "1"], // only a part was to be sold, and that goes in one round: the rest is no trade that stopped
  ] as const) {
    rmSync(queueFile("executed.jsonl"), { force: true });
    put({ ...exit("out"), sets });
    if (holds) stillHolds(RAIN, holds);
    else rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "10" } });
    const before = chain.txs.length;
    fate({ [before + 1]: "mine, and the PC goes off" });
    await execute();
    assert.deepEqual([chain.txs.length - before, lines("executed.jsonl")], [1, []]);
    const r = await execute();
    assert.equal(r.status, 0, r.out + r.err);
    const [e] = lines("executed.jsonl");
    assert.deepEqual([e.status, e.reason, chain.txs.length - before], [status, reason, 1], "and nothing more is sold by itself");
    clearedUp();
  }
});

test("the PC goes off between two rounds of an end, and what is left cannot be read afterwards: nobody says that it was the end", slow, async () => {
  const UNREAD = addr(0xb9), list = JSON.parse(readFileSync(path.join(copy.root, "markets.json"), "utf8"));
  copy.write("markets.json", JSON.stringify({ markets: [...list.markets, { ...list.markets[0], ref: UNREAD, address: UNREAD, name: UNREAD }] }));
  try {
    put({ ...exit("out"), market: UNREAD });
    fate({ 1: "mine, and the PC goes off" });
    await execute();
    const r = await execute();
    assert.equal(r.status, 0, r.out + r.err);
    const [e] = lines("executed.jsonl");
    assert.deepEqual([e.status, e.left, e.reason], ["partial", undefined, "only a part of it went through. Done: sell Yes. It was cut off before its end. What the wallet still holds of it could not be read then. Why it stopped: the PC went off, or its program was ended"]);
    assert.ok(r.out.includes("  to end it  npm run unwind -- " + UNREAD + " --chain 100 "), r.out);
    clearedUp();
  } finally {
    copy.write("markets.json", JSON.stringify(list));
  }
});

test("a collection that the chain refuses is on the record with its transaction, and one that could not be sent is no failure", slow, async () => {
  fate({ 1: "revert" });
  const r = await run(["redeem", "--yes", "--chain", "100"], { COLLECT: RAIN });
  assert.equal(r.status, 0, r.out + r.err);
  const [e] = lines("executed.jsonl");
  assert.deepEqual([e.kind, e.status, e.steps.map((s: any) => [s.label, s.is, s.hashes])], ["redeem", "failed", [["collect 2 sDAI", "failed", [chain.txs[0].hash]]]]);
  assert.match(r.out, /^ {2}FAILED {2}0x\w+ {2}"collect 2 sDAI" did not go through\. Transaction 0x[0-9a-f]{64} reverted\. The next run collects what is left\r?$/m);
  // the same again, and by now no endpoint takes a transaction
  const send = chain.send;
  chain.send = async () => { throw new Error("the node is busy"); };
  try {
    const later = await run(["redeem", "--yes", "--chain", "100"], { COLLECT: RAIN });
    assert.deepEqual([later.status, lines("executed.jsonl").length], [8, 1], later.out + later.err);
    assert.match(lastLine(later.out), /^NOT ALL {2}Some things could not be done just now: collecting from 0x\w+ \(no endpoint accepted the transaction: .*the node is busy.* So "collect 2 sDAI" was not sent\)\. The next run tries again\.$/);
  } finally {
    chain.send = send;
  }
  clearedUp();
});
