/**
 * What it costs to get into an ordinary market, from real quotes: the routes of view.ts, each for an exact size.
 *
 * Two things about Seer make a price a bad guide, and both are handled here:
 *
 *  - Prices come from one thin pool per outcome. The price is what the last trade left behind, not what the next one gets. Every
 *    number below that matters is a QUOTE for the actual size, never the price.
 *
 *  - A complete set (one of every outcome) can always be made from one unit of what the market is made from, and turned back into
 *    it. So there are two ways into an outcome: buy its token in its own pool, or make sets and sell the outcomes you do not want.
 *    When a pool is thin on the side you need but its siblings are deep, the second one is far cheaper.
 */
import { formatUnits, isAddressEqual, parseUnits, zeroAddress, type Address, type PublicClient } from "viem";
import { SEER_ADDRESSES, type ChainId } from "./config.js";
import { outcomeName } from "./describe.js";
import { anyPrice, quoteAll, WHY, type Order, type Pool, type Quote, type Side } from "./pools.js";
import type { Board, MarketSnapshot } from "./snapshot.js";
import { costAtPrices, type Bet, type Route } from "./view.js";

// ---------------------------------------------------------------- quotes

/** A bet at one size, with what each of its swaps gives now. */
export interface Quoted {
  bet: Bet;
  /** direct: what is paid with. split and fade: complete sets. Both in base units of the board's money. */
  size: bigint;
  /** direct: the one purchase. split and fade: one sale for each of `bet.sells`, in that order. One that does not fill says why. */
  legs: Quote[];
}

/**
 * Quotes for all of these in as few requests as possible: a sale that several of them need is asked for once. A bet needs a pool
 * with money in it on this board for every swap: betOf() with the board's prices sees to that.
 */
export async function quoteBets(client: PublicClient, chainId: ChainId, board: Board, asks: ReadonlyArray<{ bet: Bet; size: bigint }>): Promise<Quoted[]> {
  const orders = new Map<string, Order>();
  const legs = asks.map(({ bet, size }) =>
    (bet.route === "direct" ? [bet.outcome] : bet.sells).map((i) => {
      const pool = board.best[i], side: Side = bet.route === "direct" ? "buy" : "sell", id = [side, i, size].join();
      if (!pool) throw new Error("outcome " + i + " has no pool to trade in");
      // the limit is wide on purpose: what a size costs is shown and judged as a whole
      orders.set(id, { pool, side, amountIn: size, worst: anyPrice(pool, side) });
      return id;
    }),
  );
  const got = await quoteAll(client, chainId, [...orders.values()]), by = new Map([...orders.keys()].map((id, n) => [id, got[n]]));
  return asks.map((a, n) => ({ bet: a.bet, size: a.size, legs: legs[n].map((id) => by.get(id)!) }));
}

export interface RouteQuote {
  kind: Route;
  /** the outcome we are long; for `fade` it is the outcome being SOLD SHORT */
  targetIndex: number;
  /** what we end up holding, the same amount of each: for `split` and `fade` also what has no pool, typically Invalid */
  retained: number[];
  /** what it costs in the end, in base units of the board's money */
  collateralIn: bigint;
  /** tokens held of EACH retained outcome, in base units. 0 when one of the swaps cannot be filled: then this is not the trade that was meant. */
  tokensOut: bigint;
  /** collateralIn / tokensOut: what we really pay per token, slippage and fees included */
  avgPrice: number;
  /** the same at the pools' prices */
  spotPrice: number;
  /** avgPrice / spotPrice - 1 */
  slippage: number;
  /** what kept a swap from being filled */
  failed: string[];
}

/** What a quoted bet costs and brings. */
export function routeQuote(snap: MarketSnapshot, board: Board, { bet, size, legs }: Quoted): RouteQuote {
  const spotPrice = costAtPrices(board.prices, bet) ?? 0, common = { kind: bet.route, targetIndex: bet.outcome, retained: bet.keeps, spotPrice };
  const failed = legs.flatMap((q, n) => (q.fills ? [] : [outcomeName(snap, bet.route === "direct" ? bet.outcome : bet.sells[n]) + ": " + WHY[q.why ?? "size"]]));
  if (failed.length) return { ...common, collateralIn: size, tokensOut: 0n, avgPrice: Infinity, slippage: Infinity, failed };
  const direct = bet.route === "direct", tokensOut = direct ? legs[0].amountOut : size, net = direct ? size : size - legs.reduce((a, q) => a + q.amountOut, 0n);
  // selling the rest returned more than the sets cost: that is a gain without a bet, not a trade with a price
  if (net <= 0n) return { ...common, collateralIn: 0n, tokensOut, avgPrice: 0, slippage: -1, failed };
  // an outcome token counts like the money it was made from, in 6 decimals where that has 6
  const avgPrice = Number(net) / Number(tokensOut);
  return { ...common, collateralIn: net, tokensOut, avgPrice, slippage: spotPrice > 0 ? avgPrice / spotPrice - 1 : Infinity, failed };
}

// ---------------------------------------------------------------- complete-set arbitrage

/**
 * The gain that needs no forecast, if it is there. A complete set costs exactly 1 to make and always turns back into exactly 1, so
 * whenever the pools price it away from 1 there is a trade that does not care who wins:
 *   sum of buy prices  < 1  -> buy one of each, merge, keep the difference
 *   sum of sell prices > 1  -> make sets, sell every leg, keep the difference
 * In the money of `board`, for `size` sets. Undefined where a pool is missing or cannot fill it. On a board with the whole path in
 * its prices a set costs what the token above costs, not 1, so this says nothing there.
 */
export async function completeSetArb(client: PublicClient, chainId: ChainId, board: Board, size: number): Promise<{ buyAll?: number; sellAll?: number }> {
  const amount = parseUnits(String(size), board.quote.decimals), pools = board.best.filter((p): p is Pool => !!p);
  if (!pools.length || board.wholePath) return {};
  const quotes = await quoteAll(client, chainId, pools.flatMap((pool): Order[] => [{ pool, side: "buy", amountOut: amount, worst: anyPrice(pool, "buy") }, { pool, side: "sell", amountIn: amount, worst: anyPrice(pool, "sell") }]));
  const all = (side: Side) => {
    const legs = quotes.filter((q) => q.order.side === side);
    return legs.every((q) => q.fills) ? Number(formatUnits(legs.reduce((a, q) => a + (side === "buy" ? q.amountIn : q.amountOut), 0n), board.quote.decimals)) : undefined;
  };
  // selling leaves the outcomes without a pool in the wallet; buying cannot do without them
  const cost = pools.length === board.best.length ? all("buy") : undefined, proceeds = all("sell");
  return { ...(cost === undefined ? {} : { buyAll: size - cost }), ...(proceeds === undefined ? {} : { sellAll: proceeds - size }) };
}

/** Seer Router address for the chain, used for split/merge/redeem. */
export function seerRouter(chainId: ChainId): Address {
  const r = SEER_ADDRESSES[chainId].Router;
  if (!r || isAddressEqual(r, zeroAddress)) throw new Error("no Seer Router configured for chain " + chainId);
  return r;
}
