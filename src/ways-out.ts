/**
 * The way out of a position whose market is still open, worked out in numbers. It reads and quotes; unwind.ts sends.
 *
 * One token of each outcome, Invalid too, is a complete set, and that always goes back into what the market is made from, one for
 * one, whatever any pool says. So there are two ways out. Tokens can be sold into their pools. Or the ones that are missing are
 * bought back and the sets put together, which is the cheap way after a sale that made them cheap. Mostly a mixture brings most:
 * with every further set the missing tokens get dearer, and fewer of the others are left to sell into a falling price. That is one
 * curve with one top, so this asks the pools for a row of sizes, and then again around the best one. Below another market the outcomes
 * can have pools against the root's money too, or only those, as in an opportunity: then buying back there is a second curve.
 *
 * Pools here are thin, and an exit that waited in the queue is carried out at whatever they say then. So nothing is sold or bought
 * much worse than at the prices of the start (`maxSlippage`). What does not go within that stays in the wallet, and so does what
 * would bring less than its own fee.
 */
import { formatUnits, type PublicClient } from "viem";
import { ownWorth } from "./book.js";
import type { ChainId } from "./config.js";
import { madeFrom } from "./estimate.js";
import { DUST, type Held } from "./path.js";
import { anyPrice, quoteAll, roomFor, worstAt, type Pool, type Quote, type Room, type Side } from "./pools.js";
import type { Board, MarketSnapshot } from "./snapshot.js";

/** What `unwind` allows a price when nobody says otherwise, for what is sold and for how much worse than its quote a swap may turn out. */
export const USUAL = { maxSlippage: 0.15, slippage: 0.02 };

/** So many of each outcome as the cap of a way out; 0 when it is no such number. */
export const setsOf = (n: number): bigint => (n > 0 && n < 1e12 ? BigInt(Math.floor(n * 1e6)) * 10n ** 12n : 0n);

export interface ExitOptions {
  /** as a fraction. The last token sold brings at most so much less than its pool's price at the start. A set is worth 1, so without the missing tokens the rest of it is worth 1 less their prices, and buying them back may cost at most this share of that on top. */
  maxSlippage: number;
  /** as a fraction: how much worse than its quote a swap may turn out. Buying back is only planned with money that is there even then. */
  slippage: number;
  /** "sell": no sets are put together. "merge": nothing is sold. */
  only?: "sell" | "merge";
  /** so many tokens of each outcome go this time, and the rest of them another time */
  cap?: bigint;
  /** what a million gas costs, in the root's money; 0 when nobody knows */
  fee: number;
  /** A person confirms each transaction by itself. A way with sets that takes more of them than this is only chosen when nothing can be sold. */
  mostCalls?: number;
  /** The prices of the pools at the start, by pool. The first plan writes them in, so that later rounds are held to the same ones. */
  prices: Map<string, number>;
}

export interface Leg {
  slot: number;
  quote: Quote;
}
export interface WayOut {
  /** in this order: these are sold, these are bought back, and then so many complete sets are put together */
  sells: Leg[];
  buys: Leg[];
  sets: bigint;
  /** what of the position is still in the wallet afterwards, and why. `little`: at the best price it brings less than the fee for it. */
  stays: Array<{ slot: number; amount: bigint; why: string; little?: true }>;
  /** what all of it brings in the root's money, after the fees, with every round that is still to come; undefined where nobody puts a price on any of it */
  value?: number;
  /** how much of `value` is tokens of the markets above at their price now, whether somebody takes so many at it or not */
  above?: number;
  /** tokens of the market above that come with it and are not in `value`, because nobody puts a price on them */
  unpriced?: number;
  /** `value` counts more than these steps: their sets pay for the rest, and that comes after them */
  more?: true;
  /** the best way of the other kind: what that would bring, with how many sets */
  other?: { sets: bigint; value: number };
  /** why a better way was not taken */
  note?: string;
  /** after this there is more to do: the sets of this round pay for the next one, or a second pool takes some of the rest */
  again: boolean;
  /** nothing goes within maxSlippage, although somebody buys further down */
  tooDear: boolean;
}

/** One pool as a way for one outcome, and the most that goes through it within the limit. */
interface Way extends Room {
  slot: number;
  pool: Pool;
  side: Side;
  worst: number;
  /** it pays in the root's money, or is paid in that, although the market is made from something else */
  toRoot: boolean;
}
/** One size on the curve. */
interface Point extends Pick<WayOut, "sells" | "buys" | "sets"> {
  /** in the root's money, after the fees */
  value: number;
  fees: number;
  above: number;
  unpriced: number;
  /** how many transactions it is */
  calls: number;
  /** outcomes that would bring less than the fee */
  cheap: Set<number>;
  /** the most that buying back takes, and the least that the sales before it bring, both in what the pools for buying back are paid with */
  needs: bigint;
  funds: bigint;
}

const least = (amounts: readonly bigint[]): bigint => amounts.reduce((a, b) => (b < a ? b : a));
const most = (amounts: readonly bigint[]): bigint => amounts.reduce((a, b) => (b > a ? b : a), 0n);
const num = (x: bigint): number => Number(formatUnits(x, 18));
const share = (x: bigint, of: number): bigint => (x * BigInt(Math.round(of * 1e6))) / 1_000_000n;
const inOrder = (all: readonly bigint[]): bigint[] => [...new Set(all)].sort((a, b) => (a < b ? -1 : 1));
const between = (a: bigint, b: bigint, n: number): bigint[] => Array.from({ length: n }, (_, i) => a + ((b - a) * BigInt(i + 1)) / BigInt(n + 1));
const idOf = (p: Pool): string => (p.id ?? p.address + p.token.address).toLowerCase();
/** in millions, with the approvals: one swap, and putting sets of so many outcomes together, or cashing so many in */
const SWAP_GAS = 0.3;
export const setsGas = (outcomes: number): number => 0.17 + 0.13 * outcomes;
/** Buying back in turns, each paid by the sets of the one before: with more turns than this something is sold for the money instead. */
const TURNS = 4;

/** What to do next to leave this market. `s` was read with `leaving`, and `held` answers for every token on its path. */
export async function wayOut(client: PublicClient, chainId: ChainId, s: MarketSnapshot, held: Held, o: ExitOptions): Promise<WayOut> {
  const [own, root] = s.boards, first = await wayWith(client, chainId, s, held, o, own);
  if (!root || s.path.dead !== undefined || o.only === "sell") return first;
  const second = await wayWith(client, chainId, s, held, o, root), note = first.note ?? second.note;
  return second.buys.length && ((second.value ?? 0) > (first.value ?? 0) || (!first.sets && !first.sells.length)) ? second : { ...first, ...(note ? { note } : {}) };
}

/** The same when all that is bought back is bought in the pools of this board, and paid with what they are against. */
async function wayWith(client: PublicClient, chainId: ChainId, s: MarketSnapshot, held: Held, o: ExitOptions, from: Board): Promise<WayOut> {
  const { tokens } = s.path.levels[s.path.levels.length - 1], slots = tokens.map((_, i) => i), dead = s.path.dead !== undefined;
  const all = tokens.map((t) => (held(t) > DUST ? held(t) : 0n)), has = all.map((h) => (o.cap !== undefined && h > o.cap ? o.cap : h));
  for (const p of s.boards.flatMap((b) => b.pools.flat())) if (p.price && !o.prices.has(idOf(p))) o.prices.set(idOf(p), p.price);
  const start = (p: Pool): Pool => ({ ...p, price: o.prices.get(idOf(p)) }), priced = (p: Pool) => o.prices.has(idOf(p));

  const { fee } = o, ofOwn = ownWorth(s, held), worth = (amount: bigint): Pick<Point, "value" | "above" | "unpriced"> => {
    const { worth: w, atPrice, unpriced } = ofOwn(amount);
    return { value: w / 1e18, above: atPrice / 1e18, unpriced: num(unpriced) };
  };

  // ---- the pools, and what they take within the limits
  const byRoot = from.wholePath, buyable = from.pools.map((pools) => pools.filter(priced));
  // Nothing is above this many sets: an outcome that cannot be bought ends them. On a dead path they are worth nothing.
  const goal = dead || o.only === "sell" ? 0n : least([most(has), ...slots.filter((i) => !buyable[i].length).map((i) => has[i])]);
  const short = slots.filter((i) => has[i] < goal);
  /** what a set is worth in the money that is paid for the missing ones: 1 of what the market is made from, and in the root's money what that is worth, as far as anybody says */
  const set = byRoot && goal ? worth(goal).value / num(goal) : 1;
  /**
   * How many times its price an outcome may cost. Where it begins to be missing, the rest of a set is worth that less all that is missing
   * there, and maxSlippage of that may go on top. What is missing only for more sets than that says nothing about it.
   */
  const dearer = (slot: number): number => {
    const missing = short.filter((i) => has[i] <= has[slot]).reduce((sum, i) => sum + Math.min(...buyable[i].map((p) => start(p).price!)), 0);
    return missing < set ? 1 + (o.maxSlippage * (set - missing)) / missing : 1;
  };
  const ways: Array<Omit<Way, keyof Room>> = [
    ...(o.only === "merge" ? [] : s.boards.filter((b) => !dead || b.wholePath).flatMap((b) => slots.filter((i) => has[i]).flatMap((slot) => b.pools[slot].filter(priced).map((pool) => ({ slot, pool, side: "sell" as const, worst: dead ? anyPrice(pool, "sell") : worstAt(start(pool), "sell", Math.min(o.maxSlippage, 0.999)), toRoot: b.wholePath }))))),
    ...short.flatMap((slot) => buyable[slot].map((pool) => ({ slot, pool, side: "buy" as const, worst: Math.min(start(pool).price! * dearer(slot), 1), toRoot: byRoot }))),
  ];
  const rooms = await roomFor(client, chainId, ways), open: Way[] = ways.map((w, i) => ({ ...w, ...rooms[i] })).filter((w) => w.amountIn > 0n && w.amountOut > 0n);
  const sellers = open.filter((w) => w.side === "sell"), buyers = open.filter((w) => w.side === "buy");

  // ---- quotes, each asked for once
  const said = new Map<string, Quote>(), id = (w: Way, amount: bigint) => w.side + idOf(w.pool) + amount;
  /** what of this outcome goes into this pool when there are so many sets */
  const sold = (w: Way, sets: bigint) => least([has[w.slot] - sets, w.amountIn]);
  const ask = async (sizes: readonly bigint[]) => {
    const wanted = new Map<string, [Way, bigint]>();
    for (const n of sizes) {
      for (const w of sellers) if (sold(w, n) > DUST) wanted.set(id(w, sold(w, n)), [w, sold(w, n)]);
      for (const w of buyers) if (n > has[w.slot] && n - has[w.slot] <= w.amountOut) wanted.set(id(w, n - has[w.slot]), [w, n - has[w.slot]]);
    }
    const fresh = [...wanted].filter(([k]) => !said.has(k));
    const quotes = await quoteAll(client, chainId, fresh.map(([, [{ pool, side, worst }, amount]]) => ({ pool, side, worst, ...(side === "sell" ? { amountIn: amount } : { amountOut: amount }) })));
    fresh.forEach(([k], i) => said.set(k, quotes[i]));
  };
  const answers = (from: readonly Way[], slot: number, amount: (w: Way) => bigint) => from.filter((w) => w.slot === slot).flatMap((w) => { const quote = said.get(id(w, amount(w))); return quote?.fills ? [{ w, quote }] : []; }); // prettier-ignore

  // ---- what a size brings
  /** The most it can be worth: no token ever pays more than 1. Where nobody puts a price on it, only this can be compared with a fee. */
  const atMost = (x: Pick<Point, "value" | "unpriced">): number => x.value + x.unpriced;
  /** undefined: a pool does not have what is missing for so many sets */
  const point = (sets: bigint): Point | undefined => {
    const p: Point = { sets, sells: [], buys: [], value: 0, fees: 0, above: 0, unpriced: 0, calls: sets ? slots.length + 1 : 0, cheap: new Set(), needs: 0n, funds: 0n };
    let mine = sets, root = 0n;
    for (const slot of short.filter((i) => has[i] < sets)) {
      const [best] = answers(buyers, slot, () => sets - has[slot]).sort((a, b) => (a.quote.amountIn < b.quote.amountIn ? -1 : 1));
      if (!best) return undefined;
      p.buys.push({ slot, quote: best.quote });
      if (byRoot) root -= best.quote.amountIn;
      else mine -= best.quote.amountIn;
      p.needs += share(best.quote.amountIn, 1 + o.slippage) + 1n;
    }
    type Sale = { w: Way; quote: Quote };
    const rest = slots.filter((i) => has[i] - sets > DUST), sales = new Map<number, Sale>(), count = ({ w, quote }: Sale, sign: bigint) => void (w.toRoot ? (root += sign * quote.amountOut) : (mine += sign * quote.amountOut));
    // Each sale counts on top of what is there already: these sets may have completed all there are above, and so may a sale before it.
    // So all of them are chosen twice, and the second time each with all the others there.
    for (const slot of [...rest, ...rest]) {
      const old = sales.get(slot);
      if (old) count(old, -1n);
      const before = worth(mine), adds = ({ w, quote }: Sale) => {
        const after = worth(mine + (w.toRoot ? 0n : quote.amountOut));
        return { w, quote, value: after.value - before.value + (w.toRoot ? num(quote.amountOut) : 0), unpriced: after.unpriced - before.unpriced };
      };
      const [best] = answers(sellers, slot, (w) => sold(w, sets)).map(adds).sort((a, b) => b.value - a.value || b.unpriced - a.unpriced);
      if (!best) continue;
      // where the pool takes only a speck of it, that speck being worth nothing says nothing about the rest
      if (atMost(best) <= SWAP_GAS * fee) sales.delete(slot), sold(best.w, sets) < has[slot] - sets ? p.cheap.delete(slot) : p.cheap.add(slot);
      else p.cheap.delete(slot), sales.set(slot, best), count(best, 1n);
    }
    p.sells = [...sales].sort(([a], [b]) => a - b).map(([slot, { quote }]) => ({ slot, quote }));
    p.funds = [...sales.values()].reduce((sum, { w, quote }) => (w.toRoot === byRoot ? sum + share(quote.amountOut, 1 - o.slippage) : sum), 0n);
    p.calls += 2 * p.sells.length + p.buys.length + (p.buys.length ? 1 : 0);
    const made = worth(mine);
    p.fees = fee * ((p.sells.length + p.buys.length) * SWAP_GAS + (sets ? setsGas(slots.length) : 0));
    return Object.assign(p, { value: made.value + num(root) - p.fees, above: made.above, unpriced: made.unpriced });
  };

  // ---- the best size
  const whole = least(has), reach = least([goal, ...short.map((i) => has[i] + most(buyers.filter((w) => w.slot === i).map((w) => w.amountOut)))]);
  // a big market has many pools to ask about every size, so it is asked about fewer
  const row = Math.max(3, Math.min(12, Math.floor(400 / Math.max(1, open.length))));
  // the curve has a corner wherever one more outcome has to be bought, and where what is left of one just goes into its pool. Its top is often there
  const corners = (at: readonly bigint[]) => inOrder(at.filter((n) => n > DUST && n < reach)).slice(0, row);
  let sizes = inOrder([0n, ...(goal > 0n ? [whole / 2n, whole, ...corners(has), ...corners(sellers.map((w) => has[w.slot] - w.amountIn)), ...between(whole, reach, row), reach] : [])].filter((n) => n === 0n || n > DUST));
  /**
   * Of ways that bring the same but for a speck: for a person the one with the fewest transactions. Otherwise the one with the most
   * sets that need nothing bought, because a set brings exactly what was counted, and a pool may give less by then.
   */
  const sure = (p: Point) => (o.mostCalls !== undefined ? -p.calls : p.buys.length ? -1 : num(p.sets));
  /**
   * Those that bring the most, but for a speck. Money comes first. Where that is the same but for fees which the rest may be worth, more of
   * what nobody puts a price on is still better than less.
   */
  const top = (points: readonly Point[]): Point[] => {
    const near = (x: number) => x - Math.abs(x) / 10_000, money = near(Math.max(...points.map((p) => p.value)));
    const same = points.filter((p) => p.value + Math.max(0, Math.min(p.fees, p.unpriced)) >= money), rest = near(Math.max(...same.map((p) => p.unpriced)));
    return same.filter((p) => p.unpriced >= rest);
  };
  const best = (from: readonly bigint[], may: (p: Point) => boolean): Point | undefined => {
    const points = from.flatMap((n) => point(n) ?? []).filter((p) => (o.only !== "merge" || p.sets > 0n) && may(p));
    return top(points).sort((a, b) => sure(b) - sure(a) || b.value - a.value)[0];
  };
  const search = async (may: (p: Point) => boolean): Promise<Point | undefined> => {
    await ask(sizes);
    const first = best(sizes, may), at = sizes.findIndex((n) => n === first?.sets);
    if (!first || sizes.length < 2) return first;
    const near = [...(at > 0 ? between(sizes[at - 1], first.sets, 3) : []), ...(at < sizes.length - 1 ? between(first.sets, sizes[at + 1], 3) : [])].filter((n) => n > DUST);
    await ask(near);
    sizes = inOrder([...sizes, ...near]);
    return best(sizes, may);
  };
  const fewCalls = (p: Point) => !p.sets || o.only === "merge" || p.calls <= (o.mostCalls ?? Infinity);
  let chosen = await search(fewCalls), note: string | undefined, again = false, more = false, target = chosen?.sets ?? 0n;
  const longer = o.mostCalls === undefined ? undefined : best(sizes, () => true);
  if (longer && !fewCalls(longer) && atMost(longer) > 0 && (!chosen || !top([longer, chosen]).includes(chosen))) {
    if (!chosen?.sells.length) [chosen, target] = [longer, longer.sets];
    else note = "Putting " + num(longer.sets).toFixed(4) + " complete sets together would bring more, but your wallet would ask you " + longer.calls + " times. To do that: --merge-only";
  }

  // ---- What is bought back has to be paid before the sets bring anything.
  const cash = held(byRoot ? s.root.address : s.own.address);
  if (chosen && chosen.needs > cash + chosen.funds) {
    const full: Point = chosen, there = cash + full.funds, each = num(full.needs) / num(full.sets - whole);
    let money = num(there), left = num(full.sets - whole);
    // the sets bring tokens of the market above, and those pay for nothing where the root's money is wanted
    for (let turn = 0; !byRoot && turn < TURNS && left > 0; turn++) {
      const goes = Math.min(left, money / each);
      // the sets that need nothing bought are put together in the first of them
      money += goes * (1 - each) + (turn ? 0 : num(whole));
      left -= goes;
    }
    // the missing tokens get dearer with every one, so this share of them costs less than the same share of the money
    const now = whole + ((full.sets - whole) * there) / full.needs;
    if (left <= 0 && now > DUST) {
      await ask([now]);
      const part = point(now);
      // what the next rounds still need is not sold
      chosen = part && { ...part, sells: full.sells, cheap: full.cheap, value: full.value, fees: full.fees, above: full.above, unpriced: full.unpriced };
      more = !!chosen;
    } else {
      // as much as the money pays for now is a size of its own
      if (now > DUST) sizes = inOrder([...sizes, now]);
      chosen = await search((p) => fewCalls(p) && p.needs <= cash + p.funds);
      target = chosen?.sets ?? 0n;
      if (o.only === "merge" || byRoot) note = "Buying back all that is missing takes up to " + num(full.needs).toFixed(4) + " " + (byRoot ? s.root.symbol : madeFrom(s)) + ", and the wallet has " + num(cash).toFixed(4) + "." + (byRoot ? " With enough it would be about " + full.value.toFixed(4) + " " + s.root.symbol + " that comes back." : "");
    }
    again = !byRoot && o.cap === undefined && (more || (chosen?.sets ?? 0n) > whole);
  }
  if (chosen && atMost(chosen) <= 0) {
    if (chosen.sets) note = "Putting " + num(chosen.sets).toFixed(4) + " complete sets together would cost more than it brings.";
    [chosen, target, again] = [undefined, 0n, false];
  }

  // ---- what stays, in words
  const { sets, sells, buys, value, fees, above, unpriced } = chosen ?? { sets: 0n, sells: [], buys: [], value: 0, fees: 0, above: 0, unpriced: 0 }, cheap = (chosen ?? point(0n))?.cheap ?? new Set<number>();
  const stays = slots.flatMap((slot) => {
    const gone = sells.find((l) => l.slot === slot)?.quote.amountIn ?? 0n, amount = all[slot] - gone - least([all[slot], sets]);
    if (amount <= DUST) return [];
    const mine = sellers.filter((w) => w.slot === slot), moved = ways.some((w) => w.side === "sell" && w.slot === slot && start(w.pool).price !== w.pool.price), pct = Number((o.maxSlippage * 100).toFixed(1)) + "%";
    if (gone && mine.length > 1 && o.cap === undefined) again = true;
    const why =
      target > sets && has[slot] > sets ? (again ? "for the next round" : "for another time: buying back all that is missing takes more than the wallet has now")
      : amount <= all[slot] - has[slot] ? "over what --sets allows this time"
      : o.only === "merge" ? "nothing is sold with --merge-only"
      : cheap.has(slot) ? "selling it would cost more than it brings"
      : dead ? "what this market depends on did not happen, and nobody gives money for " + (gone ? "more of it" : "it")
      : !s.boards.some((b) => b.pools[slot].length) ? "it has no pool"
      : moved ? "its pool takes no more within " + pct + " of the price that it had at first"
      : !mine.length ? "nobody buys it within " + pct + " of its pool's price"
      : "its pool takes " + (gone ? "no more" : "nothing") + " within " + pct + " of its price";
    // no token pays more than 1; and a small step (--sets) says nothing about all of it
    const little = (cheap.has(slot) && has[slot] === all[slot]) || (!dead && atMost(worth(amount)) <= SWAP_GAS * fee);
    return [{ slot, amount, why, ...(little ? { little } : {}) }];
  }); // prettier-ignore
  let tooDear = false;
  if (!sets && !sells.length && o.only !== "merge") {
    const further = ways.filter((w) => w.side === "sell" && !cheap.has(w.slot)).map((w) => ({ pool: w.pool, side: w.side, worst: anyPrice(w.pool, "sell") }));
    tooDear = (await roomFor(client, chainId, further)).some((r) => r.amountOut > DUST);
  }
  const opposite = o.only || dead ? undefined : best(sizes, (p) => (sets ? !p.sets && p.sells.length > 0 : p.sets > 0n)), comparable = !unpriced && !opposite?.unpriced;
  return { sells, buys, sets, stays, again, tooDear, ...(unpriced && !(value + fees) ? {} : { value }), ...(above > 0 ? { above } : {}), ...(unpriced ? { unpriced } : {}), ...(more && chosen ? { more } : {}), ...(opposite && comparable ? { other: { sets: opposite.sets, value: opposite.value } } : {}), ...(note ? { note } : {}) };
}
