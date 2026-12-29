/**
 * Budget mode's spending limits, in dollars, enforced where money leaves: in `npm run trade --yes` itself, so they hold
 * whichever way a trade was started (the queue's executor, a person, or an AI that was not supposed to).
 *
 *   MAX_TRADE  the most one trade may spend
 *   MAX_DAILY  the most all trades together may spend in any 24 hours, with what the network takes for sending
 *
 * What a trade spends is the new money it takes out of the wallet's cash: the collateral swapped in on a direct buy, the
 * complete sets minted on a split or a fade (their net cost is lower once the other legs are sold). Outcome tokens the
 * wallet already holds cost nothing new. The caller turns it into dollars first (usdPerUnit in money.ts).
 *
 * Every live trade in budget mode is written to spend.jsonl in the queue's folder before its first transaction is sent, so
 * a trade that fails half-way still counts: the limits err on the side of spending less, and so does everything here about
 * a file that is damaged. When it is certain that no money has left after all, a line of its own takes that back
 * (takeBackSpend): nothing in this file is ever changed or left out, because the cloud joins two versions of it line by
 * line. As soon as money has left for a trade, another line says that it stands (spendStands), and nothing takes it back any
 * more. In the cloud the workflow commits this file, so the next run sees it. Each agent has a ledger of its own, and the
 * limits are per agent.
 *
 * On a PC the same lines are written a second time, next to the key of the agent's wallet: a copy of this folder has the same wallet, and
 * two of them would each spend the whole limit of a day from it. It also counts when the ledger in the folder is gone.
 *
 * What the network took for a transaction is a line of its own, from the receipt (network-fee.ts), also for one that is no trade: money
 * is changed, a position is left, winnings are collected. All of them count for the day, and none of those is ever held up by a limit.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getAddress, type Address } from "viem";
import { agentWith, sharedWallet } from "./agent-wallets.js";
import { canSignFor, keyHome } from "./botkey.js";
import { wrongClock } from "./clock.js";
import { addLines, openable, withLock } from "./lock.js";
import { AGENT, agentSettings } from "./env.js";
import { recordsOf } from "./paths.js";
import type { Executed, Item } from "./queue-file.js";
import { botMode, limits } from "./settings.js";
import { DEFAULT_LIMITS } from "./sizing.js";
import { noteSpend } from "./steps.js";
import { list } from "./words.js";

/** An agent's ledger; without an id that of the folder as one bot. */
const ledgerOf = (id: string | undefined) => path.join(recordsOf(id).queue, "spend.jsonl");
// SEER_SPEND_LEDGER moves this program's own (tests use it)
const LEDGER = process.env.SEER_SPEND_LEDGER?.trim() || ledgerOf(AGENT);
/** An agent's ledger, and the one next to the key of its wallet, where this program can sign for it. */
const ledgersOf = (file: string, wallet: string | undefined) => [file, ...(canSignFor(wallet) ? [path.join(keyHome(), getAddress(wallet as Address) + ".spent.jsonl")] : [])];
const own = () => ledgersOf(LEDGER, process.env.LIQUIDITY_WALLET);
/** Does `change` while nobody else writes in any of them. */
const inAll = (files: readonly string[], change: () => void): void => (files.length ? withLock(files[0], () => inAll(files.slice(1), change)) : change());
const DAY_MS = 24 * 3600_000;
/** Lines from before the limits were in dollars have a size and no `usd`. The dearest unit they can be in, sDAI on Gnosis, was worth $1.27. */
const OLD_UNIT_USD = 1.3;

interface Spend {
  at: string;
  chain: number;
  market: string;
  route: string;
  /** in the token the trade spends */
  size: number;
  usd?: number;
  /** by which it can be taken back */
  id?: string;
  /** the id of the line that this one takes back. A version that does not know this reads a trade of $0 here, and counts the other line. */
  undoes?: string;
  /** the id of the line that counts for good, whatever takes it back. This one is a trade of $0 as well */
  stands?: string;
}
/** What the network took for one transaction, which `fee` names. Nothing takes it back: it is gone, whatever became of the trade. */
interface Fee {
  at: string;
  chain: number;
  /** in the chain's own coin */
  coin: number;
  usd: number;
  fee: string;
}
type Line = Spend & Partial<Pick<Fee, "fee">>;
/** What the cloud holds for the trades of a run until it knows what they cost (cloud-finish.ts, `hold`): on no chain and in no market. */
const isHeld = (s: Line): boolean => s.chain === 0 && !s.market;

/** A line of which nothing can be read counts as more than any limit. The one after it says how old it is. */
const UNREADABLE = { at: "" } as Line;
/** The beginning of a line, or the zeros that a power cut leaves. The trade of it was never sent, because the line is written first. */
const CUT_SHORT = /^\0*(\{[^}]*)?$/;
/**
 * The spends in one line. After one that a crash has cut short the next may be glued to it, so each {...} in it is tried by itself. Where
 * there is none in more than a beginning, another program has written the file anew, in letters or lines of its own.
 */
function spendsIn(line: string): Line[] {
  try {
    return [JSON.parse(line) as Line | null].flat().filter((s): s is Line => !!s && typeof s === "object" && !Array.isArray(s));
  } catch {
    const pieces = [...line.matchAll(/\{[^{}]*\}/g)].map(([piece]) => piece);
    return pieces.length && pieces[0] !== line ? pieces.flatMap(spendsIn) : CUT_SHORT.test(line) ? [] : [UNREADABLE];
  }
}

const ledger = (file: string) => openable(file, () => (existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim()).flatMap(spendsIn) : []));

/** The dollars of one spend; Infinity when nobody can tell any more, and then nothing is spent until a person has looked. */
function usdOf(s: Spend): number {
  if (typeof s.usd === "number" && s.usd >= 0) return s.usd;
  return typeof s.size === "number" && s.size >= 0 ? s.size * OLD_UNIT_USD : Infinity;
}

/** Rounded up to the cent, so a trade a hair over $5 is not said to spend $5.00. Everything that says what was or would be spent uses this one. */
export const dollars = (usd: number) => (Number.isFinite(usd) ? "$" + (Math.ceil(usd * 100 - 1e-6) / 100).toFixed(2) : "an amount that cannot be read");

/** A limit as it is said to people and AIs: never with a dollar sign in front of "no limit". */
export const limitText = (limit: number | undefined) => (limit === undefined ? "no limit" : "$" + limit);
/** What each agent may do with its money: "$5 a trade, $10 a day with network fees, and it plans with at most $20". */
export function limitsText(): string {
  const { bankrollMax, maxTrade, maxDaily } = limits();
  const each = (limit: number | undefined, what: string) => (limit === undefined ? "no limit for " + what : "$" + limit + " " + what);
  return each(maxTrade, "a trade") + (botMode() === "budget" ? ", " + each(maxDaily, "a day") + (maxDaily ? " with network fees" : "") : "") + ", and it plans with " + (bankrollMax === undefined ? "all the wallet holds" : "at most $" + bankrollMax);
}

/** Why no new trade fits these limits, or hardly any: they are smaller than the least that one puts in. Undefined when there is room, and for a limit of 0, which lets nothing through on purpose. */
export function noRoom(): string | undefined {
  const { bankrollMax, maxTrade, maxDaily, minTrade } = limits(), share = DEFAULT_LIMITS.maxPerMarket;
  // a plan stays one percent under a limit (unitsFor in money.ts)
  const tight = (limit: number | undefined, part = 1) => !!limit && limit * part * 0.99 < minTrade, has = (name: string, least: number, why = "") => name + " has to be more than $" + least.toFixed(2) + why;
  const none = [tight(maxTrade) ? has("MAX_TRADE", minTrade) : "", botMode() === "budget" && tight(maxDaily) ? has("MAX_DAILY", minTrade, " (the network's fees come out of it as well)") : ""].filter(Boolean);
  const few = tight(bankrollMax, share) ? [has("BANKROLL_MAX", minTrade / share, " (at most " + 100 * share + "% of it goes into one market)")] : [];
  return none.length + few.length ? (none.length ? "No" : "Hardly any") + " new trade fits these limits. Each puts in at least $" + minTrade.toFixed(2) + " (MIN_TRADE), so " + list([...none, ...few]) + "." : undefined;
}

/** The dollars that went out in the last 24 hours by these ledgers. What stands in two of them counts once, with the more of the two. `which`: only these lines. */
function spentBy(files: readonly string[], now: number, which: (s: Line) => boolean = () => true): number {
  const spent = new Map<string, number>();
  for (const file of files) {
    const all = ledger(file), undone = new Set(all.flatMap((s) => s.undoes ?? []));
    for (const s of all) if (s.stands) undone.delete(s.stands);
    let before = now;
    // From the newest to the oldest: one whose time cannot be read is no newer than the one after it. The same goes for one that is still
    // to come: the clock of this PC was ahead then, and without this the trade would count for as long as it was ahead.
    for (const [i, s] of all.reverse().entries()) {
      const its = Date.parse(s.at), at = its <= now ? its : before;
      if (!s.fee) before = at; // a fee can be found out about days later, and says when its transaction was sent
      if (now - at >= DAY_MS || (s.id && undone.has(s.id)) || !which(s)) continue;
      // one fee can stand there twice: the cloud joins two versions of this file, and each may have found out about the same transaction
      const what = s.fee ?? s.id ?? file + i;
      spent.set(what, Math.max(usdOf(s), spent.get(what) ?? 0));
    }
  }
  return [...spent.values()].reduce((a, b) => a + b, 0);
}
/** The dollars that budget-mode trades spent in the last 24 hours, with what the network took, by whom this program runs as or by another agent. `which`: only these lines. */
export const spentLastDay = (now = Date.now(), agentId = AGENT, which?: (s: Line) => boolean): number => spentBy(agentId === AGENT ? own() : ledgersOf(ledgerOf(agentId), agentId && agentSettings(agentId).wallet), now, which);

/** The same for a person. Where a run could not write down what its trades cost, the most that it can be counts, and nobody is told that so much was spent. */
export function spentText(agentId?: string): string {
  const all = spentLastDay(Date.now(), agentId), held = spentLastDay(Date.now(), agentId, isHeld), { maxDaily } = limits();
  const of = maxDaily === undefined ? "" : " of " + limitText(maxDaily);
  if (!held) return "spent in the last 24 hours: " + (all ? dollars(all) : "nothing") + of;
  return "spent in the last 24 hours: at most " + dollars(all) + of + ". An earlier run could not save what its trades cost, so the most that it can be is counted for a day: " + dollars(held);
}

/** Why a trade that spends `usd` dollars may not be sent now, or undefined when it may. `fees`: what the network will take for it, which counts for the day; NaN when nobody can say. */
export function overLimit(usd: number, fees = 0): string | undefined {
  if (!Number.isFinite(usd) || usd < 0) return "it is not known what this trade is worth in dollars, so it cannot be checked against the limits.";
  const { maxTrade, maxDaily } = limits();
  if (maxTrade !== undefined && usd > maxTrade + 1e-9) return "this trade spends " + dollars(usd) + ", over the limit of $" + maxTrade + " a trade (MAX_TRADE).";
  if (maxDaily !== undefined && usd + fees !== 0) {
    if (Number.isNaN(fees)) return "what the network takes for it could not be read just now, and that counts for the limit of a day. Try again in a few minutes.";
    const spent = spentLastDay(), clock = wrongClock();
    if (clock) return "the limit for a day goes by the clock of this PC, and " + clock + " Then try again.";
    if (!Number.isFinite(spent)) return "a line in " + own().find((f) => !Number.isFinite(spentBy([f], Date.now()))) + " cannot be read, so it is not known what was spent in the last 24 hours. Correct that line, or delete it.";
    if (spent + usd + fees > maxDaily + 1e-9) return "trades in the last 24 hours spent " + dollars(spent) + ", and " + dollars(usd + fees) + " more" + (fees ? ", with the network's fees," : "") + " would pass the limit of $" + maxDaily + " a day (MAX_DAILY).";
  }
  return undefined;
}

/** Writes a line into each of these ledgers, but not into one of which `not` says so. */
const append = (files: readonly string[], line: Spend | Fee, not: (all: readonly Line[]) => boolean = () => false): void => files.filter((f) => !not(ledger(f))).forEach((f) => addLines(f, [line]));

/** The trades that this program has written down and for which no money has left yet, as far as it knows. */
const open: string[] = [];
/**
 * Checks the limits and writes the trade down, in one step: of two trades that start at the same moment, the second sees the
 * first. Call it before the first transaction of the trade is sent, and send nothing if it throws; the message says why. `fees`: see
 * overLimit(). They are written down when they are paid.
 */
export function recordSpend(e: { chain: number; market: string; route: string; size: number; usd: number }, fees = 0): void {
  const files = own();
  inAll(files, () => {
    // two that spend from one wallet have two ledgers, and each would find its own limit untouched
    const why = (botMode() === "budget" ? sharedWallet(AGENT, process.env.LIQUIDITY_WALLET) : undefined) ?? overLimit(e.usd, fees);
    if (why) throw new Error(why);
    const id = randomBytes(8).toString("hex");
    noteSpend(id); // first here: a line that nobody knows of would count for the day whatever becomes of the trade
    append(files, { at: new Date().toISOString(), ...e, id });
    open.push(id);
  });
}

/** Writes a line about a trade into each ledger that has it, once. Not that it is taken back when one of them says that it stands. */
function sayOf(id: string, what: "undoes" | "stands"): void {
  const files = own();
  inAll(files, () => {
    const all = files.flatMap(ledger), its = all.find((s) => s.id === id);
    if (!its || (what === "undoes" && all.some((s) => s.stands === id))) return;
    append(files, { at: new Date().toISOString(), chain: its.chain, market: its.market, route: its.route, size: 0, usd: 0, [what]: id }, (lines) => !lines.some((s) => s.id === id) || lines.some((s) => s[what] === id));
  });
}
/** A trade that was written down has spent nothing: say so only when it is certain that no money has left and that none still can. */
export const takeBackSpend = (id: string): void => sayOf(id, "undoes");
/**
 * Money has left for these trades; without ids for those that this program has written down. Whether a trade came to nothing is found out
 * later from files in the folder, and an AI can write there, too: by a made-up one the bot itself would begin the day anew after each trade.
 */
export function spendStands(ids: readonly string[] = open.splice(0)): void {
  try {
    ids.forEach((id) => sayOf(id, "stands"));
  } catch {
    // it counts all the same, and no trade ends half-way for this
  }
}

/**
 * When a trade that waits in the queue was begun, where only this record says so: the first version wrote its line here right before the first transaction, and
 * noted nothing on the trade itself. Such a line has no dollars. `ended`: the trades that are over, whose lines are no other trade's.
 */
export function begunThen(item: Item, ended: readonly Executed[]): string | undefined {
  const of = (s: Line, i: Item) => s.usd === undefined && !!s.market && s.chain === Number(i.chain) && s.route === i.route && s.size === Number(i.size) && String(i.market).toLowerCase().includes(String(s.market).toLowerCase()) && s.at > i.createdAt;
  return ledger(LEDGER).find((s) => of(s, item) && !ended.some((e) => of(s, e) && s.at <= e.executedAt))?.at;
}

let onGitHub = false;
/**
 * For whoever takes the money out of the wallets of the bot on GitHub (wallet.ts). A clone of the copy there has their records, too, but what
 * is written into them here never gets back, and git pull stops at a file that has changed on both sides.
 */
export const recordsAreOnGitHub = (): void => void (onGitHub = true);
/** The ledgers that an agent's wallet has. None for the wallet of a person, whose fees are nobody's business here. */
function ledgersFor(wallet: string): string[] {
  if (onGitHub) return [];
  if (botMode() === "budget" && process.env.LIQUIDITY_WALLET?.trim().toLowerCase() === wallet.toLowerCase()) return own();
  const its = agentWith(wallet);
  return its ? ledgersOf(its.id === AGENT ? LEDGER : ledgerOf(its.id), wallet) : [];
}
export const keepsFeesOf = (wallet: string): boolean => ledgersFor(wallet).length > 0;

/** Writes down what the network took for a transaction of an agent's wallet, once for each `hash`. `at`: when it was sent, for one that is looked at later. */
export function recordFee({ wallet, hash, at, ...fee }: { chain: number; wallet: string; hash: string; coin: number; usd: number; at?: string }): void {
  const files = ledgersFor(wallet);
  inAll(files, () => append(files, { at: at ?? new Date().toISOString(), ...fee, fee: hash }, (all) => all.some((s) => s.fee === hash)));
}
