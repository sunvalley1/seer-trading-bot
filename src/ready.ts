/**
 * Whether the AI should be started for an agent on a chain now. If not, one sentence says why and what a person does about
 * it. Starting it anyway would use up the person's AI plan for nothing, or use up the attempts a cycle has.
 *
 * `npm run cycle` asks before it starts a pass, and `npm run pass` asks again for itself. Nothing found here counts as an
 * attempt: half an hour later the next run asks afresh, so what was missing is noticed by itself when it arrives.
 */
import { existsSync } from "node:fs";
import { getAddress, isAddress, type Address } from "viem";
import { agentDef } from "./agents.js";
import { keyMissing, sharedWallet } from "./agent-wallets.js";
import { whyStopped } from "./changed.js";
import { cliOf, findCli, trouble, type Cli } from "./clis.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { AGENT, agentSettings, type AgentSettings } from "./env.js";
import { winnerOf } from "./kinds.js";
import { resting, titleOf } from "./market-list.js";
import { STOP_FILE } from "./paths.js";
import { forEach, heldIn, lacking, marketInfo, moneyFor, ours, over, purseOf, type Money } from "./purse.js";
import { retireFromScope, scopeFor, scopeLines, type ScopeEntry } from "./scope.js";
import { botLabel, botMode, limits } from "./settings.js";
import { count } from "./words.js";

/** An agent, seen from outside: `npm run cycle` and `npm run status` look after all of them in one program. */
export interface Who {
  /** undefined for the folder itself as one bot */
  id?: string;
  name: string;
  wallet?: Address;
  /** what runs it (PASS_COMMAND) */
  command?: string;
  codexHome?: string;
  /** its own file cannot be read, so nothing else is known of it */
  broken?: string;
}

const addressOf = (text: string | undefined): Address | undefined => (text && isAddress(text.trim(), { strict: false }) ? getAddress(text.trim()) : undefined);

/** The agent called `id`; without one, whoever this program runs as. */
export function who(id?: string): Who {
  if (!id || id === AGENT) return { id: AGENT, name: botLabel(), wallet: addressOf(process.env.LIQUIDITY_WALLET), command: process.env.PASS_COMMAND?.trim() || undefined, codexHome: AGENT ? process.env.CODEX_HOME : undefined };
  const def = agentDef(id);
  let own: AgentSettings;
  try {
    own = agentSettings(id);
  } catch (e) {
    return { id: def.id, name: def.name, broken: (e as Error).message }; // the others go on
  }
  return { id: def.id, name: def.name, wallet: addressOf(botMode() === "budget" ? own.wallet : process.env.LIQUIDITY_WALLET), command: own.command ?? def.command, codexHome: own.codexHome };
}

export interface NotNow {
  /**
   * "stopped": the person said so. "no market": none that may be traded is left on this chain. "wallet", "limits", "money" and
   * "AI": a person has to do something. "rests": nothing can be opened in any of its markets now, and there is nothing to sell.
   * "later": something did not answer, and may in half an hour.
   */
  because: "stopped" | "no market" | "wallet" | "limits" | "money" | "AI" | "rests" | "later";
  say: string;
  /** a person who does not know this yet has to hear it: not that a new wallet is empty, which they were told when it was made */
  news: boolean;
  /** for "money": what the wallet lacks, and what to send it (purse.ts) */
  lacks?: { wallet: Address; why: string; send: string };
}

/** The dollars an agent is meant to have: what a pass may plan with at most, $20 when no limit says so. */
export const budget = () => limits().bankrollMax || 20;

/** The markets on this chain that may still be traded, and those that are over since the last look. One that the bot does not touch at all is neither. */
export async function tradable(chainId: ChainId): Promise<{ open: ScopeEntry[]; over: ScopeEntry[] }> {
  const active = await ours(scopeFor(chainId).filter((e) => e.active));
  const done = await forEach(active, over);
  return { open: active.filter((_, i) => !done[i]), over: active.filter((_, i) => done[i]) };
}

/**
 * The money that is worth sending to this chain: that of the markets in which something can be opened now, and none while all of them
 * rest. What somebody sent for one that rests would lie idle, so nobody is asked for it yet.
 */
export async function worthSending(chainId: ChainId, entries: readonly ScopeEntry[]): Promise<Money[]> {
  const asleep = await resting(chainId);
  return moneyFor(chainId, entries.filter((e) => !asleep.some((r) => r.address === e.address)));
}

/**
 * Takes the markets of this chain that are over off the list: the AI has nothing to decide there. What was won in them is
 * collected all the same. Returns what to say of each, like `"<name>" (Gnosis) has settled with "No"`.
 */
export async function retireSettled(chainId: ChainId): Promise<string[]> {
  // one that follows a site stays: its next market comes in its place (refreshFollowed)
  const gone = (await tradable(chainId)).over.filter((e) => !e.follow);
  const retired = gone.length ? retireFromScope((e) => gone.some((o) => o.chain === e.chain && o.address === e.address)) : [];
  return forEach(scopeLines(retired), async (line) => {
    const dead = (await forEach(line.entries, over)).every((why) => why === "dead"), on = titleOf(line) + " (" + CHAIN_SHORT[chainId] + ") ";
    if (line.group) return count(line.entries.length, "market") + " of " + on + (dead ? "can pay nothing any more, because of what happened in the markets above" : "settled");
    if (dead) return on + "can pay nothing any more, because what it depends on did not happen";
    const [e] = line.entries, won = e.kind === "futarchy" ? undefined : winnerOf(await marketInfo(chainId, e.address));
    return on + "has settled" + (won ? " with " + won : "");
  });
}

/** The limits that let nothing through: 0, or what settings.ts counts as 0, which is one that is not written as dollars and, in budget mode, one that is missing. */
export function closedLimits(): string[] {
  const { bankrollMax, maxTrade, maxDaily } = limits();
  const all: Array<[string, number | undefined]> = [["BANKROLL_MAX", bankrollMax], ["MAX_TRADE", maxTrade], ...(botMode() === "budget" ? [["MAX_DAILY", maxDaily] as [string, number | undefined]] : [])];
  return all.filter(([, v]) => v === 0).map(([name]) => name);
}

/**
 * `anyway`: the money is not looked at, for a person who wants to see what the AI is told before sending any. `ai: false`: the AI
 * is not looked for, by a program that runs where there is none.
 */
export async function notNow(chainId: ChainId, agent: Who = who(), opts: { anyway?: boolean; ai?: boolean } = {}): Promise<NotNow | undefined> {
  const on = " on " + CHAIN_SHORT[chainId];
  if (existsSync(STOP_FILE)) return { because: "stopped", say: whyStopped() ?? "The bot is stopped. To start it again: npm start", news: false };
  if (!scopeFor(chainId).some((e) => e.active)) return { because: "no market", say: "There is no market to trade" + on + ". To add one: npm start", news: false };
  if (agent.broken) return { because: "wallet", say: agent.name + " waits: " + agent.broken, news: true };
  if (!agent.wallet) {
    if (botMode() === "approve") return { because: "wallet", say: "It is not set which wallet the trades are for. To set it: npm run setup", news: true };
    // npm start makes one for each agent whose program is there. One that was never there is not news.
    const { problem } = await aiOf(agent);
    if (problem) return { because: "AI", say: agent.name + " is off: " + problem + ". Then: npm start", news: false };
    return { because: "wallet", say: agent.name + " could trade now, but has no wallet yet. To make one: npm start", news: true };
  }
  const wrong = botMode() === "budget" ? (sharedWallet(agent.id, agent.wallet) ?? keyMissing(agent.name, agent.id, agent.wallet)) : undefined;
  if (wrong) return { because: "wallet", say: wrong, news: true };
  const closed = closedLimits();
  if (closed.length) return { because: "limits", say: agent.name + " may spend nothing: " + closed.join(" and ") + (closed.length > 1 ? " are" : " is") + " 0, missing in .env, or not written as a number of dollars. To change it: npm run setup", news: true };
  try {
    const { open, over } = await tradable(chainId);
    if (!open.length) return { because: "no market", say: over.length ? "Every market" + on + " has settled, so there is nothing left to trade there. To add another: npm start" : "There is no market" + on + " that the bot can trade. To add one: npm start", news: true };
    if (!opts.anyway) {
      const purse = await purseOf(chainId, agent.wallet, await moneyFor(chainId, open));
      const holds = purse.used && (await heldIn(purse.wallet, scopeFor(chainId))).length > 0, poor = !!lacking(purse, budget());
      const wanted = poor || !holds ? await worthSending(chainId, open) : [];
      if (!wanted.length && !holds) return { because: "rests", say: "On " + CHAIN_SHORT[chainId] + " nothing can be traded now, so no AI is started there and no money is needed yet.", news: false };
      const lacks = poor ? lacking(purse, budget(), wanted) : undefined;
      // Without fees nothing can be sent, not even a sale. Without money a position can still be sold.
      if (lacks && (!purse.enoughGas || !holds))
        return { because: "money", say: agent.name + " waits: " + (botMode() === "budget" ? "its" : "your") + " wallet " + lacks.why + ". Send " + purse.wallet + " " + lacks.send + ".", news: purse.used, lacks: { wallet: purse.wallet, ...lacks } };
    }
  } catch (e) {
    return { because: "later", say: CHAIN_SHORT[chainId] + " did not answer (" + (e as Error).message.split("\n")[0].slice(0, 160) + "). The next run tries again.", news: false };
  }
  if (opts.ai === false) return undefined;
  const { problem } = await aiOf(agent);
  return problem ? { because: "AI", say: agent.name + " waits: " + problem, news: true } : undefined;
}

const asked = new Map<string, { at: number; cli: Promise<Cli> }>();
/** Two agents share a program, and a run looks after all four: one answer does for a few minutes. */
const ASKED_MS = 5 * 60_000;

/** The program that runs this agent, and what keeps it from doing so. */
export async function aiOf(agent: Who): Promise<{ cli?: Cli; problem?: string }> {
  if (!agent.command) return { problem: "no AI is set for it. To choose the agents: npm run setup" };
  const id = cliOf(agent.command);
  if (!id) return {}; // a command of the person's own: what it needs, nobody knows
  const home = id === "codex" ? agent.codexHome : undefined;
  const key = id + "|" + (home ?? "");
  const known = asked.get(key);
  const cli = known && Date.now() - known.at < ASKED_MS ? known.cli : findCli(id, home);
  if (cli !== known?.cli) asked.set(key, { at: Date.now(), cli });
  const found = await cli;
  const wrong = trouble(found, home);
  return wrong ? { cli: found, problem: wrong.what + ". " + wrong.fix } : { cli: found };
}
