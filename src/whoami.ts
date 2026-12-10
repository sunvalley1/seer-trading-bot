/**
 * `npm run whoami`
 *
 * What this bot is set up to do: its mode, its wallet, its chain, its limits and its markets. It prints those and
 * nothing else, and never a key. A pass runs this instead of opening `.env`: whatever an AI reads is copied into its
 * transcript and sent to its provider, so the settings file is not something it should read.
 */
import { canSignFor, keyFile } from "./botkey.js";
import { botLabel, botMode, limits } from "./settings.js";
import { getAddress, isAddress } from "viem";

const line = (k: string, v: string) => console.log(k.padEnd(22) + v);
const mode = botMode();
const wallet = process.env.LIQUIDITY_WALLET;
const { bankrollMax, maxTrade, maxDaily } = limits();
line("BOT", botLabel());
line("BOT_MODE", mode + (mode === "budget" ? "  (trades by itself from its own small wallet, within the limits)" : "  (every trade waits for the human's approval)"));
line("LIQUIDITY_WALLET", wallet ?? "(not set: run `npm run setup`)");
line("CHAIN_ID", process.env.CHAIN_ID ?? "100 (Gnosis, the default)");
line("SIGNER", (process.env.LIQUIDITY_SIGNER ?? "") === "key" ? "the bot wallet's own key" : "your browser wallet, through `npm run approve`");
if (mode === "budget") {
  const where = process.env.PRIVATE_KEY ? "in this job's environment (cloud)" : wallet && isAddress(wallet, { strict: false }) ? keyFile(getAddress(wallet)) : "?";
  line(
    "BOT KEY",
    canSignFor(wallet)
      ? "present, " + where + " (never shown)"
      : process.env.GITHUB_ACTIONS
        ? "not in this job, by design: only the job that sends trades gets it"
        : "MISSING: run `npm run wallet -- new`",
  );
}
line("BANKROLL_MAX", bankrollMax !== undefined ? String(bankrollMax) : "(none: the whole wallet balance)");
line("MAX_TRADE", maxTrade !== undefined ? String(maxTrade) : "(none)");
if (mode === "budget") line("MAX_DAILY", maxDaily !== undefined ? String(maxDaily) : "(none)");
for (const k of Object.keys(process.env).filter((k) => /^PASS_MARKET_LIST(_\d+)?$/.test(k)).sort()) {
  const n = (process.env[k] ?? "").split(",").filter((s) => s.trim()).length;
  line(k, n + " market" + (n === 1 ? "" : "s") + " (listed in the pass prompt; the queue refuses any other)");
}
line("PASS_COMMAND", process.env.PASS_COMMAND ? process.env.PASS_COMMAND.split(" ")[0] + " ..." : "(not set)");
