/**
 * What a wallet can do on one chain now: the money it has to trade with, whether it can pay the network's fees, and in which
 * of the bot's markets it holds something. What a person has sent and the bot has not changed yet counts like the money it becomes.
 *
 * The AI is not started for a wallet that can do nothing (ready.ts): a pass uses up the person's AI plan the same, whether
 * it may trade or not.
 */
import { formatEther, formatUnits, isAddressEqual, type Address, type PublicClient } from "viem";
import { marketFactoryAbi } from "./abis.js";
import { getPublicClient, tellSoon } from "./clients.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, SEER_ADDRESSES, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { erc20FullAbi, withRetry } from "./dex.js";
import { after, COIN, enoughGas, fairFor, feesFor, MOST_LOST, SAVINGS, spareCoin, toSend } from "./fund.js";
import { futarchyBalances, futarchySnapshot, gasReserve, payingSlot, type FutarchySnapshot } from "./futarchy.js";
import { noAnswer } from "./many.js";
import { readMarket, type MarketInfo } from "./market-view.js";
import { savingsRate, usdPerUnit } from "./money.js";
import { newest } from "./newest.js";
import { originsOf } from "./origin.js";
import type { ScopeEntry } from "./scope.js";
import { botMode, limits } from "./settings.js";
import { DEFAULT_LIMITS } from "./sizing.js";
import { list } from "./words.js";

/** The networks as they are named in what is told: "Gnosis: 16 sDAI", "7 sUSDS on Ethereum". */
const NETWORK = Object.values(CHAIN_SHORT).join("|");
/**
 * Whether `text` names this savings dollar as the money of the markets. On a network whose markets are made of the other one it is a coin
 * that somebody sent by mistake, and there the same text says that the bot does not trade with it.
 */
const namesIt = (text: string, symbol: string): boolean =>
  text.split("\n").some((line) =>
    [...line.matchAll(new RegExp("\\b" + symbol + "\\b", "g"))].some(({ index }) => {
      const on = [...line.slice(0, index).matchAll(new RegExp("\\b(" + NETWORK + "):", "g"))].at(-1)?.[1] ?? new RegExp("\\bon (" + NETWORK + ")\\b").exec(line.slice(index))?.[1];
      return !on || (Object.keys(SAVINGS) as unknown as ChainId[]).some((c) => CHAIN_SHORT[c] === on && SAVINGS[c].symbol === symbol);
    }),
  );

/**
 * What the savings dollars are that are named in `text`, for a person who has sent another coin and does not know them. Undefined where
 * none is named, and where the bot makes none (`made`): in approve mode.
 */
export function savingsWords(text: string, made = botMode() === "budget"): string | undefined {
  const names = [...new Set(Object.values(SAVINGS).map((s) => s.symbol))].filter((n) => namesIt(text, n));
  if (!names.length || !made) return undefined;
  const [are, them, they] = names.length > 1 ? ["are savings dollars", "them", "They earn"] : ["is a savings dollar", "it", "It earns"];
  return list(names) + " " + are + ": Seer's markets are made of " + them + ". The bot makes " + them + " out of the coin that you send, right before it trades, and changes " + them + " back when you take your money out.\n" + they + " interest, so one is worth more than a dollar.";
}

/** Under this a pass can do nothing but look: no trade is worth its fees and the AI's time. */
const LEAST_USD = 1;
/**
 * The dollars that a wallet needs before a trade fits: one puts in MIN_TRADE at least, and at most a fifth of the money goes into one market.
 * Never more than the wallet is meant to have (`dollars`): whoever sent what they were asked for is not asked again, and that nothing fits
 * into such a small budget is said with the limits (noRoom in limits.ts).
 */
const leastFor = (dollars: number) => Math.min(dollars, Math.max(LEAST_USD, limits().minTrade / DEFAULT_LIMITS.maxPerMarket));
/** In whole cents, as it is shown: a coin counts with the most that changing it may cost, and whoever sent a dollar has a dollar here. */
const isPoor = (usd: number, least: number) => Math.round(usd * 100) < Math.round(least * 100);
/** Reads at the same moment. With more, the free endpoints start to refuse. */
const AT_A_TIME = 6;
/** Eight tries wait about a minute in all: a laptop that has just woken needs that long to find its network again. */
let tries = 8;
/** For a program that a person is waiting for: they would rather hear soon that something does not answer. One that `sends` their money waits out what is over in a minute. */
export function hurry(sends = false): void {
  tries = 2;
  tellSoon(!sends);
}

/** A token that markets are paid for with. */
export interface Money {
  address: Address;
  /** as a person sends it: where the bot wraps ETH by itself, that is ETH */
  symbol: string;
  decimals: number;
  /** what the limits count one as, in dollars; undefined when nothing prices it now */
  usd?: number;
  /** the chain's savings dollar, which ordinary markets are paid for with, and some proposals */
  root: boolean;
  /** what a proposal prices, not what it is paid for with: it is traded when it is there, and nobody is asked to send it */
  asset?: boolean;
}

export interface Purse {
  wallet: Address;
  chainId: ChainId;
  /** what it can trade with; of the savings dollar also what the bot will make of `coin` */
  money: Array<Money & { amount: number }>;
  /** Budget mode: what is there of the coin that a person sends, above what the fees need. The bot changes it right before a trade. `makes`: savings dollars. */
  coin?: { symbol: string; amount: number; makes: number };
  /** dollars of all of it; undefined when there is some that nothing prices now */
  usd?: number;
  /** the coin that pays the fees, all of it */
  gas: number;
  enoughGas: boolean;
  /** how much of it a wallet should have, where that is more than usual */
  fees?: number;
  /** it has sent something here before, so it may hold what it bought */
  used: boolean;
}

const clientOf = (chainId: ChainId) => getPublicClient(chainId) as PublicClient;

const kept = new Map<string, Promise<unknown>>();
/** Asked once per program. What failed is asked again the next time. */
function once<T>(key: string, ask: () => Promise<T>): Promise<T> {
  let answer = kept.get(key) as Promise<T> | undefined;
  if (!answer) {
    answer = ask();
    kept.set(key, answer);
    answer.catch(() => kept.delete(key));
  }
  return answer;
}

/** Does `work` for each, a few at a time, and keeps the order. */
export async function forEach<A, B>(all: readonly A[], work: (a: A) => Promise<B>, atATime = AT_A_TIME): Promise<B[]> {
  const out = new Array<B>(all.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(atATime, all.length) }, async () => {
      for (let i = next++; i < all.length; i = next++) out[i] = await work(all[i]);
    }),
  );
  return out;
}

/** What the sets of this chain's ordinary markets are made from. */
export const rootMoney = (chainId: ChainId): Promise<Money> =>
  once("money " + chainId, async () => {
    const client = clientOf(chainId);
    const read = <T>(address: Address, abi: readonly unknown[], functionName: string) => withRetry(() => client.readContract({ address, abi, functionName } as Parameters<typeof client.readContract>[0]) as Promise<T>, functionName, tries);
    const address = await read<Address>(SEER_ADDRESSES[chainId].MarketFactory, marketFactoryAbi, "collateralToken");
    const [symbol, decimals, price] = await Promise.all([read<string>(address, erc20FullAbi, "symbol"), read<number>(address, erc20FullAbi, "decimals"), usdPerUnit(client, chainId, address)]);
    if (!price) kept.delete("money " + chainId); // the next question may find one
    return { address, symbol, decimals: Number(decimals), usd: price?.usd, root: true };
  });

/** An ordinary market as the chain has it. */
export const marketInfo = (chainId: ChainId, address: Address): Promise<MarketInfo> => once("market " + chainId + address, () => withRetry(() => readMarket(clientOf(chainId), chainId, address), "market " + address, tries));
/** A futarchy proposal as the chain has it. */
export const proposalInfo = (chainId: ChainId, address: Address): Promise<FutarchySnapshot> => once("proposal " + chainId + address, () => futarchySnapshot(clientOf(chainId), chainId, address));

/**
 * These entries without those that none of Seer's factories made, or that hang on such a one: only somebody who writes into markets.json by
 * hand gets one onto the list. The bot touches it nowhere, and whatever it is asked brings no answer, which would look like a silent chain.
 * That the chain could not be asked is an error, and never this.
 */
export async function ours<E extends Pick<ScopeEntry, "chain" | "address">>(entries: readonly E[]): Promise<E[]> {
  const strange = new Set<E>();
  for (const chainId of new Set(entries.map((e) => e.chain))) {
    const here = entries.filter((e) => e.chain === chainId), markets = here.map((e) => e.address);
    // a sentence about one of them is an answer, and is not asked for four times; the next run asks for it again
    const ask = () => originsOf(clientOf(chainId), chainId, markets).catch((e: Error) => { if (noAnswer(e)) throw e; return e; }); // prettier-ignore
    const from = await once("origins " + chainId + markets.join(), async () => {
      const said = await withRetry(ask, "where the markets come from", tries);
      if (said instanceof Error) throw said;
      return said;
    });
    here.forEach((e, i) => from[i].may === "never" && strange.add(e));
  }
  return entries.filter((e) => !strange.has(e));
}

/**
 * Why nothing can be traded in it any more. "settled": its answer is there, and only collecting is left. "dead": it hangs, through however many
 * markets, on an outcome that did not come, and pays nothing, whatever its own answer will be. Undefined: it is open.
 */
export async function over(e: Pick<ScopeEntry, "chain" | "address" | "kind">): Promise<"settled" | "dead" | undefined> {
  if (e.kind === "futarchy") {
    const s = await proposalInfo(e.chain, e.address);
    return payingSlot(s) !== undefined ? "settled" : s.path.dead !== undefined ? "dead" : undefined;
  }
  let m = await marketInfo(e.chain, e.address);
  if (m.payoutReported) return "settled";
  // what is read of a market tells of the one above it, and that one can hang on another
  for (; BigInt(m.parentMarket.id); m = await marketInfo(e.chain, m.parentMarket.id)) if (m.parentMarket.payoutReported && m.parentMarket.payoutNumerators[Number(m.parentOutcome)] === 0n) return "dead";
  return undefined;
}

/** The first of these entries that hangs on this market of a chain, through however many others; undefined when none does. */
export async function hangingOn(chain: number, market: string, entries: readonly ScopeEntry[]): Promise<ScopeEntry | undefined> {
  const all = await ours(entries.filter((e) => Number(e.chain) === Number(chain))), above = await forEach(all, async (e): Promise<Address[]> => {
    if (e.kind === "futarchy") return (await proposalInfo(e.chain, e.address)).levels.slice(0, -1).map((l) => l.proposal);
    const up: Address[] = [];
    for (let m = await marketInfo(e.chain, e.address); BigInt(m.parentMarket.id); m = await marketInfo(e.chain, m.parentMarket.id)) up.push(m.parentMarket.id);
    return up;
  });
  return all.find((_, i) => above[i].some((a) => a.toLowerCase() === market.toLowerCase()));
}

/** The two tokens of a proposal, the money first. A sell needs the other one, so a wallet can trade with either. */
async function proposalMoney(e: Pick<ScopeEntry, "chain" | "address">): Promise<Money[]> {
  const s = await proposalInfo(e.chain, e.address);
  return Promise.all(
    [s.money, s.asset].map(async (t, i) => {
      const wraps = !!WRAPPED_NATIVE[e.chain] && isAddressEqual(WRAPPED_NATIVE[e.chain]!, t.address);
      return { address: t.address, symbol: wraps ? NATIVE_SYMBOL[e.chain] : t.symbol, decimals: t.decimals, usd: (await once("usd " + e.chain + t.address, () => usdPerUnit(clientOf(e.chain), e.chain, t.address)))?.usd, root: isAddressEqual(t.address, SAVINGS[e.chain].address), asset: i === 1 };
    }),
  );
}

/** What a unit of gas costs now. When nobody says, 0: then what is usually enough has to do. */
const gasPrice = (chainId: ChainId): Promise<bigint> => once("gas " + chainId, () => withRetry(() => clientOf(chainId).getGasPrice(), "gas price", tries)).catch(() => 0n);

/** What these markets of one chain are traded with. */
export async function moneyFor(chainId: ChainId, list: readonly ScopeEntry[]): Promise<Money[]> {
  const entries = await ours(list), ordinary = entries.some((e) => e.kind === "market") ? [await rootMoney(chainId)] : [];
  const pairs = await forEach(entries.filter((e) => e.kind === "futarchy"), proposalMoney);
  const all = [...ordinary, ...pairs.map((p) => p[0]), ...pairs.map((p) => p[1])];
  return all.filter((m, i) => all.findIndex((x) => isAddressEqual(x.address, m.address)) === i);
}

export async function purseOf(chainId: ChainId, wallet: Address, money: readonly Money[], mode = botMode()): Promise<Purse> {
  const client = clientOf(chainId), root = money.find((m) => m.root && !m.asset);
  // in approve mode the wallet is the person's own, and nothing in it is changed
  const coin = root && mode === "budget" ? COIN[chainId] : undefined;
  const balance = (address: Address) => withRetry(() => client.readContract({ address, abi: erc20FullAbi, functionName: "balanceOf", args: [wallet] }), "balanceOf", tries);
  let [native, sent, price, ofCoin, held] = await Promise.all([
    withRetry(() => client.getBalance({ address: wallet }), "getBalance", tries),
    withRetry(() => client.getTransactionCount({ address: wallet }), "getTransactionCount", tries),
    gasPrice(chainId),
    coin?.address ? balance(coin.address) : undefined,
    Promise.all(money.map((m) => balance(m.address))),
  ]);
  // Who reads that a wallet is empty sends money, for the second time perhaps. One endpoint alone may be wrong, so the others are asked, too.
  if (!native && !ofCoin && !held.some(Boolean)) {
    const all = await newest(chainId, wallet, [...money.map((m) => m.address), ...(coin?.address ? [coin.address] : [])], 0n, 0).catch(() => undefined);
    if (all) [native, ofCoin, held] = [all.native, coin?.address && all.held(coin.address), money.map((m) => all.held(m.address))];
  }
  const spare = coin ? spareCoin(chainId, ofCoin ?? native, price) : 0n;
  const amount = Number(formatUnits(spare, coin?.decimals ?? 18));
  // as if changing it cost the most it may: what is planned with it is then there
  const makes = spare ? Number(formatUnits(after(fairFor(chainId, "in", spare, await savingsRate(client, chainId)), MOST_LOST), root!.decimals)) : 0;
  const wrapped = WRAPPED_NATIVE[chainId]!;
  const cash = money.map((m, i) => {
    // the bot wraps ETH by itself, all but what the fees need
    const extra = isAddressEqual(wrapped, m.address) && native > gasReserve(chainId) ? native - gasReserve(chainId) : 0n;
    return { ...m, amount: Number(formatUnits(held[i] + extra, m.decimals)) + (m === root ? makes : 0) };
  });
  // a proposal can be paid for with the very coin that the savings dollar is made from: it is there only once
  const twice = coin && money.some((m) => isAddressEqual(m.address, coin.address ?? wrapped)) ? makes * (root!.usd ?? 0) : 0;
  const usd = cash.every((m) => m.usd !== undefined || !m.amount) ? cash.reduce((sum, m) => sum + m.amount * (m.usd ?? 0), 0) - twice : undefined;
  return { wallet, chainId, money: cash, ...(spare ? { coin: { symbol: coin!.symbol, amount, makes } } : {}), usd, gas: Number(formatEther(native)), enoughGas: enoughGas(chainId, native, price), fees: feesFor(chainId, price), used: sent > 0 };
}

/** So many tokens of a proposal are worth a cent. By the price, because a hundredth of a token of what it prices can be a lot; without a price a millionth is enough. */
const aCent = (amount: bigint, t: Money): boolean => Number(formatUnits(amount, t.decimals)) * (t.usd ?? 1e4) >= 0.01;

/**
 * The markets among these in which the wallet holds something that has not paid out yet. Under a hundredth of a token pays a
 * cent at most, and the Invalid token that is left over when the others were sold is worth next to nothing: neither is a
 * position that somebody has to look after. Nor are the specks that stay in the wallet when somebody has sold out of a proposal.
 * Two markets with the same question share their tokens: that is one position, and the first of the two counts.
 */
export async function heldIn(wallet: Address, entries: readonly ScopeEntry[]): Promise<ScopeEntry[]> {
  const open = (await forEach(await ours(entries), async (e) => ((await over(e)) ? undefined : e))).filter((e): e is ScopeEntry => !!e);
  const held = new Set<ScopeEntry>();
  for (const chainId of new Set(open.map((e) => e.chain))) {
    const client = clientOf(chainId);
    const here = open.filter((e) => e.chain === chainId);
    const all = (await forEach(here.filter((e) => e.kind === "market"), async (e) => (await marketInfo(chainId, e.address)).wrappedTokens.slice(0, -1).map((token) => ({ e, token })))).flat();
    const tokens = [...new Map([...all].reverse().map((t) => [t.token.toLowerCase(), t])).values()].reverse();
    // allowFailure: false, because a balance that could not be read must not pass for none
    const ask = () => client.multicall({ contracts: tokens.map((t) => ({ address: t.token, abi: erc20FullAbi, functionName: "balanceOf" as const, args: [wallet] as const })), allowFailure: false });
    const amounts = tokens.length ? await withRetry(ask, "balances", tries) : [];
    tokens.forEach((t, i) => amounts[i] >= 10n ** 16n && held.add(t.e));
    for (const e of here.filter((e) => e.kind === "futarchy")) {
      const [money, asset] = await proposalMoney(e), b = await futarchyBalances(client, await proposalInfo(chainId, e.address), wallet);
      if (b.moneySlots.some((n) => aCent(n, money)) || b.assetSlots.some((n) => aCent(n, asset))) held.add(e);
    }
  }
  return open.filter((e) => held.has(e));
}

const short = (x: number, digits = 4) => String(Number(x.toPrecision(digits)));

/**
 * What the wallet lacks to trade on this chain, and what to send for it: `why` goes after "the wallet", `send` after "send
 * it". Undefined when it has enough. `dollars`: how much it is meant to have. `wanted`: the money that is worth sending now
 * (worthSending in ready.ts). Whoever tells a person what to send asks here, so that everything says the same.
 */
export function lacking(p: Purse, dollars: number, wanted: readonly Money[] = p.money): { why: string; send: string } | undefined {
  const on = " on " + CHAIN_SHORT[p.chainId], gas = NATIVE_SYMBOL[p.chainId], coin = COIN[p.chainId];
  // with money that nothing prices now it is not known to be too little
  const least = leastFor(dollars), under = "less than $" + (Number.isInteger(least) ? least : least.toFixed(2)), poor = p.usd !== undefined && isPoor(p.usd, least);
  if (!poor && p.enoughGas) return undefined;
  const fees = p.fees ?? feesFor(p.chainId), few = !p.enoughGas && p.gas >= feesFor(p.chainId) / 20;
  if (!poor) return { why: "has " + (p.usd === undefined ? "money" : "$" + p.usd.toFixed(2)) + on + " to trade with, but not enough " + gas + " to pay the network's fees" + (few ? ", which are high now" : ""), send: toSend(p.chainId, dollars, [], fees) };
  const money = p.money.filter((m) => !m.asset && wanted.some((w) => isAddressEqual(w.address, m.address))).map((m) => (!m.root ? m : botMode() === "budget" ? { symbol: coin.symbol, usd: 1 } : { symbol: m.symbol, usd: m.usd, name: SAVINGS[p.chainId].name }));
  // where one coin is for both, only what is there above the money for fees can be traded with
  const both = money.some((m) => m.symbol === gas) && p.gas < fees;
  const send = toSend(p.chainId, dollars, money, !p.enoughGas || both ? fees : 0);
  if (!p.enoughGas) return { why: p.usd ? "has " + under + on : "has no money" + on + " yet", send };
  return { why: "has " + short(p.gas) + " " + gas + on + ", which pays the fees, but " + under + " to trade with", send };
}

/** What goes after "To trade it needs": what lacking() has to send, as "more" where something is there already, because just before it was said how much that is. */
export function needed(p: Purse, dollars: number, wanted?: readonly Money[]): string | undefined {
  const send = lacking(p, dollars, wanted)?.send, some = p.usd !== undefined && p.usd >= 0.005;
  return send && (some && isPoor(p.usd!, leastFor(dollars)) ? "more: " : "") + send;
}

/** The purse of a wallet that was made a moment ago: nobody has to be asked what is in it. */
export async function emptyPurse(chainId: ChainId, wallet: Address, money: readonly Money[]): Promise<Purse> {
  return { wallet, chainId, money: money.map((m) => ({ ...m, amount: 0 })), usd: 0, gas: 0, enoughGas: false, fees: feesFor(chainId, await gasPrice(chainId)), used: false };
}

/** Less than a millionth of a coin, or what is shown as $0.00, is dust that somebody sent, or what a trade could not use up: to a person, nothing. */
const some = (amount: number, usd?: number) => amount >= 1e-6 && !(usd && usd < 0.005);
/** What is in it, for a person, like "12.4 sDAI ($15.10) and 5 xDAI ($5.00) to trade with" and "1 xDAI for fees"; nothing when it is empty. */
export function contents(p: Purse): string[] {
  const { coin } = p, rate = p.money.find((m) => m.root)?.usd;
  const one = (amount: number, symbol: string, usd?: number) => (some(amount, usd) ? [short(amount, 5) + " " + symbol + (usd ? " ($" + usd.toFixed(2) + ")" : "")] : []);
  const fees = p.gas - (coin && !COIN[p.chainId].address ? coin.amount : 0);
  const money = [
    ...p.money.flatMap((m) => {
      const own = m.amount - (m.root && !m.asset ? (coin?.makes ?? 0) : 0);
      return one(own, m.symbol, m.usd && own * m.usd);
    }),
    // one that a proposal is paid for with is in the list already
    ...(coin && !p.money.some((m) => m.symbol === coin.symbol) ? one(coin.amount, coin.symbol, rate && (coin.makes * rate) / (1 - MOST_LOST)) : []),
  ];
  return [...(money.length ? [list(money) + " to trade with"] : []), ...(some(fees) ? [short(fees, 3) + " " + NATIVE_SYMBOL[p.chainId] + " for fees"] : [])];
}
