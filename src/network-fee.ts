/**
 * What the network takes for a transaction: money that leaves an agent's wallet like any other, so it goes into the agent's record of
 * what is spent (limits.ts) and counts for its day. It is read from the receipt and never estimated. Exits, redemptions, changes of
 * money and the way back of it are written down as well; no limit ever stops those.
 */
import { formatEther, type PublicClient, type TransactionReceipt } from "viem";
import { eachClient, getPublicClient } from "./clients.js";
import { NATIVE_SYMBOL, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { keepsFeesOf, recordFee } from "./limits.js";
import { usdPerToken } from "./money.js";
import { count, written } from "./words.js";

/** The dollar price of the coin that pays for gas, asked once per run. */
const coinPrice = new Map<ChainId, Promise<number | undefined>>();
export function coinUsd(client: PublicClient, chainId: ChainId): Promise<number | undefined> {
  const kept = coinPrice.get(chainId) ?? usdPerToken(client, chainId, WRAPPED_NATIVE[chainId]!).then((p) => p.usd, () => (coinPrice.delete(chainId), undefined));
  coinPrice.set(chainId, kept);
  return kept;
}

/** All that a mined transaction has cost. On Optimism and Base the receipt names a second fee, for writing it down on Ethereum. */
export function paidFor(receipt: Pick<TransactionReceipt, "gasUsed" | "effectiveGasPrice">): bigint {
  const { l1Fee } = receipt as { l1Fee?: string | bigint | null };
  return receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n) + BigInt(l1Fee ?? 0);
}

/** A fee as a person reads it: "0.00000025 ETH (less than a cent)", "0.0021 ETH ($6.30)". */
export const feeText = (coin: number, chainId: ChainId, usd: number | undefined): string =>
  written(Number(coin.toPrecision(2))) + " " + NATIVE_SYMBOL[chainId] + (usd === undefined ? "" : " (" + (usd < 0.01 ? "less than a cent" : "$" + usd.toFixed(2)) + ")");

/** The line that says what the network will take, before anything is sent. `asks`: so many times a browser wallet will ask for a confirmation. */
export const feesLine = (fee: { coin: number; usd?: number }, chainId: ChainId, asks: number): string => "FEES     about " + feeText(fee.coin, chainId, fee.usd) + " for the network" + (asks ? ", and your wallet asks you " + count(asks, "time") : "");

/** What one coin counts as when nothing says its price just now: rather too much than too little. The coin of Gnosis is a dollar. No endpoint is believed that says more. */
const AT_MOST_USD = (chainId: ChainId): number => (chainId === 100 ? 1.05 : 10_000);

/** A fee of more dollars than that is not believed of one endpoint alone. */
const DEAR_USD = 1;
const sleep = (ms: number) => new Promise<undefined>((r) => setTimeout(r, ms));
/**
 * What a transaction has cost, by its receipt. That is the word of one endpoint, and with one wrong number in it an agent would not trade
 * for a day. So a high one is asked of all, and what most of them say counts. They may be a block or two behind.
 */
async function tookBy(chainId: ChainId, receipt: TransactionReceipt, price: number): Promise<bigint> {
  const said = paidFor(receipt), hash = receipt.transactionHash;
  if (Number(formatEther(said)) * price <= DEAR_USD) return said;
  for (let look = 1; ; look++, await sleep(2_000)) {
    const notYet = (e: Error) => (e.name === "TransactionReceiptNotFoundError" ? null : undefined);
    const answers = await Promise.all(eachClient(chainId, undefined, "read").map(({ client }) => Promise.race([client.getTransactionReceipt({ hash }).then(paidFor, notYet), sleep(4_000)])));
    const all = answers.filter((x) => typeof x === "bigint").sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (all.length > 1 || !answers.includes(null) || look === 4) return all[Math.floor((all.length - 1) / 2)] ?? said;
  }
}
/**
 * Writes down what a mined transaction has cost, once, whoever looks at it how often, in the record of the agent that the wallet
 * belongs to; for the wallet of a person nothing is written. It never throws: a trade that has begun is not given up for this.
 * `at`: when it was sent, for one that is looked at later. Returns what it was.
 */
export async function noteFee(chainId: ChainId, receipt: TransactionReceipt, o: { client?: PublicClient; at?: string; log?: (line: string) => void } = {}): Promise<bigint> {
  let took = 0n;
  try {
    took = paidFor(receipt);
    if (!receipt.from || !keepsFeesOf(receipt.from)) return took;
    const price = Math.min((await coinUsd(o.client ?? (getPublicClient(chainId) as PublicClient), chainId)) ?? Infinity, AT_MOST_USD(chainId)), coin = Number(formatEther((took = await tookBy(chainId, receipt, price))));
    recordFee({ at: o.at, chain: Number(chainId), wallet: receipt.from, hash: receipt.transactionHash, coin, usd: Number((coin * price).toPrecision(6)) });
  } catch (e) {
    o.log?.("  what the network took for " + receipt.transactionHash + " could not be written down: " + (e as Error).message.split("\n")[0]);
  }
  return took;
}
