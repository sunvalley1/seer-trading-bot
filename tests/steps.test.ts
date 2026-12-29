/** What a command writes down of what it sends, and how it is read afterwards. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";
import type { Hex } from "viem";
import { sumUp } from "../src/fate.js";
import { beginStep, cameToNothing, endStep, goesOn, noteEnd, noteHash, notePlan, noteSpend, openSteps, readRun, stepOf, stepsOf, Stopped, type Step } from "../src/steps.js";
import { codeCopy } from "./code-copy.js";
import { addr } from "./fake-rpc.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "seer-steps-"));
const copy = codeCopy();
test.after(() => (rmSync(dir, { recursive: true, force: true }), copy.remove()));
const [TOKEN, ROUTER, WALLET] = [addr(1), addr(2), addr(3)];
const allow = (label: string) => ({ label, to: TOKEN, does: "0x095ea7b3" as Hex }), call = (label: string) => ({ label, to: ROUTER, does: "0x12345678" as Hex });
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
let file = "", n = 0;
beforeEach(() => {
  file = path.join(dir, ++n + ".jsonl");
  writeFileSync(file, "");
  process.env.SEER_STEPS = file;
  openSteps("trade");
});
const begin = (p: ReturnType<typeof call>, nonce?: number) => beginStep({ ...p, nonce, chain: 100, wallet: WALLET });

test("each step is there before anybody is given it, with every version that was signed and what became of it", () => {
  assert.equal(process.env.SEER_STEPS, undefined, "a command that this one starts has steps of its own");
  notePlan([allow("approve"), call("split")]);
  noteSpend("abc");
  const a = begin(allow("approve"), 7);
  noteHash(a, hash(1));
  endStep(a, "done", hash(1), { [TOKEN]: "5" });
  const s = begin(call("split"), 8);
  noteHash(s, hash(2));
  noteHash(s, hash(3));
  assert.equal(stepOf(hash(2))?.step, s);
  const run = readRun(file)!;
  assert.deepEqual([run.pid, run.chain, run.wallet, run.spends, run.plan.map((p) => p.label)], [process.pid, 100, WALLET, ["abc"], ["approve", "split"]]);
  assert.deepEqual(run.steps.map((s) => [s.label, s.nonce, s.hashes, s.is, s.changes]), [["approve", 7, [hash(1)], "done", { [TOKEN]: "5" }], ["split", 8, [hash(2), hash(3)], undefined, undefined]]);
  assert.equal(stepOf(hash(1)), undefined, "its end is known");
  assert.equal(cameToNothing(run), false, "the split may still happen");
  endStep(s, "taken back");
  assert.equal(cameToNothing(readRun(file)!), true, "a permission moves no money");
});

test("how a command ended is its own word, and one that was ended from outside has none", () => {
  assert.deepEqual([readRun(file)!.up, readRun(file)!.ended], [true, undefined]);
  noteEnd(3, "REFUSED  too dear");
  assert.deepEqual(readRun(file)!.ended, { code: 3, said: "REFUSED  too dear" });
  // whoever started it has given it up, and its file is gone: it does not come back for this
  rmSync(file);
  noteEnd(1, "late");
  assert.equal(readRun(file), undefined);
});

test("a line that a power cut or a full disk has cut short takes nothing else with it", () => {
  const a = begin(call("split"), 1);
  noteHash(a, hash(1));
  writeFileSync(file, readFileSync(file, "utf8") + '{"step":0,"is":"do');
  assert.deepEqual(readRun(file)!.steps.map((s) => [s.label, s.is]), [["split", undefined]]);
  // it was the disk that was full for a moment, and the command goes on
  noteHash(begin(call("sell"), 2), hash(2));
  assert.deepEqual(readRun(file)!.steps.map((s) => [s.label, s.hashes]), [["split", [hash(1)]], ["sell", [hash(2)]]]);
});

test("an exit that goes in rounds: what counts is whether the last round came to its end, and that anything has moved at all", () => {
  const round = (labels: string[], done: number): Step[] => {
    notePlan(labels.map(call));
    for (const l of labels.slice(0, done)) endStep(begin(call(l), 1), "done", hash(1), { [TOKEN]: "1" });
    return readRun(file)!.steps;
  };
  round(["merge 5", "sell Yes"], 2);
  const run = () => readRun(file)!, up = () => sumUp(run().steps, run().plan.map((p) => p.label));
  assert.equal(up().is, "all");
  round(["merge 5", "sell No"], 1);
  assert.deepEqual([run().steps.map((s) => !!s.earlier), up().is, up().rest, up().changes], [[true, true, false], "part", ["sell No"], { [TOKEN]: 3n }]);
  round(["merge 5"], 0);
  assert.deepEqual([up().is, up().rest], ["part", ["merge 5"]], "a step of the same name in an earlier round is another one");
});

test("several calls that a wallet was asked to send as one are one step, and all of them happen or none", () => {
  notePlan([allow("approve"), call("split"), call("sell")]);
  const s = beginStep({ label: "3 calls", to: WALLET, does: "0x", calls: [allow("approve"), call("split"), call("sell")], next: 4, chain: 100, wallet: WALLET });
  const up = () => sumUp(readRun(file)!.steps, ["split", "sell"]);
  assert.deepEqual([up().is, up().rest, up().open.length], ["nothing", ["split", "sell"], 1]);
  endStep(s, "done", hash(1), {});
  assert.deepEqual([up().is, up().rest], ["all", []]);
});

test("once whoever started a command has given it up, it sends nothing more", () => {
  begin(call("split"), 1);
  rmSync(file);
  assert.throws(() => begin(call("sell"), 2), (e: Error) => e instanceof Stopped && /what started this has given it up meanwhile/.test(e.message));
  assert.ok(!existsSync(file));
});

test("a command counts as still going while its program lives and it writes, and not after the PC was started again", () => {
  begin(call("split"), 1);
  const run = readRun(file)!;
  assert.equal(goesOn(run), true);
  assert.equal(goesOn({ ...run, pid: undefined }), false);
  const set = (hours: number) => utimesSync(file, new Date(), new Date(Date.now() - hours * 3600_000));
  set(3);
  assert.equal(goesOn(run), false, "nobody waits for hours inside a trade");
  set(os.uptime() / 3600 + 1);
  assert.equal(goesOn(run), false, "another program has its number now");
});

test("every start of an item has a file of its own, whatever its id is", () => {
  const name = (id: string, startedAt: string) => path.basename(stepsOf({ id, startedAt }));
  assert.equal(name("a-1", "2026-12-24T20:00:00.000Z"), "a-1-2026-12-24T20-00-00-000Z.jsonl");
  assert.notEqual(name("a-1", "2026-12-24T20:00:00.000Z"), name("a-1", "2026-12-24T20:00:01.000Z"));
  assert.match(name("../../a", "2026-12-24T20:00:00.000Z"), /^[0-9a-f]{32}\.jsonl$/, "an id comes from a file that an AI can write");
});

test("a command that a person types: what it had written down as spent is taken back when nothing has left, and its steps are kept only while something is open", { timeout: 600_000 }, async () => {
  copy.write(".env", "BOT_MODE=budget\nMAX_TRADE=5\nMAX_DAILY=10\n");
  copy.write("src/typed.ts", `import { recordSpend, spentLastDay } from "./limits.js";
import { startRunLog } from "./runlog.js";
import { beginStep, endStep, noteHash } from "./steps.js";
startRunLog("trade");
recordSpend({ chain: 100, market: "0x1", route: "split", size: 2, usd: 2 });
const step = (label, does) => beginStep({ label, to: "0x0000000000000000000000000000000000000001", does, nonce: 1, chain: 100, wallet: "0x0000000000000000000000000000000000000003" });
endStep(step("approve", "0x095ea7b3"), "done");
const how = process.env.HOW;
if (how !== "nothing") { const s = step("split", "0x12345678"); noteHash(s, "0x" + "1".repeat(64)); if (how !== "open") endStep(s, how); }
process.exit(1);
`);
  const queue = path.join(copy.root, ".queue");
  for (const [how, usd, files] of [["nothing", 0, 0], ["failed", 0, 0], ["done", 2, 0], ["open", 2, 1]] as const) {
    rmSync(queue, { recursive: true, force: true });
    const r = await copy.start("typed", ["--yes"], { HOW: how, SEER_BOT_HOME: path.join(copy.root, "home") });
    const lines = readFileSync(path.join(queue, "spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => !l.fee), undone = lines.flatMap((l) => l.undoes ?? []);
    assert.deepEqual([lines.filter((l) => !undone.includes(l.id)).reduce((a, l) => a + l.usd, 0), readdirSync(path.join(queue, "steps")).length], [usd, files], how + ": " + r.out + r.err);
  }
});
