/**
 * Dollars per whole token, read on-chain. Two questions, and they need different answers:
 *
 *   usdPerToken  what a token is worth, as closely as can be told: to compare a conditional price with the asset's own.
 *                Throws when nothing prices it.
 *   usdPerUnit   what a LIMIT counts it as: never less than it is worth, because a limit in dollars that is checked against
 *                a value too low lets too much through. Undefined when nothing can tell, and then the trade is refused.
 *
 * Where a price comes from, in order: a Chainlink feed; what an ERC-4626 share converts to; for the bridged sUSDS of
 * Optimism and Base, the rate Spark's PSM3 swaps it at; for a token bridged from Ethereum, its price there; the deepest pool
 * against a token that has a feed, if it holds real money.
 *
 * Not everything has one. Circles' money (s-gCRC) has no pool with real money in it and no feed: markets made from it can be
 * read, and traded by a person who approves each trade, but never within a budget in dollars.
 */
import { formatUnits, isAddressEqual, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { getPublicClient, rpcOf, type Job } from "./clients.js";
import { BRIDGED_FROM, CHAIN_SHORT, SAVINGS_RATE, SEER_ADDRESSES, SPOT_HUBS, USD_FEEDS, VAULT_MONEY, WRAPPED_1155_FACTORY, type ChainId } from "./config.js";
import { algebraFactoryLookupAbi, algebraPoolStateAbi, erc20FullAbi, getDex, univ3FactoryAbi, univ3PoolAbi, withRetry } from "./dex.js";
import { clockAhead } from "./clock.js";

const abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function getConversionRate() view returns (uint256)",
  "function factory() view returns (address)",
]);
const univ2FactoryAbi = parseAbi(["function getPair(address, address) view returns (address)"]);
const univ2PairAbi = parseAbi(["function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)", "function token0() view returns (address)"]);
/** the slowest heartbeat among the feeds is 24 h; anything older than two of them is not a price */
const MAX_AGE_S = 48 * 3600;
/** Less than this many dollars of the priced-in token in a pool and its price is a leftover, not a market. */
const MIN_SPOT_USD = 1_000;

export interface FutarchyToken {
  address: Address;
  symbol: string;
  decimals: number;
}

export interface SpotVenue {
  name: string;
  address: Address;
  /** money per asset */
  price: number;
  /** money held by the venue, as a rough measure of how much the price means */
  moneyDepth: number;
}

export async function tokenInfo(client: PublicClient, address: Address): Promise<FutarchyToken> {
  const [symbol, decimals] = await Promise.all([
    withRetry(() => client.readContract({ address, abi: erc20FullAbi, functionName: "symbol" }), "symbol(" + address + ")"),
    withRetry(() => client.readContract({ address, abi: erc20FullAbi, functionName: "decimals" }), "decimals(" + address + ")"),
  ]);
  return { address, symbol, decimals: Number(decimals) };
}

/** Direct pools of two tokens: price of `a` in `b`, and how much `b` each holds. A pool with no liquidity is a leftover. */
export async function pairVenues(client: PublicClient, chainId: ChainId, a: FutarchyToken, b: FutarchyToken): Promise<SpotVenue[]> {
  const dex = getDex(chainId);
  const venues: SpotVenue[] = [];
  const scale = 10 ** (a.decimals - b.decimals);
  const concentrated = async (name: string, p: Address, sqrt: bigint) => {
    const [liq, t0, bal] = await Promise.all([
      withRetry(() => client.readContract({ address: p, abi: univ3PoolAbi, functionName: "liquidity" }), "liquidity(spot)"),
      withRetry(() => client.readContract({ address: p, abi: univ3PoolAbi, functionName: "token0" }), "token0(spot)"),
      withRetry(() => client.readContract({ address: b.address, abi: erc20FullAbi, functionName: "balanceOf", args: [p] }), "balanceOf(spot)"),
    ]);
    if (liq === 0n || sqrt === 0n) return;
    const raw = (Number(sqrt) / 2 ** 96) ** 2;
    venues.push({ name, address: p, price: (isAddressEqual(t0, a.address) ? raw : 1 / raw) * scale, moneyDepth: Number(formatUnits(bal, b.decimals)) });
  };
  if (dex.kind === "univ3") {
    for (const fee of [100, 500, 3000, 10000]) {
      const p = await withRetry(() => client.readContract({ address: dex.factory, abi: univ3FactoryAbi, functionName: "getPool", args: [a.address, b.address, fee] }), "getPool(spot)");
      if (isAddressEqual(p, zeroAddress)) continue;
      const s0 = await withRetry(() => client.readContract({ address: p, abi: univ3PoolAbi, functionName: "slot0" }), "slot0(spot)");
      await concentrated("Uniswap v3 " + fee / 10_000 + "%", p, s0[0]);
    }
  } else {
    const p = await withRetry(() => client.readContract({ address: dex.factory, abi: algebraFactoryLookupAbi, functionName: "poolByPair", args: [a.address, b.address] }), "poolByPair(spot)");
    if (!isAddressEqual(p, zeroAddress)) {
      const g = await withRetry(() => client.readContract({ address: p, abi: algebraPoolStateAbi, functionName: "globalState" }), "globalState(spot)");
      await concentrated(dex.name, p, g[0]);
    }
  }
  if (dex.v2Factory) {
    const pair = await withRetry(() => client.readContract({ address: dex.v2Factory!, abi: univ2FactoryAbi, functionName: "getPair", args: [a.address, b.address] }), "getPair(spot)");
    if (!isAddressEqual(pair, zeroAddress)) {
      const [[r0, r1], t0] = await Promise.all([
        withRetry(() => client.readContract({ address: pair, abi: univ2PairAbi, functionName: "getReserves" }), "getReserves"),
        withRetry(() => client.readContract({ address: pair, abi: univ2PairAbi, functionName: "token0" }), "token0(pair)"),
      ]);
      const aIs0 = isAddressEqual(t0, a.address);
      const ra = Number(formatUnits(aIs0 ? r0 : r1, a.decimals));
      const rb = Number(formatUnits(aIs0 ? r1 : r0, b.decimals));
      if (ra > 0 && rb > 0) venues.push({ name: "Uniswap v2", address: pair, price: rb / ra, moneyDepth: rb });
    }
  }
  return venues;
}

const real = (venues: SpotVenue[], usdOfB: number) => venues.filter((v) => v.moneyDepth * usdOfB >= MIN_SPOT_USD);

/** The venue holding the most of `b`, among those holding at least MIN_SPOT_USD of it. */
export function deepest(venues: SpotVenue[], usdOfB: number | undefined): SpotVenue | undefined {
  const ok = usdOfB === undefined ? [] : real(venues, usdOfB);
  return ok.length ? ok.reduce((x, v) => (v.moneyDepth > x.moneyDepth ? v : x)) : undefined;
}

export interface UsdPrice {
  usd: number;
  source: string;
  /** set when the price comes from a pool: the pool, the dollars of the other token in it, and the price in the dearest pool with real money */
  pool?: { address: Address; depthUsd: number; dearest: number };
  /** the feed price of the coin underneath: the token's own, or that of what its vault holds */
  coin?: number;
  /** that coin is a dollar coin whatever a feed says, because a savings dollar is made of one */
  dollar?: true;
}

/** The rate of a savings dollar. It began at one and only grows, so less than that is no answer: whoever says so makes a trade look small to a limit. */
function grown(rate: bigint, decimals: number, chainId: ChainId): bigint {
  if (rate < 10n ** BigInt(decimals)) throw new Error("the rate of the savings dollar on " + CHAIN_SHORT[chainId] + " cannot be read just now");
  return rate;
}

/** The best estimate of a token's price. Throws when nothing on-chain gives one. For limits use usdPerUnit(). `job`: which endpoints of Ethereum are asked about a token that comes from there. */
export async function usdPerToken(client: PublicClient, chainId: ChainId, token: Address, job: Job = "read"): Promise<UsdPrice> {
  const key = token.toLowerCase();
  const inner = VAULT_MONEY[chainId]?.[key];
  if (inner) {
    const [assets, base] = await Promise.all([withRetry(() => client.readContract({ address: token, abi, functionName: "convertToAssets", args: [10n ** 18n] }), "convertToAssets(" + token + ")"), usdPerToken(client, chainId, inner)]);
    return { usd: Number(formatUnits(grown(assets, 18, chainId), 18)) * base.usd, source: "its vault's rate x " + base.source, coin: base.coin, dollar: true };
  }
  const savings = SAVINGS_RATE[chainId]?.[key];
  if (savings) {
    const [rate, base] = await Promise.all([withRetry(() => client.readContract({ address: savings.provider, abi, functionName: "getConversionRate" }), "getConversionRate(" + savings.provider + ")"), usdPerToken(client, chainId, savings.dollar)]);
    return { usd: Number(formatUnits(grown(rate, 27, chainId), 27)) * base.usd, source: "Spark's swap rate x " + base.source, coin: base.coin, dollar: true };
  }
  const feed = USD_FEEDS[chainId]?.[key];
  if (feed) {
    const [d, r] = await Promise.all([withRetry(() => client.readContract({ address: feed, abi, functionName: "decimals" }), "decimals(feed)"), withRetry(() => client.readContract({ address: feed, abi, functionName: "latestRoundData" }), "latestRoundData(feed)")]);
    if (!(r[1] > 0n) || Date.now() / 1000 - clockAhead() - Number(r[3]) > MAX_AGE_S) throw new Error("the dollar price feed " + feed + " is stale or empty");
    const usd = Number(formatUnits(r[1], Number(d)));
    return { usd, source: "Chainlink", coin: usd };
  }
  // before its pools here, which are small: with a thousand dollars somebody could put any price into one
  const origin = BRIDGED_FROM[chainId]?.[key];
  if (origin) {
    const there = await usdPerToken(getPublicClient(origin.chainId, undefined, job) as PublicClient, origin.chainId, origin.token, job);
    return { ...there, source: there.source + " on Ethereum" };
  }
  const me = await tokenInfo(client, token);
  const pools: Array<{ usd: number; source: string; address: Address; depthUsd: number }> = [];
  for (const hub of SPOT_HUBS[chainId] ?? []) {
    if (isAddressEqual(hub, token) || !USD_FEEDS[chainId]?.[hub.toLowerCase()]) continue; // only against tokens with a feed, so this never loops
    const base = await usdPerToken(client, chainId, hub).catch((e: Error) => {
      if (/RPC failed after/.test(e.message)) throw e; // nobody has said that there is no price
      return undefined;
    });
    if (!base) continue; // its feed has stopped: the pools against the other one still say something
    const h = await tokenInfo(client, hub);
    for (const v of real(await pairVenues(client, chainId, me, h), base.usd)) pools.push({ usd: v.price * base.usd, source: v.name + " against " + h.symbol, address: v.address, depthUsd: v.moneyDepth * base.usd });
  }
  if (pools.length) {
    const { usd, source, address, depthUsd } = pools.reduce((x, p) => (p.depthUsd > x.depthUsd ? p : x));
    return { usd, source, pool: { address, depthUsd, dearest: Math.max(...pools.map((p) => p.usd)) } };
  }
  throw new Error("no on-chain dollar price for " + me.symbol + " (" + token + ") on chain " + chainId);
}

/**
 * What one whole savings dollar of a chain is changed for, in the coin that it is made from and with 27 decimals: by its own vault,
 * or by Spark on Optimism and Base.
 */
export async function savingsRate(client: PublicClient, chainId: ChainId): Promise<bigint> {
  const token = SEER_ADDRESSES[chainId].Collateral, spark = SAVINGS_RATE[chainId]?.[token.toLowerCase()];
  const rate = spark
    ? await withRetry(() => client.readContract({ address: spark.provider, abi, functionName: "getConversionRate" }), "getConversionRate(" + spark.provider + ")")
    : await withRetry(() => client.readContract({ address: token, abi, functionName: "convertToAssets", args: [10n ** 27n] }), "convertToAssets(" + token + ")");
  return grown(rate, 27, chainId);
}

// ---------------------------------------------------------------- what a limit counts a token as

/** A feed may lag the market by its deviation threshold (up to 2% here); a pool's price can be pushed before it is read. */
const FEED_MARGIN = 1.02;
const POOL_MARGIN = 1.05;
/** sUSDS when no chain answers: its worth on 22 December 2026, growing at 15% a year, far above any rate it has paid. */
const SUSDS_THEN = { usd: 1.1208, at: Date.UTC(2026, 11, 22), growth: 1.15 };
const SUSDS_ETHEREUM: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD";

/**
 * A price on the high side. Of several pools the dearest counts: anyone can open one with a low price in it and park money
 * there, and a trade would then look smaller than it is. A coin within a tenth of a dollar is a dollar coin and counts as a
 * whole one at least, and the one in a savings dollar always does: one endpoint alone must not be able to make a limit wide.
 */
function highSide(p: UsdPrice): { usd: number; source: string } {
  if (p.pool) return { usd: Math.max(p.usd, p.pool.dearest) * POOL_MARGIN, source: (p.pool.dearest > p.usd ? "the dearest of its pools" : p.source) + " + 5%" };
  if (p.coin !== undefined && (p.dollar || Math.abs(p.coin - 1) < 0.1)) return { usd: p.usd * Math.max(1, 1 / p.coin), source: p.source };
  return { usd: p.usd * FEED_MARGIN, source: p.source + " + 2%" };
}

/**
 * What two endpoints say. One that calls a coin three times too cheap would let three times the limit out of the wallet, and nothing else
 * would show it: only a savings dollar has a floor, and that is a fifth under what it is worth. So one more is asked, of those that check a
 * trade (config.ts), and the higher price counts, or the only one that there is.
 */
async function byTwo(client: PublicClient, chainId: ChainId, token: Address): Promise<{ usd: number; source: string } | undefined> {
  const both = [usdPerToken(client, chainId, token), usdPerToken(getPublicClient(chainId, rpcOf(client), "simulate") as PublicClient, chainId, token, "simulate")];
  const [one, two] = await Promise.all(both.map((p) => p.then(highSide, () => undefined)));
  return one && two ? (two.usd > one.usd ? two : one) : one ?? two;
}

async function limitValue(client: PublicClient, chainId: ChainId, token: Address, root: Address | undefined): Promise<{ usd: number; source: string } | undefined> {
  if (root && !isAddressEqual(root, token)) {
    // A complete set costs one unit of the root collateral and pays one, so no outcome token in it is worth more than that
    const factory = await withRetry(() => client.readContract({ address: token, abi, functionName: "factory" }), "factory(" + token + ")").catch(() => undefined);
    if (factory && isAddressEqual(factory, WRAPPED_1155_FACTORY)) {
      const top = await usdPerUnit(client, chainId, root);
      return top && { usd: top.usd, source: "an outcome token, so at most its collateral: " + top.source };
    }
  }
  const said = await byTwo(client, chainId, token);
  if (said || !SAVINGS_RATE[chainId]?.[token.toLowerCase()]) return said;
  try {
    const there = highSide(await usdPerToken(getPublicClient(1) as PublicClient, 1, SUSDS_ETHEREUM));
    return { usd: there.usd, source: there.source + " on Ethereum" };
  } catch {
    const years = Math.max(0, Date.now() - SUSDS_THEN.at) / (365 * 24 * 3600_000);
    return { usd: SUSDS_THEN.usd * SUSDS_THEN.growth ** years, source: "an upper estimate" };
  }
}

/** Long enough for one command, short enough for a program that runs for days. */
const KEPT_MS = 10 * 60_000;
const known = new Map<string, { at: number; value: Promise<{ usd: number; source: string } | undefined> }>();

/**
 * What one whole unit of `token` is worth in dollars, never underestimated; undefined when nothing can tell. For an
 * outcome token give `root`, the collateral at the root of its market's parents: it does not say itself what that is.
 * An answer is kept for ten minutes, "nothing can tell" is not.
 */
export function usdPerUnit(client: PublicClient, chainId: ChainId, token: Address, root?: Address): Promise<{ usd: number; source: string } | undefined> {
  const key = [chainId, token, root ?? ""].join(":").toLowerCase();
  const kept = known.get(key);
  if (kept && Math.abs(Date.now() - kept.at) < KEPT_MS) return kept.value;
  const value = limitValue(client, chainId, token, root).then((v) => {
    if (v && v.usd > 0 && Number.isFinite(v.usd)) return v;
    known.delete(key);
    return undefined;
  });
  known.set(key, { at: Date.now(), value });
  return value;
}

/**
 * The most of a token that `dollars` allow, for telling an agent a limit in the money it trades with. Rounded down, and 1%
 * under: the price moves between the plan and the trade, and a trade planned at the very limit would then be refused.
 */
export function unitsFor(dollars: number, usdOfOne: number): number {
  const units = (dollars / usdOfOne) * 0.99;
  if (!(units > 0) || !Number.isFinite(units)) return 0;
  const step = 10 ** (Math.floor(Math.log10(units)) - 3);
  return Number((Math.floor(units / step) * step).toPrecision(4));
}
