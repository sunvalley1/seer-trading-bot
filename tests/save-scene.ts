/** For the tests of saving the record of a cloud run: a repository in a temporary folder that plays GitHub, a job of a run, and somebody else who changes it too. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

export const dir = mkdtempSync(path.join(os.tmpdir(), "seer-save-"));
test.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
export const hub = path.join(dir, "hub.git");
export const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=somebody", "-c", "user.email=somebody@example.com", ...args], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, "git " + args.join(" ") + "\n" + r.stderr);
  return r.stdout.trim();
};
git(dir, "init", "--quiet", "--bare", "--initial-branch=main", hub);
const clone = (name: string) => {
  // as the runner does it: only the newest commit
  git(dir, "clone", "--quiet", "--depth=1", "-c", "core.autocrlf=false", "file:///" + hub.replaceAll("\\", "/"), name);
  return path.join(dir, name);
};
export const write = (root: string, file: string, text: string | undefined) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  if (text === undefined) rmSync(path.join(root, file));
  else writeFileSync(path.join(root, file), text);
};
export const line = (id: string, more = {}) => JSON.stringify({ id, ...more }) + "\n";
export const Q = "agents/opus/.queue/";
export const ALL = [Q + "pending.jsonl", Q + "executed.jsonl", Q + "spend.jsonl", "agents/opus/.passes/one/report.md"];
const person = clone("person");
write(person, ".gitignore", "/agents/\n*.jsonl\n.passes/\n");
write(person, "README.md", "the bot\n");
for (const [f, text] of [["pending", line("a") + line("b")], ["executed", line("x", { status: "done" })], ["spend", line("1", { usd: 1 })]]) write(person, Q + f + ".jsonl", text);
git(person, "add", "-f", ".");
git(person, "commit", "--quiet", "-m", "begin");
git(person, "push", "--quiet", "origin", "HEAD:refs/heads/main");
export const at = (file: string) => {
  const r = spawnSync("git", ["show", "main:" + file], { cwd: hub, encoding: "utf8" });
  return r.status === 0 ? r.stdout : undefined;
};
/** the folder of the job: a new one for every case */
export let job = "";
let n = 0;
test.beforeEach(() => void (job = clone("job" + ++n)));
export const where = () => ({ root: job, branch: "main", waits: [0, 0, 0] });
export const somebody = (changes: Record<string, string | undefined>) => {
  git(person, "pull", "--quiet", "--rebase");
  for (const [f, text] of Object.entries(changes)) write(person, f, text);
  git(person, "add", "-f", "-A", ".");
  git(person, "commit", "--quiet", "-m", "somebody else");
  git(person, "push", "--quiet", "origin", "HEAD:refs/heads/main");
};
export const hook = (script: string | undefined) => {
  const file = path.join(hub, "hooks", "pre-receive");
  if (script === undefined) return rmSync(file, { force: true });
  writeFileSync(file, "#!/bin/sh\n" + script + "\n");
  chmodSync(file, 0o755);
};
