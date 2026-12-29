/** The bot on GitHub when somebody cancels a run while a trade is under way: that trade is finished, or the record says that it was begun. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { all, BOTH_ON_THE_LIST, onGitHub, opus, recordOf, SAVE, SAY, SDAI, secrets, SEND, shapeOf, steps, trade } from "./cloud-scene.js";
import { inParts } from "./parts.js";

const test = inParts(2);
/** what the first of the two leaves behind, as it says itself, is what the second one begins with */
const [before, between] = [recordOf({ over: [["2", "done"]], spent: [2] }), recordOf({ over: [["2", "done"], ["3", "done"]], waits: "1", spent: [2, 3] })];
const { gh, rpc, record, goOn, close } = await onGitHub({ ...BOTH_ON_THE_LIST, ...(process.env.PART === "2" ? between : before) });
test.after(close);
rpc.wallet(100, opus.address, { coin: "1", tokens: { [SDAI]: "15" } });
/** nobody else has a part in this */
const alone = { secrets, vars: { AGENTS: "opus" } };

test("a run that is cancelled in the middle of a trade: that one is finished, although nobody hears of it any more, and the record knows", { timeout: 3_600_000 }, async () => {
  // the second adds to what the first one buys, and both together are no more than one market may take
  gh.ais.set({ work: { opus: "trade", "opus:10": "report" }, queue: [trade("3"), [...trade("1"), "--allow-add"]] });
  const r = await gh.run({ event: "schedule", ...alone, cancel: { step: SEND, at: /sending 3/ }, hears: (log) => /A trade is still under way/.test(log) && writeFileSync(goOn, "") });
  assert.equal(r.conclusion, "cancelled", all(r));
  assert.deepEqual([steps(r, "finish")[SEND], steps(r, "finish")[SAVE], steps(r, "finish")[SAY]], ["cancelled", "success", "success"]);
  assert.deepEqual([record("opus", "executed").map((e) => [e.size, e.status]), record("opus", "spend").map((s) => s.usd)], [[["2", "done"], ["3", "done"]], [2, 3]], all(r));
  assert.deepEqual(record("opus", "pending").map((w) => [w.size, w.startedAt]), [["1", undefined]], "no other is begun: " + all(r));
  assert.match(r.page, /- Gnosis: looked, and 1 trade sent and 1 trade not sent \(the next run decides again\)\./);
});

test("a run that is cancelled, and all its programs ended in the middle of a trade: the record has that one as begun, with what it can have cost", { timeout: 3_600_000 }, async () => {
  gh.ais.set({ work: { opus: "trade", "opus:10": "report" }, queue: [trade("3")] });
  const r = await gh.run({ event: "schedule", ...alone, cancel: { step: SEND, at: /sending 3/, all: true } });
  assert.deepEqual([r.conclusion, steps(r, "finish")[SEND], steps(r, "finish")[SAVE], steps(r, "finish")[SAY]], ["cancelled", "cancelled", "success", "success"], all(r));
  assert.deepEqual([record("opus", "pending").map((w) => [w.size, typeof w.startedAt]), record("opus", "executed").map((e) => [e.size, e.status]), record("opus", "spend").map((s) => s.usd)], [[["3", "string"]], [["2", "done"], ["3", "done"], ["1", "stale"]], [2, 3, 3]], all(r));
  assert.match(r.page, /- Gnosis: looked, and 1 trade begun, of which nobody could tell yet whether it went through \(the bot asks the network about it before it trades again\)\./);
  // it is what cloud-refused.test.ts begins with
  const pending = "agents/opus/.queue/pending.jsonl", was = recordOf({ begun: ["3"] });
  assert.deepEqual(shapeOf(gh.read(pending)), shapeOf(was[pending]));
  assert.deepEqual(gh.files().filter((f) => f.startsWith("agents/opus/.queue/")).sort(), Object.keys(was).filter((f) => f.startsWith("agents/opus/.queue/")).sort());
  assert.ok(!/left out/.test(r.page) && /not new   1 trade from before/.test(r.log), "the one that waits since the run before is nothing that Opus handed over: " + r.page);
});
