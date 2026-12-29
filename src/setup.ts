/**
 * `npm run setup`   changes how the bot works: who sends the trades, the limits, the agents, the times
 *
 * At a keyboard it asks, and Enter keeps what is there. An AI assistant writes what to change instead; what is not named stays:
 *   npm run setup -- --max-trade 10 --max-daily 30
 *   npm run setup -- --mode approve --wallet <address>
 *   npm run setup -- --agents opus,sol --times 09:00,18:00
 *
 * The settings go into .env, never a key. A bot that is running goes on with them at once; one that is not is started with
 * `npm start`, which also takes the link of the market.
 */
import { AGENT, ownerOnly } from "./env.js";
import { existsSync } from "node:fs";
import { walletAddress } from "./agent-wallets.js";
import { AGENTS } from "./agents.js";
import { askFor, finish, KEYBOARD } from "./ask.js";
import { agentStates } from "./clis.js";
import { ENV_FILE } from "./envfile.js";
import { noRoom } from "./limits.js";
import { agentsFrom, dollarsFrom, modeFrom, readOptions, timesFrom, type Options } from "./options.js";
import { STOP_FILE } from "./paths.js";
import { hurry } from "./purse.js";
import { cycleTimes } from "./records.js";
import { ON_WINDOWS, scheduleNow } from "./schedule.js";
import { limits } from "./settings.js";
import { agentsSet, chosen, modeNow, saveSettings, turnOn } from "./turn-on.js";

/** Asks for everything, one after the other. Returns false when the person has gone. */
async function askAll(o: Options): Promise<boolean> {
  const now = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
  console.log("Press Enter to keep what is in the brackets.\n");
  console.log("budget: each agent trades by itself, from a small wallet of its own, within the limits below.");
  console.log("approve: nothing is sent without your yes, and the trades are for your own wallet.");
  o.mode = await askFor("Budget or approve", modeNow(), modeFrom);
  if (!o.mode) return false;
  if (o.mode === "approve") {
    o.wallet = await askFor("The address of your wallet, from Rabby or MetaMask", now("LIQUIDITY_WALLET", ""), walletAddress);
    if (!o.wallet) return false;
  }
  const agents = chosen({ markets: [] }, o.mode, agentsSet(o.mode).length || o.mode === "budget" ? [] : await agentStates(AGENTS));
  o.agents = await askFor("Who trades: opus, fable (Claude Code), astra, sol (Codex)", agents.map((a) => a.id).join(","), agentsFrom);
  if (!o.agents) return false;
  o.maxTrade = await askFor("The most each agent may spend on one trade, in dollars", now("MAX_TRADE", "5"), (t) => dollarsFrom(t, "That"));
  if (!o.maxTrade) return false;
  if (o.mode === "budget") {
    o.maxDaily = await askFor("The most each agent may spend in 24 hours, network fees included, in dollars", now("MAX_DAILY", "10"), (t) => dollarsFrom(t, "That"));
    if (!o.maxDaily) return false;
  }
  o.bankroll = await askFor("The most each agent plans with, in dollars", now("BANKROLL_MAX", "20"), (t) => dollarsFrom(t, "That"));
  if (!o.bankroll) return false;
  o.times = await askFor("When a round begins, every day", cycleTimes().join(","), timesFrom);
  return !!o.times;
}

async function main(): Promise<number> {
  ownerOnly();
  if (AGENT) throw new Error("The settings are for all agents, so npm run setup takes no --agent and no agent may run it.");
  const o = readOptions(process.argv.slice(2));
  if (o.markets.length) throw new Error("A market is added with: npm start -- --market <link>");
  if (!Object.values(o).some((v) => v !== undefined && (!Array.isArray(v) || v.length))) {
    if (!KEYBOARD) throw new Error("Say what to change, for example: npm run setup -- --max-trade 10. The options are --mode, --wallet, --agents, --max-trade, --max-daily, --bankroll and --times. To see what is set now: npm run status");
    if (!(await askAll(o))) return 2;
  }
  const mode = modeNow(o);
  if (mode === "approve" && !o.wallet) {
    try {
      walletAddress(process.env.LIQUIDITY_WALLET ?? "");
    } catch {
      throw new Error("In approve mode the trades are for your own wallet, so its address is needed: npm run setup -- --mode approve --wallet <address>");
    }
  }
  const running = ON_WINDOWS && !existsSync(STOP_FILE) && !!scheduleNow()?.on;
  if (KEYBOARD) console.log("");
  if (running) {
    const ok = await turnOn(o);
    warn();
    return ok ? 0 : 1;
  }
  // without a choice in approve mode it stays open: npm start takes the first agent that can run
  const left = saveSettings(o, mode, o.agents ?? (agentsSet(mode).length ? agentsSet(mode) : mode === "budget" ? AGENTS : []));
  if (left) console.log(left);
  warn();
  if (noRoom()) console.log(noRoom()); // where the bot runs, turnOn() has said it
  console.log("Saved in " + ENV_FILE + ". To start the bot: npm start");
  return 0;
}

/** Limits that do not go together are no mistake, but a person should know which of them counts. */
function warn(): void {
  const { maxTrade, maxDaily } = limits();
  if (modeNow() === "budget" && maxTrade !== undefined && maxDaily !== undefined && maxTrade > maxDaily) console.log("A trade of more than $" + maxDaily + " is refused all the same, because that is the limit for a day.");
}

hurry();
finish(main());
