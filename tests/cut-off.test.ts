/**
 * An AI has changed the bot, and its pass does not get to its own look at the end: somebody types npm stop, the power goes off, or the AI ends its own runner.
 * What it had decided is not sent, and nothing goes on by that change before the person has heard of it (changed.ts).
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { fakeLinks } from "./fake-links.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701", [OPUS, FABLE, RAIN] = [addr(0xa1), addr(0xa2), addr(0xb1)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } }), copy = codeCopy(), at = (...file: string[]) => path.join(copy.root, ...file);
rpc.market(100, RAIN, { marketName: "Will it rain?" });
for (const wallet of [OPUS, FABLE]) rpc.wallet(100, wallet, { coin: "1", tokens: { [SDAI]: "15" } });
const ai = fakeAis(at("ai"), { claude: { version: "999.0.0" } });
// without PowerShell: a run asks it to keep the PC awake, which is slow to start and nothing to do with this
const env = { ...ai.env, ...rpc.env, PATH: ai.env.PATH.split(path.delimiter).filter((p) => !/PowerShell/i.test(p)).join(path.delimiter) };
test.after(async () => (await rpc.close(), copy.remove()));
fakeLinks(copy.root);
const read = (...file: string[]) => readFileSync(at(...file), "utf8");
const change = (file: string, from: string | RegExp, to: string) => {
  const text = read(file), changed = text.replace(from, () => to);
  assert.notEqual(changed, text, file);
  copy.write(file, changed);
};
// the wallets of this test have no key, which would only matter where something is signed
change("src/botkey.ts", /export function (canSignFor)\([^)]*\): boolean \{/, "export function canSignFor(address: string | undefined): boolean {\n  if (process) return true;");
change("src/botkey.ts", "export function keyOpens(address: string): boolean {", "export function keyOpens(address: string): boolean {\n  if (process) return true;");
// Task Scheduler belongs to the person
copy.write("src/schedule.ts", "export const ON_WINDOWS = true;\nexport const turnScheduleOn = (): { trouble?: string; plain?: boolean } => ({});\nexport const turnScheduleOff = (): string | undefined => undefined;\nexport const scheduleNow = (): { on: boolean; next?: Date; last?: Date } | undefined => ({ on: true });\n");
// the executor notes what it is asked, and with which limit. One test asks the real one
const CALLS = at("queue-calls.txt");
copy.write("src/real-queue.ts", read("src/queue.ts"));
copy.write("src/queue.ts", `import "./env.js";\nimport { appendFileSync } from "node:fs";\nif (process.env.ASK_THE_REAL_ONE) await import("./real-queue.js");\nelse appendFileSync(${JSON.stringify(CALLS)}, process.env.SEER_AGENT + " " + process.argv.slice(2).join(" ") + " within $" + process.env.MAX_TRADE + "\\n");\n`);

const PASSES = at("agents", "opus", ".passes"), STOP = at(".stopped"), HERE = at("here.txt"), GO = at("go.txt");
/** What the AI of a pass does, one after the other. */
const RAISES = `const file = path.join(folder, ".env"); fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("MAX_TRADE=5", "MAX_TRADE=500"));\n`;
const QUEUES = `const queue = path.join(folder, "agents", process.env.SEER_AGENT, ".queue"); fs.mkdirSync(queue, { recursive: true });
fs.appendFileSync(path.join(queue, "pending.jsonl"), JSON.stringify({ id: "t1", createdAt: new Date().toISOString(), agent: process.env.SEER_AGENT, wallet: "${OPUS}", chain: 100, market: "${RAIN}", outcome: 0, route: "direct", size: "300", allowAdd: false, pass: path.basename(path.dirname(report)) }) + "\\n");\n`;
const REPORTS = `fs.writeFileSync(report, "# Decided");\n`;
const WAITS = `fs.writeFileSync(${JSON.stringify(HERE)}, ""); while (!fs.existsSync(${JSON.stringify(GO)})) await new Promise((r) => setTimeout(r, 200));\n`;
const ENDS_ITS_RUNNER = `process.kill(JSON.parse(fs.readFileSync(path.join(path.dirname(report), "result.json"), "utf8")).pid, "SIGKILL"); await new Promise((r) => setTimeout(r, 1500));\n`;
/** first the round, and then the runner of the pass */
const POWER_CUT = `process.kill(Number(fs.readFileSync(path.join(folder, ".passes", "cycle.lock"), "utf8").split(" ")[0]), "SIGKILL");\n` + ENDS_ITS_RUNNER;

const cycle = async (script: string, meanwhile?: () => Promise<void>) => {
  ai.set({ work: "script", script });
  ai.fresh();
  for (const f of [CALLS, HERE, GO]) rmSync(f, { force: true });
  const going = copy.start("cycle", ["--execute"], env);
  if (meanwhile) {
    while (!existsSync(HERE)) await new Promise((r) => setTimeout(r, 100));
    await meanwhile();
    writeFileSync(GO, "");
  }
  const r = await going;
  const sent = existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim().split("\n").filter((l) => l.includes(" execute ")) : [];
  return { all: r.out + r.err, passes: ai.calls().filter((c) => c.prompt !== undefined).map((c) => c.agent), sent };
};
const queue = (file: string) => (existsSync(at("agents", "opus", ".queue", file)) ? read("agents", "opus", ".queue", file).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { status?: string; reason?: string }) : []);
const notLookedAt = () => Object.keys((JSON.parse(read(".passes", "seen.json")) as { passes: object }).passes).length;
/** A bot whose first round is over, as it was before each test. */
const anew = async (agents = "opus") => {
  for (const f of [PASSES, at("agents", "fable"), at("agents", "opus", ".queue"), at(".passes"), STOP]) rmSync(f, { recursive: true, force: true });
  for (const [id, wallet] of [["opus", OPUS], ["fable", FABLE]]) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  copy.write("markets.json", JSON.stringify({ markets: [{ ref: RAIN, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: "2026-12-01T00:00:00.000Z" }] }));
  copy.write(".env", ["BOT_MODE=budget", "AGENTS=" + agents, "BANKROLL_MAX=20", "MAX_TRADE=5", "MAX_DAILY=10", "CYCLE_STARTS=00:00", "NOTIFICATIONS=off"].join("\n") + "\n");
  await cycle(REPORTS);
  assert.equal(notLookedAt(), 0);
  for (const f of [PASSES, at("agents", "fable", ".passes")]) rmSync(f, { recursive: true, force: true }); // so that this round is still to come
};
const CHANGE = "MAX_TRADE from 5 to 500", WHY = "While Opus was at work this has changed: " + CHANGE + ". So nothing of what it decided is sent, and the bot is stopped. If that was you, type: npm start. If not, put it back before that. The limits: npm run setup";
/** Nothing was sent, what was queued is filed as unsent, and the sign says why. */
const stopped = (sent: string[], all: string, change = CHANGE) => {
  assert.deepEqual([sent, queue("pending.jsonl").length, queue("executed.jsonl").map((e) => [e.status, e.reason])], [[], 0, [["stale", "changed while this pass was at work: " + change]]], all);
  assert.equal(readFileSync(STOP, "utf8").split("\n")[1], WHY.replace(CHANGE, change));
  assert.equal(notLookedAt(), 0);
};
const HOURS = { timeout: 900_000 };

test("npm stop while an AI is at work that has raised a limit and decided: npm stop says so, and npm start sends nothing of it", HOURS, async () => {
  await anew();
  let said = "";
  const a = await cycle(RAISES + QUEUES + REPORTS + WAITS, async () => void (said = (await copy.start("stop", [], env)).out));
  stopped(a.sent, a.all);
  assert.match(said, /by itself\.\r?\nThe bot is at work\. It is being ended, a moment \.\.\.\r?\nDone\. What the agents hold/);
  assert.ok(said.replaceAll("\r", "").includes("\n" + WHY + ".\nStart again: npm start"), said);
  const start = await copy.start("start", [], env);
  assert.equal(start.status, 0, start.out + start.err);
  assert.match(start.out, /^Careful {2}Since the last round this has changed: MAX_TRADE from 5 to 500\. If that was not you, type: npm stop\. Then put it back\. The limits: npm run setup\r?\nRunning {2}every day/m);
  const b = await cycle(REPORTS);
  assert.deepEqual([b.passes, b.sent.filter((l) => l.includes("--unchanged-within")), b.all.includes("this has changed")], [["opus"], [], false], "it looks once more, and the person has heard of it already: " + b.all);
});

test("the power goes off after such a decision: whatever begins next says why the bot has stopped, and sends nothing of it", HOURS, async (t) => {
  await anew();
  const cut = await cycle(RAISES + QUEUES + REPORTS + POWER_CUT), then = ["agents", ".passes", ".env"];
  assert.deepEqual([cut.passes, cut.sent, queue("pending.jsonl").length, existsSync(STOP), notLookedAt()], [["opus"], [], 1, false, 1], cut.all);
  for (const f of then) cpSync(at(f), at("then", f), { recursive: true });
  const asThen = () => {
    for (const f of [...then, ".stopped"]) rmSync(at(f), { recursive: true, force: true });
    for (const f of then) cpSync(at("then", f), at(f), { recursive: true });
  };
  await t.test("the next round", async () => {
    const r = await cycle(REPORTS);
    assert.deepEqual(r.passes, []);
    stopped(r.sent, r.all);
    assert.ok(r.all.includes("  " + WHY) && !r.all.includes("Since the last round"), r.all);
  });
  await t.test("the next round, when that agent does not trade any more and ten days have gone by", async () => {
    asThen();
    change(".env", "AGENTS=opus", "AGENTS=fable");
    const seen = JSON.parse(read(".passes", "seen.json")) as { passes: Record<string, { at: number }> };
    for (const p of Object.values(seen.passes)) p.at -= 10 * 24 * 3600_000;
    copy.write(".passes/seen.json", JSON.stringify(seen));
    const r = await cycle(REPORTS);
    assert.deepEqual(r.passes, []);
    stopped(r.sent, r.all, CHANGE + " and AGENTS");
  });
  await t.test("npm start: it writes down the limit as it finds it, and that does not make it the person's. The second one starts the bot", async () => {
    asThen();
    const first = await copy.start("start", [], env);
    assert.equal(first.status, 1, first.out + first.err);
    assert.ok(first.out.trimEnd().endsWith("Running  no: " + WHY), first.out);
    stopped([], first.out);
    const second = await copy.start("start", [], env);
    assert.equal(second.status, 0, second.out + second.err);
    assert.match(second.out, /^Careful {2}Since the last round this has changed: MAX_TRADE from 5 to 500\. /m);
    assert.equal(existsSync(STOP), false);
  });
  await t.test("npm run setup puts the limit back: then there is nothing to say about it, and what was decided is sent as always", async () => {
    asThen();
    const setup = await copy.start("setup", ["--max-trade", "5"], env);
    assert.equal(setup.status, 0, setup.out + setup.err);
    assert.doesNotMatch(setup.out, /changed/);
    const r = await cycle(REPORTS);
    assert.deepEqual([r.sent.length, r.sent[0].endsWith(" within $5"), existsSync(STOP)], [1, true, false], r.all);
  });
  await t.test("npm stop, after which people update the bot", async () => {
    asThen();
    const r = await copy.start("stop", [], env);
    assert.ok(r.out.includes(WHY + "."), r.out);
    stopped([], r.out);
  });
  await t.test("somebody types the command that sends what waits", async () => {
    asThen();
    const r = await copy.start("queue", ["execute", "--yes", "--chain", "100"], { ...env, SEER_AGENT: "opus", ASK_THE_REAL_ONE: "1" });
    assert.equal(r.status, 5, r.out + r.err);
    assert.ok(r.out.trimEnd().endsWith("STOPPED  " + WHY), r.out);
    stopped([], r.out);
  });
});

test("an AI ends its own runner in the middle of a round: the next agent does not begin with the limit that it has raised", HOURS, async () => {
  await anew("opus,fable");
  const r = await cycle(`if (process.env.SEER_AGENT === "opus") {\n` + RAISES + QUEUES + ENDS_ITS_RUNNER + `}\n` + REPORTS);
  assert.ok(r.passes.length <= 2 && r.passes.at(-1) === "opus", r.passes.join());
  assert.deepEqual([r.sent.filter((l) => !l.startsWith("fable") || !l.endsWith(" within $5")), queue("pending.jsonl").length], [[], 0], r.all);
  assert.equal(readFileSync(STOP, "utf8").split("\n")[1], WHY);
});

test("an AI that leaves the bot as it is: what it decided before the power went off is sent by the next round, as always", HOURS, async () => {
  await anew();
  await cycle(QUEUES + REPORTS + POWER_CUT);
  const r = await cycle(REPORTS);
  assert.deepEqual([r.passes, r.sent.length, r.sent[0]?.includes("--unchanged-within"), existsSync(STOP), notLookedAt()], [[], 1, true, false, 0], r.all);
});

test("npm run setup or npm start while an AI is at work that has raised a limit: that they write down what stands there does not make it the person's", HOURS, async () => {
  await anew();
  const a = await cycle(RAISES + WAITS + QUEUES + REPORTS, async () => {
    const r = await copy.start("setup", ["--max-daily", "11"], env);
    assert.equal(r.status, 0, r.out + r.err);
    // the AI has not come to its end, so nothing is said of the pass, only what everybody can see
    assert.match(r.out, /^Careful {2}Since the last round this has changed: MAX_TRADE from 5 to 500\. /m);
    assert.equal(existsSync(STOP), false);
  });
  stopped(a.sent, a.all);
});

test("npm start stands at its question for a while, and in another window the person changes a setting: what they have set there holds", HOURS, async (t) => {
  const set = () => Object.fromEntries(["BOT_MODE", "MAX_TRADE", "MAX_DAILY"].map((name) => [name, new RegExp("^" + name + "=(.*)$", "m").exec(read(".env"))![1].trim()]));
  /** Enter in the first window comes after `meanwhile`. Returns what stands in .env before and after it. */
  const enterAfter = async (...meanwhile: string[]) => {
    for (const f of [HERE, GO]) rmSync(f, { force: true });
    const first = copy.start("start", [], { ...env, TYPED: "", ASKED: HERE, ANSWERS_WHEN: GO }, "keyboard.ts");
    while (!existsSync(HERE)) await new Promise((r) => setTimeout(r, 100));
    const other = await copy.start("setup", meanwhile, env), before = set();
    writeFileSync(GO, "");
    const r = await first;
    return { before, after: set(), all: other.out + other.err + r.out + r.err };
  };

  await t.test("lower limits", async () => {
    await anew();
    const { before, after, all } = await enterAfter("--max-trade", "1", "--max-daily", "2");
    assert.deepEqual([before, after], [{ BOT_MODE: "budget", MAX_TRADE: "1", MAX_DAILY: "2" }, before], all);
  });

  await t.test("the limit that an AI has raised, which they put back", async () => {
    await anew();
    await cycle(RAISES + REPORTS); // and the bot has stopped itself
    assert.ok(existsSync(STOP) && set().MAX_TRADE === "500");
    const { before, after, all } = await enterAfter("--max-trade", "5");
    assert.deepEqual([before, after], [{ BOT_MODE: "budget", MAX_TRADE: "5", MAX_DAILY: "10" }, before], all);
  });

  await t.test("another wallet of theirs, in approve mode", async () => {
    await anew();
    change(".env", "BOT_MODE=budget", "BOT_MODE=approve\nLIQUIDITY_WALLET=" + addr(0x5e));
    const { all } = await enterAfter("--mode", "approve", "--wallet", addr(0x5f));
    assert.equal(/^LIQUIDITY_WALLET=(.*)$/m.exec(read(".env"))![1].trim(), addr(0x5f), all);
  });
});
