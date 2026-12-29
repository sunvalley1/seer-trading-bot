/**
 * The bot's own settings, read from .env (made by `npm start`, changed by `npm run setup`) or, in the cloud, from the job's
 * environment. They are the same for every agent; what differs between agents comes from env.ts.
 *
 *   BOT_MODE=approve  the bot proposes trades; you approve each one in your own browser wallet (`npm run approve`)
 *   BOT_MODE=budget   each agent trades by itself from a small wallet of its own (`npm start` makes them), within the limits below
 *
 * Spending limits, in US dollars, for each agent on its own (limits.ts, money.ts):
 *   BANKROLL_MAX  the most a pass may plan with; it never plans with more than the wallet holds either
 *   MAX_TRADE     the most one trade may spend; the queue refuses a bigger proposal in both modes
 *   MAX_DAILY     budget mode: the most all trades together may spend in 24 hours, with the network's fees
 *   MIN_TRADE     the least that a new trade has to put in, 0.50 when nothing is set: less is not worth its fees and its place in the record.
 *                 One that needs no new money may put in less, see tooLittleForGas() in sizing.ts
 *
 * Importing this sets LIQUIDITY_SIGNER from BOT_MODE when it is not set: the trading commands read that.
 */
import { dollarsIn, modeOf } from "./env.js";
import { DEFAULT_LIMITS } from "./sizing.js";

export type BotMode = "approve" | "budget";

export function botMode(): BotMode {
  return modeOf(process.env);
}

if (!process.env.LIQUIDITY_SIGNER?.trim()) process.env.LIQUIDITY_SIGNER = botMode() === "budget" ? "key" : "metamask";

const said = new Set<string>();
/**
 * A limit in dollars, written like 5, 2.50 or $5. One that is set but cannot be read counts as 0: a slip of the pen then
 * stops the bot from spending. Taken for "no limit", as it once was, "5,00" would have let every trade through.
 * `instead`: what counts then, where 0 would not stop anything.
 */
function dollarLimit(name: string, needed = false, instead = 0): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw && !needed) return undefined;
  const n = dollarsIn(raw);
  if (!Number.isNaN(n)) return n;
  if (!said.has(name)) console.error(name + (raw ? " is not written as a number of dollars, like 5 or 2.50" : " is not set") + ". " + (instead ? "$" + instead.toFixed(2) + " counts until that is corrected in .env" : "Nothing may be spent until that is corrected: npm run setup"));
  said.add(name);
  return instead;
}

/**
 * The limits that are set; one that is missing here is not set, and does not limit. In budget mode nobody looks at a trade before
 * it is sent, so the two limits on spending have to be there: a missing one is a slip of the pen, never a wish, and counts as 0.
 */
export function limits(): { bankrollMax?: number; maxTrade?: number; maxDaily?: number; minTrade: number } {
  const alone = botMode() === "budget", least = DEFAULT_LIMITS.minTradeUsd;
  return { bankrollMax: dollarLimit("BANKROLL_MAX"), maxTrade: dollarLimit("MAX_TRADE", alone), maxDaily: dollarLimit("MAX_DAILY", alone), minTrade: dollarLimit("MIN_TRADE", false, least) ?? least };
}

/** A label for reports and logs; the model's name is optional in a single-bot folder. */
export const botLabel = () => process.env.MODEL_NAME?.trim() || process.env.BOT_NAME?.trim() || "seer-bot";
