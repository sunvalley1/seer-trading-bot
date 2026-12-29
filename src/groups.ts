/**
 * Links that stand for several markets: a contest, a question spread over several markets, a session with one market per option.
 *
 * Anybody can hang a market on an outcome of any other one, and give it any title. Which of them belong together is decided
 * by who made them: the account that made the market above. Counted over all of Seer's markets on 2026-12-23: 1,385 hang on
 * another one, and 1,188 of those were made by the account that made that one. Where people trade only what hangs on a market
 * and not the market itself (18 markets and one contest), this takes in no stranger's market and leaves out one that belongs
 * there, a test made from two accounts. The websites only propose; every market is read on the chain before it is taken.
 *
 * Seer's website shows no money for many markets that have some, so whether anybody trades a market is asked of the pools.
 */
import { getAddress, isAddress, isAddressEqual, parseAbi, type Address, type PublicClient } from "viem";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { CONTEST_CHAIN, contestUnder, type Contest } from "./contests.js";
import { noAnswer, readApart, readMany, type Call } from "./many.js";
import { judgeState, when, whyNot } from "./market-state.js";
import { cleanName } from "./names.js";
import { allMarkets, DEEPEST, originsOf } from "./origin.js";
import { readPaths, type Level, type Path } from "./path.js";
import { readPools, type Token } from "./pools.js";
import { childrenOf, getJson, marketsById, searchSeerMarkets, sessionTitle, type SeerMarket } from "./seer-api.js";
import { whyNoPool } from "./snapshot.js";

/** The link stands for nothing that can be traded; the message is for a person. Any other error means that something did not answer. */
export class NoGroup extends Error {}

/** What a market or a contest stands for. Without a group it is the market by itself. */
export interface Found {
  /** the id is stable and starts with its kind: deep, opportunity, foresight or children */
  group?: { id: string; name: string };
  /** what can be traded of it: an opportunity from its first part on, others by the outcome they hang on */
  markets: Path[];
  /** of a group: how many more belong to it that nothing can be opened in */
  left?: number;
  /** what a person should know: what was taken instead of the market in the link, and what was left out and why */
  note?: string;
}

// ---------------------------------------------------------------- whether anybody trades a market

/**
 * For each of these markets, whether anything can be bought or sold in its pools now, against what it is made from or against the
 * root's money. The same rule as for opening a position (whyNoNew): what is left at the bottom of a pool does not count.
 */
export async function traded(client: PublicClient, chainId: ChainId, paths: readonly Path[]): Promise<boolean[]> {
  // all money that Seer's markets are made from counts in 18 decimals, and so do their tokens
  const token = (address: Address): Token => ({ address, decimals: 18 });
  const wanted = paths.flatMap((p) => mine(p).tokens.map((t) => ({ token: token(t), quotes: (isAddressEqual(mine(p).own, p.collateral) ? [p.collateral] : [mine(p).own, p.collateral]).map(token) })));
  const lists = await readPools(client, chainId, wanted).catch((e: Error) => {
    throw noAnswer(e) ? e : new Error("the exchange on " + CHAIN_SHORT[chainId] + " did not say what is in its pools (" + e.message + ")");
  });
  let at = 0;
  return paths.map((p) => !whyNoPool(lists.slice(at, (at += mine(p).tokens.length)).flat()));
}

// ---------------------------------------------------------------- which of them can be traded

/** Why a market is left out, for one and for several. */
type Reason = readonly [string, string];
const OVER: Reason = ["is over", "are over"];
const WORTHLESS: Reason = ["can never pay anything any more", "can never pay anything any more"];
const WRONG: Reason = ["cannot be traded by this bot", "cannot be traded by this bot"];
const EMPTY: Reason = ["has no money in its pools", "have no money in their pools"];
interface Sifted {
  markets: Path[];
  out: Map<Reason, Address[]>;
}
/** More than any contest has; it only keeps a hostile market from keeping us busy. */
const MOST = 500;

/** Those of these markets in which a position can be opened. `under`: the markets they have to hang on, by the chain's word. */
async function sift(client: PublicClient, chainId: ChainId, asked: readonly Address[], under?: readonly Address[]): Promise<Sifted> {
  if (asked.length > MOST) throw new NoGroup("That link stands for " + asked.length + " markets, more than this bot can follow. Paste the links of the ones you want.");
  const out: Sifted["out"] = new Map();
  const drop = (market: Address, why: Reason): false => {
    out.set(why, [...(out.get(why) ?? []), market]);
    return false;
  };
  const origins = await originsOf(client, chainId, asked);
  const real = asked.filter((m, i) => origins[i].may === "trade" || drop(m, WRONG));
  const paths = await readApart(real, (some) => readPaths(client, chainId, some));
  const open = paths.filter((p, i): p is Path => {
    if (p instanceof Error) return drop(real[i], WRONG);
    const me = mine(p), above = p.levels[p.levels.length - 2]?.market;
    if (under && !(above && under.some((a) => isAddressEqual(a, above)))) return drop(me.market, WRONG);
    const stop = judgeState(p, "nothing").notes.filter((n) => n.level === "stop").map((n) => n.code);
    if (!stop.length) return true;
    return drop(me.market, stop.some((c) => c === "settled" || c === "final") ? OVER : stop.some((c) => c === "dead" || c === "above-against") ? WORTHLESS : WRONG);
  });
  const live = await traded(client, chainId, open);
  return { markets: open.filter((p, i) => live[i] || drop(mine(p).market, EMPTY)), out };
}

const count = (s: Sifted) => [...s.out.values()].reduce((n, l) => n + l.length, 0);
/** "3 are over and 1 has no money in its pools" */
const reasons = (s: Sifted) => [...s.out].map(([words, l]) => l.length + " " + words[l.length === 1 ? 0 : 1]).join(", ").replace(/, (?=[^,]*$)/, " and ");
const ANYBODY = ": anybody can make a market that depends on another one.";
const byOthers = (n: number, more = "") => n + more + (n === 1 ? " market is left out because somebody else made it" : " markets are left out because somebody else made them") + ANYBODY;
/** Markets that look like the next part of a question, but not by its maker: a trap, or the maker's other account. */
const copies = (n = 0) => (n ? (n === 1 ? "A market" : n + " markets") + " with the same title on \"Other\" " + (n === 1 ? "was" : "were") + " not taken, because somebody else made " + (n === 1 ? "it" : "them") + ANYBODY : undefined);

/** Markets that the chain has and Seer's site does not have yet. */
const unseen = (n = 0) => (n ? (n === 1 ? "One more market that depends on it is" : n + " more markets that depend on it are") + " not on Seer's site yet, so nobody can say who made " + (n === 1 ? "it, and it was" : "them, and they were") + " not taken." : undefined);

/** What is missing from a group comes by itself: the list looks up its link every day (refreshGroups() in scope.ts). */
const DAILY = "The bot looks up the links it trades once a day, and adds those that can be traded by then.";
/** A link that means one market is not looked up again. */
const later = (why: string | undefined) => why && why + " Paste the link again later.";

/** Money that this bot cannot count in dollars: whoever sets it up has to know that before giving it a budget. */
const unpriced = (p: Path | undefined) => p && judgeState(p, "nothing").notes.find((n) => n.code === "no-dollar-price")?.text;

/** What was left out and why, what else is `missing`, and what the rest is paid in when that matters, for a person; nothing when there is nothing to say. */
function leftOut(s: Sifted, strangers = 0, missing?: string): string {
  const n = count(s);
  const why = s.out.size === 1 ? (n === 1 ? "it " : "they ") + [...s.out.keys()][0][n === 1 ? 0 : 1] : reasons(s);
  return [
    n ? n + " of its " + (n + s.markets.length) + " markets " + (n === 1 ? "is" : "are") + " left out: " + why + "." : "",
    missing,
    missing || s.out.has(EMPTY) ? DAILY : "",
    strangers ? byOthers(strangers, n ? " more" : "") : "",
    unpriced(s.markets[0]),
  ].filter(Boolean).join(" ");
}

/** For a link that stands for nothing else than these markets, when none of them can be traded. */
function nothingLeft(what: string, s: Sifted, strangers = 0, more?: string): NoGroup {
  const n = count(s), other = (strangers ? " " + byOthers(strangers) : "") + (more ? " " + more : "");
  if (!n) return new NoGroup("There is no market in " + what + (strangers ? " by the account that made it." : ".") + other);
  const why = s.out.size > 1 ? "of its " + n + " markets, " + reasons(s) : (n === 1 ? "its only market " : "all of its " + n + " markets ") + [...s.out.keys()][0][n === 1 ? 0 : 1];
  return new NoGroup("Nothing in " + what + " can be traded now: " + why + "." + other + " If you hold something there, give the app.seer.pm link of that market to sell or redeem it.");
}

const note = (...parts: Array<string | undefined>): { note?: string } => {
  const text = parts.filter(Boolean).join(" ");
  return text ? { note: text } : {};
};
const maker = (m: SeerMarket | undefined) => m?.creator?.toLowerCase();
const mine = (p: Path): Level => p.levels[p.levels.length - 1];

/** All of these markets that can be traded, for a site that lists them itself. `what` is how a person calls them. */
export async function allOf(client: PublicClient, chainId: ChainId, markets: readonly Address[], group: { id: string; name: string }, what: string): Promise<Found> {
  const s = await sift(client, chainId, [...new Set(markets.map((a) => getAddress(a)))]);
  if (!s.markets.length) throw nothingLeft(what, s);
  return { group, markets: s.markets, left: count(s), ...note(leftOut(s)) };
}

// ---------------------------------------------------------------- what hangs on a market

interface Below {
  sifted: Sifted;
  /** how many hang there that somebody else made */
  strangers: number;
  /** how many hang there that Seer's site does not have yet */
  late?: number;
}

/** What hangs on these markets by the chain's word, and is not in `rows`, the site's answer. All markets of a chain are asked: one to three seconds on 2026-12-24. */
async function lateOnes(client: PublicClient, chainId: ChainId, on: readonly Address[], rows: readonly SeerMarket[]): Promise<Address[]> {
  const has = new Set(rows.map((r) => r.id.toLowerCase())), above = new Set(on.map((m) => m.toLowerCase()));
  const others = (await allMarkets(client, chainId)).filter((m) => !has.has(m.toLowerCase()));
  return (await originsOf(client, chainId, others)).filter((o) => o.parents.length && above.has(o.parents[0].market.toLowerCase())).map((o) => o.market);
}

/** Under so many markets the site is asked one by one. For more, its list of the whole chain is read once: three answers at most on 2026-12-23. */
const WIDE = 20;

/**
 * What people trade below this market: what hangs on it, or, when nobody trades that either, what hangs on those. `all`: every
 * level, for a contest, where a pool that somebody makes for a market in between must not hide the rest. Only what the maker of
 * the first market made too. Undefined when Seer's site does not have the first market yet. `late` is left out where nobody tells it.
 */
async function below(client: PublicClient, chainId: ChainId, market: Address, all = false, late = true): Promise<Below | undefined> {
  const by = maker((await marketsById(chainId, [market])).get(market.toLowerCase()));
  if (!by) return undefined;
  const sum: Sifted = { markets: [], out: new Map() };
  const asked: Address[] = [], answered: SeerMarket[] = [];
  let level = [market], strangers = 0, everything: Promise<SeerMarket[]> | undefined;
  // nothing further down can be traded at all (origin.ts)
  for (let depth = 0; depth < DEEPEST && level.length; depth++) {
    const on = new Set(level.map((m) => m.toLowerCase()));
    const rows = level.length <= WIDE ? (await Promise.all(level.map((m) => childrenOf(chainId, m)))).flat() : (await (everything ??= searchSeerMarkets(/^/, { chainId }))).filter((r) => on.has(String(r.parentMarket?.id).toLowerCase()));
    const own = rows.filter((r) => maker(r) === by).sort((a, b) => Number(a.parentOutcome) - Number(b.parentOutcome) || (a.blockTimestamp ?? 0) - (b.blockTimestamp ?? 0)).map((r) => getAddress(r.id));
    strangers += rows.length - own.length;
    asked.push(...level);
    answered.push(...rows);
    const s = await sift(client, chainId, own, level);
    sum.markets.push(...s.markets);
    for (const [why, l] of s.out) sum.out.set(why, [...(sum.out.get(why) ?? []), ...l]);
    if (s.markets.length && !all) break;
    level = own;
  }
  // one that only carries the others is not missing
  const carries = sum.markets.flatMap((p) => p.levels.slice(0, -1).map((l) => l.market));
  for (const [why, l] of sum.out) {
    const missing = l.filter((m) => !carries.some((c) => isAddressEqual(c, m)));
    if (missing.length) sum.out.set(why, missing);
    else sum.out.delete(why);
  }
  return { sifted: sum, strangers, ...(late ? { late: (await lateOnes(client, chainId, asked, answered)).length } : {}) };
}

// ---------------------------------------------------------------- the sessions of Foresight

/** Foresight makes a session's markets through this contract, and it keeps the list of them. Anybody may open one. */
const FORESIGHT: Address = "0xa5CC8a7372a771d24B1Bd55a160E20D94Cba0140";
const foresight = parseAbi([
  "struct Session { address deployer; address parentMarket; address[] childMarkets; uint64 openedAt; uint64 completedAt; uint256 expectedChildCount; string metadataUri; }",
  "function sessionCount() view returns (uint256)",
  "function getSession(uint256) view returns (Session)",
]);
interface Session {
  parentMarket: Address;
  childMarkets: readonly Address[];
  /** how many there will be: one with many options is made in several steps, and two of the 50 on 2026-12-23 never got further than the first */
  expectedChildCount: bigint;
  metadataUri: string;
}

/** The session whose markets all hang on this one, if it is one. */
async function sessionOn(client: PublicClient, chainId: ChainId, market: Address): Promise<Session | undefined> {
  if (Number(chainId) !== 100) return undefined;
  const what = "Foresight's sessions on Gnosis", ask = (functionName: string, args?: readonly unknown[]): Call => ({ address: FORESIGHT, abi: foresight, functionName, args });
  const [n] = await readMany<bigint>(client, [ask("sessionCount")], what);
  if (n === undefined) throw new Error("Foresight's contract on Gnosis did not say which sessions there are");
  const all = await readMany<Session>(client, Array.from({ length: Number(n) }, (_, i) => ask("getSession", [BigInt(i)])), what);
  return all.find((s) => s && isAddressEqual(s.parentMarket, market));
}

// ---------------------------------------------------------------- one question spread over several markets

/** A market has room for so many options. The rest go into a second one with the same title, which hangs on the first one's "Other". */
const OTHER = /^others?\b/i;
const continues = (above: Level, m: Level) => m.name === above.name && isAddressEqual(m.factory.address, above.factory.address) && OTHER.test(above.outcomes[m.parentSlot!]);
const goesOn = (m: Level) => m.outcomes.slice(0, -1).some((o) => OTHER.test(o));
/** The slot that stands for all options that are not in this part; undefined where there is none. */
export const goesOnAt = (m: Pick<Level, "outcomes">): number | undefined => m.outcomes.slice(0, -1).flatMap((o, i) => (OTHER.test(o) ? [i] : [])).at(-1);

interface Parts {
  /** those that are certain, the first part first; one entry when the market is a question by itself */
  parts: Address[];
  /** more than one market that could be the next part */
  rivals?: Address[];
  /** by the same maker and for the same place as a part that the link itself names */
  others?: Address[];
  /** Seer's site does not have this market yet, so nobody can say whether there is more */
  unlisted?: boolean;
  /** how many look like the next part and are by somebody else */
  strangers?: number;
  /** how many look like the next part, and Seer's site does not have them yet */
  late?: number;
}

/** Every part of the question that this market is a part of. It is read from its first part on, so that every link to it finds the same. `late` is only looked for where somebody is told. */
async function partsOf(client: PublicClient, chainId: ChainId, path: Path, tellLate = true): Promise<Parts> {
  const me = mine(path).market;
  let from = path.levels.length - 1;
  while (from > 0 && continues(path.levels[from - 1], path.levels[from])) from--;
  let sure = path.levels.slice(from);
  if (sure.length === 1 && !goesOn(sure[0])) return { parts: [me] };
  const known = await marketsById(chainId, sure.map((l) => l.market)), by = maker(known.get(me.toLowerCase()));
  if (!by) return { parts: [me], unlisted: true };
  // a stranger's market with the same title on "Other" is no part of it, seen from either side
  sure = sure.slice(sure.map((l) => maker(known.get(l.market.toLowerCase())) !== by).lastIndexOf(true) + 1);
  const parts = [sure[0]], others: Address[] = [];
  let strangers = 0, late = 0;
  const all = (): Parts => ({ parts: parts.map((l) => l.market), others, strangers, late });
  /** those of these markets that go on with the question where this part ends */
  const following = async (last: Level, ids: Address[]) => (await readApart(ids, (some) => readPaths(client, chainId, some))).filter((p): p is Path => !(p instanceof Error) && p.levels.length > 1 && isAddressEqual(p.levels[p.levels.length - 2].market, last.market) && continues(last, mine(p))).map(mine);
  while (goesOn(parts[parts.length - 1]) && parts.length <= DEEPEST) {
    const last = parts[parts.length - 1], named = sure[parts.length];
    const there = await childrenOf(chainId, last.market), same = there.filter((r) => cleanName(r.marketName, 1000) === last.name), rows = same.filter((r) => maker(r) === by);
    strangers += same.filter((r) => maker(r) !== by && OTHER.test(last.outcomes[Number(r.parentOutcome)] ?? "")).length;
    const next = await following(last, rows.map((r) => getAddress(r.id)));
    if (!named && next.length > 1) return { ...all(), rivals: next.map((l) => l.market) };
    if (named) others.push(...next.map((l) => l.market).filter((m) => !isAddressEqual(m, named.market)));
    if (!named && !next.length) {
      if (tellLate) late = (await following(last, await lateOnes(client, chainId, [last.market], there))).length;
      break;
    }
    parts.push(named ?? next[0]);
  }
  return all();
}

// ---------------------------------------------------------------- the links

/**
 * What a link to one ordinary market stands for. "part": a page of opportunity.seer.pm, always the whole question. "session": a
 * page of foresight.kleros.io, always what hangs on the market. "any": the market itself, unless it is a part of a question that
 * is spread over several, or nobody trades it but people trade what hangs on it. Throws NoGroup, or that something did not answer.
 * What the group is called depends on the market and never on the link, so that the same thing pasted twice is one group.
 */
export async function around(client: PublicClient, chainId: ChainId, asked: Address, how: "any" | "part" | "session"): Promise<Found> {
  const market = getAddress(asked); // it becomes a part of the id
  const contest = contestUnder(chainId, market);
  if (contest) return await contestMarkets(client, contest);
  const [path] = await readApart([market], (one) => readPaths(client, chainId, one));
  if (path instanceof Error) throw new NoGroup(path.message);
  const name = cleanName(mine(path).name);
  /** the market by itself, with what stands in the way of trading it */
  const alone = (live: boolean, said?: string): Found => ({ markets: [path], ...note(said, whyNot(judgeState(path, "nothing"), false) ?? (live ? undefined : "There is no money in this market's pools now, so nothing can be traded."), unpriced(path)) });
  if (path.origin.may !== "trade") return alone(false); // nothing is opened there, so what belongs to it does not matter
  let live: boolean | undefined;
  const isTraded = async () => (live ??= (await traded(client, chainId, [path]))[0]);

  if (how !== "session") {
    let q: Parts;
    try {
      q = await partsOf(client, chainId, path);
    } catch (e) {
      // the market in the link is known for certain; only whether there is more of it is not
      if (how === "part" || !(await isTraded())) throw e;
      return alone(true, later("It could not be found out just now whether this question goes on in other markets."));
    }
    if (q.unlisted) return alone(await isTraded(), later("Seer's site does not have this market yet, so it is not known whether its question goes on in other markets."));
    const { rivals, others = [] } = q, unclear = rivals && " goes on in " + rivals.length + " markets at the same place, " + rivals.join(" and ") + ", and nothing says which one belongs to it";
    if (unclear && how === "part") throw new NoGroup("This question" + unclear + ". Paste the app.seer.pm links of the parts you want.");
    const twins = others.length ? "The same account made " + (others.length === 1 ? "another market" : others.length + " other markets") + " with the same title for the same place, " + others.join(" and ") + ". The link does not mean " + (others.length === 1 ? "that one, so it was" : "those, so they were") + " not taken." : undefined;
    const beside = [unclear && (q.parts.length > 1 ? "It" : "This question") + unclear + ". None of those was taken.", twins, copies(q.strangers)].filter(Boolean).join(" ");
    if (q.parts.length > 1) {
      const s = await sift(client, chainId, q.parts);
      if (s.markets.length) return { group: { id: "opportunity:" + q.parts[0], name }, markets: s.markets, left: count(s), ...note("This question is spread over " + (unclear ? "several" : q.parts.length) + " markets, each with a part of the options." + (count(s) || unclear ? "" : " All of them are taken."), leftOut(s, 0, unseen(q.late)), beside) };
      if (how === "part") throw nothingLeft("that question", s);
      return alone(false);
    }
    if (how === "part" || unclear || (await isTraded())) return alone(await isTraded(), [beside, later(unseen(q.late))].filter(Boolean).join(" "));
  }

  // a session's own contract knows what is in it; for any other market it is a question of who made what hangs there
  const session = await sessionOn(client, chainId, market), have = session?.childMarkets.length ?? 0;
  const begun = session && !mine(path).payouts && have < Number(session.expectedChildCount) ? (have ? "Only " + have : "None") + " of the " + session.expectedChildCount + " markets of this session " + (have === 1 ? "exists" : "exist") + " so far." : undefined;
  const b: Below | undefined = session ? { sifted: await sift(client, chainId, session.childMarkets, [market]), strangers: 0 } : await below(client, chainId, market), n = b?.sifted.markets.length;
  if (how === "session") {
    if (!b) throw new Error("Seer's site does not have this session yet");
    if (!n) throw nothingLeft("that Foresight session", b.sifted, b.strangers, later(begun ?? unseen(b.late)));
  }
  if (!b) return alone(false, later("Seer's site does not have this market yet, so it is not known whether any market depends on it."));
  if (!n) return alone(false, later(begun ?? unseen(b.late)));
  const group = session ? { id: "foresight:" + market, name: (await sessionTitle(session.metadataUri)) ?? name } : { id: "children:" + chainId + ":" + market, name };
  const instead = how === "session" ? undefined : "Nobody trades this market itself. People trade " + (n === 1 ? "one market that depends on its answer, so that one is taken." : n + " markets that depend on its answer, so those are taken.");
  return { group, markets: b.sifted.markets, left: count(b.sifted), ...note(instead, leftOut(b.sifted, b.strangers, begun ?? unseen(b.late))) };
}

/**
 * For somebody who looks at one market and wants to see what else there is: the other parts of its question, or, when nobody trades
 * it (`live` is false), what people trade below it. Of a contest that is only the first level with any trading: for all of them
 * Seer's list of the whole chain is needed, and on a slow line that takes a minute. Without a group there is nothing else. What Seer's
 * site does not have yet is not looked for: that takes a question to every market of the chain, and somebody waits for this.
 */
export async function beside(client: PublicClient, chainId: ChainId, path: Path, live: boolean): Promise<Found> {
  const { market, name } = mine(path), { parts } = await partsOf(client, chainId, path, false);
  if (parts.length > 1) return { group: { id: "opportunity:" + parts[0], name }, markets: (await readApart(parts, (some) => readPaths(client, chainId, some))).filter((p): p is Path => !(p instanceof Error)) };
  if (live) return { markets: [path] };
  const session = await sessionOn(client, chainId, market), s = session ? await sift(client, chainId, session.childMarkets, [market]) : (await below(client, chainId, market, false, false))?.sifted;
  if (!s) throw new Error("Seer's site does not have this market yet");
  return s.markets.length ? { group: { id: "children:" + chainId + ":" + market, name }, markets: s.markets, left: count(s) } : { markets: [path] };
}

/** When the contest's own site stops taking trades, where that is known: its markets say nothing about it. */
export const endOf = ({ until }: Pick<Contest, "until">): string | undefined =>
  until === undefined ? undefined : Date.now() < until * 1000 ? "The contest's own site takes trades until " + when(until) + ". The markets stay open after that." : "The contest's own site stopped taking trades on " + when(until) + ". The markets are still open, but there may be less money in them.";

/** The markets of a contest that can be traded now. Throws NoGroup, or that something did not answer. */
export async function contestMarkets(client: PublicClient, c: Contest): Promise<Found> {
  if (c.state === "over") throw new NoGroup("That contest is over, so nothing is opened there any more. What you still hold there can be redeemed if it won: give the app.seer.pm link of that market.");
  if (c.state === "replaced") throw new NoGroup("Seer set that contest up wrongly and made it again, so nothing is opened there. Open deep.seer.pm and paste the link of the contest that is running now. What you hold there can still be sold or redeemed: give the app.seer.pm link of that market.");
  const end = endOf(c);
  const group = { id: "deep:" + c.id, name: c.name };
  if (c.root) {
    const b = await below(client, CONTEST_CHAIN, c.root, true);
    if (!b) throw new Error("Seer's site does not have the market this contest depends on");
    if (!b.sifted.markets.length) throw nothingLeft("that contest", b.sifted, b.strangers, later(unseen(b.late)));
    return { group, markets: b.sifted.markets, left: count(b.sifted), ...note(leftOut(b.sifted, b.strangers, unseen(b.late)), end) };
  }
  const said = (await getJson("deep.seer.pm", c.list!)) as { markets?: Array<{ id?: string; wrappedTokens?: unknown } | null> } | null;
  const listed = Array.isArray(said?.markets) ? said.markets : [];
  if (!listed.length || !listed.every((m) => isAddress(String(m?.id), { strict: false }) && Array.isArray(m?.wrappedTokens))) throw new Error("deep.seer.pm answered with something that is not a list of markets");
  // the list names no chain, and an address can be another market on another one; the tokens tell which market is meant
  const tokens = new Map(listed.map((m) => [m!.id!.toLowerCase(), String(m!.wrappedTokens).toLowerCase()]));
  const f = await allOf(client, CONTEST_CHAIN, listed.map((m) => m!.id as Address), group, "that contest");
  const other = f.markets.map(mine).find((m) => tokens.get(m.market.toLowerCase()) !== m.tokens.join().toLowerCase());
  if (other) throw new NoGroup("The contest's site lists a market at " + other.market + " with other tokens than the market there on " + CHAIN_SHORT[CONTEST_CHAIN] + " has, so nothing was taken. Open the ones you want on app.seer.pm and paste the links of their pages.");
  return { ...f, ...note(f.note, end) };
}
