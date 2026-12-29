/**
 * `npm run queue -- add <market> --chain 100 --outcome <i> --route <direct|split|fade> --size <x> --own ... [--allow-add] [--note "..."]`   (the QUEUE line of `plan`)
 * `npm run queue -- add-unwind <market> [--chain 100] [--sets <x>] [--note "..."]`
 * `npm run queue -- list`
 * `npm run queue -- note [--chain 100]`   (what waits for approval, in Markdown, for the cloud's GitHub issue)
 * `npm run queue -- execute [--dry-run | --yes] [--approve] [--chain 100] [--max-age-min 150] [--queued-since <time>] [--max 25] [--minutes 45] [--unchanged-within 0.01]`
 * `npm run queue -- redeem [--dry-run | --yes] [--approve] [--chain 100]`   (without --chain: on every network of the list)
 * `npm run queue -- check`   (what became of trades that a power cut or a closed window has ended, and what still waits: asks the chain, sends nothing)
 * `npm run queue -- import <folder> --agent <id> --queued-since <time> [--chains 100,10]`   (in the cloud: takes over what the job of the AIs decided)
 *
 * The hand-off between a bot's pass and the money. A pass (an AI agent running the skill unattended) records
 * every trade it decided on with `add`; it never runs `npm run trade --yes` itself. `execute` is a plain script
 * with no model in it: it takes the pending items oldest first and runs `npm run trade` for each, one at a
 * time, with this folder's wallet as `--expect-account`, then files the result. Items older than --max-age-min
 * are discarded unexecuted, because a quote on these pools is fiction after an hour or two. So is anything queued
 * before --queued-since (an ISO time): a pass's own executor, and cycle.ts resuming a pass that was cut off, name
 * that pass's start, so only its own decisions go out. A fixed moment, unlike an age: each item is held to the age
 * limit when its turn comes, so a long run of trades, or a launch retried for minutes, aged a pass's early
 * decisions out of a limit worked out when the executor was started. An item a pass queued carries that pass's
 * folder, and no run sends it until the pass has written its report: it is left pending, not filed.
 *
 * Whether a trade is worth it is judged four times with the same functions and the same numbers (queued.ts): by `plan`, when it is
 * queued, right before it is sent, and by `npm run trade` itself. So an item keeps what the agent thinks of the market, in the options
 * of `plan`. In budget mode nobody else looks at a trade, and there none without them is queued or sent. The trades of one plan stay
 * in their order, because those that come first make the complete sets which the others live from.
 *
 * Two ways to carry the queue out, one per BOT_MODE (settings.ts):
 *  - budget: `execute --yes` runs unattended and signs with the bot wallet's own key (botkey.ts: stored on this
 *    Windows machine, or PRIVATE_KEY in the cloud job that sends trades). MAX_TRADE and MAX_DAILY hold in
 *    `npm run trade` itself (limits.ts).
 *  - approve: `execute --yes --approve` (what `npm run approve` runs) shows you each trade and asks; a yes sends it to
 *    your browser wallet through the signer page, where you confirm each transaction. It needs you at the keyboard.
 * In both modes a trade has to fit MAX_TRADE and put in at least MIN_TRADE (dollars) to be queued at all. One that needs no new money may
 * put in less, see tooLittleForGas() in sizing.ts.
 *
 * Markets: only those in markets.json (scope.ts), which a person put there. One that was taken off the list is closed for
 * new trades, also for one that was queued before; what the wallet holds in it can still be unwound and collected.
 *
 * Chains: an item remembers the chain its market is on, and the executor passes it on to `npm run trade`. The chain in
 * a link is final. An address has the chain of --chain, else the one it is traded on, else the only chain it is a market on
 * (market-ref.ts). `execute --chain <id>` runs only that chain's items.
 *
 * Agents: each has a queue of its own (`--agent <id>`, or SEER_AGENT inside a pass), and none sees another's.
 *
 * Never twice: an item is marked before its trade starts, and leaves the queue when it is known what became of it. That is asked of
 * the chain (unfinished.ts), step by step, after every trade that did not end well, and by the next run for one that a power cut or
 * a closed window has ended. The record says whether all of it went through, or a part, and then what the wallet holds because of
 * it, or nothing. Only a trade of which surely nothing was sent waits in the queue again. What may have been sent is never sent again.
 *
 * Never behind another: the chain takes the transactions of a wallet one after the other, so before every trade it is asked
 * whether one still waits: an endpoint can accept a transaction and never pass it on, and every trade after it would wait behind it.
 * Then what was to be sent on that chain stays queued, and the other chains go on.
 *
 * Exit codes of `execute`, `redeem` and `check`: 0 everything was looked at. 2 it cannot run like this. 3 a transaction of the wallet still
 * waits, so nothing more can be sent on its chain and what is queued there stays queued. 4 another command is sending. 5 the bot is
 * stopped. 6 the person said stop. 8 something could not be read or sent just now, and the next run tries again. The last line says
 * the same in words.
 *
 * `npm stop` makes the file STOP_FILE. While it is there no trade is started: a run that is sending finishes the trade it is
 * at, leaves the others queued and exits 5. Who types `redeem`, or `npm run approve`, still gets what has been won.
 *
 * Redemption: after the trades, `execute` cashes in every resolved market on its chain that the wallet still holds
 * winning tokens in (redeem-sweep.ts finds them, `npm run redeem` sends), and files each one like a trade. It needs
 * no decision, so it also runs on its own (`redeem`) when a pass's model step fails, and a redemption that fails
 * is simply found again on the next run.
 *
 * Prices: `add` records the price of every outcome when the trade is queued. `execute --unchanged-within <x>`
 * (what `npm run cycle` uses when it resumes a pass whose executor was cut off) first re-reads the prices of every
 * market it is about to trade, before executing anything, and files an item as "repriced" instead of trading it if
 * any outcome has moved more than x (0.01 = one point) since it was queued, or, for a new trade, if a price is not known at one
 * of the two times (otherPrices() in queued.ts, which the gate of the cloud asks, too): the decision was made at those prices, and a
 * moved market needs a new pass, not an old order. They are read once more before a trade, after a person's yes, and
 * after its money was made ready, when more than ten minutes have passed since.
 *
 * Files (both ignored by git): pending.jsonl and executed.jsonl in the queue's folder (queue-file.ts).
 */
import "./env.js";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { getAddress, isAddress, type Address } from "viem";
import { agentDef, enabledAgents } from "./agents.js";
import { chainArg, parseArgs, type Args } from "./args.js";
import { canSignFor } from "./botkey.js";
import { afterCutOff, whyStopped } from "./changed.js";
import { endAfter, ended } from "./child.js";
import { getPublicClient } from "./clients.js";
import { code, page } from "./cloud-run.js";
import { direct } from "./launch.js";
import { CHAINS, CHAIN_SHORT, parseChainId, type ChainId } from "./config.js";
import { byBudgetMode, noKey, sharedWallet, walletOf } from "./agent-wallets.js";
import { lookInClone } from "./cloud-copy.js";
import { AGENT, agentSettings, freshEnv, freshEnvAfterAi, insidePass, modeOf, withoutKeys, writtenInEnv } from "./env.js";
import { isSetUp } from "./envfile.js";
import { readCommand, tooMany } from "./estimate.js";
import { endIt, forPerson } from "./half-done.js";
import { fmtPrice } from "./futarchy.js";
import { dollars } from "./limits.js";
import { errorCode, holdLock, stillHeld } from "./lock.js";
import { cleanName, marketFromArgs, type ResolvedMarket } from "./market-ref.js";
import { quoted } from "./names.js";
import { notify } from "./notify.js";
import { MINUTES_OLD, type Weighing } from "./one-trade.js";
import { inRepo, PASSES, QUEUE, ROOT, STOP_FILE } from "./paths.js";
import { hangingOn } from "./purse.js";
import { queueOf, SAME_PRICE, SENDING_MS, unsent, type Executed, type Item } from "./queue-file.js";
import { capped, holdsNothing, inWords, isAmount, leavesOf, leftBy, lookAt, malformed, NO_NUMBERS, otherPrices, pricesNow, pricesOf, smallPart, wordsOf, type Look } from "./queued.js";
import { REASONS, reasonsIn } from "./reasons.js";
import { toCollect } from "./redeem-sweep.js";
import { importOldLists, inScope, readScope } from "./scope.js";
import { NOT_IN_A_PASS, WALLET_BUSY } from "./sending.js";
import { botLabel, botMode } from "./settings.js";
import { beginRun, carriedOutBy, readRun, removeRun, stepsOf } from "./steps.js";
import { moneyFirst } from "./top-up.js";
import { holdingWords, inTheWay, lastWords, lookBack, onItsWay, openStepsOn, verdict, type Ended, type InTheWay, type LookedBack, type Verdict } from "./unfinished.js";
import { count, list, when } from "./words.js";

const queue = queueOf(AGENT);

/** The pass this command runs inside, if any: pass.ts names its folder to the model in PASS_DIR. */
const passFolder = process.env.PASS_DIR ? path.basename(process.env.PASS_DIR) : undefined;

/**
 * One live executor per wallet folder. Both pass.ts (after its model) and cycle.ts (resuming a pass that was cut off)
 * start one, and each works through the list it found when it began: two side by side would trade the same items twice. A
 * lock whose process is gone, or that is older than three hours, is a leftover and is taken over. A second live run says so
 * and exits 4, leaving the items queued for the next run.
 */
const LOCK = path.join(QUEUE, "execute.lock");
function takeExecutorLock(): boolean {
  const other = holdLock(LOCK, SENDING_MS);
  if (other) console.error("BUSY     " + (args.approve ? "Another window asks about these trades already, since " + when(new Date(other.since)) + ". Answer there: here nothing is asked and nothing is lost." : "another executor of this wallet is running (PID " + other.pid + ", since " + other.since + "); not starting a second beside it. The pending items stay queued."));
  return !other;
}
const saysStopped = () => console.log("STOPPED  " + (leftOut() ? agentDef(AGENT!).name + " does not trade any more: it was left out with npm run setup. So nothing more of what it has decided is sent." : (whyStopped() ?? "The bot is stopped, so nothing is sent. What is queued stays queued. To start it again: npm start")));
/**
 * Whether a person has left this agent out (npm run setup -- --agents ...), also since this run began, which can be at it for most of an hour. They were told
 * that it does not trade any more and that nobody looks after what it holds. Where somebody says yes to each trade that is their own business.
 */
function leftOut(): boolean {
  if (!AGENT || cmd !== "execute" || args.approve) return false;
  try {
    const on = enabledAgents(writtenInEnv().AGENTS);
    return on.length > 0 && !on.some((a) => a.id === AGENT);
  } catch {
    return false; // no .env, as on GitHub, or another program has it open just now
  }
}
/** Why a run of budget mode sends nothing more from the bot's own wallet: a person has switched to approve mode meanwhile (npm run setup), and it rests from then on. A mode that the terminal has set holds. */
function rests(): string | undefined {
  try {
    const now = writtenInEnv();
    return !args.approve && botMode() === "budget" && !freshEnv().BOT_MODE && now.BOT_MODE && modeOf(now) === "approve" ? "not traded: it was decided for the bot's own wallet " + getAddress(wallet!) + ", and the bot was switched to approve mode" : undefined;
  } catch {
    return undefined;
  }
}
/**
 * It ends buying, and all that the bot does by itself. A person who has stopped the bot to get the money back still has to collect what has been
 * won, and the wallet names the command for it (wallet.ts). npm tells the name of the command that somebody has typed; what the bot starts goes
 * past npm (launch.ts). With --approve somebody sits at the keyboard and is asked.
 */
const stopped = () => leftOut() || (existsSync(STOP_FILE) && !(cmd === "redeem" && (process.env.npm_lifecycle_event === "queue" || !!args.approve)));
/** The questions are the point: a run nobody is watching (a scheduler, an agent's shell) must not answer them. */
const NOBODY_THERE = "--approve asks you about each trade, so it needs a terminal. Run `npm run approve` yourself.";

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
const defaultChain: number = parseChainId(undefined);
const wallet = process.env.LIQUIDITY_WALLET;
const model = botLabel();
// Whoever reads along can be gone before a trade is done: somebody cancels the run in the cloud. What becomes of the trade still has
// to be written down, so this program goes on when nobody hears it any more.
process.stdout.on("error", () => {});
// A file that cannot be written, on a full disk for instance: the sentence says what to do about it, and where in the program it happened says nothing to a person.
process.on("uncaughtException", (e: Error) => {
  console.error(e.cause && errorCode(e.cause) ? "STOPPED  " + e.message : e);
  process.exit(1);
});

// A folder or a cloud copy from before markets.json has its markets in the environment. Nothing happens here once they are over.
if (["add", "add-unwind", "execute"].includes(cmd)) for (const p of (await importOldLists()).problems) console.error("MARKETS  " + p);

// Answers typed at the terminal (approve mode), read line by line through one reader for the whole run, so that
// answers given ahead of time (piped in, for a dry run) are kept rather than lost between questions. A person's are not:
// what they typed while the trade before was being sent is no answer to a question that they have not seen.
const typed: string[] = [];
let lines: readline.Interface | undefined;
let waiting: ((line: string | undefined) => void) | undefined;
let inputEnded = false;
function nextLine(): Promise<string | undefined> {
  if (!lines) {
    lines = readline.createInterface({ input: process.stdin });
    lines.on("line", (l) => {
      const w = waiting;
      waiting = undefined;
      if (w) w(l);
      else typed.push(l);
    });
    lines.on("close", () => {
      inputEnded = true;
      const w = waiting;
      waiting = undefined;
      w?.(undefined);
    });
  }
  if (typed.length) return Promise.resolve(typed.shift());
  if (inputEnded) return Promise.resolve(undefined);
  return new Promise((resolve) => (waiting = resolve));
}

/** A yes/no question at the terminal (approve mode). Anything but y or q is a no; no answer at all is a q. */
async function ask(question: string): Promise<"y" | "n" | "q"> {
  if (process.stdin.isTTY) typed.length = 0;
  process.stdout.write(question);
  const a = await nextLine();
  if (a === undefined) {
    console.log("(no answer)");
    return "q";
  }
  const t = a.trim().toLowerCase();
  return t.startsWith("y") ? "y" : t.startsWith("q") ? "q" : "n";
}

/**
 * A trade that has said nothing for so many minutes is ended. The limit is on its silence and not on its length, because an honest one
 * can be a hundred transactions long, and each of them can have to wait: while it goes on it says so every two minutes, and without any
 * endpoint it gives up by itself after a quarter of an hour (tx.ts). A person who confirms in a wallet may be called away.
 */
const SILENT_MINUTES = 20;
const SILENT_MINUTES_IN_A_WALLET = 60;

/**
 * `npm <args>` with its output shown as it comes and kept for reading afterwards. You see each step while your wallet asks you to
 * confirm, and of a trade that a power cut ends the log tells how far it came. `steps`: the file where it writes down what it sends.
 */
async function run(npmArgs: string[], approving: boolean, steps?: string): Promise<Ended> {
  const [command, commandArgs] = direct(npmArgs);
  const c = spawn(command, commandArgs, { cwd: ROOT, env: { ...(approving ? approveEnv() : freshEnvAfterAi()), ...(steps ? { SEER_STEPS: steps } : {}) }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  // it writes that itself as soon as it is up; until then a next run would not know that it is there
  if (steps) try { carriedOutBy(steps, c.pid); } catch { /* then it cannot write either, and sends nothing */ }
  const margin = approving ? "" : "    | ";
  const said = { out: "", err: "" };
  let newLine = true, late = false, error: Error | undefined;
  const watch = () => endAfter(c.pid, (approving ? SILENT_MINUTES_IN_A_WALLET : SILENT_MINUTES) * 60_000, () => (late = true));
  let callOff = watch();
  const tee = (which: "out" | "err") => (text: string) => {
    callOff();
    if (!late) callOff = watch();
    said[which] += text;
    for (const piece of text.split(/(?<=\n)/)) {
      process.stdout.write((newLine ? margin : "") + piece);
      newLine = piece.endsWith("\n");
    }
  };
  c.stdout.setEncoding("utf8").on("data", tee("out"));
  c.stderr.setEncoding("utf8").on("data", tee("err"));
  c.once("error", (e) => (error = e));
  const status = await ended(c);
  callOff();
  if (!newLine) process.stdout.write("\n");
  return { status, out: said.out + said.err, err: said.err, late, error };
}

// ---------------------------------------------------------------- what this run could not do, for its last line and its exit code

/** the chains on which nothing can be sent now */
const blocked = new Map<number, InTheWay>();
/** what could not be read, or sent, for a reason that has nothing to do with it */
const notNow: string[] = [];

/** Whether the wallet can send on a chain: asked before everything that sends, and said once. */
async function wayIsClear(chain: number, approving: boolean): Promise<boolean> {
  if (blocked.has(chain)) return false;
  const chainId = parseChainId(chain), way = await inTheWay(chainId, getAddress(wallet!), { inABrowser: approving, own: onItsWay(chainId, getAddress(wallet!)) });
  if (!way) return true;
  blocked.set(chain, way);
  console.error((way.is === "waiting" ? "STUCK    " : "WAITS    ") + way.says + (way.is === "waiting" && approving ? " Then start again: npm run approve" : ""));
  return false;
}

/** Starts what carries out an item and finds out what became of it. "busy": another command is sending from this wallet, so it was not started. */
async function carryOut(item: Item, npmArgs: string[], approving: boolean): Promise<Verdict | "busy"> {
  let steps: string;
  try {
    steps = beginRun(item);
  } catch (e) {
    return { again: (e as Error).message.replace(/\.$/, "") }; // a full disk, for instance
  }
  const end = await run(npmArgs, approving, steps), did = readRun(steps);
  if (end.status === WALLET_BUSY && !did?.steps.length) {
    removeRun(steps);
    return "busy";
  }
  if ((did?.ended?.code ?? end.status) !== 0 && did?.steps.length) console.log("  It did not come to its end. Asking the chain what became of each step ...");
  const v = await verdict(item, getAddress(wallet!), did, end, { inABrowser: approving });
  // the last that was said of it may have been that it failed
  if (!("again" in v) && v.status === "done" && v.reason) console.log("  DONE     " + v.reason[0].toUpperCase() + v.reason.slice(1) + ".");
  return v;
}

/** the half-done trades of which whoever has started this has told the person already (approve.ts) */
const told = new Set((process.env.SEER_TOLD ?? "").split(" "));
/** Says at once what is left half done to whoever can do something about it. */
function tell(results: readonly Executed[], approving: boolean): void {
  // a pass that looks back in approve mode has nobody at the keyboard
  approving &&= !!process.stdin.isTTY;
  // where nothing of it is in the wallet there is nothing to end
  const half = results.filter((e) => e.status === "partial" && e.kind !== "redeem" && (!e.left || e.left.length) && !told.has(e.id));
  for (const e of half) for (const l of approving ? ["", ...forPerson({ e, has: e.left }, getAddress(wallet!))] : ["  to end it  " + endIt(e, getAddress(wallet!))]) console.log(l);
  if (approving || insidePass()) return;
  const name = AGENT ? agentDef(AGENT).name : "the bot";
  // Windows shows 300 letters, and what to do stands at the end
  const about = (e: Executed) => cleanName(e.about ?? String(e.market), 110);
  // One that still waits is told as that, also when a part of its trade went through: nobody can decide about that part before it is over,
  // and until then nothing else is sent.
  const waits = (e: Executed) => (e.status === "unverified" || e.status === "partial") && e.steps?.some((s) => !s.is && s.hashes.length);
  const open = results.find(waits), over = half.filter((e) => !waits(e));
  if (open)
    notify(
      "Seer bot: a transaction of " + name + " is not through yet",
      about(open) + " on " + CHAIN_SHORT[parseChainId(open.chain)] + ": it was sent, and the network has not taken it so far. As long as it waits nothing more is sent there. npm run status says how it stands and what you can do.",
    );
  if (!over.length) return;
  const [e] = over;
  notify(
    "Seer bot: " + (over.length === 1 ? "a trade of " + name + " is" : over.length + " trades of " + name + " are") + " only half done",
    about(e) + (e.left?.length ? ": the wallet holds " + holdingWords(e.left, 3) : "") + ". " + (AGENT ? name + " decides about it in its next round" : "The next pass decides about it") + ". npm run status shows it.",
  );
}

/** A trade as a person knows it, who has never seen its number. The name of its market is from the list: nothing is read for this. */
const spoken = (item: Item): string => (item.kind === "unwind" ? "to sell what you hold in " : item.usd ? dollars(item.usd) + " in " : "a trade in ") + quoted(inScope(item.chain, item.market)?.name ?? item.market, 90);

/** What an earlier run has started and not seen the end of, first of all: the PC went off, or a window was closed. */
async function lookBackFirst(approving: boolean): Promise<LookedBack> {
  const back = await lookBack(getAddress(wallet!), { inABrowser: approving });
  if (back.busy) {
    console.error("BUSY     An earlier trade of this wallet is still being sent (PID " + back.busy + "). Nothing is started beside it. What is queued stays queued.");
    process.exit(4);
  }
  if (back.found.length || back.again.length || back.held.size) console.log("EARLIER  What became of the trades of an earlier run that nobody saw the end of:");
  // the person has seen the question of the market, and never the number of the trade, which is for the log of a run
  for (const e of back.found) console.log("  " + e.status.padEnd(8) + " " + (approving ? "" : e.id + "  ") + (e.about ? quoted(e.about, 110) + ": " : approving ? spoken(e) + ": " : "") + (e.reason ?? ""));
  const waits = (id: string, why: string) => {
    const item = approving ? queue.pending().find((p) => p.id === id) : undefined;
    console.log("  waits    " + (item ? spoken(item) + ": " : id + "  ") + why);
  };
  for (const a of back.again) waits(a.id, a.why + ", so it waits again like any other");
  for (const [id, why] of back.held) {
    waits(id, "it is not known yet whether it was sent (" + why + "), so it is not sent now");
    notNow.push("whether an earlier trade was sent (" + why + ")");
  }
  tell(back.found, approving);
  return back;
}

/**
 * What this run or an earlier one has sent and the chain has not taken yet holds up all that comes after it. Nobody has asked about that
 * when the trade that got stuck was the last one, or when nothing new was queued behind it.
 */
async function askAboutWaiting(chains: readonly number[], approving: boolean): Promise<void> {
  for (const chain of chains) if (openStepsOn(parseChainId(chain), getAddress(wallet!)).length) await wayIsClear(chain, approving);
}

/** The last lines of a run that has not done everything, and the exit code that says the same. One line for each chain where something is in the way: it ends with a command, and nothing may stand behind that. */
function whatIsLeft(): number {
  const queued = new Set(queue.pending().map((p) => Number(p.chain)));
  if (notNow.length) console.log("NOT ALL  Some things could not be done just now: " + list([...new Set(notNow)]) + (args.approve ? ". To try again in a few minutes: npm run approve" : ". The next run tries again."));
  for (const [chain, way] of blocked) console.log("NOT ALL  " + (queued.has(chain) ? "Nothing more was sent on " + CHAIN_SHORT[parseChainId(chain)] + ", and what is queued there stays queued. " : "") + way.says);
  return [...blocked.values()].some((w) => w.is === "waiting") ? 3 : blocked.size || notNow.length ? 8 : 0;
}

/** A line for a terminal. The maker of a market gave it its name and its answers, and a sign in them that moves the cursor could write over the lines above. */
const plain = (line: string) => line.replace(/\s/g, " ").replace(/\p{C}/gu, "");

/** An item in plain words, read from the chain, for you to approve or decline. `look`: what was found out about a new trade. */
async function describeForApproval(item: Item, look?: Look): Promise<string[]> {
  // in the cloud this is read somewhere else, at another hour of the day, and the text around it links to the report
  const cloud = !!process.env.GITHUB_ACTIONS;
  const report = item.pass && !cloud ? path.join(PASSES, item.pass, "report.md") : "";
  const at = cloud ? item.createdAt.slice(0, 16).replace("T", " ") + " UTC" : when(new Date(item.createdAt));
  // one line each, without the signs that move a terminal's cursor: a note must not be able to write over the lines above it
  const said = (text: unknown) => cleanName(String(text), 600);
  const decided = [...(item.note ? ["WHY      " + said(item.note)] : []), "DECIDED  " + at + " by " + (item.model ? said(item.model) : botLabel()) + (existsSync(report) ? ". Its whole report: " + report : "")];
  const what = await inWords(item, getAddress(wallet!), look).catch((e: Error) => ["MARKET   " + item.market + "   (could not be read now: " + e.message.split("\n")[0] + ")", "TRADE    " + (item.kind === "unwind" ? "leave this market" + capped(item) : item.route + " outcome " + item.outcome + ", size " + item.size)]);
  return [...what, ...decided];
}

/**
 * Cashes in every resolved market on `chain` in which the wallet still holds tokens that pay something, one
 * `npm run redeem` each, filed in executed.jsonl. A resolved market pays what it pays: there is nothing for a
 * model to decide, so this runs whether or not a pass queued anything. In approve mode (`approving`) each one is
 * asked about first and sent to your browser wallet. What could not be read is said, and never counted as nothing.
 * Returns false when the person said stop.
 */
async function redeemSweep(chain: number, dryRun: boolean, approving = false): Promise<boolean> {
  const account = getAddress(wallet!), chainId = parseChainId(chain), client = getPublicClient(chainId);
  const traded = queue.executed().flatMap((e) => (e.futarchy && Number(e.chain) === chain && isAddress(e.market, { strict: false }) ? [getAddress(e.market)] : []));
  const { found, worthless, missed } = await toCollect(client, chainId, account, traded);
  // a market that answers and cannot be judged stays like that. One that did not answer is asked again by the next run
  const [unread, odd] = [true, false].map((later) => missed.filter((m) => m.later === later).map((m) => m.what + ": " + cleanName(m.why, 300)));
  // a person is asked about each market below, and none is nothing to tell them
  if (!approving || unread.length) console.log("");
  if (!approving || unread.length) console.log("REDEEM   chain " + chain + ": " + found.length + " resolved market(s) with something to collect" + (unread.length ? ", AS FAR AS IT COULD BE READ: there may be more" : "") + (worthless.length ? "; " + worthless.length + " hold only losing tokens and are left alone" : "") + (dryRun ? "  (dry run)" : ""));
  for (const u of unread) console.log("  not read  " + u);
  for (const o of odd) console.log("  left out  " + o);
  if (unread.length) notNow.push("reading what there is to collect on " + CHAIN_SHORT[chainId]);
  for (const r of found) {
    if (!dryRun && (stopped() || rests())) break; // said by whoever called this
    if (!dryRun && !(await wayIsClear(chain, approving))) break;
    const redeemArgs = ["run", "redeem", "--", r.market, "--chain", String(chain), "--expect-account", account, ...(dryRun ? ["--account", account, "--dry-run"] : ["--yes"])];
    if (approving) {
      console.log("");
      console.log("COLLECT  about " + r.expected + " from the resolved market \"" + r.name.slice(0, 90) + "\"");
      const a = await ask("         Collect it now with your wallet? [y = yes, n = not now, q = stop] ");
      if (a === "q") return false;
      if (a !== "y") continue;
    }
    console.log("  running  npm " + redeemArgs.join(" ") + "   (about " + r.expected + " to collect: " + r.name.slice(0, 60) + ")");
    if (dryRun) {
      await run(redeemArgs, approving);
      continue;
    }
    const now = new Date().toISOString();
    const item: Item = { id: now.replace(/[:.]/g, "-") + "-redeem", createdAt: now, startedAt: now, agent: AGENT, model, wallet: account, chain, kind: "redeem", market: r.market, futarchy: r.futarchy, outcome: -1, route: "direct", size: "0", allowAdd: false, note: cleanName(r.name, 100) + ": about " + r.expected + " to collect" };
    const v = await carryOut(item, redeemArgs, approving);
    if (v === "busy" || "again" in v) {
      if (v !== "busy" && v.way) blocked.set(chain, v.way);
      else notNow.push("collecting from " + r.market + " (" + (v === "busy" ? "another command is sending" : v.again) + ")");
      console.log("  waits    " + r.market + "  " + (v === "busy" ? "another command is still sending from this wallet" : v.again) + ". The next run collects it");
    } else {
      queue.file(v);
      if (v.status !== "done") console.log("  " + v.status.toUpperCase() + "  " + r.market + "  " + (v.reason ?? "").replace(/\.$/, "") + ". The next run collects what is left");
    }
    if (v !== "busy") removeRun(stepsOf(item));
  }
  return true;
}

/** The environment of a trade sent in approve mode: your browser wallet signs, and no key is passed on. */
const approveEnv = (): NodeJS.ProcessEnv => withoutKeys({ ...process.env, LIQUIDITY_SIGNER: "metamask" });

const NO_WALLET = "It is not known which wallet to send from" + (AGENT ? ": agents/" + AGENT + "/agent.json names none. `npm start` makes one." : ". With several agents, say which one: --agent opus (or fable, astra, sol). A folder that is one bot has it in .env, as LIQUIDITY_WALLET.");

/** Why this process may not send the queue unattended, or undefined when it may (budget mode, with the bot's key). */
function cannotSendUnattended(): string | undefined {
  if (insidePass()) return NOT_IN_A_PASS;
  if (botMode() !== "budget" || (process.env.LIQUIDITY_SIGNER ?? "").toLowerCase() !== "key")
    return "This bot is in approve mode: each trade waits for you. Run `npm run approve` to see them and approve them in your wallet.";
  const shared = sharedWallet(AGENT, wallet);
  if (shared) return shared;
  if (!canSignFor(wallet))
    return "There is no key for the wallet " + wallet + " here, so nothing can be sent from it. On Windows, `npm start` makes a wallet for every agent that has none; in the cloud the key is a secret of the repository (CLOUD.md).";
  const shut = noKey(wallet!);
  return shut && "Nothing can be sent: " + shut + ".";
}

/** What is said instead of the reason when the function below cannot find out. */
const UNREAD = "It cannot be read just now whether a market of the list hangs on this one";
/** Why nothing may be queued on this market; undefined when it may. `opening`: a new trade, not the end of one. Throws when that cannot be read. */
async function outOfScope(chain: number, market: string, opening: boolean): Promise<string | undefined> {
  const entry = inScope(chain, market);
  if (entry && (entry.active || !opening)) return undefined;
  const on = market + " on " + CHAIN_SHORT[parseChainId(chain)];
  if (entry) return "CLOSED FOR NEW TRADES: " + on + " was taken off the list of markets. What the wallet holds in it can still be closed: npm run queue -- add-unwind " + market + " --chain " + chain;
  if (!readScope().length) return "NO MARKETS: this bot has no market to trade. A person adds one with its link: npm start";
  // A trade in a market of the list leaves tokens in those above it. When it went badly they are most of what is left of its money, and it is not over before they are sold too.
  if (!opening && (await hangingOn(chain, market, readScope()))) return undefined;
  return "OUT OF SCOPE: " + on + " is not one of the markets this bot trades. `npm run markets` lists them, and only a person adds one (npm start).";
}
async function requireInScope(m: ResolvedMarket, opening: boolean): Promise<void> {
  const why = await outOfScope(m.chainId, m.address, opening).catch(() => UNREAD + ". Try again in a few minutes.");
  if (!why) return;
  console.error(why + " Not queued.");
  process.exit(1);
}

/** What every item says about itself. */
const newItem = (chain: number, market: Address, note: unknown) => ({
  id: new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(16).slice(2, 8),
  createdAt: new Date().toISOString(),
  agent: AGENT,
  model,
  wallet: wallet && isAddress(wallet, { strict: false }) ? getAddress(wallet) : undefined,
  chain,
  market,
  note: typeof note === "string" ? note : undefined,
  pricedAt: new Date().toISOString(),
  pass: passFolder,
});

/** Ends a command that only writes into the queue. 1: not queued. 2: it cannot be read like this. */
async function notQueued(why: string, code = 1): Promise<never> {
  console.error(why);
  process.exit(code);
  throw new Error(why);
}
/** The words of a command that decides about money. An option that nobody knows is refused, or `--set 5` would sell all of a position instead of a part. */
async function wordsFor(known: Parameters<typeof readCommand>[1], usage: string): Promise<Args> {
  const words = process.argv.slice(2);
  words.splice(words.indexOf(cmd), 1);
  try {
    const said = readCommand(words, known), odd = said._.length ? tooMany(said) : undefined;
    if (said._.length && !odd) return said;
    return await notQueued(odd ? odd + " Not queued." : usage, 2);
  } catch (e) {
    return notQueued((e as Error).message + " Not queued.", 2);
  }
}

if (cmd === "add") {
  const usage = [
    'usage: npm run queue -- add <link> --chain 100 --outcome <number> --route <direct|split|fade> --size <amount> --own ... [--allow-add] [--note "<why>"]',
    "       npm run plan prints the whole line for every trade that it finds, behind the word QUEUE: copy it as it is.",
    "       A futarchy proposal takes --route <buy|sell>: --size in its money for a buy, in its asset for a sell.",
  ].join("\n");
  const said = await wordsFor({ lists: REASONS.lists, values: [...REASONS.values, "outcome", "route", "size", "note"], flags: [...REASONS.flags, "allow-add"] }, usage);
  const outcome = Number(said.outcome), route = String(said.route ?? "") as Item["route"], size = String(said.size ?? "");
  if (!/^\d+$/.test(String(said.outcome)) || !["direct", "split", "fade", "buy", "sell"].includes(route) || !isAmount(size)) await notQueued(usage, 2);
  const found = await marketFromArgs(said._[0], said, "Not queued."), chain = found.chainId, fut = found.kind === "futarchy";
  await requireInScope(found, true);
  if (fut !== ["buy", "sell"].includes(route)) await notQueued(fut ? found.address + " is a futarchy proposal: its routes are buy and sell. Not queued." : "--route " + route + " is for futarchy proposals; this market takes direct, split or fade. Not queued.", 2);
  let reasons: string[] = [];
  try {
    reasons = reasonsIn(said);
  } catch (e) {
    await notQueued((e as Error).message + " Not queued.", 2);
  }
  const item: Item = { ...newItem(chain, found.address, said.note), futarchy: fut ? true : undefined, outcome, route, size, reasons: reasons.length ? reasons : undefined, allowAdd: said["allow-add"] === true };
  const odd = malformed(item);
  if (odd) await notQueued("NOT QUEUED: " + odd + ".", 2);
  // The trades of one plan are queued one after the other, and those that come first leave complete sets for the others.
  const before = queue.pending().filter((p) => p.kind !== "unwind" && !p.startedAt && p.pass === passFolder && !malformed(p));
  const look = await lookAt(item, wallet && isAddress(wallet, { strict: false }) ? getAddress(wallet) : undefined, { later: leftBy(before, chain), moved: MINUTES_OLD });
  const kept = look.kept ?? (await notQueued(look.over ? "OVER THE LIMIT: " + look.why + ". Not queued: queue that much, or no trade." : "NOT QUEUED: " + look.why + "." + (look.why === NO_NUMBERS ? " Copy the whole QUEUE line of npm run plan: your numbers are in it." : ""), look.wrong ? 2 : 1));
  const whole: Item = { ...item, usd: kept.usd === undefined ? undefined : Number(kept.usd.toFixed(4)), root: kept.root, leaves: leavesOf(kept), prices: pricesOf(kept.prices, fut) };
  queue.add(whole);
  console.log("queued " + whole.id + ": " + route + " outcome " + outcome + " size " + size + " on " + found.address + " (chain " + chain + ")" + (kept.usd === undefined ? "" : kept.usd ? ", " + dollars(kept.usd) + " of new money" : ", no new money: it lives from what is there, or what the trades before it leave") + (whole.allowAdd ? "  (--allow-add)" : ""));
  console.log("prices when queued: " + whole.prices!.map((p) => (p === null ? "-" : fut ? fmtPrice(p) : p.toFixed(4))).join(" / "));
  console.log(
    botMode() === "budget"
      ? "Budget mode: the queue's executor sends it after the pass, from the bot wallet, if it is still worth it then, within MAX_TRADE and MAX_DAILY."
      : "Approve mode: it waits for the human, who approves or declines it with `npm run approve`.",
  );
  process.exit(0);
}

if (cmd === "add-unwind") {
  const said = await wordsFor({ values: ["sets", "note"], flags: [] }, 'usage: npm run queue -- add-unwind <link> [--chain 100] [--sets <at most so many of each outcome>] [--note "<why>"]');
  const found = await marketFromArgs(said._[0], said, "Not queued."), chain = found.chainId, fut = found.kind === "futarchy";
  await requireInScope(found, false);
  if (said.sets !== undefined && !isAmount(said.sets)) await notQueued("--sets needs a number of tokens above 0: at most so many of each outcome go this time. Not queued.", 2);
  if (said.sets !== undefined && fut) await notQueued("--sets is for ordinary markets: in a futarchy proposal every case is brought back whole. Not queued.", 2);
  const item: Item = { ...newItem(chain, found.address, said.note), kind: "unwind", futarchy: fut ? true : undefined, outcome: -1, route: "direct", size: "0", usd: 0, allowAdd: false, sets: typeof said.sets === "string" ? said.sets : undefined };
  // what cannot be read now is seen when its turn comes
  if (item.wallet && (await holdsNothing(item, getAddress(item.wallet)).catch(() => false))) await notQueued("NOT QUEUED: the wallet holds nothing of this market, so there is no position to leave.");
  const small = item.wallet && (await smallPart(item, getAddress(item.wallet)).catch(() => undefined));
  if (small) await notQueued("NOT QUEUED: " + small + ".");
  queue.add({ ...item, prices: await pricesNow(item) });
  console.log("queued " + item.id + ": leave the position on " + found.address + " (chain " + chain + ")" + capped(item));
  process.exit(0);
}

if (cmd === "list" || cmd === undefined) {
  const pending = queue.pending();
  const executed = queue.executed();
  lookInClone();
  // without any settings this may be a clone of a copy whose agents trade by themselves: nothing there says so, and each has its wallet
  const whose = process.env.LIQUIDITY_WALLET ?? (isSetUp() ? undefined : AGENT && walletOf(AGENT));
  console.log("QUEUE  " + model + (isSetUp() ? "  mode " + botMode() : "") + (whose || isSetUp() ? "  wallet " + (whose ?? "(unset)") : "") + "  home chain " + defaultChain);
  // no agent writes into the queue of the folder itself: nothing in it does not mean that nothing waits
  if (!AGENT && enabledAgents().length) console.log("       This is none of the agents' queues. Each has its own: npm run queue -- list --agent " + enabledAgents()[0].id);
  console.log("");
  console.log("pending (" + pending.length + ")");
  const describe = (p: Item) =>
    "c" + p.chain + "  " +
    (p.kind === "redeem"
      ? "redeem  " + p.market
      : p.kind === "unwind"
        ? "unwind" + capped(p) + "  " + p.market
        : p.route.padEnd(6) + " outcome " + p.outcome + "  size " + String(p.size).padStart(8) + "  " + p.market + (p.allowAdd ? "  --allow-add" : ""));
  for (const p of pending) console.log(plain("  " + p.id + "  " + describe(p) + (p.note ? "   # " + p.note : "")));
  console.log("");
  console.log("executed, last 10 of " + executed.length);
  // the note answers "why did it buy that?", and says of what was collected how much it was
  for (const e of executed.slice(-10)) console.log(plain("  " + e.executedAt + "  " + e.status.padEnd(7) + " " + describe(e) + (e.log ? "   " + e.log : "") + (e.reason ? "   " + e.reason : "")) + (e.note ? "\n" + " ".repeat(28) + "# " + cleanName(e.note, 600) : ""));
  process.exit(0);
}

if (cmd === "note") {
  // One agent's part of the issue that cloud-finish.ts writes. What an AI or a market's maker has written stays plain text in it:
  // a name of somebody in it would send them a message, and a picture would tell its owner who looks.
  const chain = args.chain === undefined ? undefined : Number(chainArg(args));
  const items = queue.pending().filter((p) => chain === undefined || Number(p.chain) === chain);
  const passes = [...new Set(items.flatMap((p) => (p.pass ? [p.pass] : [])))];
  const out = passes.length && process.env.GITHUB_REPOSITORY ? ["Why: " + passes.map((p) => "[its report on " + CHAIN_SHORT[Number(p.split("-chain")[1]) as ChainId] + "](" + page.file(inRepo(PASSES) + "/" + p + "/report.md") + ")").join(", "), ""] : [];
  // nothing is sent here, so one look is enough for all of them, and the trades of one plan are taken in their order
  const seen: Weighing["seen"] = new Map(), ahead: Item[] = [];
  for (const [i, item] of items.entries()) {
    const look = item.kind === "unwind" ? undefined : await lookAt(item, getAddress(wallet!), { later: leftBy(ahead, Number(item.chain)), seen });
    if (look?.kept) ahead.push({ ...item, root: look.kept.root, leaves: leavesOf(look.kept) });
    const lines = await describeForApproval(item, look);
    const link = lines.find((l) => l.trim().startsWith("https://"))?.trim();
    out.push("### " + (i + 1) + ". " + code((lines[0] ?? item.market).replace(/^MARKET\s+/, ""), 300), "");
    if (link) out.push(link.split(" ")[0], "");
    // three of these signs would end the box, and what comes after them would no longer be plain text
    out.push("```text", ...lines.filter((l) => !l.trim().startsWith("https://") && !l.startsWith("MARKET")).map((l) => (l.slice(0, 9) + cleanName(l.slice(9), 1000)).replaceAll("`", "'")), "```", "");
  }
  if (out.length) console.log(out.join("\n"));
  process.exit(0);
}

if (cmd === "import") {
  // Two jobs of the cloud: in one the AIs worked, in this one the trades are sent. Nothing that comes from there is believed (queue-import.ts).
  const folder = args._[1];
  const since = typeof args["queued-since"] === "string" ? Date.parse(args["queued-since"]) : NaN;
  if (!folder || !AGENT || !Number.isFinite(since) || insidePass()) {
    console.error("usage: npm run queue -- import <folder> --agent <id> --queued-since <time> [--chains 100,10]   (never inside a pass)");
    process.exit(2);
  }
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error(NO_WALLET);
    process.exit(2);
  }
  const chains = args.chains === undefined ? readScope().map((e) => Number(e.chain)) : String(args.chains).split(",").filter(Boolean).map((c) => Number(parseChainId(c)));
  const { inShort, takeOver } = await import("./queue-import.js");
  // one look at a market and at the wallet is enough for all trades: where a market has many answers, that takes minutes
  const seen: Weighing["seen"] = new Map(), ahead: Item[] = [], account = getAddress(wallet);
  const taken = await takeOver(folder, { agent: AGENT, model, wallet: account, mode: botMode(), chains, since: new Date(since) }, async (item, then) => {
    const why = await outOfScope(item.chain, item.market, item.kind !== "unwind").catch(() => UNREAD);
    if (why) return why;
    const fut = (inScope(item.chain, item.market) ?? (await hangingOn(item.chain, item.market, readScope())))!.kind === "futarchy", it: Item = { ...item, futarchy: fut ? true : undefined };
    if (it.kind !== "unwind" && fut !== ["buy", "sell"].includes(it.route)) return "its route is not one for this kind of market";
    // Nothing is sent before the last agent is done, and that can be an hour and a half after the first has decided.
    const prices = await pricesNow(it, seen);
    if (it.kind !== "unwind" && prices && it.outcome >= prices.length) return "its market has no such outcome";
    const moved = otherPrices(it, then, prices, SAME_PRICE), known = { futarchy: it.futarchy, prices, ...(it.kind === "unwind" ? { usd: 0 } : {}) };
    if (moved) return { ...known, moved: moved + ": not traded, the next run decides again" };
    if (it.kind === "unwind") return (await smallPart(it, account).catch(() => undefined)) ?? known;
    const look = await lookAt(it, account, { later: leftBy(ahead, it.chain), seen });
    // what is wrong with its numbers would be said with a part of them, and nothing that an AI wrote is said again here
    if (!look.kept) return look.wrong ? "its numbers are missing, or do not fit its market" : look.why;
    const { usd, root, title, prices: at } = look.kept, leaves = leavesOf(look.kept);
    ahead.push({ ...it, root, leaves });
    return { ...known, title, prices: pricesOf(at, fut), usd: usd === undefined ? undefined : Number(usd.toFixed(4)), root, leaves };
  });
  const reports = taken.passes.filter((p) => p.decided).length;
  console.log("IMPORT   " + model + ": " + reports + " report" + (reports === 1 ? "" : "s") + " and " + taken.trades.length + " trade" + (taken.trades.length === 1 ? "" : "s") + " taken over" + (taken.refused.length ? ", " + taken.refused.length + " thing" + (taken.refused.length === 1 ? "" : "s") + " left out" : ""));
  for (const t of taken.trades) console.log("  taken     " + inShort(t) + (t.usd ? ", " + dollars(t.usd) : ""));
  for (const t of taken.moved) console.log("  too late  " + inShort(t) + ": " + t.reason);
  if (taken.known) console.log("  not new   " + taken.known + " trade" + (taken.known === 1 ? "" : "s") + " from before, in the record already");
  for (const why of taken.refused) console.log("  left out  " + why);
  process.exit(0);
}

/** A command to be read, and copied where nothing in it is cut: a file of scenarios can be thousands of letters long. */
const asTyped = (words: readonly string[]): string => words.map((w) => (w.length > 300 ? w.slice(0, 80) + "..." : /^[\w.,:/=@%+-]+$/.test(w) ? w : '"' + w.replaceAll('"', "'") + '"')).join(" ");
/** So long the prices hold that were read before the first trade. */
const PRICES_HOLD_MS = 10 * 60_000;
/** Takes an item out of the queue and writes down what became of it. */
const file = (result: Executed): void => {
  if (!queue.settle((p) => (p.id === result.id ? result : undefined)).length) queue.file(result); // somebody has cleared the queue meanwhile
};
/**
 * The same for a trade that this run has started. While this PC slept another run may have come, taken it for one that was cut off and
 * written down what the chain says about it. That is worth more than to say that its steps are gone. False: so nothing was written.
 */
const fileTrade = (result: Executed): boolean => {
  const theirs = queue.executed().some((e) => e.id === result.id && e.status !== "stale" && e.status !== "repriced");
  if (theirs && result.status === "unverified" && !result.steps) return false;
  file(theirs ? { ...result, askedAt: new Date().toISOString() } : result);
  return true;
};

if (cmd === "execute") {
  const dryRun = !!args["dry-run"];
  const yes = !!args.yes;
  // --approve: you are asked about each item before it runs (what `npm run approve` does)
  const approving = !!args.approve;
  if (!dryRun && !yes) {
    console.error("execute needs --dry-run or --yes.");
    process.exit(2);
  }
  // a flag given with no value reads as true, which Number() made one minute
  const maxAgeMin = args["max-age-min"] === undefined ? 150 : typeof args["max-age-min"] === "string" ? Number(args["max-age-min"]) : NaN;
  const max = args.max === undefined ? 25 : Number(args.max);
  // --minutes: whoever has started this will end it after a while. Then no trade is begun that could be cut off in its middle
  const minutes = args.minutes === undefined ? Infinity : typeof args.minutes === "string" ? Number(args.minutes) : NaN;
  const tolerance = args["unchanged-within"] === undefined ? undefined : typeof args["unchanged-within"] === "string" && args["unchanged-within"].trim() ? Number(args["unchanged-within"]) : NaN;
  const queuedSince = args["queued-since"] !== undefined ? Date.parse(String(args["queued-since"])) : undefined;
  // All checked before anything is touched. An age limit that cannot be read ("2h", or the flag with no value) would
  // file every item stale, even in a dry run, where a stale item leaves the queue too; a cutoff, a number of trades or
  // a move of prices that cannot be read would let everything through.
  if (!(Number.isInteger(max) && max > 0)) {
    console.error("--max needs a whole number of trades, such as 25; got " + String(args.max) + ".");
    process.exit(2);
  }
  if (!(minutes > 0)) {
    console.error("--minutes needs a number of minutes, such as 45; got " + String(args.minutes) + ".");
    process.exit(2);
  }
  if (tolerance !== undefined && !(tolerance >= 0)) {
    console.error("--unchanged-within needs a number such as 0.02, which is two points; got " + String(args["unchanged-within"]) + ".");
    process.exit(2);
  }
  if (!(maxAgeMin > 0)) {
    console.error("--max-age-min needs a number of minutes, such as 150; got " + String(args["max-age-min"]) + ".");
    process.exit(2);
  }
  if (queuedSince !== undefined && !Number.isFinite(queuedSince)) {
    console.error("--queued-since needs a time, such as 2026-11-05T15:30:00.000Z; got " + String(args["queued-since"]) + ".");
    process.exit(2);
  }
  /** Says that an item is not sent now, and why: to a person, or into the log of a run that nobody watches. */
  const sayNot = (word: string, item: Item, why: string) =>
    console.log(approving ? "  " + (word === "waits" ? "waits" : "not offered").padEnd(13) + spoken(item) + ": " + why.replace(/^not (?:traded|offered): |\.$/g, "") + "." : "  " + word.padEnd(8) + " " + item.id + "  " + why);
  /** what comes after a trade that is not offered any more */
  const nextTime = ". " + model + " decides again in its next round";
  /** Why an item is too old to trade now, or undefined when it is not. */
  const tooOld = (item: Item): string | undefined => {
    const created = Date.parse(item.createdAt);
    if (approving) {
      if (!Number.isFinite(created) || created > Date.now() + 5 * 60_000) return "nobody can say how old it is, so its prices may be those of another day" + nextTime;
      return Date.now() - created <= maxAgeMin * 60_000 ? undefined : "it was decided more than " + count(Math.round(maxAgeMin / 60), "hour") + " ago, and its prices are from then" + nextTime;
    }
    if (!Number.isFinite(created)) return "its queue time (" + String(item.createdAt) + ") cannot be read, so its age is unknown: re-plan instead";
    // a clock that was set back since, or a time nobody measured: by its own word it would never get too old
    if (created > Date.now() + 5 * 60_000) return "its queue time (" + item.createdAt + ") is still to come, so its age is unknown: re-plan instead";
    if (queuedSince !== undefined && created < queuedSince)
      return "queued " + item.createdAt + ", before --queued-since " + new Date(queuedSince).toISOString() + ": not a decision of the pass this run carries out, re-plan instead";
    const ageMin = (Date.now() - created) / 60_000;
    if (!(ageMin <= maxAgeMin)) return "queued " + ageMin.toFixed(0) + " min ago, older than --max-age-min " + maxAgeMin + ": its quote is fiction now, re-plan instead";
    return undefined;
  };
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error(NO_WALLET);
    process.exit(2);
  }
  if (yes) await afterCutOff(); // what waits here may be from an AI that has changed the bot before it was cut off
  if (yes && stopped()) {
    saysStopped();
    process.exit(5);
  }
  if (yes && approving && !process.stdin.isTTY) {
    console.error(NOBODY_THERE);
    process.exit(2);
  }
  const why = yes && !approving ? cannotSendUnattended() : undefined;
  if (why) {
    console.error(why);
    process.exit(2);
  }
  if (yes && !takeExecutorLock()) process.exit(4);
  // --chain: only that chain's items, so a pass on one chain carries out its own decisions and nothing else
  const onlyChain: number | undefined = args.chain !== undefined ? chainArg(args) : undefined;
  const noneAfter = Date.now() + minutes * 60_000;
  const back = yes ? await lookBackFirst(approving) : undefined;
  // What is in the file decides about money, and more than `queue add` can write there: an AI by hand, a crash, a git merge that
  // brings back what was answered, a backup. Whatever is not one sound decision of this agent, for this wallet, that nobody has
  // carried out yet, is filed here and never gets to a trade.
  const known = new Set(queue.executed().map((e) => e.id));
  const strays = queue.settle((item) => {
    const bad = malformed(item), again = !bad && known.has(item.id);
    const why =
      bad ??
      (again
        ? "it has been through the queue already, or is in it twice"
        : item.agent && item.agent !== AGENT
          ? "it is a decision of " + (AGENT ? "another agent" : "an agent, and this is not its queue")
          : item.wallet && String(item.wallet).toLowerCase() !== wallet.toLowerCase()
            ? "it was decided for another wallet"
            : undefined);
    if (!why) known.add(item.id);
    // what became of the first is on the record, so that this one was started says nothing new
    return why ? unsent(again ? { ...item, startedAt: undefined } : item, "stale", "not traded: " + why) : undefined;
  });
  for (const s of strays) sayNot(s.status, s, s.reason ?? "");
  const onChain = queue.pending().filter((p) => onlyChain === undefined || Number(p.chain) === onlyChain);
  // A trade a pass queued is that pass's to decide on until its report is written. Before then the pass may still be
  // running, or may have ended without deciding, and the cycle then files it stale and runs the pass again: sending it
  // here (from the human's click, say) would trade those markets twice in one cycle, once undecided. The pass's own
  // executor, and cycle.ts resuming it, run only once its report is there. A trade queued from chat has no pass.
  const undecided = (p: Item) => !!p.pass && !existsSync(path.join(PASSES, p.pass, "report.md"));
  const waiting = onChain.filter((p) => !tooOld(p) && undecided(p));
  const todo = onChain.filter((p) => !waiting.includes(p));
  // npm run approve has said already what waits where, and a person is asked about each trade
  if (!todo.length) approving || console.log((waiting.length ? "nothing to send" : "nothing queued") + (onlyChain !== undefined ? " on chain " + onlyChain : "") + ".");
  else if (!approving)
    console.log(
      "EXECUTE  " + model + "  wallet " + getAddress(wallet) + "  " + todo.length + " pending" + (onlyChain !== undefined ? " on chain " + onlyChain : "") + "  " +
        (dryRun ? "(dry run: every trade with --dry-run, nothing sent)" : "(LIVE: --yes)"),
    );
  if (waiting.length && approving) console.log("  not yet      " + count(waiting.length, "trade") + ": " + model + " is still at work and has not decided. You are told when it has.");
  else if (waiting.length)
    console.log("WAITING  " + waiting.length + " item(s) queued by a pass that has not written its report (" + [...new Set(waiting.map((p) => p.pass))].join(", ") + "): left pending, not sent; that pass decides them");
  // --unchanged-within: every market's prices are compared with what they were when its item was queued, all of
  // them before the first trade, so this run's own fills cannot count as the market having moved
  const repriced = new Map<string, { why: string; waits: boolean }>();
  const marketOf = (item: Item) => item.chain + ":" + item.market.toLowerCase();
  /**
   * Why an item is not worth its prices any more; undefined when it still is, or when nobody asked. `waits`: they could not be read just now.
   * A person who is asked about it can start again in a minute, so it stays for that; without one the next pass decides at the prices of then.
   */
  const hasMoved = async (item: Item, seen?: Weighing["seen"]): Promise<{ why: string; waits: boolean } | undefined> => {
    if (tolerance === undefined) return undefined;
    const now = await pricesNow(item, seen), why = otherPrices(item, item.prices, now, tolerance);
    return why ? { why, waits: approving && !now && !!item.prices } : undefined;
  };
  let pricesAt = Date.now();
  if (tolerance !== undefined) {
    const seen: Weighing["seen"] = new Map();
    let checked = 0;
    for (const item of todo) {
      if (tooOld(item)) continue;
      checked++;
      const moved = await hasMoved(item, seen);
      if (moved) repriced.set(item.id, moved);
    }
    pricesAt = Date.now();
    if (!approving) console.log("PRICES   " + (checked - repriced.size) + " item(s) at the prices they were queued at, " + repriced.size + " not" + (todo.length > checked ? "; " + (todo.length - checked) + " not read, being too old or queued before --queued-since (filed stale below)" : ""));
  }
  let ran = 0;
  let asked = 0;
  let notAsked = 0;
  /** in a dry run: what would have been sent by now */
  const tried: Item[] = [];
  let stopAsking = false;
  let toldToStop = false;
  let outOfTime = false;
  /** what this run has traded itself: that the prices moved there is its own doing */
  const traded = new Set<string>();
  /**
   * The markets at the top below which a trade has to wait in this run. The trades of one plan stay in their order: one that comes after it may
   * live from the complete sets that it was to make, and would make them with money of its own.
   */
  const heldUp = new Set<string>();
  const planOf = (item: Item) => (item.kind === "unwind" || !item.root ? undefined : item.chain + ":" + item.root.toLowerCase());
  /** Leaves an item in the queue for the next run. */
  const leaveIt = (item: Item, why?: string): void => {
    const plan = planOf(item);
    if (plan) heldUp.add(plan);
    if (why) sayNot("waits", item, why);
  };
  /** Files an item away whose prices are others now, or leaves it where they could only not be read. */
  const notAtThesePrices = (item: Item, { why, waits }: { why: string; waits: boolean }): void => {
    if (waits) {
      notNow.push("looking at a trade that stays queued (" + why + ")");
      return leaveIt(item, why + ". It stays queued");
    }
    const result = unsent(item, "repriced", why + (approving ? nextTime : ": not traded, the market needs a new pass"));
    file(result);
    sayNot(result.status, item, result.reason!);
  };
  /**
   * The last look before a person is asked about a trade, or before it is sent. The trades before it can have taken an hour, and a question
   * can stand there for a night. What was seen before that is no price of now, and an earlier transaction may have got stuck since. `seen`:
   * when its prices were read. False: not now, or not any more, and it is said why.
   */
  const stillGood = async (item: Item, seen: number): Promise<boolean> => {
    if (!(await wayIsClear(Number(item.chain), approving))) {
      leaveIt(item);
      return false;
    }
    const old = tooOld(item);
    const moved = !old && Date.now() - seen > PRICES_HOLD_MS && !traded.has(marketOf(item)) ? await hasMoved(item) : undefined;
    if (moved) notAtThesePrices(item, moved);
    if (!old) return !moved;
    const result = unsent(item, "stale", old);
    file(result);
    sayNot(result.status, item, result.reason!);
    return false;
  };
  const stillAlone = async (): Promise<void> => {
    if (stillHeld(LOCK)) return;
    console.error("BUSY     This run is more than " + SENDING_MS / 3600_000 + " hours old, so another one may be at work by now. It stops here; what is left stays queued.");
    process.exit(4);
  };
  for (const item of todo) {
    if (ran >= max || stopAsking) break;
    if (yes && stopped()) {
      toldToStop = true;
      break;
    }
    if (yes && Date.now() > noneAfter) {
      outOfTime = true;
      break;
    }
    if (yes) await stillAlone();
    // One whose trade was started and of which nobody can say yet what became of it. Only a person can judge that; a run by itself
    // leaves it in the queue for the next one, which asks the chain again.
    if (yes && (item.startedAt || back!.held.has(item.id)) && !approving) {
      leaveIt(item, back!.held.has(item.id) ? undefined : "it is not known yet whether it was sent, so it is not sent now");
      continue;
    }
    if (yes && heldUp.has(planOf(item) ?? "")) {
      leaveIt(item, "one of the same plan before it has to wait, and it may need what that one leaves in the wallet. It stays queued");
      continue;
    }
    // what is held in a market that was taken off the list, or above one of it, may still be closed; any other is none of this bot's business
    const closed = rests() ?? await outOfScope(item.chain, item.market, item.kind !== "unwind").then((no) => no && "not traded: its market " + (inScope(item.chain, item.market) ? "was taken off the list after this was queued" : "is not on the list of markets"), () => null);
    if (closed === null) {
      notAtThesePrices(item, { why: UNREAD[0].toLowerCase() + UNREAD.slice(1), waits: true });
      continue;
    }
    const old = tooOld(item);
    // a dry run passes --account so the trade command plans without opening a signer tab
    const tradeArgs =
      item.kind === "unwind"
        ? ["run", "unwind", "--", item.market, "--chain", String(item.chain), ...(item.sets ? ["--sets", item.sets] : []), "--expect-account", getAddress(wallet), ...(dryRun ? ["--account", getAddress(wallet), "--dry-run"] : ["--yes"])]
        : ["run", "trade", "--", item.market, "--chain", String(item.chain), ...wordsOf(item), "--expect-account", getAddress(wallet), ...(dryRun ? ["--account", getAddress(wallet), "--dry-run"] : ["--yes"])];
    let result: Executed;
    if (old || closed) {
      result = unsent(item, "stale", old ?? closed ?? "");
      sayNot(result.status, item, result.reason!);
    } else if (repriced.has(item.id)) {
      notAtThesePrices(item, repriced.get(item.id)!);
      continue;
    } else {
      if (yes && !(await stillGood(item, pricesAt))) continue;
      // Judged again at the prices of now and with what is in the wallet now, before anybody is asked, before money is made ready for it and
      // before it counts as started: the trades before it have moved both. Whether the money is there is a question here only for a wallet of a
      // person. For an agent's moneyFirst() makes it ready, and a dry run has not sent what comes before.
      const later = leftBy(tried, Number(item.chain));
      const look = item.kind === "unwind" ? undefined : await lookAt(item, getAddress(wallet), approving && !dryRun ? {} : { later });
      const no = look ? look.why : await smallPart(item, getAddress(wallet)).catch(() => undefined);
      if (no !== undefined) {
        notAsked++;
        if (look?.notNow || look?.short) {
          notNow.push((look.short ? "paying for" : "looking at") + " a trade that stays queued (" + no + ")");
          leaveIt(item, no + ". It stays queued");
        } else {
          if (!dryRun) file(unsent(item, "stale", (approving ? "not offered: " : "not traded: ") + no));
          sayNot(dryRun ? "would not be sent" : "stale", item, no);
        }
        continue;
      }
      if (approving) {
        console.log("");
        asked++;
        console.log("──────── trade " + asked + " of " + (todo.filter((p) => !tooOld(p) && !repriced.has(p.id)).length - notAsked) + " ────────");
        for (const l of await describeForApproval(item, look)) console.log(plain(l));
        if (item.startedAt) console.log("CAREFUL  You said yes to it " + when(new Date(item.startedAt)) + ", your wallet was asked, and then this window was closed or the PC went off. Look in your wallet, under Activity, whether you confirmed it there. If you did, answer n");
        const askedAt = Date.now(), a = await ask("Approve this trade? [y = yes, n = decline it, q = stop and keep the rest waiting] ");
        if (a === "q") {
          stopAsking = true;
          break;
        }
        if (a !== "y") {
          if (!dryRun) file(unsent(item, "declined", "declined by the human at the approval prompt"));
          console.log("  declined: nothing is sent" + (dryRun ? "  (dry run: you can still say yes to it)" : ""));
          continue;
        }
        if (!dryRun) {
          await stillAlone();
          if (Date.now() - askedAt > PRICES_HOLD_MS && !(await stillGood(item, askedAt))) continue;
          console.log("Sending it to your wallet: confirm there each time it asks. Below it says how many times that is.");
        }
        if (item.startedAt) removeRun(stepsOf(item)); // the earlier try is judged: nobody has to ask any more what became of it
      }
      // before the trade is marked as started: one that cannot be paid for now waits, and was not cut off in the middle
      const since = Date.now(), priced: Item = look?.kept?.usd === undefined ? item : { ...item, usd: Number(look.kept.usd.toFixed(4)) };
      if (yes && !approving && !(await moneyFirst(priced, () => !stopped() && stillHeld(LOCK) && !tooOld(item)))) {
        notNow.push("paying for the trade " + item.id);
        leaveIt(item);
        continue;
      }
      // that can have taken a while, too: a transaction got stuck, or the PC slept in the middle of it
      if (Date.now() - since > PRICES_HOLD_MS && !(await stillGood(item, since))) continue;
      console.log("");
      console.log("  running  npm " + asTyped(tradeArgs));
      if (dryRun) {
        ran++;
        if (look?.kept) tried.push({ ...item, root: look.kept.root, leaves: leavesOf(look.kept) });
        if (look?.kept?.leaves.alone.some(({ token, amount }) => amount < 0n && later.more(token) > 0n)) {
          console.log("  after    " + item.id + "  it lives from the complete sets that one before it makes, so it can only be tried when that one was sent");
          continue;
        }
        const r = await run(tradeArgs, approving);
        // it stays in the queue, so that it can still be sent
        if (r.status !== 0) console.log("  would fail " + item.id + "  " + (lastWords(r) ?? "exit code " + r.status));
        continue;
      }
      const started = queue.start(item.id);
      if (!started) {
        console.log("  gone     " + item.id + "  somebody has taken it out of the queue meanwhile, so it is not sent");
        continue;
      }
      const v = await carryOut({ ...started, usd: priced.usd }, tradeArgs, approving);
      if (v === "busy") {
        queue.start(item.id, false);
        console.error("BUSY     Another command is still sending from this wallet. This trade and the rest stay queued.");
        process.exit(4);
      }
      ran++;
      if ("again" in v) {
        queue.start(item.id, false);
        removeRun(stepsOf(started));
        if (v.way) blocked.set(Number(item.chain), v.way);
        else notNow.push("a trade that stays queued (" + v.again + ")");
        leaveIt(item, v.again + ". It stays queued");
        continue;
      }
      result = v;
      traded.add(marketOf(item));
      if (!fileTrade(result)) {
        console.log("  gone     " + item.id + "  another run has looked at it meanwhile and written down what became of it");
        continue;
      }
      removeRun(stepsOf(started));
      if (result.status !== "done") console.log("  " + result.status.toUpperCase().padEnd(8) + " " + (approving ? "" : item.id + "  ") + result.reason + (result.log ? "  (see " + result.log + ")" : ""));
      tell([result], approving);
      continue;
    }
    // what was not started leaves the queue too, even in a dry run
    file(result);
  }
  if (toldToStop || (yes && stopped())) {
    saysStopped();
    process.exit(5);
  }
  if (outOfTime) {
    notNow.push("sending all that was queued, because the time for it is over");
    console.log("TIME     This run was given " + minutes + " minutes to begin trades, and they are over. What is left stays queued.");
  }
  // what has settled is collected where this run was to trade; without --chain that is every chain that something was queued for
  const toCollect = onlyChain !== undefined ? [onlyChain] : [...new Set([defaultChain, ...todo.map((p) => Number(p.chain)).filter((c) => c in CHAINS)])];
  for (const chain of toCollect) {
    if (stopAsking || (yes && stopped())) break;
    if (!(await redeemSweep(chain, dryRun, approving))) stopAsking = true;
  }
  if (yes && stopped()) {
    saysStopped();
    process.exit(5);
  }
  if (yes) await askAboutWaiting(toCollect, approving);
  // npm run approve goes on with the next agent or network, and says itself at the end what is left
  if (!approving) console.log("");
  if (!approving) console.log("done. " + queue.pending().length + " still pending. `npm run queue -- list` shows the record; `npm run portfolio -- --account " + getAddress(wallet) + (onlyChain !== undefined && onlyChain !== defaultChain ? " --chain " + onlyChain + " --scope" : "") + "` shows the book.");
  const left = whatIsLeft();
  // 6: the person said stop, so `npm run approve` does not go on with the next agent
  process.exit(stopAsking ? 6 : left);
}

if (cmd === "check") {
  if (insidePass()) {
    console.error("What became of earlier trades was looked up before this pass began. Nothing was changed.");
    process.exit(2);
  }
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error(NO_WALLET);
    process.exit(2);
  }
  if (!takeExecutorLock()) process.exit(4);
  const approving = botMode() === "approve", { found, again, held } = await lookBackFirst(approving);
  await askAboutWaiting(Object.keys(CHAINS).map(Number), approving);
  if (!found.length && !again.length && !held.size && !blocked.size) console.log("There is nothing new about earlier trades. To see all of them: npm run queue -- list");
  process.exit([...blocked.values()].some((w) => w.is === "waiting") ? 3 : blocked.size || notNow.length ? 8 : 0);
}

if (cmd === "redeem") {
  const dryRun = !!args["dry-run"];
  const yes = !!args.yes;
  // you are asked about each market before it is collected (what `npm run approve` does while the bot is stopped)
  const approving = !!args.approve;
  // what was won on one network of the list is as much the bot's money as on another, and "0 to collect" must not mean that nobody has looked there
  let chains: number[] = [chainArg(args)];
  try {
    if (args.chain === undefined) chains = [...new Set([...chains, ...readScope().map((e) => Number(e.chain)).filter((c) => c in CHAINS)])];
  } catch {
    // a damaged list: the look at the first network says so
  }
  if (!dryRun && !yes) {
    console.error("redeem needs --dry-run or --yes.");
    process.exit(2);
  }
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error(NO_WALLET);
    process.exit(2);
  }
  if (yes && stopped()) {
    saysStopped();
    process.exit(5);
  }
  if (yes && approving && !process.stdin.isTTY) {
    console.error(NOBODY_THERE);
    process.exit(2);
  }
  if (yes && !approving && botMode() === "approve") {
    // nothing to do unattended: `npm run approve` offers each redemption to your wallet
    console.log("Approve mode: resolved markets are collected with your wallet when you run `npm run approve`." + (AGENT && agentSettings(AGENT).wallet ? " What " + agentDef(AGENT).name + "'s own wallet has won stays in there. To collect that: " + byBudgetMode("this command again") : ""));
    process.exit(0);
  }
  const why = yes && !approving ? cannotSendUnattended() : undefined;
  if (why) {
    console.error(why);
    process.exit(2);
  }
  if (yes && !takeExecutorLock()) process.exit(4);
  if (yes) await lookBackFirst(approving);
  let goOn = true;
  for (const chain of chains) if (goOn && (!yes || !stopped())) goOn = await redeemSweep(chain, dryRun, approving);
  if (yes && stopped()) {
    saysStopped();
    process.exit(5);
  }
  if (yes) await askAboutWaiting(chains, approving);
  process.exit(goOn ? whatIsLeft() : 6);
}

console.error("unknown command: " + cmd + ". Use add, add-unwind, list, note, check, import, execute or redeem.");
process.exit(2);
