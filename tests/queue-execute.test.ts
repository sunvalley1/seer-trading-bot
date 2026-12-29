/**
 * What becomes of the queue when the PC goes off or sleeps in the middle of a trade, on a copy of the code whose trade command only
 * notes that it was called, and writes down a step as one does that sends. What the chain says about the steps is in
 * unfinished.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { endAfter } from "../src/child.js";
import { alive, pause } from "../src/lock.js";
import { unsent, type Item } from "../src/queue-file.js";
import { openAnywhere } from "./any-port.js";
import { codeCopy, NOTHING_SETTLED } from "./code-copy.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { nobodyHas } from "./gone.js";
import { inParts } from "./parts.js";

const test = inParts(2);
const [WALLET, RAIN, SNOW] = [addr(0xa1), addr(0xb1), addr(0xb2)];
const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "20" } });
for (const market of [RAIN, SNOW]) rpc.market(100, market), rpc.prices(100, market, [0.4, 0.57]);
const copy = codeCopy();
test.after(async () => {
  await rpc.close();
  copy.remove();
});
const item = (id: string, market: string): Item => ({ id, createdAt: new Date().toISOString(), agent: "opus", chain: 100, market, outcome: 0, route: "direct", size: "1", allowAdd: true, reasons: ["--own", "0=0.9,1=0.08", "--bankroll", "20"] });
/** the same numbers, and as much on them as they say would be best */
const SURE = ["--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1"];
const file = (name: string) => path.join(copy.root, "agents", "opus", ".queue", name);
const lines = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const put = (name: string, ...items: unknown[]) => copy.write("agents/opus/.queue/" + name, items.map((i) => JSON.stringify(i) + "\n").join(""));

copy.write(".env", "BOT_MODE=budget\nAGENTS=opus\nBANKROLL_MAX=20\nMAX_TRADE=5\nMAX_DAILY=10\n");
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: WALLET }));
copy.write("markets.json", JSON.stringify({ markets: [RAIN, SNOW].map((address) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name: address, active: true, addedAt: "" })) }));
// the wallet of this test has no key, and nothing here signs
const botkey = readFileSync(path.join(copy.root, "src", "botkey.ts"), "utf8");
const canSign = /export function canSignFor\([^)]*\): boolean \{/;
assert.match(botkey, canSign);
copy.write("src/botkey.ts", botkey.replace(canSign, "$& if (process) return true;"));
// nothing here is ever mined, so nobody has to wait for it
const unfinished = readFileSync(path.join(copy.root, "src", "unfinished.ts"), "utf8");
assert.ok(unfinished.includes("const PATIENCE_MS = 60_000;"));
copy.write("src/unfinished.ts", unfinished.replace("const PATIENCE_MS = 60_000;", "const PATIENCE_MS = 0;"));
copy.write("src/redeem-sweep.ts", NOTHING_SETTLED);
copy.write(
  "src/trade-run.ts",
  `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { beginStep, endStep, noteHash, openSteps } from "./steps.js";
if (existsSync(${JSON.stringify(path.join(copy.root, "busy"))})) process.exit(4); // as a real one does that could not have the wallet's turn
openSteps("trade");
if (existsSync(${JSON.stringify(path.join(copy.root, "dies-first"))})) process.exit(3221226505); // Windows ends it, and nothing is sent
const step = beginStep({ label: "buy Yes", to: "${RAIN}", does: "0x12345678", nonce: 0, chain: 100, wallet: "${WALLET}" });
noteHash(step, "0x" + "ab".repeat(32));
appendFileSync(${JSON.stringify(path.join(copy.root, "sent.txt"))}, process.argv[2] + "\\n");
console.log("  submitted buy Yes");
if (existsSync(${JSON.stringify(path.join(copy.root, "slept"))})) writeFileSync(${JSON.stringify(file("execute.lock"))}, process.pid + " " + new Date().toISOString()); // another executor, after the lid was closed for a night
if (existsSync(${JSON.stringify(path.join(copy.root, "no-end"))})) await new Promise(() => setInterval(() => {}, 1_000));
if (existsSync(${JSON.stringify(path.join(copy.root, "cleared"))})) writeFileSync(${JSON.stringify(file("pending.jsonl"))}, ""); // a person empties the queue while it is at work
// the PC goes off: whoever started this trade never hears how it went
if (existsSync(${JSON.stringify(path.join(copy.root, "power-cut"))})) process.kill(Number(readFileSync(${JSON.stringify(file("execute.lock"))}, "utf8").split(" ")[0]));
else endStep(step, "done");
`,
);
const sent = () => (existsSync(path.join(copy.root, "sent.txt")) ? readFileSync(path.join(copy.root, "sent.txt"), "utf8").trim().split("\n") : []);
const execute = async (args: string[] = ["--yes"], env: Record<string, string> = {}) => {
  const r = await copy.start("queue", ["execute", "--chain", "100", "--agent", "opus", ...args], { ...rpc.env, ...env });
  nobodyHas([file("execute.lock"), ...(existsSync(file("steps")) ? readdirSync(file("steps")).map((f) => path.join(file("steps"), f)) : [])]);
  return r;
};
/** Forgets what the test before this one left. */
const fresh = () => ["sent.txt", "power-cut", "no-end", "busy", "slept", "dies-first", "cleared", "agents/opus/.queue/pending.jsonl", "agents/opus/.queue/executed.jsonl", "agents/opus/.queue/execute.lock"].forEach((f) => rmSync(path.join(copy.root, f), { force: true }));

test("a trade that was cut off in the middle is not sent a second time, and the others still are", { timeout: 900_000 }, async () => {
  copy.write("agents/opus/.queue/pending.jsonl", [item("one", RAIN), item("two", SNOW)].map((i) => JSON.stringify(i) + "\n").join(""));
  copy.write("power-cut", "");
  const first = await execute();
  assert.deepEqual(sent(), [RAIN], first.out + first.err);
  assert.deepEqual([lines("pending.jsonl").map((q) => [q.id, !!q.startedAt]), lines("executed.jsonl")], [[["one", true], ["two", false]], []], "nobody could write down what became of it");

  rmSync(path.join(copy.root, "power-cut"));
  const second = await execute();
  assert.equal(second.status, 0, second.out + second.err);
  assert.deepEqual(sent(), [RAIN, SNOW], "it may be on the chain already, and this one adds to a position, so nothing else would stop it");
  assert.deepEqual([lines("pending.jsonl"), lines("executed.jsonl").map((q) => [q.id, q.status])], [[], [["one", "unverified"], ["two", "done"]]]);
  assert.match(lines("executed.jsonl")[0].reason, /^nobody can say yet whether it goes through\. Not done: buy Yes: it was sent \(0x(ab)+\) and may still happen\. It is not sent again$/);
});

test("a trade whose program Windows has ended before anything was sent is no failure: it stays queued, the others go on, and the next run sends it", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN), item("two", SNOW));
  copy.write("dies-first", "");
  const r = await execute();
  assert.equal(r.status, 8, r.out + r.err);
  assert.deepEqual([sent(), lines("executed.jsonl"), lines("pending.jsonl").map((q) => [q.id, q.startedAt])], [[], [], [["one", undefined], ["two", undefined]]]);
  assert.match(r.out, /^ {2}waits {4}one {2}something ended it from outside \(exit code 3221226505\), and nothing of it was sent\. It stays queued\r?$/m);
  assert.match(r.out.trim().split("\n").at(-1)!, /^NOT ALL {2}Some things could not be done just now: .*exit code 3221226505.* The next run tries again\.\r?$/);
  rmSync(path.join(copy.root, "dies-first"));
  assert.equal((await execute()).status, 0);
  assert.deepEqual([sent(), lines("executed.jsonl").map((q) => [q.id, q.status])], [[RAIN, SNOW], [["one", "done"], ["two", "done"]]]);
  assert.ok(!existsSync(file("steps")) || !readdirSync(file("steps")).length, "nothing is left to clear up");
});

test("a line that `queue add` did not write for this agent and this wallet, or that was carried out before, gets no further", { timeout: 900_000 }, async () => {
  fresh();
  const later = new Date(Date.now() + 86_400_000).toISOString();
  const REMOVED = addr(0xb3);
  copy.write("markets.json", JSON.stringify({ markets: [RAIN, SNOW, REMOVED].map((address) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name: address, active: address !== REMOVED, addedAt: "" })) }));
  put("executed.jsonl", { ...item("before", RAIN), executedAt: "", status: "done" });
  put(
    "pending.jsonl",
    null,
    5,
    ["x"],
    item("before", RAIN),
    item("twin", RAIN),
    item("twin", RAIN),
    { ...item("of fable", RAIN), agent: "fable" },
    { ...item("other wallet", RAIN), wallet: SNOW },
    { ...item("tomorrow", RAIN), createdAt: later },
    { ...item("no list", addr(0xdead)), kind: "unwind" },
    { ...item("to close", REMOVED), kind: "unwind", wallet: WALLET.toLowerCase() },
    { ...item("removed", REMOVED) },
    { ...item("", RAIN) },
    { ...item("no id", RAIN), id: undefined },
    { ...item("redeem", RAIN), kind: "redeem" },
    { ...item("chain", RAIN), chain: true },
    { ...item("size", RAIN), size: "1e3" },
    { ...item("outcome", RAIN), outcome: "0 --signer key" },
    { ...item("route", RAIN), route: "buy" },
    { ...item("sets", RAIN), kind: "unwind", sets: "all" },
    { ...item("pass", RAIN), pass: 5 },
    { ...item("prices", RAIN), prices: "high" },
    { ...item("options", RAIN), reasons: ["--own", "0=0.9", "--yes"] },
    { ...item("signs", RAIN), reasons: ["--own", "0=0.9\u001b[2J"] },
    { ...item("no numbers", RAIN), reasons: undefined },
    { ...item("begun", SNOW), startedAt: "just now" },
    { ...item("last", SNOW), allowAdd: "no" },
  );
  copy.write("src/unwind.ts", readFileSync(path.join(copy.root, "src", "trade-run.ts"), "utf8"));
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(sent(), [RAIN, REMOVED, SNOW], "the first of the twins, the position in a removed market, and the last: " + r.out);
  assert.match(r.out, /running {2}npm run trade -- \S+ --chain 100 --outcome 0 --route direct --size 1 --own 0=0\.9,1=0\.08 --bankroll 20 --expect-account \S+ --yes/, "with its numbers, and only true adds to a position");
  const filed = lines("executed.jsonl").slice(1).map((q) => [q.id, q.status, q.reason?.replace("not traded: ", "")]);
  assert.deepEqual(filed.filter(([, status]) => status === "done").map(([id]) => id), ["twin", "to close", "last"]);
  assert.deepEqual(filed.filter(([, status]) => !["done", "stale"].includes(status)), [["begun", "unverified", "its trade was started at just now and cut off in the middle, so it may have been sent. It is not sent again: the wallet shows whether it went through"]]);
  const why = Object.fromEntries(filed.filter(([, status]) => status === "stale").map(([id, , reason]) => [id, reason]));
  assert.deepEqual(why, {
    before: "it has been through the queue already, or is in it twice",
    twin: "it has been through the queue already, or is in it twice",
    "of fable": "it is a decision of another agent",
    "other wallet": "it was decided for another wallet",
    tomorrow: "its queue time (" + later + ") is still to come, so its age is unknown: re-plan instead",
    "no list": "its market is not on the list of markets",
    removed: "its market was taken off the list after this was queued",
    "": "it has no id",
    undefined: "it has no id",
    redeem: "its kind is neither trade nor unwind",
    chain: "its chain is not one that the bot trades on",
    size: "its size is not a number above 0",
    outcome: "its outcome is not a whole number",
    route: "its route is not one for this kind of market",
    sets: "its number of sets is not a number above 0",
    pass: "the pass it names is none",
    prices: "its prices are not a list of numbers",
    options: why.options?.startsWith("its reasons cannot be read: There is no option --yes here. There are --own, ") ? why.options : "",
    signs: "its reasons have signs in them that nobody sees",
    "no numbers": "nothing says what the agent thinks of this market, so nobody can judge whether the trade is worth it at the prices of now",
  });
  assert.deepEqual(lines("pending.jsonl"), []);
});

test("what a trade has left in the market above its own can be turned into money, although only the lower one is on the list; a new trade there cannot be made, and any other market stays out", { timeout: 900_000 }, async () => {
  fresh();
  const [ABOVE, BELOW, STRANGE] = [addr(0xc1), addr(0xc2), addr(0xc3)], token = (market: typeof RAIN, i: number) => rpc.tokenOf(100, market, i);
  for (const market of [ABOVE, STRANGE]) rpc.market(100, market), rpc.prices(100, market, [0.4, 0.57]);
  const condition = { id: ABOVE, marketName: "", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: [0, 1, 2].map((i) => token(ABOVE, i)), conditionId: `0x${"0".repeat(64)}` as const, payoutReported: false, payoutNumerators: [0n, 0n, 0n] };
  rpc.market(100, BELOW, { parentMarket: condition, parentOutcome: 0n, collateralToken: token(ABOVE, 0) });
  // somebody can send the wallet tokens of a market of their own
  rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "20", [token(ABOVE, 1)]: "3", [token(STRANGE, 1)]: "3" } });
  copy.write("markets.json", JSON.stringify({ markets: [RAIN, SNOW, BELOW].map((address) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name: address, active: address !== BELOW, addedAt: "" })) }));
  copy.write("src/unwind.ts", readFileSync(path.join(copy.root, "src", "trade-run.ts"), "utf8"));
  const queue = (...args: string[]) => copy.start("queue", [...args, "--chain", "100", "--agent", "opus"], rpc.env);
  const [rest, bet, strange] = [await queue("add-unwind", ABOVE), await queue("add", ABOVE, "--outcome", "0", "--route", "direct", "--size", "1", ...SURE), await queue("add-unwind", STRANGE)];
  assert.equal(rest.status, 0, rest.out + rest.err);
  for (const r of [bet, strange]) assert.deepEqual([r.status, /^OUT OF SCOPE: \S+ on Gnosis is not one of the markets this bot trades\..* Not queued\.\r?$/m.test(r.err)], [1, true], r.out + r.err);
  // a line that did not come through the front door is asked the same
  put("pending.jsonl", ...lines("pending.jsonl"), { ...item("strange", STRANGE), kind: "unwind" });
  const r = await execute();
  assert.deepEqual([r.status, sent()], [0, [ABOVE]], r.out + r.err);
  assert.deepEqual(lines("executed.jsonl").map((q) => [q.status, q.reason]), [["done", undefined], ["stale", "not traded: its market is not on the list of markets"]]);
  // that nobody can say just now what hangs on it is no reason to forget it (asked eight times it would take minutes to find that out)
  const purse = readFileSync(path.join(copy.root, "src", "purse.ts"), "utf8");
  assert.ok(purse.includes("let tries = 8;"));
  copy.write("src/purse.ts", purse.replace("let tries = 8;", "let tries = 1;"));
  put("pending.jsonl", { ...item("later", ABOVE), kind: "unwind" });
  rpc.down.add(100);
  const silent = await execute().finally(() => rpc.down.delete(100));
  assert.deepEqual([silent.status, sent(), lines("pending.jsonl").map((q) => q.id)], [8, [ABOVE], ["later"]], silent.out + silent.err);
  assert.match(silent.out, /^ {2}waits {4}later {2}it cannot be read just now whether a market of the list hangs on this one\. It stays queued\r?$/m);
});

test("what has settled is collected on every network of the list when none is named, also where a market is closed for new trades", async () => {
  const list = readFileSync(path.join(copy.root, "markets.json"), "utf8"), on = (chain: number, active: boolean) => ({ ref: RAIN, chain, address: RAIN, kind: "market", site: "app", name: "Rain", active, addedAt: "" });
  const looked = async (...more: string[]) => {
    const r = await copy.start("queue", ["redeem", "--dry-run", "--agent", "opus", ...more], rpc.env);
    assert.equal(r.status, 0, r.out + r.err);
    return [...r.out.matchAll(/^REDEEM {3}chain (\d+): /gm)].map((m) => Number(m[1]));
  };
  copy.write("markets.json", JSON.stringify({ markets: [on(8453, true), on(10, false)] }));
  assert.deepEqual([await looked(), await looked("--chain", "10")], [[100, 8453, 10], [10]]);
  copy.write("markets.json", "{");
  assert.deepEqual(await looked(), [100], "the list is damaged");
  copy.write("markets.json", list);
});

test("whoever has stopped the bot can still collect what has been won, with the line that the wallet shows; what the bot starts by itself sends nothing", { timeout: 900_000 }, async () => {
  fresh();
  copy.write("src/redeem.ts", 'import { appendFileSync } from "node:fs";\nappendFileSync(' + JSON.stringify(path.join(copy.root, "sent.txt")) + ', process.argv[2] + "\\n");\n');
  copy.write(".stopped", "now\n");
  const system = Object.entries(process.env).filter(([k]) => /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir)$/i.test(k)), env = { ...rpc.env, COLLECT: RAIN };
  /** as a person does it, through npm */
  const typed = (line: string) =>
    new Promise<{ status: number | null; said: string }>((done, fail) => {
      const child = spawn("npm run -s " + line, { cwd: copy.root, shell: true, windowsHide: true, timeout: 300_000, env: { ...Object.fromEntries(system), HOME: copy.root, USERPROFILE: copy.root, SEER_BOT_HOME: path.join(copy.root, "keys"), ...env } });
      let said = "";
      for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d: string) => (said += d));
      child.once("error", fail).once("close", (status) => done({ status, said }));
    });
  const own = await copy.start("queue", ["redeem", "--yes", "--chain", "100", "--agent", "opus"], env);
  assert.deepEqual([own.status, sent()], [5, []], own.out + own.err);
  const person = await typed("queue -- redeem --yes --chain 100 --agent opus");
  assert.deepEqual([person.status, sent(), lines("executed.jsonl").map((e) => [e.kind, e.status])], [0, [RAIN], [["redeem", "done"]]], person.said);
  // in approve mode nothing reaches the agent's own wallet, and it is said how it does
  const asks = (id: string) => copy.start("queue", ["redeem", "--yes", "--chain", "100", "--agent", id], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: addr(0xc1), npm_lifecycle_event: "queue" }), [has, none] = await Promise.all([asks("opus"), asks("fable")]), first = "Approve mode: resolved markets are collected with your wallet when you run `npm run approve`.";
  assert.deepEqual([has.status, has.out.trim(), none.status, none.out.trim(), sent()], [0, first + " What Opus's own wallet has won stays in there. To collect that: npm stop, then npm run setup -- --mode budget, and then this command again. Nothing trades until you type npm start. To be asked about every trade again afterwards: npm run setup -- --mode approve, and then npm start", 0, first, [RAIN]], has.err + none.err);
  // buying stays stopped, whoever types it
  put("pending.jsonl", item("one", SNOW));
  const buys = await typed("queue -- execute --yes --chain 100 --agent opus");
  assert.deepEqual([buys.status, sent(), lines("pending.jsonl").length], [5, [RAIN], 1], buys.said);
  rmSync(path.join(copy.root, ".stopped"));
});

test("whoever says yes to every trade and has stopped the bot still gets what they have won with npm run approve, and is asked about no trade", { timeout: 900_000 }, async () => {
  fresh();
  copy.write("src/redeem.ts", 'import { appendFileSync } from "node:fs";\nappendFileSync(' + JSON.stringify(path.join(copy.root, "sent.txt")) + ', process.argv[2] + "\\n");\n');
  copy.write(".stopped", "now\n");
  put("pending.jsonl", item("one", SNOW));
  // the browser wallet of the person, connected to the signer page
  const signer = http.createServer((_, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ account: WALLET, atomic: false, queued: 0, signed: 0, chainId: 100, pages: [] })));
  copy.write("signer.json", JSON.stringify({ port: await openAnywhere(signer), token: "t", pid: process.pid, chainId: 100 }));
  const approve = (typed: string, more: Record<string, string> = {}) =>
    copy.start("approve", [], { ...rpc.env, BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, SIGNER_FILE: path.join(copy.root, "signer.json"), BRIDGE_NO_BROWSER: "1", TYPED: typed, NODE_OPTIONS: "--import " + new URL("keyboard.ts", import.meta.url).href, ...more });
  try {
    const no = await approve("n", { COLLECT: RAIN });
    assert.deepEqual([no.status, sent()], [0, []], no.out + no.err);
    assert.match(no.out, /^The bot is stopped, so you are asked about no trade, only about what you have won\. To start it again: npm start\r?$/m);
    const yes = await approve("y", { COLLECT: RAIN });
    assert.deepEqual([yes.status, sent(), lines("executed.jsonl").map((e) => [e.kind, e.status]), lines("pending.jsonl").length], [0, [RAIN], [["redeem", "done"]], 1], yes.out + yes.err);
    const none = await approve("y");
    assert.deepEqual([none.status, sent().length, lines("pending.jsonl").length, none.out.trim().split(/\r?\n/).at(-1)], [2, 1, 1, "There is nothing to collect now."], none.out + none.err);
    const nobody = await copy.start("queue", ["redeem", "--yes", "--approve", "--chain", "100", "--agent", "opus"], { ...rpc.env, BOT_MODE: "approve", LIQUIDITY_WALLET: WALLET, COLLECT: RAIN });
    assert.deepEqual([nobody.status, sent().length], [2, 1], "an AI in a shell has no terminal: " + nobody.out + nobody.err);
    // these are the commands that such a person types, and npm start would start the bot with the change in it
    const why = "While Opus was at work this has changed: the bot's own program. So nothing of what it decided is sent, and the bot is stopped. If that was you, type: npm start. If not, put it back before that. The program: git stash -u";
    copy.write(".stopped", "2026-12-28T08:00:00.000Z\n" + why + "\n");
    const itself = await approve("y"), typed = await execute();
    assert.ok(itself.out.replaceAll("\r", "").startsWith(why + "\nUntil then you are asked about no trade, only about what you have won.\n"), itself.out + itself.err);
    assert.deepEqual([typed.status, typed.out.trim(), sent().length], [5, "STOPPED  " + why, 1], typed.out + typed.err);
  } finally {
    rmSync(path.join(copy.root, ".stopped"));
    await new Promise((r) => signer.close(r));
  }
});

test("what a person takes out of the queue while the executor is at work is not sent; the trade that ran just then is on the record all the same", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN), item("two", SNOW));
  copy.write("cleared", "");
  const r = await execute();
  assert.deepEqual([r.status, sent(), lines("executed.jsonl").map((q) => [q.id, q.status]), lines("pending.jsonl")], [0, [RAIN], [["one", "done"]], []], r.out + r.err);
  assert.match(r.out, /^ {2}gone {5}two {2}somebody has taken it out of the queue meanwhile, so it is not sent\r?$/m);
});

test("an option of the executor that cannot be read stops it before anything is touched", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN));
  for (const [option, value, says] of [["--unchanged-within", "2%", /--unchanged-within needs a number such as 0\.02/], ["--max", "all", /--max needs a whole number/], ["--max-age-min", "2h", /--max-age-min needs a number/], ["--queued-since", "noon", /--queued-since needs a time/], ["--minutes", "0", /--minutes needs a number of minutes/]] as const) {
    const r = await execute(["--yes", option, value]);
    assert.deepEqual([r.status, says.test(r.err)], [2, true], option + ": " + r.out + r.err);
  }
  assert.deepEqual([sent(), lines("pending.jsonl").length], [[], 1]);
});

test("a trade that could not have the wallet's turn stays in the queue, as one that was never started, and so does the rest", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN), item("two", SNOW));
  copy.write("busy", "");
  const r = await execute();
  assert.equal(r.status, 4, r.out + r.err);
  assert.match(r.err, /^BUSY {5}Another command is still sending from this wallet\. This trade and the rest stay queued\.\r?$/m);
  assert.deepEqual([lines("pending.jsonl"), lines("executed.jsonl")], [[item("one", RAIN), item("two", SNOW)].map((i, n) => ({ ...i, createdAt: lines("pending.jsonl")[n].createdAt })), []]);
  rmSync(path.join(copy.root, "busy"));
  assert.equal((await execute()).status, 0);
  assert.deepEqual(sent(), [RAIN, SNOW]);
});

test("an executor that is no longer the only one, after a night in which the PC slept, sends nothing more", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN), item("two", SNOW));
  copy.write("slept", "");
  const r = await execute();
  assert.deepEqual([r.status, sent(), lines("pending.jsonl").map((q) => q.id), lines("executed.jsonl").map((q) => [q.id, q.status])], [4, [RAIN], ["two"], [["one", "done"]]], r.out + r.err);
  assert.match(r.err, /^BUSY {5}This run is more than 3 hours old/m);
});

test("two agents with one wallet: neither sends, however it is started, and nor does the folder without an agent", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", item("one", RAIN));
  copy.write("agents/fable/agent.json", JSON.stringify({ wallet: WALLET.toLowerCase() }));
  try {
    const r = await execute();
    assert.deepEqual([r.status, sent(), lines("pending.jsonl").length], [2, [], 1], r.out);
    assert.match(r.err, /^Opus and Fable have the same wallet, 0x\S+\. Each agent needs one of its own: take it out of agents\/fable\/agent\.json, then run npm start\.\r?\n$/);
  } finally {
    rmSync(path.join(copy.root, "agents", "fable"), { recursive: true });
  }
  // the wallet the folder had when it was one bot is an agent's now, and still in .env
  const r = await copy.start("queue", ["execute", "--yes", "--chain", "100"], { ...rpc.env, LIQUIDITY_WALLET: WALLET });
  assert.equal(r.status, 2, r.out);
  assert.match(r.err, /^The wallet 0x\S+ is Opus's, and only that agent sends from it, within its own limits\. Add this: --agent opus\r?\n$/);
});

test("in approve mode a person is asked about the true cost, and never about a trade over MAX_TRADE", { timeout: 900_000 }, async () => {
  fresh();
  put("pending.jsonl", { ...item("big", RAIN), size: "100", usd: 1, wallet: SNOW, reasons: undefined }, { ...item("small", RAIN), size: "2", reasons: SURE, usd: 0.01, wallet: SNOW, note: "cheap\u001b[2A\nTRADE    nothing" });
  const r = await execute(["--dry-run", "--approve"], { BOT_MODE: "approve", LIQUIDITY_WALLET: SNOW });
  assert.match(r.out, /^ {2}not offered {2}\$1\.00 in "0x\w+": this trade takes \$100\.00 of new money \(one sDAI counts as \$1, .*limit is \$5 a trade \(MAX_TRADE\): 4\.95 or less would fit\.\r?$/m, r.out + r.err);
  assert.match(r.out, /^TRADE {4}Buy "Yes" \(outcome 0\)\r?\nPAYS {5}.+\r?\nCOSTS {4}2 sDAI for 4\.999 tokens, .+\r?\nMONEY {4}2 sDAI of new money leaves the wallet \(\$2\.00\)\./m);
  assert.match(r.out, /^WORTH {4}0\.9 by the agent's numbers \(0\.9\) and the pools' \(0\.4\) together: /m);
  assert.match(r.out, /^PRICE {4}Of outcome 0 now: 0\.4000\. When it was decided: none\.\r?$/m);
  assert.match(r.out, /^WHY {6}cheap \[2A TRADE nothing\r?$/m, "a note is one line, and cannot move the cursor to write over what is above it");
  assert.deepEqual([lines("pending.jsonl").map((q) => q.id), lines("executed.jsonl")], [["big", "small"], []], "a dry run changes nothing");
});

test("what the maker of a market has called it, or its answers, cannot write over what a person is asked", { timeout: 300_000 }, async () => {
  fresh();
  rpc.market(100, RAIN, { marketName: "Rain?\u001b[3A\u001b[J\r\nTRADE    nothing\u202E", outcomes: ["Yes\u001b[1G\u001b[2K", "No", "Invalid result"] });
  put("pending.jsonl", { ...item("one", RAIN), size: "2", reasons: SURE, wallet: SNOW });
  const r = await execute(["--dry-run", "--approve"], { BOT_MODE: "approve", LIQUIDITY_WALLET: SNOW });
  rpc.market(100, RAIN);
  const asked = r.out.split(/\r?\n/).filter((l) => /^(MARKET|TRADE|PRICE) /.test(l));
  // without the spaces: one may stand in the place of such a sign
  assert.deepEqual(asked.map((l) => l.replaceAll(" ", "")), ["MARKETRain?[3A[JTRADEnothing", 'TRADEBuy"Yes[1G[2K"(outcome0)', "PRICEOfoutcome0now:0.4000.Whenitwasdecided:none."], r.out + r.err);
  assert.ok(!/\p{Cf}|[^\P{Cc}\r\n]/u.test(r.out), JSON.stringify(r.out));
});

test("a trade that says nothing any more is ended, and nobody says that it failed: it may have been sent", { timeout: 900_000 }, async () => {
  fresh();
  const source = readFileSync(path.join(copy.root, "src", "queue.ts"), "utf8");
  // three seconds, but only once it has sent: on a busy PC it can take longer than that until it is up
  const limit = "(approving ? SILENT_MINUTES_IN_A_WALLET : SILENT_MINUTES) * 60_000";
  assert.ok(source.includes(limit) && source.includes("const SILENT_MINUTES = 20;"));
  copy.write("src/queue.ts", source.replace(limit, "(existsSync(" + JSON.stringify(path.join(copy.root, "sent.txt")) + ") ? 3_000 : 120_000)"));
  copy.write("no-end", "");
  copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify(item("three", RAIN)) + "\n");
  const r = await execute();
  assert.equal(r.status, 0, r.out + r.err);
  const last = lines("executed.jsonl").at(-1);
  assert.deepEqual([last.id, last.status, lines("pending.jsonl")], ["three", "unverified", []]);
  assert.match(last.reason, /buy Yes: it was sent \(0x(ab)+\) and may still happen/);
});

test("the time a PC sleeps is not counted against the trade it slept through", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  const gone = new Promise((r) => child.once("exit", r));
  const late = new Promise<void>((r) => endAfter(child.pid, 1_000, r));
  pause(2_000); // nothing of this program runs meanwhile, as on a PC that sleeps
  const awake = performance.now();
  assert.ok(alive(child.pid));
  await late;
  assert.ok(performance.now() - awake > 500, "it was ended the moment the PC woke");
  await gone;
});

test("whatever takes such a trade out of the queue, it is never written down as one that was not sent", () => {
  for (const status of ["stale", "repriced", "declined"] as const) {
    assert.deepEqual([unsent(item("a", RAIN), status, "why").status, unsent(item("a", RAIN), status, "why").reason], [status, "why"]);
    const cut = unsent({ ...item("a", RAIN), startedAt: "2026-12-24T12:00:00.000Z" }, status, "why");
    assert.equal(cut.status, "unverified");
    assert.match(cut.reason!, /it may have been sent/);
  }
});
