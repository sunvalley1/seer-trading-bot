/**
 * `npm run cycle -- [--execute] [--dry-run]`
 *
 * One trading cycle for the bot in this folder (Windows; the cloud runs `npm run pass` from its workflow instead):
 * the pass on the folder's own chain (CHAIN_ID), or on each chain CYCLE_CHAINS names. Every day has two cycles,
 * starting 11:00 and 21:00 local (CYCLE_STARTS in .env overrides), and every cycle must happen: a pass lost to a
 * sleeping or rebooting laptop, a killed runner or a failed model step is redone within the same cycle, never left
 * for the next one. In approve mode a decided pass is the end of the cycle: its trades wait for `npm run approve`.
 *
 * The scheduled task starts this at the bot's slot and again every 30 minutes until the next cycle begins. A run
 * that finds the cycle complete, or a pass still going, does nothing and prints nothing. Otherwise, chain by chain:
 *   - the latest attempt of this cycle got as far as its report (the model decided, "no trade" included), its decision
 *     stands, and nothing it queued is left: done. The latest only: a later attempt exists because an earlier decision
 *     was set aside, so an earlier report never stands in for a re-run that did not decide. A decision is set aside,
 *     and marked so in its result.json, before the pass runs again because its markets moved: its report then does not
 *     stand in for a re-run that never started either (every launch refused, or the run killed while it waited).
 *   - it decided but its executor was cut off (the runner died after the report, as when a model killed its own
 *     runner on 18 September, the laptop slept mid-execution, or Windows refused to start the executor), and trades it
 *     queued are still pending: they are executed, but only where the market's prices have not moved since each was queued
 *     (CYCLE_PRICE_TOLERANCE, default 0.02 = two points on any outcome, set by the human on 19 September), and only
 *     that pass's own: anything queued before it began is filed stale. If any market has moved, those trades are
 *     not executed and the pass runs again, because its decision was made at the old prices.
 *   - otherwise, below 3 attempts this cycle (CYCLE_MAX_ATTEMPTS): what the failed attempt queued is dropped, since a
 *     re-run plans from scratch, and the pass runs again. A pass whose model ended without its report is such an
 *     attempt, whatever its exit code: pass.ts does not run its executor, so nothing it queued has gone out.
 *   - otherwise it gives up on that chain for this cycle and says so, and what this cycle's attempts queued is dropped
 *     unsent (queue.ts records the pass that queued each item; a trade queued from chat is left for the human's
 *     click): a model that fails three times in a row is failing for a reason (a usage limit, a sign-in) that
 *     retrying every half hour will not fix.
 * A launch Windows itself refuses (0xC0000142, the session out of room while five bots work) is not a failed pass:
 * nothing ran, so it is started again after 1, 2, 5 and 10 minutes rather than left for the next run. Only while the
 * pass has made no folder, though: one that did ran, and the refusal came from a launch inside it (on 5 November,
 * Fable's executor, after Fable had decided all 89 markets). Starting that pass again would decide every market a
 * second time while its first decisions still wait in the queue, so the next run takes it up like any other attempt
 * instead: what it decided is sent at unchanged prices, and one that never got to decide runs again while the cycle
 * has attempts left. All of this is done by a run of the same cycle: a pass that ends after its cycle's last run
 * leaves what it queued to the next cycle, whose own pass's executor files it stale, unsent.
 * Nothing runs twice at once: the task ignores a start while its previous run is going, this script holds a lock
 * with its PID, and it will not start while a pass of this folder is still alive (pass.ts records its PID and writes
 * exitedAt last, after its executor; a runner found dead without it is marked runnerGoneAt, so that a later process
 * given the same PID is not taken for it). While it does have work to do it holds off sleep (scripts/keep-awake.ps1),
 * because the laptop's idle timer cannot see that a headless pass is running.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./args.js";
import { botLabel, botMode } from "./settings.js";
import "dotenv/config";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASSES = path.join(ROOT, ".passes");
const PENDING = path.join(ROOT, ".queue", "pending.jsonl");
const EXECUTED = path.join(ROOT, ".queue", "executed.jsonl");
const LOCK = path.join(PASSES, "cycle.lock");
// Several bots on one machine can take turns through one shared lock file (CYCLE_FLEET_LOCK, a path every bot's
// .env names): passes that run side by side exhaust what one Windows session can start. A single bot needs none.
const FLEET_LOCK = process.env.CYCLE_FLEET_LOCK?.trim() || "";
const args = parseArgs(process.argv.slice(2));
const execute = !!args.execute;
const dryRun = !!args["dry-run"] || !execute;
const maxAttempts = Number(process.env.CYCLE_MAX_ATTEMPTS ?? 3);
const tolerance = Number(process.env.CYCLE_PRICE_TOLERANCE ?? 0.02);
const waitForOthers = Number(process.env.CYCLE_WAIT_FOR_OTHERS_MIN ?? 45);
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const homeChain = Number(process.env.CHAIN_ID ?? 100);
// How long one run may last: the scheduled task's own ExecutionTimeLimit (scripts/schedule.ps1), six hours
// since 4 November 2026, when a scope of 89 markets made a pass outgrow the three hours it had before. A record,
// lock or child older than this is a leftover, whatever its PID says now.
const RUN_LIMIT_MS = 6 * 3600_000;
const now = new Date();
const stamp = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- which cycle is this
const starts = String(process.env.CYCLE_STARTS ?? "11:00,21:00")
  .split(",")
  .map((s) => s.trim().match(/^(\d{1,2}):(\d{2})$/))
  .filter((m): m is RegExpMatchArray => !!m)
  .map((m) => Number(m[1]) * 60 + Number(m[2]));
const candidates: Date[] = [];
for (const dayOffset of [0, -1]) {
  for (const minutes of starts) {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    if (d <= now) candidates.push(d);
  }
}
const cycleStart = new Date(Math.max(...candidates.map((d) => d.getTime())));
const cycleName = (cycleStart.getHours() < 16 ? "morning" : "night") + " cycle of " + cycleStart.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) + " (from " + cycleStart.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + ")";

// ---------------------------------------------------------------- what already happened in it
interface PassRecord { dir: string; chain: number; started: Date; status: string; pid?: number; exited: boolean; report: boolean; setAside: boolean }
/** A pass's folder under .passes, named for the moment pass.ts started: it is made before anything is launched. */
const PASS_FOLDER = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-chain(\d+))?$/;
const passFolders = () => (existsSync(PASSES) ? readdirSync(PASSES).filter((name) => PASS_FOLDER.test(name)) : []);
const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
function passes(): PassRecord[] {
  if (!existsSync(PASSES)) return [];
  const out: PassRecord[] = [];
  for (const name of readdirSync(PASSES)) {
    const m = name.match(PASS_FOLDER);
    if (!m) continue;
    const started = new Date(m[1] + "T" + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5] + "Z");
    const dir = path.join(PASSES, name);
    // a --prompt-only run writes its prompt and stops before result.json; it was never an attempt
    if (!existsSync(path.join(dir, "result.json")) && existsSync(path.join(dir, "prompt.md"))) continue;
    let status = "no result";
    let pid: number | undefined;
    let exited = false;
    let setAside = false;
    try {
      const r = JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8"));
      status = String(r.status ?? "?");
      pid = typeof r.pid === "number" ? r.pid : undefined;
      // exitedAt is the runner's own last word; runnerGoneAt is cycle.ts's, for a runner it found dead (markRunnersGone)
      exited = !!r.exitedAt || !!r.runnerGoneAt;
      setAside = !!r.setAsideAt;
    } catch {
      /* a pass that died before writing its result is an attempt that failed */
    }
    out.push({ dir, chain: m[6] ? Number(m[6]) : homeChain, started, status, pid, exited, report: existsSync(path.join(dir, "report.md")), setAside });
  }
  return out.sort((a, b) => a.started.getTime() - b.started.getTime());
}
// Alive until pass.ts writes exitedAt, which it does last, after its executor: "finished" alone only means the
// model is done, and the executor may still be trading. Or until cycle.ts has found its runner dead (runnerGoneAt).
const running = (p: PassRecord) => {
  const age = now.getTime() - p.started.getTime();
  if (p.exited || age > RUN_LIMIT_MS) return false;
  if (p.pid) return alive(p.pid);
  // no PID recorded: a pass from before 19 September, which may be executing after marking itself finished
  return p.status !== "no result" && age < 150 * 60_000;
};

/** `pass` is the folder name of the pass that queued the item (queue.ts reads it from PASS_DIR); none from chat. */
interface QueueItem { id: string; createdAt: string; chain: number; pass?: string; [k: string]: unknown }
const readQueue = (): QueueItem[] => (existsSync(PENDING) ? readFileSync(PENDING, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const cyclePending = (chain: number) => readQueue().filter((q) => Number(q.chain) === chain && Date.parse(q.createdAt) >= cycleStart.getTime());

/**
 * Files a chain's pending items away unexecuted, as stale: all of them before a re-run, which plans from scratch, or
 * only those `only` picks.
 */
function dropPending(chain: number, why: string, only?: (q: QueueItem) => boolean) {
  const items = readQueue();
  const drop = items.filter((q) => Number(q.chain) === chain && (!only || only(q)));
  if (!drop.length) return;
  if (!dryRun) {
    const keep = items.filter((q) => !drop.includes(q));
    writeFileSync(PENDING, keep.map((q) => JSON.stringify(q)).join("\n") + (keep.length ? "\n" : ""));
    for (const q of drop) appendFileSync(EXECUTED, JSON.stringify({ ...q, executedAt: new Date().toISOString(), status: "stale", reason: why }) + "\n");
  }
  console.log("CYCLE    dropped " + drop.length + " pending item(s) on chain " + chain + ": " + why);
}

let holdingAwake = false;

/**
 * Asks Windows not to sleep while this cycle works. A pass takes no input, so the idle timer sleeps the laptop under
 * it: on 21 September it slept at 21:48 and killed two passes mid-run, and a killed pass costs the model's usage as
 * well as the pass. The helper holds the request only until this process exits, so an idle bot never keeps the
 * machine up, and -WakeToRun on the task covers the slots the machine is already asleep for.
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
    helper.unref();
    // logged because it is otherwise invisible: on 25 September the laptop slept at 16:02 under a pass and no helper
    // was running, and there was no way to tell a failed spawn from a sleep no request can stop (a closed lid)
    console.log("CYCLE    " + stamp() + "  holding off idle sleep while this cycle works (helper " + helper.pid + ")");
  } catch (e) {
    console.log("CYCLE    " + stamp() + "  could not hold off sleep: " + (e as Error).message);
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

const sleepFor = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Only a run of this cycle sends what a pass of this cycle queued: one of the next cycle leaves it to its own pass,
 * whose executor files it stale. Said wherever a summary promises a later run will send something, because a pass
 * can end after its cycle's last run (a late re-run, a long wait for its turn) and nothing then sends it.
 */
const UNLESS_NEXT_CYCLE = " (a run of the next cycle files it as stale instead)";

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
        : "exit " + code;

/**
 * Waits for whichever bot is mid-pass, then claims the turn. Five bots working at once exhausts what one Windows
 * session can start: on 24 September Opus and Astra each had all three launches refused with 0xC0000142 while Fable
 * and Sol were mid-pass, which is a lost pass for a reason that has nothing to do with either model. Taking turns
 * costs an hour of wall clock inside a ten-hour cycle and buys back the whole pass.
 *
 * Deliberately forgiving: a lock whose process is gone, or one older than the task's own time limit, is
 * ignored, and after CYCLE_WAIT_FOR_OTHERS_MIN it goes ahead anyway rather than skip the pass.
 */
function waitForTurn(): void {
  if (dryRun || !waitForOthers || !FLEET_LOCK) return;
  const until = Date.now() + waitForOthers * 60_000;
  let said = false;
  while (Date.now() < until) {
    let holder = "";
    try {
      if (!existsSync(FLEET_LOCK)) break;
      const [bot, pidText, since] = readFileSync(FLEET_LOCK, "utf8").split(/\s+/);
      const pid = Number(pidText);
      const fresh = Date.now() - Date.parse(since ?? "") < RUN_LIMIT_MS;
      if (!fresh || !alive(pid) || pid === process.pid) break;
      holder = bot ?? "another bot";
    } catch {
      break; // an unreadable lock is not a reason to skip a pass
    }
    if (!said) {
      console.log("CYCLE    " + stamp() + "  " + holder + " is mid-pass; waiting up to " + waitForOthers + " min for its turn to end");
      said = true;
    }
    sleepFor(60_000);
  }
  try {
    writeFileSync(FLEET_LOCK, botLabel().replace(/\s+/g, "-") + " " + process.pid + " " + new Date().toISOString());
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

/** Which script `npm run <x>` would have started, for the shell-free retry: the package scripts are all `tsx src/<x>.ts`. */
const scriptFor = (npmArgs: string[]) => (npmArgs[1] === "queue" ? "queue" : npmArgs[1] === "pass" ? "pass" : npmArgs[1]) + ".ts";

function run(npmArgs: string[]): number {
  console.log("CYCLE    " + stamp() + "  npm " + npmArgs.join(" "));
  if (dryRun) return 0;
  keepAwake();
  // only a pass takes a turn: the executor and the redeem sweep start a handful of processes, but they kept the lock
  // for the rest of the cycle, which is why Opus waited its full 45 minutes on 24 September after Astra had finished
  const isPass = npmArgs.includes("pass");
  if (isPass) waitForTurn();
  // With five bots at work the session runs out of room and Windows fails the launch itself, which cost Sol both of
  // its chains on 22 September. Starting again a minute later costs nothing; waiting for the next half-hourly run
  // would cost the pass, and a launch that never happened leaves no attempt behind to show what went wrong.
  const waits = [60_000, 120_000, 300_000, 600_000];
  for (let attempt = 1; ; attempt++) {
    // `npm run x` on Windows is cmd.exe -> npm.cmd -> node -> tsx -> node: five process creations before ours runs, and
    // 0xC0000142 kills one of them. From the second try, start tsx directly instead - two fewer, and no shell at all.
    const direct = attempt > 1 && npmArgs[0] === "run" && npmArgs.includes("--");
    const before = new Set(passFolders());
    const r = direct
      ? spawnSync(process.execPath, [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), path.join(ROOT, "src", scriptFor(npmArgs)), ...npmArgs.slice(npmArgs.indexOf("--") + 1)], { cwd: ROOT, stdio: "inherit", env: process.env, timeout: RUN_LIMIT_MS })
      : spawnSync(npmCmd, npmArgs, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32", env: process.env, timeout: RUN_LIMIT_MS });
    const code = r.status ?? 1;
    // Only a launch that never happened is started again here. A pass that made its folder ran, so its 0xC0000142 came
    // from a launch inside it: on 5 November Fable's executor, after Fable had decided all 89 markets. Starting that
    // pass again would decide them a second time while the first decisions still wait in the queue (and no relaunch
    // from such a run ever got through: a dozen of them since 22 September, every relaunch refused), so it goes back to
    // the cycle: the next half-hourly run starts in a fresh task and takes it up like any other attempt (runCycle).
    if (isPass && code === DID_NOT_START) {
      const made = passFolders().filter((name) => !before.has(name));
      if (made.length) {
        releaseTurn();
        return made.some((name) => existsSync(path.join(PASSES, name, "report.md"))) ? REFUSED_AFTER_REPORT : REFUSED_BEFORE_REPORT;
      }
    }
    if (code !== DID_NOT_START || attempt > waits.length) {
      if (isPass) releaseTurn();
      return code;
    }
    const wait = waits[attempt - 1];
    console.log("CYCLE    " + stamp() + "  " + outcome(code) + "; starting again in " + wait / 60_000 + " minute(s) (attempt " + (attempt + 1) + " of " + (waits.length + 1) + (attempt === 1 ? ", this time without npm" : "") + ")");
    sleepFor(wait);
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
function resume(chain: number, decided: PassRecord): { moved: number; code: number; own: number; left: number; tally: string } {
  // told apart before the executor runs: the pass's own items, and anything older it will file stale
  const waiting = readQueue().filter((q) => Number(q.chain) === chain);
  const own = new Set(waiting.filter((q) => Date.parse(q.createdAt) >= decided.started.getTime()).map((q) => q.id));
  const older = new Set(waiting.filter((q) => !own.has(q.id)).map((q) => q.id));
  const since = new Date().toISOString();
  const code = run(["run", "queue", "--", "execute", "--yes", "--chain", String(chain), "--unchanged-within", String(tolerance), "--queued-since", decided.started.toISOString(), "--max-age-min", String(24 * 60)]);
  if (dryRun) return { moved: 0, code, own: own.size, left: 0, tally: "" };
  // what the executor did not reach: it stops after 25 trades a run (queue.ts --max), and the rest wait
  const left = readQueue().filter((q) => own.has(q.id)).length;
  if (!existsSync(EXECUTED)) return { moved: 0, code, own: own.size, left, tally: "" };
  // What this executor filed, by status: "done" is not the only one (a trade that failed, one left unverified). Its
  // redeem sweep files redemptions here too, which nobody queued, so they are counted apart, as are older items.
  const ofOwn = new Map<string, number>();
  const ofOlder = new Map<string, number>();
  const redeemed = new Map<string, number>();
  for (const line of readFileSync(EXECUTED, "utf8").split(/\r?\n/)) {
    if (!line.includes('"executedAt"')) continue;
    try {
      const r = JSON.parse(line) as { id?: string; kind?: string; chain?: number; status?: string; executedAt?: string };
      if (Number(r.chain) !== chain || String(r.executedAt) < since) continue;
      const counts = r.kind === "redeem" ? redeemed : own.has(String(r.id)) ? ofOwn : older.has(String(r.id)) ? ofOlder : undefined;
      if (counts) counts.set(String(r.status), (counts.get(String(r.status)) ?? 0) + 1);
    } catch {
      /* a line cut short by a crash is skipped */
    }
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
    const f = path.join(p.dir, "result.json");
    const r = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
    writeFileSync(f, JSON.stringify({ ...r, setAsideAt: new Date().toISOString(), setAsideBecause: why }, null, 2));
  } catch {
    /* without the mark, a re-run that never starts leaves this report standing for the rest of the cycle */
  }
}

/**
 * Records, in its result.json, that a pass's runner is gone: a record that still has the runner's PID and no exitedAt
 * once that PID is dead. A runner killed mid-pass (a reboot, sleep, a model ending its own runner) never writes
 * exitedAt, so until now its PID was the only sign it had ended; once Windows gave that number to another process,
 * every run took the dead pass for a live one and did nothing, for up to six hours, decided trades waiting meanwhile.
 * Found dead once, it stays dead. Called only when no pass of this folder is running, and it checks each PID again.
 */
function markRunnersGone(): void {
  if (dryRun) return;
  for (const p of passes()) {
    if (!p.pid || p.exited || now.getTime() - p.started.getTime() > RUN_LIMIT_MS || alive(p.pid)) continue;
    try {
      const f = path.join(p.dir, "result.json");
      writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), runnerGoneAt: new Date().toISOString() }, null, 2));
      console.log("CYCLE    " + stamp() + "  " + path.basename(p.dir) + ": its runner (PID " + p.pid + ") is gone without finishing; recorded as ended");
    } catch {
      /* unrecorded, it is checked again on the next run */
    }
  }
}

function passAgain(chain: number): number {
  return run(["run", "pass", "--", ...(chain === homeChain ? [] : ["--chain", String(chain)]), "--execute"]);
}

/** Records that a chain was given up on this cycle, and says whether that is news (so it is logged once). */
function firstGiveUp(chain: number): boolean {
  const marker = path.join(PASSES, "gave-up-" + cycleStart.toISOString().replace(/[:.]/g, "-") + "-chain" + chain);
  if (existsSync(marker)) return false;
  if (!dryRun) writeFileSync(marker, new Date().toISOString());
  return true;
}

/**
 * The chains this cycle runs a pass on, in order: the folder's own chain (CHAIN_ID), then every other chain it has a
 * scope list for (PASS_MARKET_LIST_<n>). CYCLE_CHAINS in .env names them instead, e.g. "100": from 4 November 2026
 * the bots run only their Gnosis pass, because every Optimism market they had in scope was resolved and redeemed,
 * and a pass over those was an hour of model time deciding nothing before the pass that mattered.
 */
function cycleChains(): number[] {
  const named = String(process.env.CYCLE_CHAINS ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((c) => Number.isInteger(c) && c > 0);
  if (named.length) return [...new Set(named)];
  return [homeChain, ...Object.keys(process.env).map((k) => k.match(/^PASS_MARKET_LIST_(\d+)$/)?.[1]).filter((c): c is string => !!c).map(Number).filter((c) => c !== homeChain && (process.env["PASS_MARKET_LIST_" + c] ?? "").trim())];
}

function runCycle() {
  const chains = cycleChains();
  const summary: string[] = [];
  let acted = false;
  for (const chain of chains) {
    const mine = passes().filter((p) => p.chain === chain && p.started >= cycleStart);
    // The latest attempt, if its model got as far as its report and that decision stands: its decisions are made,
    // whatever became of its runner. Only the latest, because a later attempt exists only when an earlier decision was
    // set aside (its markets moved): taking the last attempt that has a report called the chain done after a re-run
    // that never decided, and sent that re-run's queue under the earlier report. And not one set aside, whose re-run
    // was never started: its report called the chain done with the moved markets never decided again.
    const latest = mine[mine.length - 1];
    const decided = latest?.report && !latest.setAside ? latest : undefined;
    const pending = cyclePending(chain);
    if (decided && !pending.length) {
      summary.push("chain " + chain + ": done");
      continue;
    }
    if (decided && botMode() === "approve") {
      // nothing is sent without the human: what the pass queued waits for `npm run approve`, and the cycle is done
      summary.push("chain " + chain + ": decided; " + pending.length + " trade(s) waiting for your approval");
      continue;
    }
    if (decided) {
      // it decided, then its executor was cut off: carry out what it queued, at the prices it decided at
      acted = true;
      const { moved, code, own, left, tally } = resume(chain, decided);
      if (!moved && code !== 0) {
        // The executor did not get through (its launch refused, another executor's lock, a stuck nonce, a refused
        // configuration, a crash): nothing says these went out, so they stay queued for the next run, and the record
        // is left as it is rather than marked as executed.
        summary.push("chain " + chain + ": the executor did not complete (" + outcome(code) + "); " + cyclePending(chain).length + " queued trade(s) stay pending for a later run of this cycle" + UNLESS_NEXT_CYCLE);
        continue;
      }
      if (!moved) {
        // a run executes at most 25 trades, so part of a long queue may still be waiting for the next run. Said in this
        // run's summary only: the record below is written once, and a later run that sends the rest leaves it as it is.
        const still = left ? "; " + left + " still pending (a run executes at most 25), for a later run of this cycle" + UNLESS_NEXT_CYCLE : "";
        if (decided.status !== "finished" && !dryRun) {
          try {
            const f = path.join(decided.dir, "result.json");
            const r = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
            writeFileSync(f, JSON.stringify({ ...r, status: "finished", exitedAt: new Date().toISOString(), note: "the pass ended after its report without sending its queue; cycle.ts sent " + (left ? "part of it" : "it") + " where prices had not moved" + (tally ? " (" + tally + ")" : "") }, null, 2));
          } catch {
            /* the record is a convenience; the trades are what mattered */
          }
        }
        summary.push(
          "chain " + chain + ": " +
            (!own ? "its decided pass had nothing left to send" : left ? "carried out " + (own - left) + " of the " + own + " item(s) a cut-off pass had queued, at unchanged prices" : "executed the " + own + " item(s) a cut-off pass had queued, at unchanged prices") +
            (tally ? " (" + tally + ")" : "") +
            still,
        );
        continue;
      }
      if (mine.length >= maxAttempts) {
        if (firstGiveUp(chain)) summary.push("chain " + chain + ": " + moved + " queued trade(s) not executed because their market moved, and no attempts left this cycle");
        else acted = false;
        continue;
      }
      markSetAside(decided, moved + " queued trade(s) met moved prices");
      dropPending(chain, "the market moved since these were queued; the cycle re-runs the pass");
      const rerun = passAgain(chain);
      summary.push("chain " + chain + ": " + moved + " queued trade(s) met moved prices, so the pass ran again (attempt " + (mine.length + 1) + "), " + outcome(rerun, mine.length + 1 >= maxAttempts));
      continue;
    }
    if (mine.length >= maxAttempts) {
      if (firstGiveUp(chain)) {
        acted = true;
        // Nothing an undecided attempt queued is sent: a re-run would have dropped it, and here none follows (pass.ts
        // sends nothing for a pass without a report). Only what this cycle's attempts queued, though, by the folder
        // queue.ts recorded: a trade the human asked for in chat meanwhile is left for the human's click.
        const attempts = new Set(mine.map((p) => path.basename(p.dir)));
        const others = readQueue().filter((q) => Number(q.chain) === chain && !attempts.has(String(q.pass))).length;
        dropPending(chain, "an undecided attempt of this cycle queued it, and the cycle gave up after attempt " + mine.length + "; not sent", (q) => attempts.has(String(q.pass)));
        summary.push(
          "chain " + chain + ": GAVE UP after " + mine.length + " attempts this cycle without a decision that stands (" + mine.map((p) => p.status + (p.setAside ? " but set aside" : "")).join(", ") + ")" +
            (others ? "; " + others + " pending item(s) not queued by these attempts are left as they are" : ""),
        );
      }
      continue;
    }
    acted = true;
    if (mine.length) dropPending(chain, "attempt " + mine.length + " of this cycle " + (latest.setAside ? "was set aside, its markets having moved" : "did not decide") + "; the cycle re-runs the pass");
    const code = passAgain(chain);
    summary.push("chain " + chain + ": " + (mine.length ? "re-run, attempt " + (mine.length + 1) : "ran") + ", " + outcome(code, mine.length + 1 >= maxAttempts));
  }
  if (acted || dryRun) console.log("CYCLE    " + stamp() + "  " + botLabel() + " " + cycleName + ": " + summary.join("; ") + (dryRun ? "  (dry run)" : ""));
}

// ---------------------------------------------------------------- one run at a time
if (existsSync(LOCK)) {
  const [pidText, since] = readFileSync(LOCK, "utf8").split(/\s+/);
  const held = Number(pidText);
  // a cycle run cannot outlive its task's time limit, so an older lock is a leftover whose PID may belong to anything
  const recent = now.getTime() - Date.parse(since ?? "") < RUN_LIMIT_MS;
  if (recent && alive(held) && held !== process.pid) process.exit(0);
}
if (!dryRun) writeFileSync(LOCK, process.pid + " " + new Date().toISOString());
try {
  // a pass still going, or a cycle already complete, is the usual case every 30 minutes: say nothing then
  const live = passes().filter(running);
  if (!live.length) {
    markRunnersGone();
    runCycle();
  } else if (dryRun) console.log("CYCLE    " + stamp() + "  a pass is still running (" + path.basename(live[0].dir) + "); nothing to do  (dry run)");
} finally {
  try {
    if (!dryRun && existsSync(LOCK) && readFileSync(LOCK, "utf8").startsWith(String(process.pid))) unlinkSync(LOCK);
  } catch {
    /* a stale lock is harmless: the next run sees its PID is gone */
  }
}
