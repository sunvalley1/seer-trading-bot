/**
 * What a command sends, step by step, on the disk before the network hears of it.
 *
 * A trade can be a hundred transactions long, and it can end between any two of them: the PC goes off, somebody says no in the
 * wallet, a transaction gets stuck. What really happened then is asked of the chain (fate.ts), and whoever asks has to know what was
 * planned and what was signed. An exit code tells neither, and the log is text for people.
 *
 * Every command that sends has one file, with one JSON object to a line. The executor names it for the trade that it starts
 * (SEER_STEPS), so that the next run finds it when the PC goes off; a command that a person types gets one of its own. The file goes
 * away when everything in it is settled and written down where it belongs (unfinished.ts). What lies in the folder is not cleared up yet.
 *
 * So a file without a step means that nothing was sent: a step is written down before it is signed, or before a browser wallet is
 * asked, its hash before anybody is given the transaction, and what cannot be written down is not sent.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { uptime } from "node:os";
import path from "node:path";
import type { Address, Hex } from "viem";
import { chainTime } from "./clock.js";
import { SAVINGS_RATE, VAULT_MONEY, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { AGENT } from "./env.js";
import { addLines, alive, openable } from "./lock.js";
import type { Item } from "./queue-file.js";
import { recordsOf } from "./paths.js";

/** Why a command ends before its end, in a sentence that says all there is to say: nobody needs to see where in the program it happened. */
export class Stopped extends Error {}

/** A call of the plan: enough to know its transaction again on the chain, whatever number and fee it got. */
export interface Planned {
  label: string;
  to: Address;
  /** the function: the first four bytes of what is sent */
  does: Hex;
}

/**
 * What became of a step. "done" and "failed" (it reverted) are in a block. The others can never happen: another transaction has used
 * up its number ("taken back"), the time it had ran out ("too late"), somebody said no in the wallet ("declined"), or nobody ever
 * had it ("not sent").
 */
export type StepEnd = "done" | "failed" | "taken back" | "too late" | "declined" | "not sent";

export interface Step extends Planned {
  at: string;
  /** the number of its transaction. A browser wallet gives its own, so there it is missing until an endpoint has shown it */
  nonce?: number;
  /** for a browser wallet: the first number that was free when it was asked */
  next?: number;
  /** several calls that a browser wallet was asked to send as one. Then `to` is the wallet itself, and `does` is empty */
  calls?: Planned[];
  /** all versions that were signed, the newest last. The same call with a higher fee has another hash and the same number: only one can happen */
  hashes: Hex[];
  /** a swap cannot happen any more after this time (in seconds) */
  until?: number;
  is?: StepEnd;
  /** what the wallet's balances changed by, by the token's address in lower case */
  changes?: Record<string, string>;
  /** of an earlier list of calls: the command has looked at the market again since, and made a new one */
  earlier?: boolean;
}

/** What a command has sent, as its file says it. */
export interface Run {
  file: string;
  at?: string;
  /** the command: trade, unwind, redeem, unstick */
  kind?: string;
  /** what it carries out for the queue; undefined for a command that a person has typed */
  item?: Item;
  /** what a person has typed */
  args?: string[];
  chain?: number;
  wallet?: Address;
  /** the number (PID) of the program that sends */
  pid?: number;
  /** the queue's command has got to its work, and says itself how it ends (`ended`) */
  up?: boolean;
  /** The calls as they were about to be sent, permissions and all: the last such list. A long exit goes in rounds, and makes one for each. */
  plan: Planned[];
  steps: Step[];
  /** the lines that it wrote into the record of what is spent (limits.ts), by their ids */
  spends: string[];
  /** How the command ended by itself, and what it said last. Missing for as long as it runs, and when something ended it from outside. */
  ended?: { code: number; said?: string };
}
/** Giving a contract leave to take a token, approve() or setApprovalForAll(). It moves no money. */
export const isPermission = (p: Pick<Planned, "does"> & Pick<Step, "calls">): boolean => (p.calls ? p.calls.every((c) => isPermission(c)) : p.does === "0x095ea7b3" || p.does === "0xa22cb465");
/** The savings dollars of a chain, what they are made from, and its own coin as a token. */
const moneyOn = (chain: ChainId): Set<string> =>
  new Set([...Object.entries(VAULT_MONEY[chain] ?? {}).flat(), ...Object.entries(SAVINGS_RATE[chain] ?? {}).flatMap(([token, { dollar }]) => [token, dollar]), WRAPPED_NATIVE[chain] ?? ""].map((t) => t.toLowerCase()));
/**
 * Whether a step that is done has only got the money ready: a permission, or one kind of money changed into another, for example the
 * coin that a person sends into the savings dollar. Nothing is spent by that and no trade has begun.
 */
export function onlyPrepared(s: Omit<Step, "at">, chain: number | undefined): boolean {
  if (isPermission(s)) return true;
  const money = moneyOn(chain as ChainId), tokens = Object.keys(s.changes ?? {});
  // wrapping the chain's own coin moves no token
  return s.is === "done" && (tokens.length ? tokens.every((t) => money.has(t.toLowerCase())) : s.to.toLowerCase() === WRAPPED_NATIVE[chain as ChainId]?.toLowerCase());
}
/** Whether it is certain, without asking anybody, that a command has spent no money and that nothing it has sent still can. */
export const cameToNothing = (run: Pick<Run, "steps" | "chain">): boolean => run.steps.every((s) => s.is && (s.is !== "done" || onlyPrepared(s, run.chain)));

const folder = (agentId: string | undefined) => path.join(recordsOf(agentId).queue, "steps");
/** The name of a file for an item. Its id comes from a file where an AI can write too, so not every text will do. */
const nameFor = (id: string) => (/^[\w-]{1,100}$/.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 32)) + ".jsonl";
/** Where the steps of an item of this agent's queue are written down. Every start has a file of its own, so that a try that was given up cannot write into the next one's. */
export const stepsOf = (item: Pick<Item, "id" | "startedAt">): string => path.join(folder(AGENT), nameFor((item.id + "-" + item.startedAt).replace(/[:.]/g, "-")));

function add(file: string, line: object, mustBeThere = false): void {
  try {
    openable(file, () => {
      if (mustBeThere && !existsSync(file)) throw new Stopped("what started this has given it up meanwhile");
      mkdirSync(path.dirname(file), { recursive: true });
      // on the disk: a power cut must not take the line and leave the transaction. And in a line of its own: a full disk can have cut the one before
      // short, and a step that is glued to it is one that nobody knows of, so the trade would be sent again
      addLines(file, [line]);
    });
  } catch (e) {
    throw new Stopped("Nothing more is sent, because it could not be written down first: " + (e as Error).message);
  }
}

/** Begins the file of an item, before its trade is started. */
export function beginRun(item: Item): string {
  const file = stepsOf(item);
  add(file, { run: { at: item.startedAt, kind: item.kind ?? "trade", item, chain: Number(item.chain), wallet: item.wallet } });
  return file;
}
/** Notes which program carries it out. */
export const carriedOutBy = (file: string, pid: number | undefined): void => add(file, { run: { pid } }, true);

/** The file of the command that runs now; undefined for one that sends nothing. */
let own: string | undefined;
/** the queue has started this command, and reads its file afterwards */
let forQueue = false;
/** what is written into it before anything else, because a command that is refused before its first step needs no file */
let head: object | undefined;
let begun = 0;
/** the transactions whose end this command has not seen yet */
const watched = new Map<Hex, { step: number; wallet: Address }>();
const wallets = new Map<number, Address>();
export const ownSteps = (): { file: string; forQueue: boolean } | undefined => (own ? { file: own, forQueue } : undefined);
function note(line: object): void {
  if (!own) return;
  if (head) add(own, head);
  head = undefined;
  add(own, line, forQueue);
}

/** From now on this command writes down what it sends. Called when it is clear that it may send (runlog.ts). */
export function openSteps(kind: string): void {
  const given = process.env.SEER_STEPS?.trim();
  delete process.env.SEER_STEPS; // it is this command's, not that of one it may start
  forQueue = !!given;
  own = given || path.join(folder(AGENT), new Date().toISOString().replace(/[:.]/g, "-") + "-" + kind + "-" + process.pid + ".jsonl");
  head = given ? undefined : { run: { pid: process.pid, at: new Date().toISOString(), kind, args: process.argv.slice(2) } };
  // at once: whoever started this may be gone by the time it sends something
  if (given) note({ run: { pid: process.pid, up: true } });
}

/** The whole trade as it is about to be sent, permissions and all. What was sent before belongs to an earlier list, if there was one. */
export const notePlan = (calls: readonly Planned[]): void => note({ plan: calls });
/** A line of the record of what is spent, before it is written there: when no money leaves after all, it is taken back by this id. */
export const noteSpend = (id: string): void => note({ spend: id });

/** A step begins: call this before it is signed, or before a browser wallet is asked. Throws when it cannot be written down. */
export function beginStep(step: Omit<Step, "at" | "hashes"> & { chain: number; wallet: Address }): number {
  note({ step: begun, at: new Date(chainTime() * 1000).toISOString(), ...step }); // fate.ts compares it with the clock of the chain
  wallets.set(begun, step.wallet);
  return begun++;
}
/** A version of it was signed, or a browser wallet has sent it. Call this before it is given to anybody. */
export function noteHash(step: number, hash: Hex, nonce?: number): void {
  note({ step, hash, nonce });
  if (wallets.has(step)) watched.set(hash, { step, wallet: wallets.get(step)! });
}
/** The number that a browser wallet has given it, which is seen for as long as it waits. By that it is known later what took its place. */
export function noteNumber(hash: Hex, nonce: number): void {
  const step = watched.get(hash)?.step;
  try {
    if (step !== undefined) note({ step, nonce });
  } catch {
    // it can be looked for without it
  }
}
/** What this command saw become of it. It may be missing: then the chain is asked. */
export function endStep(step: number, is: StepEnd, hash?: Hex, changes?: Record<string, string>): void {
  for (const [h, w] of watched) if (w.step === step) watched.delete(h);
  try {
    note({ step, is, hash, changes });
  } catch {
    // the transaction is what it is, whether this can be written or not
  }
}
/**
 * The command ends by itself. Whoever started it sees an exit code, and that can be somebody else's word: Windows gives one of its own
 * to a program that it ends, also to one that had done everything and was only leaving.
 */
export function noteEnd(code: number, said?: string): void {
  if (!own || head) return; // nothing of it is written down, so nobody asks
  try {
    note({ ended: { code, said: said?.slice(0, 2_000) } });
  } catch {
    // then it counts as cut off, and what became of its steps is asked of the chain all the same
  }
}
/** The step of this command that a transaction is, while its end is not known; undefined for one of somebody else. */
export const stepOf = (hash: Hex): { step: number; wallet: Address } | undefined => watched.get(hash);

/** What a file says; undefined when there is none. A line that a crash cut short was never followed by what it announces. */
export function readRun(file: string): Run | undefined {
  if (!existsSync(file)) return undefined;
  const run: Run = { file, plan: [], steps: [], spends: [] };
  const steps = new Map<number, Step>();
  for (const text of openable(file, () => readFileSync(file, "utf8")).split("\n")) {
    let l: any;
    try {
      l = JSON.parse(text);
    } catch {
      continue;
    }
    if (l?.run) Object.assign(run, l.run);
    else if (Number.isInteger(l?.ended?.code)) run.ended = l.ended;
    else if (typeof l?.spend === "string") run.spends.push(l.spend);
    else if (Array.isArray(l?.plan)) {
      run.plan = l.plan;
      for (const s of steps.values()) s.earlier = true;
    } else if (Number.isInteger(l?.step)) {
      const { step, hash, is, changes, chain, wallet, nonce, ...rest } = l;
      const known = steps.get(step);
      if (!known) {
        if (!rest.label) continue; // its beginning is missing
        steps.set(step, { ...rest, hashes: [] });
        run.chain ??= chain;
        run.wallet ??= wallet;
      }
      const s = steps.get(step)!;
      if (nonce !== undefined) s.nonce = nonce;
      if (hash) s.hashes = [...s.hashes.filter((h) => h !== hash), hash];
      if (is) Object.assign(s, { is, changes });
    }
  }
  run.steps = [...steps].sort(([a], [b]) => a - b).map(([, s]) => s);
  return run;
}

export const removeRun = (file: string): void => rmSync(file, { force: true });

/** A command that sends writes a line at least this often, unless a person has gone away in the middle of confirming. */
const SILENT_MS = 2 * 3600_000;
/** Whether the command is still at it: the program that had started it can be gone, and this one goes on by itself. */
export function goesOn(run: Run): boolean {
  const written = statSync(run.file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  // after the PC has been started again another program can have this number
  return alive(run.pid) && Date.now() - written < SILENT_MS && written > Date.now() - uptime() * 1000;
}
/** From now on this agent looks after the commands whose steps nobody has cleared up yet. */
export function handOverRuns(to: string): void {
  for (const { file } of openRuns()) {
    mkdirSync(folder(to), { recursive: true });
    renameSync(file, path.join(folder(to), path.basename(file)));
  }
}
/** The commands of an agent whose steps nobody has cleared up yet. */
export function openRuns(agentId = AGENT): Run[] {
  const dir = folder(agentId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().flatMap((f) => readRun(path.join(dir, f)) ?? []);
}
