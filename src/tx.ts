/**
 * Simulate -> send -> wait until it is mined, with the chain's fee floor. Throws a sentence on everything else.
 *
 * A transaction that is not mined soon is no riddle: the chain is asked what is the matter (fate.ts), and what this bot has signed
 * itself it helps along, first by handing the same transaction to every endpoint again, then by sending the same call under the same
 * number with a higher fee. Of all that carry one number the chain takes one, so there is never a second trade.
 */
import { createPublicClient, encodeFunctionData, formatEther, formatGwei, http, keccak256, parseEther, type Abi, type Address, type Hex, type LocalAccount, type PublicClient, type TransactionReceipt, type WalletClient } from "viem";
import { awake } from "./awake.js";
import { chainTime } from "./clock.js";
import { CHAINS, MAX_TX_GAS, PRIVATE_BROADCAST_RPC, type ChainId } from "./config.js";
import { checkedRpcUrls, rpcOf } from "./clients.js";
import { isTransportError, swapDeadline, withRetry } from "./dex.js";
import { countsOf, fateOf, nextNumber, type Fate } from "./fate.js";
import { AGENT } from "./env.js";
import { spendStands } from "./limits.js";
import { answerOf, setPendingLabel } from "./metamask-bridge.js";
import { estimateFees, TIP_FLOOR } from "./market-view.js";
import { coinUsd, feeText, noteFee } from "./network-fee.js";
import { feeCoins } from "./newest.js";
import { asSent } from "./pools.js";
import { asText, tokenChanges } from "./receipt.js";
import { keepTurn } from "./sending.js";
import { whyReverted } from "./simulate.js";
import { beginStep, endStep, isPermission, noteHash, noteNumber, onlyPrepared, Stopped, type Step } from "./steps.js";
import { forWallet } from "./words.js";

export interface ContractCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

export interface TxResult {
  hash: Hex;
  receipt: TransactionReceipt;
  /** What the wallet's token balances changed by; the keys are lower-case addresses. Count this, not what was quoted. */
  changes: Record<string, bigint>;
}

export type TxLogger = (line: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Offered {
  took: number;
  /** no answer, so it may have passed it on all the same */
  unsure: number;
  /** not even reached, so it cannot have it */
  cut: number;
  refused: string[];
  /** one of them said no for a reason that may be gone in a few seconds: too many requests, or a fee that has just risen */
  passing: boolean;
}
/** No connection was made. A free endpoint that is gone for good says this every time, and must not turn the plain no of all others into a perhaps. */
const NOT_REACHED = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETDOWN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)$/;
/** What each endpoint made of a signed transaction. */
export async function offer(chainId: ChainId, urls: readonly string[], serializedTransaction: Hex): Promise<Offered> {
  const answers: Offered = { took: 0, unsure: 0, cut: 0, refused: [], passing: false };
  await Promise.all(
    urls.map(async (url) => {
      const client = createPublicClient({ chain: CHAINS[chainId], transport: http(url, { retryCount: 0 }) });
      /** one of the two tries ended without an answer */
      let maybe = false;
      for (let tries = 1; ; tries++) {
        try {
          const hash = await client.sendRawTransaction({ serializedTransaction });
          if (!/^0x[0-9a-f]{64}$/i.test(hash ?? "")) throw new Error("an empty answer");
          return void answers.took++;
        } catch (e) {
          const causes: Array<{ code?: unknown; status?: number; details?: string; message?: string; cause?: unknown }> = [];
          for (let x = e as (typeof causes)[number] | undefined; x; x = x.cause as typeof x) causes.push(x);
          const why = (causes.map((x) => x.details).find(Boolean) ?? causes[0].message ?? "").split("\n")[0];
          if (/already ?known|already imported|already exists|known transaction/i.test(why)) return void answers.took++;
          const code = causes.map((x) => x.code).find((c) => typeof c === "number");
          const status = causes.map((x) => x.status).find((s) => typeof s === "number") ?? 0;
          const cut = causes.some((x) => NOT_REACHED.test(String(x.code)));
          // "nonce too low" (OldNonce on Gnosis) is also the answer when the first try got through and is mined by now
          const used = /nonce too low|OldNonce/i.test(why);
          const silent = !cut && (code === -32603 || (code === undefined && !(status >= 400 && status < 500)));
          const passing = status === 403 || status === 429 || code === -32005 || /rate.?limit|too many|per second|busy|less than block base fee|fee.?too.?low/i.test(why);
          maybe ||= used || silent;
          if (tries === 1 && (silent || cut || passing)) {
            await sleep(200);
            continue;
          }
          if (maybe) answers.unsure++;
          else if (cut) answers.cut++;
          if (passing) answers.passing = true;
          return void answers.refused.push(new URL(url).host + " (" + why.slice(0, 70) + ")");
        }
      }
    }),
  );
  return answers;
}

/**
 * Pushes one signed transaction to every endpoint. Where the chain has private endpoints (PRIVATE_BROADCAST_RPC: Ethereum), it goes only
 * to those, and to the public ones only if none of them takes it: a swap in Ethereum's public mempool can be sandwiched for up to its
 * slippage tolerance. `openly`: to the public ones as well, for a call that nobody can gain by.
 */
async function broadcastEverywhere(chainId: ChainId, rpc: string | undefined, serializedTransaction: Hex, log: TxLogger, openly = false): Promise<Offered & { of: number }> {
  const privateUrls = PRIVATE_BROADCAST_RPC[chainId] ?? [];
  let p: Offered = { took: 0, unsure: 0, cut: 0, refused: [], passing: false };
  if (privateUrls.length) {
    p = await offer(chainId, privateUrls, serializedTransaction);
    if (p.took && !openly) {
      log("  sent privately (" + p.took + " of " + privateUrls.length + " MEV-protected endpoints)" + (p.refused.length ? "; refused by " + p.refused.join("; ") : ""));
      return { ...p, of: privateUrls.length };
    }
    if (!openly) log("  no MEV-protected endpoint accepted the transaction (" + p.refused.join("; ") + "); sending it to the public endpoints");
  }
  const urls = await checkedRpcUrls(chainId, rpc);
  const a = await offer(chainId, urls, serializedTransaction);
  const all = { took: a.took + p.took, unsure: a.unsure + p.unsure, cut: a.cut + p.cut, refused: [...p.refused, ...a.refused], passing: a.passing || p.passing, of: urls.length + privateUrls.length };
  if (all.took ? a.refused.length : all.unsure) log(all.took ? "  accepted by " + a.took + " of " + urls.length + " endpoints; refused by " + a.refused.join("; ") : "  no endpoint has confirmed that it has the transaction, but it may be on its way; looking for " + keccak256(serializedTransaction) + ". Not accepted by " + a.refused.join("; "));
  return all;
}

/**
 * What `gas` costs at this moment, in the chain's own coin and in dollars (undefined when nothing prices the coin). For a plan
 * take the gas a simulation has used: about 0.4M for a swap with its approval, up to 13M for the first mint of a big market.
 * On Optimism and Base the fee for Ethereum's data comes on top, about $0.00002 a transaction.
 */
export async function gasCost(client: PublicClient, chainId: ChainId, gas: bigint): Promise<{ coin: number; usd: number | undefined }> {
  const [fees, block, usd] = await Promise.all([withRetry(() => estimateFees(client, chainId), "fees"), withRetry(() => client.getBlock(), "latest block"), coinUsd(client, chainId)]);
  const price = (block.baseFeePerGas ?? 0n) + fees.maxPriorityFeePerGas;
  const coin = Number(formatEther(gas * (price < fees.maxFeePerGas ? price : fees.maxFeePerGas)));
  return { coin, usd: usd === undefined ? undefined : coin * usd };
}

/** The last transaction of each wallet that this process saw mined. */
const last = new Map<string, { nonce: number; at: number }>();
/** Behind one address stand several nodes, and one of them may be a block or two late: it does not know the approval just given. */
const LATE_MS = 15_000;
/** How long an earlier transaction of the wallet may take before the next trade gives up. */
const WAIT_MS = 30_000;

/**
 * Seconds. `poll`: how often the receipt is asked for. `soon`: a transaction is mined by then when all is well, six blocks or more; after
 * that, and again and again, the chain is asked what is the matter. `end`: when a step is given up. The deadline of a swap is half an
 * hour away, so it holds for all of this.
 */
interface Patience {
  poll: number;
  soon: number;
  end: number;
}
export const PATIENCE: Record<ChainId, Patience> = { 100: { poll: 1.5, soon: 30, end: 300 }, 10: { poll: 1, soon: 20, end: 300 }, 8453: { poll: 1, soon: 20, end: 300 }, 1: { poll: 3, soon: 75, end: 600 } };
/** In a browser wallet only the person can do something about it, and has to notice first. */
export const PATIENCE_IN_A_WALLET: Patience = { poll: 2, soon: 30, end: 900 };
/** How often a step is sent again with a higher fee, each time a quarter more or what the chain asks by then. The nodes want a tenth at least. */
const RAISES = 4;
/**
 * What a step may offer for its gas: four times what the first step of its trade offered, or some cents' worth where that is more. The base fee can rise by an
 * eighth with every block on Ethereum and Gnosis, and by 0.4% on the two others. On Ethereum the first offer is twice the base fee, so four
 * times that lasts through an eightfold rise: 18 full blocks in a row. On the others a step costs so little that the cents decide. They do
 * not eat up a trade of a few dollars, and the fee does not get there while a step is waited for: on Gnosis the highest of a day was a
 * hundredth of that. The network takes less than what is offered: the base fee of the block, and the tip.
 */
const MOST_TIMES = 4n;
const SOME_CENTS: Record<ChainId, bigint> = { 100: parseEther("0.1"), 10: parseEther("0.00003"), 8453: parseEther("0.00003"), 1: parseEther("0.00003") };

/** Half a trade is worse than a pause: when no endpoint answers in the middle of one, or gas has become too dear, it waits this long for that to end. */
const OUTAGE_S = 900;
/** A swap has half an hour from the moment at which its call is made. One that is not signed by then is made anew, because soon it would only cost its fee. */
const FRESH_MS = 10 * 60_000;
const minutes = (seconds: number) => (seconds < 120 ? seconds + " seconds" : Math.round(seconds / 60) + " minutes");
const gwei = (x: bigint) => Number(Number(formatGwei(x)).toPrecision(3)) + " gwei";
/** What is the case with a step that is not mined yet, for the second half of a sentence. */
function standing(fate: Fate, secret: boolean): string {
  if (fate.is === "waiting") return "the network has it and has not taken it yet";
  if (fate.is === "nowhere") return secret ? "the private endpoints that have it do not say how it stands, and it can still happen" : "no endpoint knows it, and it can still happen";
  if (fate.is === "hidden") return fate.surely ? "it is mined, but no endpoint shows yet what it did" : "its number is used up, by it or by something in its place, but no endpoint shows yet by which";
  return "no endpoint answers";
}

/**
 * Waits until one of the versions of a step is mined. Every `soon` seconds it asks the chain what is the case and says it in one line;
 * `help` does what can be done about it and says what. Throws when the step can never happen, or when its time is up.
 */
async function untilMined(chainId: ChainId, client: PublicClient, wallet: Address, step: Omit<Step, "at">, patience: Patience, help: (fate: Fate, look: number) => Promise<string>, log: TxLogger, atEnd: boolean): Promise<TransactionReceipt> {
  const secret = !!PRIVATE_BROADCAST_RPC[chainId] && step.next === undefined;
  const name = "\"" + step.label + "\"";
  const began = awake(), sinceThen = () => (awake() - began) / 1000;
  let said = { what: "", at: 0 }, alone: number | undefined;
  for (let look = 1; ; look++) {
    for (const next = sinceThen() + patience.soon; sinceThen() < next; await sleep(patience.poll * 1000)) {
      const receipts = await Promise.all(step.hashes.map((hash) => client.getTransactionReceipt({ hash }).catch(() => undefined)));
      const receipt = receipts.find(Boolean);
      // when it is not true, the next step cannot go through, so time is taken for it after the last one only
      if (receipt?.status === "success" && !atEnd) return receipt;
      if (!receipt) continue;
      // What it did is the word of one endpoint until here. The others may be a block or two behind it
      const fate = await fateOf(chainId, wallet, step, rpcOf(client));
      alone ??= awake();
      if (fate.is === "mined" && ((fate.receipt.status === "success" && !(atEnd && fate.denied)) || fate.shown! > 1 || awake() - alone > LATE_MS)) return fate.receipt;
    }
    const waited = sinceThen();
    const fate = await fateOf(chainId, wallet, step, rpcOf(client));
    if (fate.is === "mined") return fate.receipt;
    if (fate.is === "waiting" && step.nonce === undefined && fate.nonce !== undefined) noteNumber(step.hashes.at(-1)!, (step.nonce = fate.nonce));
    if (fate.is === "taken back") throw new TakenBack(name + " never happened: " + (step.next === undefined ? "another transaction of this wallet has used up its number (" : "it was cancelled in the wallet, or another transaction took its place (") + fate.by + ").");
    if (waited >= (fate.is === "silent" ? Math.max(patience.end, OUTAGE_S) : patience.end))
      throw new Stopped(name + " was sent (" + step.hashes.at(-1) + ") and is not confirmed after " + minutes(Math.round(waited)) + ": " + standing(fate, secret) + "." +
        (fate.is === "hidden" ? " Look at what the wallet holds before you go on." : " Do not send this trade again. To take back what waits: " + (step.next === undefined ? "npm run unstick -- " + forWallet(chainId, wallet, AGENT) + " --dry-run" : "Cancel in your wallet, under Activity.")));
    const what = standing(fate, secret) + ". " + (await help(fate, look));
    // a person's wallet is looked at more often than there is news
    if (what !== said.what || waited - said.at >= 120) log("  " + name + " is not confirmed after " + minutes(Math.round((said = { what, at: waited }).at)) + ": " + what.trim());
  }
}
class TakenBack extends Stopped {}
/** The PC has slept over it: nobody has it, and its time is over. */
class TooLate extends Stopped {}

type Fees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
const mostOf = (...x: bigint[]) => x.reduce((a, b) => (a > b ? a : b));
const leastOf = (...x: bigint[]) => x.reduce((a, b) => (a < b ? a : b));
/** More than that no step pays as a tip, however high the base fee is: the two come from the same endpoint. */
const MOST_FOR_A_TIP: Record<ChainId, bigint> = { 100: parseEther("0.5"), 10: parseEther("0.0002"), 8453: parseEther("0.0002"), 1: parseEther("0.0007") };
/**
 * How high the tip has to be is the word of the one endpoint that was asked, and unlike the rest of an offer it is paid in full. So for a
 * step that uses `gas` it goes no further than some cents, or than twice what is offered for the base fee, or than the least that is taken.
 */
export function sound(chainId: ChainId, { maxFeePerGas, maxPriorityFeePerGas: tip }: Fees, gas: bigint): Fees {
  const rest = maxFeePerGas - tip, most = mostOf(SOME_CENTS[chainId] / gas, leastOf(rest * 2n, MOST_FOR_A_TIP[chainId] / gas), TIP_FLOOR[chainId] ?? 0n);
  return tip > most ? { maxFeePerGas: rest + most, maxPriorityFeePerGas: most } : { maxFeePerGas, maxPriorityFeePerGas: tip };
}
/** What the first step that this program sent for a wallet has offered for its gas. */
const firstOffer = new Map<string, bigint>();
/** Gas costs many times what it did at the beginning. */
class Dear extends Error {}
/**
 * The fees of now for a step that uses `gas`. Whether a trade is worth its fees was weighed with those at its beginning. So in the middle
 * of it gas is not bought at any price: a pause costs nothing, and half a trade can be ended when it is cheap again.
 */
async function feesNow(client: PublicClient, chainId: ChainId, me: string, gas: bigint): Promise<Fees> {
  const fees = sound(chainId, await withRetry(() => estimateFees(client, chainId), "fees"), gas), first = last.has(me) ? firstOffer.get(me) : undefined;
  if (first && fees.maxFeePerGas - fees.maxPriorityFeePerGas > mostOf(first * MOST_TIMES, SOME_CENTS[chainId] / gas)) throw new Dear("the network fee is now " + fees.maxFeePerGas / first + " times what it was at the beginning");
  return fees;
}
interface Own {
  id: number;
  step: Omit<Step, "at">;
  /** Signs it, writes that down, and returns what is to be handed out. */
  sign(): Promise<Hex>;
  /** Hands it out until somebody has it. Throws when nobody takes it. `maybe`: an endpoint that gave no answer may have it already. */
  send(log: TxLogger, maybe?: boolean): Promise<void>;
  /** what can be done when it is not mined */
  help(fate: Fate): Promise<string>;
}
/**
 * A call that is signed here, under the number that `step` names. Whatever is signed for it is one and the same call with this one number,
 * only the fee is ever different, so of all its versions one can happen. `works`: whether it would go through now. `begun`: other steps of
 * the same trade have gone through before it.
 */
function ownCall(o: { account: LocalAccount; client: PublicClient; chainId: ChainId; call: ContractCall; data: Hex; step: Omit<Step, "at">; gas: bigint; fees: Fees; works?: () => Promise<boolean>; begun: boolean }): Own {
  const { account, client, chainId, call, data, step, gas, fees } = o, rpc = rpcOf(client);
  const { hashes, ...known } = step;
  const id = beginStep({ ...known, chain: Number(chainId), wallet: account.address });
  // not by what this step had to offer to begin with: that may be several times as much already
  const cap = mostOf((firstOffer.get(chainId + account.address.toLowerCase()) ?? fees.maxFeePerGas) * MOST_TIMES, SOME_CENTS[chainId] / gas);
  let offered = fees;
  let signed: Hex;
  const sign = async (fee = offered): Promise<Hex> => {
    signed = await account.signTransaction({ type: "eip1559", chainId: Number(chainId), to: call.address, data, value: call.value ?? 0n, gas, nonce: step.nonce, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas });
    offered = fee;
    const hash = keccak256(signed);
    if (!hashes.includes(hash)) noteHash(id, hash), hashes.push(hash);
    return signed;
  };
  /** The fee for the next version, as far as a step may go. Undefined when that would not be enough more for the nodes to take it. */
  const higher = async (): Promise<Fees | undefined> => {
    const [suggested, block, left] = await Promise.all([estimateFees(client, chainId), client.getBlock(), client.getBalance({ address: account.address })]);
    const now = sound(chainId, suggested, gas);
    const quarterMore = (x: bigint) => x + x / 4n + 1n;
    const pays = (left - (call.value ?? 0n)) / gas;
    const tip = mostOf(quarterMore(offered.maxPriorityFeePerGas), now.maxPriorityFeePerGas);
    const wanted = mostOf(quarterMore(offered.maxFeePerGas), now.maxFeePerGas, (block.baseFeePerGas ?? 0n) * 2n + tip);
    const maxFeePerGas = [wanted, cap, pays].reduce((a, b) => (a < b ? a : b));
    return maxFeePerGas * 10n < offered.maxFeePerGas * 11n || tip > maxFeePerGas ? undefined : { maxFeePerGas, maxPriorityFeePerGas: tip };
  };
  const send = async (log: TxLogger, maybe = false): Promise<void> => {
    const began = awake();
    for (let tries = 1; ; tries++) {
      const r = await broadcastEverywhere(chainId, rpc, await sign(), log);
      if (r.took || r.unsure) return;
      // nobody has it, so to try again is no second transaction, and half a trade is worse than a few seconds, or than some minutes
      // while this PC reaches nobody at all
      const alone = r.cut === r.refused.length;
      if (alone && o.begun && tries === 1) log("  no endpoint can be reached just now, so \"" + step.label + "\" waits");
      if (alone && o.begun ? awake() - began > OUTAGE_S * 1000 : tries >= 4 || !(r.passing || alone)) {
        if (maybe) return;
        endStep(id, "not sent");
        throw new Stopped("no endpoint accepted the transaction: " + r.refused.join("; ") + ". So \"" + step.label + "\" was not sent.");
      }
      await sleep(3_000 * Math.min(tries, 4));
      if (!maybe && step.until !== undefined && chainTime() > step.until) {
        endStep(id, "not sent");
        throw new TooLate("the time of \"" + step.label + "\" was over before anybody could be given it, so it was not sent.");
      }
      const now = await estimateFees(client, chainId).then((f) => sound(chainId, f, gas), () => offered);
      if (now.maxFeePerGas > offered.maxFeePerGas && now.maxFeePerGas <= cap) offered = now;
    }
  };
  let raised = 0;
  let again = false;
  const help = async (fate: Fate): Promise<string> => {
    if (fate.is === "hidden") return ""; // it is in a block already
    const quiet: TxLogger = () => {};
    try {
      // on Ethereum a private endpoint keeps a call that would fail, and so it never costs anything
      if (PRIVATE_BROADCAST_RPC[chainId] && o.works && !(await o.works())) return "It would fail now, and such a transaction is not taken there.";
      const base = (await client.getBlock()).baseFeePerGas ?? 0n;
      const low = offered.maxFeePerGas < base + offered.maxPriorityFeePerGas;
      const openly = isPermission(step) || /^(split|merge|redeem)/.test(call.functionName); // nobody can gain by these; a swap stays private
      if (again || low) {
        const fee = raised < RAISES ? await higher() : undefined;
        if (fee) {
          raised++;
          const r = await broadcastEverywhere(chainId, rpc, await sign(fee), quiet, openly);
          return "Sent again under the same number, so only one of the two can happen, with a higher network fee: at most " + gwei(fee.maxFeePerGas) + " (" + r.took + " of " + r.of + " endpoints took it). " + hashes.at(-1);
        }
        if (low) return "The network fee has risen to " + gwei(base) + ", and it offers " + gwei(offered.maxFeePerGas) + (raised < RAISES ? ", the most that this step may cost or that the wallet can pay." : ".");
      }
      again = true;
      const r = await broadcastEverywhere(chainId, rpc, signed, quiet, openly);
      return "Handed to every endpoint again (" + r.took + " of " + r.of + " took it).";
    } catch (e) {
      return "It could not be helped along just now: " + ((e as Error).message ?? String(e)).split("\n")[0].slice(0, 120);
    }
  };
  return { id, step, sign, send, help };
}

/** Waits for a step that is on its way, writes down what became of it and says what it cost. Throws when it did not go through. */
async function finished(chainId: ChainId, client: PublicClient, wallet: Address, id: number, step: Omit<Step, "at">, patience: Patience, help: (fate: Fate, look: number) => Promise<string>, log: TxLogger, atEnd = false): Promise<TxResult> {
  const receipt = await untilMined(chainId, client, wallet, step, patience, help, log, atEnd).catch((e) => {
    if (e instanceof TakenBack) endStep(id, "taken back");
    throw e;
  });
  const hash = receipt.transactionHash;
  // before the end of the step: a program that is ended between the two leaves a step open, and whoever looks at that finds the fee, too
  const took = await noteFee(chainId, receipt, { client, log });
  if (receipt.status !== "success") {
    endStep(id, "failed", hash);
    throw new Stopped("Transaction " + hash + " reverted."); // which step that was stands in the line above it, and the trading commands say it again
  }
  const changes = tokenChanges(receipt.logs ?? [], wallet), moved = asText(changes);
  endStep(id, "done", hash, moved);
  if (!onlyPrepared({ ...step, is: "done", changes: moved }, chainId)) spendStands();
  const me = chainId + wallet.toLowerCase();
  last.set(me, { nonce: Math.max(step.nonce ?? -1, last.get(me)?.nonce ?? -1), at: awake() });
  const usd = await coinUsd(client, chainId);
  const paid = Number(formatEther(took));
  log(`  tx ${step.label.padEnd(44)} ${hash}  fee ${feeText(paid, chainId, usd && paid * usd)}`);
  return { hash, receipt, changes };
}

/**
 * Asks until somebody answers. In the middle of a trade an outage is waited out, and so is gas that is too dear; before it nothing is
 * begun. `before`: the last step of this trade. A no is asked again for as long as an endpoint may be a block or two behind that step.
 */
function patient(label: string, before: { at: number } | undefined, log: TxLogger): <T>(ask: () => Promise<T>) => Promise<T> {
  const began = awake(), said = new Set<boolean>();
  return async (ask) => {
    for (;;) {
      try {
        return await ask();
      } catch (e) {
        const dear = e instanceof Dear;
        if (dear || isTransportError(e)) {
          const why = (e as Error).message.split("\n")[0];
          if (!before || awake() - began > OUTAGE_S * 1000) throw new Stopped("\"" + label + "\" was not sent, because " + (dear ? why + ", and it has not fallen for " + minutes(OUTAGE_S) + "." : "no endpoint answers: " + why));
          if (!said.has(dear)) log("  " + (dear ? why + ", so \"" + label + "\" waits until it falls, for " + minutes(OUTAGE_S) + " at most" : "no endpoint answers just now, so \"" + label + "\" waits: " + why));
          said.add(dear);
          await sleep(5_000);
        } else if (!before || awake() - before.at > LATE_MS) throw e;
        else await sleep(1_500);
      }
    }
  };
}

/** `atEnd`: nothing comes after it, and what it did is told as the end of the whole. */
export async function sendAndWait(
  walletClient: WalletClient,
  publicClient: PublicClient,
  chainId: ChainId,
  call: ContractCall,
  label: string,
  log: TxLogger = () => {},
  atEnd = false,
): Promise<TxResult> {
  const account = walletClient.account;
  if (!account) throw new Error("wallet client has no account");
  keepTurn();
  const ready = asSent(chainId, account.address, call), made = Date.now();
  const anew = () => sendAndWait(walletClient, publicClient, chainId, call, label, log, atEnd);
  const old = () => ready !== call && Date.now() - made > FRESH_MS;
  // no fees here: with fees and no gas limit a node wants to see the money for tens of millions of gas in the wallet
  const params = { address: ready.address, abi: ready.abi, functionName: ready.functionName, args: ready.args ?? [], value: ready.value, account: account.address };
  const run = (gas?: bigint) => withRetry(() => publicClient.simulateContract({ ...params, gas }), "simulating " + label);
  const works = (gas?: bigint) => run(gas).then(() => true, (e) => { if (isTransportError(e)) throw e; return false; }); // prettier-ignore

  const me = chainId + account.address.toLowerCase(), before = last.get(me);
  const patiently = patient(label, before, log);
  /** Why it is not sent, in words. */
  const failing = (e: unknown) => (e instanceof Stopped ? e : new Stopped("\"" + label + "\" would fail now, so it was not sent: " + whyReverted(e)));

  const simulated = await patiently(() => run()).catch((e) => {
    throw failing(e);
  });
  const tooBig = () => new Stopped("\"" + label + "\" is too big for one transaction: it needs more than the " + (Number(MAX_TX_GAS) / 1e6).toFixed(1) + " million gas that one may have. Minting a market with about 90 outcomes or more for the first time does.");
  let need: bigint;
  try {
    need = await patiently(() => withRetry(() => publicClient.estimateContractGas(params), "estimating " + label));
  } catch (e) {
    if (e instanceof Stopped) throw e;
    // where a call inside runs out, a node words it like any other revert, so see whether the limit alone makes the difference
    if (/gas required exceeds/i.test((e as Error).message) || (!(await works(MAX_TX_GAS)) && (await works()))) throw tooBig();
    throw failing(e);
  }
  if (need > MAX_TX_GAS) throw tooBig();
  // Public RPCs estimate against the latest block; the real execution lands in a later block where paths can cost
  // more (e.g. a fresh Algebra pool writing a new timepoint). Add a 30% buffer, at least 100k gas, as far as a transaction
  // may have it: the first mint of 68 outcomes needs 12.8M and must not fail for the buffer's sake.
  const wanted = need + (need * 30n) / 100n + 100_000n;
  const gas = wanted < MAX_TX_GAS ? wanted : MAX_TX_GAS;
  const fees = await patiently(() => feesNow(publicClient, chainId, me, gas));
  setPendingLabel(label); // shown on the MetaMask bridge page when the user signs

  const data = encodeFunctionData({ abi: ready.abi, functionName: ready.functionName, args: ready.args ?? [] });
  const step: Omit<Step, "at"> = { label, to: ready.address, does: data.slice(0, 10) as Hex, hashes: [], until: ready === call ? undefined : Number(swapDeadline()) };
  const rpc = rpcOf(publicClient);

  // A wallet client sends through one endpoint at a time, and an endpoint can accept a transaction and never pass it on: then
  // it sits there, and everything after it waits behind it (see unstick.ts). Signing here and pushing the identical raw
  // transaction to every endpoint costs nothing - same nonce, same hash, so there is no second send to fear - and no
  // single load balancer can keep it to itself. A browser wallet signs and broadcasts on its own, so it is left alone.
  if (account.type === "local") {
    /** The number for it: the first one that is free. */
    const freeNumber = async (): Promise<number> => {
      const next = before ? before.nonce + 1 : 0;
      // In the middle of a trade one endpoint is enough. A late one names a number that is used already; a higher one means that somebody
      // else has sent something with this key meanwhile.
      if (before && (await patiently(() => withRetry(() => publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }), "nonce"))) <= next) return next;
      // Every trade is a process of its own. Behind a transaction that does not move this one would wait too, and when it moves at last
      // both go through, at prices of another day.
      for (const since = awake(); ; await sleep(3_000)) {
        const { mined, waiting } = await countsOf(chainId, account.address, rpc);
        if (mined !== undefined && !waiting) return Math.max(mined, next);
        if (awake() - since <= WAIT_MS) continue;
        if (mined === undefined) throw new Stopped("\"" + label + "\" was not sent, because no endpoint says how many transactions this wallet has sent. Try again in a few minutes.");
        throw new Stopped(waiting + " transaction(s) of this wallet are still waiting, and \"" + label + "\" would wait behind them, so it was not sent. Try again in a few minutes. If they do not move, clear them: npm run unstick -- " + forWallet(chainId, account.address, AGENT) + " --dry-run");
      }
    };
    let [free, coins] = await Promise.all([freeNumber(), patiently(() => withRetry(() => publicClient.getBalance({ address: account.address }), "balance"))]);
    if (old()) return anew();
    step.nonce = free;
    // the nodes' own rule: the wallet must hold what the transaction could cost at most, although it will cost less
    const most = gas * fees.maxFeePerGas + (ready.value ?? 0n);
    const coin = CHAINS[chainId].nativeCurrency.symbol;
    if (coins < most) coins = await feeCoins(chainId, account.address, coins, rpc);
    if (coins < most) throw new Stopped("not enough " + coin + " for the network fee of \"" + label + "\": the wallet has " + Number(formatEther(coins)).toPrecision(3) + " and must hold " + Number(formatEther(most)).toPrecision(3) + " " + coin + " to be allowed to send it");

    if (!firstOffer.has(me)) firstOffer.set(me, fees.maxFeePerGas);
    const own = ownCall({ account, client: publicClient, chainId, call: ready, data, step, gas, fees, works: () => works(gas), begun: !!before });
    try {
      await own.send(log);
    } catch (e) {
      if (e instanceof TooLate) return anew();
      throw e;
    }
    // Save the hash in the trade log before any RPC read can fail. A missing receipt is not a failed send.
    log(`  submitted ${label.padEnd(37)} ${step.hashes.at(-1)}`);
    return finished(chainId, publicClient, account.address, own.id, step, PATIENCE[chainId], own.help, log, atEnd);
  }

  step.next = await patiently(() => nextNumber(chainId, account.address, rpc));
  if (old()) return anew();
  const { hashes, ...known } = step;
  const id = beginStep({ ...known, chain: Number(chainId), wallet: account.address });
  try {
    const hash = await walletClient.writeContract({ ...simulated.request, gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, account, chain: walletClient.chain } as Parameters<typeof walletClient.writeContract>[0]);
    noteHash(id, hash);
    hashes.push(hash);
  } catch (e) {
    const { sent, text } = answerOf(e, label);
    if (sent === false) endStep(id, "declined");
    throw new Stopped(text);
  }
  log(`  submitted ${label.padEnd(37)} ${step.hashes.at(-1)}`);
  const help = async (fate: Fate, look: number) =>
    fate.is === "hidden" || look > 1 ? "" : "Your wallet lists it under Activity. \"Speed up\" there offers a higher network fee: that is safe, because only one of the two can happen. \"Cancel\" takes it back, and then the trade stops here.";
  return finished(chainId, publicClient, account.address, id, step, PATIENCE_IN_A_WALLET, help, log, atEnd);
}

/** So many transactions of one wallet have room in a node's list of waiting ones, whoever else is waiting: geth, which most nodes run, guarantees 16. */
const TOGETHER = 16;

/**
 * Sends calls that do not need each other without waiting for each one: approvals, of which a market with 68 outcomes needs 68
 * before its sets can be put together, and one by one that took a quarter of an hour. `gas` is what each of them used in a
 * simulation. The first goes the careful way of sendAndWait(), which waits for what the wallet still has on its way and finds the
 * number to go on from. Every endpoint is given the others in their order, and gets the next one only when it has taken the one
 * before, so that none of them ever waits behind a number that nobody has. Each is then waited for and helped along like any other
 * step, and keeps its number until its end is known. For a wallet whose key is on this PC.
 */
export async function sendTogether(walletClient: WalletClient, publicClient: PublicClient, chainId: ChainId, calls: ReadonlyArray<ContractCall & { label: string; gas: bigint }>, log: TxLogger = () => {}): Promise<TxResult[]> {
  const account = walletClient.account, out: TxResult[] = [], left = [...calls];
  if (account?.type !== "local") throw new Error("only a wallet whose key is on this PC can send several transactions together");
  const me = chainId + account.address.toLowerCase();
  const next = async () => void out.push(await sendAndWait(walletClient, publicClient, chainId, left[0], left.shift()!.label, log));
  for (let careful = true; left.length; ) {
    if (careful) {
      careful = false;
      await next();
      continue;
    }
    keepTurn();
    const patiently = patient(left[0].label, last.get(me), log);
    const limit = (c: { gas: bigint }) => c.gas + c.gas / 2n + 30_000n, nonce = last.get(me)!.nonce + 1, part = left.slice(0, TOGETHER);
    const [fees, coins, urls] = await Promise.all([patiently(() => feesNow(publicClient, chainId, me, mostOf(...part.map(limit)))), patiently(() => withRetry(() => publicClient.getBalance({ address: account.address }), "balance")), checkedRpcUrls(chainId, rpcOf(publicClient))]);
    // the wallet must hold what all that wait could cost at most
    while (part.length && part.reduce((sum, c) => sum + limit(c), 0n) * fees.maxFeePerGas > coins) part.pop();
    // the wallet has too little for two at once: the careful way says why, or sends it all the same
    if (part.length < 2) {
      await next();
      continue;
    }
    left.splice(0, part.length);
    const steps = part.map((c, i) => {
      const data = encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args ?? [] });
      return { c, own: ownCall({ account, client: publicClient, chainId, call: c, data, gas: limit(c), fees, step: { label: c.label, to: c.address, does: data.slice(0, 10) as Hex, hashes: [], nonce: nonce + i }, begun: true }) };
    });
    const signed: Hex[] = [];
    for (const { own } of steps) signed.push(await own.sign());
    while (steps.length) {
      const { taken, maybe } = await offerInOrder(chainId, urls, signed);
      const never = () => steps.forEach(({ own }) => endStep(own.id, "not sent")); // nobody was given these
      // the first one that nobody takes goes the usual way, and then the others are offered again
      if (!taken) await steps[0].own.send(log, maybe).catch((e) => {
        never();
        throw e;
      });
      const now = steps.splice(0, Math.max(taken, 1));
      signed.splice(0, now.length);
      for (const { own } of now) log(`  submitted ${own.step.label.padEnd(37)} ${own.step.hashes.at(-1)}`);
      const ended = await Promise.allSettled(now.map(({ own }) => finished(chainId, publicClient, account.address, own.id, own.step, PATIENCE[chainId], own.help, log)));
      const failed = ended.find((e) => e.status === "rejected" && !(e.reason instanceof TakenBack));
      if (failed) {
        never();
        throw (failed as PromiseRejectedResult).reason;
      }
      // where somebody else has used up the number, the call goes again under another one: it moves no money
      for (const [i, e] of ended.entries())
        if (e.status === "fulfilled") out.push(e.value);
        else careful = left.push(now[i].c) > 0;
    }
  }
  return out;
}

/**
 * How many of these, counted from the first, at least one endpoint has taken, and whether one that said nothing may have the next one.
 * It waits for the first endpoint that takes all of them, not for the slow ones.
 */
async function offerInOrder(chainId: ChainId, urls: readonly string[], signed: readonly Hex[]): Promise<{ taken: number; maybe: boolean }> {
  let most = 0, open = urls.length;
  const silent = new Set<number>();
  if (!signed.length || !open) return { taken: 0, maybe: false };
  await new Promise<void>((done) => {
    for (const url of urls) void (async () => {
      for (let i = 0; i < signed.length && most < signed.length; i++) {
        const { took, unsure, refused } = await offer(chainId, [url], signed[i]);
        if (unsure) silent.add(i);
        // its number is used up: most often by itself, because another endpoint was quicker
        if (!took && !/nonce too low|OldNonce/i.test(refused[0] ?? "")) break;
        if (took) most = Math.max(most, i + 1);
      }
      if (--open === 0 || most === signed.length) done();
    })();
  });
  return { taken: most, maybe: silent.has(most) };
}
