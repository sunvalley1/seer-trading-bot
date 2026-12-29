/** One market as Seer's reading contract tells it, and what gas costs. */
import type { Address, PublicClient } from "viem";
import { marketViewAbi } from "./abis.js";
import { SEER_ADDRESSES, type ChainId } from "./config.js";

/**
 * Everything MarketView knows about a market: name, outcomes, wrapped outcome tokens, collateral, payout state, and its
 * questions as the oracle has them now (a question that was asked again is already followed to the one that counts).
 *
 * `factory` is the one that made the market. It decides which money a market without a parent is made from, and MarketView
 * takes our word for it: with the ordinary factory, a Circles market would be reported as made from sDAI.
 */
export async function readMarket(client: PublicClient, chainId: ChainId, market: Address, factory: Address = SEER_ADDRESSES[chainId].MarketFactory) {
  return client.readContract({
    address: SEER_ADDRESSES[chainId].MarketView,
    abi: marketViewAbi,
    functionName: "getMarket",
    args: [factory, market],
  });
}

export type MarketInfo = Awaited<ReturnType<typeof readMarket>>;

/**
 * Minimum priority fee per chain. Gnosis validators ignore transactions tipping under 1 gwei, so a public RPC's
 * estimate can leave a transaction pending forever there. Other chains use the RPC's estimate as-is.
 */
export const TIP_FLOOR: Partial<Record<ChainId, bigint>> = { 100: 1_000_000_000n, 1: 50_000_000n };

export async function estimateFees(client: PublicClient, chainId: ChainId): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  const fees = await client.estimateFeesPerGas();
  let maxFeePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
  let maxPriorityFeePerGas = fees.maxPriorityFeePerGas ?? 0n;
  const floor = TIP_FLOOR[chainId];
  if (floor && maxPriorityFeePerGas < floor) {
    const block = await client.getBlock();
    maxPriorityFeePerGas = floor;
    maxFeePerGas = (block.baseFeePerGas ?? 0n) * 2n + floor;
  }
  // Ethereum's base fee can rise 12.5% a block; viem's estimate leaves 20% headroom, which a busy minute exhausts and
  // the transaction then waits. Twice the base fee plus the tip costs nothing extra (only the base fee is burned).
  if (Number(chainId) === 1) {
    const block = await client.getBlock();
    const headroom = (block.baseFeePerGas ?? 0n) * 2n + maxPriorityFeePerGas;
    if (maxFeePerGas < headroom) maxFeePerGas = headroom;
  }
  return { maxFeePerGas, maxPriorityFeePerGas };
}

/** Unix seconds -> ISO 8601 without the milliseconds. */
export function iso(ts: number): string {
  return new Date(ts * 1000).toISOString().replace(".000Z", "Z");
}
