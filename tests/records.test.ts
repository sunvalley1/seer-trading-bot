import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { cycleStartAt, cycleTimes, nextCycleAt, passMinutes } from "../src/records.js";

const TIMES = ["11:00", "21:00"];
const at = (text: string) => new Date(text); // local time, as a person's clock shows it

test("a round lasts from one time of day to the next, over midnight too", () => {
  for (const [now, start, next] of [
    ["2026-12-23T12:25", "2026-12-23T11:00", "2026-12-23T21:00"],
    ["2026-12-23T11:00", "2026-12-23T11:00", "2026-12-23T21:00"],
    ["2026-12-23T23:59", "2026-12-23T21:00", "2026-12-24T11:00"],
    ["2026-12-24T03:00", "2026-12-23T21:00", "2026-12-24T11:00"],
    ["2027-01-01T10:59", "2026-12-31T21:00", "2027-01-01T11:00"],
  ]) {
    assert.deepEqual(cycleStartAt(at(now), TIMES), at(start), now);
    assert.deepEqual(nextCycleAt(at(now), TIMES), at(next), now);
  }
  assert.deepEqual(cycleStartAt(at("2026-12-23T08:00"), ["09:30"]), at("2026-12-22T09:30"), "one round a day");
});

test("the times are read in any order and spelling; a list that is no list of times falls back to the usual two", () => {
  assert.deepEqual(cycleTimes("21:00, 9:30 21:00"), ["09:30", "21:00"]);
  const said: string[] = [];
  const { error } = console;
  console.error = (line: string) => void said.push(line);
  try {
    for (const text of ["noon", "25:00", "11:00,late", ","]) assert.deepEqual(cycleTimes(text), TIMES, text);
  } finally {
    console.error = error;
  }
  assert.deepEqual(said, ["CYCLE_STARTS in .env is not a list of times like 11:00,21:00, so these two are used. To change them: npm run setup"], "said once");
});

test("a long list of markets gets more time, up to two and a half hours", () => {
  const { PASS_TIMEOUT_MIN } = process.env;
  delete process.env.PASS_TIMEOUT_MIN;
  assert.deepEqual([1, 10, 40, 98, 500].map(passMinutes), [60, 60, 90, 148, 150]);
  process.env.PASS_TIMEOUT_MIN = "20";
  assert.equal(passMinutes(98), 20);
  if (PASS_TIMEOUT_MIN === undefined) delete process.env.PASS_TIMEOUT_MIN;
  else process.env.PASS_TIMEOUT_MIN = PASS_TIMEOUT_MIN;
});

const copy = codeCopy();
test.after(() => copy.remove());

test("what an agent's passes say about the round: decided, to be tried again, or not even an attempt", () => {
  const pass = (minutesAgo: number, chain: number, result: object | undefined, report = false) => {
    const name = new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/[:.]/g, "-") + "-chain" + chain;
    const dir = path.join(copy.root, "agents", "sol", ".passes", name);
    mkdirSync(dir, { recursive: true });
    if (result) writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
    if (report) writeFileSync(path.join(dir, "report.md"), "decided");
    return dir;
  };
  pass(50, 100, { status: "finished", exitedAt: "x" }, true);
  pass(40, 100, { status: "failed", exitedAt: "x" });
  pass(30, 10, { status: "finished", exitedAt: "x", pid: 1 }, true);
  pass(20, 10, { status: "usage limit", exitedAt: "x" });
  pass(10, 8453, { status: "finished", exitedAt: "x", setAsideAt: "y" }, true);
  writeFileSync(path.join(pass(5, 1, undefined), "prompt.md"), "only a look at the prompt");
  pass(4, 1, { status: "running", pid: process.pid });
  copy.write("src/look.ts", `
    import "./env.js";
    import * as it from "./records.js";
    const start = new Date(Date.now() - 3600_000);
    const all = it.passesOf("sol");
    console.log(JSON.stringify({
      seen: all.map((p) => [p.chain, p.status, p.report, it.isAttempt(p), it.running(p)]),
      over: [100, 10, 8453, 1].map((c) => it.roundIsOver("sol", c, start)),
      next: it.roundIsOver("sol", 10, new Date()),
      since: it.passesOf("sol", Date.now() - 25 * 60_000).length,
      other: it.passesOf("opus").length,
    }));`);
  const r = copy.run("look");
  assert.equal(r.err, "");
  const { seen, over, next, since, other } = JSON.parse(r.out);
  assert.deepEqual(seen, [
    [100, "finished", true, true, false],
    [100, "failed", false, true, false],
    [10, "finished", true, true, false],
    [10, "usage limit", false, false, false],
    [8453, "finished", true, true, false],
    [1, "running", false, true, true],
  ]);
  // Gnosis: the later attempt did not decide. Optimism: the AI plan's limit is no attempt, so what was decided before stands.
  // Base: decided, then set aside because its markets had moved. Ethereum: still at it.
  assert.deepEqual(over, [false, true, false, false]);
  assert.deepEqual([next, since, other], [false, 3, 0]);
});
