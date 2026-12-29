/**
 * GitHub's Linux computer for a test (src/cloud-rooms.ts): what its owner is asked to do is done in a folder, and the walls of
 * systemd are not built, only written down. This file names no other of the tests, because fake-github.ts puts it into the bot.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import path from "node:path";
import type { Building } from "../src/cloud-rooms.js";

/**
 * The folder once more, with the same files under a second name and not with copies of them: a busy PC takes a tenth of a second for each file
 * that is made. For files that are never written to while both are looked at.
 */
export function linkFiles(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from, { withFileTypes: true })) f.isDirectory() ? linkFiles(path.join(from, f.name), path.join(to, f.name)) : linkSync(path.join(from, f.name), path.join(to, f.name));
}

/** `dir`: a folder of the test. In it, done.jsonl gets all that was asked. `openings`: a file that can say what is possible from inside a room. */
export function fakeBuilding(dir: string, openings = path.join(dir, "openings.json")): Required<Building> {
  mkdirSync(dir, { recursive: true });
  const base = realpathSync.native(dir).replaceAll("\\", "/") + "/srv";
  const note = (line: readonly string[]) => appendFileSync(path.join(dir, "done.jsonl"), JSON.stringify(line) + "\n");
  return {
    platform: "linux",
    base,
    sudo: (...args) => {
      note(args);
      const [what, flag, from, to] = args;
      if (what === "mkdir") mkdirSync(from, { recursive: true });
      else if (what === "ln" || (what === "cp" && /node_modules$/.test(to))) symlinkSync(realpathSync.native(from), to, "junction"); // the programs are many, and nobody changes them
      else if (what === "cp") linkFiles(from, to); // nobody needs the first of the two any more; throws when a file is there already
      else if (!["useradd", "chown", "chmod"].includes(what)) throw new Error("sudo " + what + " " + flag + ": the bot does not do that");
    },
    ask: (command, input) => {
      note([...command, input]);
      return "a line of systemd\n" + JSON.stringify({ openings: existsSync(openings) ? JSON.parse(readFileSync(openings, "utf8")) : [] }) + "\n";
    },
    start: (command): ChildProcess => {
      note(command);
      const at = command.indexOf("--");
      const [node, ...args] = command.slice(at + 1);
      const cwd = command.find((c) => c.startsWith("--working-directory="))!.slice("--working-directory=".length);
      // systemd gives a program next to nothing of what the caller knows
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(systemroot|windir|temp|tmp)$/i.test(k)));
      return spawn(node, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    },
  };
}
