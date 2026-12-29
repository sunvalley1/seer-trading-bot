/**
 * Switches the bot on with the settings that were given or are there already: which agents can run, their wallets, the
 * schedule, and what a person has to send to whom. `npm start` does this after the link, `npm run setup` after its questions.
 *
 * What an AI assistant reads here is all it has to tell the person: every line stands for itself, and no key is ever shown.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { AGENTS, enabledAgents, type AgentDef } from "./agents.js";
import { keyMissing, makeMissingWallets, moreWallets, takeRecords, takeWaiting, walletAddress, walletOf } from "./agent-wallets.js";
import { afterCutOff, whatChanged, whyStopped } from "./changed.js";
import { agentStates, cliOf, outdated, type AgentState } from "./clis.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { rereadEnv } from "./env.js";
import { keyInEnv, setEnvValues } from "./envfile.js";
import { limitsText, noRoom } from "./limits.js";
import { holdLock } from "./lock.js";
import type { Options } from "./options.js";
import { ROOT, STOP_FILE, SWITCH_LOCK } from "./paths.js";
import { emptyPurse, forEach, lacking, moneyFor, purseOf } from "./purse.js";
import { budget, worthSending } from "./ready.js";
import { atWork, cycleTimes, nextCycleAt, noteStartedAgain, roundIsOver, SWITCH_LIMIT_MS } from "./records.js";
import { turnScheduleOn } from "./schedule.js";
import { readScope, type ScopeEntry } from "./scope.js";
import { botMode, type BotMode } from "./settings.js";
import { cleanName } from "./names.js";
import { list, OFFLINE, row, when } from "./words.js";

/** The mode that was given, else the one that is set, else budget. (Without BOT_MODE, settings.ts takes the careful one.) */
export const modeNow = (o: Pick<Options, "mode"> = {}): BotMode => o.mode ?? (process.env.BOT_MODE?.trim() || process.env.LIQUIDITY_SIGNER?.trim().toLowerCase() === "key" ? botMode() : "budget");

/**
 * The agents that are set. Those of the other mode do not count: four agents with a small wallet each are the usual start in
 * budget mode, but on a person's one wallet they would be four AIs that each ask for a yes to the same trades.
 */
export const agentsSet = (mode: BotMode): AgentDef[] => (modeNow() === mode ? enabledAgents() : []);

/** Who is to trade: those that were given or are set. Else all four, and for a person who approves every trade the first that can run. */
export function chosen(o: Options, mode: BotMode, states: AgentState[]): AgentDef[] {
  if (o.agents) return o.agents;
  const set = agentsSet(mode);
  if (set.length || mode === "budget") return set.length ? set : [...AGENTS];
  // a folder from before there were four keeps the program it had
  const before = cliOf(process.env.PASS_COMMAND ?? "");
  const able = states.filter((s) => !s.trouble);
  return [(able.find((s) => s.agent.cli === before) ?? able[0] ?? states[0]).agent];
}

/** The agents by the program that runs them: "Opus, Fable (Claude Code) and Astra, Sol (Codex)". */
function byProgram(states: AgentState[]): string {
  const of = new Map<string, string[]>();
  for (const s of states) of.set(s.cli?.name ?? "a command of its own", [...(of.get(s.cli?.name ?? "a command of its own") ?? []), s.agent.name]);
  return list([...of].map(([program, names]) => names.join(", ") + " (" + program + ")"));
}

interface Funded {
  id?: string;
  name: string;
  wallet: Address;
  isNew: boolean;
}

/**
 * What to send, for each chain that has markets: one line when it is the same for all, else one for each wallet that needs
 * some. A person's own wallet has no name: the sentence around these lines says whose it is.
 */
async function funding(wallets: Funded[], active: readonly ScopeEntry[], chains: ChainId[]): Promise<{ lines: string[]; idle: string[]; ready: string[]; unread: string[]; soon: boolean }> {
  /** `idle`: where nothing can be bought now, whatever the wallets hold */
  const seen = await forEach(chains, async (chain) => {
    const lines: string[] = [], idle: string[] = [], ready: string[] = [], unread: string[] = [], here = active.filter((e) => e.chain === chain);
    let soon = false;
    try {
      const money = await moneyFor(chain, here);
      const purses = await Promise.all(wallets.map(({ wallet, isNew }) => (isNew ? emptyPurse : purseOf)(chain, wallet, money)));
      const wanted = await worthSending(chain, here);
      if (!wanted.length) return { lines, idle: [CHAIN_SHORT[chain]], ready, unread, soon };
      const needs = wallets.map(({ id, name, wallet }, i) => ({ id, name, wallet, purse: purses[i], lacks: lacking(purses[i], budget(), wanted) }));
      const sends = new Set(needs.map((n) => n.lacks?.send));
      const all = !wallets[0].name ? "" : wallets.length > 1 ? "each wallet " : "the wallet ";
      if (sends.size === 1 && needs[0].lacks) return { lines: [all + needs[0].lacks.send], idle, ready, unread, soon };
      for (const n of needs) {
        if (n.lacks) lines.push(n.name + "'s wallet " + n.lacks.send);
        else ready.push((n.name && n.name + " on ") + CHAIN_SHORT[chain] + (n.purse.usd !== undefined ? " ($" + n.purse.usd.toFixed(2) + ")" : ""));
        if (!n.lacks && !roundIsOver(n.id, chain)) soon = true;
      }
    } catch (e) {
      unread.push(CHAIN_SHORT[chain] + " did not answer (" + cleanName((e as Error).message.split("\n")[0], 160) + "), so it is not known yet what the wallets hold or need there. Check that this PC is online. To see it later: npm run status");
    }
    return { lines, idle, ready, unread, soon };
  });
  const [lines, idle, ready, unread] = (["lines", "idle", "ready", "unread"] as const).map((what) => seen.flatMap((s) => s[what])), soon = seen.some((s) => s.soon);
  if (unread.length > 1 && unread.length === chains.length) return { lines, idle, ready, unread: [OFFLINE + " So it is not known yet what the wallets hold or need. When it is online again: npm run status"], soon };
  return { lines, idle, ready, unread, soon };
}

/** Puts "Approve Seer trades" on the desktop. */
function makeShortcut(): boolean {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "approve-shortcut.ps1")], { cwd: ROOT, stdio: "ignore", windowsHide: true, timeout: 60_000 });
  return r.status === 0;
}

/** Whether an agent has a wallet of its own. One whose file cannot be read is said wherever it matters. */
function hasWallet({ id }: AgentDef): boolean {
  try {
    return !!walletOf(id);
  } catch {
    return false;
  }
}

/**
 * Writes what was given into .env, and the default for what is not there yet, so that a person can see and change it. Returns what they have to
 * hear when agents stop trading from wallets of their own by this, or from the person's: from then on nobody looks after what is in there.
 */
export function saveSettings(o: Options, mode: BotMode, agents: readonly AgentDef[]): string | undefined {
  const left = agentsSet("budget").filter((a) => (mode !== "budget" || !agents.includes(a)) && hasWallet(a)), many = left.length > 1;
  const yours = mode === "budget" && modeNow() === "approve" && !!process.env.LIQUIDITY_WALLET?.trim();
  const keep = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
  setEnvValues({
    BOT_MODE: mode,
    AGENTS: agents.map((a) => a.id).join(","),
    BANKROLL_MAX: o.bankroll ?? keep("BANKROLL_MAX", "20"),
    MAX_TRADE: o.maxTrade ?? keep("MAX_TRADE", "5"),
    MAX_DAILY: o.maxDaily ?? keep("MAX_DAILY", "10"),
    CYCLE_STARTS: o.times ?? cycleTimes().join(","),
    ...(mode === "approve" ? { LIQUIDITY_WALLET: o.wallet ?? walletAddress(keep("LIQUIDITY_WALLET", "")) } : {}),
  });
  // this program goes on with what it has just written down, not with what it was started with
  process.env.LIQUIDITY_SIGNER = mode === "budget" ? "key" : "metamask";
  if (yours) return "The bot does not trade from your own wallet any more. What you hold there in markets stays yours, and nobody sells it or collects what it wins. To collect what it has won: npm run setup -- --mode approve, and then npm run approve";
  if (!left.length) return undefined;
  return list(left.map((a) => a.name)) + (many ? " do not trade from their own wallets" : " does not trade from its own wallet") + " any more. What is in there stays, and nobody sells it or collects what it wins. To take it out: npm run wallet";
}

/**
 * Lets one program at a time through, until it ends. An assistant that waits no longer types `npm start` again while the first one
 * is still at work, and side by side each would make wallets: those of the second would take the place of the ones that the first
 * has just shown to somebody who is about to send money there.
 */
async function alone(say: (line: string) => void): Promise<void> {
  if (holdLock(SWITCH_LOCK, SWITCH_LIMIT_MS)) {
    say("Another npm start or npm stop is at work in this folder. Waiting until it is done ...");
    while (holdLock(SWITCH_LOCK, SWITCH_LIMIT_MS)) await new Promise((r) => setTimeout(r, 1_000));
  }
  rereadEnv(); // what was set in another window since this one began holds: it can stand at its question for a long time
}

/** Whether somebody typed `npm stop` after this program began. That was the last word, so it counts. */
function stoppedMeanwhile(): boolean {
  const at = statSync(STOP_FILE, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return at > performance.timeOrigin && at < Date.now() + 1_000; // one from the future says only that the clock was set back
}

/** Returns false when the bot does not run now; why, and what to do, has then been said. */
export async function turnOn(o: Options, say: (line: string) => void = console.log): Promise<boolean> {
  await alone(say);
  const mode = modeNow(o);
  const states = await agentStates(o.agents ?? (agentsSet(mode).length ? agentsSet(mode) : AGENTS));
  const want = chosen(o, mode, states);
  const mine = states.filter((s) => want.some((a) => a.id === s.agent.id));
  const able = mine.filter((s) => !s.trouble);
  const off = mine.filter((s) => s.trouble);

  // ---------------------------------------------------------------- who can run
  /** the agents that miss the same thing, in one line */
  const missing = [...new Set(off.map((s) => s.trouble!.what))].map((what) => {
    const these = off.filter((s) => s.trouble!.what === what);
    return list(these.map((s) => s.agent.name)) + (these.length > 1 ? " are" : " is") + " off: " + what + ". " + these[0].trouble!.fix + "   and then: npm start";
  });
  if (!able.length) {
    const left = saveSettings(o, mode, want);
    say(row("Agents", "none can run yet.", ...missing, ...(left ? [left] : [])));
    return false;
  }
  say(row("Agents", byProgram(able), ...missing));
  for (const cli of new Map(able.map((s) => [s.cli?.run, s.cli])).values()) {
    const old = cli && (await outdated(cli));
    if (old) say(row("", old));
  }

  // ---------------------------------------------------------------- settings and wallets
  const oldWallet = process.env.LIQUIDITY_WALLET, left = saveSettings(o, mode, want);
  if (left) say(row("", left));
  // an AI that was cut off may have changed the bot, and then the person hears of it before it goes on by that. What they have just set counts already
  const cutOff = await afterCutOff();
  if (cutOff) {
    say(row("Running", "no: " + cutOff));
    return false;
  }
  let wallets: Funded[];
  if (mode === "approve") {
    const wallet = process.env.LIQUIDITY_WALLET as Address, [{ agent }] = able;
    // from a folder that was one bot before
    takeRecords(agent.id);
    takeWaiting(agent.id);
    wallets = [{ id: agent.id, name: "", wallet, isNew: false }];
    say(row("Wallet", wallet + " (yours): nothing is sent from it without your yes"));
  } else {
    const without = able.filter((s) => !walletOf(s.agent.id));
    if (without.length) say(row("", "making " + (without.length > 1 ? without.length + " wallets" : "a wallet") + ", a moment ..."));
    const made = makeMissingWallets(able.map((s) => s.agent), oldWallet);
    wallets = able.map((s) => ({ id: s.agent.id, name: s.agent.name, wallet: walletOf(s.agent.id)!, isNew: made.some((m) => m.agent.id === s.agent.id && !m.tookOver) }));
    const keyless = wallets.map((w) => keyMissing(w.name, w.id, w.wallet));
    const here = wallets.filter((_, i) => !keyless[i]);
    say(row("Wallets", "each agent has its own" + (made.length === able.length ? ", made just now" : "") + (here.length === wallets.length ? "; the keys are encrypted on this PC" : ""), ...wallets.map((w) => w.name.padEnd(8) + w.wallet + (made.some((m) => m.wallet === w.wallet && m.tookOver) ? "   (the wallet this bot had before)" : ""))));
    for (const why of keyless) if (why) say(row("", why));
    wallets = here; // nobody should send money to one that cannot use it
    if (!wallets.length) return false;
    if (made.some((m) => !m.tookOver)) {
      say(row("", "If this PC breaks, the keys are gone. To keep a copy: npm run wallet -- export"));
      // whoever had the bot in another folder has sent money there, and is about to be asked for it again
      const more = moreWallets();
      if (more) say(row("", more));
    }
  }
  say(row("Limits", "each agent: " + limitsText() + "     (change: npm run setup)", ...(noRoom() ? [noRoom()!] : [])));
  const bare = keyInEnv();
  if (bare) say(row("Danger", bare + "."));

  // ---------------------------------------------------------------- the schedule
  if (stoppedMeanwhile()) {
    say(row("Running", "no: " + (whyStopped() ?? "npm stop was typed while this was at work. To start the bot after all: npm start")));
    return false;
  }
  // after the bot had stopped itself this says once more why, and after an update the first round need not tell of it
  const changed = whatChanged();
  if (changed) say(row("Careful", changed));
  if (existsSync(STOP_FILE)) noteStartedAgain();
  rmSync(STOP_FILE, { force: true });
  const { trouble, plain } = turnScheduleOn();
  if (trouble) {
    say(row("Running", "not yet: " + trouble));
    return false;
  }
  const times = cycleTimes();
  say(row("Running", "every day at " + list(times) + ", while this PC is on and you are signed in to Windows"));
  if (plain) say(row("", "Windows allowed only a simple schedule: it rests while the PC runs on battery, and does not wake it."));
  if (mode === "approve") say(row("", "You are told when trades wait for you. To see them: npm run approve" + (makeShortcut() ? ", or 'Approve Seer trades' on your desktop" : "")));

  // ---------------------------------------------------------------- the money
  const active = readScope().filter((e) => e.active), chains = [...new Set(active.map((e) => e.chain))];
  // on several networks that can take a minute, and a window in which nothing happens looks broken
  if (chains.length) say(row("Money", "looking at the wallets on " + list(chains.map((c) => CHAIN_SHORT[c])) + ", a moment ..."));
  const { lines, idle, ready, unread, soon } = await funding(wallets, active, chains);
  if (unread.length) say("\n" + unread.join("\n"));
  if (idle.length) say("\nOn " + list(idle) + " nothing can be traded now, so no money is needed there yet. To see when that changes: npm run status");
  if (lines.length) {
    say("");
    say((mode === "approve" ? "To trade, your wallet needs" : "To start trading, send") + (lines.length === 1 ? " " + lines[0] + "." : ":"));
    if (lines.length > 1) for (const l of lines) say("  - " + l);
    say(mode === "approve" ? "The bot starts to look for trades within half an hour after the money arrives, and asks you before each one." : "Send only what you can afford to lose. Trading starts by itself within half an hour after the money arrives.");
  }
  if (ready.length) {
    if (!lines.length) say("");
    say((mode === "approve" ? "Your wallet is ready on " : "Ready to trade: ") + list(ready) + ". " + (soon ? (atWork() ? "The bot is at work now; the next round is " : "A round begins now; the next one is ") : "This round is done; the next one is ") + when(nextCycleAt()) + ".");
  }
  say("Stop: npm stop      See what they do: npm run status");
  return true;
}
