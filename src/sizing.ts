/**
 * From what a bet is worth to how much of it to buy: the gain it needs, the stake, the limits, gas, worst cases, and the best of
 * many bets under one bankroll. `plan`, `trade` and the queue all call these functions: what was planned is what is checked again
 * before anything is sent.
 *
 * There are three kinds of money here:
 *   own tokens         what the market is made from and quoted in: the root collateral, or an outcome token of the market above
 *   root collateral    what leaves the wallet in the end; the bankroll and every limit are in it
 *   dollars            for gas, and for the cent a trade has to bring at least
 *
 * One own token of a market that hangs on another one pays `ifTrue` root collateral if its path comes true, and nothing if not.
 * In that second case it is worthless with or without the bet. So a bet that costs s own tokens can lose s x ifTrue, and only in
 * the worlds in which it is decided at all: the chance of the path drops out of the stake, s = stake in root collateral / ifTrue.
 * It does not drop out of the gain, so a gain counts at what an own token is worth now.
 *
 * Under a number market `ifTrue` is a share, and only the expected one: when the outcome gets more of the total, more is lost.
 * The stake and the limits count with the expected share; `Verdict.atWorst` says what is lost when the outcome gets everything.
 * It is never more than the root collateral that went into the sets, and no trade puts more into them than the bankroll.
 */
import { costAtPrices, NO_SET, tidy, type Bet, type View, type Worth } from "./view.js";

export interface Unit {
  /** What one own token pays in root collateral if the path to the market comes true: 1 under one winner, 1/k under k winners, the outcome's share under a number market. Undefined: not known, and a stake then counts it as 1, which errs on the small side. */
  ifTrue?: number;
  /** What one own token is worth now, in root collateral: its price in its own pool, or what the agent says. Undefined: not known, and then no gain can be compared with gas. */
  now?: number;
  /** What it pays at the very most: `ifTrue`, but 1 for each number market on the path, because there one outcome can get everything. Undefined: not known, and then it counts as 1. */
  most?: number;
}
/** A market without one above it, and pools against the root collateral: the own token is the root collateral. */
export const ROOT: Unit = { ifTrue: 1, now: 1, most: 1 };

/** A level above a market, the root first: what kind it is, and what the outcome on the path is expected to pay there (its price, or the agent's number). */
export interface LevelAbove {
  type: "categorical" | "multi-select" | "scalar" | "multi-scalar";
  pays?: number;
  /** multi-select: how many outcomes win, where that is known */
  winners?: number;
}

/** The unit of a market from the levels above it, for pools against its own token. A number market pays every outcome its share, so there "if the path comes true" is that share. */
export function unitOf(above: readonly LevelAbove[]): Unit {
  let ifTrue: number | undefined = 1, now: number | undefined = 1, most = 1;
  for (const { type, pays, winners } of above) {
    const share = pays === undefined ? undefined : Math.min(1, pays);
    const wins = type === "categorical" ? 1 : type === "multi-select" ? (winners ? 1 / winners : undefined) : share;
    ifTrue = ifTrue === undefined || wins === undefined ? undefined : ifTrue * wins;
    now = now === undefined || share === undefined ? undefined : now * share;
    if (type === "multi-select" && winners) most /= winners;
  }
  return { ifTrue, now, most };
}

export interface SizingLimits {
  /** what the agent works with, in root collateral */
  bankroll: number;
  /** The part of the full Kelly stake to take. Kelly trusts the estimate completely, and nobody should trust ours that much. */
  kellyFraction: number;
  /** the most one market may lose, as a part of the bankroll */
  maxPerMarket: number;
  /** The most one root market may lose, with everything that hangs on it: however many of its children are traded, it is one bet. The same for all levels of one opportunity. */
  maxPerRoot: number;
  /** how much worse than the pools' prices a fill may be */
  maxSlippage: number;
  /** the gain per token a trade needs at prices over 10 cents; below that see `edgeFloor` */
  minEdge: number;
  /** what a trade has to bring at least after gas, in dollars */
  minGainUsd: number;
  /** the most that may go into gas, as a part of the new money a trade spends */
  maxGasShare: number;
  /** what a trade that takes new money has to put in at least, in dollars: MIN_TRADE (settings.ts) */
  minTradeUsd: number;
}
export const DEFAULT_LIMITS: SizingLimits = { bankroll: 0, kellyFraction: 0.25, maxPerMarket: 0.2, maxPerRoot: 0.2, maxSlippage: 0.15, minEdge: 0.05, minGainUsd: 0.01, maxGasShare: 0.1, minTradeUsd: 0.5 };

/**
 * Why a trade that spends nothing new gains too little for its gas, both in dollars; undefined when it does not. There is no money to take the
 * gas share of, so the gain has to be so many times the gas. `small`: what it uses of the wallet is less than a trade has to put in. That
 * is fine, because MIN_TRADE is about money that leaves the wallet and none does where an earlier trade has made the complete sets, but then it has to gain more.
 */
export function tooLittleForGas(gainUsd: number, gasUsd: number, small: boolean, leastUsd: number): string | undefined {
  const times = small ? 10 : 3;
  return gainUsd < times * gasUsd ? "It spends nothing new" + (small ? " and puts in less than $" + leastUsd.toFixed(2) + " (MIN_TRADE)" : "") + ", so the expected gain of $" + tidy(gainUsd) + " has to be " + times + " times the gas of $" + tidy(gasUsd) + "." : undefined;
}
/** A quote can be a little better than the price it belongs to (rounding, a block in between). More than this is another market than the one that was judged. */
const STALE = 0.01;
/** what adding up cents costs in the last digits must not decide anything */
const NOISE = 1e-9;

const sum = (xs: readonly number[]): number => xs.reduce((a, x) => a + x, 0);
const pct = (x: number): string => tidy(100 * x) + "%";

/**
 * The gain per token a trade needs, by the price it really pays: 5 cents from 10 cents up, half the price below, and never under
 * half a cent. A fixed 5 cents would ask an outcome at 1 cent to be worth 6; this asks for 1.5.
 */
export const edgeFloor = (price: number, minEdge = DEFAULT_LIMITS.minEdge): number => Math.min(minEdge, Math.max(price / 2, 0.005));

/**
 * The part of the bankroll that Kelly stakes on a token that costs `price` and is expected to pay `expected`.
 *
 * The part f buys f / price tokens. All or nothing with chance c, the bankroll grows on average by
 *   c x ln(1 - f + f / price) + (1 - c) x ln(1 - f),   which is largest at   f = (c - price) / (1 - price).
 * A payout in between (a range, a share, 1/k) with the same average swings less, so its own best part is larger: this errs on the small side.
 */
export const kelly = (expected: number, price: number): number => (price < 1 ? Math.max(0, (expected - price) / (1 - price)) : 0);

/** Everything about a trade that does not depend on its size. The prices, `worth` and every quote belong to one moment. */
export interface Trade {
  bet: Bet;
  prices: View["prices"];
  /** `worthOf(view, bet)` from the same prices */
  worth: Worth;
  /** The fee of each outcome's pool, 0.01 for 1%. Without it a fee counts as slippage, and a set minus a favourite at 0.97 looks 32% too dear at any size when the fee is 1%. */
  fees?: readonly (number | undefined)[];
  unit: Unit;
  limits: SizingLimits;
  /** dollars for one token of root collateral */
  usd: number;
  /** dollars of gas for the whole trade, and for getting out of it again */
  gasUsd: number;
  /** Root collateral that can be lost already: in this market, `outlook(...).risk` times `unit.ifTrue`, and under its root, `outlook(...).risk` of the whole tree. */
  atRisk?: { market: number; root: number };
  /** the name of the root collateral, for the sentences */
  symbol?: string;
}

/** What one size takes and gives, from real quotes at exactly this size, in own tokens. */
export interface Fill {
  /** what goes in: own tokens swapped (direct), or complete sets made (split, fade) */
  size: number;
  /** direct: the tokens that come out */
  bought?: number;
  /** split, fade: what each sale brings, in the order of `bet.sells`; undefined or 0 where no quote came */
  sold?: readonly (number | undefined)[];
  /** New root collateral that leaves the wallet for it. Pools against the token of the market above: `mintDown(...).cost` in path.ts, because sales bring back only that token. Pools against the root collateral: what the trade costs in the end. */
  spends: number;
  /** The new root collateral that leaves the wallet before any sale brings something back. Without it `spends`. */
  newMoney?: number;
  /** What it puts in, before any sale brings something back, in root collateral: the new money, and what it uses of the wallet at its worth. Without it the size counts at what an own token is worth now. */
  puts?: number;
}

export interface Verdict {
  ok: boolean;
  /** one sentence: what is in the way, or what kept the size from being larger */
  why: string;
  /** it would be ok, were it not for the trades of the same plan that are made before it */
  crowdedOut?: true;
  size: number;
  /** own tokens it costs in the end */
  net: number;
  /** tokens held of EACH outcome in `bet.keeps` */
  tokens: number;
  /** net / tokens: what one token of the bet really costs, fees included */
  average: number;
  /** how much worse than the pools' prices the whole fill is, without the fee where it is known */
  slippage: number;
  /** the same for the worst single sale of a split or a fade */
  saleSlippage: number;
  /** what one token is expected to bring: expected - average */
  edge: number;
  /** the edge it needs */
  floor: number;
  /** the expected gain in own tokens, before gas */
  gain: number;
  /** the expected gain in dollars, after gas */
  gainUsd: number;
  /** the full Kelly part of the bankroll */
  kelly: number;
  /** Root collateral it can lose: everything it costs, if none of the kept outcomes pays. Under a number market the outcome above counts at its expected share. */
  risk: number;
  /** The same when the outcomes above get as much as they can: more than `risk` only under a number market. */
  atWorst: number;
  /** root collateral it may lose under all limits */
  mayLose: number;
  spends: number;
}

/** What is wrong with paying `cost` for one token, or undefined when nothing is. Without a view of its own nobody trades, also not on a quote that is a little better than its price or with a floor of 0. */
function tooLittle({ atPrices, own, expected, setIsBetter, noSet }: Worth, cost: number, minEdge: number): string | undefined {
  const edge = expected - cost, floor = edgeFloor(cost, minEdge), says = "One token costs " + tidy(cost) + " and ";
  if (setIsBetter && own - cost > floor - NOISE) return says + "your numbers make it worth " + tidy(own) + ", but only because the prices do not add up to 1: " + (noSet ? NO_SET : "the complete set (one token of every outcome) brings as much for sure, so look at it instead.");
  if (edge <= 0) return says + "is expected to pay " + tidy(expected) + ": no gain.";
  if (!(expected > atPrices + NOISE)) return says + "is expected to pay " + tidy(expected) + ", no more than the pools' prices say, so there is no view to trade on.";
  return edge < floor - NOISE ? says + "is expected to pay " + tidy(expected) + ": a gain of " + tidy(edge) + ", and " + tidy(floor) + " is the least that is worth a trade." : undefined;
}

/** What the first, smallest token of a bet costs once the pools have taken their fees. */
function costAtSizeZero(t: Pick<Trade, "bet" | "prices" | "fees">): number {
  const fee = (i: number) => t.fees?.[i] ?? 0, atPrices = costAtPrices(t.prices, t.bet) ?? NaN;
  return t.bet.route === "direct" ? atPrices / (1 - fee(t.bet.outcome)) : atPrices + sum(t.bet.sells.map((i) => t.prices[i]! * fee(i)));
}

export interface Cost {
  /** see Verdict */
  net: number;
  tokens: number;
  average: number;
  slippage: number;
  /** how far under its price each outcome is sold, in the order of `bet.sells` */
  sales: number[];
  /** an outcome whose pool gave no quote: then this is not the trade that is meant */
  silent?: number;
}
/** What a fill costs for each token, and how much worse than the pools' prices that is. This needs no view, so it also holds for a trade that somebody types without one. */
export function costOf(t: Pick<Trade, "bet" | "prices" | "fees">, fill: Fill): Cost {
  const { bet } = t, direct = bet.route === "direct", sold = direct ? [] : bet.sells.map((_, k) => fill.sold?.[k] ?? 0);
  const tokens = direct ? fill.bought ?? 0 : fill.size, net = fill.size - sum(sold), average = tokens > 0 ? net / tokens : Infinity, base = costAtSizeZero(t);
  const silent = direct ? (tokens > 0 ? undefined : bet.outcome) : bet.sells.find((_, k) => !(sold[k] > 0));
  // where the sales pay for the whole set at the prices, everything that is left to pay is too much
  const slippage = base > 0 ? average / base - 1 : average > 0 ? Infinity : 0;
  return { net, tokens, average, slippage, sales: bet.sells.map((i, k) => 1 - sold[k] / fill.size / (t.prices[i]! * (1 - (t.fees?.[i] ?? 0)))), ...(silent === undefined ? {} : { silent }) };
}
/** Why the gas is too much for what a trade spends, both in dollars; undefined when it is not. Less than a cent of new money is no new money, and then there is nothing to take a share of. */
export const gasTooDear = (gasUsd: number, spentUsd: number, most: number): string | undefined =>
  spentUsd >= 0.01 && gasUsd > most * spentUsd ? "The gas of $" + tidy(gasUsd) + " is " + pct(gasUsd / spentUsd) + " of what is spent, over the limit of " + pct(most) + "." : undefined;

/** What one dollar of a dollar coin is worth moves by a hair between two commands, and a trade of exactly the least that a trade may be must not fail for that. */
const HAIR = 0.99;
/**
 * Why a trade is too small to be made, undefined when it is not: it would bring a few cents at best, and takes a place among the trades and
 * a line in every record. `putsUsd`: its new money and what it uses of the wallet. The only place where that is decided. One that needs no new
 * money may be smaller, see tooLittleForGas().
 */
export const dust = (putsUsd: number, leastUsd: number): string | undefined => (underLeast(putsUsd, leastUsd) ? "This trade puts in " + cents(putsUsd) + ", and " + tooFew(leastUsd) : undefined);
export const underLeast = (usd: number, leastUsd: number): boolean => usd < HAIR * leastUsd;
/** Rounded down, so that what is too little never looks like enough. */
export const cents = (usd: number): string => "$" + (Math.floor(100 * usd + 1e-6) / 100).toFixed(2);
export const tooFew = (leastUsd: number): string => "$" + leastUsd.toFixed(2) + " is the least for a trade (MIN_TRADE).";

/** The most root collateral a bet at this price may lose, and which limit says so. What can be lost already counts against it. */
function mayLose(t: Trade, price: number): { amount: number; by: string } {
  const { bankroll, kellyFraction, maxPerMarket, maxPerRoot } = t.limits, at = t.atRisk ?? { market: 0, root: 0 };
  const limits = [
    { amount: kelly(t.worth.expected, price) * kellyFraction * bankroll - at.market, by: pct(kellyFraction) + " of the Kelly stake, which would be the best one if the estimate were exactly right" },
    { amount: maxPerMarket * bankroll - at.market, by: pct(maxPerMarket) + " of the bankroll for one market" },
    { amount: maxPerRoot * bankroll - at.root, by: pct(maxPerRoot) + " of the bankroll for one root market and all that hangs on it" },
  ];
  const least = limits.reduce((a, b) => (b.amount < a.amount ? b : a));
  return { amount: Math.max(0, least.amount), by: least.by + ((least === limits[2] ? at.root : at.market) > 0 ? ", less what can be lost there already" : "") };
}

// compared with something that is not a number every limit looks kept
const UNKNOWN_RISK = "How much can be lost already is not known, so nothing more can be sized.";
function check(t: Trade): void {
  const { limits: l, unit, usd, gasUsd } = t;
  if (!(l.bankroll > 0 && l.bankroll < Infinity)) throw new Error("A size needs a bankroll: say with how much " + (t.symbol ?? "root collateral") + " the agent works.");
  const parts: Array<[string, number]> = [["Kelly", l.kellyFraction], ["market", l.maxPerMarket], ["root market", l.maxPerRoot], ["slippage", l.maxSlippage], ["edge", l.minEdge], ["gas", l.maxGasShare]];
  for (const [name, x] of parts) if (!(x >= 0 && x <= 1)) throw new Error("The " + name + " limit has to be a part of 1, such as 0.2.");
  if (!(usd > 0 && usd < Infinity)) throw new Error("What " + (t.symbol ?? "the root collateral") + " is worth in dollars is not known, so nothing can be sized.");
  if (!(gasUsd >= 0 && gasUsd < Infinity && l.minGainUsd >= 0)) throw new Error("The cost of gas is not known, so nothing can be sized.");
  if (!(l.minTradeUsd >= 0)) throw new Error("The least that a trade has to put in is no number of dollars.");
  // a fee of 3000 instead of 0.003 would switch the slippage limit off without a word
  if (t.fees?.some((x) => x !== undefined && !(x >= 0 && x < 0.5))) throw new Error("The fee of a pool has to be a part of 1, such as 0.003 for 0.3%.");
  if (!(Math.abs((costAtPrices(t.prices, t.bet) ?? NaN) - t.worth.atPrices) < NOISE)) throw new Error("What the bet is worth was not worked out from these prices.");
  if ([unit.ifTrue, unit.now, unit.most].some((x) => x !== undefined && !(x > 0 && x <= 1))) throw new Error("What one own token is worth has to be more than 0 and at most 1.");
  if (t.atRisk && !(t.atRisk.market >= 0 && t.atRisk.root >= 0)) throw new Error(UNKNOWN_RISK);
}
/** An own token is worth no more now than it pays if everything goes right. */
const worthNow = (u: Unit): number | undefined => (u.now === undefined ? undefined : Math.min(u.now, u.ifTrue ?? 1));

/**
 * One size of one bet against every rule. `ok` means: by the mixed numbers it gains more than its floor and its gas, at what it
 * really costs, and it can lose no more than it may. The mixed number lies between the own one and the price, so an ok trade also
 * gains by the agent's own number, and an agent without a view never gets one.
 */
export function judge(t: Trade, fill: Fill): Verdict {
  check(t);
  const { bet, worth, limits, usd, gasUsd } = t, money = t.symbol ?? "root collateral";
  const { net, tokens, average, slippage, sales, silent } = costOf(t, fill), base = costAtSizeZero(t);
  const edge = worth.expected - average, floor = edgeFloor(average, limits.minEdge), gain = worth.expected * tokens - net;
  const now = worthNow(t.unit), before = gain * (now ?? NaN) * usd, most = mayLose(t, average), risk = net * (t.unit.ifTrue ?? 1);
  const verdict = (ok: boolean, why: string): Verdict => ({
    ok, why, size: fill.size, net, tokens, average, slippage, saleSlippage: sales.length ? Math.max(...sales) : 0, edge, floor, gain,
    gainUsd: before - gasUsd, kelly: kelly(worth.expected, average), risk, atWorst: net * (t.unit.most ?? 1), mayLose: most.amount, spends: fill.spends,
  });
  const no = (why: string) => verdict(false, why);

  if (!(fill.size > 0 && fill.size < Infinity) || !(fill.spends >= 0)) throw new Error("A size has to be a number above 0, and what it spends has to be known.");
  // a leg that is quietly kept turns the trade into another one: complete sets were made that way once, and nothing was sold
  if (silent !== undefined) return no("The pool of outcome " + silent + " gives no quote at this size, so this would not be the trade that is meant.");
  if (net <= 0) return no("What is sold brings back at least what the complete sets cost: that is a gain without a bet, so look at the complete set instead.");
  if (average >= 1) return no("One token would cost " + tidy(average) + ", and it can never pay more than 1.");
  if (average < base * (1 - STALE)) return no("The quotes are better than the pools' prices allow, so they are not from the same moment: read both again.");
  const little = tooLittle(worth, average, limits.minEdge);
  if (little) return no(little);
  if (slippage > limits.maxSlippage) return no("At this size the fill is " + pct(slippage) + " worse than the pools' prices, over the limit of " + pct(limits.maxSlippage) + ".");
  const worst = sales.findIndex((s) => s > limits.maxSlippage);
  if (worst >= 0) return no("At this size outcome " + bet.sells[worst] + " would be sold " + pct(sales[worst]) + " under its price, over the limit of " + pct(limits.maxSlippage) + ".");
  if (risk > most.amount + NOISE) return no("It can lose " + tidy(risk) + " " + money + ", and " + tidy(most.amount) + " is the most (" + most.by + ").");
  if (fill.spends > limits.bankroll + NOISE) return no("It takes " + tidy(fill.spends) + " " + money + " out of the wallet, and the agent works with " + tidy(limits.bankroll) + " in all.");
  if (now === undefined) return no("What one token of the outcome above is worth is not known, so the gain cannot be compared with the gas: say it with --parent-value.");
  const small = dust((fill.puts ?? fill.size * now) * usd, limits.minTradeUsd), poor = fill.spends * usd < 0.01 ? tooLittleForGas(before, gasUsd, !!small, limits.minTradeUsd) : undefined;
  if (small && (fill.newMoney ?? fill.spends) * usd >= 0.01) return no(small);
  if (before - gasUsd < limits.minGainUsd - NOISE) return no("The expected gain is $" + tidy(before) + " and the gas in and out costs $" + tidy(gasUsd) + ": at least $" + tidy(limits.minGainUsd) + " has to be left.");
  if (poor) return no(poor);
  // a later trade of a plan needs a few new cents when the sale before it brought a hair less than its quote: what it takes of the wallet counts too
  const dear = fill.spends * usd < 0.01 ? undefined : gasTooDear(gasUsd, Math.max(fill.spends, fill.puts ?? 0) * usd, limits.maxGasShare);
  if (dear) return no(dear);
  return verdict(true, "It uses " + pct(most.amount > 0 ? risk / most.amount : 1) + " of what it may lose (" + most.by + ").");
}

/** Four digits, never rounded up: the size is typed into a command, and the wallet has no more than it has. */
function down(x: number): number {
  const digit = 10 ** (Math.floor(Math.log10(x)) - 3);
  return Number((Math.floor(x / digit + NOISE) * digit).toPrecision(4));
}

/**
 * The sizes worth a quote: about `steps` of them, each larger than the one before by the same factor, from the smallest that could
 * pay for its gas to the largest that the limits, the wallet and the pools allow. Tokens that have to be made first never take
 * more than the bankroll. An empty list comes with the reason.
 */
export function sizesToTry(t: Trade, o: {
  /** own tokens the wallet has or can make */
  funds: number;
  /** the part of them it has already: tried as a size of its own, because it spends nothing new */
  held?: number;
  /** the most the pools can take, in the unit of `Fill.size` */
  depth?: number;
  steps?: number;
}): { sizes: number[]; why?: string } {
  check(t);
  const { worth, limits, usd, gasUsd, unit } = t, direct = t.bet.route === "direct", steps = o.steps ?? 12;
  const cost = costAtSizeZero(t), edge = worth.expected - cost, most = mayLose(t, cost), now = worthNow(unit), little = tooLittle(worth, cost, limits.minEdge);
  const none = (why: string) => ({ sizes: [], why });
  if (!(cost > 0 && cost < 1)) return none("One token costs " + tidy(cost) + " at the pools' prices, so there is nothing to bet on.");
  if (little) return none(little);
  if (now === undefined) return none("What one token of the outcome above is worth is not known, so the gain cannot be compared with the gas: say it with --parent-value.");
  if (!(most.amount > 0)) return none("Nothing more may be lost here (" + most.by + ").");
  // what one unit of size costs in the end, and what it gains, both at the best price there is
  const net = direct ? 1 : cost, gain = (direct ? edge / cost : edge) * now * usd;
  // new money counts in full, so what puts in less than the least at a dollar for each token puts in less in any case; judge() counts it exactly
  const top = Math.min(most.amount / (unit.ifTrue ?? 1) / net, o.funds, (o.held ?? 0) + limits.bankroll, o.depth ?? Infinity), pays = (gasUsd + limits.minGainUsd) / gain, bottom = Math.max(pays, limits.minTradeUsd / usd, top / 1000);
  if (!(top > 0)) return none(o.funds > 0 ? "The pools can take nothing." : "The wallet has nothing to trade with.");
  if (pays <= top && bottom > top) return none("At most " + cents(top * usd) + " can go in here, and " + tooFew(limits.minTradeUsd));
  if (!(bottom <= top)) return none("Even at the pools' prices a size of " + tidy(top) + " would gain $" + tidy(gain * top) + " and the gas in and out costs $" + tidy(gasUsd) + ": at least $" + tidy(limits.minGainUsd) + " has to be left.");
  const sizes = Array.from({ length: Math.max(2, steps) }, (_, k) => down(bottom * (top / bottom) ** (k / (Math.max(2, steps) - 1))));
  if (o.held !== undefined && o.held > bottom && o.held < top) sizes.push(down(o.held));
  return { sizes: [...new Set(sizes)].filter((x) => x > 0).sort((a, b) => a - b) };
}

/**
 * The sizes for a second look, between the best one so far and its neighbours; empty when nothing gains. The steps of the ladder are
 * wide: on random pools and views the best of 12 sizes brings 76% of the most there is to gain, and with four more it is 93% (half
 * of all cases are better).
 */
export function closerSizes(verdicts: readonly Verdict[], count = 4): number[] {
  const all = [...verdicts].sort((a, b) => a.size - b.size), best = bestSize(all)?.size;
  const at = best === undefined ? all.reduce((a, v, i) => (v.gainUsd > (all[a]?.gainUsd ?? 0) ? i : a), -1) : all.findIndex((v) => v.size === best);
  if (at < 0) return [];
  const sides = [[all[at - 1]?.size, all[at].size], [all[at].size, all[at + 1]?.size]].filter((x): x is [number, number] => x[0] !== undefined && x[1] !== undefined);
  const each = Math.ceil(count / sides.length), sizes = sides.flatMap(([low, high]) => Array.from({ length: each }, (_, k) => down(low + ((high - low) * (k + 1)) / (each + 1))));
  return [...new Set(sizes)].filter((x) => x > 0 && !all.some((v) => v.size === x));
}

/** The size with the largest expected gain after gas: past it the next token costs more than it is expected to pay, even where the average still looks good. Undefined when none is ok. */
export function bestSize(verdicts: readonly Verdict[]): Verdict | undefined {
  const best = verdicts.filter((v) => v.ok).reduce<Verdict | undefined>((a, v) => (!a || v.gainUsd > a.gainUsd + NOISE || (Math.abs(v.gainUsd - a.gainUsd) <= NOISE && v.risk < a.risk) ? v : a), undefined);
  if (!best) return undefined;
  const next = verdicts.filter((v) => v.size > best.size).sort((a, b) => a.size - b.size)[0];
  return { ...best, why: !next ? "It is the largest size that was tried. " + best.why : next.ok ? "The next larger size, " + tidy(next.size) + ", would gain less." : "The next larger size, " + tidy(next.size) + ", was refused. " + next.why };
}

/**
 * Why a bet is not taken when none of its sizes is ok: what stands in the way of the one that would gain most. Where that is what other trades
 * leave, it is said of a size that was fine without them, and not what is wrong with one that was too large from the beginning.
 */
export function whyNone(all: readonly Verdict[]): string {
  const late = all.filter((v) => v.crowdedOut), verdicts = late.length ? late : all, gains = verdicts.filter((v) => Number.isFinite(v.gainUsd));
  return (gains.length ? gains : verdicts).reduce<Verdict | undefined>((a, v) => (!a || v.gainUsd > a.gainUsd ? v : a), undefined)?.why ?? "No size was tried.";
}

// ---------------------------------------------------------------- what a holding can bring

/** What the wallet holds of a market and of the markets that hang on it, in tokens by slot, Invalid last. */
export interface Holding {
  tokens: readonly number[];
  /** what one token of each slot is expected to pay if the path to this market comes true: own numbers, or prices where there are none */
  pays: readonly (number | undefined)[];
  /** exactly so many outcomes win, where that is known */
  winners?: number;
  /** The markets made from this one's outcome tokens. Twins share their tokens: count one of them. `ifTrue`: what a token of that slot pays if the slot wins; undefined counts as 1. */
  below?: ReadonlyArray<{ slot: number; ifTrue?: number; market: Holding }>;
}

/** In the token the market is made from: root collateral for a root market. */
export interface Outlook {
  /** what is paid in the worst case */
  least: number;
  most: number;
  /** what is paid on average, by `pays`; undefined when that is not known for a token that is held */
  expected?: number;
  /** What can be lost from here on: what it is worth less the complete sets in it, which cannot lose, and each market below at its `ifTrue`. For `Trade.atRisk`. */
  risk: number;
}

/**
 * The worst case comes from the holdings, never from drawing lots. In every kind of market the payouts are parts of 1: one
 * outcome may take it all, so the least is the smallest holding of any slot. That holds for several winners (one alone may win) and
 * for numbers (one end of the range, one number that is everything). Only a known number of winners is better than that.
 */
export function outlook(h: Holding): Outlook {
  // a pool can ask more for a token than it can ever pay
  const { tokens, winners } = h, last = tokens.length - 1, pays = h.pays.map((p) => (p === undefined ? undefined : Math.min(1, p)));
  if (pays.length !== tokens.length || tokens.some((x) => !(x >= 0)) || pays.some((p) => p !== undefined && !(p >= 0)) || (winners !== undefined && !(winners >= 1))) throw new Error("A holding needs one amount and one expected payout for each outcome, Invalid last.");
  const below = (h.below ?? []).map((b) => ({ ...b, sees: outlook(b.market) }));
  const at = (slot: number, what: (o: Outlook) => number) => tokens[slot] + sum(below.filter((b) => b.slot === slot).map((b) => what(b.sees)));
  const average = (xs: number[]) => sum(xs.slice(0, winners ?? 1)) / Math.min(winners ?? 1, xs.length);
  const leasts = tokens.map((_, i) => at(i, (o) => o.least)), mosts = tokens.map((_, i) => at(i, (o) => o.most));
  const least = Math.min(leasts[last], average(leasts.slice(0, last).sort((a, b) => a - b)));
  const most = Math.max(mosts[last], average(mosts.slice(0, last).sort((a, b) => b - a)));

  // complete sets are taken out first: they pay 1 whatever the prices add up to
  const values = tokens.map((_, i) => at(i, (o) => o.expected ?? o.most)), sets = Math.min(...values);
  const known = (i: number) => pays[i] !== undefined && below.every((b) => b.slot !== i || b.sees.expected !== undefined);
  const rest = values.filter((_, i) => pays[i] === undefined), left = Math.max(0, 1 - sum(pays.map((p) => p ?? 0)));
  const value = sets + sum(values.map((v, i) => (pays[i] ?? 0) * (v - sets))) + (rest.length ? left * (Math.max(...rest) - sets) : 0);
  // what outcomes without a number pay together is known; how they share it matters only when they are not held alike
  const sure = values.every((v, i) => known(i) || (pays[i] === undefined && v === rest[0] && below.every((b) => b.slot !== i || b.sees.expected !== undefined)));
  const risk = Math.max(0, Math.min(value - least, value - sets + sum(below.map((b) => b.sees.risk * (b.ifTrue ?? 1)))));
  return { least, most, expected: sure ? value : undefined, risk };
}

/** An outlook in root collateral and in dollars, after the gas that turns the tokens into money. Tokens that bring less than the gas are left where they are. */
export function inMoney(o: Outlook, unit: Unit, usd: number, gasUsd = 0): { root: Omit<Outlook, "risk">; dollars: Omit<Outlook, "risk"> } {
  const now = worthNow(unit), sureOfIt = now === 1; // when the path can fail, the worst case of everything below it is nothing
  const root = { least: sureOfIt ? o.least : 0, most: o.most * (unit.most ?? 1), expected: o.expected === undefined || now === undefined ? undefined : o.expected * now };
  const cash = (x: number) => Math.max(0, x * usd - gasUsd);
  return { root, dollars: { least: cash(root.least), most: cash(root.most), expected: root.expected === undefined ? undefined : cash(root.expected) } };
}

// ---------------------------------------------------------------- the best of many bets

/** The markets above one, from the root down: from which market and which of its slots the next one is made. `winners`: so many outcomes have won there and share what is paid, known once it is settled. */
export type Above = ReadonlyArray<{ market: string; slot: number; winners?: number }>;

/**
 * What has to be made on the levels above so that every trade gets its own tokens. A mint gives one token of EVERY outcome, so
 * markets under different outcomes share it and only the largest need counts, less what is there already. Markets under the same
 * outcome add up. Returns the sets to make of each market, the root first, and the root collateral it takes.
 */
export function sharedMint(needs: ReadonlyArray<{ above: Above; amount: number }>, held: (market: string, slot: number) => number = () => 0): { sets: Array<{ market: string; amount: number }>; cost: number } {
  const markets = new Map<string, { depth: number; above: Above; slots: Map<number, number> }>();
  const want = (above: Above, amount: number) => {
    if (!above.length || !(amount > 0)) return;
    const { market, slot } = above[above.length - 1];
    const m = markets.get(market) ?? { depth: above.length, above: above.slice(0, -1), slots: new Map<number, number>() };
    m.slots.set(slot, (m.slots.get(slot) ?? 0) + amount);
    markets.set(market, m);
  };
  for (const n of needs) want(n.above, n.amount);
  const sets: Array<{ market: string; amount: number }> = [];
  let cost = 0;
  for (let depth = Math.max(0, ...needs.map((n) => n.above.length)); depth > 0; depth--)
    for (const [market, m] of [...markets].filter(([, x]) => x.depth === depth)) {
      const amount = Math.max(0, ...[...m.slots].map(([slot, need]) => need - (held(market, slot) || 0)));
      if (!(amount > 0)) continue;
      sets.unshift({ market, amount });
      if (m.above.length) want(m.above, amount);
      else cost += amount;
    }
  return { sets, cost };
}

/**
 * What can be lost at the most in all of it. The outcomes of one market never pay more than 1 together, so of what hangs on different ones no
 * more can be lost than the most under one of them: where that one comes true the sets around it have lost nothing in the others. Where
 * several have won already each of them pays its part for sure, `lose` counts with that part, and all of it can be lost.
 */
export function lostTogether(bets: ReadonlyArray<{ above: Above; lose: number }>, level = 0): number {
  const markets = new Map<string, Map<number, Array<{ above: Above; lose: number }>>>(), won = new Map<string, number>();
  let lose = 0;
  for (const bet of bets) {
    const on = bet.above[level];
    if (!on) {
      lose += bet.lose;
      continue;
    }
    const slots = markets.get(on.market) ?? new Map<number, Array<{ above: Above; lose: number }>>();
    slots.set(on.slot, [...(slots.get(on.slot) ?? []), bet]);
    markets.set(on.market, slots);
    won.set(on.market, on.winners ?? 1);
  }
  return lose + sum([...markets].flatMap(([market, slots]) => [...slots.values()].map((under) => lostTogether(under, level + 1)).sort((a, b) => b - a).slice(0, won.get(market))));
}

export interface Candidate {
  /** its name in the answer, different for each */
  id: string;
  /** What counts as one bet with one limit: the root market, or the name of an opportunity for all its levels. */
  root: string;
  /** The market by its tokens, for example the address of its first outcome token: twins that share their tokens are one market. */
  market: string;
  bet: Bet;
  /** which pools it trades in, where a market has them against two tokens */
  quote?: string;
  /** what `judge` said about every size that was quoted */
  sizes: readonly Verdict[];
  /** what `sizesToTry` said when there was no size to quote */
  why?: string;
  /** the markets above, when it spends own tokens that have to be made first; empty for a root market and for pools against the root collateral traded directly */
  above?: Above;
}

export interface Choice {
  taken: Array<{ id: string; verdict: Verdict }>;
  left: Array<{ id: string; why: string }>;
  /** root collateral the wallet needs for all of them, with every mint counted once; what the sales of a split bring back is not deducted, because it comes later */
  needs: number;
  /** what has to be made on the levels above, the root first */
  sets: Array<{ market: string; amount: number }>;
  /** the expected gain of all together, in dollars after gas */
  gainUsd: number;
}

/**
 * The best trades among many, under one bankroll. Every candidate is either taken or comes back with the reason. The same
 * candidates in another order give the same answer.
 *
 * One market is one bet: what is taken in it may lose no more than the best of its bets alone may, and no pool is used twice,
 * because both quotes cannot be true at once. One root is one bet too, with all its children and all levels of an opportunity.
 * Trades are taken one after the other, each time the one that brings most next to those before it, at the best of its sizes that
 * still fits. "Most" is tried in three ways (gain, gain for what can be lost, gain for the new money), and the best result counts.
 */
export function choose(candidates: readonly Candidate[], o: {
  limits: SizingLimits;
  /** root collateral the wallet can spend now: what it has, or less when a daily limit says so; never more than the bankroll is used */
  cash: number;
  /** the most trades at once */
  most?: number;
  /** own tokens in the wallet that may be used, by market and slot */
  held?: (market: string, slot: number) => number;
  /** root collateral that can be lost already, by the key of a root */
  atRisk?: (root: string) => number;
  /** the most that all of them together may lose; the whole bankroll unless something else is said */
  total?: number;
  /** trades that are decided already: the others have to fit next to them */
  fixed?: ReadonlyArray<{ id: string; verdict: Verdict }>;
  symbol?: string;
}): Choice {
  type Taken = Array<{ c: Candidate; v: Verdict }>;
  const { limits } = o, cash = Math.min(o.cash, limits.bankroll), most = o.most ?? 5, money = o.symbol ?? "root collateral", atRisk = o.atRisk ?? (() => 0);
  if (new Set(candidates.map((c) => c.id)).size !== candidates.length) throw new Error("Every candidate needs a name of its own.");
  if (!(cash >= 0)) throw new Error("What the wallet can spend is not known, so nothing can be chosen.");
  if (candidates.some((c) => !(atRisk(c.root) >= 0))) throw new Error(UNKNOWN_RISK);
  const pools = (c: Candidate) => (c.bet.route === "direct" ? [c.bet.outcome] : c.bet.sells).map((i) => c.market + " " + (c.quote ?? "") + " " + i);
  // the sizes by what they gain: when the best one does not fit, a smaller one may
  const sizes = new Map(candidates.map((c) => [c.id, c.sizes.filter((v) => v.ok).sort((a, b) => b.gainUsd - a.gainUsd || a.risk - b.risk)]));
  const sorted = [...candidates].sort((a, b) => (a.id < b.id ? -1 : 1)), able = sorted.filter((c) => sizes.get(c.id)!.length), fixed: Taken = (o.fixed ?? []).map(({ id, verdict }) => ({ c: candidates.find((c) => c.id === id)!, v: verdict }));
  const funding = (list: Taken) => {
    const mint = sharedMint(list.map(({ c, v }) => ({ above: c.above ?? [], amount: v.size })), o.held);
    return { sets: mint.sets, needs: mint.cost + sum(list.filter(({ c }) => !c.above?.length).map(({ v }) => v.size)) };
  };

  /** the best size of one candidate that fits next to what is taken, or why none does */
  const fit = (c: Candidate, taken: Taken): { v?: Verdict; why: string } => {
    const same = taken.find((t) => pools(t.c).some((p) => pools(c).includes(p)));
    if (same) return { why: "It trades in the same pool as " + same.c.id + ", and both quotes cannot be true at once." };
    const market = taken.filter((t) => t.c.market === c.market), lost = (list: Taken) => sum(list.map((t) => t.v.risk));
    const rootRoom = limits.maxPerRoot * limits.bankroll - atRisk(c.root) - lost(taken.filter((t) => t.c.root === c.root)), allRoom = (o.total ?? limits.bankroll) - lost(taken);
    let why = "";
    const v = sizes.get(c.id)!.find((v) => {
      const marketRoom = Math.max(v.mayLose, ...market.map((t) => t.v.mayLose)) - lost(market), { needs } = funding([...taken, { c, v }]);
      const loses = "this one can lose " + tidy(v.risk) + ".", left = (x: number) => tidy(Math.max(0, x)) + " " + money + " is left";
      why =
        v.risk > marketRoom + NOISE ? "Other bets in the same market already use what may be lost there: " + left(marketRoom) + ", and " + loses
        : v.risk > rootRoom + NOISE ? "What hangs on one root market counts as one bet, and " + left(rootRoom) + " of its limit; " + loses
        : v.risk > allRoom + NOISE ? (o.total === undefined ? "The bankroll is used up: " : "All trades together may lose no more than " + tidy(o.total) + " " + money + ": ") + left(allRoom) + ", and " + loses
        : needs > cash + NOISE ? "The wallet would need " + tidy(needs) + " " + money + " for this" + (taken.length ? " and the trades taken with it" : "") + ", and it can spend " + tidy(cash) + "."
        : "";
      return !why;
    });
    return { v, why };
  };

  const run = (value: (v: Verdict, c: Candidate, taken: Taken) => number): Choice => {
    const taken: Taken = [...fixed];
    while (taken.length < most) {
      let next: { c: Candidate; v: Verdict; worth: number } | undefined;
      for (const c of able) {
        if (taken.some((t) => t.c === c)) continue;
        const { v } = fit(c, taken), worth = v ? value(v, c, taken) : 0;
        if (v && (!next || worth > next.worth)) next = { c, v, worth };
      }
      if (!next) break;
      taken.push(next);
    }
    const left = able.filter((c) => !taken.some((t) => t.c === c)).map((c) => {
      const { v, why } = fit(c, taken);
      return { id: c.id, why: v ? "There are " + most + " trades already, the most at once; this one would gain $" + tidy(v.gainUsd) + "." : why };
    });
    const result = taken.map(({ c, v }, i) => ({ id: c.id, verdict: i < fixed.length ? v : v === sizes.get(c.id)![0] ? bestSize(c.sizes)! : { ...v, why: "A larger size would gain more, and does not fit next to the other limits." } }));
    return { taken: result, left, ...funding(taken), gainUsd: sum(taken.map((t) => t.v.gainUsd)) };
  };
  const runs = [run((v) => v.gainUsd), run((v) => v.gainUsd / v.risk), run((v, c, taken) => v.gainUsd / Math.max(NOISE, funding([...taken, { c, v }]).needs - funding(taken).needs))];
  const choice = runs.reduce((a, b) => (b.gainUsd > a.gainUsd + NOISE ? b : a));
  return { ...choice, left: [...choice.left, ...sorted.filter((c) => !sizes.get(c.id)!.length).map((c) => ({ id: c.id, why: (!c.sizes.length && c.why) || whyNone(c.sizes) }))] };
}
