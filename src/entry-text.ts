/** A bet in words: what it is, what it pays and when, and which way the money takes. For `plan` and `trade`, so that both say the same. */
import { formatUnits, type Address } from "viem";
import { conditionsOf, outcomeName } from "./describe.js";
import type { Allowance } from "./allowance.js";
import { betsAbove, worstText, type OnTheWay, type Takes } from "./entry.js";
import { madeFrom, type Side } from "./estimate.js";
import { fmtAmount } from "./futarchy.js";
import { dollars } from "./limits.js";
import { quoted } from "./names.js";
import { DUST, type Held } from "./path.js";
import { limits } from "./settings.js";
import type { Cost, SizingLimits, Trade, Verdict } from "./sizing.js";
import type { Board, MarketSnapshot } from "./snapshot.js";
import { costAtPrices, tidy, type Bet, type Worth } from "./view.js";
import { list } from "./words.js";

const named = (s: MarketSnapshot, slots: readonly number[], most = 8): string => (slots.length > most ? slots.length + " outcomes" : list(slots.map((i) => outcomeName(s, i, 60) + (outcomeName(s, i) === "Invalid" ? "" : " (outcome " + i + ")"))));
export const say = (x: bigint, decimals: number): string => fmtAmount(Number(formatUnits(x, decimals)), 4);

/** What is done, in one line. */
export function betTitle(s: MarketSnapshot, b: Board, bet: Bet): string {
  const where = b.wholePath ? ", in the pools against " + s.root.symbol : "", it = named(s, [bet.outcome]);
  if (bet.route === "direct") return "Buy " + it + where;
  if (bet.route === "fade") return "Bet against " + it + ": make complete sets and sell only this outcome" + where;
  return "Get " + it + " by making complete sets and selling " + named(s, bet.sells) + where;
}

/** What is held afterwards and what that pays. Exact for every kind of market, because whoever reads it knows nothing else about it. */
export function payLines(s: MarketSnapshot, b: Board, bet: Bet): string[] {
  const money = s.above.length ? "one of the " + madeFrom(s) : "1 " + s.root.symbol, one = s.type === "categorical", kept = named(s, bet.keeps), sold = named(s, bet.sells);
  const direct =
    one ? "Each token pays " + money + " if this outcome is the answer, and nothing if it is not."
    : s.type === "multi-select" ? "With k right answers each token pays 1/k of " + money + " if this outcome is one of them, and nothing if it is not."
    : s.type === "scalar" ? "Each token pays the part of " + money + " that the final number gives this side of the range, between nothing and all of it."
    : "Each token pays the part of " + money + " that is this outcome's share of the total.";
  const lines = bet.route === "direct" ? [direct] : ["You keep one token each of " + kept + ". Together they pay " + money + (one ? " unless " + (bet.sells.length > 1 ? "one of those that were sold" : sold) + " is the answer." : " less what " + (bet.sells.length > 1 ? "those that were sold get." : sold + " gets."))];
  const conditions = conditionsOf(s.path);
  if (!conditions.length) return lines;
  return [
    ...lines,
    ...conditions.map((c, i) => (i ? "And only if " : "All of that only if ") + c + "."),
    bet.route === "direct" && b.wholePath ? "If that does not happen, the tokens pay nothing and all that was spent is lost." : "If that does not happen, the tokens pay nothing. The other tokens of the sets that are made above stay in the wallet and pay their own part.",
  ];
}

/** Which way the money takes, before anything is sent: what is new, what of the wallet is used, and what stays untouched. `usd`: dollars for one of the root's money, on the high side. `free`: freeOf() the wallet. `later`: other trades are made before this one, and the wallet is taken as they leave it. */
export function moneyLines(s: MarketSnapshot, b: Board, bet: Bet, t: Takes, usd: number | undefined, held: Held, free: Held, later = false): string[] {
  const amount = (x: bigint) => say(x, s.root.decimals), root = s.root.symbol, worth = usd === undefined ? "nothing says how much that is in dollars" : dollars(Number(formatUnits(t.newMoney, s.root.decimals)) * usd);
  const token = (level: number, slot: number) => outcomeName(s.path.levels[level], slot, 60) + " tokens of " + quoted(s.path.levels[level].name, 80);
  const here = bet.route === "direct" ? "buys outcome " + bet.outcome + " here" : "makes " + amount(t.size) + " complete sets of this market", last = s.path.levels.length - 1;
  const lines = [(later ? "After the trades above, " : "") + (t.newMoney > 0n ? amount(t.newMoney) + " " + root + " of new money leaves the wallet (" + worth + ")" + (t.mint.steps.length ? ", on this way:" : ". It " + here + ".") : (later ? "no" : "No") + " new money leaves the wallet.")];
  for (const m of t.mint.steps) lines.push(amount(m.amount) + " " + (m.level ? token(m.level - 1, s.path.levels[m.level].parentSlot!) : root) + " " + (m.amount === 1n ? "makes " : "make ") + amount(m.amount) + " complete sets of " + quoted(s.path.levels[m.level].name, 80) + ", one token of each of its " + m.gives.length + " outcomes");
  for (const u of t.mint.uses) lines.push(amount(u.amount) + " " + token(u.level, u.slot) + " are in the wallet " + (later ? "by then" : "already") + " and are used up");
  if (s.above.length && !(b.wholePath && bet.route === "direct")) lines.push(amount(t.size) + " " + token(last - 1, s.path.levels[last].parentSlot!) + ": that " + here + (t.mint.steps.length ? ". The other tokens of the sets stay in the wallet" : ""));
  const used = usedBets(s, t, held, free);
  for (const x of betsAbove(s.path, held, free)) {
    const gone = used.find((u) => u.level === x.level);
    lines.push(gone ? "ATTENTION: " + amount(gone.amount) + " of those " + token(x.level, x.slot) + " are a bet of their own. With this they only pay if this trade is right as well." : "The wallet also holds " + amount(x.amount) + " " + token(x.level, x.slot) + " as a bet of its own. It is left as it is.");
  }
  return lines;
}
/** How much of a bet above this market a trade would use up. */
export const usedBets = (s: MarketSnapshot, t: Takes, held: Held, free: Held): OnTheWay[] =>
  betsAbove(s.path, held, free).flatMap((x) => {
    const used = t.mint.uses.filter((u) => u.level === x.level).reduce((a, u) => a + u.amount, 0n) - (held(x.token) - x.amount);
    return used > DUST ? [{ ...x, amount: used }] : [];
  });

/** How much money there is for a trade, and which limit says so. */
export function purseLine(symbol: string, a: Allowance, unattended: boolean): string {
  const { maxTrade, maxDaily } = limits(), from = [maxTrade === undefined ? "" : "$" + maxTrade + " a trade", !unattended || maxDaily === undefined ? "" : "$" + maxDaily + " a day, of which $" + tidy(a.left ?? 0) + " is left"].filter(Boolean);
  return "It plans with " + tidy(a.bankroll) + " " + symbol + ". " + (a.cash === undefined ? "No wallet is known here, so what it holds does not count. " : "The wallet has " + tidy(a.cash) + ". ") + "One trade may take " + tidy(a.one) + (a.cash === undefined ? "" : " out of it now") + (a.all > a.one ? ", all together " + tidy(a.all) : "") + (from.length ? " (" + from.join(", ") + ")" : "") + (a.limitUsd === undefined ? "." : ". One " + symbol + " is $" + tidy(a.limitUsd) + ".");
}
/** What holds for every trade here, before any size: whose money, how much of it, and what a trade has to be like. */
export function limitLines(s: MarketSnapshot, a: Allowance, l: SizingLimits, at: Trade["atRisk"], unattended: boolean): string[] {
  const root = " " + s.root.symbol, pct = (x: number) => tidy(100 * x) + "%";
  return [
    purseLine(s.root.symbol, a, unattended),
    "At most " + tidy(l.maxPerMarket * l.bankroll) + root + " (" + pct(l.maxPerMarket) + ") may be lost in this market, and " + tidy(l.maxPerRoot * l.bankroll) + " (" + pct(l.maxPerRoot) + ") under its root market with everything that hangs on it." + (at && at.root > 0 ? " Of that " + tidy(at.market) + " and " + tidy(at.root) + " can be lost already with what the wallet holds." : ""),
    rulesLine(l),
  ];
}
/** What every bet has to be like. */
export const rulesLine = (l: SizingLimits): string =>
  "A bet has to be worth " + tidy(l.minEdge) + " more than it costs (half its price where it costs less than " + tidy(2 * l.minEdge) + "), and a fill may be " + tidy(100 * l.maxSlippage) + "% worse than the pools' prices. " + tidy(100 * l.kellyFraction) + "% of the Kelly stake is used.";

/** What a size costs, for each token too, and how far that is from the pools' prices. */
export function costLine(s: MarketSnapshot, b: Board, bet: Bet, c: Pick<Cost, "net" | "tokens" | "average" | "slippage">): string {
  const own = " " + (s.above.length && !b.wholePath ? madeFrom(s) : s.root.symbol), fee = b.best[bet.outcome]?.fee ?? 0, price = tidy(costAtPrices(b.prices, bet) ?? 0), worse = tidy(100 * Math.max(0, c.slippage)) + "% worse";
  if (bet.route === "direct") return "COSTS    " + tidy(c.net) + own + " for " + tidy(c.tokens) + " tokens, " + tidy(c.average) + " each. The pool's price is " + price + (fee ? " and its fee " + tidy(100 * fee) + "%" : "") + "; the fill is " + worse + " than that.";
  if (c.net <= 0) return "COSTS    nothing in the end: the sales bring " + tidy(-c.net) + own + " more than the complete sets cost.";
  return "COSTS    " + tidy(c.net) + own + " for " + tidy(c.tokens) + " tokens of each outcome you keep, " + tidy(c.average) + " for one of each. At the pools' prices that is " + price + "; the fill is " + worse + ".";
}

/** What a judged size costs, is worth and can lose, a line for each. The same in `plan` and `trade`, from the same numbers. */
export function verdictLines(s: MarketSnapshot, side: Side, bet: Bet, v: Verdict, worth: Worth, usd: number): string[] {
  const root = " " + s.root.symbol, above = s.above.length ? outcomeName(s.path.levels[s.path.levels.length - 2], s.path.levels[s.path.levels.length - 1].parentSlot!, 60) : "";
  // the token of a number above pays its share in nearly every case, so there it is no matter of "if it comes true"
  const only = !above || side.board.wholePath ? "." : side.unit.ifTrue === undefined ? ", with each of the " + madeFrom(s) + " counted as a whole" + root + ", the most that one can pay." : s.above.some((a) => a.type === "scalar" || a.type === "multi-scalar") ? ", with the " + madeFrom(s) + " counted at the share that they are expected to pay." : ", which can only happen when what this market depends on comes true.";
  return [
    costLine(s, side.board, bet, v),
    "WORTH    " + tidy(worth.expected) + " by your numbers (" + tidy(worth.own) + ") and the pools' (" + tidy(worth.atPrices) + ") together: " + tidy(v.edge) + " more than it costs.",
    "GAINS    $" + tidy(v.gainUsd) + " on average, with the gas for getting in and out taken off.",
    "LOSES    " + tidy(v.risk) + root + " ($" + tidy(v.risk * usd) + ") if it goes wrong" + only,
    ...[worstText(v, above, s.root.symbol)].flatMap((x) => (x ? ["         " + x] : [])),
  ];
}

/** What a trade has brought and taken in the end, by what the receipts say of each token. */
export function doneLine(s: MarketSnapshot, bet: Bet, change: (token: Address) => bigint): string {
  const { levels } = s.path, me = levels.length - 1, mine = levels[me].tokens, amount = (x: bigint) => say(x, s.root.decimals), spent = -change(s.root.address), kept = bet.keeps.filter((i) => change(mine[i]) > DUST);
  // on the way down each level is made from a token of the one above: what was there of it is used up, and a sale here brings some
  const way = levels.slice(1).map((l, i) => ({ x: change(l.own), is: i === me - 1 ? madeFrom(s) : outcomeName(levels[i], l.parentSlot!, 40) + " tokens of " + quoted(levels[i].name, 60) })).reverse();
  const came = [...(kept.length > 8 ? [amount(change(mine[kept[0]])) + " tokens each of " + kept.length + " outcomes"] : kept.map((i) => amount(change(mine[i])) + " " + named(s, [i]))), ...way.flatMap(({ x, is }) => (x > DUST ? [amount(x) + " " + is] : []))];
  const went = [...(spent > 0n ? [amount(spent) + " " + s.root.symbol] : []), ...way.flatMap(({ x, is }) => (x < -DUST ? [amount(-x) + " " + is] : []))];
  return (list(came) || "Nothing") + " came in" + (went.length ? ", and " + list(went) + " went out" : "") + (spent < 0n ? ", and " + amount(-spent) + " " + s.root.symbol + " came back" : "") + ".";
}
