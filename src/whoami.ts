/**
 * `npm run whoami [-- --agent opus]`
 *
 * What an agent is set up to do: its mode, its wallet, its limits and the markets it may trade. It prints those and nothing
 * else, and never a key. A pass runs this instead of opening `.env`: whatever an AI reads is copied into its transcript and
 * sent to its provider, so the settings file is not something it should read.
 */
import { AGENT } from "./env.js";
import { existsSync } from "node:fs";
import { enabledAgents } from "./agents.js";
import { canSignFor, keyOpens } from "./botkey.js";
import { whyStopped } from "./changed.js";
import { lookInClone } from "./cloud-copy.js";
import { CHAIN_SHORT } from "./config.js";
import { isSetUp, NOT_SET_UP } from "./envfile.js";
import { dollars, limitText, spentLastDay } from "./limits.js";
import { titleOf } from "./market-list.js";
import { STOP_FILE } from "./paths.js";
import { who } from "./ready.js";
import { readScope, scopeLines } from "./scope.js";
import { botMode, limits } from "./settings.js";
import { count } from "./words.js";

const line = (k: string, v: string) => console.log(k.padEnd(10) + v);
lookInClone();
// what holds without any settings is not how a bot works that runs on GitHub, and this may be a clone of its copy
if (!isSetUp()) {
  console.log(NOT_SET_UP);
  process.exit(0);
}
const mode = botMode();
const me = who();
const { bankrollMax, maxTrade, maxDaily } = limits();
line("AGENT", AGENT ? me.name : enabledAgents().length ? "none: this folder has " + enabledAgents().map((a) => a.name).join(", ") + ". Give one with --agent" : me.name);
line("MODE", mode + (mode === "budget" ? "  (a script sends the trades it queues from its own small wallet, within the limits)" : "  (every trade it queues waits for the human's approval)"));
if (existsSync(STOP_FILE)) line("STOPPED", whyStopped() ?? "a person stopped the bot: nothing is sent until they start it again");
line("WALLET", me.wallet ?? (mode === "approve" ? "not set yet (npm run setup)" : AGENT || !enabledAgents().length ? "none yet (npm start makes one)" : "each agent has its own"));
if (mode === "budget" && me.wallet) line("KEY", canSignFor(me.wallet) ? (keyOpens(me.wallet) ? "there, encrypted; never shown" : "there, but Windows cannot open it on this PC, so nothing can be sent") : process.env.GITHUB_ACTIONS ? "not in this job, by design: only the job that sends trades gets it" : "MISSING on this PC, so nothing can be sent");
line("LIMITS", "a trade: " + limitText(maxTrade) + (mode === "budget" ? "; 24 hours: " + limitText(maxDaily) : "") + "; a pass plans with: " + (bankrollMax === undefined ? "all the wallet holds" : "at most $" + bankrollMax));
if (mode === "budget" && me.wallet) line("SPENT", dollars(spentLastDay()) + " in the last 24 hours");
try {
  const lines = scopeLines(readScope());
  if (!lines.some((l) => l.active.length)) line("MARKETS", "none");
  lines.forEach((l, i) => {
    const n = l.active.length;
    line(i ? "" : "MARKETS", titleOf(l) + "  " + CHAIN_SHORT[l.chain] + (l.group ? ", " + count(n || l.entries.length, "market") : "") + "  " + l.ref + (n ? "" : "  CLOSED for new trades"));
  });
  line("", "The queue refuses any other market.");
} catch (e) {
  line("MARKETS", (e as Error).message); // the list is damaged
  process.exitCode = 2;
}
