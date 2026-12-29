/**
 * A copy on GitHub is made from a template, so it is no fork: GitHub has no button that brings a newer version of the bot into it, and
 * `git pull` in the folder of a copy only brings what is new in the copy. The lines for it stand in CLOUD.md, and here they are typed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BOT = "https://github.com/sunvalley1/seer-trading-bot";
const top = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "seer-newer-")));
test.after(() => rmSync(top, { recursive: true, force: true }));

const folder = (name: string) => path.join(top, name);
const put = (dir: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder(dir), f)), { recursive: true });
    writeFileSync(path.join(folder(dir), f), text);
  }
};
const read = (dir: string, f: string) => readFileSync(path.join(folder(dir), f), "utf8").replaceAll("\r\n", "\n");
/** A person who has just installed Git: it does not know their name. The address of the bot leads to the one of this test. */
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: path.join(top, "none"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "url." + pathToFileURL(folder("bot")).href + ".insteadOf",
  GIT_CONFIG_VALUE_0: BOT,
};
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@localhost", ...args], { cwd: folder(dir), env, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, args.join(" ") + "\n" + r.stderr);
  return r.stdout.trim();
};

test("the lines of CLOUD.md bring a newer version of the bot into a copy, and leave alone what is the copy's own", () => {
  const steps = /\n- \*\*Get a newer version of the bot:\*\*[^]*?\n +```\n([^]*?)\n +```\n/.exec(readFileSync(path.join(REPO, "CLOUD.md"), "utf8").replaceAll("\r\n", "\n"));
  assert.ok(steps, "CLOUD.md does not say how");
  const lines = steps[1].split("\n").map((l) => l.trim());

  // the bot, and a copy of it that has worked: "Use this template" gives it a history of its own
  put("bot", { "src/a.ts": "1\n", "package.json": "{}\n", ".github/workflows/seer-bot.yml": "name: 1\n" });
  cpSync(path.join(REPO, ".gitignore"), path.join(folder("bot"), ".gitignore"));
  const own = { "markets.json": '{"markets":[1]}\n', "cloud.json": "{}\n", "agents/opus/agent.json": "{}\n", "agents/opus/.queue/spend.jsonl": '{"usd":1}\n', "agents/opus/.passes/x-chain100/report.md": "# Report\n" };
  cpSync(folder("bot"), folder("first"), { recursive: true });
  put("first", own);
  for (const dir of ["bot", "first"]) {
    git(dir, "init", "--quiet", "-b", "main");
    git(dir, "add", "-A", "-f");
    git(dir, "commit", "--quiet", "-m", "The bot");
  }
  mkdirSync(folder("copy.git"));
  git("copy.git", "init", "--quiet", "--bare", "-b", "main");
  git("first", "push", "--quiet", folder("copy.git"), "main");
  mkdirSync(folder("pc"));
  git("pc", "clone", "--quiet", folder("copy.git"), ".");
  // since then: a run of the bot in the copy, and a newer version of the bot
  put("first", { "agents/opus/.queue/spend.jsonl": own["agents/opus/.queue/spend.jsonl"] + '{"usd":2}\n' });
  git("first", "commit", "--quiet", "-a", "-m", "Seer bot: what the agents did");
  git("first", "push", "--quiet", folder("copy.git"), "main");
  put("bot", { "src/a.ts": "2\n", "src/b.ts": "new\n", ".github/workflows/seer-bot.yml": "name: 2\n" });
  git("bot", "add", "-A");
  git("bot", "commit", "--quiet", "-m", "A newer version");

  assert.equal(lines.at(-1), "npm install");
  for (const line of lines.slice(0, -1)) {
    const r = spawnSync(line, { shell: true, cwd: folder("pc"), env, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, line + "\n" + r.stdout + r.stderr);
  }

  // what GitHub has now, and so the next run
  mkdirSync(folder("next"));
  git("next", "clone", "--quiet", folder("copy.git"), ".");
  assert.deepEqual(["src/a.ts", "src/b.ts", ".github/workflows/seer-bot.yml"].map((f) => read("next", f)), ["2\n", "new\n", "name: 2\n"]);
  for (const [f, text] of Object.entries(own)) assert.equal(read("next", f), f.endsWith("spend.jsonl") ? text + '{"usd":2}\n' : text, f);
  assert.equal(git("pc", "status", "--porcelain"), "");
});
