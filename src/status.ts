/**
 * `npm run status [-- --agent opus]`
 *
 * What the bot is doing, for the person who owns it: whether it runs, what it trades, and for each agent whether it can work,
 * what its wallet holds, what it did last and what it spent. It only looks; nothing is changed and nothing is sent.
 */
import { AGENT } from "./env.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { holdingOn, tradesOf, whyFailed } from "./agent-news.js";
import { keyMissing } from "./agent-wallets.js";
import { enabledAgents } from "./agents.js";
import { finish } from "./ask.js";
import { outdated, type Cli } from "./clis.js";
import { whyStopped } from "./changed.js";
import { wrongClock } from "./clock.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { isSetUp, keyInEnv, NOT_SET_UP } from "./envfile.js";
import { limitsText, noRoom, spentText } from "./limits.js";
import { describe, resting as asleep, restsNow, shown, titleOf } from "./market-list.js";
import { recordsOf, STOP_FILE } from "./paths.js";
import { forPerson, halfDone } from "./half-done.js";
import { notCollected, yoursToCollect } from "./won.js";
import { forEach, hurry, savingsWords } from "./purse.js";
import { aiOf, closedLimits, who, type Who } from "./ready.js";
import { atWork, cameUp, cutOff, cycleStartAt, cycleTimes, isAttempt, maxAttempts, nextCycleAt, passesOf, running, type PassRecord } from "./records.js";
import { ON_WINDOWS, scheduleNow } from "./schedule.js";
import { comesBack, scopeFor, type ScopeEntry, type ScopeLine } from "./scope.js";
import { botMode } from "./settings.js";
import { stillWaiting } from "./unfinished.js";
import { count, list, OFFLINE, row, when } from "./words.js";

const mode = botMode();
const short = (e: unknown) => (e as Error).message.split("\n")[0].slice(0, 160);

/** The chains on which the bot looks for trades now; none when it does not run. */
let traded: ChainId[] = [];

const at = (e: ScopeEntry) => Date.parse(e.addedAt) || 0;
/** What came into contests and the like within the last week, after their link was pasted; undefined when nothing did. */
function newMarkets(lines: readonly ScopeLine[]): string | undefined {
  const came = lines.flatMap((l) => {
    const since = Math.max(Math.min(...l.entries.map(at)) + 60_000, Date.now() - 7 * 24 * 3600_000);
    const late = l.group ? l.active.filter((e) => at(e) > since) : [];
    return late.length ? [count(late.length, "new market") + " in " + titleOf(l) + " since " + when(new Date(Math.min(...late.map(at))))] : [];
  });
  return came.length ? list(came) + ": the bot trades there too" : undefined;
}

/** What an agent did last on each chain. */
function lastPasses(id: string | undefined): string[] {
  const all = passesOf(id);
  const last = [...new Set(all.map((p) => p.chain))].map((chain) => all.filter((p) => p.chain === chain).pop()!);
  return last.length ? last.sort((a, b) => a.started.getTime() - b.started.getTime()).flatMap((p) => told(id, p)) : ["it has not looked at a market yet"];
}

/** What became of a pass, and of what it wanted to trade. */
function told(id: string | undefined, last: PassRecord): string[] {
  const at = when(last.started) + " on " + CHAIN_SHORT[last.chain as ChainId];
  if (running(last)) return ["at work now, since " + at];
  const trades = tradesOf(id, path.basename(last.dir));
  if (last.report) return ["last looked " + at + ": " + (trades.length ? list(trades) : "it found no trade worth making"), ...whyFailed(id, path.basename(last.dir)), "its report: " + path.join(last.dir, "report.md")];
  const start = cycleStartAt();
  const tries = passesOf(id, start.getTime()).filter((p) => p.chain === last.chain && isAttempt(p)).length;
  const next = !traded.includes(last.chain as ChainId) ? "" : last.started < start || tries < maxAttempts() ? ". It is tried again within half an hour" : ". It rests until the next round";
  const what = { stopped: "you stopped it", "usage limit": "the AI plan it runs on had reached its limit", "signed out": "its AI was signed out", "out of time": "its time was over before it had decided (PASS_TIMEOUT_MIN in .env gives it more minutes)" }[last.status] ?? "it did not finish, so it decided nothing";
  return ["last looked " + at + ": " + what + next, "what it wrote: " + path.join(last.dir, "output.log")];
}

/** The chains that did not answer, each with what came back instead. */
const silent = new Map<ChainId, string>();

/** some agent waits for money that a person sends */
let asksForMoney = false;
/** what was said about the wallets: the savings dollars in it are explained once, at the end */
const shownMoney: string[] = [];
/** What is in the wallets, by chain and address: agents that ask first have one wallet together, and that is read once. */
const looked = new Map<string, ReturnType<typeof holdingOn>>();
/** One line for each chain that is, or was, traded: what the wallet has there, and what it needs to trade. `soon` gets the chains to which the bot sends its AI next. */
async function moneyLines(agent: Who, chains: readonly ChainId[], soon: ChainId[]): Promise<string[]> {
  const lines = await forEach(chains, async (chain) => {
    try {
      const which = chain + " " + agent.wallet, asked = looked.get(which) ?? holdingOn(chain, agent.wallet!, agent.id);
      looked.set(which, asked);
      const { has, needs, asks, open, buys, sells, trouble } = await asked;
      const due = traded.includes(chain) && !passesOf(agent.id, cycleStartAt().getTime()).some((p) => p.chain === chain);
      if (due && (sells || (buys && (await asleep(chain)).length < scopeFor(chain).filter((e) => e.active).length))) soon.push(chain);
      if (!open && !has.length) return "";
      asksForMoney ||= asks && mode === "budget";
      return CHAIN_SHORT[chain] + ": " + (has.length ? list(has) : "nothing in the wallet yet") + (needs ? ". " + needs : "") + (open ? "" : ". The bot has no market to trade here") + (trouble ? ". " + trouble : "");
    } catch (e) {
      silent.set(chain, short(e));
      return CHAIN_SHORT[chain] + ": did not answer, so it is not known now what the wallet holds there";
    }
  });
  const said = lines.filter(Boolean);
  shownMoney.push(...said);
  return said;
}

async function main(): Promise<number> {
  if (!isSetUp()) {
    console.log(NOT_SET_UP);
    return 0;
  }
  // ---------------------------------------------------------------- the bot
  const lines = shown().filter((l) => l.active.length);
  /** contests and the like in which nothing can be traded now */
  const resting = shown().filter(comesBack);
  const agents: Who[] = AGENT || !enabledAgents().length ? [who()] : enabledAgents().map((a) => who(a.id));
  const stopped = existsSync(STOP_FILE);
  const task = ON_WINDOWS && !stopped ? scheduleNow() : undefined;
  const not = stopped
    ? (whyStopped() ?? "it was stopped. To start it again: npm start")
    : !lines.length && !resting.length
      ? "it has no market to trade. To give it one: npm start"
      : task && !task.on
        ? "it is not scheduled. To start it: npm start"
        : task?.last && cameUp(task.last) === false
          ? "Windows started the bot " + when(task.last) + ", but it did not come up. To repair that: npm start. If it stays like this, the end of " + path.join(recordsOf(undefined).passes, "scheduler.log") + " says why"
          : undefined;
  if (not) console.log(row("Running", "no: " + not));
  else if (ON_WINDOWS && !task) console.log(row("Running", "not known: Windows did not say whether it is scheduled. To make sure that it is: npm start"));
  else console.log(row("Running", "every day at " + list(cycleTimes()) + ". " + (atWork() ? "It is at work now; the next round begins " : cutOff() ? "It was cut off in the middle of a round and goes on within half an hour; the next round begins " : "The next round begins ") + when(nextCycleAt())));
  if (!not) traded = [...new Set(lines.map((l) => l.chain))];
  const trades = [...(await forEach(lines, async (l) => [await describe(l), await restsNow(l)].filter(Boolean).join(". "))), ...resting.map((l) => titleOf(l) + ": nothing in it can be traded now; the bot looks again once a day")];
  if (trades.length) console.log(row("Trades", ...trades));
  const came = newMarkets(lines);
  if (came) console.log(row("New", came));
  const closed = closedLimits();
  console.log(row("Limits", "each agent: " + limitsText(), ...(closed.length ? ["Nothing may be spent: " + list(closed) + (closed.length > 1 ? " are" : " is") + " 0, missing in .env, or not written as a number of dollars. To change it: npm run setup"] : noRoom() ? [noRoom() + " To change it: npm run setup"] : [])));
  const bare = keyInEnv();
  if (bare) console.log(row("Danger", bare + "."));

  // ---------------------------------------------------------------- the agents
  const chains = [...new Set(shown().map((l) => l.chain))];
  const clis = new Map<string, Cli>();
  for (const agent of agents) {
    if (agent.broken) {
      console.log("\n" + row(agent.name, "off: " + agent.broken));
      continue;
    }
    const { cli, problem } = await aiOf(agent);
    if (cli?.run) clis.set(cli.run, cli);
    console.log("");
    if (!agent.wallet) {
      console.log(row(agent.name, mode === "approve" ? "it is not set which wallet the trades are for. To set it: npm run setup" : problem ? "off: " + problem + "   and then: npm start" : "it has no wallet yet. To make one: npm start"));
      continue;
    }
    let spent: string[] = [];
    if (mode === "budget") {
      try {
        spent = [spentText(agent.id)];
      } catch (e) {
        spent = [short(e)];
      }
    }
    const keyless = mode === "budget" ? keyMissing(agent.name, agent.id, agent.wallet) : undefined;
    const soon: ChainId[] = [], money = await moneyLines(agent, chains, soon), there = list(chains.filter((c) => soon.includes(c)).map((c) => CHAIN_SHORT[c]));
    // whoever has just sent money reads here when it is used: that is not the next round of the day
    const turn = !there || keyless || problem || closed.length ? [] : [atWork() ? "its turn on " + there + " comes next; one agent works at a time" : "it looks at " + there + " within half an hour"];
    const again = agents.find((a) => a.wallet === agent.wallet) !== agent; // one sum of money, however many agents ask for it
    console.log(row(agent.name, agent.wallet + (mode === "approve" ? " (yours" + (again ? ", the same as above" : "") + ")" : ""), ...(keyless ? [keyless] : []), ...(problem ? ["it waits: " + problem] : []), ...(again ? [] : money), ...spent, ...lastPasses(agent.id), ...turn));
    // what stopped in the middle, with the one command that ends it: whoever reads this may be the only one who can
    for (const h of await halfDone(agent.wallet, agent.id)) console.log(forPerson(h, agent.wallet, agent.id).join("\n"));
    for (const says of await stillWaiting(agent.wallet, { agentId: agent.id, inABrowser: mode === "approve" })) console.log("STUCK    " + says);
    // what only a person can get: it is in markets that are over, and the agents that ask first have one wallet together
    const over = mode === "approve" && agent !== agents[0] ? [] : chains.filter((c) => shown().some((l) => l.chain === c && l.active.length < l.entries.length));
    for (const says of await forEach(over, (c) => (mode === "approve" ? yoursToCollect(c, agent.wallet!) : notCollected(c, agent.wallet!, agent.name)).catch(() => undefined))) if (says) console.log("WON      " + says);
  }
  const savings = savingsWords(shownMoney.join("\n"));
  if (savings) console.log("\n" + savings);
  if (asksForMoney) console.log("\nYou have sent it, and it is not shown here? npm run wallet looks on all four networks, and for other coins, too.");
  const clock = wrongClock();
  if (clock) console.log("\nCLOCK    T" + clock.slice(1) + (mode === "budget" ? " Until then no trade is sent." : ""));
  if (silent.size > 1 && silent.size === chains.length) console.log("\n" + OFFLINE + " When it is online again, look once more: npm run status");
  else for (const [chain, why] of silent) console.log("\n" + CHAIN_SHORT[chain] + " did not answer (" + why + "). Check that this PC is online, then look again: npm run status");
  for (const cli of clis.values()) {
    const old = await outdated(cli);
    if (old) console.log("\n" + old);
  }
  console.log("");
  console.log((stopped || !lines.length ? "" : "Stop: npm stop      ") + "Markets: npm run markets      Settings: npm run setup      " + (mode === "approve" ? "Trades that wait for you: npm run approve" : "Money back: npm run wallet -- withdraw"));
  return 0;
}

hurry();
finish(main());
