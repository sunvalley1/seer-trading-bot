/**
 * One program at a time through a change to a file that several of them share. The agents and a person's own commands run
 * side by side, and of two that read a file, change it and write it back at the same moment, one loses its change: a market
 * the person removed is back, or two trades each see room under a limit that has room for one.
 *
 * The lock is a second file next to it, `<file>.lock`, made on the condition that it is not there yet.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Nothing done under a lock takes this long. One this old was left by a program that was ended in the middle. */
const ABANDONED_MS = 10_000;
const PATIENCE_MS = 30_000;
/** What Windows says about a file that somebody has open for a moment, or that is just being deleted. */
export const BUSY = ["EPERM", "EBUSY", "EACCES"];

export const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "";
/** Waits without letting anything else in this program run. */
export const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Does `work` on a file of ours. When it cannot be opened, the reason is a sentence: a message from Windows tells a person nothing. */
export function openable<T>(file: string, work: () => T): T {
  try {
    return work();
  } catch (e) {
    if (!errorCode(e)) throw e; // a sentence already
    throw new Error(path.basename(file) + " cannot be read or written. Check that the disk is not full and that no other program has the file open, then try again.", { cause: e });
  }
}

/**
 * Adds a line for each of these to a record, on the disk before anything else happens: a power cut must not take the line and leave the
 * trade. Call it with the lock of the file.
 */
export function addLines(file: string, items: readonly unknown[]): void {
  // after a line that a crash cut short, the next one would be glued to it
  const cut = existsSync(file) && !/(^|\n)$/.test(readFileSync(file, "utf8"));
  appendFileSync(file, (cut ? "\n" : "") + items.map((i) => JSON.stringify(i) + "\n").join(""), { flush: true });
}

/** Puts `text` in the place of a file in one step, so that a crash, or a reader in between, never sees half of it. */
export function replaceFile(file: string, text: string): void {
  const temp = file + ".tmp-" + process.pid;
  writeFileSync(temp, text, { flush: true });
  for (let i = 0; ; i++) {
    try {
      return renameSync(temp, file);
    } catch (e) {
      // Windows refuses while another program (a reader, a virus scanner) has the old file open for a moment
      if (i >= 20 || !BUSY.includes(errorCode(e))) {
        rmSync(temp, { force: true });
        throw e;
      }
      pause(50);
    }
  }
}

function ageOf(lock: string): number {
  try {
    return Math.abs(Date.now() - statSync(lock).mtimeMs); // one from the future is as old: the clock has been set back since
  } catch {
    return 0; // just taken away
  }
}

function takeAway(lock: string): void {
  for (let i = 0; i < 20; i++) {
    try {
      return rmSync(lock, { force: true });
    } catch {
      pause(25); // and if it stays, it soon counts as abandoned
    }
  }
}

/**
 * Takes away a lock that was left behind. One program at a time does so, and it looks at the age once more: of several that saw
 * the old lock at the same moment, a slower one would otherwise take away the new lock of the one that was quicker.
 */
function breakOpen(lock: string, abandoned: number): void {
  const turn = lock + "-old";
  try {
    closeSync(openSync(turn, "wx"));
  } catch {
    if (ageOf(turn) > abandoned) takeAway(turn); // whoever was at this was ended in the middle of it
    return;
  }
  if (ageOf(lock) > abandoned) takeAway(lock);
  takeAway(turn);
}

const held = new Set<string>();

/**
 * Does `change` while no other program is inside withLock() for the same file. Read whatever the change depends on inside
 * it, keep it short, and ask nobody anything in it: the others are standing still meanwhile. Throws a sentence when the
 * file does not come free.
 */
export function withLock<T>(file: string, change: () => T): T {
  const lock = path.resolve(file) + ".lock";
  if (held.has(lock)) return change(); // this program has it already, further up
  return openable(file, () => whileHeld(lock, file, change));
}

function whileHeld<T>(lock: string, file: string, change: () => T): T {
  mkdirSync(path.dirname(lock), { recursive: true });
  const began = performance.now(); // goes on evenly when somebody sets the clock
  // not the same for all who wait, so that they seldom go for an abandoned lock together
  const abandoned = ABANDONED_MS * (1 + Math.random() / 2);
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if (errorCode(e) !== "EEXIST" && !BUSY.includes(errorCode(e))) throw e;
    }
    if (performance.now() - began > PATIENCE_MS) throw new Error(path.basename(file) + " is in use by another program, or this folder cannot be written to. Try again in a minute.");
    if (ageOf(lock) > abandoned) breakOpen(lock, abandoned);
    pause(10 + Math.random() * 20);
  }
  held.add(lock);
  try {
    return change();
  } finally {
    held.delete(lock);
    takeAway(lock);
  }
}

/** The numbers that have been looked up, for as long as their programs run. */
const isOurs = new Map<number, boolean>();

/**
 * Whether one of our programs, which all run in Node, has this number (PID) now. The number of one that is gone can belong to any
 * other program: on a PC in use about one in twenty is taken, so after a restart in the middle of a round a leftover lock would
 * now and then keep the bot waiting for hours.
 */
export function alive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid < 0) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (errorCode(e) !== "EPERM") {
      isOurs.delete(pid);
      return false;
    }
  }
  if (!isOurs.has(pid)) isOurs.set(pid, pid === process.pid || isNode(pid));
  return isOurs.get(pid)!;
}

/** Asks Windows for the name of the program with this number. When it does not say, it may be one of ours. */
function isNode(pid: number): boolean {
  if (process.platform !== "win32") return true;
  const r = spawnSync("tasklist", ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 5_000 });
  const name = /^"([^"]+)","\d+"/m.exec(r.stdout ?? "")?.[1];
  return !name || /^node/i.test(name);
}

/**
 * Who holds a file taken with holdLock() now. One whose program is gone is a leftover, and so is one older than `maxMs`,
 * whatever runs under that number meanwhile.
 */
export function holderOf(file: string, maxMs: number): { pid: number; since: string } | undefined {
  try {
    const [pid, since] = readFileSync(file, "utf8").split(/\s+/);
    return alive(Number(pid)) && Date.now() - Date.parse(since) < maxMs ? { pid: Number(pid), since } : undefined;
  } catch {
    return undefined; // nobody has it
  }
}

/** The files that this program gives back when it ends. Whoever takes one, gives it back and takes it again does not ask for that twice. */
const leaving = new Set<string>();

/**
 * Takes `file` for as long as this program runs: for work that goes on for hours, where withLock() is for a moment. Returns
 * who has it when that is another program, and undefined when this one has it now. Whoever comes looks and takes in one step,
 * so of two that find the same leftover only one gets it.
 */
export function holdLock(file: string, maxMs: number): { pid: number; since: string } | undefined {
  holderOf(file, maxMs); // whose number it is takes Windows a moment to say, and under the lock nothing may take long
  const other = withLock(file, () => {
    const now = holderOf(file, maxMs);
    if (now && now.pid !== process.pid) return now;
    replaceFile(file, process.pid + " " + new Date().toISOString()); // in one step: a reader that finds it empty takes it for free
    return undefined;
  });
  if (!other && !leaving.has(file)) {
    leaving.add(file);
    process.once("exit", () => {
      try {
        if (readFileSync(file, "utf8").startsWith(process.pid + " ")) rmSync(file);
      } catch {
        /* gone already, and a leftover does no harm */
      }
    });
  }
  return other;
}

/**
 * Whether this program still has what it took with holdLock(), whose time then begins anew. Ask before each step that only one at a time
 * may do. After a night in which the PC slept, a holder counts as gone and another may have come: false, also when that one is done
 * by now, because it has worked with the same things.
 */
export function stillHeld(file: string): boolean {
  return withLock(file, () => {
    try {
      if (!readFileSync(file, "utf8").startsWith(process.pid + " ")) return false;
    } catch {
      return false; // somebody had it, and has given it back
    }
    replaceFile(file, process.pid + " " + new Date().toISOString());
    return true;
  });
}

/** Gives back a file taken with holdLock() before this program ends. */
export const letGo = (file: string): void => takeAway(file);
