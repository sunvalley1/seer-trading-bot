/**
 * `npm run unstick -- --expect-account 0x.. [--chain 100] [--tip-gwei <n>] [--max-fee-gwei <n>] --dry-run|--yes`
 *
 * Clears transactions that a public endpoint accepted but never gossiped to validators, so they sit in one node's
 * mempool while every later nonce queues behind them. That has happened to a wallet with enough of the coin and with a
 * tip far above what the chain asked for: seven transactions were simply never passed on. Whatever is sent after that
 * waits behind them, and if they are mined one day after all, old trades are made at the prices of then.
 *
 * For each stuck nonce this replaces the transaction with a zero-value send to the wallet itself - no approval, no
 * trade, nothing but the nonce consumed - at a fee high enough to displace the original (without the two options at least
 * twice what a transaction would offer now), and pushes the signed transaction to every endpoint rather than whichever
 * one the fallback transport happens to pick, since a single load balancer swallowing it is the whole problem. The last one
 * goes first: once a number is mined, a node goes on with what it holds behind it, and by then that must not be an old trade.
 * Then the bot plans again against today's prices, and the next run of the queue writes down that the old trade never happened.
 *
 * What waits is what the endpoints say (fate.ts), and what this bot knows that it has sent: on Ethereum a trade goes to private
 * endpoints first, and no other endpoint knows of it. A transaction of a browser wallet is cancelled there.
 *
 * Refuses to run against a wallet other than --expect-account, and sends nothing without --yes.
 */
import "./env.js";
import { formatEther, keccak256, parseGwei, type Address, type Hex } from "viem";
import { chainArg } from "./args.js";
import { canSignFor } from "./botkey.js";
import { checkedRpcUrls, getAccount, getPublicClient, getWalletClient } from "./clients.js";
import { CHAINS, CHAIN_SHORT } from "./config.js";
import { withRetry } from "./dex.js";
import { AGENT } from "./env.js";
import { readOrEnd } from "./estimate.js";
import { countsOf, offersOf } from "./fate.js";
import { fmtAmount } from "./futarchy.js";
import { estimateFees } from "./market-view.js";
import { noteFee } from "./network-fee.js";
import { startRunLog } from "./runlog.js";
import { waitForReceipt } from "./receipt.js";
import { botMode } from "./settings.js";
import { offer, sound } from "./tx.js";
import { openStepsOn, some } from "./unfinished.js";
import { forWallet } from "./words.js";

const args = readOrEnd({ flags: ["dry-run", "yes"], values: ["expect-account", "tip-gwei", "max-fee-gwei"] }, 0);
const chainId = chainArg(args);
const dryRun = !!args["dry-run"] || !args.yes;
startRunLog("unstick");

if (botMode() === "approve" && !canSignFor(String(args["expect-account"] ?? process.env.LIQUIDITY_WALLET))) {
  console.error("Your wallet does this itself. Open it and look under Activity: \"Cancel\" takes back what waits, \"Speed up\" sends it again with a higher fee. Nothing sent.");
  process.exit(2);
}
const account = getAccount();
const expect = args["expect-account"] as string | undefined;
if (!expect) {
  console.error("Pass --expect-account 0x.. : this signs for the bot's wallet, and it must be the one you mean.");
  process.exit(2);
}
if (expect.toLowerCase() !== account.address.toLowerCase()) {
  console.error("--expect-account " + expect + " is not the bot's wallet (" + account.address + "). Nothing sent.");
  process.exit(2);
}

const client = getPublicClient(chainId);
const counts = await countsOf(chainId, account.address);
if (counts.mined === undefined) {
  console.error("No endpoint of " + CHAINS[chainId].name + " answers just now, so it is not known what waits. Nothing sent. Try again in a few minutes.");
  process.exit(8);
}
const mined = counts.mined, own = openStepsOn(chainId, account.address).filter((s) => s.nonce !== undefined && s.nonce >= counts.mined!);
const pending = Math.max(mined + counts.waiting, ...own.map((s) => s.nonce! + 1));
const stuck = pending - mined, one = stuck === 1, coin = CHAINS[chainId].nativeCurrency.symbol;
const say = (text: string) => console.log("         " + text);
/** This command again, for whoever has read what it would do, or what is still to do. */
const again = (how: string) => "npm run unstick -- " + forWallet(chainId, account.address, AGENT) + " " + how;
console.log("UNSTICK  " + account.address + " on " + CHAIN_SHORT[chainId]);
if (stuck <= 0) {
  say("Nothing waits there: every transaction of this wallet has gone through. There is nothing to clear.");
  process.exit(0);
}
const names = [...new Set(own.map((s) => s.label))];
say(stuck + (one ? " transaction waits" : " transactions wait") + (names.length ? " (" + some(names) + ")" : "") + ", and everything new would have to wait behind " + (one ? "it" : "them") + ".");

// a replacement must offer at least a tenth more than what it replaces, in both numbers
const now = sound(chainId, await estimateFees(client, chainId), 21_000n);
const more = (least: bigint, x: bigint) => (2n * x > least ? 2n * x : least);
// one that this bot has sent again and again offers more by now than a new one would
const offered = await offersOf(chainId, own.flatMap((s) => s.hashes));
const most = (of: (t: (typeof offered)[number]) => bigint | undefined, least: bigint) => offered.reduce((a, t) => (((of(t) ?? 0n) * 9n) / 8n > a ? ((of(t) ?? 0n) * 9n) / 8n : a), least);
const tip = args["tip-gwei"] === undefined ? most((t) => t.maxPriorityFeePerGas, more(chainId === 100 ? parseGwei("2") : 0n, now.maxPriorityFeePerGas)) : parseGwei(String(args["tip-gwei"]));
const maxFee = args["max-fee-gwei"] === undefined ? most((t) => t.maxFeePerGas, more(chainId === 100 ? parseGwei("3") : tip, now.maxFeePerGas)) : parseGwei(String(args["max-fee-gwei"]));
say((one ? "It" : "Each") + " is replaced by an empty payment of the wallet to itself, for a higher network fee. That moves no money, and what waited can then never happen.");
say("It costs at most " + fmtAmount(Number(formatEther(maxFee * 21_000n * BigInt(stuck))), 3) + " " + coin + " (" + Number(maxFee) / 1e9 + " gwei, tip " + Number(tip) / 1e9 + " gwei). The wallet has " + fmtAmount(Number(formatEther(await client.getBalance({ address: account.address }))), 3) + " " + coin + " for that.");
console.log("");

if (dryRun) {
  console.log("Nothing was sent, this was only a look. To do it: " + again("--yes"));
  process.exit(0);
}

const wallet = getWalletClient(chainId);
const urls = await checkedRpcUrls(chainId);
const replacements: Hex[] = [];
for (let nonce = mined; nonce < pending; nonce++)
  replacements.push(
    (await wallet.signTransaction({
      account,
      chain: CHAINS[chainId],
      to: account.address as Address,
      value: 0n,
      data: "0x",
      nonce,
      gas: 21_000n,
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: tip,
    })) as Hex,
  );

// every endpoint, not just the one the fallback transport picks: one node holding it alone is what caused this. A node that does
// not hold the ones in front may refuse one that comes too early, so each is offered again when it is its turn
for (const signed of [...replacements].reverse()) await offer(chainId, urls, signed);
for (const [i, signed] of replacements.entries()) {
  const nonce = mined + i;
  const hash = keccak256(signed);
  const { took, refused } = await offer(chainId, urls, signed);
  const used = !took && (await withRetry(() => client.getTransactionCount({ address: account.address, blockTag: "latest" }), "nonce")) > nonce;
  if (!took && !used) {
    console.log("  number " + nonce + ": no endpoint took the new one");
    for (const r of refused) console.log("      " + r);
    process.exitCode = 1;
    break; // the ones behind it would wait for this number
  }
  if (took) console.log("  number " + nonce + ": sent " + hash + " to " + took + " of " + urls.length + " endpoints");
  try {
    const receipt = await (took ? waitForReceipt(client, client, chainId, hash, (l) => console.log(l)) : withRetry(() => client.getTransactionReceipt({ hash }), "receipt"));
    await noteFee(chainId, receipt, { client });
    console.log((took ? "      " : "  number " + nonce + ": " + hash + " ") + "is in block " + receipt.blockNumber + ", so the old one can never happen");
  } catch (e) {
    if (used) {
      console.log("  number " + nonce + ": the old one went through before it could be replaced");
      continue;
    }
    console.log("      no block has it yet: " + ((e as Error).message ?? "").split("\n")[0]);
  }
}

const { mined: through } = await countsOf(chainId, account.address), left = through === undefined ? undefined : pending - through;
console.log("");
if (left !== undefined && left <= 0) console.log("UNSTICK  Done. Nothing waits any more, and the wallet can send again. What that means for the trade that waited is found out by the next run, or now by: npm run queue -- check" + (AGENT ? " --agent " + AGENT : ""));
else {
  console.log("UNSTICK  Not done yet: " + (left === undefined ? "no endpoint answers just now" : left + (left === 1 ? " transaction still waits" : " transactions still wait")) + ". Look again in a few minutes: " + again("--dry-run"));
  process.exitCode = 1;
}
