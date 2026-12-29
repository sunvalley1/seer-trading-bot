/**
 * Right before a trade: the savings dollar that it is paid with, out of the coin that a person sent.
 *
 * No AI is asked here and nothing is decided. A trade that is about to be sent finds too little of the savings dollar in its wallet;
 * the coin that this is made from is there, above what the fees need; so it is changed, as far as BANKROLL_MAX lets the agent plan,
 * and not again until a trade needs more. Only the one coin of each chain that a person is told to send is ever touched (fund.ts), only in
 * an agent's own wallet, and never in approve mode, where the wallet is the person's.
 *
 * The queue's executor asks before each trade (moneyFirst), so that one which cannot be paid for now waits in the queue and is not filed
 * as failed. The trading commands ask, too (coinFirst): a dry run has to know what the wallet can pay with, and a person may type a trade.
 */
import { formatUnits, getAddress, isAddress, isAddressEqual, parseUnits, type Address, type PublicClient, type WalletClient } from "viem";
import { sharedWallet } from "./agent-wallets.js";
import { getPublicClient, getWalletClient } from "./clients.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, parseChainId, type ChainId } from "./config.js";
import { costOf, lastBlock, makeChange, NotChanged, noteTrouble, planChange, say, whyNot, type Change } from "./convert.js";
import { withRetry } from "./dex.js";
import { AGENT } from "./env.js";
import { after, centOf, COIN, enoughGas, fairFor, feesFor, MOST_LOST, NOTHING_LOST, SAVINGS, spareCoin, toSend } from "./fund.js";
import { dollars, overLimit } from "./limits.js";
import { savingsRate, usdPerUnit } from "./money.js";
import { newest, nextNonce, seenByAll } from "./newest.js";
import { proposalInfo } from "./purse.js";
import type { Item } from "./queue-file.js";
import { budget } from "./ready.js";
import { scopeFor } from "./scope.js";
import { endTurn, takeTurn } from "./sending.js";
import { limits } from "./settings.js";
import type { PlannedCall } from "./simulate.js";
import { DEFAULT_LIMITS } from "./sizing.js";
import { agentsOwn } from "./snapshot.js";
import { gasCost } from "./tx.js";

const least = (a: bigint, b: bigint) => (a < b ? a : b);
/** The wallet that this program trades from, when its money is the bot's to change. */
function ownWallet(): Address | undefined {
  const own = process.env.LIQUIDITY_WALLET?.trim();
  return own && isAddress(own, { strict: false }) && agentsOwn(own) ? getAddress(own) : undefined;
}

interface Now {
  /** of the savings dollar */
  held: bigint;
  native: bigint;
  /** of the coin that a person sends, above what the fees need */
  spare: bigint;
  gasPrice: bigint;
}
async function look(client: PublicClient, chainId: ChainId, wallet: Address, patienceMs?: number): Promise<Now> {
  const root = SAVINGS[chainId].address, coin = COIN[chainId].address;
  const [w, gasPrice] = await Promise.all([
    newest(chainId, wallet, coin ? [root, coin] : [root], lastBlock(AGENT, chainId, wallet), patienceMs),
    // when nobody says, what is usually enough has to do
    withRetry(() => client.getGasPrice(), "gas price").catch(() => 0n),
  ]);
  return { held: w.held(root), native: w.native, spare: spareCoin(chainId, coin ? w.held(coin) : w.native, gasPrice), gasPrice };
}

/** How much of the savings dollar the wallet may have in the end: what the agent plans with, and never less than the trade takes. */
async function goalFor(client: PublicClient, chainId: ChainId, need: bigint): Promise<bigint> {
  const { bankrollMax } = limits(), root = SAVINGS[chainId];
  // a proposal can be paid for with the same coin, so where the bot has one, no more of it is taken than this trade needs
  if (!bankrollMax || scopeFor(chainId).some((e) => e.active && e.kind === "futarchy")) return need;
  const price = await usdPerUnit(client, chainId, root.address);
  if (!price) throw new NotChanged("Nothing says now what one " + root.symbol + " is worth in dollars, so it is not known how much of it the limits allow.");
  const most = parseUnits((bankrollMax / price.usd).toFixed(root.decimals), root.decimals);
  return most > need ? most : need;
}

/** What to change so that the wallet can pay `need`. Undefined when it can already, and when it could not even then: the trade says that itself. */
async function planFor(client: PublicClient, chainId: ChainId, wallet: Address, need: bigint, now: Now): Promise<Change | undefined> {
  if (now.held >= need || !now.spare) return undefined;
  const rate = await savingsRate(client, chainId);
  if (now.held + after(fairFor(chainId, "in", now.spare, rate), MOST_LOST) < need) return undefined;
  const coinFor = (units: bigint) => fairFor(chainId, "out", units, rate);
  // for this trade: enough of it also when changing it costs the most it may
  const few = least(now.spare, (coinFor(need - now.held) * 1_000_000n) / BigInt(Math.round((1 - MOST_LOST) * 1e6)) + 1n);
  // for all that the agent plans with: up to the limit and no further, but not so that less than a cent is left behind
  const full = coinFor((await goalFor(client, chainId, need)) - now.held), all = full < few ? few : now.spare - full < centOf(chainId) ? now.spare : full;
  try {
    return await planChange(client, chainId, wallet, "in", all);
  } catch (e) {
    // the pool may be too small for all of it, and big enough for this trade
    if (!(e instanceof NotChanged) || all === few) throw e;
    return planChange(client, chainId, wallet, "in", few);
  }
}

const told = (c: Change) => say(c.amount, c.from) + " " + (c.from.symbol === "xDAI" ? "is" : "are") + " changed into " + say(c.brings, c.to) + " by " + c.by + (c.costs < NOTHING_LOST ? ". Nothing is lost." : ", which costs " + costOf(c) + ".");

// ---------------------------------------------------------------- for the trading commands

export interface First {
  /** to be simulated in front of the trade */
  calls: PlannedCall[];
  /** of the savings dollar */
  brings: bigint;
  /** Sends them and waits until every endpoint knows: after all checks, right before the first transaction of the trade. */
  send: (walletClient: WalletClient) => Promise<void>;
}
const NOTHING: First = { calls: [], brings: 0n, send: async () => {} };
/**
 * What has to happen before a trade that takes `need` of `money` out of `wallet`: nothing when that is not the savings dollar, when
 * there is enough of it, or when the wallet is not the bot's to change. Throws a sentence when the coin is there and cannot be changed now.
 */
export async function coinFirst(client: PublicClient, chainId: ChainId, wallet: Address, money: Address, need: bigint): Promise<First> {
  const own = ownWallet();
  if (!own || !isAddressEqual(own, wallet) || !isAddressEqual(money, SAVINGS[chainId].address)) return NOTHING;
  const now = await look(client, chainId, wallet), change = await planFor(client, chainId, wallet, need, now);
  if (!change) return NOTHING;
  // Whoever types a trade without --agent, in a folder whose old wallet is an agent's now, is refused when the trade is written down
  // (recordSpend). That is after this, and the agent's money would be changed for nothing.
  const theirs = sharedWallet(AGENT, wallet);
  if (theirs) throw new NotChanged(theirs + ".");
  console.log("FIRST    " + told(change));
  return {
    calls: change.calls,
    brings: change.brings,
    send: async (walletClient) => {
      // what an earlier run had on its way may have arrived since this was planned
      await nextNonce(chainId, wallet, AGENT);
      if ((await look(client, chainId, wallet)).held !== now.held) throw new NotChanged("There is not the same amount of " + SAVINGS[chainId].symbol + " in the wallet as a minute ago.");
      const { block } = await makeChange(client, change, { walletClient, agent: AGENT, why: "to trade", log: (l) => console.log(l) });
      await seenByAll(chainId, block);
    },
  };
}

// ---------------------------------------------------------------- for the queue's executor

/** The chains on which the money could not be made ready in this run, with the reason: that is not tried again for every trade. */
const stuck = new Map<ChainId, string>();

/**
 * What the network takes for changing the money for this trade, in dollars, and why that is too much now. The trade itself is not sent when its
 * fees are more than a tenth of what it spends, and it uses about as much gas as this or more: the money would have been changed for nothing.
 */
async function feesOf(client: PublicClient, chainId: ChainId, change: Change, need: bigint): Promise<{ usd: number; dear?: string }> {
  const root = SAVINGS[chainId], [fees, price] = await Promise.all([gasCost(client, chainId, change.gas), usdPerUnit(client, chainId, root.address)]);
  if (fees.usd === undefined || !price) return { usd: NaN, dear: "Nothing says now what the network's fees on " + CHAIN_SHORT[chainId] + " are in dollars, so it is not known whether this trade is worth them." };
  const spends = Number(formatUnits(need, root.decimals)) * price.usd;
  if (fees.usd <= DEFAULT_LIMITS.maxGasShare * spends) return { usd: fees.usd };
  return { usd: fees.usd, dear: CHAIN_SHORT[chainId] + "'s network fees are high now: changing " + say(change.amount, change.from) + " into " + change.to.symbol + " would cost " + dollars(fees.usd) + " of them, too much for a trade of " + dollars(spends) + "." };
}

/** How much of the savings dollar a queued trade takes; 0 when it needs none. */
async function needOf(client: PublicClient, chainId: ChainId, item: Item): Promise<bigint> {
  const root = SAVINGS[chainId];
  if (item.kind === "unwind" || item.kind === "redeem" || item.route === "sell" || item.usd === 0) return 0n;
  if (item.futarchy && !isAddressEqual((await proposalInfo(chainId, getAddress(item.market))).money.address, root.address)) return 0n;
  const size = parseUnits(item.size, root.decimals);
  if (item.usd === undefined) return size;
  // a market that hangs on another one: tokens of that one may be there already, and then the trade takes less money than its size
  const price = await usdPerUnit(client, chainId, root.address);
  return price ? least(size, parseUnits(((1.01 * item.usd) / price.usd).toFixed(root.decimals), root.decimals)) : size;
}

/**
 * Before the executor sends a trade: makes sure that its wallet has what it pays with, and enough for the fees. True: go on. False: it
 * was said why not, nothing of the trade was sent, and it stays in the queue for the next run. `still`: whether this run may go on.
 */
export async function moneyFirst(item: Item, still: () => boolean): Promise<boolean> {
  const wallet = ownWallet();
  // the trade itself refuses one that is over a limit, and says which
  if (!wallet || (item.usd !== undefined && overLimit(item.usd))) return true;
  const chainId = parseChainId(item.chain), client = getPublicClient(chainId) as PublicClient;
  const wait = (why: string) => {
    // a reason without a dot ends with a command, or with the number of a transaction: nobody shall copy a dot with it
    const stays = "The trade stays in the queue, and the next run tries again.";
    console.error("  waiting  " + item.id + "  " + (/[.!?]$/.test(why) ? why + " " + stays : stays + " " + why));
    return false;
  };
  const waitAll = (why: string) => (stuck.set(chainId, why), wait(why));
  /** For whoever asks npm run status why nothing is traded. */
  const note = (why: string) => {
    try {
      noteTrouble(AGENT, chainId, wallet, why);
    } catch {
      /* the disk is full, say: it is still said here */
    }
  };
  try {
    const need = await needOf(client, chainId, item);
    if (!need) return true;
    const before = stuck.get(chainId), now = await look(client, chainId, wallet, before ? 0 : undefined);
    // every summary says this one by itself (purse.ts)
    if (!enoughGas(chainId, now.native, now.gasPrice)) {
      const coin = COIN[chainId], poor = Number(formatUnits(now.held, SAVINGS[chainId].decimals)) + Number(formatUnits(now.spare, coin.decimals)) < Number(formatUnits(need, SAVINGS[chainId].decimals));
      const has = now.native ? "only " + say(now.native, { symbol: NATIVE_SYMBOL[chainId], decimals: 18 }) : "no " + NATIVE_SYMBOL[chainId];
      return waitAll("The wallet has " + has + " on " + CHAIN_SHORT[chainId] + " to pay the network's fees" + (poor ? ", and too little for this trade" : "") + ". Send " + wallet + " " + toSend(chainId, budget(), poor ? [{ symbol: coin.symbol, usd: 1 }] : [], feesFor(chainId, now.gasPrice)) + ".");
    }
    // what the wallet has already pays for this one, whatever became of the trade before it
    if (before && now.held < need) return wait(before);
    const planned = await planFor(client, chainId, wallet, need, now);
    if (!planned) return true;
    const fees = await feesOf(client, chainId, planned, need);
    // a larger trade can be worth it, so this one keeps no other waiting
    if (fees.dear) return note(fees.dear), wait(fees.dear);
    if (!takeTurn(wallet, 60_000)) return wait("Another command is sending from this wallet.");
    try {
      // whoever had the turn may have changed it already, and what an earlier run still has on its way would do so in a moment
      await nextNonce(chainId, wallet, AGENT);
      const change = await planFor(client, chainId, wallet, need, await look(client, chainId, wallet));
      // Meanwhile another trade may have used up the limit for a day, or the chain has shown that the clock of this PC, by which that limit
      // goes, is wrong. Then the trade refuses, and says why, and the money would have been changed for nothing. What the network takes counts
      // for the day, too: for this, and for the trade about as much again.
      if (change && (item.usd === undefined || !overLimit(item.usd, 2 * fees.usd))) {
        console.log("  money    " + told(change));
        const done = await makeChange(client, change, { walletClient: getWalletClient(chainId), agent: AGENT, why: "to trade", still, log: (l) => console.log(l) });
        console.log("  money    " + say(done.got, change.to) + " arrived: " + done.tx);
        await seenByAll(chainId, done.block);
      }
    } finally {
      endTurn(wallet);
    }
    return still() || wait("This run is over.");
  } catch (e) {
    const why = whyNot(e).replace(/^it /, "It ");
    note(why);
    return waitAll(why);
  }
}
