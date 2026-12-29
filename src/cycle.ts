/**
 * `npm run cycle -- [--execute] [--dry-run] [--agent opus]`
 *
 * One trading cycle on Windows (the cloud runs `npm run pass` from its workflow instead): for every agent this folder runs
 * (AGENTS in .env), one pass on every chain that has active markets (markets.json). Every day has two cycles, starting 11:00
 * and 21:00 local (CYCLE_STARTS in .env overrides), and every cycle must happen: a pass lost to a sleeping or rebooting
 * laptop, a killed runner or a failed model step is redone within the same cycle, never left for the next one. In approve
 * mode a decided pass is the end of the cycle: its trades wait for `npm run approve`.
 *
 * The scheduled task starts this at the bot's slot and again every 30 minutes until the next cycle begins, with --scheduled:
 * then a run that finds the cycle complete, or a pass still going, prints nothing. Whoever types it is told. With --agent it
 * looks after that one only, and in a folder without agents the folder itself is the one bot, as it was before there were four.
 *
 * The agents take turns, one pass at a time: several AIs at work at once exhaust what one Windows session can start (see
 * waitForTurn). What was decided and not sent yet goes first, because prices move meanwhile; then the pass whose turn is
 * the longest ago, so that with many markets nobody is always the one that is left out. A run lasts six hours at most (the
 * task's limit), so near its end no pass is started that could not finish: the next run goes on from there.
 *
 * Before a pass, notNow() (ready.ts) asks whether the AI can do anything at all: no money yet, a limit of 0, signed out,
 * nothing answers. That is no attempt: every run asks again, and says it only when it is news. For such an agent, and on a
 * chain whose markets have all settled, what was won is still collected once a cycle: it needs no decision.
 *
 * Otherwise, agent by agent and chain by chain:
 *   - the latest attempt of this cycle got as far as its report (the model decided, "no trade" included), its decision
 *     stands, and nothing it queued is left: done. The latest only: a later attempt exists because an earlier decision
 *     was set aside, so an earlier report never stands in for a re-run that did not decide. A decision is set aside,
 *     and marked so in its result.json, before the pass runs again because its markets moved: its report then does not
 *     stand in for a re-run that never started either (every launch refused, or the run killed while it waited).
 *   - it decided but its executor was cut off (the runner died after the report, as when a model kills its own runner,
 *     the PC slept mid-execution, or Windows refused to start the executor), and trades it queued are still pending: they
 *     are executed, but only where the market's prices have not moved since each was queued (CYCLE_PRICE_TOLERANCE,
 *     default 0.02 = two points on any outcome), and only that pass's own: anything queued before it began is filed
 *     stale. If any market has moved, those trades are not executed and the pass runs again, because its decision was
 *     made at the old prices.
 *   - otherwise, below 3 attempts this cycle (CYCLE_MAX_ATTEMPTS): what the failed attempt queued is dropped, since a
 *     re-run plans from scratch, and the pass runs again. A pass whose model ended without its report is such an
 *     attempt, whatever its exit code: pass.ts does not run its executor, so nothing it queued has gone out. One that a
 *     person stopped, or that the AI turned away at once (its usage limit, a sign-in), is not (isAttempt in records.ts).
 *   - otherwise it gives up on that chain for this cycle and says so, and what this cycle's attempts queued is dropped
 *     unsent (queue.ts records the pass that queued each item; a trade queued from chat is left for the human's
 *     click): a model that fails three times in a row is failing for a reason that retrying every half hour will not fix.
 * A launch Windows itself refuses (0xC0000142, the session out of room while several agents work) is not a failed pass:
 * nothing ran, so it is started again after 1, 2, 5 and 10 minutes rather than left for the next run. Only while the
 * pass has made no folder, though: one that did ran, and the refusal came from a launch inside it (that of its
 * executor, for one, after the AI has decided everything). Starting that pass again would decide every market a
 * second time while its first decisions still wait in the queue, so the next run takes it up like any other attempt
 * instead: what it decided is sent at unchanged prices, and one that never got to decide runs again while the cycle
 * has attempts left. All of this is done by a run of the same cycle: a pass that ends after its cycle's last run
 * leaves what it queued to the next cycle, whose own pass's executor files it stale, unsent.
 * Nothing runs twice at once: the task ignores a start while its previous run is going, this script holds a lock
 * with its PID for the folder and one for each agent it works for, and it leaves an agent alone while a pass of it is still
 * alive (pass.ts records its PID and writes exitedAt last, after its executor; a runner found dead without it is marked
 * runnerGoneAt, so that a later process given the same PID is not taken for it). While it does have work to do it holds off
 * sleep (scripts/keep-awake.ps1), because the laptop's idle timer cannot see that a headless pass is running.
 *
 * `npm stop` makes the file STOP_FILE: the pass that is running ends its AI, and no other is started. So does a pass that finds the bot
 * changed when its AI has ended, and a run that finds the same after a pass that was cut off (changed.ts). Nothing of such a pass is
 * sent, so it is set aside, too, and runs again after `npm start`.
 */
import "./env.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { enabledAgents } from "./agents.js";
import { agentWith, takeWaiting } from "./agent-wallets.js";
import { parseArgs } from "./args.js";
import { canSignFor } from "./botkey.js";
import { afterCutOff, whatChanged, whyStopped } from "./changed.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "./config.js";
import { AGENT, freshEnv, insidePass, rereadEnv } from "./env.js";
import { ENV_FILE } from "./envfile.js";
import { direct } from "./launch.js";
import { alive, holdLock, pause } from "./lock.js";
import { notify } from "./notify.js";
import { recordsOf, ROOT, STOP_FILE } from "./paths.js";
import { purseOf } from "./purse.js";
import { queueOf, SAME_PRICE, unsent, type Item } from "./queue-file.js";
import { notNow, retireSettled, who, type NotNow } from "./ready.js";
import { cycleStartAt, isAttempt, maxAttempts, noteCameUp, noteResult, passesOf, PASS_FOLDER, passMinutes, resultOf, running, RUN_LIMIT_MS, startedAgainAt, type PassRecord } from "./records.js";
import { freshenScope, groupsDue, readScope, refreshGroups, scopeFor } from "./scope.js";
import { botLabel, botMode } from "./settings.js";
import { somethingOpen } from "./unfinished.js";
import { notCollected, whereItGoes, yoursToCollect } from "./won.js";
import { count, when } from "./words.js";

const args = parseArgs(process.argv.slice(2));
const execute = !!args.execute;
const dryRun = !!args["dry-run"] || !execute;
if (insidePass() && !dryRun) {
  console.error("This is a pass already, and it starts no round of the bot. Do what the prompt says and write the report.");
  process.exit(2);
}
const number = (name: string, fallback: number) => {
  const v = Number(process.env[name]?.trim() || fallback);
  return v >= 0 && Number.isFinite(v) ? v : fallback;
};
const tolerance = number("CYCLE_PRICE_TOLERANCE", SAME_PRICE);
const waitForOthers = number("CYCLE_WAIT_FOR_OTHERS_MIN", 45);
// Several bots on one machine can take turns through one shared lock file (CYCLE_FLEET_LOCK, a path every bot's
// .env names): passes that run side by side exhaust what one Windows session can start. The agents of one folder need none.
const FLEET_LOCK = process.env.CYCLE_FLEET_LOCK?.trim() || "";
/** When this run has to be over: the scheduled task ends it after RUN_LIMIT_MS, whatever it is doing. */
const until = Date.now() + RUN_LIMIT_MS;
const stamp = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
let quiet = true;
/** The last words of a run: what a person has to hear. */
function end(): never {
  if (quiet) tell("There is nothing to do now. To see what the agents did last, or what they wait for: npm run status");
  if (news.length) notify("Seer bot: " + (news.length === 1 ? "something needs you" : news.length + " things need you"), news.join("  "));
  process.exit(0);
}
const log = (text: string) => {
  quiet = false;
  console.log("CYCLE    " + stamp() + "  " + text);
};
/** For whoever typed this. The scheduled task comes every half hour, and would fill its log with it. */
const tell = (text: string) => void (args.scheduled || console.log(text));

/** One of the bots this run looks after: an agent, or the folder itself (id undefined). */
interface Bot {
  id?: string;
  name: string;
  passes: string;
  queue: ReturnType<typeof queueOf>;
}
const botOf = (id: string | undefined, name: string): Bot => ({ id, name, passes: recordsOf(id).passes, queue: queueOf(id) });
const several = AGENT ? [] : enabledAgents();
const bots: Bot[] = several.length ? several.map((a) => botOf(a.id, a.name)) : [botOf(AGENT, botLabel())];

// ---------------------------------------------------------------- what already happened in this cycle
const cycleName = (start: Date) => (start.getHours() < 16 ? "morning" : "night") + " cycle of " + start.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) + " (from " + start.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + ")";
const fileStamp = (at: Date) => at.toISOString().replace(/[:.]/g, "-");
const passFolders = (bot: Bot) => (existsSync(bot.passes) ? readdirSync(bot.passes).filter((name) => PASS_FOLDER.test(name)) : []);
const cyclePending = (bot: Bot, chain: number, start: Date) => bot.queue.pending().filter((q) => Number(q.chain) === chain && Date.parse(q.createdAt) >= start.getTime());

/** A note that something was done this cycle, so that it is done, or said, once. */
const marker = (bot: Bot, what: "gave-up" | "collected" | "asked" | "yours", chain: number, start: Date) => path.join(bot.passes, what + "-" + fileStamp(start) + "-chain" + chain);
function mark(file: string): void {
  if (dryRun) return;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, new Date().toISOString());
  for (const name of readdirSync(path.dirname(file))) {
    const old = path.join(path.dirname(file), name);
    if (/^(gave-up|collected|asked|yours)-/.test(name) && Date.now() - statSync(old).mtimeMs > 7 * 24 * 3600_000) rmSync(old, { force: true });
  }
}

/** What this cycle still owes a bot on a chain, from what is on record. */
interface Owed {
  bot: Bot;
  chain: ChainId;
  /** "send": what it decided is not sent. "pass": it has not decided. "give up": it has failed too often, and that is not said yet. */
  need: "send" | "pass" | "give up" | "nothing";
  /** its attempts in this cycle */
  mine: PassRecord[];
  /** the attempt whose decision stands */
  decided?: PassRecord;
  pending: Item[];
  /** when its last pass began, in this cycle or before */
  last: number;
}
function owed(bot: Bot, chain: ChainId, start: Date): Owed {
  const all = passesOf(bot.id, start.getTime() - 3 * 24 * 3600_000).filter((p) => p.chain === Number(chain));
  const mine = all.filter((p) => p.started >= start && isAttempt(p));
  // The latest attempt, if its model got as far as its report and that decision stands: its decisions are made,
  // whatever became of its runner. Only the latest, because a later attempt exists only when an earlier decision was
  // set aside (its markets moved): taking the last attempt that has a report called the chain done after a re-run
  // that never decided, and sent that re-run's queue under the earlier report. And not one set aside, whose re-run
  // was never started: its report called the chain done with the moved markets never decided again.
  const latest = mine.at(-1);
  const decided = latest?.report && !latest.setAside ? latest : undefined;
  const pending = cyclePending(bot, chain, start);
  // in approve mode nothing is sent without the human: what the pass queued waits for `npm run approve`, and the cycle is done
  const need = decided ? (pending.length && botMode() === "budget" ? "send" : "nothing") : mine.length < maxAttempts() ? "pass" : existsSync(marker(bot, "gave-up", chain, start)) ? "nothing" : "give up";
  return { bot, chain, need, mine, decided, pending, last: all.at(-1)?.started.getTime() ?? 0 };
}

/**
 * The chains a cycle looks at: those with active markets. CYCLE_CHAINS in .env names them instead, e.g. "100", for whoever
 * wants to spend the time of the AIs on some of them only.
 */
function cycleChains(): ChainId[] {
  const named = String(process.env.CYCLE_CHAINS ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((c) => c in CHAINS);
  return [...new Set(named.length ? (named as ChainId[]) : readScope().filter((e) => e.active).map((e) => e.chain))];
}

/** All that is owed, in the order it is done. */
function allOwed(start: Date): Owed[] {
  const free = bots.filter((bot) => !passesOf(bot.id, Date.now() - RUN_LIMIT_MS).some((p) => running(p)));
  const order = { send: 0, "give up": 1, pass: 2, nothing: 3 };
  return cycleChains()
    .flatMap((chain) => free.map((bot) => owed(bot, chain, start)))
    .sort((a, b) => order[a.need] - order[b.need] || a.last - b.last);
}

/**
 * Files a chain's pending items away unexecuted, as stale: all of them before a re-run, which plans from scratch, or
 * only those `only` picks.
 */
function dropPending(bot: Bot, chain: number, why: string, only: (q: Item) => boolean = () => true) {
  const drop = (q: Item) => Number(q.chain) === chain && only(q);
  const n = dryRun ? bot.queue.pending().filter(drop).length : bot.queue.settle((q) => (drop(q) ? unsent(q, "stale", why) : undefined)).length;
  if (n) log("dropped " + n + " pending item(s) of " + bot.name + " on " + CHAIN_SHORT[chain as ChainId] + ": " + why);
}

let holdingAwake = false;

/**
 * Asks Windows not to sleep while this cycle works. A pass takes no input, so the idle timer sleeps the PC under it, and
 * what a pass that is ended like that has used of the AI plan is gone as well. The helper holds the request only until
 * this process exits, so an idle bot never keeps the machine up, and -WakeToRun on the task covers the slots the machine
 * is already asleep for.
 */
function keepAwake(): void {
  if (holdingAwake || dryRun || process.platform !== "win32") return;
  holdingAwake = true;
  try {
    const helper = spawn(
      "powershell.exe",
      // as long as a run may last (the task's own limit), and no longer: a helper outliving it would keep the laptop up
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "keep-awake.ps1"), "-ParentPid", String(process.pid), "-MaxHours", String(RUN_LIMIT_MS / 3600_000)],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    helper.on("error", (e) => log("could not hold off sleep: " + e.message));
    helper.unref();
    // logged because it is otherwise invisible: of a PC that has slept under a pass all the same nobody could say
    // whether the helper never started or whether it was a sleep that no request can stop (a closed lid)
    if (helper.pid) log("holding off idle sleep while this cycle works (helper " + helper.pid + ")");
  } catch (e) {
    log("could not hold off sleep: " + (e as Error).message);
  }
}

/** 0xC0000142 (STATUS_DLL_INIT_FAILED): Windows refused to start the process. Nothing ran, so no model failed. */
const DID_NOT_START = 3221225794;
/**
 * What run() returns, in place of 0xC0000142, for a pass that did start before Windows refused a launch inside it:
 * after its report (its executor) or before it (its model). Not exit codes: they tell the summary which it was.
 */
const REFUSED_AFTER_REPORT = -1;
const REFUSED_BEFORE_REPORT = -2;
/** pass.ts: it did not begin, and has said why; and a person stopped the bot */
const NOT_BEGUN = 75;
const STOPPED = [76, 5];

/**
 * Only a run of this cycle sends what a pass of this cycle queued: one of the next cycle leaves it to its own pass,
 * whose executor files it stale. Said wherever a summary promises a later run will send something, because a pass
 * can end after its cycle's last run (a late re-run, a long wait for its turn) and nothing then sends it.
 */
const UNLESS_NEXT_CYCLE = " (a run of the next cycle files it as stale instead)";

/** The executor's own exit codes (queue.ts): the way of the wallet is blocked, and something could not be read or sent now. */
const [BLOCKED, NOT_NOW_ALL] = [3, 8];

/**
 * How a run ended, for the one-line summary: a launch Windows refused is not a pass that failed. `lastAttempt` says
 * the attempt just made was the cycle's last (CYCLE_MAX_ATTEMPTS), so the next run cannot start the pass again.
 */
const outcome = (code: number, lastAttempt = false) =>
  code === DID_NOT_START
    ? "Windows would not start it (0xC0000142), so nothing ran"
    : code === REFUSED_AFTER_REPORT
      ? "it decided, but Windows would not start its executor (0xC0000142), so nothing was sent; a later run of this cycle sends what it queued where prices have not moved" +
        (lastAttempt ? " (that was the last attempt, so what moved is not decided again this cycle)" : " and runs the pass again where they have") +
        UNLESS_NEXT_CYCLE
      : code === REFUSED_BEFORE_REPORT
        ? "it started, but no report was written before Windows refused a launch inside it (0xC0000142), so it counts as undecided: the next run files what it queued as stale and " +
          (lastAttempt ? "gives up on this chain, as that was the cycle's last attempt" : "starts the pass again")
        : code === NOT_BEGUN
          ? "it could not work now (see above), which is not counted as an attempt"
          : STOPPED.includes(code)
            ? whyStopped() ? "it has stopped the bot (see above)" : "stopped by a person"
            : code === BLOCKED
              ? "a transaction of its wallet is still waiting on the chain, and nothing more is sent there before that is over (npm run status says more)"
              : code === NOT_NOW_ALL
                ? "not everything could be read or sent just now; the next run goes on with it"
                : "exit " + code;

/**
 * Waits for whichever agent is mid-pass, then claims the turn. Several AIs working at once exhaust what one Windows
 * session can start: it refuses the next launches with 0xC0000142, and a pass is lost for a reason that has nothing to do
 * with its model. Taking turns costs an hour of wall clock inside a ten-hour cycle and buys back the whole pass.
 *
 * Deliberately forgiving: a lock whose process is gone, or one older than the task's own time limit, is
 * ignored, and after CYCLE_WAIT_FOR_OTHERS_MIN it goes ahead anyway rather than skip the pass.
 */
function waitForTurn(bot: Bot): void {
  if (dryRun || !waitForOthers || !FLEET_LOCK) return;
  const giveUpAt = Date.now() + waitForOthers * 60_000;
  let said = false;
  while (Date.now() < giveUpAt && !existsSync(STOP_FILE)) {
    let holder = "";
    try {
      if (!existsSync(FLEET_LOCK)) break;
      const [name, pidText, since] = readFileSync(FLEET_LOCK, "utf8").split(/\s+/);
      const pid = Number(pidText);
      const fresh = Date.now() - Date.parse(since ?? "") < RUN_LIMIT_MS;
      if (!fresh || !alive(pid) || pid === process.pid) break;
      holder = name ?? "another bot";
    } catch {
      break; // an unreadable lock is not a reason to skip a pass
    }
    if (!said) {
      log(holder + " is mid-pass; waiting up to " + waitForOthers + " min for its turn to end");
      said = true;
    }
    pause(60_000);
  }
  try {
    writeFileSync(FLEET_LOCK, bot.name.replace(/\s+/g, "-") + " " + process.pid + " " + new Date().toISOString());
  } catch {
    /* the lock is a courtesy between bots, not a gate */
  }
}

function releaseTurn(): void {
  if (!FLEET_LOCK) return;
  try {
    if (existsSync(FLEET_LOCK) && readFileSync(FLEET_LOCK, "utf8").includes(" " + process.pid + " ")) unlinkSync(FLEET_LOCK);
  } catch {
    /* it ages out by itself */
  }
}

/** Runs one of this repository's commands as the bot, and waits for it. */
function run(bot: Bot, npmArgs: string[]): number {
  log(bot.name + "  npm " + npmArgs.join(" "));
  if (dryRun) return 0;
  keepAwake();
  // only a pass takes a turn: the executor and the redeem sweep start a handful of processes, and with the lock in their
  // hands the next agent would wait its full 45 minutes although the pass before it is over
  const isPass = npmArgs.includes("pass");
  if (isPass) waitForTurn(bot);
  // With several agents at work the session runs out of room and Windows fails the launch itself. Starting again a minute
  // later costs nothing; waiting for the next half-hourly run would cost the pass, and a launch that never happened leaves
  // no attempt behind to show what went wrong.
  const waits = [60_000, 120_000, 300_000, 600_000];
  for (let attempt = 1; ; attempt++) {
    // Not through npm: `npm run x` on Windows is cmd.exe -> npm.cmd -> node -> tsx -> node, five process creations before
    // ours runs, and 0xC0000142 kills one of them. direct() starts tsx itself: two fewer, and no shell at all.
    const [command, commandArgs] = direct(npmArgs);
    const before = new Set(passFolders(bot));
    const r = spawnSync(command, commandArgs, { cwd: ROOT, stdio: "inherit", windowsHide: true, env: { ...freshEnv(), ...(bot.id ? { SEER_AGENT: bot.id } : {}), CYCLE_UNTIL: String(until) }, timeout: RUN_LIMIT_MS });
    const code = r.status ?? 1;
    // Only a launch that never happened is started again here. A pass that made its folder ran, so its 0xC0000142 came
    // from a launch inside it: that of its executor, for one, after the AI has decided everything. Starting that pass
    // again would decide it all a second time while the first decisions still wait in the queue (and a relaunch from such
    // a run is refused as well), so it goes back to the cycle: the next half-hourly run starts in a fresh task and takes
    // it up like any other attempt (lookAfter).
    if (isPass && code === DID_NOT_START) {
      const made = passFolders(bot).filter((name) => !before.has(name));
      if (made.length) {
        releaseTurn();
        return made.some((name) => existsSync(path.join(bot.passes, name, "report.md"))) ? REFUSED_AFTER_REPORT : REFUSED_BEFORE_REPORT;
      }
    }
    if (code !== DID_NOT_START || attempt > waits.length || existsSync(STOP_FILE)) {
      if (isPass) releaseTurn();
      return code;
    }
    const wait = waits[attempt - 1];
    log(outcome(code) + "; starting again in " + wait / 60_000 + " minute(s) (attempt " + (attempt + 1) + " of " + (waits.length + 1) + ")");
    pause(wait);
  }
}

/**
 * Carries out what a cut-off pass queued, at unchanged prices only (queue.ts --unchanged-within). Returns how many of
 * its items were refused because their market had moved (those need the pass run again), the executor's exit code,
 * how many items were the pass's own, and what became of them, for the summary.
 *
 * Only what that pass itself queued: --queued-since its start, a fixed moment. An age limit worked out here, before
 * the executor ran, was outgrown by the pass's early decisions once a refused launch had been retried for minutes or
 * the trades ahead of them had taken their time, and those were filed stale at prices that had not moved. Counted
 * from the cycle's start it also sent what a pass that overran the previous cycle had queued after 21:00, beside this
 * pass's own decisions on the same markets. Anything queued before the pass began is filed stale, unsent. No age
 * limit beyond that (--max-age-min is a day, which a cycle never reaches): what goes out goes out only where prices
 * have not moved.
 */
function resume(bot: Bot, chain: number, decided: PassRecord): { moved: number; code: number; own: number; left: number; tally: string } {
  // told apart before the executor runs: the pass's own items, and anything older it will file stale
  const waiting = bot.queue.pending().filter((q) => Number(q.chain) === chain);
  const own = new Set(waiting.filter((q) => Date.parse(q.createdAt) >= decided.started.getTime()).map((q) => q.id));
  const older = new Set(waiting.filter((q) => !own.has(q.id)).map((q) => q.id));
  const since = new Date().toISOString();
  const code = run(bot, ["run", "queue", "--", "execute", "--yes", "--chain", String(chain), "--unchanged-within", String(tolerance), "--queued-since", decided.started.toISOString(), "--max-age-min", String(24 * 60), "--minutes", String(Math.max(5, Math.min(60, Math.floor((until - Date.now()) / 60_000) - 60)))]);
  if (dryRun) return { moved: 0, code, own: own.size, left: 0, tally: "" };
  // what the executor did not reach: it stops after 25 trades a run (queue.ts --max), and the rest wait
  const left = bot.queue.pending().filter((q) => own.has(q.id)).length;
  // What this executor filed, by status: "done" is not the only one (a trade that failed, one left unverified). Its
  // redeem sweep files redemptions here too, which nobody queued, so they are counted apart, as are older items.
  const ofOwn = new Map<string, number>();
  const ofOlder = new Map<string, number>();
  const redeemed = new Map<string, number>();
  for (const r of bot.queue.executed()) {
    if (Number(r.chain) !== chain || String(r.executedAt) < since) continue;
    const counts = r.kind === "redeem" ? redeemed : own.has(String(r.id)) ? ofOwn : older.has(String(r.id)) ? ofOlder : undefined;
    if (counts) counts.set(String(r.status), (counts.get(String(r.status)) ?? 0) + 1);
  }
  const list = (counts: Map<string, number>) => [...counts].map(([status, n]) => n + " " + status).join(", ");
  const tally = [list(ofOwn), ofOlder.size ? "queued before it began: " + list(ofOlder) : "", redeemed.size ? "redemptions: " + list(redeemed) : ""].filter(Boolean).join("; ");
  return { moved: ofOwn.get("repriced") ?? 0, code, own: own.size, left, tally };
}

/**
 * Marks a decision whose markets moved as set aside, in its result.json, before the pass runs again: from then on its
 * report is not the cycle's decision, even if the re-run never gets started (every launch refused, the run killed
 * while it waits for its turn), so the next run starts it again rather than calling the chain done.
 */
function markSetAside(p: PassRecord, why: string): void {
  if (dryRun) return;
  try {
    noteResult(p.dir, { setAsideAt: new Date().toISOString(), setAsideBecause: why });
  } catch {
    /* without the mark, a re-run that never starts leaves this report standing for the rest of the cycle */
  }
}

/**
 * Records, in its result.json, that a pass's runner is gone: a record that still has the runner's PID and no exitedAt
 * once that PID is dead. A runner killed mid-pass (a reboot, sleep, a model ending its own runner) never writes
 * exitedAt, so until now its PID was the only sign it had ended; once Windows gave that number to another process,
 * every run took the dead pass for a live one and did nothing, for up to six hours, decided trades waiting meanwhile.
 * Found dead once, it stays dead. It checks each PID again, and leaves a pass that is still going alone.
 */
function markRunnersGone(): void {
  if (dryRun) return;
  for (const bot of bots)
    for (const p of passesOf(bot.id, Date.now() - RUN_LIMIT_MS)) {
      if (!p.pid || p.exited || alive(p.pid) || !resultOf(p.dir)) continue;
      try {
        noteResult(p.dir, { runnerGoneAt: new Date().toISOString() });
        log(bot.name + "  " + path.basename(p.dir) + ": its runner (PID " + p.pid + ") is gone without finishing; recorded as ended");
      } catch {
        /* unrecorded, it is checked again on the next run */
      }
    }
}

// ---------------------------------------------------------------- what a person has to hear
const news: string[] = [];
const waitingFile = (bot: Bot) => path.join(bot.passes, "waiting.json");
const waitingOf = (bot: Bot): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(waitingFile(bot), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
};
/** Notes why a bot waits on a chain (undefined: it works again), and says it when it is not what the last run said: a run comes every half hour. */
function waits(bot: Bot, chain: number, no: NotNow | undefined): void {
  const before = waitingOf(bot);
  if (no && (dryRun || no.because === "later" || before[chain] !== no.say)) log((no.because === "later" ? "" : CHAIN_SHORT[chain as ChainId] + ": ") + no.say);
  // a node that is down for half an hour is no reason to say everything again afterwards
  if (dryRun || no?.because === "later" || before[chain] === no?.say) return;
  if (no?.news && !news.includes(no.say)) news.push(no.say);
  const now = { ...before, [chain]: no?.say };
  mkdirSync(bot.passes, { recursive: true });
  writeFileSync(waitingFile(bot), JSON.stringify(now, null, 2) + "\n");
}

/**
 * Chains that did not answer in this run. Every question to one waits a minute, and with four agents a run without a network
 * would go on for the better part of the half hour until the next one.
 */
const silent = new Set<number>();

/** Who waited for money when this run came to them. It may arrive while the others are at work, so they are asked once more before the run ends. */
const poor = new Set<string>();
/** an AI has been at work since they were asked */
let worked = false;

/** Takes markets that have settled off the list: the AI has nothing to decide there. What was won in them is collected all the same. */
async function endSettled(): Promise<void> {
  for (const chain of cycleChains()) {
    try {
      for (const text of await retireSettled(chain)) {
        log("MARKETS  " + text + ": no more trades there. " + whereItGoes());
        if (!readScope().some((e) => e.active)) news.push(text + ". The bot has no other market. To give it one: npm start");
      }
    } catch (e) {
      silent.add(chain);
      log(CHAIN_SHORT[chain] + " did not answer (" + (e as Error).message.split("\n")[0].slice(0, 160) + "). The next run tries again.");
    }
  }
}

/** The look of the day at the links of contests and the like (refreshGroups). */
async function lookAtGroups(): Promise<void> {
  const traded = () => readScope().some((e) => e.active);
  const before = traded();
  const said = await refreshGroups({ silent });
  for (const line of said) log("MARKETS  " + line);
  if (said.length && before && !traded()) news.push(said.at(-1) + " The bot has no other market. To give it one: npm start");
}

/** This round has looked for it already, and nobody has started the bot again since: what settles while it is stopped is not to wait for the next round. */
const lookedFor = (note: string) => existsSync(note) && (Date.parse(readFileSync(note, "utf8")) || 0) >= startedAgainAt();

/**
 * Cashes in what has settled, once a cycle, for a bot that has no pass there now (`tried`: a pass has done it already). It needs no decision. What
 * only the person can do, because they sign themselves or have to send the fee, and what did not work, they hear as often: nobody else tells them.
 */
async function collect(bot: Bot, chain: ChainId, start: Date, tried = false): Promise<void> {
  // the agents that ask first have one wallet together, the person's. Whether that was looked at says nothing of an agent's own, for whoever changes the mode
  const asks = botMode() === "approve", done = marker(bot, asks ? "yours" : tried ? "asked" : "collected", chain, start), { wallet } = who(bot.id);
  if (dryRun || silent.has(chain) || !wallet || lookedFor(done) || (asks ? bot !== bots[0] : !canSignFor(wallet))) return;
  try {
    let says: string | undefined;
    if (asks) says = await yoursToCollect(chain, wallet);
    else {
      const purse = await purseOf(chain, wallet, []);
      // a wallet that never sent anything holds nothing of its own
      if (!tried && purse.used && purse.gas && run(bot, ["run", "queue", "--", "redeem", "--yes", "--chain", String(chain)]) !== 0) return;
      says = await notCollected(chain, wallet, bot.name, "To do that, or to see why it does not work: npm run queue -- redeem --yes --chain " + chain + (bot.id ? " --agent " + bot.id : ""));
    }
    if (says) {
      log(says);
      news.unshift(says); // first, because Windows cuts a long text off at its end
    }
    mark(done);
  } catch {
    silent.add(chain); // the next run asks again
  }
}

// ---------------------------------------------------------------- one bot on one chain
function passAgain(bot: Bot, chain: number): number {
  worked = !dryRun;
  return run(bot, ["run", "pass", "--", "--chain", String(chain), "--execute"]);
}
const keyOf = (o: Pick<Owed, "bot" | "chain">, start: Date) => [o.bot.id, o.chain, start.getTime()].join(" ");
/** Whether a pass on this chain could still end before this run has to. Its executor needs time as well. */
const inTime = (chain: number) => dryRun || Date.now() + (passMinutes(scopeFor(chain).filter((e) => e.active).length) + 60) * 60_000 < until;
const NO_TIME = "not started, because this run could end before it: the next run goes on with it";

/** Does what is owed and returns what became of it, in a few words; undefined when there is nothing to say. */
async function lookAfter({ bot, chain, need, mine, decided, pending }: Owed, start: Date): Promise<string | undefined> {
  if (need === "nothing") return decided ? (pending.length ? "decided; " + pending.length + " trade(s) waiting for your approval" : "done") : "given up for this cycle";
  if (need === "send") {
    // it decided, then its executor was cut off: carry out what it queued, at the prices it decided at. Not when Windows ends this run
    // soon: a trade that is cut in the middle a second time has to be judged by a person
    if (!dryRun && until - Date.now() < 65 * 60_000) return NO_TIME;
    const { moved, code, own, left, tally } = resume(bot, chain, decided!);
    // One that says that something waits, or could not be read, has done its work when nothing of this pass is left in the queue
    const wentOn = [BLOCKED, NOT_NOW_ALL].includes(code) && !left;
    if (!moved && code !== 0 && !wentOn) {
      // The executor did not get through (its launch refused, another executor's lock, a stuck nonce, a refused
      // configuration, a crash): nothing says these went out, so they stay queued for the next run, and the record
      // is left as it is rather than marked as executed.
      return "the executor did not complete (" + outcome(code) + "); " + cyclePending(bot, chain, start).length + " queued trade(s) stay pending for a later run of this cycle" + UNLESS_NEXT_CYCLE;
    }
    if (!moved) {
      // a run executes at most 25 trades, so part of a long queue may still be waiting for the next run. Said in this
      // run's summary only: the record below is written once, and a later run that sends the rest leaves it as it is.
      const still = left ? "; " + left + " still pending (a run executes at most 25), for a later run of this cycle" + UNLESS_NEXT_CYCLE : "";
      if (decided!.status !== "finished" && !dryRun) {
        try {
          noteResult(decided!.dir, { status: "finished", exitedAt: new Date().toISOString(), note: "the pass ended after its report without sending its queue; cycle.ts sent " + (left ? "part of it" : "it") + " where prices had not moved" + (tally ? " (" + tally + ")" : "") });
        } catch {
          /* the record is a convenience; the trades are what mattered */
        }
      }
      return (!own ? "its decided pass had nothing left to send" : "took up " + (left ? own - left + " of " : "") + "the " + own + " item(s) a cut-off pass had queued, at unchanged prices") + (tally ? " (" + tally + ")" : "") + (wentOn ? "; " + outcome(code) : "") + still;
    }
    if (mine.length >= maxAttempts()) {
      if (existsSync(marker(bot, "gave-up", chain, start))) return undefined;
      mark(marker(bot, "gave-up", chain, start));
      return moved + " queued trade(s) not executed because their market moved, and no attempts left this cycle";
    }
    markSetAside(decided!, moved + " queued trade(s) met moved prices");
    dropPending(bot, chain, "the market moved since these were queued; the cycle re-runs the pass");
    const rerun = inTime(chain) ? outcome(passAgain(bot, chain), mine.length + 1 >= maxAttempts()) : NO_TIME;
    return moved + " queued trade(s) met moved prices, so the pass runs again (attempt " + (mine.length + 1) + "): " + rerun;
  }
  if (need === "give up") {
    mark(marker(bot, "gave-up", chain, start));
    // Nothing an undecided attempt queued is sent: a re-run would have dropped it, and here none follows (pass.ts
    // sends nothing for a pass without a report). Only what this cycle's attempts queued, though, by the folder
    // queue.ts recorded: a trade the human asked for in chat meanwhile is left for the human's click.
    const attempts = new Set(mine.map((p) => path.basename(p.dir)));
    const others = bot.queue.pending().filter((q) => Number(q.chain) === Number(chain) && !attempts.has(String(q.pass))).length;
    dropPending(bot, chain, "an undecided attempt of this cycle queued it, and the cycle gave up after attempt " + mine.length + "; not sent", (q) => attempts.has(String(q.pass)));
    return "GAVE UP after " + mine.length + " attempts this cycle without a decision that stands (" + mine.map((p) => p.status + (p.setAside ? " but set aside" : "")).join(", ") + ")" + (others ? "; " + others + " pending item(s) not queued by these attempts are left as they are" : "");
  }
  const no = await notNow(chain, who(bot.id));
  waits(bot, chain, no);
  if (no) {
    if (no.because === "money") poor.add(keyOf({ bot, chain }, start));
    if (no.because === "later") silent.add(chain);
    else if (no.because !== "stopped") await collect(bot, chain, start);
    return undefined;
  }
  if (!inTime(chain)) return NO_TIME;
  if (mine.length) dropPending(bot, chain, "attempt " + mine.length + " of this cycle " + (mine.at(-1)!.setAside ? "was set aside, because its markets had moved or the bot was changed" : "did not decide") + "; the cycle re-runs the pass");
  const code = passAgain(bot, chain);
  return (mine.length ? "re-run, attempt " + (mine.length + 1) : "ran") + ", " + outcome(code, mine.length + 1 >= maxAttempts());
}

// ---------------------------------------------------------------- one run at a time
// A cycle run cannot outlive its task's time limit, so an older lock is a leftover whose PID may belong to anything
const lockOf = (dir: string) => path.join(dir, "cycle.lock");
if (args.scheduled) {
  noteCameUp();
  process.once("exit", noteCameUp);
}
/** Before anything goes on by what the AI of a pass that was cut off may have changed. */
async function lookAfterCutOff(): Promise<void> {
  const says = dryRun ? undefined : await afterCutOff();
  if (says) log(says);
}
await lookAfterCutOff();
if (existsSync(STOP_FILE)) {
  tell(whyStopped() ?? "The bot is stopped. To start it again: npm start");
  process.exit(0);
}
const other = dryRun ? undefined : holdLock(lockOf(several.length ? recordsOf(undefined).passes : bots[0].passes), RUN_LIMIT_MS);
if (other) {
  tell("The bot is at work already, since " + when(new Date(other.since)) + ". To see what it does: npm run status");
  process.exit(0);
}

// Without its list of markets the bot can do nothing, and only a person can mend it. They hear of it once: a run comes every half hour.
const UNREADABLE = path.join(recordsOf(undefined).passes, "unreadable.txt");
try {
  readScope();
  if (!dryRun) rmSync(UNREADABLE, { force: true });
} catch (e) {
  const why = (e as Error).message, known = existsSync(UNREADABLE) && readFileSync(UNREADABLE, "utf8") === why;
  if (!known || !args.scheduled) log("MARKETS  " + why);
  if (!known && !dryRun) {
    mkdirSync(path.dirname(UNREADABLE), { recursive: true });
    writeFileSync(UNREADABLE, why);
    notify("Seer bot: something needs you", why);
  }
  process.exit(2);
}

// when npm start made agents of a folder that was one bot, that one may have been at work: what it has left waiting is not lost
const heir = !several.length || dryRun ? undefined : botMode() === "approve" ? several[0] : agentWith(process.env.LIQUIDITY_WALLET);
if (heir) takeWaiting(heir.id);
markRunnersGone();
const changed = dryRun ? undefined : whatChanged();
if (changed) {
  log(changed);
  notify("Seer bot: something needs you", changed); // now, and not at the end of this run: that can be hours away, and the AIs begin
}
const tried = new Set<string>();
const busy = new Set<Bot>();
let fresh = dryRun; // a dry run changes nothing, so it does not touch the list either
const saidAlready = new Set<string>();
const once = (line: string) => void (saidAlready.has(line) || (saidAlready.add(line), log(line)));
// An older version had its markets in .env. When nothing on the list can be traded there would be nothing to do, so they are put on it first.
if (!readScope().some((e) => e.active)) {
  if (!dryRun) await freshenScope({ say: once, groups: false });
  else if (!readScope().length && Object.keys(process.env).some((name) => /^PASS_MARKET_LIST(_\d+)?$/.test(name) && process.env[name]!.trim())) log("MARKETS  the markets are only in the old setting (.env). A real run puts them on the list first.");
}
// A network that does not answer is asked for minutes, and whoever types npm stop waits for the end of this run. Nothing is cut off by this: a pass
// and a trade are programs of their own, for which this one stands still.
setInterval(() => {
  if (!existsSync(STOP_FILE)) return;
  log(stoppedBy() + ": nothing more is started");
  end();
}, 1000).unref();
const stoppedBy = () => (whyStopped() ? "the bot has stopped itself (npm run status says why)" : "stopped by a person (npm stop)");
const settings = () => (existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : ""), settingsThen = settings();
for (;;) {
  await lookAfterCutOff();
  if (existsSync(STOP_FILE)) {
    log(stoppedBy() + ": nothing more is started");
    break;
  }
  // which agents trade, and whether they ask first, was settled when this run began
  if (settings() !== settingsThen) {
    log("the settings were changed: this run ends here, and the next one goes on with them within half an hour");
    // an AI can write into that file as well, so whoever owns the bot hears of it now and not half an hour later, but only once
    rereadEnv();
    const what = whatChanged();
    if (what) news.push(what);
    break;
  }
  const start = cycleStartAt();
  const next = allOwed(start).find((o) => !tried.has(keyOf(o, start)) && !busy.has(o.bot) && !(o.need === "pass" && silent.has(o.chain)) && (dryRun || o.need !== "nothing"));
  if (!next && worked && poor.size) {
    for (const who of poor) tried.delete(who);
    poor.clear();
    worked = false;
    continue;
  }
  // when nothing in any contest can be traded, looking again whether that has changed is all there is to do
  if (!next && (fresh || !groupsDue() || readScope().some((e) => e.active))) break;
  if (!fresh) {
    // only when there is something to do: this runs every half hour, and it asks Seer's sites and the chains
    fresh = true;
    await freshenScope({ say: once, groups: false });
    await endSettled();
    await lookAtGroups();
    continue;
  }
  if (!next) break;
  if (several.length && !dryRun && holdLock(lockOf(next.bot.passes), RUN_LIMIT_MS)) {
    busy.add(next.bot); // somebody runs this agent's cycle by hand
    continue;
  }
  tried.add(keyOf(next, start));
  const said = await lookAfter(next, start);
  if (said) log(next.bot.name + "  " + CHAIN_SHORT[next.chain] + "  " + cycleName(start) + ": " + said + (dryRun ? "  (dry run)" : ""));
}
if (!dryRun && !existsSync(STOP_FILE)) {
  // What was sent and not seen to its end: every pass and every executor asks about it first, but the next one may be a day away. Until then
  // a person would read of half a trade that is whole by now, or the limit for a day would count money that never left.
  for (const bot of bots) if (!busy.has(bot) && ![...tried].some((k) => k.startsWith((bot.id ?? "") + " ")) && somethingOpen(bot.id)) run(bot, ["run", "queue", "--", "check"]);
  // chains whose markets have all settled or were taken off the list: no pass goes there any more
  const looked = cycleChains(), start = cycleStartAt();
  for (const chain of new Set(readScope().map((e) => e.chain))) if (!looked.includes(chain)) for (const bot of bots) if (!busy.has(bot)) await collect(bot, chain, start);
  // in approve mode a pass says itself what there is to collect
  if (botMode() === "budget") for (const o of allOwed(start)) if (o.decided && o.need === "nothing" && !busy.has(o.bot)) await collect(o.bot, o.chain, start, o.decided.started.getTime() >= startedAgainAt());
}
end();
