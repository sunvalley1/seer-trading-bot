/**
 * Every pool an outcome token trades in, what a trade in it really gives, and the transaction for it.
 *
 * An outcome can have several pools: one per fee tier, a Uniswap v4 pool with Seer's hook, and in a conditional market one
 * against the parent's outcome token and another against the chain's collateral. Those last two prices mean different things
 * (the chance given the condition, and the chance of the whole path), so a pool always says what it is quoted in, and nothing
 * here compares or mixes prices in two tokens.
 *
 * No trade goes further into a pool than the price its maker accepts. Pools here are thin: 500 sDAI sent into one on Ethereum
 * without a price limit bought 4.41 tokens. So every order names its worst price, the quote is made with that limit, the
 * swap carries the same one, and a size the pool cannot fill is "does not fill", never a part of it shown as the whole.
 */
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, isAddress, isAddressEqual, keccak256, zeroAddress, type Abi, type Address, type Hex, type PublicClient } from "viem";
import type { ChainId } from "./config.js";
import {
  algebraFactoryLookupAbi, algebraPoolStateAbi, algebraQuoterAbi, algebraRouterAbi, erc20FullAbi, getDex, quoterV2Abi, routerExtrasAbi, swapDeadline, swapRouter02Abi,
  univ3FactoryAbi, univ3PoolAbi, univ3RouterAbi, V4_POOL, v4QuoterAbi, v4RouterAbi, v4StateAbi,
} from "./dex.js";
import { readMany, type Call } from "./many.js";
import type { ContractCall } from "./tx.js";

export type Venue = "swapr" | "univ3" | "univ4";
export type Side = "buy" | "sell";

export interface Token {
  address: Address;
  /** What its amounts count in. Only the caller knows: a futarchy token made of USDC says 18 and counts in 6. */
  decimals: number;
}

export interface Pool {
  venue: Venue;
  /** the pool's contract; for v4 the PoolManager, which holds the money of all v4 pools together */
  address: Address;
  /** v4 only: the pool's id */
  id?: Hex;
  /** the outcome token */
  token: Token;
  /** what it is priced and paid in */
  quote: Token;
  /** as a fraction. On Swapr it is what the quoter charged a moment ago: the pool's own fee field is not the next swap's fee. */
  fee: number;
  /** quote token per outcome token, before the fee; undefined when the pool was never given a price */
  price?: number;
  sqrtPriceX96: bigint;
  /** at the current price */
  liquidity: bigint;
  /**
   * There is liquidity at the current price, so the price is the market's. In a pool that is not live it is only the last one
   * it had. Such a pool can still take a trade in one direction (one on Gnosis had 598 sDAI waiting 9% below its price), so
   * for a way out ask quoteAll() or roomFor(), not this.
   */
  live: boolean;
  /** what the pool holds of both, in base units; unknown for v4 */
  tokenBalance?: bigint;
  quoteBalance?: bigint;
}

/** One outcome token and everything it may be pooled against, the preferred one first. */
export interface Wanted {
  token: Token;
  quotes: readonly Token[];
}

export interface Order {
  pool: Pool;
  side: Side;
  /** exactly one of the two, in base units: what goes in, or what must come out */
  amountIn?: bigint;
  amountOut?: bigint;
  /**
   * Quote token per outcome token, the fee included: the most the last token bought may cost, or the least the last one sold must
   * bring. On v4, which knows no price limit, the average of the trade is held to it.
   */
  worst: number;
}

export interface Quote {
  order: Order;
  /** false: the pool does not fill this size within the limit. The amounts are then 0. */
  fills: boolean;
  why?: Why;
  amountIn: bigint;
  amountOut: bigint;
  /** the fee this very swap pays, as a fraction */
  fee: number;
  /** quote token per outcome token over the whole trade, the fee included */
  average: number;
  /** the pool's own price at which the swap stops; 0 on v4, whose router knows no such limit */
  limitX96: bigint;
}

export type Why = "empty" | "nothing" | "price" | "size";
export const WHY: Record<Why, string> = {
  empty: "the pool is empty",
  nothing: "the pool has none left to give",
  price: "the pool's price is already past the limit",
  size: "the pool cannot fill this size within the limit",
};

/** Getters in one request. */
const READS = 400;
/** Quotes in one request: each runs a whole swap. One on v4 that the pool cannot fill walks to the end of the scale. */
const QUOTES = 40;
const V4_QUOTES = 4;
/** More than any pool holds, and small enough for v4's 128 bits. */
const EVERYTHING = 1n << 120n;
/** How much Swapr's fee may rise between choosing a size and trading it. Without a single trade it moves by up to 12 millionths in 26 seconds. */
const DRIFT = 50e-6;
const Q96 = 2 ** 96;
/** The ends of the price scale (TickMath); a limit must lie between them. */
const MIN_SQRT = 4295128739n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970342n;

const lower = (a: Address, b: Address) => a.toLowerCase() < b.toLowerCase();
const units = (amount: bigint, t: Token) => Number(amount) / 10 ** t.decimals;
type Pair = Pick<Pool, "token" | "quote">;

/** A pool's own price is token1 per token0 in base units. */
export function priceOf(sqrtPriceX96: bigint, p: Pair): number {
  const raw = (Number(sqrtPriceX96) / Q96) ** 2;
  return (lower(p.token.address, p.quote.address) ? raw : 1 / raw) * 10 ** (p.token.decimals - p.quote.decimals);
}

function sqrtOf(price: number, p: Pair): bigint {
  const raw = price * 10 ** (p.quote.decimals - p.token.decimals);
  const s = Math.sqrt(lower(p.token.address, p.quote.address) ? raw : 1 / raw) * Q96;
  if (!(s > Number(MIN_SQRT))) return MIN_SQRT + 1n;
  return s < Number(MAX_SQRT) ? BigInt(Math.round(s)) : MAX_SQRT - 1n;
}

/** The pool's price where a swap must stop for its last token to still be within `worst`. The pool's price leaves the fee out. */
export const limitX96 = (p: Pair, side: Side, worst: number, fee: number): bigint => sqrtOf(side === "buy" ? worst * (1 - fee) : worst / (1 - fee), p);

/** The price `slippage` (0.05 = 5%) worse than the pool's own, for `worst` in an order. The fee counts as part of it. */
export const worstAt = (p: Pool, side: Side, slippage: number): number => (p.price ?? 0) * (side === "buy" ? 1 + slippage : 1 - slippage);
/**
 * The same without a limit worth the name, a thousand times away: for quotes that are looked at or judged as a whole. An exit of many
 * legs is one of them: a small leg may fill badly as long as all of them together do not.
 */
export const anyPrice = (p: Pool, side: Side): number => worstAt(p, side, side === "buy" ? 999 : 0.999);

const paid = (p: Pool, side: Side) => (side === "buy" ? p.quote : p.token);
const got = (p: Pool, side: Side) => (side === "buy" ? p.token : p.quote);
const down = (p: Pool, side: Side) => lower(paid(p, side).address, got(p, side).address); // "zero for one": the pool's own price falls

const v4Key = (chainId: ChainId, a: Address, b: Address) => {
  const [currency0, currency1] = lower(a, b) ? [a, b] : [b, a];
  return { currency0, currency1, fee: V4_POOL.fee, tickSpacing: V4_POOL.tickSpacing, hooks: getDex(chainId).v4!.hook };
};
export const v4PoolId = (chainId: ChainId, a: Address, b: Address): Hex => {
  const k = v4Key(chainId, a, b);
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
};

/** Reads collected first and asked together, each with what to do with its answer (undefined: the contract refused). */
function batch() {
  const calls: Call[] = [];
  const uses: Array<(answer: never) => void> = [];
  return {
    add<T>(call: Call, use: (answer: T | undefined) => void) {
      calls.push(call);
      uses.push(use);
    },
    async ask(client: PublicClient, what: string, atOnce: number) {
      const answers = await readMany<never>(client, calls, what, atOnce);
      uses.forEach((use, i) => {
        // a hole is not a refusal: nobody has said anything about that one
        if (!(i in answers)) throw new Error(what + ": the endpoint answered only a part of what it was asked");
        use(answers[i] as never);
      });
    },
  };
}

// ---------------------------------------------------------------- which pools there are

/** What stands in a table in place of a price that these pools do not give. */
export const noPrice = (pools: readonly Pool[]): string => (pools.length ? "no money" : "no pool");

/**
 * Every pool of every outcome token given, in a few requests: one list per token, in the order given. Within a list the
 * pools against the first quote token come first, and of several against the same one the deepest live one. A drained pool is
 * in it too (`live` false), because "no pool" and "no money in it" are different facts.
 */
export async function readPools(client: PublicClient, chainId: ChainId, wanted: readonly Wanted[]): Promise<Pool[][]> {
  const dex = getDex(chainId);
  const found = wanted.map((w) => w.quotes.map((): Pool[] => []));
  // none of these contracts ever refuses, so when one does the answer is not "there is no pool"
  const say = <T>(who: string, use: (answer: T) => void) => (answer: T | undefined) => {
    if (answer === undefined) throw new Error(who + " refused to answer");
    use(answer);
  };
  const first = batch();
  wanted.forEach((w, i) =>
    w.quotes.forEach((quote, k) => {
      const pair = { token: w.token, quote };
      const note = (venue: Venue, fee: number) => say<Address>("the pool factory " + dex.factory, (address) => {
        if (!isAddressEqual(address, zeroAddress)) found[i][k].push({ ...pair, venue, address, fee, sqrtPriceX96: 0n, liquidity: 0n, live: false });
      }); // prettier-ignore
      const args = [w.token.address, quote.address];
      if (dex.kind === "algebra") first.add({ address: dex.factory, abi: algebraFactoryLookupAbi, functionName: "poolByPair", args }, note("swapr", 0));
      else for (const tier of dex.feeTiers) first.add({ address: dex.factory, abi: univ3FactoryAbi, functionName: "getPool", args: [...args, tier] }, note("univ3", tier / 1e6));
      if (!dex.v4) return;
      const { poolManager, stateView } = dex.v4;
      const id = v4PoolId(chainId, w.token.address, quote.address);
      let liquidity = 0n;
      first.add<bigint>({ address: stateView, abi: v4StateAbi, functionName: "getLiquidity", args: [id] }, say("the v4 pool reader " + stateView, (l) => void (liquidity = l)));
      first.add<readonly [bigint, number, number, number]>({ address: stateView, abi: v4StateAbi, functionName: "getSlot0", args: [id] }, say("the v4 pool reader " + stateView, (s) => {
        // all zeros: this pool was never made
        if (s[0]) found[i][k].push({ ...pair, venue: "univ4", address: poolManager, id, fee: (Math.max(s[2] & 0xfff, s[2] >> 12) + s[3]) / 1e6, price: priceOf(s[0], pair), sqrtPriceX96: s[0], liquidity, live: liquidity > 0n });
      }));
    }),
  );
  await first.ask(client, "the pools of the market", READS);

  const state = batch();
  const pools = found.flat(2);
  for (const p of pools) {
    if (p.venue === "univ4") continue;
    const who = "the pool " + p.address;
    state.add<bigint>({ address: p.address, abi: univ3PoolAbi, functionName: "liquidity" }, say(who, (l) => void (p.liquidity = l)));
    state.add<readonly bigint[]>(p.venue === "swapr" ? { address: p.address, abi: algebraPoolStateAbi, functionName: "globalState" } : { address: p.address, abi: univ3PoolAbi, functionName: "slot0" }, say(who, (s) => {
      p.sqrtPriceX96 = s[0];
      if (s[0] > 0n) p.price = priceOf(s[0], p);
      if (p.venue === "swapr") p.fee = Number(s[2]) / 1e6;
      p.live = s[0] > 0n && p.liquidity > 0n;
    }));
    state.add<bigint>({ address: p.token.address, abi: erc20FullAbi, functionName: "balanceOf", args: [p.address] }, say(who, (b) => void (p.tokenBalance = b)));
    state.add<bigint>({ address: p.quote.address, abi: erc20FullAbi, functionName: "balanceOf", args: [p.address] }, say(who, (b) => void (p.quoteBalance = b)));
  }
  await state.ask(client, "the state of the pools", READS);
  await readSwaprFees(client, chainId, pools.filter((p) => p.venue === "swapr" && p.live));

  // several live pools of one pair: rare, and only then is it worth asking how deep each one is
  const several = found.flat().filter((same) => same.filter((p) => p.live).length > 1);
  if (several.length) {
    const live = several.flat().filter((p) => p.live);
    const asks = live.flatMap((pool) => (["buy", "sell"] as const).map((side) => ({ pool, side, worst: worstAt(pool, side, 0.1 + pool.fee) })));
    const rooms = await roomFor(client, chainId, asks);
    const depth = new Map(live.map((p, i) => [p, rooms[2 * i].amountIn + rooms[2 * i + 1].amountOut])); // both in the quote token
    for (const same of several) same.sort((a, b) => Number((depth.get(b) ?? -1n) > (depth.get(a) ?? -1n)) - Number((depth.get(b) ?? -1n) < (depth.get(a) ?? -1n)));
  }
  // of those that are not live, the one with the most to sell for
  const rest = (same: Pool[]) => same.filter((p) => !p.live).sort((a, b) => Number((b.quoteBalance ?? 0n) - (a.quoteBalance ?? 0n)));
  return found.map((lists) => lists.flatMap((same) => [...same.filter((p) => p.live), ...rest(same)]));
}

/** What the next swap in each pool pays, by asking for the price of a tiny one. */
async function readSwaprFees(client: PublicClient, chainId: ChainId, pools: Pool[]): Promise<void> {
  let left = pools;
  for (const side of ["buy", "sell"] as const) {
    const tiny = await askQuoters(client, chainId, left.map((pool) => ({ pool, side, exact: "in", amount: 10n ** BigInt(Math.max(0, paid(pool, side).decimals - 6)), limit: limitX96(pool, side, worstAt(pool, side, side === "buy" ? 999 : 0.999), 0) })));
    tiny.forEach((q, i) => q?.fee !== undefined && (left[i].fee = q.fee));
    left = left.filter((_, i) => !tiny[i]);
    if (!left.length) return;
  }
}

// ---------------------------------------------------------------- quotes

interface Question {
  pool: Pool;
  side: Side;
  exact: "in" | "out";
  amount: bigint;
  limit: bigint;
}
interface Answer {
  /** what comes out for `exact: "in"`, what goes in for "out" */
  amount: bigint;
  /** Uniswap v3 only: the pool's price after the swap */
  priceAfter?: bigint;
  /** Swapr only */
  fee?: number;
}

/** The quoters' own answers; undefined where one refuses. */
async function askQuoters(client: PublicClient, chainId: ChainId, questions: readonly Question[]): Promise<Array<Answer | undefined>> {
  const dex = getDex(chainId);
  const out = new Array<Answer | undefined>(questions.length);
  const plain = batch();
  const v4 = batch();
  questions.forEach((q, i) => {
    const tokenIn = paid(q.pool, q.side).address;
    const tokenOut = got(q.pool, q.side).address;
    const functionName = q.exact === "in" ? "quoteExactInputSingle" : "quoteExactOutputSingle";
    if (q.pool.venue === "swapr") {
      plain.add<readonly [bigint, number]>({ address: dex.quoter, abi: algebraQuoterAbi, functionName, args: [tokenIn, tokenOut, q.amount, q.limit] }, (a) => void (out[i] = a && { amount: a[0], fee: a[1] / 1e6 }));
    } else if (q.pool.venue === "univ3") {
      const params = { tokenIn, tokenOut, fee: Math.round(q.pool.fee * 1e6), [q.exact === "in" ? "amountIn" : "amount"]: q.amount, sqrtPriceLimitX96: q.limit };
      plain.add<readonly [bigint, bigint]>({ address: dex.quoter, abi: quoterV2Abi, functionName, args: [params] }, (a) => void (out[i] = a && { amount: a[0], priceAfter: a[1] }));
    } else {
      const params = { poolKey: v4Key(chainId, tokenIn, tokenOut), zeroForOne: down(q.pool, q.side), exactAmount: q.amount, hookData: "0x" };
      v4.add<readonly [bigint, bigint]>({ address: dex.v4!.quoter, abi: v4QuoterAbi, functionName, args: [params] }, (a) => void (out[i] = a && { amount: a[0] }));
    }
  });
  await Promise.all([plain.ask(client, "quotes", QUOTES), v4.ask(client, "quotes", V4_QUOTES)]);
  return out;
}

/** Whether the pool still has room between its price now and the limit. */
const passed = (pool: Pool, side: Side, limit: bigint) => (down(pool, side) ? limit >= pool.sqrtPriceX96 : limit <= pool.sqrtPriceX96);

/** Why there is nothing to ask the quoter, or undefined. */
function noPoint(pool: Pool, side: Side, limit: bigint): Why | undefined {
  if (pool.sqrtPriceX96 === 0n || (!pool.live && pool.venue === "univ4")) return "empty";
  // without liquidity at its price a pool can still give what it holds further on, so what counts is what it holds
  const left = side === "buy" ? pool.tokenBalance : pool.quoteBalance;
  if (left !== undefined && units(left, got(pool, side)) < DUST) return pool.live ? "nothing" : "empty";
  return passed(pool, side, limit) ? "price" : undefined;
}
/** Whole tokens. 14 pools on Base hold less than this of their outcome token, and still have liquidity and a price of 1.00. */
const DUST = 1e-6;

/**
 * What each order gives, all in one or a few requests. An order fills completely within its limit or it does not fill.
 * Throws when nobody answered: that is not the same as an empty pool.
 */
export async function quoteAll(client: PublicClient, chainId: ChainId, orders: readonly Order[]): Promise<Quote[]> {
  const out = orders.map((order): Quote => {
    if ((order.amountIn === undefined) === (order.amountOut === undefined)) throw new Error("an order names what goes in or what comes out, one of the two");
    if (!(order.worst > 0) && order.pool.sqrtPriceX96) throw new Error("an order needs a worst price");
    return { order, fills: false, amountIn: 0n, amountOut: 0n, fee: order.pool.fee, average: 0, limitX96: 0n };
  });
  let open = out;
  // The limit depends on the fee, and Swapr's is only known from its quoter. What was asked with another fee is asked again.
  for (let round = 0; open.length && round < 4; round++) {
    const ask = open.filter((q) => {
      const { pool, side, worst, amountIn, amountOut } = q.order;
      const limit = limitX96(pool, side, worst, q.fee);
      q.limitX96 = pool.venue === "univ4" ? 0n : limit;
      q.why = noPoint(pool, side, limit) ?? ((amountIn ?? amountOut)! > 0n && (amountIn ?? amountOut)! < EVERYTHING ? undefined : "size");
      return !q.why;
    });
    // Uniswap v3 says at which price a swap ended, so one that ran into the limit shows. Swapr does not: there the size is
    // compared with all that fits within the limit, asked once for the orders that share it.
    const all = new Map<string, Question>();
    const keyOf = (q: Quote) => [q.order.pool.address, q.order.side, q.order.amountIn === undefined ? "out" : "in", q.limitX96].join(":");
    for (const q of ask) if (q.order.pool.venue === "swapr") all.set(keyOf(q), { pool: q.order.pool, side: q.order.side, exact: q.order.amountIn === undefined ? "in" : "out", amount: EVERYTHING, limit: q.limitX96 });
    const own = ask.map((q): Question => ({ pool: q.order.pool, side: q.order.side, exact: q.order.amountIn === undefined ? "out" : "in", amount: (q.order.amountIn ?? q.order.amountOut)!, limit: q.limitX96 }));
    const answers = await askQuoters(client, chainId, [...own, ...all.values()]);
    const most = new Map([...all.keys()].map((k, i) => [k, answers[own.length + i]?.amount ?? 0n]));
    open = ask.filter((q, i) => {
      const a = answers[i];
      const { pool, side, worst } = q.order;
      if (a?.fee !== undefined && a.fee !== q.fee) {
        q.fee = a.fee;
        return true;
      }
      q.why = "size";
      if (!a || a.amount <= 0n || a.priceAfter === q.limitX96 || (pool.venue === "swapr" && own[i].amount > most.get(keyOf(q))!)) return false;
      const amountIn = q.order.amountIn ?? a.amount;
      const amountOut = q.order.amountOut ?? a.amount;
      const average = side === "buy" ? units(amountIn, pool.quote) / units(amountOut, pool.token) : units(amountOut, pool.quote) / units(amountIn, pool.token);
      // v4 has no limit of its own: what costs more on average than the last token may is refused here
      if (side === "buy" ? average > worst * (1 + 1e-9) : average < worst * (1 - 1e-9)) return false;
      Object.assign(q, { fills: true, why: undefined, amountIn, amountOut, average });
      return false;
    });
  }
  for (const q of open) q.why = "size"; // its fee changed at every try
  return out;
}

export interface Room {
  amountIn: bigint;
  amountOut: bigint;
}

/** The largest trade each pool takes within `worst` (see Order), for choosing a size: an order for all of it fills. Zeros when nothing fits. */
export async function roomFor(client: PublicClient, chainId: ChainId, asks: ReadonlyArray<Pick<Order, "pool" | "side" | "worst">>): Promise<Room[]> {
  const out = asks.map((): Room => ({ amountIn: 0n, amountOut: 0n }));
  const fees = asks.map((a) => a.pool.fee);
  let open = asks.map((_, i) => i).filter((i) => asks[i].pool.venue !== "univ4");
  for (let round = 0; open.length && round < 4; round++) {
    const limits = asks.map((a, i) => limitX96(a.pool, a.side, a.worst, fees[i] + (a.pool.venue === "swapr" ? DRIFT : 0)));
    const ask = open.filter((i) => !noPoint(asks[i].pool, asks[i].side, limits[i]));
    const answers = await askQuoters(client, chainId, ask.flatMap((i) => (["in", "out"] as const).map((exact) => ({ pool: asks[i].pool, side: asks[i].side, exact, amount: EVERYTHING, limit: limits[i] }))));
    open = ask.filter((i, n) => {
      const [most, cost] = [answers[2 * n], answers[2 * n + 1]];
      if (!most || !cost) return false;
      if (most.fee !== undefined && most.fee !== fees[i]) {
        fees[i] = most.fee;
        return true;
      }
      // A little less: on Uniswap v3 a trade that ends right at the limit looks like one that was cut short there, on Swapr a fee
      // that falls makes the end of a pool's money come sooner, and a size that was a plain number on its way must not be over it.
      const nearly = (x: bigint) => x - x / 10_000n - 1n;
      if (most.amount > 1n && cost.amount > 1n) out[i] = { amountIn: nearly(cost.amount), amountOut: nearly(most.amount) };
      return false;
    });
  }
  await Promise.all(asks.map(async (a, i) => a.pool.venue === "univ4" && (out[i] = await v4Room(client, chainId, a))));
  return out;
}

/**
 * The same for a v4 pool, whose quoter takes no limit and refuses what the pool cannot fill: sizes are tried, each twice the
 * one before, then in even steps between the last that fits and the first that does not. Never too much, up to a tenth less.
 */
async function v4Room(client: PublicClient, chainId: ChainId, a: Pick<Order, "pool" | "side" | "worst">): Promise<Room> {
  const { pool, side, worst } = a;
  const limit = limitX96(pool, side, worst, pool.fee);
  if (noPoint(pool, side, limit)) return { amountIn: 0n, amountOut: 0n };
  // what the liquidity at the current price would take on the way to the limit: the right order of size to start from
  const [s, e] = [Number(pool.sqrtPriceX96) / Q96, Number(limit) / Q96];
  const guess = Number(pool.liquidity) * (down(pool, side) ? 1 / e - 1 / s : e - s);
  const tryAll = async (sizes: number[]) => {
    const quotes = await quoteAll(client, chainId, sizes.map((x) => ({ pool, side, worst, amountIn: BigInt(Math.max(1, Math.floor(x))) })));
    const n = quotes.findIndex((q) => !q.fills);
    return { fits: n < 0 ? quotes.length - 1 : n - 1, quotes };
  };
  let steps = Array.from({ length: 12 }, (_, k) => guess * 2 ** (k - 8)), rough = await tryAll(steps);
  // the pool's money ends long before a limit that is far away
  if (rough.fits < 0) rough = await tryAll((steps = steps.map((x) => x / 4096)));
  if (rough.fits < 0) return { amountIn: 0n, amountOut: 0n };
  const from = steps[rough.fits];
  const fine = await tryAll(Array.from({ length: 9 }, (_, k) => from * (1 + (k + 1) / 10)));
  const best = fine.fits < 0 ? rough.quotes[rough.fits] : fine.quotes[fine.fits];
  return { amountIn: best.amountIn, amountOut: best.amountOut };
}

// ---------------------------------------------------------------- the transaction

export interface Swap extends ContractCall {
  /** what the exchange must be allowed to take first */
  approve: { token: Address; spender: Address; amount: bigint };
  /** what must arrive, or the swap fails; for an exact amount out, all that was asked */
  atLeast: bigint;
  /** what it was made from, for the check of the whole trade to compare: see simulate.ts */
  quote: Record<"pays" | "brings", { token: Address; amount: bigint }>;
}

/**
 * The transaction for a quote that fills: the same pool, size and price limit, and a deadline. `tolerance` is how much less
 * than quoted may arrive, or how much more be paid (0.01 = 1%).
 */
export function swapFor(chainId: ChainId, q: Quote, recipient: Address, tolerance: number): Swap {
  const { pool, side } = q.order;
  if (!q.fills) throw new Error("There is no swap for this: " + WHY[q.why ?? "size"] + ".");
  if (!(tolerance >= 0 && tolerance < 1)) throw new Error("the tolerance is a fraction, such as 0.01");
  const dex = getDex(chainId);
  const tokenIn = paid(pool, side).address;
  const tokenOut = got(pool, side).address;
  const exactIn = q.order.amountIn !== undefined;
  const share = (x: number) => BigInt(Math.round(x * 1e6));
  const least = (q.amountOut * share(1 - tolerance)) / 1_000_000n;
  const minOut = least > 0n ? least : 1n;
  const maxIn = exactIn ? q.amountIn : (q.amountIn * share(1 + tolerance)) / 1_000_000n + 1n;
  const deadline = swapDeadline();
  const spender = pool.venue === "univ4" ? dex.v4!.router : dex.router;
  const rest = { approve: { token: tokenIn, spender, amount: maxIn }, atLeast: exactIn ? minOut : q.amountOut, quote: { pays: { token: tokenIn, amount: q.amountIn }, brings: { token: tokenOut, amount: q.amountOut } } };
  if (pool.venue === "univ4") {
    const tail = [down(pool, side), v4Key(chainId, tokenIn, tokenOut), "0x", recipient, deadline];
    return { address: spender, abi: v4RouterAbi, ...(exactIn ? { functionName: "swapExactTokensForTokens", args: [q.amountIn, minOut, ...tail] } : { functionName: "swapTokensForExactTokens", args: [q.amountOut, maxIn, ...tail] }), ...rest };
  }
  const amounts = exactIn ? { amountIn: q.amountIn, amountOutMinimum: minOut } : { amountOut: q.amountOut, amountInMaximum: maxIn };
  const functionName = exactIn ? "exactInputSingle" : "exactOutputSingle";
  if (pool.venue === "swapr") return { address: spender, abi: algebraRouterAbi, functionName, args: [{ tokenIn, tokenOut, ...(exactIn ? {} : { fee: 0 }), recipient, deadline, ...amounts, limitSqrtPrice: q.limitX96 }], ...rest };
  const data = encodeFunctionData({ abi: univ3RouterAbi, functionName, args: [{ tokenIn, tokenOut, fee: Math.round(pool.fee * 1e6), recipient, ...amounts, sqrtPriceLimitX96: q.limitX96 }] } as Parameters<typeof encodeFunctionData>[0]);
  return { address: spender, abi: swapRouter02Abi, functionName: "multicall", args: [deadline, [data]], ...rest };
}

/**
 * A call as it goes to the chain. The last look at every swap, whoever built it: in the simulation, and again right before it
 * is signed. One without a price limit, without a least amount, or for another address than the wallet's own is refused, and
 * its deadline counts from now, because a trade of many legs can take longer than one deadline. SwapRouter02 knows a deadline
 * only around a call, so its swaps are wrapped. A swap for an exact amount out that gets to its price limit brings less and
 * still succeeds; here it becomes all or nothing: the router takes in what comes and hands on the whole amount, or fails.
 * Everything that is not a swap passes as it is.
 */
export function asSent(chainId: ChainId, wallet: Address, call: ContractCall): ContractCall {
  const dex = getDex(chainId);
  const refuse = (why: string) => new Error("This swap is not sent: " + why + ".");
  const check = (receiver: unknown, bound: unknown, limit: unknown) => {
    if (typeof receiver !== "string" || !isAddress(receiver, { strict: false }) || !isAddressEqual(receiver, wallet)) throw refuse("what it buys would not go to the wallet that pays");
    if (!(typeof bound === "bigint" && bound > 0n)) throw refuse("it accepts any price");
    if (!(typeof limit === "bigint" && limit > 0n)) throw refuse("it has no price limit");
  };
  if (dex.v4 && isAddressEqual(call.address, dex.v4.router)) {
    if (!/^swap(ExactTokensForTokens|TokensForExactTokens)$/.test(call.functionName)) throw refuse("it is not one this program makes");
    const args = [...(call.args ?? [])];
    check(args[5], args[1], 1n); // this router takes no limit: quoteAll() has compared its average price instead
    args[6] = swapDeadline();
    return { ...call, args };
  }
  if (!isAddressEqual(call.address, dex.router)) return call;
  const swapr = dex.kind === "algebra";
  const abi: Abi = [...(swapr ? algebraRouterAbi : univ3RouterAbi), ...routerExtrasAbi];
  const deadline = swapDeadline();
  const inside = call.functionName === "multicall" ? (call.args?.at(-1) as readonly Hex[]).map((data) => decodeFunctionData({ abi, data })) : [call];
  const ready = inside.flatMap(({ functionName, args }): Array<{ functionName: string; args: readonly unknown[] }> => {
    if (functionName === "sweepToken") return []; // of a call that has been here before: it is added again below
    const p = args?.[0] as Record<string, unknown> | undefined;
    if (!p || !/^exact(In|Out)putSingle$/.test(functionName)) throw refuse("it is not one this program makes");
    const exactOut = functionName === "exactOutputSingle";
    const again = exactOut && String(p.recipient).toLowerCase() === dex.router.toLowerCase();
    check(again ? wallet : p.recipient, exactOut ? p.amountInMaximum : p.amountOutMinimum, p.limitSqrtPrice ?? p.sqrtPriceLimitX96);
    const swap = { functionName, args: [{ ...p, ...(swapr ? { deadline } : {}), ...(exactOut ? { recipient: dex.router } : {}) }] };
    return exactOut ? [swap, { functionName: "sweepToken", args: [p.tokenOut, p.amountOut, wallet] }] : [swap];
  });
  if (!ready.length) throw refuse("it is not one this program makes");
  if (swapr && ready.length === 1) return { ...call, abi: algebraRouterAbi, ...ready[0] };
  const data = ready.map((x) => encodeFunctionData({ abi, ...x }));
  return swapr ? { ...call, abi: routerExtrasAbi, functionName: "multicall", args: [data] } : { ...call, abi: swapRouter02Abi, functionName: "multicall", args: [deadline, data] };
}
