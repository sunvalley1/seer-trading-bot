/**
 * What a wallet holds in Seer's markets, and what all of it would bring if it were closed now.
 *
 * Quoted for the whole amount, never counted at the pool's price: on pools this thin the two are far apart. It goes the way one
 * leaves, from the lowest level up. A settled market pays what its answer says. In an open one complete sets go back into the token
 * they were made from, and the rest is sold. What comes of that is, for a market that hangs on another one, a token of the market
 * above, and there the same begins again. So a parent token that completes a set above counts in full although nobody buys it, and
 * the sum comes out in the money it all began with.
 *
 * A position is tokens, not a market. 534 markets share theirs with a twin (counted on 2026-12-24), and a token can belong to two
 * markets that hang on each other the other way round. Each token is counted once, in the first of them.
 */
import type { Address, PublicClient } from "viem";
import type { ChainId } from "./config.js";
import { readApart } from "./many.js";
import { DUST, pathOf, readStandings, type Held, type Standing } from "./path.js";
import { anyPrice, quoteAll, roomFor, type Order } from "./pools.js";
import { readProposals } from "./proposal.js";
import { unitOf } from "./sizing.js";
import { readHoldings, readSnapshots, type Coin, type MarketSnapshot, type ProposalSnapshot } from "./snapshot.js";

/** One outcome of a position. All amounts are in base units. */
export interface Row {
  slot: number;
  /** in the wallet */
  held: bigint;
  /** what closing the positions below this one brings of it */
  fromBelow: bigint;
  /** what of both is not in a complete set: it is sold, or cashed in where the market is settled */
  rest: bigint;
  /** how much of the rest that works for: all, or in a pool that is too small only a part */
  goes: bigint;
  /** what that brings, and of what */
  brings: bigint;
  into: Coin;
  /** why nothing of it goes, or not all */
  why?: string;
}

export interface Position {
  s: MarketSnapshot;
  /** others of the markets asked for that have the same tokens: this very position, so it is not counted there again */
  twins: Address[];
  /** only the outcomes of which there is something */
  rows: Row[];
  /** complete sets: each goes back into one token of what the market is made from (`s.own`) */
  sets: bigint;
  /** What closing it brings: of `s.own`, with which the market above goes on, and straight of the root's money. For a market that hangs on nothing all of it is in `ofRoot`. */
  ofOwn: bigint;
  ofRoot: bigint;
  /** how many tokens are left because nobody buys them now. They count for nothing here, and pay when their outcome does. */
  stuck: bigint;
}

export interface Book {
  account: Address;
  /** the lowest level first, because what comes out of it counts in the one above */
  positions: Position[];
  /** proposals of which the wallet holds something. They come out in two kinds of money: see describeFutarchyBook(). */
  proposals: ProposalSnapshot[];
  /** what all positions together bring, by the root's money: a Circles market is made from another one than the rest of Gnosis */
  totals: Array<{ coin: Coin; brings: bigint }>;
  /** markets that are not Seer's or make no sense, so that nothing of them is counted here */
  unread: Array<{ market: Address; why: string }>;
}

const key = (a: Address) => a.toLowerCase();
const last = <T>(list: readonly T[]): T => list[list.length - 1];
const least = (amounts: readonly bigint[]): bigint => amounts.reduce((a, b) => (b < a ? b : a));
/** A token made of money with 6 decimals counts in 6 too, and there no speck is too small to be something. */
const something = (amount: bigint, decimals: number) => amount > (decimals === 18 ? DUST : 0n);
const tokensOfAll = (p: ProposalSnapshot) => p.levels.flatMap((l) => [...l.assetTokens.map((t) => [t, p.asset.decimals] as const), ...l.moneyTokens.map((t) => [t, p.money.decimals] as const)]);

/**
 * What this wallet holds of these markets and of everything above them. Markets in which it holds nothing are not in the answer.
 * Throws when the chain could not be asked: an empty wallet and no answer must never look the same.
 */
export async function readBook(client: PublicClient, chainId: ChainId, account: Address, markets: readonly Address[]): Promise<Book> {
  const book: Book = { account, positions: [], proposals: [], totals: [], unread: [] };
  const asked = [...new Map(markets.map((m) => [key(m), m])).values()];
  const fine = <T>(all: Array<T | Error>, of: readonly Address[]): T[] => all.flatMap((x, i) => (x instanceof Error ? (book.unread.push({ market: of[i], why: x.message }), []) : [x]));
  // first only where something is held, because most markets of a list hold nothing and their pools need not be read
  const standings = fine(await readApart(asked, (some) => readStandings(client, chainId, some)), asked), me = (s: Standing) => last(s.levels);
  const isProposal = (s: Standing) => me(s).kind === "futarchy", offers = standings.filter(isProposal);
  const paths = standings.filter((s) => !isProposal(s)).map(pathOf);
  const proposals = fine(await readApart(offers, (some) => readProposals(client, chainId, some)), offers.map((s) => me(s).market));
  const { held } = await readHoldings(client, chainId, account, [...paths.flatMap((p) => p.levels.flatMap((l) => l.tokens)), ...proposals.flatMap((p) => p.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens]))]);
  const wanted = [
    // what comes out of a market goes into the one above it, so those are needed too
    ...paths.flatMap((p) => p.levels.filter((_, i) => p.levels.slice(i).some((l) => l.tokens.some((t) => held(t) > DUST))).map((l) => l.market)),
    ...proposals.filter((p) => p.levels.some((l) => [...l.assetTokens, ...l.moneyTokens].some((t) => held(t) > 0n))).map((p) => p.proposal),
  ];
  const having = [...new Map(wanted.map((m) => [key(m), m])).values()];
  const same = (a: MarketSnapshot, b: MarketSnapshot) => tokensAsOne(a) === tokensAsOne(b);
  for (const s of fine(await readSnapshots(client, chainId, having, { account, leaving: true }), having)) {
    if (s.kind === "futarchy") {
      if (tokensOfAll(s).some(([t, decimals]) => something(s.wallet!.held(t), decimals))) book.proposals.push(s);
      continue;
    }
    const twin = book.positions.find((p) => same(p.s, s));
    if (twin) twin.twins.push(s.market);
    else book.positions.push({ s, twins: [], rows: [], sets: 0n, ofOwn: 0n, ofRoot: 0n, stuck: 0n });
  }
  book.positions.sort((a, b) => b.s.path.levels.length - a.s.path.levels.length);
  book.totals = await close(client, chainId, book.positions);
  // one of which nothing is held, and into which nothing came from below either
  book.positions = book.positions.filter((p) => p.rows.length);
  return book;
}
const tokensAsOne = (s: MarketSnapshot) => last(s.path.levels).tokens.map(key).sort().join();

/**
 * Says what so many more of a market's own token are worth to somebody who has `have` of every token, in the root's money. As far as
 * they complete sets in the market above, these go back one for one into what that one is made from, and so on up to the money. The rest
 * counts at its price, and where the market above is settled each pays what its answer says. A negative amount is one that goes away.
 * `unpriced` is how many of them nobody puts a price on: they are not in the worth. `atPrice` is the part of the worth that is only a
 * price, whether somebody takes so many at it or not.
 */
export function ownWorth({ path, above }: Pick<MarketSnapshot, "path" | "above">, have: Held): (amount: bigint) => { worth: number; atPrice: number; unpriced: bigint } {
  if (path.dead !== undefined) return () => ({ worth: 0, atPrice: 0, unpriced: 0n });
  /** For the market of this level, when `there` of its own token come out of what is held in it already. */
  const at = (level: number, there: bigint): ReturnType<typeof ownWorth> => {
    if (!level) return (amount) => ({ worth: Number(amount), atPrice: 0, unpriced: 0n });
    const { own, parentSlot } = path.levels[level], { tokens, payouts } = path.levels[level - 1], mine = have(own) + there;
    const others = tokens.map((t, slot) => ({ slot, held: have(t) })).filter((x) => x.slot !== parentSlot), all = payouts?.reduce((a, b) => a + b, 0n);
    if (all) {
      const pays = payouts![parentSlot!], further = at(level - 1, others.reduce((sum, x) => sum + x.held * payouts![x.slot], mine * pays) / all);
      return (amount) => {
        const { worth, atPrice, unpriced } = further((amount * pays) / all);
        return { worth, atPrice, unpriced: unpriced && (unpriced * all) / pays };
      };
    }
    const most = least(others.map((x) => x.held)), inSets = (x: bigint) => (x < most ? x : most), further = at(level - 1, inSets(mine));
    const price = unitOf(above.slice(0, level)).now ?? above[level - 1].atRoot;
    return (amount) => {
      const joins = inSets(mine + amount) - inSets(mine), rest = amount - joins, sets = further(joins), atPrice = Number(rest) * (price ?? 0);
      return { worth: sets.worth + atPrice, atPrice: sets.atPrice + atPrice, unpriced: sets.unpriced + (price === undefined ? rest : 0n) };
    };
  };
  return at(path.levels.length - 1, 0n);
}

/** Works out what closing these positions brings, and writes it into them. */
async function close(client: PublicClient, chainId: ChainId, positions: Position[]): Promise<Book["totals"]> {
  const totals: Book["totals"] = [];
  /** by token: what is still in the wallet, and what came from below */
  const wallet = new Map<string, bigint>(), arrived = new Map<string, bigint>();
  const of = (m: Map<string, bigint>, t: Address) => m.get(key(t)) ?? 0n, have = (t: Address) => of(wallet, t) + of(arrived, t);
  for (const { s } of positions) for (const t of last(s.path.levels).tokens) wallet.set(key(t), s.wallet!.held(t) > DUST ? s.wallet!.held(t) : 0n);
  const gain = (p: Position, into: Coin, amount: bigint) => {
    if (!amount) return;
    if (key(into.address) !== key(p.s.root.address)) {
      p.ofOwn += amount;
      return void arrived.set(key(into.address), of(arrived, into.address) + amount);
    }
    p.ofRoot += amount;
    const sum = totals.find((t) => key(t.coin.address) === key(into.address));
    if (sum) sum.brings += amount;
    else totals.push({ coin: into, brings: amount });
  };

  for (let depth = positions[0]?.s.path.levels.length ?? 0; depth > 0; depth--) {
    const sales: Array<{ p: Position; row: Row; orders: Order[] }> = [];
    for (const p of positions.filter((x) => x.s.path.levels.length === depth)) {
      const { path, own, boards } = p.s, me = last(path.levels), dead = path.dead !== undefined, whole = me.payouts?.reduce((a, b) => a + b, 0n);
      const has = me.tokens.map((t) => ({ held: of(wallet, t), fromBelow: of(arrived, t) }));
      for (const t of me.tokens) [wallet, arrived].forEach((m) => m.set(key(t), 0n));
      const sets = dead || whole ? 0n : least(has.map((h) => h.held + h.fromBelow));
      p.sets = sets > DUST ? sets : 0n;
      gain(p, own, p.sets);
      has.forEach((h, slot) => {
        const all = h.held + h.fromBelow, rest = all - p.sets > DUST ? all - p.sets : 0n;
        if (!all) return;
        const row: Row = { slot, ...h, rest, goes: 0n, brings: 0n, into: own };
        p.rows.push(row);
        if (!rest) return;
        if (whole) {
          Object.assign(row, { goes: rest, brings: dead ? 0n : (rest * me.payouts![slot]) / whole });
          if (!row.brings) row.why = dead ? "what this market depends on did not happen" : "the answer pays it nothing";
          return gain(p, own, row.brings);
        }
        // on a dead path the market's own token is worth nothing, but somebody may still pay the root's money for this one
        const pools = boards.filter((b) => !dead || b.wholePath).flatMap((b) => b.pools[slot]);
        if (!pools.length) row.why = dead ? "what this market depends on did not happen" : "it has no pool";
        sales.push({ p, row, orders: pools.map((pool) => ({ pool, side: "sell", amountIn: rest, worst: anyPrice(pool, "sell") })) });
      });
    }
    const quotes = await quoteAll(client, chainId, sales.flatMap((x) => x.orders));
    let at = 0;
    const offers = sales.map((x) => ({ ...x, quotes: quotes.slice(at, (at += x.orders.length)).filter((q) => q.fills).map((q) => ({ pool: q.order.pool, amountIn: q.amountIn, amountOut: q.amountOut })) }));
    // no pool takes all of it: then as much as goes
    const big = offers.filter((x) => !x.quotes.length && x.orders.length), rooms = await roomFor(client, chainId, big.flatMap((x) => x.orders));
    at = 0;
    for (const x of big) for (const { pool } of x.orders) {
      const { amountIn, amountOut } = rooms[at++];
      if (amountOut > 0n) x.quotes.push({ pool, amountIn: amountIn < x.row.rest ? amountIn : x.row.rest, amountOut });
      else x.row.why = "its pool is empty";
    }
    for (const { p, row, quotes: q } of offers) {
      const own = ownWorth(p.s, have), inRoot = (o: (typeof q)[number]) => key(o.pool.quote.address) === key(p.s.root.address), value = (o: (typeof q)[number]) => (inRoot(o) ? Number(o.amountOut) : own(o.amountOut).worth);
      const [best] = [...q].sort((a, b) => value(b) - value(a) || Number(b.amountOut - a.amountOut));
      if (best) {
        Object.assign(row, { goes: best.amountIn, brings: best.amountOut, into: inRoot(best) ? p.s.root : p.s.own });
        if (best.amountIn < row.rest) row.why = "its pool does not take more";
        else delete row.why;
        gain(p, row.into, row.brings);
      }
      if (p.s.path.dead === undefined) p.stuck += row.rest - row.goes;
    }
  }
  return totals;
}
