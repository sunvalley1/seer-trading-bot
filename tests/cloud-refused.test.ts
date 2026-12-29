/** The bot on GitHub when GitHub does not take what a run wants to keep: nothing is sent that nobody would know of later, and nothing twice. */
import assert from "node:assert/strict";
import { all, BOTH_ON_THE_LIST, onGitHub, opus, outcomes, recordOf, SDAI, secrets, SEND, shapeOf, sizeOf, steps, trade } from "./cloud-scene.js";
import { inParts } from "./parts.js";

const test = inParts(3), was = { over: [["2", "done"], ["3", "done"], ["1", "stale"]] as Array<[string, string]>, spent: [2, 3, 3] };
/** what the second of the three leaves behind, as it says itself, is what the third one begins with */
const [atFirst, afterwards] = [recordOf({ ...was, begun: ["3"] }), recordOf({ ...was, begun: ["3", "1"], held: 2 })];
const { gh, rpc, sent, record, keepsSecrets, close } = await onGitHub({ ...BOTH_ON_THE_LIST, ...(process.env.PART === "3" ? afterwards : atFirst) });
test.after(close);
rpc.wallet(100, opus.address, { coin: "1", tokens: { [SDAI]: "15" } });
/** nobody else has a part in this */
const alone = { secrets, vars: { AGENTS: "opus" } };

test("GitHub does not take the record: nothing new is sent, and nothing that was begun before is sent again", { timeout: 3_600_000 }, async () => {
  gh.ais.set({ work: { opus: "trade" }, queue: [trade("1")] });
  gh.refuses("GH013: Repository rule violations found for refs/heads/main.", "what the agents");
  const before = sent().length;
  const r = await gh.run({ event: "schedule", ...alone });
  assert.equal(r.conclusion, "failure");
  assert.equal(sent().length, before, all(r));
  assert.deepEqual([steps(r, "finish")[SEND], r.flags.map((f) => f.text)], ["skipped", ["GitHub did not take the bot's record, so nothing was sent.", "The record of this run could not be saved in the copy."]]);
  assert.ok(r.page.includes("### Nothing was sent\n\nGitHub did not take the bot's record: `GH013: Repository rule violations found for refs/heads/main.`"), r.page);
  assert.match(r.page, /### The record could not be saved\n\nGitHub said: `GH013[^`]+`\. Nothing was sent, so only the reports of this run are missing, and the links to them lead nowhere\.\n/, "nor does it speak of what was sent: " + r.page);
});

test("GitHub does not take what was sent: the most that it can have cost stays spent", { timeout: 3_600_000 }, async () => {
  gh.ais.set({ work: { opus: "trade" }, queue: [trade("1")] });
  gh.refuses("GH013: Repository rule violations found for refs/heads/main.", "what the agents did");
  const before = sent().length;
  const r = await gh.run({ event: "schedule", ...alone });
  gh.refuses();
  assert.equal(r.conclusion, "failure");
  assert.deepEqual(sent().slice(before).map(sizeOf), ["1"], all(r));
  assert.match(r.page, /### The record could not be saved/);
  const waits = record("opus", "pending");
  assert.deepEqual([waits.map((w) => [w.size, typeof w.startedAt]), record("opus", "spend").map((s) => s.usd)], [[["3", "string"], ["1", "string"]], [2, 3, 3, 2]], "one trade may cost $5, and of the $10 for a day 2 are left");
  for (const file of ["pending", "spend"].map((f) => "agents/opus/.queue/" + f + ".jsonl")) assert.deepEqual(shapeOf(gh.read(file)), shapeOf(afterwards[file]), "the next run begins with it");
  keepsSecrets(r);
});

test("the run after one whose record GitHub did not take sends nothing of it again, and the most that it can have cost stays spent", { timeout: 3_600_000 }, async () => {
  // it has a second thing to do: a market goes off the list
  gh.ais.set({ work: "crash" });
  const next = await gh.run({ event: "workflow_dispatch", market: "remove 2", ...alone });
  assert.deepEqual([next.conclusion, outcomes(next)], ["failure", { prepare: "success", research: "failure", finish: "success" }], "nobody decided, and nobody knows why: " + all(next));
  assert.deepEqual(next.flags.map((f) => f.text), ["No agent came to a decision. The next run tries again. If that happens again, tell whoever looks after the bot."]);
  assert.deepEqual(sent(), [], "nothing is sent twice");
  assert.deepEqual([record("opus", "pending"), record("opus", "executed").map((e) => [e.size, e.status]), record("opus", "spend").map((s) => s.usd)], [[], [["2", "done"], ["3", "done"], ["1", "stale"], ["3", "stale"], ["1", "stale"]], [2, 3, 3, 2]]);
  assert.equal(next.jobs.prepare.outputs.passes, "opus:100");
  assert.match(next.page, /### No new trades in\n\n- `Will it snow\?.*\n\nWhat the agents hold in it stays theirs, and what wins is collected when it settles\./);
  assert.equal(next.page.match(/^- an earlier run did not see the end of this trade on Gnosis: `Buy "Yes" \(outcome 0\) in "Will it rain\?"`\. Nothing of it was sent$/gm)?.length, 2, "what the page of that run could not say: " + next.page);
  assert.match(next.page, /- spent in the last 24 hours: at most \$10\.00 of \$10\. An earlier run could not save what its trades cost, so the most that it can be is counted for a day: \$2\.00\n/, "the page does not say that so much was spent: " + next.page);
  keepsSecrets(next);
});
