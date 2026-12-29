/**
 * Whether a position may be opened in a market now, and what the oracle says about it, in words a person understands.
 *
 *   stop   nobody opens a position here
 *   ask    a run that nobody watches opens none; a person may
 *   note   worth knowing
 *
 * None of these ever holds up selling, merging or redeeming. Whether anybody trades in the market is not judged here: that is in
 * its pools.
 *
 * The oracle, Reality.eth, works like this: anybody answers and puts money behind it, anybody who disagrees gives another answer
 * and puts up at least twice as much, and what stands when the time is over is final. So a standing answer can still be wrong,
 * and a market looks open for days after its outcome is known.
 */
import { formatUnits, type Address } from "viem";
import { NATIVE_SYMBOL, type ChainId } from "./config.js";
import { contestUnder } from "./contests.js";
import { looksLike, quoted } from "./names.js";
import { INVALID, TOO_SOON, wouldPay, type Asked, type MarketType, type Question, type Standing } from "./path.js";
import { verificationOf, type Verification } from "./seer-api.js";
import { list } from "./words.js";

export type StateCode =
  // stop
  | "leave-only" // from a factory, or made from money, where nothing is opened any more
  | "replaced" // from a contest that Seer set up wrongly and made again, with the same names
  | "settled"
  | "final" // answered for good, only not paid out yet
  | "dead" // hangs on an outcome that did not happen: worth nothing
  | "no-decimals" // its range was stored wrongly: depending on how the answer is written, everything can go to UP
  | "too-wide" // its range is so large that what wins cannot be cashed in
  | "asked-otherwise" // the oracle shows other options than the market, so that the wrong one can be paid
  | "same-names" // two outcomes look the same, or one has no name, so that nobody knows which one an answer means
  | "unknown-kind"
  // ask
  | "disputed"
  | "answered"
  | "asked-too-early" // closed without an answer until somebody asks again
  | "above-against" // the market above is answered against it, not for good yet (when it is for good: stop)
  | "above-open" // the market above is in dispute, or closed without an answer
  | "turned-down" // by Seer's community
  | "challenged"
  | "far" // nobody can answer for years
  | "big-bond" // the oracle takes no answer without more money behind it than anybody ever put up
  | "cut-short" // its question, or one of its outcomes, is longer than this bot reads
  // note
  | "above-for"
  | "too-early"
  | "names-swapped"
  | "being-checked"
  | "no-dollar-price"
  | "site-silent";

export interface StateNote {
  level: "stop" | "ask" | "note";
  code: StateCode;
  /** one or two sentences for a person */
  text: string;
}

export interface MarketState {
  market: Address;
  type?: MarketType;
  /** nobody can answer before this time (unix seconds); 0 means from the start */
  opensAt: number;
  /** what the oracle says about this market now, with the money behind it and the time it becomes final. Empty for a market that is not Seer's. */
  oracle: string;
  notes: StateNote[];
  stop: boolean;
  ask: boolean;
}

/** Seer's own rule: a bound above this was stored with 18 decimals, a smaller one is a plain number from a market made the old way. */
const PLAIN = 10n ** 10n;
/** To cash in, the amount is multiplied by its share of the range, and from 2^256 on that fails. Up to this width it takes 79 billion tokens to get there. */
const WIDEST = 1n << 160n;
/**
 * More than this behind an answer, in the chain's own coin, and none comes: 115 questions ask for 5 or 10 ETH, all of them open for months or years, and not one was ever answered (counted on 2026-12-24).
 * For 1 ETH and for 10 xDAI answers do come.
 */
const mostPutUp = (chainId: ChainId): bigint => (Number(chainId) === 100 ? 1000n : 1n) * 10n ** 18n;
const YEAR = 365 * 86_400;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const day = (ts: number) => {
  const d = new Date(ts * 1000);
  return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear();
};
/** A moment as a person says it: 25 December 2026, 10:00 UTC. */
export const when = (ts: number) => day(ts) + ", " + new Date(ts * 1000).toISOString().slice(11, 16) + " UTC";

/** What to call a slot. The two of a number market by what they mean, because their names are the wrong way round in some. */
function slotName(m: Asked, slot: number): string {
  if (slot === m.outcomes.length - 1 && m.outcomes.length > 2) return "Invalid";
  return m.type === "scalar" ? (slot ? "UP" : "DOWN") : quoted(m.outcomes[slot] ?? "?");
}

/** Who is paid what: one name, or several with their shares, the biggest first. */
function paidText(m: Asked, shares: readonly bigint[]): string {
  const whole = shares.reduce((a, b) => a + b, 0n);
  const paid = shares.flatMap((s, slot) => (s > 0n ? [{ s, slot }] : [])).sort((a, b) => (a.s < b.s ? 1 : a.s > b.s ? -1 : 0));
  if (paid.length === 1) return slotName(m, paid[0].slot);
  const equal = paid.every((p) => p.s === paid[0].s), share = (s: bigint) => (equal ? "" : " " + Number((s * 1000n) / whole) / 10 + "%");
  return list([...paid.slice(0, 5).map((p) => slotName(m, p.slot) + share(p.s)), ...(paid.length > 5 ? [paid.length - 5 + " more"] : [])]) + (equal ? " in equal parts" : "");
}

/** An answer as a person would say it. */
function answerText(m: Asked, answers: readonly bigint[]): string {
  const shares = wouldPay(m, answers);
  if (!shares) return "something this bot cannot read";
  const paid = paidText(m, shares);
  return m.type === "scalar" && answers[0] !== INVALID ? formatUnits(answers[0], 18) + " (pays " + paid + ")" : paid;
}

/** Where a market stands with the oracle. */
function answered(m: Asked, now: number) {
  const has = m.questions.filter((q) => q.answer !== undefined), real = has.filter((q) => q.answer !== TOO_SOON);
  const over = (q: Question) => !q.disputed && q.finalAt! <= now;
  const complete = real.length === m.questions.length;
  return {
    real,
    /** every question has an answer that says something */
    complete,
    final: complete && real.every(over),
    disputed: m.questions.some((q) => q.disputed),
    /** closed as "asked too early", for good */
    closed: has.some((q) => q.answer === TOO_SOON && over(q)),
    early: has.some((q) => q.answer === TOO_SOON && !over(q)),
    text: complete ? answerText(m, real.map((q) => q.answer!)) : undefined,
    finalAt: Math.max(0, ...real.map((q) => q.finalAt!)),
  };
}

/** The answers to a market's questions, once all of them are there for good; undefined while one can still change, is in dispute, or was closed as asked too early. */
export function finalAnswers(m: Asked, now: number): bigint[] | undefined {
  const a = answered(m, now);
  return a.final ? a.real.map((q) => q.answer!) : undefined;
}

/**
 * The path as it will be once every answer that is final is also recorded: for whoever leaves, that is what it pays. `record` are the
 * levels where nobody has done that yet: the market's own resolve() does it, and anybody may call it. Nothing pays before.
 */
export function asRecorded<P extends Standing>(path: P): { path: P; record: ReadonlySet<number> } {
  const record = new Set(path.unrecorded);
  const levels = path.levels.map((l, i) => {
    const answers = l.payouts ? undefined : finalAnswers(l, path.at), payouts = answers && wouldPay(l, answers);
    if (payouts) record.add(i);
    return payouts ? { ...l, payouts } : l;
  });
  const dead = levels.findIndex((l, i) => i > 0 && levels[i - 1].payouts?.[l.parentSlot!] === 0n);
  const { dead: _, unrecorded, ...rest } = path;
  return { path: { ...rest, levels, ...(dead > 0 ? { dead } : {}), ...(record.size ? { unrecorded: [...record] } : {}) } as unknown as P, record };
}

/** What is known about a market, as notes. Pure: everything it needs is in the standing. `listed`: what the community says; undefined when Seer's site was silent. */
export function judgeState(s: Standing, listed: Verification | "nothing" | undefined): MarketState {
  const last = s.levels.length - 1, me = s.levels[last], now = s.at, coin = NATIVE_SYMBOL[s.chainId];
  const notes: StateNote[] = [];
  const add = (level: StateNote["level"], code: StateCode, text: string) => void notes.push({ level, code, text });
  const money = (wei: bigint) => formatUnits(wei, 18) + " " + coin;
  const it = answered(me, now), opensAt = Math.max(...me.questions.map((q) => q.opensAt));
  let oracle: string;

  if (s.origin.may === "leave") add("stop", "leave-only", s.origin.why!);
  if (contestUnder(s.chainId, s.levels[0].market)?.state === "replaced") add("stop", "replaced", "This market belongs to a contest that Seer set up wrongly and made again: there is another one with the same name, and that is the right one. Nothing is opened here. What you hold can still be sold, merged and redeemed.");
  if (!me.type) add("stop", "unknown-kind", "This market asks a kind of question (number " + me.template + " at the oracle) that this bot does not know.");

  if (me.payouts) {
    const several = me.payouts.filter((p) => p > 0n).length > 1, paid = paidText(me, me.payouts);
    oracle = "This market is settled: " + (several ? "it pays " + paid + "." : paid === "Invalid" ? "it ended as Invalid." : paid + " won.");
    add("stop", "settled", oracle + (s.dead ? " But it depends on an outcome that did not happen, so its tokens are worth nothing." : " Only redeeming is left."));
  } else if (it.disputed) {
    oracle = "The answer is disputed and waits for Kleros' court." + (it.text ? " Before that it was " + it.text + "." : "");
    add("ask", "disputed", oracle);
  } else if (it.final) {
    oracle = "The answer is final: " + it.text + ". Only the payout still has to be recorded.";
    add("stop", "final", oracle);
  } else if (it.closed) {
    oracle = "The oracle closed " + (me.questions.length > 1 ? "one of the questions behind this market" : "this question") + " as asked too early. Nothing can be paid until somebody asks it again.";
    add("ask", "asked-too-early", oracle);
  } else if (it.complete) {
    const [q] = it.real, one = it.real.length === 1;
    oracle = (one ? "Somebody answered " + it.text + " and put " + money(q.bond) + " behind it." : "All " + it.real.length + " questions behind this market are answered: it would pay " + it.text + ".")
      + " That is final on " + when(it.finalAt) + ", unless somebody puts " + (one ? "at least " + money(q.bond * 2n) : "more") + " behind another answer before.";
    add("ask", "answered", oracle);
  } else if (it.real.length) {
    oracle = it.real.length + " of the " + me.questions.length + " questions behind this market are answered" + (it.finalAt > now ? ". The last of these answers is final on " + when(it.finalAt) + "." : " for good.") + " So much of its result is known already.";
    add("ask", "answered", oracle);
  } else if (it.early) {
    oracle = "The latest answer is that it is too early to tell. That decides nothing.";
    add("note", "too-early", oracle);
  } else oracle = opensAt > now ? "Nobody can answer before " + when(opensAt) + "." : "Nobody has answered yet.";

  if (!me.payouts) {
    const above = (i: number) => (i === last - 1 ? "The market above this one" : "A market further up");
    if (s.dead) add("stop", "dead", above(s.dead - 1) + " is settled, and " + slotName(s.levels[s.dead - 1], s.levels[s.dead].parentSlot!) + ", which this one depends on, got nothing there. So the tokens of this market will never pay anything.");
    else for (let i = last - 1; i >= 0; i--) {
      const up = s.levels[i], slot = s.levels[i + 1].parentSlot!, name = slotName(up, slot);
      if (up.payouts) continue;
      const a = answered(up, now);
      // one of several numbers is enough to know that its outcome gets nothing; for the others all have to be there
      const own = up.type === "multi-scalar" ? up.questions[slot] : undefined;
      const none = own?.answer !== undefined && own.answer !== TOO_SOON && (own.answer === 0n || own.answer === INVALID) && up.questions.some((q, k) => k !== slot && !(q.answer === 0n || q.answer === INVALID));
      const against = a.complete ? wouldPay(up, a.real.map((q) => q.answer!))?.[slot] === 0n : none;
      const until = a.complete ? a.finalAt : (own?.finalAt ?? 0), sure = a.complete ? a.final : !own?.disputed && until <= now;
      if (against) add(sure ? "stop" : "ask", "above-against", above(i) + " is answered against " + name + ", which this one depends on" + (a.text ? ": " + a.text : "") + "." + (sure ? " That is final" : " If that stays so until " + when(until)) + (sure ? ", so" : ",") + " this market's tokens pay nothing.");
      else if (a.disputed) add("ask", "above-open", above(i) + " is in dispute and waits for Kleros' court. This one pays only if that one ends as " + name + ".");
      else if (a.closed) add("ask", "above-open", above(i) + " was closed by the oracle as asked too early. Until somebody asks again, nothing can be paid here either.");
      else if (a.complete) add("note", "above-for", above(i) + " is answered " + a.text + (a.final ? ", for good." : ", final on " + when(a.finalAt) + " if it stays so.") + " This one depends on " + name + ".");
    }
    s.levels.forEach((m, i) => {
      if (m.askedOtherwise && !m.payouts) add("stop", "asked-otherwise", (i === last ? "This market" : above(i)) + " has signs in its texts that make the oracle's page show other options or another question than Seer does. So the wrong outcome can be paid.");
      // a number needs no name; an answer that is one of several names does
      const looks = m.payouts || m.template === 1 ? [] : m.outcomes.map(looksLike), same = looks.findIndex((o, k) => !o || looks.indexOf(o) < k);
      if (same >= 0) add("stop", "same-names", (i === last ? "This market" : above(i)) + (looks[same] ? " has two outcomes called " + quoted(m.outcomes[same]) + ". Nobody can say which of them an answer means" : " has an outcome without a name. Nobody can say what it stands for") + ", so the wrong one can be paid.");
      if (m.cut && !m.payouts) add("ask", "cut-short", "The question of " + (i === last ? "this market" : above(i).replace(/^./, (c) => c.toLowerCase())) + ", or one of its outcomes, is longer than this bot reads, and what decides it can stand at the end. Read all of it on Seer's page first.");
      const dear = m.payouts || s.dead ? undefined : m.questions.find((q) => q.answer === undefined && q.minBond > mostPutUp(s.chainId));
      if (dear) add("ask", "big-bond", "Whoever answers " + (i === last ? "this question" : "the question above this one") + " at the oracle has to put at least " + money(dear.minBond) + " behind the answer. Few people would, and until somebody does, this market pays nothing.");
      if (m.type !== "scalar") return;
      const range = i === last ? "The range of this market" : above(i) + " asks for a number, and its range";
      if (!m.payouts && m.high <= PLAIN) add("stop", "no-decimals", range + " (" + m.low + " to " + m.high + ") was stored without the 18 decimals that answers have. Half of the settled markets with that mistake paid everything to UP, although the number was inside the range.");
      if (m.payouts ? m.payouts.some((p) => p > WIDEST) : m.high - m.low > WIDEST) add("stop", "too-wide", range + " is so wide that Seer's contracts cannot calculate with it. Tokens that win there cannot be turned into money.");
    });
    // the money comes back only when every level has its answer
    const latest = Math.max(...s.levels.filter((m) => !m.payouts).flatMap((m) => m.questions.map((q) => q.opensAt)));
    if (!s.dead && latest > now + 3 * YEAR) add("ask", "far", (latest === opensAt ? "This question" : "The question above this one") + " can only be answered from " + day(latest) + " on. Money put in may be tied up until then.");
  }
  if (me.type === "scalar" && /^(up|high(er)?|above|yes|long|more|over)$/i.test(me.outcomes[0]) && /^(down|low(er)?|below|no|short|less|under)$/i.test(me.outcomes[1])) add("note", "names-swapped", "Mind the names: the first outcome is called " + quoted(me.outcomes[0]) + ", but it is the one that pays when the number is LOW. The second pays when it is high.");

  const unpriced = s.levels[0].factory.unpriced;
  if (!me.payouts && unpriced) add("note", "no-dollar-price", "This market is paid in " + unpriced + ". This bot cannot tell what that is worth in dollars, so it trades here only when you approve each trade yourself, never within a budget.");
  if (!me.payouts && listed === undefined) add("note", "site-silent", "Seer's site did not say what its community thinks of this market.");
  else if (!me.payouts && typeof listed === "object") {
    if (listed.status === "not_verified" && listed.itemID) add("ask", "turned-down", "Seer's community turned this market down, or took it off its list. That mostly means that the question is unclear, and then it can end as Invalid.");
    if (listed.status === "challenged") add("ask", "challenged", "Somebody is disputing this market's place on the list of Seer's community.");
    if (listed.status === "verifying") add("note", "being-checked", "Seer's community has not accepted this market yet. It is being checked.");
  }
  return { market: me.market, ...(me.type ? { type: me.type } : {}), opensAt, oracle, notes, stop: notes.some((n) => n.level === "stop"), ask: notes.some((n) => n.level === "ask") };
}

/** Why no position is opened here, in sentences; undefined when one may be. `unattended`: nobody looks at the trade before it is sent. */
export function whyNot(state: Pick<MarketState, "notes">, unattended: boolean): string | undefined {
  const against = (level: StateNote["level"]) => state.notes.filter((n) => n.level === level).map((n) => n.text).join(" ");
  return against("stop") || (unattended && against("ask")) || undefined;
}

/** What Seer's community says of these markets, for judgeState(); undefined when the site was silent. It is asked patiently, but every command waits for this and it is only a note, so not for minutes: 200 markets take it about 3 seconds. */
export function communitySays(chainId: ChainId, markets: readonly Address[]): Promise<Map<string, Verification> | undefined> {
  const enough = new Promise<undefined>((done) => void setTimeout(() => done(undefined), 20_000 * Math.ceil(markets.length / 200)).unref());
  return Promise.race([verificationOf(chainId, markets), enough]).catch(() => undefined);
}
