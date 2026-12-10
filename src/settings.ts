/**
 * The bot's own settings, read from .env (made by `npm run setup`) or, in the cloud, from the job's environment.
 *
 *   BOT_MODE=approve  the bot proposes trades; you approve each one in your own browser wallet (`npm run approve`)
 *   BOT_MODE=budget   the bot trades by itself from a small wallet made only for it (`npm run wallet -- new`),
 *                     within the limits below
 *
 * Spending limits, in the market's collateral (sDAI on Gnosis):
 *   BANKROLL_MAX  the most a pass may plan with; it never plans with more than the wallet holds either
 *   MAX_TRADE     the most one trade may spend; the queue refuses a bigger proposal in both modes
 *   MAX_DAILY     budget mode: the most all trades together may spend in 24 hours
 *
 * Importing this sets LIQUIDITY_SIGNER from BOT_MODE when it is not set: the trading commands read that.
 */
import "dotenv/config";

export type BotMode = "approve" | "budget";

export function botMode(): BotMode {
  const m = (process.env.BOT_MODE ?? "").trim().toLowerCase();
  if (m === "budget" || m === "auto") return "budget";
  if (m === "approve" || m === "manual") return "approve";
  return (process.env.LIQUIDITY_SIGNER ?? "").trim().toLowerCase() === "key" ? "budget" : "approve";
}

if (!process.env.LIQUIDITY_SIGNER?.trim()) process.env.LIQUIDITY_SIGNER = botMode() === "budget" ? "key" : "metamask";

const positive = (name: string): number | undefined => {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : undefined;
};

export function limits(): { bankrollMax?: number; maxTrade?: number; maxDaily?: number } {
  return { bankrollMax: positive("BANKROLL_MAX"), maxTrade: positive("MAX_TRADE"), maxDaily: positive("MAX_DAILY") };
}

/** A label for reports and logs; the model's name is optional in a single-bot folder. */
export const botLabel = () => process.env.MODEL_NAME?.trim() || process.env.BOT_NAME?.trim() || "seer-bot";
