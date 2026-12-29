/**
 * What trading in a market costs beyond its prices, and where the money of a market is when it is not in the market itself: the
 * parts of `npm run market` that need quotes or other markets. Lines for people and AIs; nothing here is sent or judged.
 */
import { parseUnits, type PublicClient } from "viem";
import { outcomeName } from "./describe.js";
import { madeFrom } from "./estimate.js";
import { fmtAmount } from "./futarchy.js";
import type { Found } from "./groups.js";
import { marketLink } from "./market-ref.js";
import { quoted } from "./names.js";
import { noPrice } from "./pools.js";
import type { Board, MarketSnapshot } from "./snapshot.js";
import { completeSetArb, quoteBets, routeQuote } from "./trade.js";
import { betOf, costAtPrices, type Bet } from "./view.js";
import { count } from "./words.js";

/** A set turned into one outcome takes a sale of every other one, each a transaction of its own; above this many pools nobody does that. */
const MOST_POOLS = 8;
const cost = (x: number): string => (x >= 0.001 ? x.toFixed(4) : x.toPrecision(2));

/** What pools on this board are paid in: the money itself, or a token of the market above. */
const paidIn = (s: MarketSnapshot, b: Board): string => (b.wholePath ? b.quote.symbol : madeFrom(s));

/** What one token of each outcome costs on average when so much is spent on it, for every pool with money in it on this board. */
export async function depthLines(client: PublicClient, s: MarketSnapshot, b: Board, sizes: readonly number[]): Promise<string[]> {
  const real = s.outcomes.slice(0, -1).map((_, i) => i), pooled = b.best.filter(Boolean).length, bare = real.filter((i) => !b.best[i]);
  if (!pooled) return [];
  // an outcome without a pool is had by selling all others, but only if it is the only one: with two of them both are kept
  const setsToo = !b.wholePath && pooled <= MOST_POOLS, rows = s.outcomes.flatMap((_, i) => (b.best[i] || (setsToo && bare.length === 1 && bare[0] === i) ? [i] : []));
  const asks: Array<{ slot: number; spend: number; bet: Bet; size: bigint }> = [];
  for (const slot of rows) for (const route of ["direct", "split"] as const) {
    const bet = route === "direct" || (setsToo && real.includes(slot)) ? betOf(route, slot, b.prices) : undefined, each = bet && costAtPrices(b.prices, bet);
    // for the same money, so that the two can be compared: as many sets as it pays for at the pools' prices
    if (each! > 0) for (const spend of sizes) asks.push({ slot, spend, bet: bet!, size: parseUnits((route === "direct" ? spend : spend / each!).toFixed(6), b.quote.decimals) });
  } // prettier-ignore
  const got = (await quoteBets(client, s.chainId, b, asks)).map((q) => routeQuote(s, b, q));
  const cell = (slot: number, spend: number): string => {
    const all = got.filter((q, n) => asks[n].slot === slot && asks[n].spend === spend && q.tokensOut > 0n && q.avgPrice > 0), best = all.reduce<(typeof all)[number] | undefined>((a, q) => (a && a.avgPrice <= q.avgPrice ? a : q), undefined);
    return best ? cost(best.avgPrice) + (best.kind === "split" ? "*" : " ") : "- ";
  };
  const names = rows.map((i) => outcomeName(s, i, 48)), cells = rows.map((i) => sizes.map((x) => cell(i, x))), wide = Math.max(7, ...names.map((n) => n.length)), w = Math.max(8, ...cells.flat().map((c) => c.length)) + 1, all = cells.flat();
  return [
    "DEPTH    What one token costs on average, fees included, when so much is spent on it, in " + paidIn(s, b) + (b.wholePath ? ", in the pools against " + b.quote.symbol + " itself" : "") + ":",
    "   #  " + "outcome".padEnd(wide) + "  price   " + sizes.map((x) => String(x).padStart(w - 1) + " ").join(""),
    ...rows.map((i, k) => "  " + String(i).padStart(2) + "  " + names[k].padEnd(wide) + "  " + (b.prices[i] !== undefined ? cost(b.prices[i]!) : noPrice(b.pools[i])).padEnd(8) + cells[k].map((c) => c.padStart(w)).join("")),
    ...(all.some((c) => c.endsWith("*")) ? ["  * cheaper than in its own pool, or the only way: make complete sets and sell the other outcomes (--route split). Until those are sold that takes 1 for each token, and what has no pool is kept too."] : []),
    ...(all.includes("- ") ? ["  - its pool cannot give that much."] : []),
  ].map((l) => l.trimEnd());
}

/** The one gain that needs no opinion, if it is there: a set of every outcome against what the pools ask and give for its parts. */
export async function setLines(client: PublicClient, s: MarketSnapshot, b: Board, sets = 10): Promise<string[]> {
  const pools = b.best.filter(Boolean).length, money = paidIn(s, b);
  if (b.wholePath || pools < 2) return [];
  const { sellAll, buyAll } = await completeSetArb(client, s.chainId, b, sets), all = pools === s.outcomes.length;
  const says = (x: number | undefined, not: string) => (x === undefined ? not : (x >= 0 ? "+" : "-") + fmtAmount(Math.abs(x), 4) + " " + money);
  return [
    "SETS     One token of every outcome together is made from exactly 1 and pays back exactly 1, in " + money + ". With " + sets + " of them now, before the network's fees:",
    "         make them and sell " + (all ? "every outcome" : "each outcome that has a pool") + ", " + count(pools, "sale") + ": " + says(sellAll, "not possible, a pool cannot take that many"),
    "         buy every outcome and put them together, " + count(s.outcomes.length, "purchase") + ": " + (all ? says(buyAll, "not possible, a pool cannot give that many") : "not possible, " + count(s.outcomes.length - pools, "outcome") + " cannot be bought"),
  ];
}

/** So many markets are named: nobody reads a hundred lines here, and `npm run group` has all of them in one table. */
const NAMED = 12;

/** The other markets that belong to this one, and the ones that are traded in its place. Nothing for a market that stands by itself. */
export function groupLines(s: Pick<MarketSnapshot, "chainId" | "market">, { group, markets, left }: Found): string[] {
  if (!group) return [];
  const others = markets.filter((p) => p.levels[p.levels.length - 1].market.toLowerCase() !== s.market.toLowerCase()), parts = group.id.startsWith("opportunity:");
  const more = left ? " " + count(left, "more market") + (left === 1 ? " belongs" : " belong") + " to it that nothing can be opened in now." : "", first = others.slice(0, NAMED);
  const rows = first.flatMap((p) => {
    const me = p.levels[p.levels.length - 1], above = p.levels[p.levels.length - 2];
    const link = marketLink(s.chainId, me.market, "market");
    return parts ? ["         " + link + "   (" + count(me.outcomes.length - 1, "answer") + ")"] : ["  " + (above ? "for " + outcomeName(above, me.parentSlot!, 60) + ": " : "") + quoted(me.name, 120), "    " + link];
  });
  return [
    (parts ? "PARTS    This question is spread over several markets, each with a part of the options. " + (others.length === 1 ? "The other one" : "The others") : "MARKETS  Nobody trades this market itself. " + (others.length === 1 ? "The one that depends on its answer and is traded" : others.length + " that depend on its answer are traded" + (others.length > NAMED ? ", the first " + NAMED + " of them" : ""))) + ":" + more,
    ...rows,
    ...(markets.length > 1 ? ["  npm run group -- " + s.market + " --chain " + s.chainId + " shows all of them in one table, and finds the trades over all of them that are worth making with your numbers."] : []),
  ];
}
