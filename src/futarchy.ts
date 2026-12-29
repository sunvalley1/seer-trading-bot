/**
 * Seer futarchy proposals: decision markets that price an asset in each possible world, instead of pricing the
 * chance of each answer. What one is, where it stands and what its pools are is in the shared picture (snapshot.ts, and
 * proposal.ts for its two families); here is what trading in one needs besides.
 *
 * A proposal (futarchy.seer.pm) has N answers to one question of the oracle and two kinds of money: an ASSET (e.g. PNK) and MONEY
 * (e.g. WETH). Splitting either one through the router makes one token of it per answer, and one for Invalid where there is a slot
 * for that; exactly one of them pays 1:1 when the answer is recorded. For each answer there is a pool that trades that answer's
 * asset against that answer's money, so its price is "money per asset, in the world where this answer wins". There is no pool for
 * Invalid, and no pool that prices the answers' chances at all.
 *
 * What a trade is, for a wallet holding money:
 *   buy  : split money, swap answer i's money for its asset. In world i the wallet ends with asset bought at the fill price; in
 *          every other world the other slots' money tokens pay back exactly the money split. A long position in the asset that
 *          exists only in world i.
 *   sell : split asset, swap answer i's asset for its money. The mirror image: the asset is sold at the fill in world i and comes
 *          back untouched in every other world. Needs the asset in the wallet.
 * Positions in different worlds share one split: the money split for world i and for world j is the same money.
 *
 * A proposal can hang on an answer of another one: a split then takes that answer's token instead of the plain money, and a merge or
 * a redemption gives it back (see `levels`).
 */
import { formatUnits, isAddressEqual, parseUnits, parseAbi, type Address, type PublicClient } from "viem";
import type { History, PoolActivity } from "./activity.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, WRAPPED_NATIVE, type ChainId } from "./config.js";
import type { ResolvedMarket } from "./market-ref.js";
import { deepest, pairVenues, usdPerToken, type FutarchyToken, type SpotVenue } from "./money.js";
import { asRecorded } from "./market-state.js";
import { quoted } from "./names.js";
import { TOO_SOON, wouldPay } from "./path.js";
import { anyPrice, type Order, type Pool, type Side } from "./pools.js";
import { readHoldings, readSnapshot, type ProposalSnapshot, type ReadOptions, type Wallet } from "./snapshot.js";

// ---------------------------------------------------------------- ABIs (from the verified sources)

export const futarchyProposalAbi = parseAbi(["function collateralToken2() view returns (address)", "function resolve()"]);

export const futarchyRouterAbi = parseAbi([
  "function conditionalTokens() view returns (address)",
  "function splitPosition(address proposal, address collateralToken, uint256 amount)",
  "function mergePositions(address proposal, address collateralToken, uint256 amount)",
  "function redeemPositions(address proposal, address collateralToken, uint256 amount)",
  "function redeemProposal(address proposal, uint256 amount1, uint256 amount2)",
]);

export const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256)"]);

/** Native token every buy leaves in the wallet for gas when it wraps some into the money token. */
const GAS_RESERVE: Partial<Record<ChainId, bigint>> = { 1: 10n ** 16n /* 0.01 ETH */, 100: 10n ** 17n /* 0.1 xDAI */, 8453: 5n * 10n ** 14n, 10: 5n * 10n ** 14n };
export const gasReserve = (chainId: ChainId): bigint => GAS_RESERVE[chainId] ?? 10n ** 16n;

/** Chains with futarchy contracts, the busiest first. */
export const FUTARCHY_CHAINS = [100, 1, 8453] as const satisfies readonly ChainId[];

/**
 * What every command does first with the market it was given (market-ref.ts): a futarchy proposal goes to `run` and the
 * command ends there; with an ordinary market this returns and the command goes on. A refusal prints one line.
 */
export async function ifFutarchy(found: ResolvedMarket, args: Record<string, unknown>, run: (client: PublicClient, chainId: ChainId, proposal: Address) => Promise<void>): Promise<void> {
  if (found.kind !== "futarchy") return;
  try {
    await run(getPublicClient(found.chainId, args.rpc as string | undefined) as PublicClient, found.chainId, found.address);
  } catch (e) {
    // a refusal of a money command says itself what the program ends with (Stop in exits.ts); viem puts the whole request behind its message
    const { message, shortMessage, code } = e as Error & { shortMessage?: string; code?: unknown };
    console.error("\n" + (typeof code === "number" ? message : (shortMessage || message).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join(" ")));
    process.exit(typeof code === "number" ? code : 1);
  }
  process.exit(0);
}

// ---------------------------------------------------------------- snapshot

/** `payoutReported`: the answer is recorded, so the slot that won can be redeemed and nothing can be traded any more. */
export type FutarchySnapshot = ProposalSnapshot & { payoutReported: boolean };

/** The shared picture of a proposal, for a command that has sent ordinary markets elsewhere already. */
export async function futarchySnapshot(client: PublicClient, chainId: ChainId, proposal: Address, o: ReadOptions = {}): Promise<FutarchySnapshot> {
  const s = await readSnapshot(client, chainId, proposal, o);
  if (s.kind !== "futarchy") throw new Error(proposal + " on " + CHAIN_SHORT[chainId] + " is an ordinary market, not a futarchy proposal.");
  return { ...s, payoutReported: s.winningSlot !== undefined };
}

/**
 * The slot that pays: the recorded one, or the one that the final answer will pay as soon as somebody records it. Undefined while the
 * answer can still change, and for "asked too early", which pays nobody: that question has to be asked again first.
 */
export function payingSlot(s: ProposalSnapshot): number | undefined {
  const { answer } = s.question;
  if (s.winningSlot !== undefined || !s.finalized || answer === undefined || answer === TOO_SOON) return s.winningSlot;
  const slot = wouldPay(s.path.levels[s.path.levels.length - 1], [answer])?.findIndex((x) => x > 0n) ?? -1;
  return slot < 0 ? undefined : slot;
}

// ---------------------------------------------------------------- the asset's own spot price

/**
 * The asset's unconditional price in money: the anchor every conditional price is compared with, and what --impact is a
 * percentage of. In order: both tokens' Chainlink dollar prices; the deepest direct pool, if it holds real money; both
 * tokens' dollar prices from wherever usdPerToken finds them. Otherwise NO reference: on 22 December 2026 the only
 * direct PNK/wstETH pool was an empty Uniswap v2 pair 130% above PNK's real price, which turned a pool 23% above spot
 * into one that looked 47% below it.
 */
export async function readSpot(client: PublicClient, chainId: ChainId, asset: FutarchyToken, money: FutarchyToken): Promise<{ venues: SpotVenue[]; reference?: SpotVenue }> {
  const usd = (t: Address) => usdPerToken(client, chainId, t).catch(() => undefined);
  const [direct, ua, um] = await Promise.all([pairVenues(client, chainId, asset, money), usd(asset.address), usd(money.address)]);
  const implied: SpotVenue | undefined = ua && um && um.usd > 0 ? { name: ua.source, address: ua.pool?.address ?? asset.address, price: ua.usd / um.usd, moneyDepth: (ua.pool?.depthUsd ?? 0) / um.usd } : undefined;
  const reference = implied && !ua?.pool ? implied : (deepest(direct, um?.usd) ?? implied);
  return { venues: implied && reference === implied ? [implied, ...direct] : direct, reference };
}

// ---------------------------------------------------------------- activity

/** The swap index behind futarchy.seer.pm: every swap of a pool with the wallet that sent it, a thousand to a request. */
const SWAP_INDEX = "https://api.futarchy.seer.pm/candles/graphql";

/**
 * Every swap there ever was in these pools of a proposal, from the site's own index. Its count equalled the chain's Swap events on a
 * pool with 990 of them, and it names the wallet that sent the trade, where the event names only who received the tokens (often a
 * router). What it calls the token in is what came out of the pool, so the side is told by the amounts: they have the event's signs,
 * plus for what went in. Throws when it does not answer, and for a chain it does not have, for which it would answer with the swaps of
 * Gnosis; then swapHistory() may still know them.
 */
export async function indexedSwaps(chainId: ChainId, pools: readonly Pool[]): Promise<History> {
  if (chainId !== 100 && chainId !== 1) throw new Error("the swap index of futarchy.seer.pm does not have " + CHAIN_SHORT[chainId]);
  let lastSwapAt: number | undefined;
  const perPool = await Promise.all(
    pools.map(async (p) => {
      const a: PoolActivity = { swaps: 0, buys: 0, sells: 0, volume: 0n, traders: new Set() }, money = p.token.address.toLowerCase() < p.quote.address.toLowerCase() ? "amount1" : "amount0";
      for (let after = ""; ; ) {
        const query = "{ swaps(first: 1000, orderBy: id, orderDirection: asc, where: { pool: \"" + p.address.toLowerCase() + "\", id_gt: \"" + after + "\" }) { id timestamp origin amount0 amount1 } }";
        const r = await fetch(SWAP_INDEX + (chainId === 100 ? "" : "?chainId=" + chainId), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(15_000) });
        const rows = ((await r.json()) as { data?: { swaps?: Array<{ id: string; timestamp: string; origin: string; amount0: string; amount1: string }> } }).data?.swaps;
        if (!rows) throw new Error("the swap index of futarchy.seer.pm did not answer");
        for (const x of rows) {
          // the index scales every wrapped token by the 18 decimals it reports; volume is in the collateral's base units
          const paid = parseUnits(x[money], 18);
          a.swaps++;
          if (paid > 0n) a.buys++;
          else a.sells++;
          a.volume += paid < 0n ? -paid : paid;
          a.traders.add(x.origin.toLowerCase());
          lastSwapAt = Math.max(lastSwapAt ?? 0, Number(x.timestamp));
        }
        if (rows.length < 1000) return a;
        after = rows[rows.length - 1].id;
      }
    }),
  );
  return { perPool, lastSwapAt, source: "futarchy.seer.pm's swap index" };
}

// ---------------------------------------------------------------- balances

export interface FutarchyBalances extends Wallet {
  /** plain collateral in the wallet */
  asset: bigint;
  money: bigint;
  /** wrapped tokens per slot */
  assetSlots: bigint[];
  moneySlots: bigint[];
  /** what a split of level l pulls, root first: the plain collateral at the root, then the parent answer's token */
  assetSources: bigint[];
  moneySources: bigint[];
}

/** The token a split of level `l` takes for one collateral. */
export function sourceToken(snap: ProposalSnapshot, l: number, money: boolean): Address {
  if (l === 0) return money ? snap.money.address : snap.asset.address;
  const up = snap.levels[l - 1];
  return (money ? up.moneyTokens : up.assetTokens)[snap.levels[l].parentSlot ?? 0];
}

/** The same wallet by slot, for a picture that was read with an account: `snap.wallet`. */
export function balancesIn(snap: ProposalSnapshot, w: Wallet): FutarchyBalances {
  const sources = (money: boolean) => snap.levels.map((_, l) => w.held(sourceToken(snap, l, money)));
  return { ...w, asset: w.held(snap.asset.address), money: w.held(snap.money.address), assetSlots: snap.assetTokens.map(w.held), moneySlots: snap.moneyTokens.map(w.held), assetSources: sources(false), moneySources: sources(true) };
}

/** What the wallet holds now, read afresh. `held` in it answers for every token of every level. */
export const futarchyBalances = async (client: PublicClient, snap: ProposalSnapshot, account: Address): Promise<FutarchyBalances> =>
  balancesIn(snap, await readHoldings(client, snap.chainId, account, snap.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens]), [snap.asset.address, snap.money.address]));

const minOf = (xs: bigint[]) => xs.reduce((a, x) => (x < a ? x : a), xs[0] ?? 0n);

/** Complete sets of each collateral the wallet could merge back 1:1 right now. */
export function mergeable(b: FutarchyBalances): { asset: bigint; money: bigint } {
  return { asset: minOf(b.assetSlots), money: minOf(b.moneySlots) };
}

/** Whether money can be topped up from native ETH: true when the money token is the chain's wrapped native token. */
export function wrapsNative(snap: ProposalSnapshot): boolean {
  const w = WRAPPED_NATIVE[snap.chainId];
  return !!w && isAddressEqual(w, snap.money.address);
}

// ---------------------------------------------------------------- quotes

/**
 * A swap at answer `i`, for quoteAll(): `buy` pays its money for its asset, `sell` the other way round. The price limit is far away,
 * so what the whole fill costs against the pool's price has to be judged by whoever asks. The answer must have a pool.
 */
export const swapAt = (snap: ProposalSnapshot, i: number, side: Side, amount: { amountIn: bigint } | { amountOut: bigint }): Order => ({ pool: snap.pools[i]!, side, ...amount, worst: anyPrice(snap.pools[i]!, side) });

// ---------------------------------------------------------------- maths

/** Log-space blend of two prices: own^w * market^(1-w). The geometric analogue of the log-opinion pool in trade.ts. */
export function blendPrice(own: number, market: number, w: number): number {
  if (!(market > 0)) return own;
  if (!(own > 0)) return market;
  return Math.pow(own, w) * Math.pow(market, 1 - w);
}

/**
 * Full-Kelly fraction of wealth for a bet whose return R (per unit staked, in the one world where it exists) has mean
 * `mu` and standard deviation `sigma * (1 + mu)`: s* = mu / E[R^2]. The other worlds pay back the stake whatever s is,
 * so the answer's probability drops out: it scales the expected value, not the optimal fraction.
 */
export function kellyFraction(mu: number, sigma: number): number {
  if (!(mu > 0)) return 0;
  const v = sigma * sigma * (1 + mu) * (1 + mu) + mu * mu;
  return v > 0 ? mu / v : 0;
}

/** Money-per-asset prices run from millionths of an ETH (PNK) to thousands of dollars (WETH). */
export function fmtPrice(x: number | undefined): string {
  return x === undefined || !Number.isFinite(x) ? "-" : x >= 0.001 && x < 1e6 ? String(Number(x.toPrecision(5))) : x.toExponential(4);
}

/** An amount with enough digits to be typed back: 0.0169 GNO must not print, or be queued, as 0. */
export function fmtAmount(x: number, digits = 6): string {
  if (!(Math.abs(x) > 0) || !Number.isFinite(x)) return "0";
  const d = Math.max(0, Math.min(18, digits - 1 - Math.floor(Math.log10(Math.abs(x)))));
  const t = x.toFixed(d);
  return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
}

export function pctVs(x: number | undefined, ref: number | undefined): string {
  if (x === undefined || ref === undefined || !(ref > 0)) return "";
  const d = (x / ref - 1) * 100;
  return (d >= 0 ? "+" : "") + d.toFixed(1) + "%";
}

export const iso = (ts: number) => new Date(ts * 1000).toISOString().replace(".000Z", "Z");

export function futarchyUrl(proposal: Address): string {
  // the site prerenders /markets/<address> only for the proposals in its own list; this form opens any proposal
  return "https://futarchy.seer.pm/market?proposalId=" + proposal;
}

// ---------------------------------------------------------------- description

/**
 * The wallet's position on one proposal. While its answer can still change: what each answer would leave it with, at the pools' prices.
 * After that only the one that won counts, recorded or not, because redeem records it itself. `spotRef`: the asset's price without a condition.
 */
export function describeFutarchyBook(snap: ProposalSnapshot, b: FutarchyBalances, spotRef?: number): string {
  const lines: string[] = [];
  const A = snap.asset;
  const M = snap.money;
  const fa = (x: bigint) => Number(formatUnits(x, A.decimals));
  const fm = (x: bigint) => Number(formatUnits(x, M.decimals));
  const sets = mergeable(b), won = payingSlot(snap);
  const line = (what: string, more = "") => "`npm run " + what + " -- " + snap.proposal + " --chain " + snap.chainId + more + "`", up = snap.levels.length > 1 ? " tokens of the proposal above" : "";
  lines.push("  " + snap.name.slice(0, 110));
  lines.push("  " + futarchyUrl(snap.proposal) + "   (chain " + snap.chainId + ")");
  lines.push("  wallet: " + fm(b.money).toFixed(6) + " " + M.symbol + ", " + fmtAmount(fa(b.asset)) + " " + A.symbol + ", " + Number(formatUnits(b.native, 18)).toFixed(6) + " " + NATIVE_SYMBOL[snap.chainId]);
  const held = b.assetSlots.some((x) => x > 0n) || b.moneySlots.some((x) => x > 0n);
  if (!held) {
    lines.push("  no position on this proposal");
    return lines.join("\n");
  }
  if (asRecorded(snap.path).path.dead !== undefined) {
    lines.push("    It pays nothing any more, because the one above it ended another way. What that one pays is cashed in with " + line("redeem"));
    return lines.join("\n");
  }
  if (won !== undefined) {
    const pays = [b.assetSlots[won] > 0n ? fmtAmount(fa(b.assetSlots[won])) + " " + A.symbol : "", b.moneySlots[won] > 0n ? fmtAmount(fm(b.moneySlots[won])) + " " + M.symbol : ""].filter(Boolean).join(" and ");
    lines.push("    " + (snap.hasInvalidSlot && won === snap.invalidPays ? "It ended as Invalid" : quoted(snap.slotNames[won]) + " won") + (snap.winningSlot === undefined ? ", and nobody has recorded that yet. " : ". ") + (pays ? pays + up + " can be cashed in: " + line("redeem") : "The wallet holds nothing that pays then."));
    return lines.join("\n");
  }
  const w = Math.max(10, ...snap.answers.map((a) => Math.min(a.length, 30)));
  lines.push("    " + "slot".padEnd(w) + ("cond " + A.symbol).padStart(16) + ("cond " + M.symbol).padStart(16) + "   worth in that world (" + M.symbol + ", " + A.symbol + " at its pool price)");
  for (let s = 0; s < snap.slots; s++) {
    const label = snap.slotNames[s].slice(0, 30).padEnd(w);
    const pool = snap.pools[s]?.price, price = pool ?? spotRef;
    const worth = fm(b.moneySlots[s]) + fa(b.assetSlots[s]) * (price ?? 0);
    lines.push("    " + label + fmtAmount(fa(b.assetSlots[s])).padStart(16) + fm(b.moneySlots[s]).toFixed(6).padStart(16) + "   " + worth.toFixed(6) + (pool !== undefined || !b.assetSlots[s] ? "" : price === undefined ? "  (without its " + A.symbol + ", which nothing prices)" : "  (" + A.symbol + " at its plain price: there is no pool here)"));
  }
  lines.push("    complete sets that merge back now: " + fmtAmount(fa(sets.asset)) + " " + A.symbol + ", " + fm(sets.money).toFixed(6) + " " + M.symbol + up + "   (what a swap back adds to that says " + line("unwind", " --dry-run") + ")");
  lines.push("    " + (snap.state.oracle || "Its answer is not final yet."));
  return lines.join("\n");
}

/** What redeeming would pay the wallet now (resolved, or finalized and resolvable); undefined when that is nothing. `brings`: the coins with something. */
export async function futarchyRedeemable(client: PublicClient, chainId: ChainId, proposal: Address, account: Address): Promise<{ name: string; expected: string; brings: Array<{ token: Address; amount: number }> } | undefined> {
  const snap = await futarchySnapshot(client, chainId, proposal, { leaving: true }), slot = payingSlot(snap);
  if (slot === undefined) return undefined;
  const b = await futarchyBalances(client, snap, account);
  const each = ([[snap.asset, b.assetSlots[slot]], [snap.money, b.moneySlots[slot]]] as const).map(([c, x]) => ({ token: c.address, symbol: c.symbol, amount: Number(formatUnits(x, c.decimals)) }));
  if (!each.some((c) => c.amount)) return undefined;
  return { name: snap.name, expected: each.map((c) => fmtAmount(c.amount) + " " + c.symbol).join(" + "), brings: each.filter((c) => c.amount) };
}
