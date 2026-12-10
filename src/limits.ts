/**
 * Budget mode's spending caps, enforced where money leaves: in `npm run trade --yes` itself, so they hold whichever
 * way a trade was started (the queue's executor, a person, or an AI that was not supposed to).
 *
 *   MAX_TRADE  the most one trade may spend
 *   MAX_DAILY  the most all trades together may spend in any 24 hours
 *
 * Every live trade in budget mode is written to .queue/spend.jsonl before its first transaction is sent, so a trade
 * that fails half-way still counts: the caps err on the side of spending less. In the cloud the workflow commits
 * this file, so the next run sees it. A trade's "spend" is its --size: the collateral swapped in on a direct buy,
 * the complete sets minted on a split or a fade (their net cost is lower once the other legs are sold).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { limits } from "./settings.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// SEER_SPEND_LEDGER moves it (tests use it)
const LEDGER = process.env.SEER_SPEND_LEDGER?.trim() || path.join(ROOT, ".queue", "spend.jsonl");
const DAY_MS = 24 * 3600_000;

interface Spend {
  at: string;
  chain: number;
  market: string;
  route: string;
  size: number;
}

function ledger(): Spend[] {
  if (!existsSync(LEDGER)) return [];
  const out: Spend[] = [];
  for (const line of readFileSync(LEDGER, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Spend);
    } catch {
      /* a line cut short by a crash is skipped */
    }
  }
  return out;
}

/** What budget-mode trades spent in the last 24 hours. */
export function spentLastDay(now = Date.now()): number {
  return ledger()
    .filter((s) => now - Date.parse(s.at) < DAY_MS)
    .reduce((a, s) => a + (Number(s.size) || 0), 0);
}

/** Why a trade of `size` may not be sent now, or undefined when it may. */
export function overLimit(size: number): string | undefined {
  const { maxTrade, maxDaily } = limits();
  if (maxTrade !== undefined && size > maxTrade + 1e-9) return "this trade spends " + size + ", over MAX_TRADE " + maxTrade + ".";
  if (maxDaily !== undefined) {
    const spent = spentLastDay();
    if (spent + size > maxDaily + 1e-9) return "trades in the last 24 hours spent " + spent.toFixed(2) + "; " + size + " more would pass MAX_DAILY " + maxDaily + ".";
  }
  return undefined;
}

export function recordSpend(entry: Omit<Spend, "at">): void {
  mkdirSync(path.dirname(LEDGER), { recursive: true });
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}
