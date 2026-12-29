/**
 * How much money a trade may use: what the wallet has, what the agent works with and what the limits leave, all of it in the money of
 * the market. `plan`, `trade` and `fleet` get it here, so that nothing is planned that a limit would refuse a minute later.
 */
import { formatUnits, type PublicClient } from "viem";
import type { Args } from "./args.js";
import { usdPerGas, type Means } from "./entry.js";
import { amountArg } from "./estimate.js";
import { spentLastDay } from "./limits.js";
import { unitsFor, usdPerToken, usdPerUnit } from "./money.js";
import type { Held } from "./path.js";
import { limits } from "./settings.js";
import { DEFAULT_LIMITS } from "./sizing.js";
import type { MarketSnapshot } from "./snapshot.js";
import { tidy } from "./view.js";

export interface Allowance {
  /** Dollars for one of the root's money as the limits count it, never too low, and who says so. Undefined when nothing does. */
  limitUsd?: number;
  source?: string;
  /** dollars for one as it is, to compare a gain with gas */
  usd?: number;
  /** dollars for one unit of gas */
  gasUsd?: number;
  /** the root's money in the wallet; undefined when no wallet is known */
  cash?: number;
  /** what the agent works with */
  bankroll: number;
  /** what one trade, and all of them together, may take out of the wallet now */
  one: number;
  all: number;
  /** dollars that a day's limit leaves; undefined where there is none */
  left?: number;
  /** what was assumed or changed, in sentences */
  notes: string[];
  /** nobody looks at a trade before it is sent */
  unattended: boolean;
}

/** The gas of all trades that somebody makes in a day, and more. */
const GAS_OF_A_DAY = 50e6;
/**
 * What of the dollars that a day leaves may be planned with, because the network's fees count for the day as well and a plan that uses all of it
 * would end at its last trade. No trade may cost more gas than a share of what it spends (sizing.ts), so where gas is dear that share is enough.
 */
const withoutFees = (left: number, gasUsd = 0): number => left - Math.min(GAS_OF_A_DAY * gasUsd, (left * DEFAULT_LIMITS.maxGasShare) / (1 + DEFAULT_LIMITS.maxGasShare));

/** The options that say how much there is, as numbers. Throws a sentence when one of them is wrong. `unattended`: nobody looks at a trade before it is sent. */
export function meansTyped(args: Args, unattended: boolean): { bankroll?: number; usd?: number } {
  // in a proposal a wallet can hold only the asset, or only the money: then it can still sell, or buy, and the other of the two is 0
  const stock = amountArg(args, "asset-bankroll", "0.5", true), bankroll = amountArg(args, "bankroll", "20", stock !== undefined), usd = amountArg(args, "usd", "0.05");
  if (usd !== undefined && unattended) throw new Error("--usd is for a person who looks at every trade. A bot that trades by itself needs a source for the price: leave it out.");
  if (args["use-held"] && unattended) throw new Error("--use-held is for a person who looks at every trade: it uses up tokens that are a bet of their own. Leave it out.");
  return { bankroll, usd };
}

/** `args`: see meansTyped(). Without anybody who looks at a trade the day has a limit too. `instead`: dollars for one, never too low, where nothing on the chain says them. */
export async function allowanceOf(client: PublicClient, s: Pick<MarketSnapshot, "chainId" | "root" | "wallet">, args: Args, unattended: boolean, instead?: { usd: number; source: string }): Promise<Allowance> {
  const { root } = s, { bankroll: asked, usd: said } = meansTyped(args, unattended), notes: string[] = [];
  const [high, now, gasUsd] = await Promise.all([usdPerUnit(client, s.chainId, root.address).then((p) => p ?? instead), usdPerToken(client, s.chainId, root.address).then((p) => p.usd, () => undefined), usdPerGas(client, s.chainId).catch(() => undefined)]);
  if (high && said !== undefined) notes.push("One " + root.symbol + " is $" + tidy(high.usd) + " (" + high.source + "), so --usd was not used.");
  const limitUsd = high?.usd ?? said, usd = high ? now ?? high.usd : said;
  const units = (dollars: number | undefined) => (dollars === undefined ? Infinity : limitUsd === undefined ? 0 : unitsFor(dollars, limitUsd));
  const { bankrollMax, maxTrade, maxDaily } = limits(), most = units(bankrollMax);
  const cash = s.wallet && Number(formatUnits(s.wallet.held(root.address), root.decimals));
  // the agent is told the figure of a few minutes ago, and the price has moved a little since
  if (asked !== undefined && asked > 1.02 * most) notes.push("It is planned with " + tidy(most) + " " + root.symbol + " and not with " + tidy(asked) + ", because $" + bankrollMax + " is the most this bot plans with (BANKROLL_MAX).");
  const bankroll = asked === undefined ? Math.min(cash ?? 0, most) : asked > 1.02 * most ? most : asked, purse = cash ?? bankroll;
  const left = unattended && maxDaily !== undefined ? Math.max(0, maxDaily - spentLastDay()) : undefined, all = Math.min(purse, units(left && withoutFees(left, gasUsd)));
  return { limitUsd, source: high?.source ?? (said === undefined ? undefined : "what you said"), usd, gasUsd, cash, bankroll: Number(bankroll.toPrecision(6)), one: Math.min(all, units(maxTrade)), all, left, notes, unattended };
}

/** Why no gain can be compared with the gas now, and the exit code of a command that ends there: 2 when an option answers it, 1 when only time does. A price is taken from nobody but a person who looks at every trade. */
export function unpriced(a: Allowance, symbol: string): { why: string; code: 1 | 2 } | undefined {
  const later = " could not be read, so a gain cannot be compared with the gas. Try again in a few minutes.";
  if (a.usd === undefined) return a.unattended ? { why: "What one " + symbol + " is worth in dollars" + later, code: 1 } : { why: "Nothing says what one " + symbol + " is worth in dollars, so a gain cannot be compared with the gas. Say it yourself: --usd <dollars for one " + symbol + ">.", code: 2 };
  return a.gasUsd === undefined ? { why: "What gas costs in dollars" + later, code: 1 } : undefined;
}

/** What the sizing needs. Throws the sentence of unpriced(). */
export function meansOf(a: Allowance, s: Pick<MarketSnapshot, "root">, held: Held, atRisk?: Means["atRisk"]): Means {
  const no = unpriced(a, s.root.symbol);
  if (no || a.usd === undefined || a.gasUsd === undefined) throw new Error(no?.why);
  return { held, cash: a.one, usd: a.usd, usdPerGas: a.gasUsd, ...(atRisk ? { atRisk } : {}) };
}
