/**
 * What a bet is worth: to the pools, to the agent, and the two mixed. One rule for every kind of market.
 *
 * A complete set, one token of every outcome with Invalid as the last, is made from 1 and pays 1 whatever happens. One winner
 * takes all of it, several winners share it, a number divides it between DOWN and UP, several numbers divide it by their size.
 * So what the outcomes are expected to pay, u, adds up to exactly 1 in every market, and a trade at the prices p is one of two:
 *
 *   buy outcome i                             costs p_i                     is worth u_i
 *   make a set and sell the outcomes in S     costs 1 - sum of p over S     is worth 1 - sum of u over S
 *
 * Every outcome that is traded counts against its own price, and nothing else counts. So the prices need not add up to 1, and
 * they do not: on 497 live markets with a pool for every outcome they add up to less than 0.95 in 116 and to more than 1.05 in
 * 29 (December 2026). They are never scaled to 1: that moves every price, and an agent without an opinion then sees an edge.
 *
 * An agent without an opinion that is asked for numbers types the prices scaled to 1, often with 0.02 for Invalid. With the two
 * lines alone it was shown a bet in 114 of 489 live markets, at half weight. So three more rules. A number that only repeats a price
 * is read as no number (`readShares`, and `ownPayouts` for several winners). A bet that only looks good because the prices do not
 * add up to 1 is no bet: every other outcome looks as good then, and where a complete set can be had it brings as much for sure. And
 * what is said about Invalid never makes another bet look better than the pools make it. The last two are in `worthOf`.
 *
 * With one winner, "expected to pay" is the chance to win. With several winners, a range or shares of a total it is not a
 * chance (multi-select.ts turns chances into payouts). Pools against the root collateral of a market that hangs on another one
 * hold the chance of the whole path: there a set is one of everything on every level, and the same two lines are true again.
 */
import { quoted } from "./names.js";

/** direct: buy the outcome in its pool. split: make complete sets and sell every other outcome that has a pool. fade: make complete sets and sell only this outcome. */
export type Route = "direct" | "split" | "fade";

export interface Bet {
  route: Route;
  /** the outcome a command names: the one bought (direct, split) or the one sold short (fade) */
  outcome: number;
  /** What this trade is MEANT to sell, fixed before anything is quoted. A leg that gets no quote refuses the trade; it never drops out of this list. */
  sells: number[];
  /** What is held afterwards, the same amount of each. With `wholePath` that is also one of every outcome beside the path on the levels above. */
  keeps: number[];
}

export interface View {
  /** The raw price of one token in its live pool, all against ONE quote token, one place per outcome, Invalid last. Undefined: no pool, or a drained one. */
  prices: readonly (number | undefined)[];
  /** What the agent expects one token to pay, in that same quote token. Undefined: it said nothing about this outcome. */
  own: readonly (number | undefined)[];
  /** how much the own numbers count against the prices, 0 to 1 */
  weight: number;
  /** What an outcome without an own number is worth if the given numbers are right, where more is known than the pools' proportions. `readShares` and `ownPayouts` (multi-select.ts) give it. */
  follows?: readonly (number | undefined)[];
  /** The numbers with those that only repeat a price, where there are any. They are no reason for a bet and still the agent's word: no bet is worth more than they say. */
  literal?: { own: readonly (number | undefined)[]; follows?: readonly (number | undefined)[] };
  /** For pools against the root collateral of a market that hangs on another one: prices and own numbers hold the chance of the whole path, and what is missing to 1 is that the path does not come true. */
  wholePath?: boolean;
}

export interface Worth {
  /** what one token of the bet costs at the pools' prices, before fees */
  atPrices: number;
  /** what the agent's own numbers say it pays */
  own: number;
  /** the two mixed: what the sizing counts with */
  expected: number;
  /** The own numbers make it look good only because the prices do not add up to 1. Then it counts as a bet without a view, and the complete set (`completeSetArb`) is the trade to look at. */
  setIsBetter?: true;
  /** With `setIsBetter`: but no set can be bought for less than it pays, mostly because Invalid has no pool. */
  noSet?: true;
}
/** What is said then, in place of the way to the set. */
export const NO_SET = "every outcome looks too cheap here, which is no view on the answer, and a complete set (one token of every outcome) cannot be bought for less than the 1 that it pays.";

const sum = (xs: readonly (number | undefined)[]): number => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
const priceOf = (prices: View["prices"], i: number): number | undefined => (prices[i]! > 0 && prices[i]! < Infinity ? prices[i] : undefined);

/**
 * Whether prices that do not add up to 1 leave something to whoever trades the complete set. Over 1 it is made and sold, and an outcome
 * without a pool is kept. Under 1 every outcome has to be bought, Invalid too.
 */
const setBrings = (prices: View["prices"]): boolean => sum(prices.slice(0, -1).map((_, i) => priceOf(prices, i))) > 1 || (prices.every((_, i) => priceOf(prices, i) !== undefined) && sum(prices) < 1);

const NEVER = 1e-6;
const logOdds = (x: number): number => {
  const p = Math.min(1 - NEVER, Math.max(NEVER, x));
  return Math.log(p / (1 - p));
};

/**
 * The own number and the market's, averaged in log-odds. Weight 0 gives back the market's, exactly: rounding must not look like
 * an opinion. The answer for "it happens" and the one for "it does not" always add up to 1, so a bet and its opposite agree.
 */
export function mix(own: number, market: number, weight: number): number {
  if (!(weight >= 0 && weight <= 1)) throw new Error("The weight has to be a number from 0 to 1.");
  if (!(own >= 0 && own <= 1)) throw new Error("An own number has to be from 0 to 1, not " + own + ".");
  if (weight === 0 || own === market) return market;
  const mixed = 1 / (1 + Math.exp(-(weight * logOdds(own) + (1 - weight) * logOdds(market))));
  return Math.min(Math.max(own, market), Math.max(Math.min(own, market), mixed));
}

/** The bet behind a route and an outcome, or undefined when a pool it needs is not there. */
export function betOf(route: Route, outcome: number, prices: View["prices"]): Bet | undefined {
  const slots = prices.map((_, i) => i);
  if (route !== "split" && priceOf(prices, outcome) === undefined) return undefined;
  if (route === "direct") return { route, outcome, sells: [], keeps: [outcome] };
  const sells = route === "fade" ? [outcome] : slots.filter((i) => i !== outcome && priceOf(prices, i) !== undefined);
  if (!sells.length || !slots.includes(outcome)) return undefined;
  return { route, outcome, sells, keeps: slots.filter((i) => !sells.includes(i)) };
}

/** Two routes can be one and the same trade: with two pools, "split" for one outcome sells exactly what "fade" of the other sells. */
export const betKey = (bet: Bet): string => (bet.route === "direct" ? "buy " + bet.outcome : "sell " + [...bet.sells].sort((a, b) => a - b).join(","));

/**
 * Every different bet on a real outcome that the pools of a market allow. A split sells all outcomes but one, each in a transaction
 * of its own, so splits are left out where more than `mostPools` outcomes have a pool. A bet on or against Invalid is never proposed:
 * the number for it is mostly a default. Who really means it names it, with `betOf` and the last number: direct or fade where it has
 * a pool, split to sell all the others.
 *
 * With `wholePath` that last split is one more bet: what is kept then is everything but this market, so it is a bet against the path.
 */
export function allBets(prices: View["prices"], { mostPools = 8, wholePath = false } = {}): Bet[] {
  const last = prices.length - 1, slots = prices.map((_, i) => i), pooled = slots.filter((i) => priceOf(prices, i) !== undefined), real = pooled.filter((i) => i !== last);
  // the outcomes without a pool can only be kept all together: one split, named after the first of them
  const kept = slots.find((i) => (i !== last || wholePath) && !pooled.includes(i));
  const bets = [
    ...real.map((i) => betOf("direct", i, prices)),
    ...(pooled.length > 1 && pooled.length <= mostPools ? [...real, ...(kept === undefined ? [] : [kept])].map((i) => betOf("split", i, prices)) : []),
    ...real.map((i) => betOf("fade", i, prices)),
  ].filter((b): b is Bet => !!b);
  const seen = new Set<string>();
  return bets.filter((b) => !seen.has(betKey(b)) && seen.add(betKey(b)));
}

/** What one token of the bet costs at the pools' prices, before fees. A sale that brings 1 or more leaves nothing to pay: that is a gain without a bet, not a bet. */
export function costAtPrices(prices: View["prices"], bet: Bet): number | undefined {
  if (bet.route === "direct") return priceOf(prices, bet.outcome);
  const sold = bet.sells.map((i) => priceOf(prices, i));
  return sold.length && sold.every((p) => p !== undefined) ? 1 - sum(sold) : undefined;
}

function check(view: View): void {
  const { prices, weight, literal } = view;
  if (!(weight >= 0 && weight <= 1)) throw new Error("The weight has to be a number from 0 to 1.");
  for (const { own, follows } of literal ? [view, literal] : [view]) {
    if (own.length !== prices.length || (follows && follows.length !== prices.length) || prices.length < 2) throw new Error("There have to be as many own numbers as prices, one place for each outcome, Invalid last.");
    if (own.some((x) => x !== undefined && !(x >= 0 && x <= 1))) throw new Error("Every own number has to be from 0 to 1.");
    if (sum(own) > 1 + 1e-9) throw new Error("The own numbers add up to " + sum(own).toFixed(4) + ", and all outcomes together pay no more than 1.");
  }
}

/**
 * What the agent's numbers say one token of the bet pays.
 *
 * Where it gave no number it has no view. For a direct buy that is the price. For a set minus what is sold the plain "1 minus
 * the numbers of what is sold, the price where there is none" is too generous: pools at 0.10 / 0.30 / 0.60, and only "the second
 * is worth 0.05" is said. Selling the second and the third keeps the first, and 1 - 0.05 - 0.60 = 0.35 hands it everything the
 * second lost. But the third gains too. In the pools' own proportion the 0.95 that is left makes them 0.136 and 0.814, and
 * whoever pays 0.20 for the first loses by the agent's own word. So:
 *
 *   sold, with a number        that number
 *   sold, without one          its price, or its part of what the given numbers leave, whichever is MORE
 *   the whole bet              at least the given numbers of what is kept
 *   Invalid                    whatever is worse for the bet, its number or what the pools say, unless the bet is about Invalid
 *
 * The last line is for the usual 0.02: a favourite at 0.975 is then worth 0.9555 to an agent that agrees with the pools, and the
 * set without it, for 0.025, looked like 0.0445. On a path nobody can tell what the pools leave for Invalid from the chance that
 * the path fails. There its number is always taken off, also from the bet against the path (the split that is named after Invalid).
 *
 * The answer is never above what a full list made from the given numbers and the pools' proportions would say, and equals the cost
 * for an agent without any number.
 *
 * A number that only repeats a price is read as none, but then its outcome would get a part of what the others lose. At 0.30 / 0.20 / 0.50
 * with "the first pays 0.01, the second 0.20" the second would be worth 0.283, and a set minus the others costs 0.20. So the bet
 * is worked out a second time with every number that was typed (`literal`), and the smaller result counts.
 */
export function ownWorth(view: View, bet: Bet): number | undefined {
  check(view);
  const cost = costAtPrices(view.prices, bet);
  return cost === undefined ? undefined : valueOf(view, bet, cost);
}
function valueOf(view: View, bet: Bet, cost: number): number {
  const value = valueBy(view, bet, cost);
  return view.literal ? Math.min(value, valueBy({ ...view, follows: undefined, ...view.literal }, bet, cost)) : value;
}
function valueBy({ own, prices, follows, wholePath }: View, bet: Bet, cost: number): number {
  const last = own.length - 1, aboutInvalid = bet.outcome === last && !(wholePath && bet.route === "split");
  if (bet.route === "direct") return own[bet.outcome] ?? cost;
  if (own.every((x, i) => x === undefined || (i === last && !aboutInvalid))) return cost;
  const pooled = prices.map((_, i) => priceOf(prices, i)), left = Math.max(0, 1 - sum(own)), all = own.every((x, i) => x !== undefined || i === last);
  // What the pools leave belongs to the outcomes without a pool. Invalid alone does not get it: nobody said it is that likely.
  const others = wholePath || own.some((x, i) => i !== last && x === undefined && pooled[i] === undefined);
  const gap = others ? Math.max(0, 1 - sum(pooled) - sum(own.filter((_, i) => pooled[i] === undefined))) : 0;
  const unsaid = sum(pooled.filter((_, i) => own[i] === undefined)) + gap;
  const part = unsaid > 0 ? left / unsaid : 1;
  const sold = sum(bet.sells.map((i) => (own[i] === undefined ? Math.max(pooled[i]!, follows?.[i] ?? pooled[i]! * part) : i === last && !aboutInvalid ? Math.max(pooled[i]!, own[i]!) : own[i])));
  const kept = sum(bet.keeps.map((i) => (i === last && !aboutInvalid ? 0 : own[i])));
  // with a number for every other outcome, what is missing to 1 is said about Invalid; on a whole path it is that the path fails
  const invalid = own[last] ?? (all && !wholePath ? left : 0), room = pooled[last] ?? (wholePath ? 0 : Math.max(0, 1 - sum(own.map((x, i) => (i === last ? 0 : pooled[i] ?? x)))));
  const tooMuch = aboutInvalid || !bet.keeps.includes(last) ? 0 : Math.max(0, invalid - room);
  return Math.min(1, Math.max(0, kept, 1 - sold - tooMuch));
}

/**
 * The view an agent would have if its numbers were nothing but the pools' prices times one factor. Undefined where an outcome
 * without a pool leaves no complete set to trade, and for pools against the root collateral: there the factor is a view on the
 * outcome the market hangs on. When Invalid gets more than the pools leave for it the factor is under 1, and nothing looks good by it.
 */
function onlyScaled(view: View): View | undefined {
  const { own, prices, wholePath } = view, last = own.length - 1, real = prices.slice(0, last), said = own.slice(0, last);
  if (wholePath || real.length < 2 || real.some((_, i) => priceOf(prices, i) === undefined)) return undefined;
  const factor = (said.every((x) => x !== undefined) ? sum(said) : 1 - (own[last] ?? 0)) / sum(real);
  return { ...view, follows: undefined, literal: undefined, own: own.map((x, i) => (priceOf(prices, i) === undefined ? x : factor * prices[i]!)) };
}

/**
 * Cost, own number and the two mixed for one bet. Undefined when a pool is missing, or when it is no bet at all: it costs nothing
 * or less, or 1 or more, which is all it can ever pay.
 *
 * Pools at 0.30 / 0.30, own numbers 0.50 / 0.50: one outcome costs 0.30 for 0.50 on average, both together cost 0.60 for 1, for sure.
 * With prices over 1 the same is true for making sets and selling everything. So a bet has to be worth more than its price times
 * the factor that all the numbers have in common. Up to 2% and half a cent more is still the rounding of what is typed, unless that
 * is more than the set brings. "For sure" leaves out Invalid, so a bet about Invalid is not compared with it.
 */
export function worthOf(view: View, bet: Bet): Worth | undefined {
  const atPrices = costAtPrices(view.prices, bet), own = ownWorth(view, bet);
  if (atPrices === undefined || own === undefined || !(atPrices > 0 && atPrices < 1)) return undefined;
  const scaled = bet.outcome === view.own.length - 1 ? undefined : onlyScaled(view), asMuch = scaled ? valueOf(scaled, bet, atPrices) : 0;
  if (asMuch > atPrices + 1e-9 && own > atPrices && own - asMuch <= Math.min(asMuch - atPrices, 0.02 * asMuch + Math.min(0.005, asMuch / 4))) return { atPrices, own, expected: atPrices, setIsBetter: true, ...(setBrings(view.prices) ? {} : { noSet: true as const }) };
  return { atPrices, own, expected: mix(own, atPrices, view.weight) };
}

/** One outcome for a table: the price where the agent said nothing, its own number where there is no pool. */
export function outcomeWorth(view: View, i: number): number | undefined {
  const own = view.own[i], price = priceOf(view.prices, i);
  if (own === undefined || price === undefined) return price ?? own;
  return worthOf(view, { route: "direct", outcome: i, sells: [], keeps: [i] })?.expected ?? mix(own, price, view.weight);
}

// ---------------------------------------------------------------- reading what an agent types

/** The agent's side of a `View`: `{ prices, weight, ...said }`. `notes` are plain sentences about what was assumed or changed: print them. */
export interface Said {
  /** in the unit of the prices, one place per outcome; undefined where nothing was said or only a price was repeated */
  own: (number | undefined)[];
  follows?: (number | undefined)[];
  literal?: Pick<Said, "own" | "follows">;
  wholePath?: true;
  /** A note recommends the complete set: whoever prints the notes can say what it brings now. */
  setIsBetter?: true;
  notes: string[];
}

/** Pools against the root collateral of a market that hangs on another one hold the chance of the path. There the numbers can be said in two ways. */
export interface OnPath {
  /** `--absolute`: the numbers hold the chance of the path too */
  absolute?: boolean;
  /** `--parent-value`: the numbers are true once the path has come true, and one token of the path is expected to pay this much */
  parentValue?: number;
}

export const plain = (s: string): string => s.replace(/\s+/g, " ").trim();
export const short = (s: string): string => quoted(s, 40);
export const tidy = (x: number): string => String(Number(x.toPrecision(4)));
/** A sum that should be 1. In four digits 1.0001 is 1, and nobody could see what is wrong with it. */
export const tidySum = (x: number): string => (tidy(x) === "1" ? String(Number(x.toPrecision(10))) : tidy(x));

/** "outcome 3", "outcomes 0, 1", "30 outcomes" */
export const outcomesOf = (slots: readonly number[]): string => (slots.length > 5 ? slots.length + " outcomes" : (slots.length > 1 ? "outcomes " : "outcome ") + slots.join(", "));

/**
 * How far a typed number may be from `x` and still mean it: as finely as it was typed, in whole cents at the coarsest (0.01 means 0.0076 too), and
 * within 1% in any case, because prices move while somebody types.
 */
function rounding(typed: number, x: number): number {
  const decimals = /^\d*\.?(\d*)$/.exec(String(typed))?.[1].length, unit = decimals === undefined ? 0 : 10 ** -Math.max(2, decimals);
  return Math.max(x / 100, unit / 2) + 1e-12;
}
/** Whether a number only repeats `x`. A price over 1 can only be typed as 1. */
export const repeats = (typed: number, x: number | undefined): boolean => x !== undefined && Math.abs(typed - Math.min(1, x)) <= rounding(typed, Math.min(1, x));

/**
 * Whether the numbers typed for `slots` are their prices times one and the same factor, which is one of `factors` or up to 5% less: whoever
 * leaves something for Invalid does not always say so. 0.57 / 0.3325 at prices of 0.60 / 0.35 / 0.05 is no opinion that the third is worth 0.0975.
 * One number alone fits a factor too easily, so it takes two.
 */
export function onlyPrices(typed: View["own"], prices: View["prices"], slots: readonly number[], factors: readonly number[]): boolean {
  const off = (i: number) => rounding(typed[i]!, typed[i]!), low = Math.max(...slots.map((i) => (typed[i]! - off(i)) / prices[i]!)), high = Math.min(...slots.map((i) => (typed[i]! + off(i)) / prices[i]!));
  return slots.length > 1 && low <= high && factors.some((by) => high >= 0.95 * by && low <= by);
}

/** A warning for numbers that say "never" or "always": at one in a million they count for more than almost any price. */
export const NEVER_OR_ALWAYS = "0 and 1 are taken as one in a million for and against, which outweighs almost any price. If you mean unlikely or likely, write 0.01 or 0.99.";

/** A part of 1 as somebody typed it. "92", "92%" and "0,92" are refused with the right form: a percentage read as a fraction is a trade 100 times too sure. */
export function readPart(typed: string): number {
  const t = typed.trim(), percent = /^([\d.]+)\s*%$/.exec(t);
  if (percent && Number(percent[1]) <= 100) throw new Error(short(t) + " is a percentage: write it as a part of 1, " + tidy(Number(percent[1]) / 100) + ".");
  if (!/^(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(t)) throw new Error((t ? short(t) + " is not a number from 0 to 1" : "A number is missing") + ": write a part of 1 with a dot, such as 0.12.");
  const x = Number(t);
  if (x > 1) throw new Error(t + " is more than 1: write a part of 1" + (x <= 100 ? ", so " + tidy(x) + "% is " + tidy(x / 100) : "") + ".");
  return x;
}

const PAIRS = "write pairs such as 2=0.12, with commas between them";

/** Is this counted by the number, as in "Project 1", "Team #1" or "1. Somebody"? */
export function countedBy(name: string, n: number): boolean {
  const words = plain(name).split(" ");
  return words.length > 1 && [words[0], words[words.length - 1]].some((w) => Number(/^#?(\d+)[.):]*$/.exec(w)?.[1]) === n);
}

/** Which outcome a key means. Everything that could mean two is refused. */
export function slotOf(key: string, names: readonly string[]): number | "rest" {
  const last = names.length - 1, k = key.toLowerCase();
  const range = "its outcomes are number 0 to " + last + ", and " + last + " is Invalid";
  const hash = /^#\s*(\d+)$/, number = hash.exec(key)?.[1];
  if (number !== undefined) {
    // Ranks can be called "#1", "#2", "#3": the outcome with the name "#1" is then number 0, and nobody can tell which one was meant
    const slot = Number(number), other = names.findIndex((n, i) => i !== slot && Number(hash.exec(n)?.[1]) === slot);
    if (other >= 0) throw new Error("An outcome of this market is called " + short(names[other]) + " itself: write " + other + " for it" + (slot > last ? "" : ", or " + slot + " for outcome number " + slot) + ".");
    if (slot > last) throw new Error("This market has no outcome number " + number + ": " + range + ".");
    return slot;
  }
  const exact = names.flatMap((n, i) => (n === key ? [i] : []));
  const named = exact.length ? exact : names.flatMap((n, i) => (n.toLowerCase() === k ? [i] : []));
  if (/^\d+$/.test(key)) {
    const slot = Number(key), numbered = names.some((n) => /^\d+$/.test(n));
    if (numbered && !(named.length === 1 && (slot === named[0] || slot > last)))
      throw new Error("Some outcomes of this market are called by a number, so " + short(key) + " is not clear: write " + (named.length ? named.map((i) => "#" + i).join(" or ") + " for the outcome called " + short(key) : "#" + key + " for outcome number " + key) + ".");
    if (named.length) return named[0];
    if (slot > last) throw new Error("This market has no outcome number " + key + ": " + range + ".");
    // Outcome numbers start at 0 and most people count from 1: "Project 1" is number 0, and "1" would be a trade on "Project 2"
    const counted = names.findIndex((n, i) => i !== slot && countedBy(n, slot));
    if (counted >= 0) throw new Error(short(key) + " is not clear, because an outcome of this market is called " + short(names[counted]) + ": write #" + counted + " for it, or #" + slot + " for outcome number " + slot + ".");
    return slot;
  }
  const word = k === "invalid" ? last : k === "rest" ? "rest" : undefined;
  if (word !== undefined && named.some((i) => i !== word)) throw new Error("An outcome of this market is called " + short(key) + " itself: write #" + named[0] + " for it" + (word === last ? ", or #" + last + " for the last one, which is Invalid" : ", and give the others one by one") + ".");
  if (word !== undefined) return word;
  if (named.length > 1) throw new Error("More than one outcome is called " + short(key) + ": use the number, " + named.map((i) => "#" + i).join(" or ") + ".");
  if (!named.length) throw new Error("This market has no outcome called " + short(key) + ": use its full name or its number (" + range + "), such as 2=0.12.");
  return named[0];
}

/**
 * The raw reading, for `readShares` below and for the chances of multi-select.ts: a full list, one number for each outcome in the
 * market's order, or pairs by number or by name (`3=0.12,7=0.05`, `invalid=0.02`, `rest=0.01`). `rest` is the number of EACH
 * outcome that is not named; Invalid is not one of them. Names may hold commas and "=", so a known name is looked for first.
 * `full`: the slots a full list has to fill, and how that is said.
 */
export function readNumbers(typed: string, outcomes: readonly string[], full: { slots: number[]; are: string } = { slots: outcomes.map((_, i) => i), are: "outcomes with Invalid as the last" }): { numbers: (number | undefined)[]; list: boolean; rest?: number } {
  const text = plain(typed), names = outcomes.map(plain), n = full.slots.length;
  if (!text) throw new Error("No numbers were given: write one for each of the " + n + " " + full.are + ", in the market's order, or " + PAIRS + ".");
  if (!text.includes("=")) {
    const parts = text.split(",");
    if (parts.length !== n) throw new Error("This market has " + n + " " + full.are + ", and you gave " + parts.length + " number" + (parts.length === 1 ? "" : "s") + ": write all " + n + " in the market's order, or " + PAIRS + ".");
    const read = parts.map(readPart);
    return { numbers: names.map((_, i) => (full.slots.includes(i) ? read[full.slots.indexOf(i)] : undefined)), list: true };
  }
  const known = names.flatMap((name) => [name, '"' + name + '"']).sort((a, b) => b.length - a.length);
  const numbers: (number | undefined)[] = names.map(() => undefined);
  let rest: number | undefined;
  for (let todo = text; todo; ) {
    const name = known.find((k) => k && todo.slice(0, k.length).toLowerCase() === k.toLowerCase() && /^ ?=/.test(todo.slice(k.length)));
    const at = name?.length ?? todo.indexOf("="), comma = todo.indexOf(",");
    if (at < 0 || (!name && comma >= 0 && comma < at)) throw new Error(short((comma < 0 ? todo : todo.slice(0, comma)).trim()) + " has no number of its own: " + PAIRS + ", and use the outcome's number when its name holds a comma.");
    const after = todo.slice(todo.indexOf("=", at) + 1), end = after.indexOf(",");
    const key = todo.slice(0, at).trim().replace(/^"(.+)"$/, "$1"), value = readPart(end < 0 ? after : after.slice(0, end));
    if (!key) throw new Error("A number has no outcome in front of it: " + PAIRS + ".");
    const slot = slotOf(key, names);
    if (slot === "rest" ? rest !== undefined : numbers[slot] !== undefined) throw new Error((slot === "rest" ? '"rest"' : "Outcome " + slot + " (" + short(names[slot]).slice(1, -1) + ")") + " was given twice: give it one number.");
    if (slot === "rest") rest = value;
    else numbers[slot] = value;
    todo = end < 0 ? "" : after.slice(end + 1).trim();
    if (end >= 0 && !todo) throw new Error("There is a comma too many at the end: " + PAIRS + ".");
  }
  return { numbers, list: false, rest };
}

/** What `whole` leaves for the outcomes without an own number, in the pools' proportions. One without a pool gets nothing of it: then the others are worth more, and selling them never looks better than it is. */
export function leftOver(own: View["own"], prices: View["prices"], whole: number): (number | undefined)[] {
  const open = prices.map((_, i) => (own[i] === undefined ? priceOf(prices, i) : undefined)), part = Math.max(0, whole - sum(own)) / sum(open);
  return open.map((p) => (p === undefined ? undefined : p * part));
}

/** Every number is multiplied by what the path is worth, so whoever only guessed it should see what the pools say: all their prices together. */
export function pathNotes(prices: View["prices"], parentValue: number): string[] {
  if (!(parentValue > 0 && parentValue <= 1)) throw new Error("What a token of the path is expected to pay has to be more than 0 and at most 1, such as 0.4.");
  const pools = Math.min(1, sum(prices.map((_, i) => priceOf(prices, i)))), open = prices.slice(0, -1).some((_, i) => priceOf(prices, i) === undefined);
  return open || repeats(parentValue, pools) ? [] : ["For the path to this market you say " + tidy(parentValue) + ", and its pools together say " + tidy(pools) + ": unless you know better, give " + tidy(pools) + "."];
}

/** How far a list may be from adding up to 1 and still be a list that adds up to 1 with rounded numbers. */
const ROUNDING = 0.02;

/**
 * Own numbers as expected payouts: the chance to win with one winner, the expected share for a range or for shares of a total.
 * What was left out stays without a view. A list that says something about every outcome has to add up to 1; absolute numbers have to
 * add up to less, because the rest is that the path does not come true. A list that forgets this chance would make every
 * outcome of a child look cheap: with 0.40 for the path, 0.60 instead of 0.24.
 *
 * A number that only repeats the pool's price, as it is or scaled to add up to 1, says nothing. Half a cent of rounding is enough to
 * make an outcome at half a cent look worth twice its price, and in a list each of 30 outcomes gets that chance. On a path the price as it
 * is holds the chance of the path, and next to --parent-value it would be multiplied by it once more.
 *
 * What the path is worth also says what the outcomes without a number are worth together. Pools at 0.10 / 0.10 / 0.20, 0.90 for the path,
 * and "the first pays nothing": then the other two share 0.90, which is 0.30 / 0.60 in the pools' proportion. A set minus the first two
 * costs 0.80 and is worth 1 - 0.30 = 0.70; without `follows` it counted as 0.89.
 */
export function readShares(typed: string, outcomes: readonly string[], prices: View["prices"], { absolute = false, parentValue }: OnPath = {}): Said {
  if (prices.length !== outcomes.length) throw new Error("There have to be as many prices as outcomes, undefined where there is no pool.");
  if (absolute && parentValue !== undefined) throw new Error("Give --absolute or --parent-value, not both: absolute numbers hold the chance of the path already.");
  const path = parentValue ?? 1, onPath = parentValue === undefined ? [] : pathNotes(prices, parentValue);
  const read = readNumbers(typed, outcomes), last = outcomes.length - 1, notes: string[] = [];
  const numbers = read.numbers.map((x, i) => x ?? (i === last ? undefined : read.rest));
  const total = sum(numbers), all = numbers.every((x, i) => x !== undefined || i === last);
  const said = "Your numbers add up to " + tidySum(total);
  const each = read.rest === undefined ? "" : " (rest=" + tidy(read.rest) + " counts for each outcome that you did not name)";
  if (total > 1 + (all && !absolute ? ROUNDING : 1e-9)) throw new Error(said + each + ", and all outcomes together pay " + (absolute ? "less than 1, because the path may not come true" : "1") + ": make them smaller.");
  // 0.95 and not 1: a list for the case that the path has come true often leaves a few hundredths for Invalid without saying so
  if (all && absolute && total > 0.95) throw new Error(said + each + ", which says that the path to this market is as good as certain: if they are the chances once it comes true, give the chance of the path with --parent-value, or 1 if it has come true already.");
  let scale = 1;
  if (all && !absolute) {
    if (numbers[last] !== undefined && total < 1 - ROUNDING) throw new Error(said + each + " with Invalid as the last, and all outcomes together pay 1: they have to add up to 1.");
    // with a number for every outcome but Invalid, what is missing to 1 would silently become the chance of Invalid
    if (numbers[last] === undefined && total < 0.9) throw new Error(said + each + ", so Invalid would get the other " + tidy(1 - total) + ": make them add up to 1, or write invalid=" + tidy(1 - total) + " if you mean it.");
    if (total > 1 + 1e-9 || (numbers[last] !== undefined && total < 1 - 1e-9)) {
      scale = 1 / total;
      notes.push(said + ". They were scaled to add up to 1.");
    }
  }
  const pools = prices.map((_, i) => (priceOf(prices, i) === undefined ? undefined : prices[i]! / path)), real = sum(pools.slice(0, last)), others = sum(numbers.filter((_, i) => i !== last && pools[i] === undefined));
  // with a number for every other outcome, what is missing to 1 is said about Invalid
  const invalid = numbers[last] ?? (all && !absolute ? Math.max(0, 1 - total) : 0);
  if (all && parentValue !== undefined) numbers[last] = invalid;
  // One price alone, scaled to add up to 1, is all that Invalid leaves, to the last digit. That repeats it only as long as nothing goes to the outcomes without a pool.
  const alone = pools.slice(0, last).filter((p) => p !== undefined).length === 1, copied = others === 0 && numbers.some((x, i) => i !== last && pools[i] !== undefined && x !== undefined && Math.abs(x - (1 - invalid)) < 1e-9);
  const factors = [1, path, ...(alone ? (copied ? [(1 - invalid) / real] : []) : [1 / real, (1 - invalid) / real, (1 - invalid - others) / real, 1 / (real + (pools[last] ?? 0))])];
  const given = numbers.flatMap((x, i) => (x !== undefined && i !== last && pools[i] !== undefined ? [i] : []));
  const back = onlyPrices(numbers, pools, given, factors) ? given : given.filter((i) => factors.some((by) => repeats(numbers[i]!, by * pools[i]!)));
  const scaled = !onlyPrices(numbers, pools, back, [1]) && !back.every((i) => repeats(numbers[i]!, pools[i])), complete = pools.slice(0, last).every((p) => p !== undefined);
  const set = back.length > 0 && scaled && complete && !absolute && parentValue === undefined, gave = parentValue === undefined ? "the pool's price" + (scaled ? ", scaled to add up to 1" : "") : "only what the pools say";
  // an honest view can fit by accident, and then the note says how to write it. As a number 0.150 is 0.15, and that is read in whole cents.
  const exactly = " If it is a view of your own, write it with three decimals, the last one not a 0, and more than 1% away from that.";
  const meant = parentValue !== undefined ? " If your view is on the path itself, use --absolute, with numbers that hold its chance." : !scaled ? "" : absolute ? " If it is true only once the path has come true, multiply it by the chance of that." + exactly : !set ? exactly : " If you do mean it, " + (setBrings(prices) ? "the complete set (one token of every outcome) is the better trade: it brings as much for sure." : NO_SET);
  if (back.length) notes.push("For " + outcomesOf(back) + " you gave " + gave + ". That was read as no view." + meant);
  if (absolute && !scaled && complete && total > 1.01 * sum(pools) + 0.005) notes.push("With these numbers the path to this market pays at least " + tidy(total) + ", and its pools together say " + tidy(sum(pools)) + ": if they are true only once the path has come true, leave out --absolute and give --parent-value.");
  const typedOnes = numbers.map((x) => (x === undefined ? undefined : x * scale * path)), own = typedOnes.map((x, i) => (back.includes(i) ? undefined : x));
  if (own.some((x, i) => i !== last && (x === 0 || x === 1))) notes.push(NEVER_OR_ALWAYS);
  const side = (own: (number | undefined)[]) => (parentValue === undefined ? { own } : { own, follows: leftOver(own, prices, path) });
  const literal = back.length && own.some((x) => x !== undefined) ? { literal: side(typedOnes) } : {};
  return { ...side(own), ...literal, ...(absolute || parentValue !== undefined ? { wholePath: true as const } : {}), ...(set ? { setIsBetter: true as const } : {}), notes: [...notes, ...onPath] };
}
