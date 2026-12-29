import { erc20Abi, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { awake } from "./awake.js";
import { canSignFor } from "./botkey.js";
import { SEER_ADDRESSES, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { AGENT } from "./env.js";
import { noteFee } from "./network-fee.js";
import { endStep, stepOf } from "./steps.js";
import { forWallet } from "./words.js";

type ReceiptReader = Pick<PublicClient, "getChainId" | "waitForTransactionReceipt"> & Partial<Pick<PublicClient, "getTransaction">>;

/**
 * Errors that mean "the endpoint did not answer", as opposed to "the endpoint answered and the answer was no".
 * Rate limits, timeouts and dropped connections are worth waiting out: the transaction is already on its way,
 * and giving up early turns a confirmed transaction into an aborted trade (which is what happened to the first
 * scheduled Astra trade, whose approval had confirmed while the public RPC was refusing receipt reads).
 */
const RETRYABLE = /429|5\d\d|rate ?limit|capacity|exceeded|too many requests|request failed|requested resource not found|could not be found|not found|timeout|timed out|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|fetch failed|network|LimitExceeded|-32005|-32016|-32029|-32000/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The endpoint answers, and it says that the transaction is in no block. That is no slow endpoint: with too small a fee, or when no other node was told of it, it can stay so for days. */
class InNoBlock extends Error {
  constructor(readonly from: Address, readonly minutes: number) {
    super("no block has taken it in " + minutes + " minutes");
  }
}

/** Keeps asking one reader for the receipt while it only fails for endpoint reasons, up to a time budget. */
async function patiently(reader: ReceiptReader, query: Parameters<ReceiptReader["waitForTransactionReceipt"]>[0], log: (line: string) => void, label: string, budgetMs: number): Promise<TransactionReceipt> {
  const start = awake();
  for (let attempt = 1; ; attempt++) {
    try {
      return await reader.waitForTransactionReceipt(query);
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      if (!RETRYABLE.test(msg)) throw e;
      // "in no block yet" and "no answer" are two things, and the endpoint is asked which of them it is
      const tx = await reader.getTransaction?.({ hash: query.hash }).catch(() => undefined), waits = tx?.blockNumber === null;
      if (awake() - start > budgetMs) throw waits ? new InNoBlock(tx!.from, Math.max(1, Math.round((awake() - start) / 60_000))) : e;
      if (attempt === 1) {
        const notYet = waits || (e as Error)?.name === "WaitForTransactionReceiptTimeoutError";
        log(`  ${query.hash} ${notYet ? "is sent and not in a block yet" : "is sent, and the " + label + " endpoint does not answer just now (" + msg.split("\n")[0].slice(0, 80) + ")"}; still waiting for it. Nothing is sent again.`);
      }
      await sleep(Math.min(15_000, 3_000 * attempt));
    }
  }
}

/**
 * Retry only receipt reads, never the transaction that has already been submitted. A step of this command (steps.ts) gets its end written down.
 * `agentId`: whose wallet has sent it, for the command that clears the way when no block takes it.
 */
export async function waitForReceipt(
  primary: ReceiptReader,
  fallback: ReceiptReader,
  chainId: ChainId,
  hash: Hex,
  log: (line: string) => void = () => {},
  agentId = AGENT,
): Promise<TransactionReceipt> {
  const own = stepOf(hash);
  // In a browser wallet a person can cancel a transaction or put another in its place. viem then returns the receipt of that
  // other one, which says "success" although the trade never happened. Only a higher fee leaves it the same trade.
  let instead: Hex | undefined;
  const query: Parameters<ReceiptReader["waitForTransactionReceipt"]>[0] = { hash, timeout: 120_000, retryCount: 12, retryDelay: 2_000, onReplaced: (r) => (instead = r.reason === "repriced" ? undefined : r.transaction.hash) };
  let receipt: TransactionReceipt;
  try {
    receipt = await patiently(primary, query, log, "primary", 180_000);
  } catch (first) {
    const waits = first instanceof InNoBlock ? first : undefined;
    log(waits ? `  ${waits.message}; asking the chain's default RPC, too.` : `  Receipt lookup failed; checking the same transaction ${hash} through the chain's default RPC.`);
    try {
      if ((await fallback.getChainId()) !== chainId) throw new Error("Receipt fallback is on the wrong chain");
      // an endpoint that is behind says of a transaction which is long done that it waits, so the other one is asked, but not for as long again
      receipt = await patiently(fallback, waits ? { ...query, timeout: 20_000 } : query, log, "default", waits ? 0 : 180_000);
    } catch (cause) {
      const why = ((cause as Error)?.message ?? String(cause)).split("\n")[0].slice(0, 160);
      log(`  receipt lookups exhausted: ${why}`);
      throw new Error(
        `Transaction ${hash} was submitted, but its receipt could not be verified${waits ? ": " + waits.message + ", so it still waits, and what this wallet sends after it waits behind it" : ""}. ` +
          "Do not rerun the trade: check this hash and the wallet balances before continuing." +
          (waits ? " If it does not move, " + (canSignFor(waits.from) ? "clear it: npm run unstick -- " + forWallet(Number(chainId), waits.from, agentId) + " --dry-run" : "open your wallet and look under Activity: \"Speed up\" sends it again with a higher fee, \"Cancel\" takes it back.") : ""),
        { cause },
      );
    }
  }
  await noteFee(chainId, receipt, { log });
  if (own) endStep(own.step, instead ? "taken back" : receipt.status === "success" ? "done" : "failed", receipt.transactionHash, instead || receipt.status !== "success" ? undefined : asText(tokenChanges(receipt.logs ?? [], own.wallet)));
  if (instead) throw new Error(`Transaction ${hash} never happened: it was cancelled or replaced by ${instead}. Check the wallet before you continue.`);
  if (receipt.status !== "success") throw new Error(`Transaction ${receipt.transactionHash} reverted`);
  return receipt;
}
/** Such changes as they are written down: JSON has no numbers of this size. */
export const asText = (changes: Record<string, bigint>): Record<string, string> => Object.fromEntries(Object.entries(changes).map(([token, by]) => [token, String(by)]));

/** The chains' own coins as tokens. Making them from the coin, or the coin from them, is no transfer: their contract tells it in words of its own. */
const WRAPPED = new Set(Object.values(WRAPPED_NATIVE).map((a) => a.toLowerCase()));
const wrapAbi = parseAbi(["event Deposit(address indexed dst, uint256 wad)", "event Withdrawal(address indexed src, uint256 wad)"]);

/** What a wallet's token balances changed by, from the event logs of a transaction; the keys are lower-case addresses. */
export function tokenChanges(logs: ReadonlyArray<{ address: Address; topics: readonly Hex[]; data: Hex }>, wallet: Address, changes: Record<string, bigint> = {}): Record<string, bigint> {
  const own = wallet.toLowerCase();
  vaultChanges(logs, own, changes);
  for (const { address, args } of parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: logs as never }) as unknown as Array<{ address: Address; args: { from: Address; to: Address; value: bigint } }>) {
    const change = (args.to.toLowerCase() === own ? args.value : 0n) - (args.from.toLowerCase() === own ? args.value : 0n);
    if (change) changes[address.toLowerCase()] = (changes[address.toLowerCase()] ?? 0n) + change;
  }
  for (const { address, eventName, args } of parseEventLogs({ abi: wrapAbi, logs: logs as never }) as unknown as Array<{ address: Address; eventName: string; args: { dst?: Address; src?: Address; wad: bigint } }>) {
    // any contract can write such a line about itself
    if (!WRAPPED.has(address.toLowerCase()) || (args.dst ?? args.src)?.toLowerCase() !== own || !args.wad) continue;
    changes[address.toLowerCase()] = (changes[address.toLowerCase()] ?? 0n) + (eventName === "Deposit" ? args.wad : -args.wad);
  }
  return changes;
}

/**
 * sDAI on Ethereum writes no transfer when it is made from DAI or taken back, only the line of a vault, so without this it would look
 * as if the DAI was gone and nothing had come for it. The one on Gnosis writes both, and must not be counted twice.
 */
const NO_TRANSFER = SEER_ADDRESSES[1].Collateral.toLowerCase();
const vaultAbi = parseAbi(["event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)", "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)"]);
function vaultChanges(logs: ReadonlyArray<{ address: Address; topics: readonly Hex[]; data: Hex }>, own: string, changes: Record<string, bigint>): void {
  for (const { address, eventName, args } of parseEventLogs({ abi: vaultAbi, logs: logs as never }) as unknown as Array<{ address: Address; eventName: string; args: { owner: Address; shares: bigint } }>)
    if (address.toLowerCase() === NO_TRANSFER && args.owner.toLowerCase() === own && args.shares) changes[NO_TRANSFER] = (changes[NO_TRANSFER] ?? 0n) + (eventName === "Deposit" ? args.shares : -args.shares);
}
