/**
 * What has actually been traded in a pool, told by the pool's own event log. This is the honest measure of participation.
 *
 * Seer's "open interest" is complete sets minted times the collateral price: it counts the creator's seed
 * sets, it moves only on a split or a merge, and a trader who swaps collateral straight into a pool leaves it
 * unchanged. A market can carry thousands of dollars of it with nobody but the creator having acted. The
 * Swap events cannot be faked that way: every fill is one, with its size.
 *
 * Finding them is the slow part: a market half a year old is 27 million blocks deep on Base, and the free endpoints show at most
 * 10,000 at a time. Seer's public index knows every transfer of an outcome token into and out of a pool, so it says which
 * blocks to look at, and those are read from the chain: five seconds for a market with 66 pools and 928 swaps. Without the
 * index every block is looked through, which has a time limit. What could not be read is an error, never "0 swaps".
 */
import { parseAbi, parseEventLogs, toEventSelector, toHex, type Address, type Hex, type PublicClient } from "viem";
import { getPublicClient, rpcOf, tooMany, tooWide } from "./clients.js";
import { SEER_INDEX, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { priceOf, type Pool } from "./pools.js";

export interface PoolActivity {
  /** the price the pool was initialized at, collateral per outcome token: what the creator seeded. Unknown when it was made long before or after its market. */
  seedPrice?: number;
  swaps: number;
  /** swaps that moved collateral INTO the pool (someone bought the outcome) / out of it (someone sold) */
  buys: number;
  sells: number;
  /** collateral moved through the pool by swaps, both directions, in the collateral's base units */
  volume: bigint;
  /** the wallets that sent the swaps; where only the event is known, the address a swap was filled for */
  traders: Set<string>;
  firstSwapBlock?: bigint;
  lastSwapBlock?: bigint;
}

export interface History {
  /** one for each pool, in the order given */
  perPool: PoolActivity[];
  /** unix seconds; undefined when nobody has ever traded in any of them */
  lastSwapAt?: number;
  /** where it was read, for showing */
  source: string;
}

/** A swap-history scan that ran out of its time budget. */
export class ScanTimeout extends Error {
  constructor() {
    super("the swap history scan ran out of time");
    this.name = "ScanTimeout";
  }
}

type Place = Pick<Pool, "venue" | "address" | "id" | "token" | "quote">;

// Uniswap v3 and Algebra emit the same two events (Algebra calls the sqrt price "price"; the topic hash only depends on the
// types). On v4 all pools share one contract, the pool is the first topic, and the amounts have the opposite sign: what the
// trader paid is negative.
const plainEvents = parseAbi([
  "event Initialize(uint160 sqrtPriceX96, int24 tick)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);
const v4Events = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
]);

/** Blocks in one request: what the first endpoint of the chain's list for logs allows. Others stop at a tenth of it, or at a hundredth. */
const WIDEST: Record<ChainId, bigint> = { 1: 10_000n, 10: 9_000n, 100: 100_000n, 8453: 10_000n };
/** What every one of them allows: a range this small that is refused was not refused for its size. */
const SMALLEST = 1_000n;
/** So many addresses in one request every one of them allows, and some of them no more. */
const FEW = 10;
const AT_ONCE = 4;
/** The index is at the chain's head as a rule. This far behind (blocks) it is not used: the rest would be a scan anyway. */
const MAX_LAG = 50_000n;
/** Its transfers and its word on how far it has read are two answers, so the last blocks before that are looked at as well. */
const OVERLAP = 200n;

interface Indexed {
  /** the blocks in which outcome tokens went into or out of each pool */
  blocks: bigint[][];
  /** false for a token the index has never seen, as with some futarchy proposals: no transfers then means nothing */
  known: boolean[];
  /** the block each token's market was made in */
  made: Array<bigint | undefined>;
  sender: Map<string, string>;
  time: Map<string, number>;
  upTo: bigint;
}

async function askIndex(chainId: ChainId, pools: readonly Place[], timeLeft: () => number): Promise<Indexed> {
  const ask = async <T>(query: string, variables: object): Promise<T> => {
    const r = await fetch(SEER_INDEX, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(Math.min(20_000, timeLeft())) });
    const d = (await r.json()) as { data?: T };
    if (!d.data) throw new Error("Seer's public index did not answer");
    return d.data;
  };
  const low = (a: string) => a.toLowerCase();
  const own = pools.filter((p) => p.venue !== "univ4").map((p) => low(p.address));
  const shared = pools.filter((p) => p.venue === "univ4");
  // v4: every pool's tokens lie in one contract, so there the token tells whose transfer it was
  const where = "{chainId: {_eq: $c}, _or: [{from: {_in: $own}}, {to: {_in: $own}}, {token_id: {_in: $tokens}, _or: [{from: {_in: $pots}}, {to: {_in: $pots}}]}]}";
  const about = { c: Number(chainId), own, tokens: shared.map((p) => low(p.token.address)), pots: [...new Set(shared.map((p) => low(p.address)))] };
  type Row = { from: string; to: string; blockNumber: string; timestamp: string; token_id: string; transactionHash: string; transactionFrom: string };
  const rows: Row[] = [];
  const PAGE = 1_000;
  const [state] = await Promise.all([
    ask<{ OutcomeTokenMarket: Array<{ token: string; market?: { blockNumber: string } }>; _meta: Array<{ progressBlock: number; isReady: boolean }> }>(
      "query($c: Int!, $ids: [String!]) { OutcomeTokenMarket(where: {id: {_in: $ids}}, limit: 1000) { token market { blockNumber } } _meta(where: {chainId: {_eq: $c}}) { progressBlock isReady } }",
      { c: Number(chainId), ids: [...new Set(pools.map((p) => chainId + ":" + low(p.token.address)))] },
    ),
    (async () => {
      const page = async (offset: number) => (await ask<{ Transfer: Row[] }>("query($c: numeric!, $own: [String!], $tokens: [String!], $pots: [String!], $offset: Int!) { Transfer(where: " + where + ", order_by: [{blockNumber: asc}, {id: asc}], limit: " + PAGE + ", offset: $offset) { from to blockNumber timestamp token_id transactionHash transactionFrom } }", { ...about, offset })).Transfer;
      // the first page says whether there is more, and then several are asked for at once
      for (let offset = 0, n = 1; ; offset += n * PAGE, n = AT_ONCE) {
        const pages = await Promise.all(Array.from({ length: n }, (_, i) => page(offset + i * PAGE)));
        rows.push(...pages.flat());
        if (pages[n - 1].length < PAGE) return;
      }
    })(),
  ]);
  if (!state._meta[0]?.isReady) throw new Error("Seer's public index is not ready");
  const made = new Map(state.OutcomeTokenMarket.map((t) => [low(t.token), t.market ? BigInt(t.market.blockNumber) : undefined]));
  const of = (p: Place) => rows.filter((r) => (r.from === low(p.address) || r.to === low(p.address)) && (p.venue !== "univ4" || r.token_id === low(p.token.address)));
  const blocks = pools.map((p) => [...new Set(of(p).map((r) => BigInt(r.blockNumber)))]);
  return {
    blocks,
    known: pools.map((p, i) => blocks[i].length > 0 || made.has(low(p.token.address))),
    made: pools.map((p) => made.get(low(p.token.address))),
    sender: new Map(rows.map((r) => [r.transactionHash, r.transactionFrom])),
    time: new Map(rows.map((r) => [r.transactionHash, Number(r.timestamp)])),
    upTo: BigInt(state._meta[0].progressBlock),
  };
}

type Range = [from: bigint, to: bigint];
/** Ranges that lie close together become one, as long as it is no wider than `width`. */
function joined(parts: readonly Range[], width: bigint): Range[] {
  const out: Range[] = [];
  for (const [from, to] of [...parts].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const last = out.at(-1);
    const end = last && last[1] > to ? last[1] : to;
    if (last && end - last[0] < width) last[1] = end;
    else out.push([from, to]);
  }
  return out;
}
const slices = (from: bigint, to: bigint, width: bigint): Range[] => Array.from({ length: from > to ? 0 : Number((to - from) / width) + 1 }, (_, i): Range => { const a = from + BigInt(i) * width; return [a, a + width - 1n < to ? a + width - 1n : to]; }); // prettier-ignore

const key = (p: Place) => (p.id ?? p.address).toLowerCase();

/**
 * Every swap there ever was in these pools, for a whole market at once. `fromBlock` is where to begin when the index does not help
 * (the block the market was made in, or earlier), or how to find that out then; `deadline` (epoch ms) ends it with ScanTimeout. Throws when it cannot be
 * read: say so then, it does not mean that nobody has traded. The client only says which --rpc was given: old event logs come
 * from the endpoints that have them.
 */
export async function swapHistory(client: PublicClient, chainId: ChainId, wanted: readonly Place[], opts: { fromBlock?: bigint | (() => Promise<bigint | undefined>); deadline?: number } = {}): Promise<History> {
  // two markets can share their tokens, and so their pools: each is read once and told for both
  const pools = [...new Map(wanted.map((p) => [key(p), p])).values()];
  const at = new Map(pools.map((p, i) => [key(p), i]));
  const perPool = pools.map((): PoolActivity => ({ swaps: 0, buys: 0, sells: 0, volume: 0n, traders: new Set() }));
  if (!pools.length) return { perPool, source: "no pools" };
  const logs = getPublicClient(chainId, rpcOf(client), "logs") as PublicClient;
  const timeLeft = () => {
    const ms = opts.deadline === undefined ? Infinity : opts.deadline - Date.now();
    if (ms <= 0) throw new ScanTimeout();
    return ms;
  };
  // by block and place in it: a range that is asked for a second time in smaller parts must not count twice
  const found = new Map<string, { i: number; block: bigint; order: number; tx: string; quote: bigint; trader?: string }>();

  const take = (raw: ReadonlyArray<{ address: Address; topics: Hex[]; data: Hex }>, v4: boolean) => {
    for (const l of parseEventLogs({ abi: v4 ? v4Events : plainEvents, logs: raw as never }) as unknown as Array<{ address: Address; eventName: string; args: { id?: Hex; sqrtPriceX96: bigint; amount0: bigint; amount1: bigint; recipient?: Address }; blockNumber: bigint; logIndex: number; transactionHash: string }>) {
      const i = at.get((l.args.id ?? l.address).toLowerCase());
      if (i === undefined) continue;
      if (l.eventName === "Initialize") {
        if (l.args.sqrtPriceX96 > 0n) perPool[i].seedPrice = priceOf(l.args.sqrtPriceX96, pools[i]);
        continue;
      }
      const amount = pools[i].token.address.toLowerCase() < pools[i].quote.address.toLowerCase() ? l.args.amount1 : l.args.amount0;
      found.set(BigInt(l.blockNumber) + ":" + Number(l.logIndex), { i, block: BigInt(l.blockNumber), order: Number(l.logIndex), tx: l.transactionHash, quote: v4 ? -amount : amount, trader: l.args.recipient });
    }
  };
  /** `only` names the blocks of interest in the range, when they are known; `start` asks for the pools' first prices alone. */
  const read = async (some: readonly Place[], [from, to]: Range, { only, start }: { only?: readonly bigint[]; start?: boolean } = {}): Promise<void> => {
    const wide = to - from >= SMALLEST;
    for (const v4 of [false, true]) {
      const these = some.filter((p) => (p.venue === "univ4") === v4);
      if (!these.length) continue;
      const topics = [(v4 ? v4Events : plainEvents).filter((e) => !start || e.name === "Initialize").map((e) => toEventSelector(e)), ...(v4 ? [these.map((p) => p.id!)] : [])];
      const params = [{ address: v4 ? these[0].address : these.map((p) => p.address), topics, fromBlock: toHex(from), toBlock: toHex(to) }];
      const ask = () => logs.request({ method: "eth_getLogs", params } as never) as Promise<Parameters<typeof take>[0]>;
      timeLeft();
      // a limit on requests passes when one waits; a limit on blocks or on addresses does not, and then it is asked for in parts
      let few = false;
      const inParts = (e: unknown) => { few = !v4 && these.length > FEW && tooMany(e); if (few || wide) return undefined; throw e; }; // prettier-ignore
      const got = await withRetry(() => ask().catch((e) => (tooWide(e) || tooMany(e) ? inParts(e) : Promise.reject(e))), "the pools' events in blocks " + from + "-" + to).catch(inParts);
      if (got) take(got, v4);
      else if (few) for (let i = 0; i < these.length; i += FEW) await read(these.slice(i, i + FEW), [from, to], { only, start });
      else for (const part of slices(from, to, (to - from) / 10n + 1n)) if (!only || only.some((b) => b >= part[0] && b <= part[1])) await read(these, part, { only, start }); // prettier-ignore
    }
  };
  const all = async (jobs: Array<() => Promise<void>>) => {
    let next = 0;
    const stop = (e: unknown) => { next = jobs.length; throw e; }; // prettier-ignore
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, jobs.length) }, async () => { while (next < jobs.length) await jobs[next++]().catch(stop); })); // prettier-ignore
  };

  const head = await withRetry(() => logs.getBlockNumber({ cacheTime: 0 }), "the latest block");
  const index = await askIndex(chainId, pools, timeLeft).then((x) => (head - x.upTo > MAX_LAG ? undefined : x), () => undefined); // prettier-ignore
  const known = pools.filter((_, i) => index?.known[i]);
  const unknown = pools.filter((_, i) => !index?.known[i]);
  if (index && known.length) {
    const named = pools.flatMap((_, i) => (index.known[i] ? index.blocks[i] : []));
    await all([
      ...joined(named.map((b): Range => [b, b]), WIDEST[chainId]).map((r) => () => read(known, r, { only: named })),
      ...slices(index.upTo - OVERLAP, head, WIDEST[chainId]).map((r) => () => read(known, r)),
    ]); // prettier-ignore
    // a pool gets its first price some time between the making of its market and its first money
    const quiet = pools.flatMap((p, i) => (perPool[i].seedPrice !== undefined || index.made[i] === undefined || !index.blocks[i].length || index.blocks[i][0] - index.made[i]! > 20n * WIDEST[chainId] ? [] : [{ p, from: index.made[i]!, to: index.blocks[i][0] }]));
    const gaps = joined(quiet.flatMap((q) => slices(q.from, q.to, WIDEST[chainId])), WIDEST[chainId]); // prettier-ignore
    await all(gaps.map((r) => () => read(quiet.map((q) => q.p), r, { start: true }))).catch(() => {}); // only a detail for showing
  }
  const fromBlock = !unknown.length ? undefined : typeof opts.fromBlock === "function" ? await opts.fromBlock() : opts.fromBlock;
  if (unknown.length) {
    if (fromBlock === undefined) throw new Error("the swaps could not be read: Seer's public index did not help, and the block to begin at is not known");
    await all(slices(fromBlock, head, WIDEST[chainId]).map((r) => () => read(unknown, r)));
  }

  const swaps = [...found.values()].sort((a, b) => (a.block === b.block ? a.order - b.order : a.block < b.block ? -1 : 1));
  // v4 names only the router; whose trade it was is in the transaction
  const nameless = [...new Set(swaps.filter((s) => !s.trader && !index?.sender.has(s.tx)).map((s) => s.tx))];
  const senders = new Map(index?.sender);
  await all(nameless.map((hash) => async () => void senders.set(hash, (await withRetry(() => logs.getTransaction({ hash: hash as Hex }), "transaction " + hash)).from)));
  for (const s of swaps) {
    const a = perPool[s.i];
    a.swaps++;
    if (s.quote > 0n) a.buys++;
    else a.sells++;
    a.volume += s.quote < 0n ? -s.quote : s.quote;
    a.traders.add((senders.get(s.tx) ?? s.trader!).toLowerCase());
    a.firstSwapBlock ??= s.block;
    a.lastSwapBlock = s.block;
  }
  const last = swaps.at(-1);
  const lastSwapAt = last && (index?.time.get(last.tx) ?? Number((await withRetry(() => logs.getBlock({ blockNumber: last.block }), "block " + last.block)).timestamp));
  return { perPool: wanted.map((p) => perPool[at.get(key(p))!]), lastSwapAt, source: "the pools' own Swap events" + (unknown.length ? " since block " + fromBlock : ", all of them, found through Seer's public index") };
}

/** Seconds per block, for a first guess only: Base went from 2 to 0.2 in November 2026. */
const PACE: Record<ChainId, number> = { 1: 12, 10: 2, 100: 5.1, 8453: 0.2 };

/** A block from the hour before a moment (unix seconds), by the chain's own clock: where to begin when only the time is known. */
export async function blockBefore(client: PublicClient, seconds: number): Promise<bigint> {
  const at = async (n: bigint) => ({ n, t: n > 0n ? Number((await withRetry(() => client.getBlock({ blockNumber: n }), "block " + n)).timestamp) : 0 });
  let after = await at(await withRetry(() => client.getBlockNumber(), "the latest block"));
  if (after.t <= seconds) return after.n;
  let before = after;
  for (let back = BigInt(Math.ceil((after.t - seconds + 1_800) / PACE[client.chain!.id as ChainId])); before.t > seconds; back *= 2n) {
    after = before;
    before = await at(before.n > back ? before.n - back : 0n);
  }
  // between the two as if all blocks took the same time; every second time the middle, because they may not
  for (let i = 0; seconds - before.t > 3_600 && after.n - before.n > 1n; i++) {
    const part = i % 2 ? 0.5 : (seconds - 1_800 - before.t) / (after.t - before.t);
    const n = before.n + BigInt(Math.floor(Number(after.n - before.n) * part));
    const middle = await at(n > before.n ? n : before.n + 1n);
    if (middle.t > seconds) after = middle;
    else before = middle;
  }
  return before.n;
}
