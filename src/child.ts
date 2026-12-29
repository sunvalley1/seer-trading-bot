/** Starting other programs, and ending them with everything they started. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

/**
 * Ends a child and everything under it. On Windows `child.kill()` ends only the shell that `shell: true` puts in front, and
 * the model or executor beneath it runs on, for hours: an executor left running that way would trade beside the next one.
 */
export function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Ends a child, and everything it started, when it has worked for `ms`. The time the PC sleeps does not count: a trade that was
 * asleep in the middle goes on, instead of being ended half done the moment the PC wakes. Returns what calls it off.
 */
export function endAfter(pid: number | undefined, ms: number, late: () => void): () => void {
  const step = Math.min(10_000, ms / 10);
  let last = performance.now();
  let worked = 0;
  const watch = setInterval(() => {
    const now = performance.now();
    worked += Math.min(now - last, 2 * step); // more than that at once was sleep
    last = now;
    if (worked < ms) return;
    clearInterval(watch);
    late();
    killTree(pid);
  }, step);
  return () => clearInterval(watch);
}

/**
 * Waits for the end of a child and of what it prints, and returns its exit code: null when it could not be started. A program that
 * the child has left running, a server an AI started for instance, may hold its output open for hours. So a few seconds after
 * the child itself has ended, nobody listens any more.
 */
export function ended(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const end = (code: number | null) => {
      clearTimeout(timer);
      resolve(code);
    };
    child.once("close", end);
    child.once("error", () => end(null));
    child.once("exit", (code) => {
      const leave = () => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        end(code);
      };
      timer = setTimeout(() => setImmediate(leave), 5_000); // what is there already is read first, should this program have been busy
    });
  });
}

export interface Said {
  /** null when it could not be started or took longer than allowed */
  code: number | null;
  out: string;
  err: string;
}

/** Runs one command line and returns what it printed. After `ms` it is ended with everything it started. */
export async function hear(command: string, options: { env?: NodeJS.ProcessEnv; ms?: number } = {}): Promise<Said> {
  const c = spawn(command, { shell: true, env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let out = "";
  let err = "";
  let late = false;
  c.stdout.on("data", (d: Buffer) => (out += d.toString()));
  c.stderr.on("data", (d: Buffer) => (err += d.toString()));
  const timer = setTimeout(() => {
    late = true;
    killTree(c.pid);
  }, options.ms ?? 60_000);
  const code = await ended(c);
  clearTimeout(timer);
  return { code: late ? null : code, out, err };
}
