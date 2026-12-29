/**
 * What is on record about the work of an agent: its passes, and which of the two cycles a day it is now. Read by
 * `npm run cycle`, which decides from it what is left to do, and by `npm run status`, which shows it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseChainId } from "./config.js";
import { alive, holderOf } from "./lock.js";
import { recordsOf } from "./paths.js";

/**
 * How long one run may last: the scheduled task's own ExecutionTimeLimit (scripts/schedule.ps1), six hours, because with a
 * long list of markets a pass can take more than three. A record, lock or child older than this is a leftover, whatever its
 * PID says now.
 */
export const RUN_LIMIT_MS = 6 * 3600_000;
/** Turning the bot on takes a minute or two on a slow PC, and turning it off less. A program that is at it for longer hangs. */
export const SWITCH_LIMIT_MS = 15 * 60_000;

const DEFAULT_TIMES = "11:00,21:00";
let said = false;

/** The times of day a cycle starts, as "11:00", in order: CYCLE_STARTS in .env. */
export function cycleTimes(text = process.env.CYCLE_STARTS?.trim() || DEFAULT_TIMES): string[] {
  const times = text.split(/[\s,;]+/).filter(Boolean).map((t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t);
    return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? m[1].padStart(2, "0") + ":" + m[2] : undefined;
  });
  if (times.length && times.every((t) => t)) return [...new Set(times as string[])].sort();
  // without this a slip of the pen left no cycle at all, and the bot did nothing for good
  if (!said) console.error("CYCLE_STARTS in .env is not a list of times like 11:00,21:00, so these two are used. To change them: npm run setup");
  said = true;
  return cycleTimes(DEFAULT_TIMES);
}

const at = (time: string, days: number, now: Date): Date => {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d;
};
/** When the cycle that is going on now began. */
export function cycleStartAt(now = new Date(), times = cycleTimes()): Date {
  const began = [-1, 0].flatMap((days) => times.map((t) => at(t, days, now))).filter((d) => d <= now);
  return new Date(Math.max(...began.map(Number)));
}
/** When the next one begins. */
export function nextCycleAt(now = new Date(), times = cycleTimes()): Date {
  const coming = [0, 1].flatMap((days) => times.map((t) => at(t, days, now))).filter((d) => d > now);
  return new Date(Math.min(...coming.map(Number)));
}

/**
 * Written when a scheduled run begins and when it ends. Windows may start the bot every half hour without it ever getting that far,
 * because the Node it was set up with is gone or a security program stands in the way, and nothing else would show that.
 */
const CAME_UP = path.join(recordsOf(undefined).passes, "came-up.txt");
const RUN_LOCK = path.join(path.dirname(CAME_UP), "cycle.lock");
/** Whether a run of the bot is going on now. */
export const atWork = (): boolean => !!holderOf(RUN_LOCK, RUN_LIMIT_MS);
/** Whether the last run was ended in the middle, as by a power cut: every other one takes its lock away. The next one goes on where it was. */
export const cutOff = (): boolean => existsSync(RUN_LOCK) && !atWork();
export function noteCameUp(): void {
  try {
    mkdirSync(path.dirname(CAME_UP), { recursive: true });
    writeFileSync(CAME_UP, new Date().toISOString() + "\n");
  } catch {
    /* status is mistaken then, and the run goes on */
  }
}
const STARTED_AGAIN = path.join(path.dirname(CAME_UP), "started-again.txt");
/** `npm start` has taken back an `npm stop`. What settled in between is collected by the run that follows, although its round has looked for that before. */
export function noteStartedAgain(): void {
  mkdirSync(path.dirname(STARTED_AGAIN), { recursive: true });
  writeFileSync(STARTED_AGAIN, new Date().toISOString() + "\n");
}
/** When that was the last time, in ms; 0 when it never was. */
export const startedAgainAt = (): number => (existsSync(STARTED_AGAIN) && Date.parse(readFileSync(STARTED_AGAIN, "utf8").trim())) || 0;

/**
 * Whether the run that Windows started at `start` has come up; undefined while it still may. While a run is at work, which can be for
 * hours, Windows passes over the next starts and yet writes them down as the last one: those need not come up.
 */
export function cameUp(start: Date): boolean | undefined {
  const came = statSync(CAME_UP, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (came > start.getTime() - 10_000 || atWork()) return true;
  return Date.now() - start.getTime() < 5 * 60_000 ? undefined : false;
}

export interface PassRecord {
  dir: string;
  chain: number;
  started: Date;
  /** "finished", "failed", "undecided", "running", "stopped" (by a person), "usage limit" and "signed out" (the AI did not begin), "out of time", "no result" */
  status: string;
  pid?: number;
  /** its runner has ended, or was found dead */
  exited: boolean;
  /** it wrote its report, which is its decision */
  report: boolean;
  /** its markets moved before what it decided could be sent, or somebody changed the bot meanwhile (changed.ts), so the decision does not stand */
  setAside: boolean;
}

/** A pass's folder, named for the moment pass.ts started: it is made before anything is launched. */
export const PASS_FOLDER = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-chain(\d+))?$/;

/** An agent's passes, oldest first; without an id those of the folder as one bot. `since`: only those that began after it, which spares reading a year of records. */
export function passesOf(agentId: string | undefined, since = 0): PassRecord[] {
  const { passes } = recordsOf(agentId);
  if (!existsSync(passes)) return [];
  const out: PassRecord[] = [];
  for (const name of readdirSync(passes)) {
    const m = PASS_FOLDER.exec(name);
    if (!m) continue;
    const dir = path.join(passes, name);
    const started = new Date(m[1] + "T" + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5] + "Z");
    if (started.getTime() < since) continue;
    // a --prompt-only run writes its prompt and stops before result.json; it was never an attempt
    if (!existsSync(path.join(dir, "result.json")) && existsSync(path.join(dir, "prompt.md"))) continue;
    // a pass that died before writing its result is an attempt that failed
    const r = resultOf(dir);
    out.push({
      dir,
      // folders of an older version name a chain only when it was not the folder's own
      chain: m[6] ? Number(m[6]) : parseChainId(undefined),
      started,
      status: String(r?.status ?? (r ? "?" : "no result")),
      pid: typeof r?.pid === "number" ? r.pid : undefined,
      // exitedAt is the runner's own last word; runnerGoneAt is cycle.ts's, for a runner it found dead (markRunnersGone)
      exited: !!r?.exitedAt || !!r?.runnerGoneAt,
      report: existsSync(path.join(dir, "report.md")),
      setAside: !!r?.setAsideAt,
    });
  }
  return out.sort((a, b) => a.started.getTime() - b.started.getTime());
}

/** A pass's result.json; undefined when it is not there or damaged. */
export function resultOf(dir: string): Record<string, unknown> | undefined {
  try {
    const r = JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")) as unknown;
    return r && typeof r === "object" ? (r as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
/** Adds to a pass's result.json. */
export const noteResult = (dir: string, more: Record<string, unknown>): void => writeFileSync(path.join(dir, "result.json"), JSON.stringify({ ...resultOf(dir), ...more }, null, 2));

/**
 * Whether a pass is still going. It is until pass.ts writes exitedAt, which it does last, after its executor: "finished" alone
 * only means the model is done, and the executor may still be trading. Or until cycle.ts has found its runner dead.
 */
export function running(p: PassRecord, now = Date.now()): boolean {
  const age = now - p.started.getTime();
  if (p.exited || age > RUN_LIMIT_MS) return false;
  if (p.pid) return alive(p.pid);
  // no PID recorded: a pass of an older version, which may be executing after marking itself finished
  return p.status !== "no result" && age < 150 * 60_000;
}

/** A pass that a person stopped, or that the AI turned away at once (its usage limit, a sign-in), did not get its try: it is not an attempt. */
export const isAttempt = (p: PassRecord) => p.report || !["stopped", "usage limit", "signed out"].includes(p.status);

/** How often a pass is started again in one cycle until one of them decides. */
export const maxAttempts = (): number => {
  const v = Number(process.env.CYCLE_MAX_ATTEMPTS?.trim() || 3);
  return v >= 0 && Number.isFinite(v) ? v : 3;
};

/** Whether an agent has nothing more to do on a chain in the cycle that is going on: its last pass there decided. */
export function roundIsOver(agentId: string | undefined, chain: number, start = cycleStartAt()): boolean {
  const last = passesOf(agentId, start.getTime()).filter((p) => p.chain === Number(chain) && isAttempt(p)).pop();
  return !!last?.report && !last.setAside;
}

/** How long a pass may take, in minutes: PASS_TIMEOUT_MIN in .env, else an hour, and more for a long list of markets. */
export function passMinutes(markets: number): number {
  const set = Number(process.env.PASS_TIMEOUT_MIN);
  return set > 0 && Number.isFinite(set) ? set : Math.min(150, 60 + Math.max(0, markets - 10));
}
