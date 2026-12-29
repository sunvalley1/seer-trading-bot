/**
 * Where everything is. Without an agent the bot's records are in the folder itself, as they always were; an agent's are in
 * agents/<id>/, and no agent reads another's.
 */
import path from "node:path";
import { agentDef } from "./agents.js";
import { AGENT, ROOT } from "./env.js";

/** The code folder: package.json, .env, PASS.md, scripts/. */
export { ROOT };

/** The folder an agent keeps its wallet's address, reports, queue and logs in. */
export function stateOf(agentId: string): string {
  return path.join(ROOT, "agents", agentDef(agentId).id);
}

/** Where an agent's records are; without one, those of the folder as one bot. For the programs that look after all agents. */
export function recordsOf(agentId: string | undefined): { state: string; passes: string; queue: string; tradeLogs: string } {
  const state = agentId ? stateOf(agentId) : ROOT;
  return { state, passes: path.join(state, ".passes"), queue: path.join(state, ".queue"), tradeLogs: path.join(state, ".trade-logs") };
}

const own = recordsOf(AGENT);
/** The folder of the agent this process runs as; the code folder without one. */
export const STATE: string = own.state;
export const PASSES: string = own.passes;
export const QUEUE: string = own.queue;
export const TRADE_LOGS: string = own.tradeLogs;

/** While this file exists nothing is sent, by any agent. */
export const STOP_FILE: string = path.join(ROOT, ".stopped");
/** Held by the program that turns the bot on or off: one at a time. */
export const SWITCH_LOCK: string = path.join(ROOT, "agents", "switch.lock");
/** What the bot may trade, shared by all agents (scope.ts). */
export const MARKETS_FILE: string = path.join(ROOT, "markets.json");
/** In a copy that runs on GitHub: the newest ChatGPT sign-in, locked (codex-sign-in.ts). */
export const SIGN_IN_FILE: string = path.join(ROOT, "codex-sign-in.json");
/** In a copy that runs on GitHub and asks before it trades: what `npm run approve` has to know in a clone of it (cloud-copy.ts). */
export const CLOUD_FILE: string = path.join(ROOT, "cloud.json");

/** A path as git and GitHub write it: from the code folder, with forward slashes. */
export function inRepo(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}
