import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { takeBackSpend } from "./limits.js";
import { TRADE_LOGS } from "./paths.js";
import { maySend } from "./sending.js";
import { cameToNothing, noteEnd, openSteps, ownSteps, readRun, removeRun, Stopped } from "./steps.js";

/**
 * The first thing every money command does. Ends the command when it is to send something and may not (sending.ts), and
 * mirrors everything a money command prints into `<timestamp>-<kind>-<pid>.log` in .trade-logs (paths.ts; ignored by
 * git through `*.log`), so a run can be read afterwards by whoever checks it, without asking the human to paste
 * their terminal. A crash that Node would print straight to stderr is captured too; the process then exits
 * exactly as it would have. A command that stops for a reason that its message says in full (Stopped) prints that sentence, and
 * where in the program it happened is only in the log. Logging failures are swallowed: a log must never break a trade.
 *
 * One that may send also writes down each step before it takes it, and how it ended (steps.ts). That is no log: without it nothing is sent.
 */
export function startRunLog(kind: string): string | undefined {
  const logFile = mirror(kind);
  if (maySend()) {
    openSteps(kind);
    process.once("exit", clearUp);
  }
  return logFile;
}

/** What the command has said last as an error, since the last empty line: when it does not end well, that is why. */
let lastSaid: string[] = [];

/**
 * The last thing of a command that may send: what it wrote into the record of what is spent does not count when no money has left. Of
 * a command that a person has typed, the steps are needed no longer than until the end of each is known.
 */
function clearUp(code: number): void {
  try {
    const { file, forQueue } = ownSteps()!, run = readRun(file);
    if (!run) return;
    if (cameToNothing(run)) run.spends.forEach(takeBackSpend);
    // the queue reads its own when the trade has ended
    if (!forQueue && run.steps.every((s) => s.is)) removeRun(file);
    else noteEnd(code, code ? lastSaid.join("\n") || undefined : undefined);
  } catch {
    // it counts, and the next run of the queue looks again (unfinished.ts)
  }
}

/** The line that was typed, for the log. An endpoint of one's own has its password in the address, so of --rpc only the place is kept. */
const typed = (argv: string[]): string =>
  argv
    .map((a, i) => {
      const url = argv[i - 1] === "--rpc" ? a : /^--rpc=(.*)$/s.exec(a)?.[1];
      return url === undefined ? a : a.slice(0, a.length - url.length) + (URL.canParse(url) ? new URL(url).host : "...");
    })
    .join(" ");

/** An error of viem names the endpoint it came from with its whole address, and in that of one's own there is a password. Only its place stays. */
export const withoutAddress = (text: string): string => text.replace(/^(\s*URL: )(\S+:\/\/\S*)/gm, (_all, says: string, url: string) => says + (URL.canParse(url) ? new URL(url).host : "..."));

function mirror(kind: string): string | undefined {
  const logFile = path.join(TRADE_LOGS, new Date().toISOString().replace(/[:.]/g, "-") + "-" + kind + "-" + process.pid + ".log");
  const logLine = (s: string) => {
    try {
      appendFileSync(logFile, withoutAddress(s) + "\n");
    } catch {
      /* logging must never break a run */
    }
  };
  try {
    mkdirSync(TRADE_LOGS, { recursive: true });
    logLine("# " + new Date().toISOString() + "  npm run " + kind + " -- " + typed(process.argv.slice(2)));
    for (const k of ["log", "error", "warn"] as const) {
      const orig = console[k].bind(console);
      console[k] = (...a: unknown[]) => {
        orig(...a);
        const text = a.map((x) => (typeof x === "string" ? x : x instanceof Error ? x.stack ?? x.message : String(x))).join(" ");
        logLine(text);
        if (k === "error") lastSaid = text.trim() ? [...lastSaid, text] : [];
      };
    }
    const crashed = (how: string) => (e: unknown) => {
      const all = withoutAddress((e as Error | undefined)?.stack ?? String(e));
      logLine(how + " " + all);
      lastSaid = [withoutAddress((e as Error | undefined)?.message ?? all)];
      process.stderr.write((e instanceof Stopped ? "STOPPED  " + e.message : all) + "\n");
      process.exit(1);
    };
    process.on("uncaughtException", crashed("UNCAUGHT"));
    process.on("unhandledRejection", crashed("UNHANDLED"));
    console.log("LOG      " + logFile);
    return logFile;
  } catch {
    return undefined;
  }
}
