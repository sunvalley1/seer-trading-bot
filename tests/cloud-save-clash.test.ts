/** Saving the record of a cloud run when something is in the way: two sides changed one file, or GitHub does not take it. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { save } from "../src/cloud-save.js";
import { ALL, at, git, hook, hub, job, line, Q, somebody, where, write } from "./save-scene.js";

test("a file that is changed on both sides and is no record is left to whoever asked", () => {
  write(job, "markets.json", "mine\n");
  somebody({ "markets.json": "theirs\n" });
  const before = readFileSync(path.join(job, Q + "spend.jsonl"), "utf8");
  const r = save("a run", ["markets.json", ...ALL], where());
  assert.equal(r.conflict, "markets.json");
  assert.equal(at("markets.json"), "theirs\n");
  assert.equal(readFileSync(path.join(job, "markets.json"), "utf8"), "mine\n");
  assert.equal(readFileSync(path.join(job, Q + "spend.jsonl"), "utf8"), before);
  write(job, "markets.json", undefined);
  git(job, "reset", "--quiet", "--hard", "origin/main");
  write(job, "markets.json", undefined);
  assert.equal(save("a file less", ["markets.json"], where()).why, undefined);
  assert.equal(at("markets.json"), undefined);
});

test("GitHub got something newer between the look and the push: tried again", () => {
  // the first push is refused, as it is when somebody was quicker
  hook('[ -e "$GIT_DIR/refused" ] && exit 0\ntouch "$GIT_DIR/refused"\necho "error: failed to push some refs" >&2\nexit 1');
  write(job, Q + "spend.jsonl", at(Q + "spend.jsonl")! + line("4", { usd: 1 }));
  assert.equal(save("a run", ALL, where()).why, undefined);
  assert.ok(existsSync(path.join(hub, "refused")));
  assert.ok(at(Q + "spend.jsonl")!.includes(line("4", { usd: 1 })));
  hook(undefined);
});

test("when it cannot be saved, the reason is one line, and nothing of the run is lost here", () => {
  hook('echo "error: GH006: Protected branch update failed for refs/heads/main." >&2\necho x >> "$GIT_DIR/asked"\nexit 1');
  const before = git(hub, "rev-parse", "main");
  const mine = at(Q + "spend.jsonl")! + line("5", { usd: 1 });
  write(job, Q + "spend.jsonl", mine);
  const r = save("a run", ALL, where());
  assert.equal(r.why, "GH006: Protected branch update failed for refs/heads/main.");
  assert.equal(readFileSync(path.join(hub, "asked"), "utf8"), "x\n", "and it is not asked again what it will not do");
  assert.equal(git(hub, "rev-parse", "main"), before);
  assert.equal(git(job, "rev-parse", "HEAD"), before, "and the next try starts from what GitHub has");
  assert.equal(readFileSync(path.join(job, Q + "spend.jsonl"), "utf8"), mine);
  hook(undefined);
  assert.equal(save("a run", ALL, where()).why, undefined);
  git(job, "remote", "set-url", "origin", "file:///nowhere");
  assert.ok(save("a run", ALL, where()).why);
});

test("of two ChatGPT sign-ins the one of the job counts: only the newest can be renewed again", () => {
  write(job, "codex-sign-in.json", "older\n");
  assert.equal(save("the sign-in", ["codex-sign-in.json"], where()).why, undefined);
  somebody({ "codex-sign-in.json": "somebody's\n" });
  write(job, "codex-sign-in.json", "renewed\n");
  assert.equal(save("the sign-in", ["codex-sign-in.json"], where()).why, undefined);
  assert.equal(at("codex-sign-in.json"), "renewed\n");
});
