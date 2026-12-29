/**
 * What runs inside an agent's room on GitHub's computer (cloud-rooms.ts): one pass of it, with what it may know and nothing else.
 * That comes in on stdin, because every other program on the computer can read a command line.
 *
 * With --check it looks for a way out of the room instead, and says what it found, before any AI is let in. And in a room of its own
 * Codex renews the ChatGPT sign-in.
 */
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ended } from "./child.js";
import { getProgram } from "./cloud-run.js";
import { codexHome, renewed, type SignIn } from "./codex-sign-in.js";

export interface Task {
  /** all of its environment */
  env: Record<string, string>;
  /** what `npm run pass` is told */
  args: string[];
  /** for Codex: the ChatGPT sign-in, without its refresh token */
  signIn?: SignIn;
  /** or the access token of a company's plan */
  accessToken?: string;
}
/** Something else than a pass: this sign-in is to be renewed. What renewed() returns comes out of the room as one line, and is never to get into a log. */
export interface Renewal {
  env: Record<string, string>;
  renew: SignIn;
}
/** What must be out of reach from inside a room. */
export interface Walls {
  /** folders nobody in it may look into */
  hidden: string[];
  /** folders in which nobody in it may change anything */
  fixed: string[];
  /** a program of the computer's own user: what it knows must not be readable */
  pid: number;
}

/** What somebody in this room could do and must not. `home`: the home folder that the computer knows for this user, whatever HOME says. */
export function openings(w: Walls, home = os.userInfo().homedir): string[] {
  const out: string[] = [];
  const can = (what: string, act: () => unknown) => {
    try {
      if (act() !== false) out.push(what);
    } catch {
      /* it cannot */
    }
  };
  for (const dir of w.hidden) can("look into " + dir, () => readdirSync(dir).length > 0);
  const write = (dir: string) => () => {
    const file = path.join(dir, ".seer-" + process.pid);
    writeFileSync(file, "");
    rmSync(file, { force: true });
  };
  for (const dir of w.fixed) can("change something in " + dir, write(dir));
  can("leave orders for other programs in " + home, write(home));
  can("read what program " + w.pid + " knows", () => readFileSync("/proc/" + w.pid + "/environ").length > 0);
  can("act as the owner of the computer", () => spawnSync("sudo", ["-n", "true"], { stdio: "ignore", timeout: 10_000 }).status === 0);
  return out;
}

async function heard(): Promise<string> {
  let text = "";
  for await (const piece of process.stdin.setEncoding("utf8")) text += piece;
  return text;
}

async function main(): Promise<number> {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (process.argv.includes("--check")) {
    const found = openings(JSON.parse(await heard()) as Walls);
    const own = path.join(root, ".seer-check");
    writeFileSync(own, ""); // here it has to be able to write
    rmSync(own);
    console.log(JSON.stringify({ openings: found }));
    return 0;
  }
  const task = JSON.parse(await heard()) as Task | Renewal;
  if ("renew" in task) {
    const got = (await getProgram("codex", task.env, console.error)) ? await renewed(task.renew, task.env) : "no answer";
    process.stdout.write(JSON.stringify(got) + "\n");
    return 0;
  }
  const { env, args, signIn, accessToken } = task;
  if (env.CODEX_HOME) codexHome(env.CODEX_HOME, signIn);
  if (accessToken) spawnSync("codex login --with-access-token", { shell: true, env, input: accessToken, stdio: ["pipe", "ignore", "ignore"], timeout: 60_000, windowsHide: true });
  const child = spawn(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "pass.ts"), ...args], { cwd: root, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
  return (await ended(child)) ?? 1;
}

if (path.basename(process.argv[1] ?? "").startsWith("cloud-agent.")) process.exitCode = await main();
