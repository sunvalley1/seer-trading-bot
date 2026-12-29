/**
 * The wallets of the agents. In budget mode each agent trades from its own, whose address is in agents/<id>/agent.json and
 * whose key is encrypted outside this folder (botkey.ts). In approve mode there is one wallet, the person's: LIQUIDITY_WALLET
 * in .env.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { getAddress, isAddress, type Address } from "viem";
import { AGENTS, type AgentDef } from "./agents.js";
import { canSignFor, keyOpens, newBotKeys, storedWallets } from "./botkey.js";
import { known } from "./changed.js";
import { agentSettings, type AgentSettings } from "./env.js";
import { holderOf, openable, replaceFile, withLock } from "./lock.js";
import { inRepo, recordsOf, stateOf } from "./paths.js";
import { queueOf } from "./queue-file.js";
import { PASS_FOLDER, passesOf, RUN_LIMIT_MS, running } from "./records.js";
import { goesOn, handOverRuns, openRuns } from "./steps.js";
import { count } from "./words.js";

/**
 * An address a person gave. Capital and small letters in it are a checksum: one that does not fit means a slip of the pen, and
 * money sent there would be gone.
 */
export function walletAddress(text: string): Address {
  const typed = text.trim().replace(/^["']|["']$/g, "");
  if (!isAddress(typed, { strict: false })) throw new Error("That is not a wallet address: it starts with 0x and has 40 more characters, 0 to 9 and a to f.");
  if (!isAddress(typed)) throw new Error("There is a typing mistake in the wallet address " + typed + ". Copy it again from your wallet.");
  return getAddress(typed);
}

/** Changes fields of agents/<id>/agent.json and leaves the others as they are. */
export function saveAgentSettings(id: string, values: AgentSettings): void {
  const file = path.join(stateOf(id), "agent.json");
  withLock(file, () => {
    const now = JSON.stringify({ ...agentSettings(id), ...values }, null, 2) + "\n";
    known({ [inRepo(file)]: now }, { [inRepo(file)]: existsSync(file) ? readFileSync(file, "utf8") : undefined }, () => replaceFile(file, now));
  });
}

/** The wallet of an agent; undefined when it has none yet. */
export function walletOf(id: string): Address | undefined {
  const { wallet } = agentSettings(id);
  try {
    return wallet ? walletAddress(wallet) : undefined;
  } catch (e) {
    throw new Error("agents/" + id + "/agent.json: " + (e as Error).message);
  }
}

/**
 * The way to what an agent's own wallet still holds from budget mode while approve mode is on: there every agent works for the person's wallet (env.ts), and
 * no command that sells or collects reaches its own. `then`: what to type once the bot is in budget mode.
 */
export const byBudgetMode = (then: string): string => "npm stop, then npm run setup -- --mode budget, and then " + then + ". Nothing trades until you type npm start. To be asked about every trade again afterwards: npm run setup -- --mode approve, and then npm start";

/** Why nothing can be sent from this wallet here: its key is on another PC, was lost with one, or does not open. Undefined when it can. */
export function noKey(wallet: string): string | undefined {
  if (!canSignFor(wallet)) return "the key of its wallet " + wallet + " is not on this PC";
  if (!keyOpens(wallet)) return "Windows cannot open the key of its wallet " + wallet + " here, because it was copied from another PC, or because somebody reset the password of this Windows account";
  return undefined;
}

/** The same for a person who waits for an agent's trades, with what to do. In the cloud the job that runs the AI has no key on purpose, and the one that sends finds out for itself. */
export function keyMissing(name: string, id: string | undefined, wallet: string): string | undefined {
  const why = process.env.GITHUB_ACTIONS ? undefined : noKey(wallet);
  return why && name + " cannot trade: " + why + ". What is in that wallet can be moved on the PC where its key opens, or with a copy of the key. To give " + name + " a new wallet, " + (id ? "take this one out of agents/" + id + "/agent.json" : "take LIQUIDITY_WALLET out of .env") + ", and then: npm start";
}

/** The agent that has this wallet, looked for among all but `not`. A file that cannot be read counts as no wallet, because nobody can run as that agent either. */
export function agentWith(wallet: string | undefined, not?: string): AgentDef | undefined {
  const same = wallet?.trim().toLowerCase();
  return AGENTS.find((a) => {
    try {
      return !!same && a.id !== not && agentSettings(a.id).wallet?.toLowerCase() === same;
    } catch {
      return false;
    }
  });
}

/**
 * The wallets whose keys are on this PC and that nobody in this folder trades from: another folder of the bot made them. Whoever sets the bot
 * up a second time gets new wallets, and once the first folder is gone nothing else knows of the money that is still in the old ones.
 */
export const walletsElsewhere = (): Address[] => storedWallets().filter((w) => !agentWith(w) && w.toLowerCase() !== process.env.LIQUIDITY_WALLET?.trim().toLowerCase());
/** The same for somebody who may miss that money; undefined when there are none. */
export function moreWallets(): string | undefined {
  const n = walletsElsewhere().length;
  return n ? "This PC also has the " + (n > 1 ? "keys" : "key") + " of " + count(n, "wallet") + " that no agent here uses, for example from another folder of the bot. To see what is in " + (n > 1 ? "them" : "it") + ": npm run wallet -- --other-folders" : undefined;
}

/**
 * Why nothing may be sent from `wallet` by the agent `id` (undefined: the folder as one bot), when another agent has the same one:
 * each would spend up to its whole limit from it, and neither knows of the other's trades. Undefined when it has it alone.
 */
export function sharedWallet(id: string | undefined, wallet: string | undefined): string | undefined {
  const other = agentWith(wallet, id);
  if (!other) return undefined;
  if (!id) return "The wallet " + wallet + " is " + other.name + "'s, and only that agent sends from it, within its own limits. Add this: --agent " + other.id;
  const [first, second] = AGENTS.filter((a) => a.id === id || a === other);
  return first.name + " and " + second.name + " have the same wallet, " + wallet + ". Each agent needs one of its own: take it out of agents/" + second.id + "/agent.json, then run npm start.";
}

/** Throws when two agents have the same wallet, or when an agent's file cannot be read. */
export function requireOwnWallets(): void {
  for (const agent of AGENTS) {
    const why = sharedWallet(agent.id, walletOf(agent.id));
    if (why) throw new Error(why);
  }
}

/**
 * What the folder's one bot has spent today goes on counting, and the proposals it traded are still looked at when they settle. When it was
 * at work at that moment, it has written more since, which is added. An agent that has records of its own, and none of those, keeps them.
 */
export function takeRecords(id: string): void {
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : ""), linesOf = (text: string) => text.split(/\r?\n/).filter((l) => l.trim());
  for (const name of ["spend.jsonl", "executed.jsonl"]) {
    const file = path.join(recordsOf(id).queue, name);
    openable(file, () => {
      const old = linesOf(read(path.join(recordsOf(undefined).queue, name))), text = read(file), its = linesOf(text), more = old.filter((l) => !its.includes(l));
      if (!more.length || (its.length && !its.includes(old[0]))) return;
      mkdirSync(path.dirname(file), { recursive: true });
      // after a line that a crash cut short, the next one would be glued to it
      appendFileSync(file, (/(^|\n)$/.test(text) ? "" : "\n") + more.map((l) => l + "\n").join(""));
    });
  }
}

/**
 * What waits since this folder was one bot, and a trade that was cut off then, are this agent's from now on: nobody else looks there any
 * more. Not while a program of that time is still at work on them: every round of the bot tries it again. A trade is only sent when the
 * pass that queued it has written its report, and that is looked for among the agent's own: so the folder of the pass comes along, and
 * counts as the agent's look at that chain. Without a report nothing was decided, and what it queued stays where it is.
 */
export function takeWaiting(id: string): void {
  const [before, now] = [recordsOf(undefined), recordsOf(id)];
  if (holderOf(path.join(before.queue, "execute.lock"), RUN_LIMIT_MS) || openRuns().some(goesOn)) return;
  takeRecords(id);
  handOverRuns(id);
  const atWork = passesOf(undefined, Date.now() - RUN_LIMIT_MS).filter((p) => running(p)).map((p) => path.basename(p.dir));
  queueOf(undefined).handOver(id, ({ pass }) => {
    if (typeof pass !== "string" || !PASS_FOLDER.test(pass)) return true;
    const its = path.join(before.passes, pass);
    if (atWork.includes(pass) || !existsSync(path.join(its, "report.md"))) return false;
    cpSync(its, path.join(now.passes, pass), { recursive: true });
    return true;
  });
}

/**
 * Makes a wallet for each of these agents that has none, and returns those. `before`: the wallet of this folder from the time when
 * it was one bot. The first agent takes it over, so that the money in it goes on working. Only for one program at a time, which
 * turnOn() sees to: of two side by side, one would replace the wallets of the other.
 */
export function makeMissingWallets(agents: readonly AgentDef[], before?: string): Array<{ agent: AgentDef; wallet: Address; tookOver: boolean }> {
  requireOwnWallets();
  const without = agents.filter((a) => !walletOf(a.id));
  if (!without.length) return [];
  const old = before && isAddress(before, { strict: false }) && canSignFor(before) && !AGENTS.some((a) => walletOf(a.id) === getAddress(before)) ? getAddress(before) : undefined;
  const wallets = [...(old ? [old] : []), ...newBotKeys(without.length - (old ? 1 : 0)).map((m) => m.address)];
  return without.map((agent, i) => {
    const tookOver = wallets[i] === old;
    if (tookOver) {
      takeRecords(agent.id);
      takeWaiting(agent.id);
    }
    saveAgentSettings(agent.id, { wallet: wallets[i] });
    return { agent, wallet: wallets[i], tookOver };
  });
}
