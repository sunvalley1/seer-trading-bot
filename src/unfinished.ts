/**
 * What became of a trade that did not simply end well, and what is written down about it. The same for the end of a position and
 * for a redemption.
 *
 * Nothing here is concluded from an exit code: of every step that was sent the chain is asked what became of it (fate.ts). So the
 * record tells apart what a person or an AI has to know: all of it went through after all, only a part of it, and then what the
 * wallet holds because of it, nothing did and nothing still can, or nobody can say yet. A trade of which surely nothing was sent, and
 * that did not end by a decision of its own, goes back into the queue: Windows ended its program, the PC went off, or no endpoint
 * answered. What may have been sent is never sent again by the bot.
 */
import { formatUnits, getAddress, isAddress, parseUnits, type Address, type PublicClient } from "viem";
import { parseArgs, type Args } from "./args.js";
import { awake } from "./awake.js";
import { getPublicClient } from "./clients.js";
import { CHAINS, CHAIN_SHORT, parseChainId, type ChainId } from "./config.js";
import { outcomeName } from "./describe.js";
import { AGENT } from "./env.js";
import { readCommand } from "./estimate.js";
import { countsOf, keptPrivate, minedSince, whatBecame, type Became } from "./fate.js";
import { fmtAmount } from "./futarchy.js";
import { begunThen, spendStands, takeBackSpend } from "./limits.js";
import { resolveMarket } from "./market-ref.js";
import { tokenInfo } from "./money.js";
import { cleanName, quoted } from "./names.js";
import { noteFee } from "./network-fee.js";
import { DUST } from "./path.js";
import { queueOf, unsent, type Executed, type Holding, type Item } from "./queue-file.js";
import { TRADE } from "./reasons.js";
import { tokenChanges } from "./receipt.js";
import { readSnapshot, type Snapshot } from "./snapshot.js";
import { goesOn, isPermission, openRuns, removeRun, type Run, type Step, type StepEnd } from "./steps.js";
import { forWallet, list } from "./words.js";

const DAY_MS = 24 * 3600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lineOf = (e: unknown) => (e as Error).message.split("\n")[0].replace(/\.$/, "");

/** So long the chain is asked about a step that is still on its way when its command has ended. */
const PATIENCE_MS = 60_000;

/** How a command ended, as the program that had started it saw it. */
export interface Ended {
  /** null when it could not be started, or was ended from outside */
  status: number | null;
  /** all that it said, and by itself what it said as an error */
  out: string;
  err?: string;
  /** it was ended for its silence */
  late?: boolean;
  error?: Error;
}
/** What is to be written down; or, when it may simply be started again because nothing of it was sent, why it came to nothing. `way`: that is the reason. */
export type Verdict = Executed | { again: string; way?: InTheWay };

/** An item's market. An item of an older version may hold what was typed instead of the address. */
export async function addressOf(item: Pick<Item, "market" | "chain">): Promise<Address> {
  return isAddress(item.market, { strict: false }) ? getAddress(item.market) : (await resolveMarket(item.market, { chain: parseChainId(item.chain) })).address;
}

// ---------------------------------------------------------------- what the wallet holds of a market

interface Named {
  token: Address;
  name: string;
  decimals: number;
}
/** The tokens of a market and of those above it, the market's own first, by how they are called in the middle of a sentence. */
function tokensIn(s: Snapshot): Named[] {
  const where = (up: number) => (up === 0 ? "" : up === 1 ? " of the market above" : " of the market " + up + " levels up");
  const levels = s.kind === "market"
    ? s.path.levels.map((l) => l.tokens.map((token, i) => ({ token, name: outcomeName(l, i), decimals: s.root.decimals })))
    : s.levels.map((l, k) => {
        const wins = (i: number) => " if " + (k === s.levels.length - 1 ? (s.slotNames[i] === "Invalid" ? "Invalid" : quoted(s.slotNames[i])) : outcomeName(s.path.levels[k], i)) + " wins";
        return [...l.assetTokens.map((token, i) => ({ token, name: s.asset.symbol + wins(i), decimals: s.asset.decimals })), ...l.moneyTokens.map((token, i) => ({ token, name: s.money.symbol + wins(i), decimals: s.money.decimals }))];
      });
  return levels.reverse().flatMap((tokens, up) => tokens.map((t) => ({ ...t, name: t.name + where(up) })));
}

interface Seen {
  about: string;
  tokens: Named[];
  held: (token: Address) => bigint;
  /** of an ordinary market: whether each of its outcomes, the first of the tokens, has a pool in which it could be sold */
  pools?: boolean[];
}
/** The market with what the wallet holds of it now; undefined when it cannot be read. */
async function look(item: Pick<Item, "market" | "chain">, wallet: Address): Promise<Seen | undefined> {
  try {
    const chainId = parseChainId(item.chain);
    const s = await readSnapshot(getPublicClient(chainId) as PublicClient, chainId, await addressOf(item), { account: wallet, leaving: true });
    const pools = s.kind === "market" ? s.path.levels[s.path.levels.length - 1].tokens.map((_, i) => s.boards.some((b) => b.pools[i].length > 0)) : undefined;
    return { about: s.name, tokens: tokensIn(s), held: s.wallet!.held, pools };
  } catch {
    return undefined;
  }
}

const holding = (t: Named, amount: bigint): Holding => ({ token: t.token, name: t.name, amount: formatUnits(amount, t.decimals), decimals: t.decimals });
const worthTelling = (t: Named, amount: bigint) => amount > (t.decimals === 18 ? DUST : 0n);
const allOf = (seen: Seen): Holding[] => seen.tokens.filter((t) => worthTelling(t, seen.held(t.token))).map((t) => holding(t, seen.held(t.token)));
/** Whether a way out has come to its end: nothing is left, or only outcomes that have no pool to be sold in and make no complete set. */
const nothingGoes = ({ tokens, pools, held }: Seen): boolean => {
  const has = tokens.map((t) => worthTelling(t, held(t.token))), own = has.slice(0, pools?.length ?? 0);
  return !has.some(Boolean) || (own.some((x) => !x) && !has.some((x, i) => x && pools![i] !== false));
};
/** All that the wallet holds of a market now; undefined when that cannot be read. */
export async function heldNow(item: Pick<Item, "market" | "chain">, wallet: Address): Promise<Holding[] | undefined> {
  const seen = await look(item, wallet);
  return seen && allOf(seen);
}

/** What the wallet got more of through some steps, by name: first what belongs to the market. */
async function gained(chainId: ChainId, changes: Record<string, bigint>, seen: Seen | undefined): Promise<Holding[]> {
  const more = Object.entries(changes).filter(([, by]) => by > 0n);
  const own = (seen?.tokens ?? []).flatMap((t) => more.filter(([token, by]) => token === t.token.toLowerCase() && worthTelling(t, by)).map(([, by]) => holding(t, by)));
  const others = more.filter(([token]) => !seen?.tokens.some((t) => t.token.toLowerCase() === token));
  // money that came back is no position; a token that nobody can name is told by its address
  const strange = seen
    ? []
    : await Promise.all(others.map(async ([token, by]) => {
        const info = await tokenInfo(getPublicClient(chainId) as PublicClient, getAddress(token)).catch(() => ({ symbol: "of the token " + token, decimals: 18 }));
        return holding({ token: getAddress(token), name: info.symbol, decimals: info.decimals }, by);
      }));
  return [...own, ...strange];
}

/**
 * Whether a trade has come to its end, by what the wallet got more of: buying leaves the one outcome, a split that one and those that have
 * no pool, a fade all but that one, and nothing of a market above. False also where that cannot be told.
 */
function cameToItsEnd(item: Item, changes: Record<string, bigint>, { tokens, pools }: Seen): boolean {
  if (!pools) return false;
  const size = parseUnits(item.size, 18), sets = (x: bigint) => x > (size * 99n) / 100n && x < (size * 101n) / 100n;
  const got = tokens.map((t) => ({ t, by: changes[t.token.toLowerCase()] ?? 0n })).map(({ t, by }) => (worthTelling(t, by) ? by : 0n)), own = got.slice(0, pools.length);
  if (got.slice(pools.length).some((x) => x)) return false;
  if (item.route === "direct") return own.every((x, i) => (i === item.outcome ? x > 0n : !x));
  if (item.route === "split") return own.every((x, i) => (i === item.outcome ? sets(x) : !x || (!pools[i] && sets(x))));
  return item.route === "fade" && own.every((x, i) => (i === item.outcome ? !x : sets(x)));
}

/** "3 "Yes", 3 "No" and 3 Invalid", for the middle of a sentence. */
export const holdingWords = (has: readonly Holding[], most = 6): string => list([...has.slice(0, most).map((h) => fmtAmount(Number(h.amount), 4) + " " + cleanName(h.name, 160)), ...(has.length > most ? [has.length - most + " more kinds of tokens"] : [])]);

// ---------------------------------------------------------------- the words of the record

const WHOLE = "it went through, although its command did not come to its end";
/** What a way out leaves behind when it has come to its end. */
const staysWords = (left: readonly Holding[]): string => (left.length ? ". What nobody buys stays until the market is settled: " + holdingWords(left) : "");

/** Why a step did not happen. Whoever reads "you" has the wallet; an AI hears of "the person". */
const WHY: Record<Exclude<StepEnd, "done">, string> = {
  failed: "the chain refused it",
  "taken back": "another transaction of the wallet took its place, or it was cancelled",
  "too late": "its time ran out",
  declined: "you said no to it in your wallet",
  "not sent": "it was not sent",
};
/** Of each step that was to happen and did not: its name, and why. The names that nothing is known of were never begun. */
export function notDone(e: Pick<Executed, "rest" | "steps">, toAnAI = false): Array<{ label: string; why?: string }> {
  const steps = [...(e.steps ?? [])].reverse();
  return (e.rest ?? []).map((label) => {
    const s = steps.find((s) => (s.label === label || s.calls?.some((c) => c.label === label)) && s.is !== "done");
    const why = !s ? undefined : s.is ? WHY[s.is as Exclude<StepEnd, "done">] : s.hashes.length ? "it was sent (" + s.hashes[s.hashes.length - 1] + ") and may still happen" : "your wallet was asked and has not answered";
    return { label, why: toAnAI ? why?.replace(/^you said/, "the person said").replace(/\byour wallet/, "the wallet") : why };
  });
}
/** The names of what has happened, in their order. */
export const doneSteps = (e: Pick<Executed, "steps">): string[] => (e.steps ?? []).filter((s) => s.is === "done").flatMap((s) => s.calls?.filter((c) => !isPermission(c)).map((c) => c.label) ?? [s.label]);
/** At most so many steps by their names, because a trade can have a hundred. An outcome's name is in them, which a stranger wrote. */
export const some = (names: readonly string[], most = 4) => list([...names.slice(0, most).map((n) => cleanName(n, 160)), ...(names.length > most ? [names.length - most + " more"] : [])]);

function reasonOf(e: Executed, exit: boolean): string {
  const missing = notDone(e), known = missing.filter((m) => m.why), begun = missing.filter((m) => !m.why).map((m) => m.label);
  const not = [...known.slice(0, 3).map((m) => cleanName(m.label, 160) + ": " + m.why), ...(known.length > 3 ? [known.length - 3 + " more steps"] : []), ...(begun.length ? [some(begun) + ": not begun"] : [])].join("; ");
  if (e.status === "unverified") return "nobody can say yet whether it goes through" + (not ? ". Not done: " + not : "") + ". It is not sent again";
  const has = !e.left ? " What the wallet still holds of it could not be read then" : e.left.length ? " The wallet " + (exit ? "still holds " : "now holds ") + holdingWords(e.left) + (exit ? "" : " from it") : "";
  return "only a part of it went through. Done: " + (some(doneSteps(e)) || "a part") + ". " + (not ? "Not done: " + not : "It was cut off before its end") + "." + has + (e.stopped ? (has ? ". " : " ") + "Why it stopped: " + cleanName(e.stopped, 400) : "");
}

/**
 * The reason in the last thing that a command says, for the middle of a line: without the word in front of it, without what it tells a
 * person to do next, and without what the record knows better, because it has asked the chain. Undefined when it said nothing.
 */
export function reasonIn(said: string): string | undefined {
  const lines = said.trimEnd().split(/\r?\n/).map((l) => l.trim()), last = lines.slice(lines.lastIndexOf("") + 1);
  const next = last.findIndex((l, i) => i > 0 && /^(Nothing was sent|Before it |A part of it |No money has moved|HOLDS |NEXT |\d+ transactions? )/.test(l));
  const words = (next < 0 ? last : last.slice(0, next)).reduce((a, l) => a + (!a ? "" : /^[A-Z"]/.test(l) && !/[.!?:;,]$/.test(a) ? ". " : " ") + l, "");
  const then = / (Look (there under|at what the wallet)|Do not send this trade again|To take back what waits)\b.*$/; // it stands on the same line
  return words.replace(/^[A-Z]{2,}( [A-Z]{2,})*\s{2,}/, "").replace(/^\w*Error(?: \[\w+\])?: /, "").replace(/\s+/g, " ").replace(then, "").slice(0, 400) || undefined;
}
/** How a line begins with which a command refuses something. */
const REFUSES = /^\s*(STOPPED|REFUS|WRONG|NOT |CLOSED|OUT OF|OVER THE|NO |CANNOT|TOO |UNKNOWN|DEAD|SETTLED|usage:|unknown )/m;
/** The same for a command that has not written down itself how it ended: the last line of all it said that reads like a reason. */
export function lastWords({ out, err }: Pick<Ended, "out" | "err">): string | undefined {
  const line = out.split(/\r?\n/).filter((l) => REFUSES.test(l) || /^\s*([A-Z]\w*)?(Error|Exception)( \[\w+\])?: /.test(l)).pop();
  return reasonIn(line ?? "") ?? reasonIn(err ?? "");
}
/** Puts the name of the step in front of what a command said, where it only names the transaction that failed. */
function naming(said: string | undefined, steps: readonly Step[]): string | undefined {
  const s = said && steps.find((s) => s.is === "failed" && s.hashes.some((h) => said.includes(h)));
  return s && !said.includes(s.label) ? "\"" + s.label + "\" did not go through. " + said : said;
}
/** Why a command came to an end before its last step, for the end of a sentence. `steps`: what became of them. */
function whyStopped(run: Run, end: Ended | undefined, steps: readonly Step[]): string | undefined {
  if (run.ended) return run.ended.code ? (naming(reasonIn(run.ended.said ?? ""), steps) ?? "its command ended with exit code " + run.ended.code + " and did not say why") : undefined;
  if (!end) return "the PC went off, or its program was ended";
  if (end.late) return "it had said nothing for a long time, so it was ended";
  const code = "exit code " + end.status, ours = end.status !== null && OURS.includes(end.status);
  // one that got to its work writes down itself how it ends. This one did not come to that, whatever its exit code looks like
  return (ours ? naming(lastWords(end), steps) : undefined) ?? (ours && !run.up ? "its command ended with " + code : "something ended it from outside (" + code + ")");
}
/** What a command says when nothing is wrong with the trade: it could not ask, could not send, or was not to. */
const NOT_NOW = /no endpoint (answers|says|accepted)|the clock of this PC|the network fee is now|RPC failed after|fetch failed|still waiting, and|did not answer|answered HTTP|could not be read|try again in a few minutes|the bot is stopped|timed? ?out|ECONN|ENOTFOUND|\b429\b/i;
/** Whether a command, or a look at a trade, came to nothing only because something did not answer or could not be sent just then. */
export const isNotNow = (said: string): boolean => NOT_NOW.test(said);
/** The exit codes that the commands of the bot give, for one that has not written down itself how it ended. Any other is somebody else's word: Windows ended the program, or could not start it. */
const OURS = [1, 2, 3, 5, 7];

// ---------------------------------------------------------------- the verdict

/** Why nothing can be sent from a wallet on a chain just now. */
export interface InTheWay {
  is: "waiting" | "silent";
  says: string;
}
/**
 * Whether the next transaction of a wallet can go through: one that the chain has not taken yet holds up all that come after it, and
 * a trade that is sent then is one more that waits, for hours, with prices of now. `own`: what is known to be on its way and kept
 * from everybody but a few endpoints, so that nobody else can say that it waits. Asks for a while, because most waits are over in seconds.
 */
export async function inTheWay(chainId: ChainId, wallet: Address, o: { patienceMs?: number; inABrowser?: boolean; own?: readonly Step[]; agentId?: string } = {}): Promise<InTheWay | undefined> {
  const began = awake(), on = CHAIN_SHORT[chainId];
  for (;; await sleep(4_000)) {
    const { mined, waiting } = await countsOf(chainId, wallet);
    const own = (o.own ?? []).filter((s) => s.nonce === undefined || s.nonce >= (mined ?? 0));
    const n = Math.max(waiting, own.length);
    if (mined !== undefined && !n) return undefined;
    if (awake() - began < (o.patienceMs ?? 30_000)) continue;
    if (mined === undefined) return { is: "silent", says: "No endpoint of " + on + " answers just now, so nothing is sent there. The next run tries again." };
    const what = n === 1 ? "A transaction of this wallet is" : n + " transactions of this wallet are";
    const help = o.inABrowser
      ? " Open your wallet and look under Activity: \"Speed up\" sends " + (n === 1 ? "it" : "the oldest one") + " again with a higher fee, \"Cancel\" takes it back."
      : " If " + (n === 1 ? "it does" : "they do") + " not go through by " + (n === 1 ? "itself" : "themselves") + ", clear the way: npm run unstick -- " + forWallet(chainId, wallet, o.agentId ?? AGENT) + " --dry-run";
    return { is: "waiting", says: what + " still waiting on " + on + (own.length ? " (" + list(own.map((s) => s.hashes[s.hashes.length - 1])) + ")" : "") + ", and everything new would have to wait behind " + (n === 1 ? "it" : "them") + "." + help };
  }
}

/** What stays in the record of a step: all of it while it may still happen, because then the chain is asked about it again. */
const kept = (steps: readonly Step[], all: boolean): Executed["steps"] => steps.filter((s) => !isPermission(s)).map((s) => (all ? s : { label: s.label, hashes: s.hashes.slice(-1), is: s.is, ...(s.calls ? { calls: s.calls } : {}) }));

/**
 * Puts into one record what became of the steps of an item. Of the end of a position it is not enough that all planned steps went
 * through: it goes in rounds, and what counts is what is left. Where only so many `sets` of it are to go there is one round.
 */
async function recordOf(item: Item, wallet: Address, became: Became, spends: readonly string[], more: Partial<Executed>): Promise<Executed | undefined> {
  const open = became.open.filter((s) => !isPermission(s)), exit = item.kind === "unwind" || item.kind === "redeem";
  if (became.is === "nothing" && !open.length) return undefined;
  const { stopped, ...base } = { ...(item as Partial<Executed> & Item), executedAt: new Date().toISOString(), ...more };
  const seen = await look(item, wallet), about = seen?.about ?? base.about;
  const left = exit ? seen && allOf(seen) : await gained(item.chain as ChainId, became.changes, seen);
  // a market that cannot be read just now says nothing about what is left in it
  if (became.is === "all" && (item.kind !== "unwind" || item.sets || (seen && nothingGoes(seen)))) return { ...base, about, status: "done", reason: WHOLE + (item.kind === "unwind" && !item.sets ? staysWords(left!) : "") };
  const e: Executed = { ...base, status: became.is === "nothing" ? "unverified" : "partial", steps: kept(became.steps, open.length > 0), rest: became.rest, left: became.is === "nothing" ? undefined : left, about, spends: open.length ? [...spends] : undefined };
  // a step that is known to have failed says it already
  if (!notDone(e).some((m) => m.why)) e.stopped = stopped;
  return { ...e, reason: reasonOf(e, exit) };
}

/**
 * What became of an item whose trade was started. `end` is missing when nobody saw how it ended. Nothing is written here except that
 * spending which never happened is taken back.
 */
export async function verdict(item: Item, wallet: Address, run: Run | undefined, end: Ended | undefined, { patienceMs = PATIENCE_MS, inABrowser }: { patienceMs?: number; inABrowser?: boolean } = {}): Promise<Verdict> {
  const own = run?.ended, code = own?.code ?? end?.status, log = end?.out.match(/^LOG\s+(.+)$/m)?.[1]?.trim();
  const more = { exitCode: code ?? undefined, log };
  const now = () => ({ ...item, executedAt: new Date().toISOString(), ...more });
  if (!run) return code === 0 ? { ...now(), status: "done" } : { ...now(), status: "unverified", reason: "what it has sent was written down, and that is gone. So it may have been sent, and it is not sent again: the wallet shows whether it went through" };
  // a command that ends with 0 has seen the end of every step itself
  const became = await whatBecame({ ...run, wallet: run.wallet ?? wallet }, code === 0 && run.steps.every((s) => s.is) ? 0 : patienceMs);
  const open = became.open.filter((s) => !isPermission(s));
  if (became.is !== "nothing") spendStands(run.spends);
  if (code === 0 && !open.length) return { ...now(), status: "done", ...(item.kind === "unwind" && !run.steps.length ? { idle: true as const } : {}) };
  const known = await recordOf(item, wallet, became, run.spends, { ...more, stopped: whyStopped(run, end, became.steps) });
  if (known) return known;

  // nothing of it went through, and nothing of it still can
  run.spends.forEach(takeBackSpend);
  const money = became.steps.filter((s) => !isPermission(s)), no = became.steps.find((s) => s.is === "declined");
  if (no) return { ...now(), status: "declined", reason: "you said no to \"" + no.label + "\" in your wallet. Nothing of this trade was sent" + (became.steps.some((s) => s.is === "done") ? ", except for a permission that moves no money" : "") };
  const said = naming(own ? reasonIn(own.said ?? "") : end && lastWords(end), became.steps), tried = money.filter((s) => s.hashes.length && s.is !== "not sent" && s.is !== "done"); // done is only what got the money ready
  if (!tried.length) {
    if (!own) {
      // only a browser wallet is asked without a hash to know it by, and some keep the question open for longer than anybody waits for it
      const asked = became.steps.find((s) => s.is === "too late" && !s.hashes.length);
      if (!end) return { again: asked ? "your wallet was asked about \"" + asked.label + "\" hours ago and has not answered (if it still asks, say no there)" : "nothing of it was sent before it was cut off" };
      if (end.error) return { again: "it could not be started: " + lineOf(end.error) };
      if (end.late) return { again: "it was ended because it had said nothing for a long time, and nothing of it was sent" };
      if (!said || end.status === null || !OURS.includes(end.status)) return { again: "something ended it from outside (exit code " + end.status + "), and nothing of it was sent" };
      // a file of the bot is damaged or missing: that says nothing about the trade
      if (!run.up && !REFUSES.test(end.out)) return { again: "its program did not get as far as the trade (" + said.replace(/[.:]$/, "") + ")" };
    }
    if (said && isNotNow(own?.said ?? said)) return { again: said.replace(/\.$/, "") };
    const way = await inTheWay(item.chain as ChainId, wallet, { patienceMs: 0, inABrowser });
    if (way) return { again: way.says.replace(/\.$/, ""), way };
  }
  const words = said ?? (tried.map((s) => "\"" + s.label + "\" did not happen: " + WHY[s.is as Exclude<StepEnd, "done">]).join("; ") || "it did not say why" + (typeof code === "number" ? " (exit code " + code + ")" : ""));
  return { ...now(), status: "failed", reason: words, ...(tried.length ? { steps: kept(tried, false) } : {}) };
}

// ---------------------------------------------------------------- what an earlier run has left behind

/** A record is asked about for so long: after that nobody waits for its transactions any more. */
const ASKED_FOR_MS = 14 * DAY_MS;

/** What `trade`, `unwind` and `redeem` can be told. */
const TYPED = { ...TRADE, values: [...TRADE.values, "sets"], flags: [...TRADE.flags, "sell-only", "merge-only", "join", "no-join"] };
/** An item as if it had waited in the queue, for a command that somebody has typed. */
function typed(run: Run, wallet: Address): Item | undefined {
  if (!run.chain || !["trade", "unwind", "redeem"].includes(run.kind ?? "")) return undefined;
  const at = run.at ?? new Date().toISOString(), words = run.args ?? [];
  let a: Args;
  try {
    a = readCommand(words, TYPED);
  } catch {
    a = parseArgs(words); // the record is of another version of the bot, which had an option that this one does not have
  }
  return { id: at.replace(/[:.]/g, "-") + "-typed", createdAt: at, agent: AGENT, wallet, chain: run.chain, kind: run.kind as Item["kind"], market: String(a._[0] ?? "?"), outcome: a.outcome === undefined ? -1 : Number(a.outcome), route: String(a.route ?? "direct") as Item["route"], size: String(a.size ?? "0"), allowAdd: !!a["allow-add"], sets: typeof a.sets === "string" ? a.sets : undefined, note: "typed by hand", startedAt: at };
}

/**
 * What became of an item that was started somewhere where its steps were not written down, or where that is lost: in the cloud, or on
 * a disk that a power cut has damaged. The chain says what the wallet has sent since. Throws when it cannot be asked. `alone`: nothing
 * else was started in its market since, so that all of it belongs to this one.
 */
async function bySearching(item: Item, wallet: Address, alone: boolean): Promise<Verdict | { waits: string }> {
  const chainId = parseChainId(item.chain), since = new Date(item.startedAt!), on = CHAIN_SHORT[chainId];
  const counts = await countsOf(chainId, wallet);
  if (counts.mined === undefined) throw new Error("no endpoint of " + on + " answers");
  const all = await minedSince(chainId, wallet, since, undefined, counts.mined), receipts = all.filter((r) => r.status === "success");
  for (const r of all) await noteFee(chainId, r, { at: item.startedAt });
  const seen = receipts.length ? await look(item, wallet) : undefined;
  if (receipts.length && !seen) throw new Error("its market could not be read");
  const own = receipts.map((r) => ({ hash: r.transactionHash, changes: tokenChanges(r.logs, wallet) })).filter((t) => seen!.tokens.some((s) => t.changes[s.token.toLowerCase()]));
  if (own.length) {
    const changes: Record<string, bigint> = {};
    for (const t of own) for (const [token, by] of Object.entries(t.changes)) changes[token] = (changes[token] ?? 0n) + by;
    const left = item.kind === "unwind" ? allOf(seen!) : await gained(chainId, changes, seen);
    const known = { ...item, executedAt: new Date().toISOString(), about: seen!.about, steps: own.map((t) => ({ label: "a transaction in this market", hashes: [t.hash], is: "done" as const })) };
    if (alone && (item.kind === "unwind" ? nothingGoes(seen!) : cameToItsEnd(item, changes, seen!))) return { ...known, status: "done", reason: WHOLE + (item.kind === "unwind" ? staysWords(left) : "") };
    const has = left.length ? ". The wallet " + (item.kind === "unwind" ? "still holds " : "now holds ") + holdingWords(left) + (item.kind === "unwind" ? "" : " from them") : "";
    return { ...known, status: "unverified", left, reason: "it was cut off after " + own.length + " transaction" + (own.length === 1 ? "" : "s") + " in its market, and what was still to come is not known. It is not sent again" + has };
  }
  if (counts.waiting) return { waits: counts.waiting + " transaction" + (counts.waiting === 1 ? "" : "s") + " of the wallet still wait" + (counts.waiting === 1 ? "s" : "") + " on " + on };
  if (keptPrivate(chainId, since)) return { waits: "a transaction that was sent privately may still go through" };
  return { again: "nothing of it was sent before it was cut off" };
}

/**
 * The record of a trade that had a step whose end nobody had seen, as the chain knows it by now; undefined while there is nothing new about
 * it. Nothing is written here. `nothing`: none of it went through, so what it spent is to be taken back.
 */
export async function askedAgain(e: Executed, wallet: Address): Promise<{ now: Executed; nothing: boolean } | undefined> {
  const open = e.steps?.filter((s) => !s.is).length ?? 0, its = (e.wallet as Address | undefined) ?? wallet;
  if (!open || !(Date.now() - Date.parse(e.executedAt) < ASKED_FOR_MS)) return undefined;
  const planned = [...doneSteps(e), ...(e.rest ?? [])].map((label) => ({ label, to: wallet, does: "0x" as const }));
  const became = await whatBecame({ chain: Number(e.chain), wallet: its, plan: planned, steps: e.steps as Step[] });
  if (became.open.length === open && became.steps.length === e.steps!.length) return undefined;
  const { steps: _1, rest: _2, left: _3, spends = [], reason: _4, status: _5, executedAt, askedAt: _6, ...item } = e;
  const known = await recordOf(item, its, became, spends, { executedAt, askedAt: new Date().toISOString(), stopped: e.stopped ?? "one of its transactions was not confirmed in time" });
  const no = became.steps.map((s) => s.label + ": " + WHY[s.is as Exclude<StepEnd, "done">]).join("; ");
  return { now: known ?? { ...item, executedAt, askedAt: new Date().toISOString(), status: "failed", about: e.about, steps: kept(became.steps, false), reason: "nothing of it went through: " + no }, nothing: !known };
}

export interface LookedBack {
  /** what still sends, with its PID: then nothing here was touched */
  busy?: number;
  /** what was found out, as it was written down */
  found: Executed[];
  /** the items that wait again, because nothing of them was sent */
  again: Array<{ id: string; why: string }>;
  /** the items that stay in the queue and must not be sent, because nobody can say yet what became of them */
  held: Map<string, string>;
}

/**
 * Finds out what became of everything that an earlier run has started and not seen the end of, and writes it down: trades that a power
 * cut has ended, commands that somebody has typed and closed, and what was still on its way when it was looked at last. Only for
 * whoever holds the executor's lock. `inABrowser`: a person confirms in a wallet, so a question that was never answered is the
 * person's to judge, and the trade stays in the queue to be asked about (queue.ts).
 */
export async function lookBack(wallet: Address, o: { inABrowser?: boolean } = {}): Promise<LookedBack> {
  const queue = queueOf(AGENT), r: LookedBack = { found: [], again: [], held: new Map() };
  const runs = openRuns();
  const busy = runs.find(goesOn);
  if (busy) return { ...r, busy: busy.pid };
  const write = (e: Executed): void => {
    r.found.push(e);
    if (!queue.settle((p) => (p.id === e.id ? e : undefined)).length) queue.file(e);
  };

  for (const run of runs) {
    const item = run.item ?? typed(run, run.wallet ?? wallet);
    const waits = item && queue.pending().some((p) => p.id === item.id);
    const filed = item && queue.executed().find((e) => e.id === item.id && !["stale", "repriced"].includes(e.status));
    // whoever cleared the queue while the PC was off, or was asked a second time and said no, could only write that nobody knows
    const vague = filed?.status === "unverified" && !filed.steps;
    try {
      if (!item || (filed && !vague) || (!run.item && !run.steps.length)) {
        // written down already, or nothing that a record is kept of
        const became = await whatBecame(run), open = became.open.some((s) => !isPermission(s));
        if (became.is !== "nothing") spendStands(run.spends);
        else if (!open) run.spends.forEach(takeBackSpend);
        if (filed || !open || !(Date.now() - Date.parse(run.at ?? "") < DAY_MS)) removeRun(run.file);
        continue;
      }
      const v = await verdict(item, run.wallet ?? wallet, run, undefined, { patienceMs: 0, inABrowser: o.inABrowser });
      // it had slept with the PC, and has come to itself while the chain was asked: then this is not how it ends
      if (goesOn(run)) return { ...r, busy: run.pid };
      if ("again" in v) {
        if (waits) {
          queue.start(item.id, false);
          r.again.push({ id: item.id, why: v.again });
        } else if (vague) write({ ...filed, status: "failed", reason: v.again, askedAt: new Date().toISOString() });
        // a command that somebody has typed is repeated by nobody else
      } else if (waits && o.inABrowser && v.status === "unverified" && v.steps!.every((s) => s.is || !s.hashes.length)) {
        continue; // the wallet was asked, and nobody knows what was answered there: the person is asked
      } else if (run.item || v.status === "partial" || v.status === "unverified") write(vague ? { ...v, askedAt: new Date().toISOString() } : v);
      removeRun(run.file);
    } catch (e) {
      // it is looked at again by the next run, and until then nobody sends it
      if (waits) r.held.set(item!.id, lineOf(e));
    }
  }

  // one that a merge or a backup has brought back is on the record already, and what is found by searching would only be a vaguer word about it
  const over = queue.executed().filter((e) => !["stale", "repriced"].includes(e.status)), ended = new Set(over.map((e) => e.id));
  for (const item of queue.pending().map((p) => ({ ...p, startedAt: p.startedAt ?? begunThen(p, over) })).filter((p) => p.startedAt && !ended.has(p.id) && !r.held.has(p.id) && !openRuns().some((run) => run.item?.id === p.id))) {
    if (!(Number(item.chain) in CHAINS) || !Number.isFinite(Date.parse(item.startedAt!))) continue; // it is filed for what is wrong with it
    // the search begins a minute before the item was started: what another one sent there that ended in that time is found, too
    const from = Date.parse(item.startedAt!), beside = (o: Item & Partial<Executed>) => o.id !== item.id && Number(o.chain) === Number(item.chain) && String(o.market).toLowerCase() === item.market.toLowerCase() && (Date.parse(o.startedAt ?? "") >= from || Date.parse(o.executedAt ?? "") > from - 120_000);
    const found = await bySearching(item, wallet, ![...queue.pending(), ...queue.executed()].some(beside)).catch((e: unknown) => ({ waits: lineOf(e) }));
    if ("again" in found) {
      queue.start(item.id, false);
      r.again.push({ id: item.id, why: found.again });
    } else if (!("waits" in found)) write(found);
    else if (Date.now() - Date.parse(item.startedAt!) > 3 * DAY_MS) write(unsent(item, "stale", ""));
    else if (!o.inABrowser) r.held.set(item.id, found.waits);
  }

  for (const e of queue.executed()) {
    const known = await askedAgain(e, wallet);
    if (!known) continue;
    if (known.nothing) e.spends?.forEach(takeBackSpend);
    else if (known.now.status !== "unverified") spendStands(e.spends ?? []);
    queue.file(known.now);
    r.found.push(known.now);
  }
  return r;
}

/** Whether an agent has sent something of which nobody has seen the end, and that nobody sends any more. The chain is not asked. */
export const somethingOpen = (agentId = AGENT): boolean =>
  openRuns(agentId).some((run) => !goesOn(run)) || queueOf(agentId).executed().some((e) => e.steps?.some((s) => !s.is) && Date.now() - Date.parse(e.executedAt) < ASKED_FOR_MS);

/** What an agent has sent from a wallet and has not seen the end of: from the record, and from commands that nobody has cleared up yet. */
export function openStepsOn(chainId: ChainId, wallet: Address, agentId = AGENT): Step[] {
  const its = (x: { chain?: number; wallet?: string }) => Number(x.chain) === chainId && (!x.wallet || x.wallet.toLowerCase() === wallet.toLowerCase());
  return [...queueOf(agentId).executed().filter(its).flatMap((e) => e.steps ?? []), ...openRuns(agentId).filter(its).flatMap((r) => r.steps)].filter((s): s is Step => !s.is && !!s.at);
}
/** What of it is kept from all but a few endpoints: nobody else can say that it waits. */
export const onItsWay = (chainId: ChainId, wallet: Address, agentId = AGENT): Step[] => openStepsOn(chainId, wallet, agentId).filter((s) => s.hashes.length && keptPrivate(chainId, new Date(s.at)));

/** What of an agent's still waits on a chain, in sentences for a person. The chains are asked only where its record knows of something that was sent and whose end nobody saw. */
export async function stillWaiting(wallet: Address, o: { agentId?: string; inABrowser?: boolean }): Promise<string[]> {
  const chains = (Object.keys(CHAINS).map(Number) as ChainId[]).filter((c) => openStepsOn(c, wallet, o.agentId).length);
  const ways = await Promise.all(chains.map((c) => inTheWay(c, wallet, { ...o, patienceMs: 0, own: onItsWay(c, wallet, o.agentId) }).catch(() => undefined)));
  return ways.flatMap((w) => (w?.is === "waiting" ? [w.says] : []));
}
