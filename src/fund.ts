/**
 * What to send to an agent's wallet, in words a person can act on.
 *
 * Seer's markets are made of savings dollars, sDAI or sUSDS, which nobody has on an exchange. In budget mode a person sends the coin
 * that these are made from, which every exchange has, and the bot changes it by itself right before it trades (convert.ts). In
 * approve mode the bot changes nothing in the person's own wallet, so there the savings dollar itself is named. A futarchy
 * proposal is paid for with a money token of its own, which the caller names.
 */
import { formatEther, parseEther, type Address } from "viem";
import { CHAIN_SHORT, NATIVE_SYMBOL, SAVINGS_RATE, SEER_ADDRESSES, VAULT_MONEY, type ChainId } from "./config.js";
import { list } from "./words.js";

/** A coin as a wallet shows it. Without an address it is the chain's own coin. */
export interface Coin {
  symbol: string;
  decimals: number;
  address?: Address;
}

const root = (chainId: ChainId) => SEER_ADDRESSES[chainId].Collateral;
/** The savings dollar that the markets of each chain are made of. */
export const SAVINGS: Record<ChainId, Coin & { address: Address; name: string }> = {
  100: { symbol: "sDAI", name: "Savings xDAI", decimals: 18, address: root(100) },
  10: { symbol: "sUSDS", name: "Savings USDS", decimals: 18, address: root(10) },
  8453: { symbol: "sUSDS", name: "Savings USDS", decimals: 18, address: root(8453) },
  1: { symbol: "sDAI", name: "Savings Dai", decimals: 18, address: root(1) },
};
/** The coin that it is made from, which is what a person sends. On Gnosis that is the one that pays the fees, too. */
export const COIN: Record<ChainId, Coin> = {
  100: { symbol: "xDAI", decimals: 18 },
  10: { symbol: "USDC", decimals: 6, address: SAVINGS_RATE[10]![root(10).toLowerCase()].dollar },
  8453: { symbol: "USDC", decimals: 6, address: SAVINGS_RATE[8453]![root(8453).toLowerCase()].dollar },
  1: { symbol: "DAI", decimals: 18, address: VAULT_MONEY[1]![root(1).toLowerCase()] },
};
/**
 * The most that changing the coin into the savings dollar may lose, against the rate at which the savings grow. The vaults and Spark
 * lose nothing. On Optimism Spark has none left, and the one pool there takes 0.05% for itself: in its first days a change lost
 * between 0.004% and 0.05%.
 */
export const MOST_LOST = 0.0008;
/**
 * The same for the way back, which a person sees with its cost before they say yes to it. It is the dearer one: the pool on Optimism
 * takes its 0.05%, and its price stays behind the savings, by about 0.01% a day, until somebody trades there. In its first days it
 * lost between 0.05% and 0.1%.
 */
export const MOST_LOST_BACK = 0.005;
/** Dollars that a person need not be told of: the savings grow by so much between two looks. */
export const NOTHING_LOST = 0.0001;

/** "in": the coin that a person sent into the savings dollar. "out": back into it. */
export type Way = "in" | "out";
/** What this amount is worth in the other one, at `rate`: the coin for one whole savings dollar, with 27 decimals (savingsRate() in money.ts). */
export function fairFor(chainId: ChainId, way: Way, amount: bigint, rate: bigint): bigint {
  const scale = 10n ** BigInt(SAVINGS[chainId].decimals - COIN[chainId].decimals), one = 10n ** 27n;
  return way === "in" ? (amount * scale * one) / rate : (amount * rate) / one / scale;
}
/** What is left of an amount when this share of it is lost. */
export const after = (amount: bigint, lost: number): bigint => (amount * BigInt(Math.round((1 - lost) * 1e6))) / 1_000_000n;

/**
 * For fees: enough for some weeks at the prices of December 2026. A trade and its way out cost about $0.80 on Ethereum, and under
 * a cent on the other three.
 */
const FEES: Record<ChainId, number> = { 100: 1, 10: 0.001, 8453: 0.001, 1: 0.01 };
/** What two trades use, with their ways out. */
const GAS_OF_TWO = 3_000_000n;

/** Two digits, rounded up, so that it never falls short. */
function up(x: number): number {
  const step = 10 ** (Math.floor(Math.log10(x)) - 1);
  return Number((Math.ceil(x / step - 1e-9) * step).toPrecision(2));
}
/** Whether one of a coin is a dollar, whatever a price feed adds to it or takes off today. */
const isDollar = (usd: number) => Math.abs(usd - 1) <= 0.02;

/** The least that a wallet has to have for fees: a twentieth of what it is told to have, or two trades and their ways out at this price of gas, where that is more. */
const least = (chainId: ChainId, gasPrice: bigint) => Math.max(FEES[chainId] / 20, Number(formatEther(GAS_OF_TWO * gasPrice)));
export const enoughGas = (chainId: ChainId, wei: bigint, gasPrice = 0n): boolean => Number(formatEther(wei)) >= least(chainId, gasPrice);
/** What a wallet should have for fees. While gas is dear that is more than usual. */
export const feesFor = (chainId: ChainId, gasPrice = 0n): number => Math.max(FEES[chainId], up(2 * least(chainId, gasPrice)));

/** What a wallet needs so that its money can be sent back, when that takes this much of the chain's own coin: twice as much, because the price of gas moves, and what is left comes back too. */
export const feesToGetOut = (chainId: ChainId, wei: bigint): number => up(Math.max(2 * Number(formatEther(wei)), FEES[chainId] / 10));

/** A cent of the coin that a person sends. Less than that is nothing. */
export const centOf = (chainId: ChainId): bigint => 10n ** BigInt(COIN[chainId].decimals - 2);
/** How much of the coin a person sent may be changed: all of it, but where it pays the fees too, what those need stays. */
export function spareCoin(chainId: ChainId, held: bigint, gasPrice = 0n): bigint {
  const spare = held - (COIN[chainId].address ? 0n : parseEther(String(feesFor(chainId, gasPrice))));
  return spare >= centOf(chainId) ? spare : 0n;
}

/** What to ask for: a coin and what one of it is worth, when that is known. `name`: what a wallet calls it, where its symbol alone says little. */
export interface Wanted {
  symbol: string;
  usd?: number;
  name?: string;
}
/**
 * What goes after "Send it": "21 xDAI on Gnosis (20 to trade with and 1 for fees)", "20 USDC on Optimism, and 0.001 ETH on Optimism
 * for fees". Every coin is named with its network, because sent on another one it does not arrive. Of a coin that nothing prices
 * now, the amount is left out. `fees`: how much of the chain's own coin, 0 when it has enough.
 */
export function toSend(chainId: ChainId, dollars: number, money: readonly Wanted[], fees: number): string {
  const on = " on " + CHAIN_SHORT[chainId], gas = NATIVE_SYMBOL[chainId];
  let owed = fees;
  const parts = money.filter((m, i) => money.findIndex((x) => x.symbol === m.symbol) === i).map((m) => {
    // of a coin that is a dollar, a person sends what they have set as the limit, and the number says already what it is worth
    const n = !m.usd ? undefined : isDollar(m.usd) ? Math.ceil(dollars * 100 - 1e-6) / 100 : up(dollars / m.usd);
    const worth = [m.name, n && !isDollar(m.usd!) ? "worth about $" + dollars : ""].filter(Boolean).join(", ");
    if (m.symbol !== gas || !fees || !n) return (n ? n + " " : "") + m.symbol + on + (worth ? " (" + worth + ")" : "");
    owed = 0;
    return Number((n + fees).toPrecision(6)) + " " + gas + on + " (" + n + " to trade with" + (worth ? ", " + worth + "," : "") + " and " + fees + " for fees)";
  });
  return [list(parts), owed ? owed + " " + gas + on + " for fees" : ""].filter(Boolean).join(", and ");
}
