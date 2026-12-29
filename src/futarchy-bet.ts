/**
 * What somebody expects of a futarchy proposal, which trades in it are worth it by that, and what one takes out of the wallet. `plan`
 * and `trade` both go through here, so what was planned is what is judged again before anything is sent.
 *
 * A price here is money for one of the asset in the case that an answer wins, and no pool says how likely an answer is. So it takes
 * two kinds of numbers. What the asset is worth in each case (--price, or --impact in percent against its price without any condition)
 * is what the pools trade. How likely each case is (--own) only weighs what a trade can gain, because in every other case everything
 * that was put in comes back.
 *
 * What can be lost is the asset's own fall until the answer is there. So the size of a trade depends on how much the asset moves
 * (--vol for a year, --horizon-days until then), and not on the chance of the answer.
 */
import { formatUnits, type Address, type PublicClient } from "viem";
import type { Args } from "./args.js";
import { conditionsOf } from "./describe.js";
import { say } from "./entry-text.js";
import { cents, DEFAULT_LIMITS, dust, gasTooDear, tooFew, tooLittleForGas, type Fill, type SizingLimits, type Verdict } from "./sizing.js";
import { amountArg, part, WEIGHT } from "./estimate.js";
import { blendPrice, fmtAmount, fmtPrice, gasReserve, kellyFraction, readSpot, sourceToken, wrapsNative } from "./futarchy.js";
import { dollars } from "./limits.js";
import { usdPerToken } from "./money.js";
import { quoted } from "./names.js";
import type { Held } from "./path.js";
import { roomFor, worstAt, type Side } from "./pools.js";
import type { Coin, ProposalSnapshot } from "./snapshot.js";
import { plain, readNumbers, slotOf, tidy } from "./view.js";
import { list } from "./words.js";

// ---------------------------------------------------------------- the numbers

/** The options that only a proposal has. --own and --weight it shares with ordinary markets. */
export const PROPOSAL = { lists: ["price", "impact"], values: ["asset-bankroll", "vol", "horizon-days"] } as const;

/** What was said about the case of each answer; undefined where nothing was. */
export interface Cases {
  /** how likely it is */
  chance: (number | undefined)[];
  /** what one of the asset is worth then, in the money of the proposal */
  own: (number | undefined)[];
  /** that and the price of its pool together */
  mixed: (number | undefined)[];
  weight: number;
  vol: number;
  days: number;
  /** how far the asset moves in that time, as a part of its price: one standard deviation */
  sigma: number;
}

/** An answer inside a sentence, by its slot. */
export const nameOf = (s: ProposalSnapshot, slot: number, max = 60): string => (s.hasInvalidSlot && slot === s.invalidPays ? "Invalid" : quoted(s.slotNames[slot], max));
/** Numbers for the answers in an example: `0=120,1=95`. */
const pairs = (s: ProposalSnapshot, x: readonly string[]): string => '"' + s.answers.slice(0, 2).map((_, i) => i + "=" + x[i]).join(",") + '"';
/** So far from the price without any condition nobody expects an answer to move the asset: such a number is in another money, or upside down. */
const FAR = 3;

export function saysSomething(args: Args): boolean {
  return ["own", ...PROPOSAL.lists].some((name) => args[name] !== undefined);
}
/** Whether it hangs on something that is not decided yet. When that does not come true everything comes back, so what a trade can gain goes by the chance of both together: that it comes true, and that the answer wins. */
const hangs = (s: ProposalSnapshot): boolean => s.path.levels.slice(0, -1).some((l) => !l.payouts);
export function whatToGive(s: ProposalSnapshot, spot?: number): string {
  const say = (by: number) => (spot === undefined ? "<" + s.money.symbol + ">" : fmtPrice(Number((spot * by).toPrecision(3))));
  return "Give two things for each answer you have a view on: " + (hangs(s) ? "the chance that what this proposal depends on comes true and that answer wins, both together, --own " + pairs(s, ["0.15", "0.2"]) : "its chance, --own " + pairs(s, ["0.4", "0.55"])) + ", and what one " + s.asset.symbol + " is worth in " + s.money.symbol + " if that answer wins, --price " + pairs(s, [say(1.08), say(0.97)]) + (spot === undefined ? "" : ', or how many percent that is above or below its price now, --impact "0=8,1=-3"') + ".";
}

/** One number for each answer: all of them in the proposal's order, or pairs. Nothing trades Invalid, so it has no price. */
function perAnswer(s: ProposalSnapshot, option: string, typed: string, example: string, read: (text: string) => number | undefined): (number | undefined)[] {
  const parts = typed.split(",").map((x) => x.trim()), n = s.answers.length, form = "write --" + option + " " + example;
  const one = (text: string) => {
    const x = read(text);
    if (x === undefined) throw new Error("--" + option + ": " + (text ? '"' + text.slice(0, 40) + '" is not a number that fits here' : "a number is missing") + ": " + form + ".");
    return x;
  };
  if (!typed.includes("=")) {
    if (parts.length !== n) throw new Error("--" + option + ": this proposal has " + n + " answers besides Invalid, and you gave " + parts.length + (parts.length === 1 ? " number" : " numbers") + ": give one for each in the proposal's order, or " + form + ".");
    return parts.map(one);
  }
  const out: (number | undefined)[] = s.answers.map(() => undefined), names = [...s.answers.map(plain), "Invalid"];
  for (const p of parts) {
    const at = p.lastIndexOf("=");
    let slot: ReturnType<typeof slotOf> | undefined;
    try {
      slot = at > 0 ? slotOf(plain(p.slice(0, at)), names) : undefined;
    } catch {} // its own words give a chance as the example
    if (slot === undefined || slot === "rest") throw new Error("--" + option + ': "' + p.slice(0, 40) + '" does not say which answer it is for: ' + form + ".");
    if (slot === n) throw new Error("--" + option + ": Invalid has no pool and no price, because everything comes back then: leave it out.");
    if (out[slot] !== undefined) throw new Error("--" + option + ": outcome " + slot + " was given twice: give it one number.");
    out[slot] = one(p.slice(at + 1).trim());
  }
  return out;
}

/** The chances of the answers. An Invalid answer brings everything back, or counts as the No of a Yes/No proposal. */
function chances(s: ProposalSnapshot, typed: string): (number | undefined)[] {
  const n = s.answers.length, names = [...s.answers, "Invalid"], all = names.map((_, i) => i), short = !s.hasInvalidSlot && !typed.includes("=") && typed.split(",").length === n;
  const { numbers, list: whole, rest } = readNumbers(typed, names, short ? { slots: all.slice(0, n), are: "answers" } : { slots: all, are: "answers with Invalid as the last" });
  const said = numbers.map((x, i) => x ?? (i === n ? undefined : rest)), total = said.reduce<number>((a, x) => a + (x ?? 0), 0), complete = whole || said.slice(0, n).every((x) => x !== undefined);
  if (total > 1.02) throw new Error("Your chances add up to " + tidy(total) + ", and only one answer wins: make them smaller.");
  if (hangs(s)) {
    if (complete && total > 0.95) throw new Error("Your chances add up to " + tidy(total) + ", which says that what this proposal depends on is as good as certain. Each has to be the chance of both together, that it comes true and that this answer wins: multiply each of them by the chance that it comes true. If that chance really is so high, give only the answer that you have the clearest view on.");
  } else if (complete && (whole || said[n] !== undefined) && total < 0.98) throw new Error("Your chances add up to " + tidy(total) + " with Invalid as the last, and one of these always happens: they have to add up to 1.");
  if (!s.hasInvalidSlot && said[n] !== undefined && said[s.invalidPays] !== undefined) said[s.invalidPays]! += said[n]!;
  return said.slice(0, n);
}

const POSITIVE = /^(\d+\.?\d*|\.\d+)(e-?\d+)?$/i, PERCENT = /^[+-]?(\d+\.?\d*|\.\d+)\s*%?$/;
/** Reads what was typed about a proposal. `spot`: what the asset costs without any condition. Throws one sentence, to be shown as it is. */
export function readCases(s: ProposalSnapshot, args: Args, spot?: number): Cases {
  const text = (name: string) => (typeof args[name] === "string" ? (args[name] as string) : undefined), own = text("own"), price = text("price"), impact = text("impact"), { prices } = s.boards[0];
  if (price !== undefined && impact !== undefined) throw new Error("Give --price or --impact, not both: they say the same thing in two ways.");
  if (own === undefined || (price === undefined && impact === undefined)) throw new Error((own === undefined ? "It is not said how likely each answer is. " : "It is not said what one " + s.asset.symbol + " is worth if an answer wins. ") + whatToGive(s, spot));
  if (impact !== undefined && spot === undefined) throw new Error("--impact counts from the price of " + s.asset.symbol + " without any condition, and nothing says that reliably now: give --price, in " + s.money.symbol + " for one " + s.asset.symbol + ".");
  const each = price !== undefined
    ? perAnswer(s, "price", price, pairs(s, ["120", "95"]) + ", in " + s.money.symbol + " for one " + s.asset.symbol, (t) => (POSITIVE.test(t) && Number(t) > 0 ? Number(t) : undefined))
    : perAnswer(s, "impact", impact!, pairs(s, ["8", "-3"]) + ", in percent", (t) => (PERCENT.test(t) && Number(t.replace("%", "")) > -100 ? spot! * (1 + Number(t.replace("%", "")) / 100) : undefined));
  each.forEach((x, i) => {
    const from = spot ?? prices[i];
    if (x === undefined || from === undefined || (x < FAR * from && x > from / FAR)) return;
    throw new Error("For outcome " + i + " you say " + fmtPrice(x) + " " + s.money.symbol + " for one " + s.asset.symbol + ", and " + (spot === undefined ? "its pool" : "the plain price") + " says " + fmtPrice(from) + ". A price here is how much " + s.money.symbol + " one " + s.asset.symbol + " costs, not dollars and not the other way round.");
  });
  const weight = args.weight === undefined ? WEIGHT : part("weight", String(args.weight)), vol = amountArg(args, "vol", "1") ?? 1, days = amountArg(args, "horizon-days", "30") ?? 30, chance = chances(s, own);
  if (vol > 10) throw new Error("--vol is how far " + s.asset.symbol + " moves in a year as a part of its price: write 0.8 for 80%, not " + tidy(vol) + ".");
  return { chance, own: each, mixed: each.map((x, i) => (x === undefined || prices[i] === undefined ? undefined : blendPrice(x, prices[i]!, weight))), weight, vol, days, sigma: vol * Math.sqrt(days / 365) };
}

/**
 * The most dollars that one trade could put into a pool of a proposal, whatever somebody expects of its answers: for tooSmall() in describe.ts,
 * as dollarsInOne() in entry.ts is for a market. Where a price is FAR from the plain one there is only one way to trade on it, because
 * nobody may say a number that is farther away.
 */
export async function dollarsInCase(client: PublicClient, s: ProposalSnapshot): Promise<number> {
  const [spot, { usd }] = await Promise.all([readSpot(client, s.chainId, s.asset, s.money).then((x) => x.reference?.price, () => undefined), usdPerToken(client, s.chainId, s.money.address)]);
  const may = (price: number, side: Side) => spot === undefined || (side === "buy" ? price < FAR * spot : price > spot / FAR);
  const asks = s.pools.flatMap((pool) => (pool?.price ? (["buy", "sell"] as const).filter((side) => may(pool.price!, side)).map((side) => ({ pool, side, worst: worstAt(pool, side, Math.min(0.9, 2 * DEFAULT_LIMITS.maxSlippage + pool.fee)) })) : []));
  const rooms = await roomFor(client, s.chainId, asks);
  return usd * Math.max(0, ...rooms.map(({ amountIn }, i) => (asks[i].side === "buy" ? Number(formatUnits(amountIn, s.money.decimals)) : Number(formatUnits(amountIn, s.asset.decimals)) * (spot ?? asks[i].pool.price!))));
}

/** The same numbers for another command. */
export function sameCases(s: ProposalSnapshot, args: Args, c: Cases): string {
  const text = (name: string) => (typeof args[name] === "string" ? String(args[name]) : undefined), names = [...s.answers.map(plain), "Invalid"];
  // by number: a name was written by strangers, and a shell would read it
  const by = (typed: string) => (typed.includes("=") ? typed.split(",").map((p) => { const at = p.lastIndexOf("="), slot = slotOf(plain(p.slice(0, at)), names); return (slot === names.length - 1 ? "invalid" : slot) + "=" + p.slice(at + 1).trim(); }).join(",") : typed.replace(/\s+/g, "")); // prettier-ignore
  return [...["own", "price", "impact"].flatMap((name) => (text(name) === undefined ? [] : ["--" + name + ' "' + by(text(name)!) + '"'])), "--weight " + c.weight, ...(args.vol === undefined ? [] : ["--vol " + c.vol]), ...(args["horizon-days"] === undefined ? [] : ["--horizon-days " + c.days])].join(" ");
}

// ---------------------------------------------------------------- whether it is worth it

/** One trade in the case of one answer, without its size. */
export interface CaseTrade {
  side: Side;
  /** money for one of the asset: what the pool says, and that together with the own number */
  price: number;
  mixed: number;
  fee: number;
  chance: number;
  sigma: number;
  /** `bankroll` is all that the agent works with here, the asset counted in money */
  limits: SizingLimits;
  /** what can be lost in this case already, in money */
  atRisk: number;
  /** dollars for one of the money */
  usd: number;
  gasUsd: number;
  asset: string;
  money: string;
}
const pct = (x: number): string => tidy(100 * x) + "%";
/** What a fill gains in the case that the answer wins, for one of what is put in. */
const edgeOf = (t: CaseTrade, fill: number): number => (t.side === "buy" ? t.mixed / fill - 1 : fill / t.mixed - 1);
/** What the first, smallest part of it costs or brings. */
const firstFill = (t: Pick<CaseTrade, "side" | "price" | "fee">): number => (t.side === "buy" ? t.price / (1 - t.fee) : t.price * (1 - t.fee));

function mostAtStake(t: CaseTrade, edge: number): { amount: number; by: string } {
  const { bankroll, kellyFraction: part, maxPerMarket } = t.limits, byKelly = kellyFraction(edge, t.sigma) * part * bankroll, share = maxPerMarket * bankroll, left = Math.min(byKelly, share) - t.atRisk;
  return { amount: left > 1e-9 * bankroll ? left : 0, by: (byKelly < share ? pct(part) + " of the Kelly stake, which would be the best one if the estimate were exactly right" : pct(maxPerMarket) + " of the bankroll for one answer") + (t.atRisk > 0 ? ", less what is at stake there already" : "") };
}
function little(t: CaseTrade, fill: number): string | undefined {
  const edge = edgeOf(t, fill);
  return edge >= t.limits.minEdge ? undefined : "One " + t.asset + (t.side === "buy" ? " costs " : " brings ") + fmtPrice(fill) + " " + t.money + " here and is worth " + fmtPrice(t.mixed) + " by your number and the pool's together" + (edge > 0 ? ": that is " + pct(edge) + " in your favour, and " + pct(t.limits.minEdge) + " is the least." : ": no gain.");
}

/** Why nothing can be gained here, even at the pool's price itself. */
export const noGain = (t: CaseTrade): string | undefined => little(t, firstFill(t));

/** What a fill costs or brings for one of the asset, and how much worse than the pool's price that is. This needs no view, so it also holds for a trade that somebody types without one. */
export function caseFill(t: Pick<CaseTrade, "side" | "price" | "fee">, { size, bought = 0 }: Pick<Fill, "size" | "bought">): Pick<Verdict, "size" | "tokens" | "average" | "slippage"> {
  const buy = t.side === "buy", average = buy ? size / bought : bought / size, first = firstFill(t);
  return { size, tokens: bought, average, slippage: buy ? average / first - 1 : 1 - average / first };
}

/**
 * One size against every rule, with the same words as judge() for ordinary markets. `fill.size` is the money of a buy, or the asset
 * of a sale; `bought` is what comes for it, `spends` what is new of it, in money.
 */
export function judgeCase(t: CaseTrade, fill: Fill): Verdict {
  const { limits, usd, gasUsd } = t, buy = t.side === "buy", { tokens: got, average, slippage } = caseFill(t, fill), edge = edgeOf(t, average), stake = buy ? fill.size : fill.size * t.mixed;
  if (!(limits.bankroll > 0) || !(usd > 0) || !(gasUsd >= 0) || !(t.price > 0) || !(t.mixed > 0) || !(t.atRisk >= 0)) throw new Error("A size needs a bankroll, a price and the cost of gas.");
  const most = mostAtStake(t, edge), gain = t.chance * stake * edge, before = gain * usd;
  const v = (ok: boolean, why: string): Verdict => ({ ok, why, size: fill.size, net: stake, tokens: got, average, slippage, saleSlippage: 0, edge, floor: limits.minEdge, gain, gainUsd: before - gasUsd, kelly: kellyFraction(edge, t.sigma), risk: stake, atWorst: stake, mayLose: most.amount, spends: fill.spends });
  if (!(got > 0)) return v(false, "The pool gives no quote at this size.");
  const no = little(t, average);
  if (no) return v(false, no);
  if (slippage > limits.maxSlippage) return v(false, "At this size the fill is " + pct(slippage) + " worse than the pool's price, over the limit of " + pct(limits.maxSlippage) + ".");
  if (stake > most.amount + 1e-9) return v(false, "It puts " + tidy(stake) + " " + t.money + " at stake, and " + tidy(most.amount) + " is the most (" + most.by + ").");
  // what is there for this answer already counts in full: in the case that it wins, which is the only one this is about, it is money
  const small = dust((fill.puts ?? stake) * usd, limits.minTradeUsd), poor = fill.spends * usd < 0.01 ? tooLittleForGas(before, gasUsd, !!small, limits.minTradeUsd) : undefined;
  if (small && fill.spends * usd >= 0.01) return v(false, small);
  if (before - gasUsd < limits.minGainUsd - 1e-9) return v(false, "The expected gain is $" + tidy(before) + " and the gas in and out costs $" + tidy(gasUsd) + ": at least $" + tidy(limits.minGainUsd) + " has to be left.");
  if (poor) return v(false, poor);
  const dear = fill.spends * usd < 0.01 ? undefined : gasTooDear(gasUsd, Math.max(fill.spends, fill.puts ?? stake) * usd, limits.maxGasShare); // as in judge()
  return dear ? v(false, dear) : v(true, "It uses " + pct(most.amount > 0 ? stake / most.amount : 1) + " of what may be at stake (" + most.by + ").");
}

/** A dozen sizes, each larger than the one before by the same factor: from what pays for its gas to what the limits, the wallet (`funds`) and the pool (`depth`) allow. */
export function caseSizes(t: CaseTrade, { funds, depth }: { funds: number; depth: number }): { sizes: number[]; why?: string } {
  const none = (why: string) => ({ sizes: [], why }), first = firstFill(t), no = little(t, first), edge = edgeOf(t, first), buy = t.side === "buy";
  if (!(t.chance > 0)) return none("You give this answer no chance, so nothing can be gained there.");
  if (no) return none(no);
  const each = buy ? 1 : t.mixed, most = mostAtStake(t, edge), gain = t.chance * edge * each * t.usd, top = Math.min(most.amount / each, funds, depth);
  if (!(funds > 0)) return none("The wallet has no " + (buy ? t.money : t.asset) + " for it.");
  if (!(most.amount > 0)) return none("Nothing more may be put at stake here (" + most.by + ").");
  if (!(top > 0)) return none("The pool can take nothing.");
  const pays = (t.gasUsd + t.limits.minGainUsd) / gain, bottom = Math.max(pays, t.limits.minTradeUsd / (each * t.usd), top / 1000);
  if (pays <= top && bottom > top) return none("At most " + cents(top * each * t.usd) + " can go in here, and " + tooFew(t.limits.minTradeUsd));
  if (!(bottom <= top)) return none("Even at the pool's price " + tidy(top) + " " + (buy ? t.money : t.asset) + " would gain $" + tidy(gain * top) + " and the gas in and out costs $" + tidy(t.gasUsd) + ": at least $" + tidy(t.limits.minGainUsd) + " has to be left.");
  return { sizes: [...new Set(Array.from({ length: 12 }, (_, k) => Number((bottom * (top / bottom) ** (k / 11)).toPrecision(4))))].map((x) => Math.min(x, top)) };
}

// ---------------------------------------------------------------- what it takes and pays

export interface CaseTakes {
  /** what is paid with: the money of a buy, the asset of a sale */
  coin: Coin;
  /** the complete sets to make first, the root's before those of a proposal that hangs on it */
  splits: Array<{ level: number; token: Address; amount: bigint }>;
  /** of the coin itself: what leaves the wallet, and what the limits count */
  plain: bigint;
  /** so much of it is not there and is made from the chain's own coin */
  wrap: bigint;
  /** more than the wallet can make */
  missing: bigint;
}
/** What a trade in the case of answer `i` takes. What the wallet has of that answer's token already is used up first, because it is the same money. */
export function caseTakes(s: ProposalSnapshot, side: Side, i: number, size: bigint, wallet: { held: Held; native: bigint }): CaseTakes {
  const { held, native } = wallet, buy = side === "buy", coin = buy ? s.money : s.asset, own = (buy ? s.moneyTokens : s.assetTokens)[i], splits: CaseTakes["splits"] = [], less = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
  let need = less(size, held(own));
  for (let level = s.levels.length - 1; level >= 0 && need > 0n; level--) {
    const token = sourceToken(s, level, buy);
    splits.unshift({ level, token, amount: need });
    if (level > 0) need = less(need, held(token));
  }
  const short = less(need, held(coin.address)), room = buy && wrapsNative(s) ? less(native, gasReserve(s.chainId)) : 0n, wrap = short < room ? short : room;
  return { coin, splits, plain: need, wrap, missing: short - wrap };
}
/** All of the coin that a trade could use, the chain's own coin that can be turned into it included. */
export function caseFunds(s: ProposalSnapshot, side: Side, i: number, wallet: { held: Held; native: bigint }): bigint {
  const buy = side === "buy", room = buy && wrapsNative(s) && wallet.native > gasReserve(s.chainId) ? wallet.native - gasReserve(s.chainId) : 0n;
  return wallet.held((buy ? s.moneyTokens : s.assetTokens)[i]) + s.levels.reduce((a, _, level) => a + wallet.held(sourceToken(s, level, buy)), 0n) + room;
}

/** The most that a step uses, from real transactions (22 December 2026): a split 337,000 to 359,000 with 2 slots, 587,000 with 4, 707,000 to 789,000 with 5; a swap 136,000 on Uniswap and 323,000 on Swapr. */
export function caseGas(s: ProposalSnapshot, splits: number): { gasIn: number; gasOut: number } {
  const swap = s.pools.some((p) => p?.venue === "swapr") ? 330_000 : 180_000, set = 100_000 + 130_000 * s.slots;
  return { gasIn: splits * (set + 51_000) + swap + 51_000, gasOut: 301_000 * s.levels.length };
}

export const caseTitle = (s: ProposalSnapshot, side: Side, i: number): string => (side === "buy" ? "Buy " + s.asset.symbol + " with " + s.money.symbol : "Sell " + s.asset.symbol + " for " + s.money.symbol) + " for the case that " + nameOf(s, i) + " wins (outcome " + i + ")";
export function casePays(s: ProposalSnapshot, side: Side, i: number): string[] {
  const [paid, got] = side === "buy" ? [s.money.symbol, s.asset.symbol] : [s.asset.symbol, s.money.symbol], conditions = conditionsOf(s.path);
  return [
    "If " + nameOf(s, i) + " wins, you have the " + got + " and the " + paid + " is gone. If it does not win, the " + paid + " comes back in full, and there is no " + got + ".",
    ...conditions.map((c, k) => (k ? "And only if " : "All of that only if ") + c + "."),
    ...(conditions.length ? ["If that does not happen, the " + paid + " comes back as well."] : []),
  ];
}
/** What leaves the wallet, and which way it takes. `usd`: dollars for one of the coin. `later`: other trades are made before this one, and the wallet is taken as they leave it. */
export function caseMoney(s: ProposalSnapshot, side: Side, i: number, size: bigint, t: CaseTakes, usd: number | undefined, later = false): string[] {
  const { coin } = t, amount = (x: bigint) => say(x, coin.decimals) + " " + coin.symbol, before = size - (t.splits[t.splits.length - 1]?.amount ?? 0n), token = coin.symbol + " tokens for " + nameOf(s, i);
  return [
    (later ? "After the trades above, " : "") + (t.plain ? amount(t.plain) + " of new money leaves the wallet" + (usd === undefined ? "" : " (" + dollars(Number(formatUnits(t.plain, coin.decimals)) * usd) + ")") + (t.wrap ? ", " + amount(t.wrap) + " of it made from the chain's own coin first" : "") + "." : (later ? "no" : "No") + " new money leaves the wallet."),
    ...(before ? [amount(before) + " tokens for " + nameOf(s, i) + " are there " + (later ? "by then" : "already") + " and are used" + (t.splits.length ? "." : ", so nothing has to be made.")] : []),
    ...t.splits.map(({ level, amount: x }) => amount(x) + (level ? " tokens of the proposal above" : "") + " make one token for each of the " + s.levels[level].moneyTokens.length + " ways that " + (level === s.levels.length - 1 ? "this proposal" : "the proposal above") + " can end."),
    "The " + token + " are swapped" + (t.splits.length ? ", and the others stay in the wallet: they pay the " + coin.symbol + " back if another answer wins." : "."),
  ];
}
/** How far a price is from the plain one: whoever says yes to a trade need not work out that 0.004021 is 16 times 2.4779e-4. */
const against = (x: number, plain: number): string => (x >= 2 * plain ? "about " + String(Number((x / plain).toPrecision(2))) + " times that" : tidy(x) === tidy(plain) ? "as much" : pct(Number(Math.abs(x / plain - 1).toPrecision(2))) + (x > plain ? " more" : " less"));
/** What it costs or brings. `spot`: the price without any condition. */
export function caseCost(s: ProposalSnapshot, side: Side, v: Pick<Verdict, "size" | "tokens" | "average" | "slippage">, price: number, fee: number, spot?: number): string {
  const [paid, got] = side === "buy" ? [s.money.symbol, s.asset.symbol] : [s.asset.symbol, s.money.symbol];
  return "COSTS    " + fmtAmount(v.size, 4) + " " + paid + " for " + fmtAmount(v.tokens, 4) + " " + got + ", " + fmtPrice(v.average) + " " + s.money.symbol + " for one " + s.asset.symbol + ". The pool's price is " + fmtPrice(price) + " and its fee " + pct(fee) + "; the fill is " + pct(Math.max(0, v.slippage)) + " worse than that." + (spot === undefined ? "" : " Without any condition one costs about " + fmtPrice(spot) + ", and here it is " + against(v.average, spot) + ".");
}
/** Why it is worth it, and what is at stake. */
export function caseVerdict(s: ProposalSnapshot, side: Side, i: number, v: Verdict, c: Cases, usd: number): string[] {
  const M = s.money.symbol, A = s.asset.symbol, buy = side === "buy";
  // what one of the asset is worth in a bad case, and what is missing then against having done nothing
  const bad = c.mixed[i]! * Math.exp(buy ? -2 * c.sigma : 2 * c.sigma), lost = buy ? v.size - v.tokens * bad : v.size * bad - v.tokens, when = fmtPrice(bad) + ", which is a bad case for " + tidy(c.days) + " days at --vol " + tidy(c.vol) + ", ";
  return [
    "WORTH    One " + A + " is worth " + fmtPrice(c.mixed[i]) + " " + M + " then, by your number (" + fmtPrice(c.own[i]) + ") and the pool's together: " + pct(v.edge) + " in your favour.",
    "GAINS    $" + tidy(v.gainUsd) + " on average, with the chance of " + tidy(c.chance[i]!) + " and the gas for getting in and out counted.",
    "LOSES    Only if " + nameOf(s, i) + " wins and one " + A + " is worth " + (buy ? "less" : "more") + " than " + fmtPrice(v.average) + " " + M + " then. " + (lost > 0 ? "At " + when + "that is " + tidy(lost) + " " + M + " ($" + tidy(lost * usd) + ")." : "Even at " + when + "nothing is lost."),
  ];
}
/** Whom a list of amounts belongs to, for a wallet's line. */
export const answersOf = (s: ProposalSnapshot): string => list(s.answers.map((_, i) => i + " " + nameOf(s, i, 40)));
