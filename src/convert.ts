/**
 * Changes the coin that a person sends into the savings dollar that Seer's markets are made of, and back.
 *
 *   Gnosis           xDAI and sDAI     by Seer's own adapter
 *   Ethereum         DAI and sDAI      by the savings vault itself
 *   Optimism, Base   USDC and sUSDS    by Spark, while it has the one that is wanted, or in a pool on Uniswap: whichever gives more
 *
 * The vaults and Spark change at the rate at which the savings grow and take nothing for it. A pool takes a fee and has a price of its
 * own. So what arrives is always compared with that rate, and what loses more than a few hundredths of a percent is refused: before
 * anything is sent, by a simulation of the very transactions, and once more by the exchange, which is told the least to accept.
 *
 * A change is no trade and does not count against the limits. What the network takes for it does, like every other fee (network-fee.ts).
 * Each change is written down in conversions.jsonl in the queue's folder. When something is changed, others decide: top-up.ts right before a
 * trade, and wallet.ts when a person takes the money back. No AI does.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { formatUnits, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { CHAIN_SHORT, SAVINGS_XDAI_ADAPTER, SPARK_PSM3, type ChainId } from "./config.js";
import { erc20FullAbi, withRetry } from "./dex.js";
import { AGENT } from "./env.js";
import { after, COIN, fairFor, MOST_LOST, NOTHING_LOST, SAVINGS, type Coin, type Way } from "./fund.js";
import { addLines, openable, withLock } from "./lock.js";
import { noAnswer } from "./many.js";
import { savingsRate } from "./money.js";
import { recordsOf } from "./paths.js";
import { quoteAll, readPools, swapFor, WHY, worstAt } from "./pools.js";
import { simulateSequence, stopReason, type PlannedCall } from "./simulate.js";
import { sendAndWait, type ContractCall, type TxLogger, type TxResult } from "./tx.js";
import { list, written } from "./words.js";

const abi = parseAbi([
  "function depositXDAI(address receiver) payable returns (uint256 shares)",
  "function redeemXDAI(uint256 shares, address receiver) payable returns (uint256 assets)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
  "function pocket() view returns (address)",
  "function previewSwapExactIn(address assetIn, address assetOut, uint256 amountIn) view returns (uint256)",
  "function swapExactIn(address assetIn, address assetOut, uint256 amountIn, uint256 minAmountOut, address receiver, uint256 referralCode) returns (uint256)",
  "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)",
]);

/** Why nothing was changed, in a sentence for a person. The money is where it was. */
export class NotChanged extends Error {}

export interface Change {
  chainId: ChainId;
  way: Way;
  from: Coin;
  to: Coin;
  amount: bigint;
  /** what arrives, by the simulation */
  brings: bigint;
  /** the share of it that is lost, against the rate of the savings */
  loss: number;
  /** in whole coins, so in dollars */
  costs: number;
  /** who changes it */
  by: string;
  /** the permission first, where one is missing */
  calls: PlannedCall[];
  /** what they use of it, by the simulation */
  gas: bigint;
}

/** An amount as a person reads it. */
export function say(amount: bigint, coin: Pick<Coin, "symbol" | "decimals">): string {
  return written(Number(Number(formatUnits(amount, coin.decimals)).toPrecision(6))) + " " + coin.symbol;
}

/** What is lost on the way, as a person reads it: "nothing", "less than a cent", "$0.02 (0.12%)". */
export const costOf = (c: Pick<Change, "costs" | "loss">): string => (c.costs < NOTHING_LOST ? "nothing" : c.costs < 0.01 ? "less than a cent" : "$" + c.costs.toFixed(2) + " (" + Number((c.loss * 100).toPrecision(2)) + "%)");

interface Offer {
  by: string;
  gives: bigint;
  call: ContractCall;
  /** who has to be allowed to take the coin */
  spender?: Address;
}
/** What Spark and the pools give for it now, or why they do not. `least`: what they may not give less than. */
async function offers(client: PublicClient, chainId: ChainId, wallet: Address, way: Way, amount: bigint, least: bigint): Promise<Array<Offer | string>> {
  const root = SAVINGS[chainId], coin = COIN[chainId] as Coin & { address: Address }, [from, to] = way === "in" ? [coin, root] : [root, coin];
  const spark = async (): Promise<Offer | string> => {
    const psm = SPARK_PSM3[chainId]!;
    const [gives, pocket] = await Promise.all([
      withRetry(() => client.readContract({ address: psm, abi, functionName: "previewSwapExactIn", args: [from.address, to.address, amount] }), "Spark's price"),
      withRetry(() => client.readContract({ address: psm, abi, functionName: "pocket" }), "Spark's pocket"),
    ]);
    // it names a price for any amount, whether it has that much or not. Its USDC may be kept in another place than its sUSDS
    const has = await withRetry(() => client.readContract({ address: to.address, abi: erc20FullAbi, functionName: "balanceOf", args: [way === "in" ? psm : pocket] }), "what Spark has");
    if (has < gives) return "Spark has " + (has ? "only " + say(has, to) : "no " + to.symbol) + " left";
    return { by: "Spark", gives, spender: psm, call: { address: psm, abi, functionName: "swapExactIn", args: [from.address, to.address, amount, least, wallet, 0n] } };
  };
  const pools = async (): Promise<Array<Offer | string>> => {
    const [found] = await readPools(client, chainId, [{ token: root, quotes: [coin] }]), side = way === "in" ? "buy" : "sell";
    const live = found.filter((p) => p.live);
    if (!live.length) return ["there is no pool on Uniswap with money in it"];
    const quotes = await quoteAll(client, chainId, live.map((pool) => ({ pool, side, amountIn: amount, worst: worstAt(pool, side, 0.05) })));
    return quotes.map((q) => {
      if (!q.fills) return "on Uniswap " + WHY[q.why ?? "size"];
      const swap = swapFor(chainId, q, wallet, Math.max(0, 1 - Number(least) / Number(q.amountOut)));
      return { by: "a pool on Uniswap", gives: q.amountOut, spender: swap.approve.spender, call: swap };
    });
  };
  const asked = await Promise.allSettled([spark(), pools()]);
  return asked.flatMap((a, i) => (a.status === "fulfilled" ? a.value : (i ? "Uniswap" : "Spark") + (noAnswer(a.reason) ? " did not answer" : " cannot be asked (" + (a.reason as Error).message.split("\n")[0].slice(0, 100) + ")")));
}

/**
 * The best way to change this amount now, checked and not sent. Throws NotChanged when there is none, when it would lose more than
 * `mostLost`, or when it cannot be checked.
 */
export async function planChange(client: PublicClient, chainId: ChainId, wallet: Address, way: Way, amount: bigint, mostLost = MOST_LOST): Promise<Change> {
  const root = SAVINGS[chainId], coin = COIN[chainId], [from, to]: Coin[] = way === "in" ? [coin, root] : [root, coin];
  const what = say(amount, from) + " into " + to.symbol, cannot = (why: string) => new NotChanged("On " + CHAIN_SHORT[chainId] + " " + say(amount, from) + " cannot be changed into " + to.symbol + " now: " + why + ".");
  const fair = fairFor(chainId, way, amount, await savingsRate(client, chainId)), least = after(fair, mostLost);
  if (!least) throw cannot("it is too little");

  const vault = "the savings vault", adapter = SAVINGS_XDAI_ADAPTER;
  const all: Array<Offer | string> =
    chainId === 100
      ? [way === "in" ? { by: vault, gives: fair, call: { address: adapter, abi, functionName: "depositXDAI", args: [wallet], value: amount } } : { by: vault, gives: fair, spender: adapter, call: { address: adapter, abi, functionName: "redeemXDAI", args: [amount, wallet] } }]
      : chainId === 1
        ? [way === "in" ? { by: vault, gives: fair, spender: root.address, call: { address: root.address, abi, functionName: "deposit", args: [amount, wallet] } } : { by: vault, gives: fair, call: { address: root.address, abi, functionName: "redeem", args: [amount, wallet, wallet] } }]
        : await offers(client, chainId, wallet, way, amount, least);
  const no = all.filter((o) => typeof o === "string");
  for (const o of all.filter((o) => typeof o !== "string").sort((a, b) => (b.gives > a.gives ? 1 : b.gives < a.gives ? -1 : 0))) {
    const calls: PlannedCall[] = [];
    if (o.spender) {
      const allowed = await withRetry(() => client.readContract({ address: from.address!, abi: erc20FullAbi, functionName: "allowance", args: [wallet, o.spender!] }), "allowance");
      if (allowed < amount) calls.push({ label: "let " + o.by + " take " + say(amount, from), address: from.address!, abi: erc20FullAbi, functionName: "approve", args: [o.spender, amount] });
    }
    calls.push({ label: "change " + what, ...o.call });
    const sim = await simulateSequence(client, wallet, calls);
    if (!sim.supported) throw cannot(stopReason(sim)!.replace(/^The whole trade/, "it").replace(/\.$/, ""));
    if (sim.firstFailure >= 0) {
      no.push(o.by + " refuses it: " + sim.results[sim.firstFailure].error);
      continue;
    }
    // plain xDAI leaves no trace among the tokens, so there the vault's own answer counts
    const brings = to.address ? (sim.changes[to.address.toLowerCase()] ?? 0n) : ((sim.results[sim.results.length - 1].result as bigint | undefined) ?? 0n);
    const loss = 1 - Number(brings) / Number(fair);
    // nobody gives away more than that: one of the two prices is wrong, and nobody knows which
    if (loss < -0.01) no.push(o.by + " gives " + (-loss * 100).toFixed(1) + "% more than the savings are worth, so one of the two prices is wrong");
    else if (loss > mostLost) no.push(o.by + " would take " + (loss * 100).toFixed(2) + "% of it, and at most " + (mostLost * 100).toFixed(2) + "% is accepted");
    else return { chainId, way, from, to, amount, brings, loss: Math.max(0, loss), costs: Math.max(0, loss) * Number(formatUnits(way === "in" ? amount : fair, coin.decimals)), by: o.by, calls, gas: sim.gasUsed };
  }
  // several pools often have the same reason
  throw cannot(list([...new Set(no)]));
}

// ---------------------------------------------------------------- what was changed

export interface Changed {
  /** the lines of one change have the same */
  id: string;
  at: string;
  chain: number;
  wallet: Address;
  why: "to trade" | "to send back";
  /** "20 USDC" */
  gave: string;
  /** "17.8416 sUSDS": what was expected, and once it is done what arrived */
  got: string;
  /** dollars lost on the way, without the network's fee */
  cost: number;
  by: string;
  state: "begun" | "done" | "failed";
  tx?: Hex;
  block?: string;
  /** why it failed */
  reason?: string;
}
/** Where an agent's changes are written down, a line for each. SEER_CONVERSIONS moves this program's own (tests use it). */
export const conversionsOf = (agent: string | undefined) => (agent === AGENT && process.env.SEER_CONVERSIONS?.trim()) || path.join(recordsOf(agent).queue, "conversions.jsonl");

const isChange = (c: Partial<Changed> | null): c is Changed =>
  !!c && [c.id, c.at, c.wallet].every((v) => typeof v === "string") && (c.block === undefined || /^\d+$/.test(String(c.block)));
/** All that an agent's wallet changed, the oldest first, each by its last line. A line that a crash cut short, or that says something else, is passed over. */
export function changesOf(agent: string | undefined): Changed[] {
  const file = conversionsOf(agent), all = new Map<string, Changed>();
  for (const line of openable(file, () => (existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : []))) {
    try {
      const c = JSON.parse(line) as Partial<Changed> | null;
      if (isChange(c)) all.set(c.id, c);
    } catch {
      /* empty, or cut short */
    }
  }
  return [...all.values()];
}

function write(agent: string | undefined, c: Changed): void {
  const file = conversionsOf(agent);
  withLock(file, () => {
    mkdirSync(path.dirname(file), { recursive: true });
    addLines(file, [c]);
  });
}

const of = (agent: string | undefined, chainId: ChainId, wallet: Address) => changesOf(agent).filter((c) => c.chain === chainId && c.wallet.toLowerCase() === wallet.toLowerCase());
/** The newest block in which this wallet is known to have changed something. After ten minutes every endpoint is past it. */
export function lastBlock(agent: string | undefined, chainId: ChainId, wallet: Address, now = Date.now()): bigint {
  const mine = of(agent, chainId, wallet).filter((c) => c.block && Math.abs(now - Date.parse(c.at)) < 600_000);
  return mine.reduce((most, c) => (BigInt(c.block!) > most ? BigInt(c.block!) : most), 0n);
}

const DAY_MS = 24 * 3600_000;
/** Why the coin on this chain could not be changed the last time that a trade needed it, for a person who looks. Nothing once it worked again, or after a day. */
export function lastTrouble(agent: string | undefined, chainId: ChainId, wallet: Address, now = Date.now()): string | undefined {
  // what did not go on the way back is no trade, and the person who was at the keyboard has been told
  const last = of(agent, chainId, wallet).filter((c) => c.state !== "failed" || c.why === "to trade").at(-1);
  return last?.state === "failed" && now - Date.parse(last.at) < DAY_MS ? last.reason : undefined;
}
/**
 * Writes down why nothing could even be tried; which servers were asked, and what each said, is in the log of the run. There is a run
 * every half hour, and while it is the same reason one line does for some hours.
 */
export function noteTrouble(agent: string | undefined, chainId: ChainId, wallet: Address, said: string): void {
  const reason = said.replace(/( Try again in a few minutes\.)? Asked: .*$/s, "");
  if (lastTrouble(agent, chainId, wallet, Date.now() + DAY_MS - 6 * 3600_000) === reason) return;
  write(agent, { id: randomUUID(), at: new Date().toISOString(), chain: chainId, wallet, why: "to trade", gave: "", got: "", cost: 0, by: "", state: "failed", reason });
}

export interface Hands {
  walletClient: WalletClient;
  /** in whose records it is written down */
  agent: string | undefined;
  why: Changed["why"];
  /** Asked before each transaction: after a night in which the PC slept somebody else may be at work. */
  still?: () => boolean;
  log?: TxLogger;
}

/**
 * Why something was not sent or did not come through, in a line. Whoever sends speaks of a trade that nobody must send again: this is
 * none, and doing it again is safe, because whoever does waits for what is still on its way (nextNonce).
 */
export function whyNot(e: unknown): string {
  // "... reverted with the following reason:", and that one stands on the next line
  const [first, second = ""] = (e as Error).message.split("\n"), said = first.endsWith(":") ? first + " " + second : first;
  // "reverted" says nothing to a person
  const no = /^(?:The contract function "\w+"|Execution) reverted(?: with (?:the following )?(?:reason|signature): ?(.*?)| for an unknown reason)?\.?$/i.exec(said);
  const reason = no?.[1]?.replace(/^execution reverted:? ?/i, "").slice(0, 300);
  if (no) return reason ? "it was refused: " + reason : "it was refused, and no reason was given";
  const failed = /^Transaction (0x[0-9a-f]{64}) reverted\.?$/i.exec(said);
  if (failed) return "it failed on the network, and nothing but its fee is gone: " + failed[1];
  return said.replace(/ Do not (?:send this trade again|rerun the trade)(?:: [^.]*)?\./, "").slice(0, 400);
}

/** Sends a planned change and writes it down, before and after. Returns what arrived, by the receipt. */
export async function makeChange(client: PublicClient, c: Change, h: Hands): Promise<{ got: bigint; tx: Hex; block: bigint }> {
  const wallet = h.walletClient.account!.address;
  const line: Changed = { id: randomUUID(), at: new Date().toISOString(), chain: c.chainId, wallet, why: h.why, gave: say(c.amount, c.from), got: say(c.brings, c.to), cost: Number(c.costs.toFixed(6)), by: c.by, state: "begun" };
  write(h.agent, line);
  let last: TxResult | undefined, step = "";
  try {
    for (const [i, { label, ...call }] of c.calls.entries()) {
      step = label;
      if (h.still?.() === false) throw new NotChanged(line.gave + (c.from.symbol === "xDAI" ? " was" : " were") + " not changed after all, because this run is over.");
      last = await sendAndWait(h.walletClient, client, c.chainId, call, label, h.log, i === c.calls.length - 1);
    }
  } catch (e) {
    const why = whyNot(e), reason = why.startsWith("it ") ? "\"" + step + "\" " + why.slice(3) : why;
    write(h.agent, { ...line, at: new Date().toISOString(), state: "failed", reason });
    throw (e as Error).message.startsWith(reason) ? e : new Error(reason, { cause: e });
  }
  const { hash: tx, receipt, changes } = last!;
  const out = () => parseEventLogs({ abi, eventName: "Withdraw", logs: receipt.logs }).filter((l) => l.address.toLowerCase() === c.from.address!.toLowerCase()).reduce((sum, l) => sum + l.args.assets, 0n);
  const got = c.to.address ? (changes[c.to.address.toLowerCase()] ?? 0n) : out();
  const lost = c.costs + Number(formatUnits(c.brings - got, c.to.decimals)) * (c.way === "in" ? Number(formatUnits(c.amount, c.from.decimals)) / Number(formatUnits(c.brings, c.to.decimals)) : 1);
  write(h.agent, { ...line, at: new Date().toISOString(), got: say(got, c.to), cost: Number(Math.max(0, lost).toFixed(6)), state: "done", tx, block: String(receipt.blockNumber) });
  return { got, tx, block: receipt.blockNumber };
}
