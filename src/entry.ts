/**
 * Getting into a position: what a bet takes out of the wallet, what it gives for that, what the transactions cost, and which of its
 * sizes are worth it. `plan`, `trade` and `fleet` all go through here, so what was planned is what is checked again before anything
 * is sent.
 *
 * A market that hangs on another one is paid with a token of that one, and such a token comes out of a complete set: one of the root's
 * money makes one of EVERY outcome above. The others stay in the wallet and pay the money back in every world in which this market
 * does not count. So what leaves the wallet is the whole set, and that is what the limits count, also where the trade itself can
 * lose much less.
 */
import { formatUnits, parseUnits, type Address, type PublicClient } from "viem";
import { MAX_TX_GAS } from "./config.js";
import type { Side } from "./estimate.js";
import { DUST, mintDown, type Held, type MintPlan, type Path } from "./path.js";
import { roomFor, worstAt, type Pool, type Quote } from "./pools.js";
import { closerSizes, DEFAULT_LIMITS, edgeFloor, judge, sizesToTry, unitOf, type Candidate, type Fill, type SizingLimits, type Trade, type Verdict } from "./sizing.js";
import type { Board, MarketSnapshot } from "./snapshot.js";
import { usdPerToken } from "./money.js";
import { quoteBets, type Quoted } from "./trade.js";
import { gasCost } from "./tx.js";
import { allBets, costAtPrices, tidy, worthOf, type Bet } from "./view.js";

const key = (a: Address) => a.toLowerCase();
const least = (a: bigint, b: bigint) => (b < a ? b : a);
const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);

// ---------------------------------------------------------------- what it takes

/**
 * The wallet without the bets in it. A token of the market above can be there for two reasons. It is left of a complete set that was
 * made for an earlier trade: then the rest of that set is there too, all of it together is nothing but money, and a new trade may use
 * it. Or it is a bet of its own, and a trade that pays with it turns "Yes" into "Yes, and this as well". So a token on the path
 * counts as far as complete sets go, and what is there beyond that counts as not there.
 *
 * Several markets under one parent need only one mint: the first trade takes one outcome of every set and leaves the others. So what went
 * into other markets is not missing from a set. `below` says of a token how much of it can have gone that way (exposure.ts).
 */
export function freeOf(path: Path, held: Held, below: Held = () => 0n): Held {
  const above = path.levels.slice(0, -1), on = (i: number) => path.levels[i + 1].parentSlot!;
  // complete sets of each level, the lowest first: one of them is as good as a token of the slot it was made from
  const sets: bigint[] = Array<bigint>(above.length + 1).fill(0n);
  for (let i = above.length - 1; i >= 0; i--) sets[i] = above[i].tokens.map((t, k) => held(t) + (k === on(i) ? sets[i + 1] : below(t))).reduce(least);
  const free = new Map<string, bigint>();
  let room = sets[0];
  above.forEach(({ tokens }, i) => {
    const token = tokens[on(i)], under = least(sets[i + 1], room);
    free.set(key(token), least(held(token), room - under));
    room = under;
  });
  return (t) => free.get(key(t)) ?? held(t);
}

/** Tokens of the levels above on the way to this market. */
export interface OnTheWay {
  level: number;
  slot: number;
  token: Address;
  amount: bigint;
}
const onTheWay = (path: Path, amount: (token: Address) => bigint): OnTheWay[] =>
  path.levels.slice(1).map((l, level) => ({ level, slot: l.parentSlot!, token: l.own, amount: amount(l.own) })).filter((x) => x.amount > DUST);
/** What is held there as a bet of its own: what freeOf() leaves out. */
export const betsAbove = (path: Path, held: Held, free: Held = freeOf(path, held)): OnTheWay[] => onTheWay(path, (t) => held(t) - free(t));
/** How many of the market's own token the wallet can have without any new money. */
const already = (path: Path, held: Held): bigint => onTheWay(path, held).reduce((a, x) => a + x.amount, 0n);

export interface Takes {
  /** what goes into the bet, in base units of the money it is paid with: what was asked for, or a speck less */
  size: bigint;
  /** the complete sets to make above the market first, and what of the wallet is used for it */
  mint: MintPlan;
  /** The root's money that leaves the wallet: what every limit and the record of the day count. Sales bring some of it back, but later, and a trade can end before them. */
  newMoney: bigint;
}
/** `held`: the wallet, or freeOf() it. */
export function takes(s: MarketSnapshot, board: Board, bet: Bet, size: bigint, held: Held): Takes {
  // in pools against the root's money the token itself is bought with it, and nothing has to be made
  const mint = board.wholePath && bet.route === "direct" ? { steps: [], amount: size, cost: size, uses: [] } : mintDown(s.path, held, size);
  return { size: mint.amount, mint, newMoney: mint.cost };
}

/**
 * What a trade puts in, in the root's money: its new money, and what it uses up of the wallet at what that is worth now. `own`: what one
 * token of the outcome above is worth, where somebody says it better than the pools. `moved`: so many times as much can the used tokens
 * have been worth when the trade was decided, for whoever looks at it again later: a plan that has begun must not end half-way
 * because the outcome above has become cheaper.
 */
export function putsIn(s: MarketSnapshot, t: Takes, { own, moved = 1 }: { own?: number; moved?: number } = {}): number {
  const amount = (x: bigint) => Number(formatUnits(x, s.root.decimals)), worth = (level: number) => (level === s.above.length - 1 ? own ?? s.unit.now : unitOf(s.above.slice(0, level + 1)).now) ?? 1;
  return amount(t.newMoney) + sum(t.mint.uses.map((u) => amount(u.amount) * Math.min(1, moved * worth(u.level))));
}

/** So much more of a token is in the wallet after a trade, or less. */
export interface Left {
  token: Address;
  amount: bigint;
}
/** What a pool that a trade has used asks for a token afterwards, in money per token. */
export interface Asks {
  token: Address;
  quote: Address;
  price: number;
}
/**
 * What a trade leaves for those after it. In the wallet: of every complete set that it makes above its market one token goes on to the level
 * below, and all others stay, and what was there already is used up. In the pools: other prices. `tokens`: so many it has in the end of each
 * outcome that it keeps; `sold`: so much its sales bring in of what these pools are against; `prices`: see pricesAfter().
 */
export function leftOf({ s, board, bet, t: { mint }, tokens, sold, prices }: { s: MarketSnapshot; board: Board; bet: Bet; t: Pick<Takes, "mint">; tokens: bigint; sold: bigint; prices: Board["prices"] }): { leaves: Left[]; asks: Asks[] } {
  const { levels } = s.path, last = levels[levels.length - 1];
  return {
    leaves: [
      ...mint.steps.flatMap((m) => m.gives.filter((token) => key(token) !== key(levels[m.level + 1].own)).map((token) => ({ token, amount: m.amount }))),
      ...mint.uses.map((u) => ({ token: u.token, amount: -u.amount })),
      ...bet.keeps.map((i) => ({ token: last.tokens[i], amount: tokens })),
      ...(bet.route === "direct" || board.wholePath || !sold ? [] : [{ token: s.own.address, amount: sold }]),
    ],
    asks: prices.flatMap((price, slot) => (price === undefined ? [] : [{ token: last.tokens[slot], quote: board.quote.address, price }])),
  };
}

/** A quoted bet in the numbers that judge() counts with. `o`: see putsIn(). */
export function fillOf(s: MarketSnapshot, board: Board, q: Quoted, t: Takes, o?: Parameters<typeof putsIn>[2]): Fill {
  const amount = (x: bigint) => Number(formatUnits(x, s.root.decimals)), size = amount(q.size), money = amount(t.newMoney), puts = putsIn(s, t, o);
  if (q.bet.route === "direct") return { size, bought: q.legs[0].fills ? amount(q.legs[0].amountOut) : undefined, spends: money, newMoney: money, puts };
  const sold = q.legs.map((l) => (l.fills ? amount(l.amountOut) : undefined));
  // a sale brings back the root's money only where the pools are against it; elsewhere it brings tokens of the market above
  return { size, sold, spends: Math.max(0, money - (board.quote === s.root ? sum(sold.map((x) => x ?? 0)) : 0)), newMoney: money, puts };
}

// ---------------------------------------------------------------- what the transactions cost

/**
 * The most that a step uses, from real transactions on all four chains (December 2026). A complete set of 3 outcomes 456,000 to
 * 569,000, of 34 4.5M, of 68 up to 10.2M; a swap 177,000 to 323,000; an approval up to 51,000; to redeem 184,000 to 314,000.
 */
const APPROVE = 51_000, SWAP = 330_000, REDEEM = 250_000;
const setsOf = (outcomes: number) => 130_000 + 150_000 * outcomes;

export interface Work {
  /** transactions, approvals included: in approve mode each is a confirmation */
  transactions: number;
  /** gas to get in, and to turn what is kept into money once the market has settled */
  gasIn: number;
  gasOut: number;
  /** what the largest single transaction uses */
  largest: number;
}
export function workOf(s: MarketSnapshot, bet: Bet, { mint }: Pick<Takes, "mint">): Work {
  const steps = [...mint.steps.map((m) => setsOf(m.gives.length)), ...(bet.route === "direct" ? [] : [setsOf(s.outcomes.length)]), ...(bet.route === "direct" ? [SWAP] : bet.sells.map(() => SWAP))];
  return { transactions: 2 * steps.length, gasIn: sum(steps) + APPROVE * steps.length, gasOut: (REDEEM + APPROVE) * s.path.levels.length, largest: Math.max(...steps) };
}
/** Dollars for one unit of gas now; undefined when nothing prices the chain's coin. */
export async function usdPerGas(client: PublicClient, chainId: MarketSnapshot["chainId"]): Promise<number | undefined> {
  const { usd } = await gasCost(client, chainId, 1_000_000n);
  return usd === undefined ? undefined : usd / 1e6;
}

/** More sales than this take so long one after the other that the prices of the last ones are not known any more. */
const MOST_SALES = 7;
export const tooManySales = ({ sells }: Pick<Bet, "sells">): string | undefined =>
  sells.length > MOST_SALES ? "This would sell " + sells.length + " outcomes one after the other, and " + MOST_SALES + " are the most in one trade: until the last one the prices would be others." : undefined;

// ---------------------------------------------------------------- which sizes are worth it

/** What the sizing has to know about the wallet and the moment. */
export interface Means {
  /** what a trade may use of the wallet: freeOf() it, or all of it */
  held: Held;
  /** the root's money that one trade may take out of the wallet: what is there, or less where a limit says so */
  cash: number;
  /** dollars for one of the root's money, and for one unit of gas */
  usd: number;
  usdPerGas: number;
  /** see sizing.ts */
  atRisk?: Trade["atRisk"];
}

/** Everything judge() needs to know about one bet, but the size. Undefined when it is no bet at all: it costs nothing or less, or as much as it can ever pay. */
export function tradeFor(s: MarketSnapshot, side: Side, bet: Bet, limits: SizingLimits, m: Means, size: bigint): Trade | undefined {
  const worth = worthOf(side.view, bet), { gasIn, gasOut } = workOf(s, bet, takes(s, side.board, bet, size, m.held));
  return worth && { bet, prices: side.board.prices, worth, fees: side.board.best.map((p) => p?.fee), unit: side.unit, limits, usd: m.usd, gasUsd: (gasIn + gasOut) * m.usdPerGas, ...(m.atRisk ? { atRisk: m.atRisk } : {}), symbol: s.root.symbol };
}

/** What one token of the outcome above is worth by these numbers. In pools against the root's money they say what the root's money is worth, which is one. */
export const ownWorth = (side: Side): number | undefined => (side.board.wholePath ? undefined : side.unit.now);

export interface Looked extends Candidate {
  side: Side;
  /** by size: what it takes, as judge() saw it */
  took: Map<number, Takes>;
  /**
   * The same quotes with something else in the wallet, for a trade that comes after another one. Where that one has made the complete sets
   * above the market, this one takes less new money and most of its gas is saved, so a size can be worth it that was not. `then`: the
   * market as that one has left it, with what the numbers mean there.
   */
  again: (now: Pick<Means, "held" | "atRisk">, then?: { s: MarketSnapshot; side: Side }) => Looked;
  /** see pricesAfter() */
  after: (size: number) => Board["prices"];
}
/** The outcomes in whose pools a bet trades, in the order of its quotes. */
export const poolsOf = (bet: Bet): number[] => (bet.route === "direct" ? [bet.outcome] : bet.sells);
type Asked = Omit<Looked, "again" | "after">;
/**
 * The price that a swap leaves in its pool. What it pays on average is the first price times the last, and the root of that, as long
 * as the pool has the same liquidity on the way. The fee is no part of a price.
 */
const priceAfter = (was: number, { average, fee, order }: Quote): number => (order.side === "buy" ? average * (1 - fee) : average / (1 - fee)) ** 2 / was;
/** By slot: what a pool that the bet trades in asks for a token afterwards, in the money of the board. `legs`: its quotes. */
export const pricesAfter = ({ prices }: Board, bet: Bet, legs: readonly Quote[]): Board["prices"] => prices.map((p, slot) => ((leg) => (p && leg?.fills ? priceAfter(p, leg) : undefined))(legs[poolsOf(bet).indexOf(slot)]));
/** What a bet is called in a sentence, and every other bet of the market differently: that is why a long list is not cut short. Two kinds of pools can hold the same one. */
export function betName(s: MarketSnapshot, board: Board, bet: Bet): string {
  const where = s.boards.length > 1 && s.boards.every((b) => b.best.some(Boolean)) ? " in the pools against " + (board.wholePath ? s.root.symbol : "the token of the outcome above") : "";
  return (bet.route === "direct" ? "buying outcome " + bet.outcome : "making sets and selling outcome" + (bet.sells.length > 1 ? "s " : " ") + bet.sells.join(", ")) + where;
}
/** A price at which the fill is far beyond every limit: for what a pool can take at all. */
const farOff = (pool: Pool, side: "buy" | "sell", { maxSlippage }: Pick<SizingLimits, "maxSlippage">): number => worstAt(pool, side, side === "buy" ? 2 * maxSlippage + pool.fee : Math.min(0.9, 2 * maxSlippage + pool.fee));
/** What the pools can take before that. */
function depthAsks(side: Side, bet: Bet, limits: SizingLimits) {
  const { best, prices } = side.board;
  return bet.route === "direct"
    // past the price that a token is expected to pay every further one loses
    ? [{ pool: best[bet.outcome]!, side: "buy" as const, worst: Math.min(farOff(best[bet.outcome]!, "buy", limits), Math.max(worthOf(side.view, bet)?.expected ?? 0, prices[bet.outcome]!)) }]
    : bet.sells.map((i) => ({ pool: best[i]!, side: "sell" as const, worst: farOff(best[i]!, "sell", limits) }));
}
/**
 * The most that one trade could put into the pools of a market, however sure somebody is of an outcome, in the root's money. A bet that
 * costs so much that not even a certain gain is enough is none: to sell an outcome at 1 cent takes a whole set for the one cent. In a market
 * that hangs on another one a token of that one counts as a whole, because the set that gives it takes as much out of the wallet. Undefined
 * where the prices leave no bet at all, such as one of 1: that says nothing about how much the pools take.
 */
export async function mostInOne(client: PublicClient, s: MarketSnapshot, limits: Pick<SizingLimits, "maxSlippage" | "minEdge">): Promise<number | undefined> {
  const enough = (cost: number | undefined) => cost !== undefined && cost > 0 && 1 - cost >= edgeFloor(cost, limits.minEdge);
  const bets = s.boards.flatMap((b) => allBets(b.prices, { wholePath: b.wholePath }).filter((bet) => enough(costAtPrices(b.prices, bet))).map((bet) => ({ sells: bet.route !== "direct", pools: poolsOf(bet).map((i) => b.best[i]!) }))), pools = [...new Set(bets.flatMap((b) => b.pools))];
  if (!bets.length) return undefined;
  const rooms = await roomFor(client, s.chainId, pools.flatMap((pool) => (["buy", "sell"] as const).map((side) => ({ pool, side, worst: side === "buy" ? Math.min(1, farOff(pool, side, limits)) : farOff(pool, side, limits) }))));
  const takes = new Map(pools.map((p, i) => [p, rooms.slice(2 * i, 2 * i + 2).map((r) => Number(formatUnits(r.amountIn, s.root.decimals)))]));
  return Math.max(...bets.map((b) => Math.min(...b.pools.map((p) => takes.get(p)![b.sells ? 1 : 0]))));
}
/** The same in dollars, within the limits that hold when nobody makes them tighter: for tooSmall() in describe.ts. */
export async function dollarsInOne(client: PublicClient, s: MarketSnapshot): Promise<number | undefined> {
  const [most, { usd }] = await Promise.all([mostInOne(client, s, DEFAULT_LIMITS), usdPerToken(client, s.chainId, s.root.address)]);
  return most === undefined ? undefined : most * usd;
}

/**
 * All bets of these pools at the sizes that could be worth it, from real quotes: for choose(). A bet that comes back without sizes says
 * why. `leaveOut` names a reason to not even ask, from what the bet would take. Sizes that are only worth it once another trade has made
 * the sets above the market are asked for too, see `again`.
 */
export async function look(client: PublicClient, s: MarketSnapshot, sides: readonly Side[], limits: SizingLimits, m: Means, o: { bets?: (side: Side) => Bet[]; leaveOut?: (work: Work, bet: Bet) => string | undefined } = {}): Promise<Looked[]> {
  const unit = (x: number) => parseUnits(sizeText(x, s.root.decimals), s.root.decimals), amount = (x: bigint) => Number(formatUnits(x, s.root.decimals));
  const has = amount(already(s.path, m.held)), root = s.path.levels[0], tokens = s.path.levels[s.path.levels.length - 1].tokens;
  /** the wallet once every set above is there: then a trade takes the least gas that it can */
  const above = new Set(s.path.levels.slice(1).map((l) => key(l.own))), made: Held = (t) => m.held(t) + (above.has(key(t)) ? unit(1e9) : 0n);
  /** so little that what is there is used up first, and enough to be more than a speck */
  const small = unit(0.001), all = sides.flatMap((side) => (o.bets ?? ((x) => allBets(x.board.prices, { wholePath: x.board.wholePath })))(side).map((bet) => {
    const trade = tradeFor(s, side, bet, limits, { ...m, held: made }, small), buysWithRoot = side.board.wholePath && bet.route === "direct", held = buysWithRoot ? 0 : has;
    const looked: Asked = { id: betName(s, side.board, bet), root: root.market, market: tokens[0], bet, quote: side.board.quote.address, sizes: [], side, took: new Map(), ...(buysWithRoot ? {} : { above: s.above.map(({ market, slot, winners }) => ({ market, slot, winners })) }) };
    const out = (why: string) => ({ looked: { ...looked, why }, held });
    // more than there is already, so that every step it can take is in it
    const work = workOf(s, bet, takes(s, side.board, bet, unit(held + 1), m.held));
    if (!trade) return out("At the pools' prices one token of it costs nothing or as much as it can ever pay, so there is nothing to bet on.");
    // a mint that uses 14.7M needs a limit of 18.4M
    if (1.25 * work.largest > Number(MAX_TX_GAS)) return out("One of its transactions would need more gas than a transaction may have: a complete set of so many outcomes cannot be made for the first time.");
    const no = tooManySales(bet) ?? o.leaveOut?.(work, bet);
    if (no) return out(no);
    const { sizes, why } = sizesToTry(trade, { funds: held + m.cash, held });
    return sizes.length ? { looked, held, trade } : out(why!);
  }));
  const open = all.flatMap((x) => ("trade" in x && x.trade ? [{ ...x, trade: x.trade }] : []));
  const asks = open.map(({ looked }) => depthAsks(looked.side, looked.bet, limits)), rooms = await roomFor(client, s.chainId, asks.flat());
  let at = 0;
  const first = open.map(({ looked, held, trade }, n) => {
    const depth = Math.min(...rooms.slice(at, (at += asks[n].length)).map((r) => amount(r.amountIn)));
    const { sizes, why } = sizesToTry(trade, { funds: held + m.cash, held, depth });
    if (!sizes.length) looked.why = why;
    return sizes;
  });
  const quotes = new Map(open.map(({ looked }) => [looked, [] as Array<{ size: number; q: Quoted }>]));
  const quote = async (wanted: number[][]): Promise<void> => {
    const list = open.flatMap(({ looked }, n) => wanted[n].map((size) => ({ looked, size, takes: takes(s, looked.side.board, looked.bet, unit(size), m.held) })));
    await Promise.all(sides.map(async (side) => {
      const mine = list.filter((x) => x.looked.side === side), q = mine.length ? await quoteBets(client, s.chainId, side.board, mine.map((x) => ({ bet: x.looked.bet, size: x.takes.size }))) : [];
      mine.forEach((x, i) => quotes.get(x.looked)!.push({ size: x.size, q: q[i] }));
    }));
  };
  const judged = (looked: Asked, now: Pick<Means, "held" | "atRisk">, { s: then, side } = { s, side: looked.side }): Looked => {
    const { bet } = looked, took = new Map<number, Takes>(), asked = quotes.get(looked) ?? [];
    const sizes = asked.map(({ size, q }) => {
      const t = takes(then, side.board, bet, unit(size), now.held);
      took.set(size, t);
      return { ...judge(tradeFor(then, side, bet, limits, { ...m, ...now }, t.size)!, fillOf(then, side.board, q, t, { own: ownWorth(side) })), size };
    });
    const after = (size: number) => pricesAfter(looked.side.board, bet, asked.find((x) => x.size === size)?.q.legs ?? []);
    return { ...looked, side, sizes, took, after, again: (...x) => judged(looked, ...x) };
  };
  await quote(first);
  // the best size can be another one when the sets are there: a size that takes only what is there has no gas for them either way
  await quote(open.map(({ looked }) => [...new Set([m.held, made].flatMap((held) => closerSizes(judged(looked, { ...m, held }).sizes)))]));
  return all.map((x) => judged(x.looked, m));
}

/** A size as it is typed into a command: no exponent, and no more digits than the token has. */
export function sizeText(x: number, decimals: number): string {
  const digits = Math.min(decimals, Math.max(0, 6 - Math.floor(Math.log10(x)))), text = x.toFixed(digits);
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/**
 * What the wallet holds already of what a bet would leave it with: such a trade adds to a position, and the same command typed twice does.
 * Invalid, or an outcome without a pool, is mostly what stayed behind when a position was closed, so it counts only where the bet is about it.
 */
export const addsTo = (s: MarketSnapshot, bet: Bet, held: Held): Array<{ slot: number; amount: bigint }> =>
  bet.keeps.filter((i) => i === bet.outcome || (i < s.outcomes.length - 1 && s.boards.some((b) => b.best[i]))).map((slot) => ({ slot, amount: held(s.path.levels[s.path.levels.length - 1].tokens[slot]) })).filter((x) => x.amount > DUST);

/** The limits for the second look right before a trade: prices move by a hair between two commands, and a size at the very edge of a limit must not fail for half a cent. */
export const again = (l: SizingLimits): SizingLimits => ({ ...l, kellyFraction: Math.min(1, 1.1 * l.kellyFraction), maxPerMarket: Math.min(1, 1.1 * l.maxPerMarket), maxPerRoot: Math.min(1, 1.1 * l.maxPerRoot), minEdge: 0.9 * l.minEdge, minGainUsd: 0.9 * l.minGainUsd });

/** What is lost when the outcomes above get as much as they can, where that is clearly more than what the sizing counted. */
export function worstText(v: Pick<Verdict, "risk" | "atWorst">, above: string, symbol: string): string | undefined {
  return v.atWorst > 1.02 * v.risk ? "If " + above + " gets everything, this can lose " + tidy(v.atWorst) + " " + symbol + "." : undefined;
}
