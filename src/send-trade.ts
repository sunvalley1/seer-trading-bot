/**
 * The last part of every command that opens a position, in an ordinary market or in a proposal: the limits in dollars, the whole
 * sequence against the chain as it is now, what has to be right at the very moment in which it begins, the sending, and what a person
 * is told when it stops half-way. Nothing in here is about the market or its price. Whoever leaves a position is asked none of this.
 */
import { existsSync } from "node:fs";
import { formatEther, getAddress, type Address, type PublicClient } from "viem";
import { whyStopped } from "./changed.js";
import { eachClient, getPublicClient, rpcOf } from "./clients.js";
import { MAX_TX_GAS, NATIVE_SYMBOL, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { AGENT } from "./env.js";
import { say } from "./entry-text.js";
import { checkLines, declined, inShort, mayHaveHappened, Stop, unverified, type Step, type Work } from "./exits.js";
import { dollars, limitsText, overLimit, recordSpend, spentLastDay } from "./limits.js";
import { estimateFees } from "./market-view.js";
import { feesLine } from "./network-fee.js";
import { feeCoins } from "./newest.js";
import { STOP_FILE } from "./paths.js";
import { limits } from "./settings.js";
import { gasTooDear } from "./sizing.js";
import { stopReason, type PlannedCall, type SequenceResult } from "./simulate.js";
import { readSnapshot, whyNoNew, type Snapshot } from "./snapshot.js";
import { coinFirst } from "./top-up.js";
import { gasCost } from "./tx.js";
import { tidy } from "./view.js";
import { count, forWallet } from "./words.js";

/** What a program ends with when something was sent and the trade is not whole. */
export const HALF_DONE = 7;
export const refused = (why: string, next = "npm run plan looks at the market anew, at the prices of now."): Stop => new Stop(("REFUSED  " + why + "\n         Nothing was sent. " + next).trimEnd(), 3);

// ---------------------------------------------------------------- what has to be right when it begins

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asked before the first step only: a trade that has begun is brought to its end, because half a trade is worse than a whole one. */
export const stopped = (): string | undefined => (existsSync(STOP_FILE) ? (whyStopped() ?? "The bot is stopped (npm stop), so nothing new is bought. To start it again: npm start") : undefined);

/** What never changes about a market: its question, on what it hangs, its answers with the token of each, and the money with its decimals. */
const madeOf = (s: Snapshot): string => {
  const money = (s.kind === "market" ? [s.root] : [s.asset, s.money]).map((c) => [c.address, c.decimals]);
  return JSON.stringify([s.name, s.outcomes, money, s.kind === "market" ? s.path.levels.map((l) => [l.market, l.parentSlot, l.own, l.tokens]) : s.levels.map((l) => [l.proposal, l.parentSlot, l.assetTokens, l.moneyTokens])]).toLowerCase();
};
/**
 * Why no position may be opened in a market now, asked of another endpoint than the one that the trade was planned with (config.ts). Which
 * token an answer has is the word of one endpoint until here, and a swap buys whatever token it is given: the check of a trade sees that
 * this one comes in, not whose it is. One wrong word would sell the bot the worthless token of another market, and it would say that it is
 * done. With one decimal more than the money has, ten times what the limits allow would leave the wallet.
 */
export async function lookTwice(s: Snapshot, rpc: string | undefined, unattended: boolean): Promise<string | undefined> {
  const other = await elsewhere(s, rpc);
  return madeOf(other) === madeOf(s) ? whyNoNew(other, unattended) : ONE_IS_WRONG;
}
const elsewhere = (s: Snapshot, rpc: string | undefined) => readSnapshot(getPublicClient(s.chainId, rpc, "simulate") as PublicClient, s.chainId, s.market, { leaving: true });
const ONE_IS_WRONG = "Two endpoints do not say the same about what this market is made of, so one of them is wrong.";
/**
 * The same before something is sold or put together: with a wrong token that would be another position of the wallet, one that nobody wanted
 * to leave. Asked at the beginning, because it takes as long as the look at the wallet. A way out stays open when nobody else answers.
 */
export async function rightMarket(s: Snapshot, rpc: string | undefined): Promise<void> {
  const other = await elsewhere(s, rpc).catch(() => undefined);
  if (other && madeOf(other) !== madeOf(s)) throw refused(ONE_IS_WRONG, "Try again in a few minutes.");
}

/** An endpoint that has not answered by then has not answered. */
const SILENT_MS = 4000;
/** How long an earlier transaction may take. */
const PATIENCE_MS = 30_000;

/**
 * Why this wallet cannot send now, because of what it sent before: a new transaction would wait behind the old one, and when that moves
 * at last both go through, at prices of another day. One endpoint can keep a transaction to itself that nobody else will ever see, and
 * that must not stop the bot for good, so waiting is what the endpoint says that is asked first, or what two of them say.
 */
export async function stillWaiting(client: PublicClient, chainId: ChainId, account: Address, patienceMs = PATIENCE_MS): Promise<string | undefined> {
  const ask = (c: PublicClient, blockTag: "latest" | "pending") => Promise.race([c.getTransactionCount({ address: account, blockTag }).catch(() => undefined), sleep(SILENT_MS).then(() => undefined)]);
  for (const since = Date.now(); ; await sleep(3000)) {
    const said = await Promise.all(eachClient(chainId, rpcOf(client), "read").map(async ({ client: c }) => Promise.all([ask(c, "latest"), ask(c, "pending")])));
    const mined = Math.max(-1, ...said.flatMap(([latest]) => latest ?? [])), [first, ...others] = said.flatMap(([, pending]) => pending ?? []);
    const agreed = [first ?? 0, ...others].sort((a, b) => b - a)[1] ?? 0, waiting = Math.max(0, (first ?? 0) - mined, agreed - mined);
    if (mined >= 0 && !waiting) return undefined;
    if (Date.now() - since < patienceMs) continue;
    if (mined < 0) return "No endpoint says how many transactions this wallet has sent, so it is not known whether one of them is still waiting. Try again in a few minutes.";
    return count(waiting, "transaction") + " of this wallet " + (waiting === 1 ? "is" : "are") + " still waiting, and this trade would wait behind " + (waiting === 1 ? "it" : "them") + ". Try again in a few minutes. If nothing moves, clear " + (waiting === 1 ? "it" : "them") + ": npm run unstick -- " + forWallet(chainId, account, AGENT) + " --dry-run";
  }
}

/**
 * Why the wallet cannot pay the network for all steps of a sequence, one after the other. For each of them a node wants to see the most
 * that it could cost, by the gas limit and the fee that tx.ts gives it, although it costs less in the end. `paid`: what the trade
 * itself takes of the same coin.
 */
export async function feesMissing(client: PublicClient, chainId: ChainId, account: Address, sim: SequenceResult, paid = 0n): Promise<string | undefined> {
  let [{ maxFeePerGas }, coins] = await Promise.all([withRetry(() => estimateFees(client, chainId), "fees"), withRetry(() => client.getBalance({ address: account }), "balance")]);
  let used = 0n, most = 0n;
  for (const { gasUsed } of sim.results) {
    const wanted = (gasUsed * 130n) / 100n + 100_000n, limit = wanted < MAX_TX_GAS ? wanted : MAX_TX_GAS;
    if (used + limit > most) most = used + limit;
    used += gasUsed;
  }
  const fees = most * maxFeePerGas, need = fees + paid, coin = NATIVE_SYMBOL[chainId], digits = (x: bigint) => tidy(Number(formatEther(x)));
  if (coins < need) coins = await feeCoins(chainId, account, coins, rpcOf(client));
  return coins < need ? "The wallet has " + digits(coins) + " " + coin + ", and " + (sim.results.length === 1 ? "this transaction needs " : "these " + sim.results.length + " transactions need ") + digits(need) + " in it" + (paid ? ": " + digits(paid) + " for the trade, and the rest" : "") + " for the network fee, although less than that is spent. Send some " + coin + " to " + account + "." : undefined;
}

/**
 * Why the limits in dollars do not let a trade through that takes `usd` out of the wallet. NaN: nothing says what it is worth. Where a person
 * looks at every trade only the size of one is limited. `priced`: what --usd is the price of. `fees`: what the network will take for it, once
 * that is known; NaN when it cannot be read.
 */
export function tooMuch(usd: number, unattended: boolean, symbol: string, priced = symbol, fees = 0): string | undefined {
  const most = limits().maxTrade, why = unattended ? overLimit(usd, fees) : undefined;
  if (unattended) return why && "budget limit: " + why;
  if (most === undefined || usd <= most + 1e-9) return undefined;
  return Number.isNaN(usd) ? "nothing says what one " + symbol + " is worth in dollars, and MAX_TRADE is in dollars. Say it yourself: --usd <dollars for one " + priced + ">." : "this trade spends " + dollars(usd) + ", over the limit of $" + most + " a trade (MAX_TRADE).";
}

/**
 * The rule about gas where no numbers came with a trade, all in dollars. `putsIn` is what goes into it, also what the wallet has already: no
 * gain is known here that would have to pay for the gas. Of less than a cent no share is taken, and then a cent is the most. What cannot be
 * known is a no where nobody looks at the trade.
 */
export const gasAlone = (gasUsd: number | undefined, putsIn: number | undefined, most: number, unattended: boolean): string | undefined =>
  gasUsd !== undefined && putsIn !== undefined ? (putsIn < 0.01 && gasUsd > 0.01 ? "The gas of $" + tidy(gasUsd) + " is more than this trade is worth: less than a cent goes into it." : gasTooDear(gasUsd, putsIn, most)) : unattended ? "What the gas and this trade cost in dollars could not be read just now, and a bot that trades by itself sends nothing without knowing it. Try again in a few minutes." : undefined;

// ---------------------------------------------------------------- the sending

export interface Entering {
  work: Work;
  steps: readonly Step[];
  /** the money that may leave the wallet; the limits and the record of the day count exactly this */
  out: {
    token: Address;
    symbol: string;
    decimals: number;
    amount: bigint;
    /** all of it in dollars: 0 for nothing, NaN when nobody says what one is worth */
    usd: number;
    /** one of it in dollars, and who says so */
    one?: { usd: number; source: string };
    /** what --usd gives the price of, where that is another coin */
    priced?: string;
  };
  record: { market: Address; route: string; size: number };
  dryRun: boolean;
  /** why the gas is too much for this trade, once it is known what the steps use */
  tooDear: (gas: bigint) => string | undefined;
  /** why the market may not be entered any more: asked again right before the first step */
  gate: () => Promise<string | undefined>;
  /** what a person is told when a step fails: see halfDone() */
  broken: (e: unknown, calls: readonly PlannedCall[]) => Stop;
}

/** Checks a trade and sends it. False: that was a dry run, and nothing stands in the way. Everything else ends in a Stop that says what happened. */
export async function enter(o: Entering): Promise<boolean> {
  const { work, steps, out } = o, { client, chainId, signer } = work, account = getAddress(signer.address), byKey = signer.mode === "key";
  const over = tooMuch(out.usd, byKey, out.symbol, out.priced);
  if (over) throw refused(over, "");

  // in an agent's own wallet the coin that a person sent counts as money, and it is changed right before a trade that needs it
  const first = await coinFirst(client, chainId, account, out.token, out.amount).catch((e: Error) => {
    throw refused(e.message, "Try again in a few minutes.");
  });
  const before: Step[] = first.calls.map((c) => ({ ...c, takes: [] }));
  const { sim, calls: all } = await work.check([...before, ...steps]), calls = all.filter((c) => !before.includes(c as Step)), no = stopReason(sim);
  console.log("");
  if (sim.supported) {
    console.log("CHECK    " + count(all.length, "transaction") + " in this order against the chain as it is now, nothing sent yet:");
    checkLines(sim).forEach((l) => console.log(l));
  }
  if (no) throw refused(no.replace(/, so nothing was sent\b| Nothing was sent\.$/, ""), sim.supported ? undefined : "");
  // what is made of the chain's own coin on the way comes in first, and it is money that leaves all the same
  const value = (all: readonly Step[]) => all.reduce((a, s) => a + (s.value ?? 0n), 0n), made = value(steps), leaves = made + first.brings - (sim.changes[out.token.toLowerCase()] ?? 0n);
  // what the change brings gets a little less with every second in which the savings grow
  if (leaves > out.amount + first.brings / 1000n) throw refused("It would take " + say(leaves, out.decimals) + " " + out.symbol + " out of the wallet and not " + say(out.amount, out.decimals) + ".", "");
  const fee = await gasCost(client, chainId, sim.gasUsed).catch(() => undefined);
  if (fee) console.log(feesLine(fee, chainId, work.asksForEach ? calls.length : 0));
  // changing the money is done once for many trades, so what that costs says nothing about this one
  const own = all.reduce((a, c, i) => a + (before.includes(c as Step) ? 0n : (sim.results[i]?.gasUsed ?? 0n)), 0n);
  const dear = o.tooDear(own) ?? tooMuch(out.usd, byKey, out.symbol, out.priced, fee?.usd ?? NaN) ?? (await feesMissing(client, chainId, account, sim, made + value(before)));
  if (dear) throw refused(dear, "");
  const spends = "This trade spends " + (Number.isNaN(out.usd) ? "an amount that nothing gives in dollars" : dollars(out.usd) + (out.one && out.usd ? " (one " + out.symbol + " is $" + tidy(out.one.usd) + ", says " + out.one.source + ")" : "")) + ". The limits: " + limitsText() + ".";
  if (o.dryRun) {
    console.log("LIMITS   " + spends + (byKey ? " In the last 24 hours " + dollars(spentLastDay()) + " went out." : ""));
    console.log("\nDRY RUN  Nothing was sent. With --yes instead of --dry-run it is." + (stopped() ? " But not now: " + stopped() : ""));
    return false;
  }

  // once more what may have changed while all of this was looked at, and then it begins
  const late = async () => (byKey ? await stillWaiting(client, chainId, account) : undefined) ?? (await o.gate()) ?? stopped();
  const why = await late();
  if (why) throw refused(why, "");
  if (first.calls.length) {
    const notNow = (why: string) => new Stop("REFUSED  " + why + "\n         Nothing of the trade was sent. Try again in a few minutes.", 3);
    await first.send(signer.walletClient()).catch((e: Error) => {
      throw notNow(e.message.split("\n")[0]);
    });
    // that took a while, and it brought a little more or less than was planned
    const since = await late();
    if (since) throw notNow(since);
    await work.lookAgain([out.token]);
  }
  if (byKey)
    try {
      // written down before the first step, so a trade that ends half-way counts as well. What changing the money took is on the record by now
      recordSpend({ chain: Number(chainId), ...o.record, usd: out.usd }, fee?.usd && (fee.usd * Number(own)) / Number(sim.gasUsed));
    } catch (e) {
      throw refused("budget limit: " + (e as Error).message, "");
    }
  console.log("LIMITS   " + spends + (byKey ? " In the last 24 hours " + dollars(spentLastDay()) + " went out, this trade included." : ""));
  console.log("");
  try {
    await work.send(steps);
  } catch (e) {
    throw o.broken(e, calls);
  }
  return true;
}

/**
 * What a person is told when a sequence did not get to its end: what failed, what went through before it, what the wallet holds now and
 * what to do. All of it from the receipts, because a node may be a block late.
 */
export function halfDone(e: unknown, work: Work, calls: readonly PlannedCall[], { holds, next }: { holds: readonly string[]; next: string }): Stop {
  const { batch } = work.signer, why = inShort(e), said = (declined(e) && !/You said no/.test(why) ? "You said no in your wallet" : why).slice(0, 500).replace(/([^.!?])$/, "$1.");
  // a transaction is on its way or mined, or a browser wallet was closed while it asked
  const unknown = mayHaveHappened(e);
  // of permissions that are sent all at once nobody can say here which one it was
  const failed = batch || work.offered > work.sent + 1 ? undefined : calls[work.sent]?.label, head = "STOPPED  " + (failed ? "This step did not go through: " + failed + "\n         " : "") + said;
  // whoever is asked to sign and says no, or a step that fails before it is signed, leaves no transaction behind
  if (!work.offered && !unknown) return new Stop(head + "\n         Nothing was sent.", 3);
  const moved = batch ? [] : calls.slice(0, work.sent).filter((c) => !c.label.startsWith("approve "));
  const before = moved.length ? ["         Before it this went through:", ...moved.map((c) => "           " + c.label)] : batch && work.sent ? ["         A part of it went through before."] : work.sent ? ["         Before it only permissions were given" + (unknown ? "." : ", and no money has moved.")] : unknown ? [] : ["         No money has moved, only the network's fee for it is gone."];
  const then = unverified(e) ? (unknown ? "Whether it happened is not known. " : "") + "Look at what the wallet holds before you do anything else, and do not send this again until then: npm run portfolio -- --chain " + work.chainId + " --account " + getAddress(work.signer.address) : next;
  return new Stop([head, ...before, ...holds.map((l, i) => (i ? "" : "HOLDS").padEnd(9) + l), "NEXT     " + then].join("\n"), HALF_DONE);
}
