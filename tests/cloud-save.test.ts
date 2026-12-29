/** Saving the record of a cloud run, one save after the other: each case goes on from what the one before it left. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { mergeLines, save } from "../src/cloud-save.js";
import { ALL, at, dir, git, hub, job, line, Q, somebody, where, write } from "./save-scene.js";

test("of two sides that changed the same record, every line that one added is there, and every line that one took out is gone", () => {
  const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((x) => line(x));
  assert.equal(mergeLines(a + b, a + b + c, b + d), b + c + d, "a was taken out here, c came there, d here");
  assert.equal(mergeLines(undefined, a, b), a + b);
  assert.equal(mergeLines(a + b, undefined, a + b + c), c, "the file was deleted there");
  assert.equal(mergeLines(a, a + a, a), a + a, "the same line twice is two lines");
  assert.equal(mergeLines(a + a, a + a, a), a);
  assert.equal(mergeLines(a + "\n" + b.trim(), a + b + e, a.trim() + "\r\n" + b + c), a + b + e + c);
});

test("what the run did is saved, although git is told to leave these folders alone, and other files stay out", () => {
  write(job, Q + "spend.jsonl", line("1", { usd: 1 }) + line("2", { usd: 5 }));
  write(job, "agents/opus/.passes/one/report.md", "# Report\n");
  write(job, "agents/opus/.trade-logs/x.log", "a log");
  write(job, "README.md", "changed by accident\n");
  const r = save("Seer bot: a run", [...ALL, "agents/fable/.queue/spend.jsonl"], where());
  assert.equal(r.why, undefined);
  assert.equal(r.commit, git(hub, "rev-parse", "main"));
  assert.equal(at(Q + "spend.jsonl"), line("1", { usd: 1 }) + line("2", { usd: 5 }));
  assert.equal(at("agents/opus/.passes/one/report.md"), "# Report\n");
  assert.equal(at("agents/opus/.trade-logs/x.log"), undefined);
  assert.equal(at("README.md"), "the bot\n");
  assert.match(git(hub, "log", "-1", "--format=%an %ae %s", "main"), /^seer-bot 41898282\+github-actions\[bot\]@\S+ Seer bot: a run$/);
  const before = git(hub, "rev-parse", "main");
  assert.deepEqual(save("nothing new", ALL, where()), { commit: before });
  assert.equal(git(hub, "rev-parse", "main"), before);
});

test("somebody answered trades meanwhile: both sides count, and what is over does not wait any more", () => {
  somebody({ [Q + "pending.jsonl"]: line("b"), [Q + "executed.jsonl"]: line("x", { status: "done" }) + line("a", { status: "declined" }), "README.md": "new words\n" });
  write(job, Q + "pending.jsonl", line("a", { startedAt: "now" }) + line("b") + line("c"));
  write(job, Q + "spend.jsonl", at(Q + "spend.jsonl")! + line("3", { usd: 2 }));
  assert.equal(save("a run", ALL, where()).why, undefined);
  assert.equal(at(Q + "pending.jsonl"), line("b") + line("c"));
  assert.equal(at(Q + "executed.jsonl"), line("x", { status: "done" }) + line("a", { status: "declined" }));
  assert.equal(at(Q + "spend.jsonl"), line("1", { usd: 1 }) + line("2", { usd: 5 }) + line("3", { usd: 2 }));
  assert.equal(at("README.md"), "new words\n", "their other changes stay");
  assert.equal(readFileSync(path.join(job, Q + "executed.jsonl"), "utf8"), at(Q + "executed.jsonl"), "and the run goes on with what is new");
  // and the next save of the same job starts from there
  write(job, Q + "pending.jsonl", line("b"));
  assert.equal(save("again", ALL, where()).why, undefined);
  assert.equal(at(Q + "pending.jsonl"), line("b"));
});

test("a person's own clone: answers that did not get to GitHub last time go there now, and all other files come along", () => {
  const home = path.join(dir, "home");
  git(dir, "clone", "--quiet", "-c", "core.autocrlf=false", "file:///" + hub.replaceAll("\\", "/"), home);
  const [waiting, done] = [at(Q + "pending.jsonl")!, at(Q + "executed.jsonl")!];
  assert.equal(waiting, line("b"));
  write(home, Q + "pending.jsonl", "");
  write(home, Q + "executed.jsonl", done + line("b", { status: "done" }));
  somebody({ [Q + "pending.jsonl"]: waiting + line("d"), "README.md": "newer words\n", "agents/opus/.passes/two/report.md": "# Second\n" });
  const files = [Q + "pending.jsonl", Q + "executed.jsonl"];
  assert.equal(save("answers", files, { root: home, branch: "main", waits: [0] }).why, undefined);
  assert.deepEqual([at(Q + "pending.jsonl"), at(Q + "executed.jsonl")], [line("d"), done + line("b", { status: "done" })], "b is not asked about again");
  assert.equal(readFileSync(path.join(home, "README.md"), "utf8"), "newer words\n");
  assert.equal(readFileSync(path.join(home, "agents/opus/.passes/two/report.md"), "utf8"), "# Second\n");
  assert.equal(git(home, "status", "--porcelain"), "", "the folder is as git expects it");
  assert.equal(git(home, "rev-list", "--count", "@{upstream}..HEAD"), "0");
  assert.ok(Number(git(home, "rev-list", "--count", "HEAD")) > 5, "with its whole history");

  // the person has changed a file of their own that is newer on GitHub too: nothing of either is lost, and it is said
  somebody({ "README.md": "newest words\n" });
  write(home, "README.md", "my words\n");
  write(home, Q + "pending.jsonl", "");
  assert.match(save("answers", files, { root: home, branch: "main", waits: [0] }).why!, /README\.md|overwritten|local changes/i);
  assert.deepEqual([readFileSync(path.join(home, "README.md"), "utf8"), readFileSync(path.join(home, Q + "pending.jsonl"), "utf8")], ["my words\n", ""]);
});
