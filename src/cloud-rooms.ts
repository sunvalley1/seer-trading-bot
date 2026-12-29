/**
 * A room for each agent on GitHub's computer, so that several AIs can work there at the same time and none can do anything to
 * another, or to the computer. An AI reads the open web, and what it reads may turn it against its owner.
 *
 * On these computers the user that runs a job may do everything, without a password: read what every program knows, all secrets of
 * the job included, and change any file. So each agent is a user of its own that may do nothing of the kind, and systemd builds the
 * walls (systemd.exec(5)): all files are read-only but those in its own room, the folders of other users are not there, nor are
 * their programs, sudo does not work, and when a pass is over everything that it started is ended.
 *
 * Nor can it have a program started outside of the walls. A service of the computer would do that for any user: systemd, which is
 * asked over D-Bus, and ssh. Both look into the home folder of that user for what to start and whom to let in. So D-Bus is not there
 * for an agent, and the computer knows no home folder of it. Its AI program is told one, inside the room.
 *
 * Whether the walls stand is looked at from inside every room before any AI is let in. Where they do not stand, `open` says why,
 * and cloud-research.ts decides who may still work.
 *
 * Codex has such a room too while it renews the ChatGPT sign-in, in the job that knows the words of the wallets (cloud-prepare.ts).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS } from "./agents.js";
import type { Walls } from "./cloud-agent.js";
import { CLOUD_FILE, inRepo, recordsOf, ROOT, SIGN_IN_FILE, stateOf } from "./paths.js";

export interface Rooms {
  /** the folder of the bot in an agent's room */
  dir(id: string): string;
  /** Starts src/cloud-agent.ts in a room. `input` is what it hears. After `minutes` it is ended, with all it started. */
  start(id: string, name: string, input: string, minutes: number): ChildProcess;
  /** Nobody is in this room any more: what was left there can be read from now on. Throws when an AI has left it so that it cannot. */
  leave(id: string): void;
  /** why there are no walls, when there are none */
  open?: string;
}

/** For tests: another computer than this one. */
export interface Building {
  platform?: string;
  /** where the rooms are */
  base?: string;
  /** Does one thing as the owner of the computer. Throws when it does not work. */
  sudo?: (...args: string[]) => void;
  /** Runs a program as the owner of the computer, lets it hear `input`, and returns what it printed. */
  ask?: (command: string[], input: string) => string;
  /** Starts one as the owner of the computer. */
  start?: (command: string[]) => ChildProcess;
}

const failed = (what: string, r: { error?: Error; stderr?: string | Buffer | null }) => new Error(what + " (" + (r.error?.message ?? String(r.stderr ?? "").trim().split("\n")[0]).slice(0, 200) + ")");
const sudo: Building["sudo"] = (...args) => {
  const r = spawnSync("sudo", ["-n", ...args], { encoding: "utf8", timeout: 5 * 60_000 });
  if (r.status !== 0) throw failed(args[0] + " did not work", r);
};
const ask: Building["ask"] = (command, input) => {
  const r = spawnSync("sudo", ["-n", ...command], { encoding: "utf8", input, timeout: 60_000 });
  if (r.status !== 0) throw failed("no program can be started in a room", r);
  return r.stdout;
};

const start: Building["start"] = (command) => spawn("sudo", ["-n", ...command], { stdio: ["pipe", "pipe", "pipe"] });

const tsx = (modules: string) => path.join(modules, "tsx", "dist", "cli.mjs");
/** The home folder of a user who has none, by the custom of Debian and Ubuntu. Nobody but the owner of the computer could make it. */
const NO_HOME = "/nonexistent";
/** Where programs talk to the services of the computer. Names of websites are looked up without it. */
const BUS = "/run/dbus";
/** What an agent does not get: the records of the others, and what belongs to the owner of the copy. */
const NOT_COPIED = [".git", ".github", "node_modules", "agents", ".env", "site", "tests", "CLOUD.md", ...[SIGN_IN_FILE, CLOUD_FILE, ...Object.values(recordsOf(undefined))].map(inRepo)];

/** The bot as one agent finds it: its code, the list of markets, and this agent's own record. Whoever is no agent has none. */
function copyFor(id: string, to: string): void {
  mkdirSync(path.join(to, "home"), { recursive: true }); // where its AI program keeps what it needs
  for (const name of readdirSync(ROOT)) if (!NOT_COPIED.includes(name)) cpSync(path.join(ROOT, name), path.join(to, name), { recursive: true });
  const own = AGENTS.some((a) => a.id === id) ? stateOf(id) : undefined;
  if (own && existsSync(own)) cpSync(own, path.join(to, inRepo(own)), { recursive: true });
}

/** How systemd-run starts a program of an agent. No secret is in it: everybody on the computer can read a command line. */
export const walled = (unit: string, user: string, dir: string, minutes: number): string[] => [
  "systemd-run",
  "--quiet",
  "--collect",
  "--wait",
  "--pipe",
  "--unit=" + unit,
  "--uid=" + user,
  "--gid=" + user,
  "--working-directory=" + dir,
  "--property=ProtectSystem=strict",
  "--property=ReadWritePaths=" + dir,
  "--property=ProtectHome=yes",
  "--property=PrivateTmp=yes",
  "--property=ProtectProc=invisible",
  "--property=NoNewPrivileges=yes",
  "--property=InaccessiblePaths=-" + BUS, // the "-": a computer without it is fine
  // When the memory runs out, Linux ends what is in a room, and not the job: GitHub gives its own programs 500 here, and all agents would lose what they decided.
  "--property=OOMScoreAdjust=1000",
  "--property=RuntimeMaxSec=" + Math.round(minutes * 60),
  "--",
];

/** What any program needs to start and to reach the web, and nothing that this job knows. */
export const plainEnv = (): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|LANG|NODE_USE_ENV_PROXY|HTTPS?_PROXY|NO_PROXY|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/i.test(k))) as Record<string, string>;

function hearing(child: ChildProcess, input: string): ChildProcess {
  child.stdin!.on("error", () => {}); // it has ended already, and its exit code says so
  child.stdin!.end(input);
  return child;
}

/** Makes a room for each of these agents. `temp` is a folder of this job. */
export function makeRooms(ids: readonly string[], temp: string, how: Building = {}): Rooms {
  const { platform = process.platform, base = "/srv/seer-bot", sudo: owner = sudo!, ask: hear = ask!, start: begin = start! } = how;
  const stage = mkdtempSync(path.join(temp, "rooms-"));
  for (const id of ids) copyFor(id, path.join(stage, id));
  const program = (modules: string, dir: string) => [process.execPath, tsx(modules), path.join(dir, "src", "cloud-agent.ts")];
  try {
    if (platform !== "linux") throw new Error("this is not a Linux computer");
    const modules = path.posix.join(base, "node_modules");
    const dir = (id: string) => path.posix.join(base, id);
    const user = (id: string) => "seer-" + id;
    owner("mkdir", "-p", base);
    owner("cp", "-R", path.join(ROOT, "node_modules"), modules);
    for (const id of ids) {
      owner("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", NO_HOME, "--shell", "/bin/bash", user(id));
      owner("cp", "-R", path.join(stage, id), dir(id));
      owner("ln", "-s", modules, path.posix.join(dir(id), "node_modules"));
      owner("chown", "-R", user(id) + ":" + user(id), dir(id));
      owner("chmod", "700", dir(id));
    }
    const command = (id: string, name: string, minutes: number) => [...walled("seer-" + id + "-" + name, user(id), dir(id), minutes), ...program(modules, dir(id))];
    for (const id of ids) {
      const out: Walls = { hidden: [os.homedir(), stage, BUS, ...ids.filter((o) => o !== id).map(dir)], fixed: [base, modules, path.dirname(process.execPath)], pid: process.pid };
      const said = JSON.parse(hear([...command(id, "check", 1), "--check"], JSON.stringify(out)).trim().split("\n").at(-1)!) as { openings: string[] };
      if (said.openings.length) throw new Error("from inside a room one can " + said.openings.join(", and "));
    }
    return {
      dir,
      start: (id, name, input, minutes) => hearing(begin(command(id, name, minutes)), input),
      leave: (id) => owner("chown", "-R", String(process.getuid?.() ?? 0), dir(id)),
    };
  } catch (e) {
    const dir = (id: string) => path.join(stage, id);
    const links = ids.map((id) => path.join(dir(id), "node_modules"));
    for (const link of links) symlinkSync(path.join(ROOT, "node_modules"), link, "junction");
    return {
      dir,
      start: (id, _name, input) => {
        const [node, ...args] = program(path.join(ROOT, "node_modules"), dir(id));
        return hearing(spawn(node, args, { cwd: dir(id), env: plainEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true }), input);
      },
      leave: (id) => rmSync(path.join(dir(id), "node_modules"), { force: true }), // the link alone: what it leads to is this job's own
      open: (e as Error).message,
    };
  }
}
