/**
 * The list of markets as a person changes it: `npm start` puts what a link stands for into it, `npm run markets` shows it and
 * ends new trades. A contest or an opportunity is one line everywhere, however many markets it has.
 */
import { isAddressEqual, type Address, type PublicClient } from "viem";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { tooSmall } from "./describe.js";
import { dollarsInOne } from "./entry.js";
import { dollarsInCase } from "./futarchy-bet.js";
import { marketWords, proposalWords } from "./kinds.js";
import { looksLikeMarketRef, marketLink, MarketRefError, refParts, resolveMarkets, splitRefs, type ResolvedMarket } from "./market-ref.js";
import { quoted } from "./names.js";
import { forEach, marketInfo, over, proposalInfo } from "./purse.js";
import { addToScope, readScope, retireFromScope, sameLink, scopeLines, type ScopeEntry, type ScopeLine } from "./scope.js";
import { botMode, type BotMode } from "./settings.js";
import { readSnapshots, whyNoNew, type Snapshot } from "./snapshot.js";
import { count } from "./words.js";

export interface Added {
  line: ScopeLine;
  /** its markets that had settled already and were left out */
  over: number;
  /** all of it was in the list, and active, before */
  again: boolean;
  notes: string[];
}
export interface NotAdded {
  ref: string;
  why: string;
  /** something did not answer: the same link may work in a while */
  later: boolean;
}

/** For tests: links that stand for many markets are looked up by another part of the bot. */
export interface Asking {
  resolve?: (ref: string, opts: { chain?: ChainId }) => Promise<ResolvedMarket[]>;
  isOver?: typeof over;
  file?: string;
}

/** Looks up each link and adds what it stands for. One that cannot be added is told, and the others go on. */
export async function addLinks(refs: readonly string[], opts: Asking & { chain?: ChainId } = {}): Promise<{ added: Added[]; failed: NotAdded[] }> {
  const { resolve = resolveMarkets, isOver = over, file, chain } = opts;
  const added: Added[] = [];
  const failed: NotAdded[] = [];
  for (const ref of refs) {
    try {
      const found = await resolve(ref, { chain: refParts(ref).link ? undefined : chain });
      if (!found.length) throw new Error("there is no market behind it that can be traded.");
      // what cannot be read now counts as open: the next round looks again
      const done = await forEach(found, (m) => isOver({ chain: m.chainId, address: m.address, kind: m.kind }).catch(() => undefined));
      const open = found.filter((_, i) => !done[i]);
      if (!open.length) throw new Error(titleOf(found[0].group ?? found[0]) + (done.includes("settled") ? " has settled already, so there is nothing left to trade in it" : " can pay nothing any more, because what it depends on did not happen") + ". Paste the link of another market.");
      const before = readScope(file).filter((e) => e.active);
      const entries = addToScope(open, ref, file);
      const again = entries.every((e) => before.some((b) => b.chain === e.chain && isAddressEqual(b.address, e.address)));
      const notes = [...new Set(found.map((m) => m.note).filter((n): n is string => !!n))]; // what concerns a whole group stands on one of its markets
      scopeLines(entries).forEach((line, i) => added.push({ line, over: i ? 0 : found.length - open.length, again, notes: i ? [] : notes }));
    } catch (e) {
      failed.push({ ref, why: (e as Error).message.split("\n")[0], later: e instanceof MarketRefError && e.later });
    }
  }
  return { added, failed };
}

/** The name of a line in a sentence of ours. */
export const titleOf = (line: Pick<ScopeLine, "name">): string => quoted(line.name, 120);

/** `"<name>"   Gnosis, yes/no`, or `"<name>"   Optimism, 55 markets`. */
export async function describe(line: ScopeLine): Promise<string> {
  const where = titleOf(line) + "   " + CHAIN_SHORT[line.chain];
  if (line.group) return where + ", " + count(line.active.length || line.entries.length, "market");
  const [e] = line.entries;
  try {
    return where + ", " + (e.kind === "futarchy" ? proposalWords(await proposalInfo(e.chain, e.address)) : marketWords(await marketInfo(e.chain, e.address))).short;
  } catch {
    return where; // its type is good to know, and no reason to stop
  }
}

/** So long a person waits for it. */
const PATIENCE_MS = 20_000;
/** Reads each list of markets once in a program: `npm start` says below a line whether it rests, and has to know it again before it asks for money. */
const seenHere = new Map<string, Promise<Array<Snapshot | Error>>>();
function look(chain: ChainId, markets: Address[]): Promise<Array<Snapshot | Error>> {
  const key = [chain, ...markets].join(" "), seen = seenHere.get(key) ?? readSnapshots(getPublicClient(chain) as PublicClient, chain, markets);
  seenHere.set(key, seen);
  return seen;
}
const measured = new WeakMap<Snapshot, Promise<number | undefined>>();
/** The dollars that one trade can put into it at most. Undefined where that is not known just now. */
function room(s: Snapshot): Promise<number | undefined> {
  const client = getPublicClient(s.chainId) as PublicClient, most = measured.get(s) ?? (s.kind === "market" ? dollarsInOne(client, s) : dollarsInCase(client, s)).catch(() => undefined);
  measured.set(s, most);
  return most;
}
const NOTHING_NEW = "No new trades in ";
/**
 * What a person should know of a line on their list: that the agents open nothing in it now and why, or only in a part of its markets. It
 * is what the agents are told, too (pass-facts.ts). Undefined where they may, and where the chain does not say it just now. The pools
 * of one market by itself are measured, too: in one of five that the agents may enter by themselves no trade fits (77 of 347 on
 * 2026-12-28), nor in 75 of 76 futarchy proposals, and nobody should send money for such a market.
 * `mode`: at the first `npm start` no file says yet what it is to be.
 */
export async function restsNow(line: ScopeLine, read = look, most = room, mode: BotMode = botMode()): Promise<string | undefined> {
  if (!line.active.length) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), PATIENCE_MS)));
  const reasons = async () => {
    const seen = await read(line.chain, line.active.map((e) => e.address)), why = seen.map((s) => (s instanceof Error ? s.message.split("\n")[0] : whyNoNew(s, mode === "budget"))), [one] = seen; // prettier-ignore
    if (line.group || why[0] !== undefined || !one || one instanceof Error) return why;
    const fits = await most(one);
    return [fits === undefined ? undefined : tooSmall(fits)];
  };
  const why = (await Promise.race([reasons(), late]).catch(() => undefined).finally(() => clearTimeout(timer))) ?? [], none = why.filter((w) => w !== undefined); // prettier-ignore
  if (!none.length) return undefined;
  if (!line.group) return NOTHING_NEW + "it now. " + none[0];
  if (none.length < why.length) return "New trades are possible in " + (why.length - none.length) + " of them now";
  return NOTHING_NEW + "any of them now. " + (new Set(none).size === 1 ? none[0] : "For the reason of each: npm run group -- " + line.ref);
}

/** The markets on this chain in which the agents can open nothing now. A contest and the like rests as a whole or not at all. */
export async function resting(chain: ChainId, rests: (line: ScopeLine) => Promise<string | undefined> = restsNow, file?: string): Promise<ScopeEntry[]> {
  const lines = shown(file).filter((l) => l.active.length && l.chain === chain);
  const idle = await forEach(lines, async (l) => !!(await rests(l))?.startsWith(NOTHING_NEW));
  return lines.filter((_, i) => idle[i]).flatMap((l) => l.active);
}

/** The page of a line, for a person to open. */
export const pageOf = (line: ScopeLine): string => (line.group || /^https?:\/\//i.test(line.ref) ? line.ref : marketLink(line.chain, line.entries[0].address, line.entries[0].kind));

/** A name as somebody types it after the one that is shown. */
const bare = (name: string) => titleOf({ name }).replace(/["'\u2018-\u201d]/g, "").trim().toLowerCase();

/** What `remove` is asked to look for. In a sentence a number is part of the sentence, and in a list the number of a line. */
function asked(text: string): string[] {
  const words = text.split(/[\s,;]+/).filter(Boolean);
  const [numbers, others] = [words.filter((w) => /^\d+$/.test(w)), words.filter((w) => !/^\d+$/.test(w))];
  const refs = others.every((w) => looksLikeMarketRef(w) || w.includes("/")) ? [...numbers, ...splitRefs(others.join(" "))] : splitRefs(text);
  return refs.length ? refs : [text.trim()];
}

/**
 * Ends new trades in what `text` names: the number or the name `npm run markets` shows, a link, or an address. Returns the
 * lines for which that is new and what in `text` matched nothing. A link stands for the same as when it was pasted: all of a
 * contest, all parts of an opportunity, or the one market. It is looked for in the list first, so this works without a network.
 */
export async function removeMarkets(text: string, opts: Asking = {}): Promise<{ removed: ScopeLine[]; unknown: string[] }> {
  const { resolve = resolveMarkets, file } = opts;
  const lines = shown(file);
  const gone: ScopeEntry[] = [];
  const unknown: string[] = [];
  const retire = (match: (e: ScopeEntry) => boolean) => {
    const now = retireFromScope(match, file);
    gone.push(...now);
    return now.length > 0;
  };
  const is = (chain: ChainId | undefined, address: string) => (e: ScopeEntry) => (chain === undefined || e.chain === chain) && e.address.toLowerCase() === address.toLowerCase();
  const retireLine = (line: ScopeLine) => retire((e) => line.entries.some((l) => l.chain === e.chain && l.address === e.address));
  if (lines.filter((l) => bare(l.name) === bare(text)).map(retireLine).includes(true)) return { removed: scopeLines(gone), unknown };
  for (const ref of asked(text)) {
    if (/^\d+$/.test(ref)) {
      const line = lines[Number(ref) - 1];
      if (!line || !retireLine(line)) unknown.push(ref);
      continue;
    }
    const { chain, address } = refParts(ref);
    if (retire((e) => sameLink(e.ref, ref))) continue;
    if (address) {
      const one = is(chain, address);
      // a question that is spread over several markets is one thing, whichever of its parts is named
      const whole = readScope(file).filter(one).flatMap((e) => (e.group?.id.startsWith("opportunity:") ? [e.group.id] : []));
      if (retire((e) => one(e) || (!!e.group && whole.includes(e.group.id)))) continue;
    }
    const found = await resolve(ref, { chain }).catch(() => []);
    if (!found.length || !retire((e) => found.some((m) => is(m.chainId, m.address)(e) || (!!m.group && m.group.id === e.group?.id)))) unknown.push(ref);
  }
  return { removed: scopeLines(gone), unknown };
}

/** What becomes of a position in a market that no longer gets new trades. */
export const STAYS = "What the agents hold in it stays theirs, and what wins is collected when it settles.";

/** The lines in the order `npm run markets` numbers them: what is traded first. */
export function shown(file?: string): ScopeLine[] {
  const lines = scopeLines(readScope(file));
  return [...lines.filter((l) => l.active.length), ...lines.filter((l) => !l.active.length)];
}
