/**
 * The rooms in which the agents work on GitHub's computer. This is no Linux computer, so what is tested here is what its owner is
 * asked to do, what a program in a room is told, and what happens when the walls do not stand. That systemd builds them is looked
 * at by the bot itself, in every run (cloud-agent.ts, --check).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ended } from "../src/child.js";
import { openings } from "../src/cloud-agent.js";
import { research } from "../src/cloud-research.js";
import { makeRooms, walled } from "../src/cloud-rooms.js";
import { removeFolder } from "./code-copy.js";
import { fakeBuilding } from "./fake-building.js";

const top = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "seer-rooms-")));
test.after(() => removeFolder(top));
const folder = (name: string) => {
  const dir = path.join(top, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const asked = (dir: string) => readFileSync(path.join(dir, "done.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);

test("each agent is a user of its own, gets the bot without the records of the others, and is let in when nothing is open", () => {
  const dir = folder("walls");
  const building = fakeBuilding(dir);
  const rooms = makeRooms(["opus", "sol"], folder("temp-1"), building);
  assert.equal(rooms.open, undefined);
  assert.equal(rooms.dir("sol"), building.base + "/sol");
  const files = readdirSync(rooms.dir("opus"));
  for (const f of ["src", "package.json", "PASS.md", "home", "node_modules"]) assert.ok(files.includes(f), f);
  for (const f of [".git", ".github", ".env", "tests", "agents", "codex-sign-in.json", "cloud.json", "CLOUD.md", ".queue", ".passes"]) assert.ok(!files.includes(f), f);

  const did = asked(dir);
  const of = (what: string) => did.filter((d) => d[0] === what);
  assert.deepEqual(of("useradd").map((d) => d.slice(1)), ["opus", "sol"].map((id) => ["--system", "--user-group", "--no-create-home", "--home-dir", "/nonexistent", "--shell", "/bin/bash", "seer-" + id]), "in a home folder it can write to, it could leave orders for ssh or systemd");
  assert.deepEqual([of("chown"), of("chmod")], [["opus", "sol"].map((id) => ["chown", "-R", "seer-" + id + ":seer-" + id, building.base + "/" + id]), ["opus", "sol"].map((id) => ["chmod", "700", building.base + "/" + id])]);
  // both rooms stand before anybody looks around in one
  const order = did.map((d) => d[0]);
  assert.ok(order.indexOf("systemd-run") > order.lastIndexOf("chmod"));
  const checks = of("systemd-run");
  assert.deepEqual(checks.map((d) => d.at(-2)), ["--check", "--check"]);
  const out = checks.map((d) => JSON.parse(d.at(-1)!) as { hidden: string[]; fixed: string[]; pid: number });
  assert.deepEqual([out[0].hidden.slice(0, 1), out[0].hidden.slice(2), out[1].hidden.slice(2), out[0].pid], [[os.homedir()], ["/run/dbus", building.base + "/sol"], ["/run/dbus", building.base + "/opus"], process.pid]);
  assert.ok(out[0].fixed.includes(building.base + "/node_modules"));
  for (const id of ["opus", "sol"]) rooms.leave(id);
  assert.deepEqual(asked(dir).slice(-2).map((d) => [d[0], d[1], d[3]]), ["opus", "sol"].map((id) => ["chown", "-R", building.base + "/" + id]));
});

test("Codex, which is no agent, gets a room like theirs and no record", () => {
  const rooms = makeRooms(["codex"], folder("temp-codex"), fakeBuilding(folder("codex")));
  assert.equal(rooms.open, undefined);
  const files = readdirSync(rooms.dir("codex"));
  assert.deepEqual(["src", "home", "agents"].map((f) => files.includes(f)), [true, true, false]);
});

test("a program gets walls on every side, and no secret stands on its command line", async () => {
  assert.deepEqual(walled("seer-opus-100", "seer-opus", "/srv/seer-bot/opus", 44), [
    "systemd-run", "--quiet", "--collect", "--wait", "--pipe", "--unit=seer-opus-100", "--uid=seer-opus", "--gid=seer-opus", "--working-directory=/srv/seer-bot/opus",
    "--property=ProtectSystem=strict", "--property=ReadWritePaths=/srv/seer-bot/opus", "--property=ProtectHome=yes", "--property=PrivateTmp=yes", "--property=ProtectProc=invisible", "--property=NoNewPrivileges=yes", "--property=InaccessiblePaths=-/run/dbus", "--property=OOMScoreAdjust=1000", "--property=RuntimeMaxSec=2640", "--",
  ]);
  const dir = folder("start");
  const building = fakeBuilding(dir);
  const rooms = makeRooms(["opus"], folder("temp-2"), building);
  // instead of a pass, a program that says what it was told
  writeFileSync(path.join(rooms.dir("opus"), "src", "pass.ts"), "console.log(JSON.stringify({ args: process.argv.slice(2), sees: process.env.CLAUDE_CODE_OAUTH_TOKEN, all: Object.keys(process.env).length, at: process.cwd() }));\nprocess.exitCode = 3;\n");
  const env = { CLAUDE_CODE_OAUTH_TOKEN: "the-secret", PATH: path.dirname(process.execPath), SYSTEMROOT: process.env.SYSTEMROOT ?? "" };
  const child = rooms.start("opus", "100", JSON.stringify({ env, args: ["--agent", "opus", "--chain", "100"] }), 44);
  let text = "";
  for (const s of [child.stdout!, child.stderr!]) s.on("data", (d: Buffer) => (text += d));
  assert.equal(await ended(child), 3, "the exit code of the pass gets through\n" + text);
  const heard = JSON.parse(text.trim().split("\n").at(-1)!) as { args: string[]; sees: string; at: string };
  assert.deepEqual([heard.args, heard.sees, realpathSync.native(heard.at)], [["--agent", "opus", "--chain", "100"], "the-secret", realpathSync.native(rooms.dir("opus"))]);
  assert.ok(!readFileSync(path.join(dir, "done.jsonl"), "utf8").includes("the-secret"));
});

test("when something is open, or a room cannot be made, nobody is told that there are walls", () => {
  const dir = folder("open");
  writeFileSync(path.join(dir, "openings.json"), JSON.stringify(["look into /home/runner", "act as the owner of the computer"]));
  const building = fakeBuilding(dir);
  const open = makeRooms(["opus", "sol"], folder("temp-3"), building);
  assert.equal(open.open, "from inside a room one can look into /home/runner, and act as the owner of the computer");
  assert.ok(open.dir("opus").startsWith(path.join(top, "temp-3")), "and then the rooms are plain copies: " + open.dir("opus"));
  assert.ok(existsSync(path.join(open.dir("opus"), "node_modules", "tsx")));
  open.leave("opus");
  assert.ok(!existsSync(path.join(open.dir("opus"), "node_modules")) && existsSync(path.join(open.dir("opus"), "src")));

  const broken = makeRooms(["opus"], folder("temp-4"), { ...fakeBuilding(folder("broken")), sudo: () => { throw new Error("useradd did not work (made up)"); } });
  assert.equal(broken.open, "useradd did not work (made up)");
  const silent = makeRooms(["opus"], folder("temp-5"), { ...fakeBuilding(folder("silent")), ask: () => "" });
  assert.ok(silent.open, "a room that does not answer is not a safe one");
  const here = makeRooms([], folder("temp-6"), { platform: "win32" });
  assert.equal(here.open, "this is not a Linux computer");
});

/** What `chmod 000` does on Linux: the folder is there, and nobody can look into it. */
function shut(dir: string, now: boolean): void {
  if (process.platform !== "win32") return chmodSync(dir, now ? 0 : 0o700);
  const r = spawnSync("icacls", [dir, ...(now ? ["/deny", "*S-1-1-0:(RD)"] : ["/remove:d", "*S-1-1-0"])], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test("an agent that leaves its room so that nobody can open it loses what it decided, and no other agent does", async (t) => {
  const building = fakeBuilding(folder("shut")), to = folder("decided"), page = path.join(top, "page.md"), was = { ...process.env };
  const pass = new Date().toISOString().replace(/[:.]/g, "-") + "-chain100", passes = (id: string) => path.join(building.base, id, "agents", id, ".passes");
  Object.assign(process.env, { PASSES: "opus:100 fable:100 astra:100", CLAUDE_CODE_OAUTH_TOKEN: "a-token", CODEX_API_KEY: "a-key", GITHUB_STEP_SUMMARY: page });
  t.after(() => {
    shut(passes("fable"), false);
    for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k];
    Object.assign(process.env, was);
  });
  const said: string[] = [];
  t.mock.method(console, "log", (line: string) => void said.push(line));
  const ends = await research(to, folder("temp-7"), {
    ...building,
    // an AI that writes its report. Afterwards Opus has folders in folders, 5,000 deep, and Fable has taken away the rights on one of its own
    start: (command) => {
      const id = command.find((c) => c.startsWith("--uid="))!.slice("--uid=seer-".length);
      return spawn(process.execPath, ["-e", "const fs = require('fs'), dir = process.argv[1]; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + '/report.md', '# Report')", path.join(passes(id), pass)], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    },
    sudo: (...args) => {
      if (args[0] === "chown" && !args[2].startsWith("seer-")) {
        if (args[3].endsWith("/opus")) throw new Error("chown did not work (File name too long)");
        if (args[3].endsWith("/fable")) shut(passes("fable"), true);
      }
      building.sudo(...args);
    },
  });
  assert.deepEqual(readdirSync(to).sort(), ["about.txt", "astra"], said.join("\n"));
  assert.equal(readFileSync(path.join(to, "astra", "passes", pass, "report.md"), "utf8"), "# Report");
  assert.equal(ends, 0, "one has decided");
  for (const [name, why] of [["Opus", "File name too long"], ["Fable", "not permitted|permission denied"]]) {
    assert.ok(said.some((l) => new RegExp("^" + name + ": what it left behind cannot be opened, so nothing of it is taken: .*(" + why + ")").test(l)), name + "\n" + said.join("\n"));
    assert.match(readFileSync(page, "utf8"), new RegExp("- \\*\\*" + name + "\\*\\* could not begin on Gnosis\\. The log of this job says why\\."));
  }
});

test("the look around from inside a room finds a folder that can be read, and one in which something can be changed", () => {
  const [full, empty, gone, home] = [folder("full"), folder("empty"), path.join(top, "gone"), folder("home")];
  writeFileSync(path.join(full, "a-secret"), "");
  // no program is found, so that nothing on this computer is asked to act as its owner
  const was = process.env.PATH;
  process.env.PATH = empty;
  try {
    const walls = { hidden: [full, empty, gone], fixed: [empty, gone], pid: 2 ** 30 };
    assert.deepEqual(openings(walls, gone), ["look into " + full, "change something in " + empty]);
    // the computer's own services do what stands in a user's home folder, and they do it outside of the room
    assert.deepEqual(openings(walls, home).slice(2), ["leave orders for other programs in " + home]);
  } finally {
    process.env.PATH = was;
  }
  assert.deepEqual([readdirSync(empty), readdirSync(home)], [[], []], "and it leaves nothing behind");
});
