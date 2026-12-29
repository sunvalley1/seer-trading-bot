/**
 * `npm run pass -- [--agent opus] [--chain 100] [--execute] [--timeout-min 60] [--prompt-only]`
 *
 * Runs one unattended trading pass of one agent on one chain: builds the prompt from PASS.md plus the facts of the moment
 * (pass-facts.ts), launches the AI's CLI with that prompt on stdin, and records everything in a folder of its own under
 * .passes/. The AI researches and queues its trades; it never sends one. With --execute, what happens next depends on
 * BOT_MODE (settings.ts):
 *   budget   the queue executor sends this pass's trades from the agent's wallet, within MAX_TRADE and MAX_DAILY
 *   approve  nothing is sent: you get a Windows notification, and `npm run approve` shows you each trade
 * Without --execute (the cloud's research job) the pass stops at the queue, and the next job takes it from there.
 *
 * Which CLI runs the AI: agents.ts, or `command` in agents/<id>/agent.json; for a folder that is one bot PASS_COMMAND in
 * .env. The prompt is written to stdin; a CLI that needs a file instead can use the placeholder {prompt_file}.
 *
 * The markets are those of markets.json on this chain (scope.ts); the queue refuses any other.
 *
 * Exits: 0 done; 75 it was not begun, for the reason it prints (no money yet, signed out, nothing answers: ready.ts), and
 * leaves no trace, so no cycle counts it as an attempt; 76 the bot was stopped meanwhile, by a person (`npm stop`) or because the
 * AI has changed something that only the person changes (changed.ts); 1 the AI did not get to its end, or wrote no report. Otherwise
 * the exit code of the executor (queue.ts): 3 a transaction of the wallet waits, 8 something could not be read or sent just now.
 *
 * This is the piece the scheduler calls (npm run cycle, scripts/schedule.ps1, or the GitHub workflow). It never signs.
 */
import "./env.js";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chainArg, parseArgs } from "./args.js";
import { afterAi, beforeAi } from "./changed.js";
import { endAfter, ended, hear, killTree } from "./child.js";
import { aiEnv, commandWith } from "./clis.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, parseChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { AGENT, freshEnvAfterAi, insidePass } from "./env.js";
import { direct } from "./launch.js";
import { holderOf } from "./lock.js";
import { expandModelPlaceholders, hasPlaceholders } from "./latest-model.js";
import { notify } from "./notify.js";
import { bankrollOf, factsText, gather, type PassFacts } from "./pass-facts.js";
import { PASSES, QUEUE, ROOT, STOP_FILE } from "./paths.js";
import { queueOf, SENDING_MS, unsent } from "./queue-file.js";
import { aiOf, notNow, who } from "./ready.js";
import { noteResult, passMinutes } from "./records.js";
import { toCollect } from "./redeem-sweep.js";
import { freshenScope, readScope, type ScopeEntry } from "./scope.js";
import { botMode } from "./settings.js";

const NOT_NOW = 75;
const STOPPED = 76;
const args = parseArgs(process.argv.slice(2));
if (insidePass() && !args["prompt-only"]) {
  console.error("This is a pass already, and it starts no other. Do what the prompt says and write the report.");
  process.exit(2);
}
const mode = botMode();
const agent = who();
const queue = queueOf(AGENT);

let active: ScopeEntry[];
try {
  // a cycle that starts this has looked after the list itself, and an AI in its pass never does
  if (!process.env.CYCLE_UNTIL && !insidePass()) await freshenScope({ say: (l) => console.log(l) });
  active = readScope().filter((e) => e.active);
} catch (e) {
  console.log("PASS     " + (e as Error).message); // the list is damaged
  process.exit(NOT_NOW);
}
const chains = [...new Set(active.map((e) => e.chain))];
const homeChain = parseChainId(undefined);
if (args.chain === undefined && chains.length > 1 && !chains.includes(homeChain)) {
  console.error("There are markets on several chains. Say which one: " + chains.map((c) => "--chain " + c + " for " + CHAIN_SHORT[c]).join(", ") + ".");
  process.exit(2);
}
const chainId = args.chain !== undefined || chains.includes(homeChain) || !chains.length ? chainArg(args) : chains[0];

// ------------------------------------------------------------------ everything that can fail, before anything is on record
// A pass that has made its folder is an attempt, and a cycle has three: one read that times out after that would cost one.
const client = getPublicClient(chainId);
// patient first: a laptop that just woke has DNS and the VPN still settling, and what follows gives up sooner
await withRetry(() => client.getChainId(), "chain " + chainId, 8).catch(() => {});
const no = await notNow(chainId, agent, { anyway: !!args["prompt-only"] });
if (no && !(args["prompt-only"] && no.because === "AI")) {
  console.log("PASS     " + no.say);
  process.exit(NOT_NOW);
}
// What became of a trade that the PC's going off has ended belongs to the facts, and to the record, before anybody decides anything
if (!args["prompt-only"]) await runNpm(["run", "queue", "--", "check"], 15);
let command = "";
let facts: PassFacts;
try {
  facts = await gather(chainId, agent);
} catch (e) {
  console.log("PASS     the facts of this pass could not be read (" + (e as Error).message.split("\n")[0] + "). The next run tries again.");
  process.exit(NOT_NOW);
  throw e;
}
if (!args["prompt-only"]) {
  try {
    const { cli } = await aiOf(agent);
    command = commandWith(agent.command!, cli);
    if (hasPlaceholders(command)) {
      // Codex itself knows best which models it is offered now; what it kept from an earlier run is the second choice
      const env = { ...aiEnv(), ...(agent.codexHome ? { CODEX_HOME: agent.codexHome } : {}) };
      const said = cli?.run ? await hear(cli.run + " debug models", { env }) : undefined;
      command = expandModelPlaceholders(command, env, said?.code === 0 ? said.out : undefined);
    }
  } catch (e) {
    console.log("PASS     " + agent.name + " waits: " + (e as Error).message);
    process.exit(NOT_NOW);
  }
}

// ------------------------------------------------------------------ its folder and its prompt
const started = Date.now();
const given = Number(args["timeout-min"]);
const minutes = given > 0 && Number.isFinite(given) ? given : passMinutes(facts.markets.reduce((n, m) => n + m.open, 0));
const stamp = new Date(started).toISOString().replace(/[:.]/g, "-") + "-chain" + chainId;
const dir = path.join(PASSES, stamp);
mkdirSync(dir, { recursive: true });
const reportPath = path.join(dir, "report.md");
const promptPath = path.join(dir, "prompt.md");
const outputPath = path.join(dir, "output.log");
const prompt = readFileSync(path.join(ROOT, "PASS.md"), "utf8") + factsText(facts, { root: ROOT, report: reportPath, minutes, now: new Date(started) });
writeFileSync(promptPath, prompt);

const bankroll = bankrollOf(facts);
const money = facts.cash ? "cash " + facts.cash.amount.toFixed(2) + "  bankroll " + bankroll.toFixed(2) + " " + facts.cash.symbol : "futarchy proposals only";
console.log("PASS     " + agent.name + " (" + mode + ")  wallet " + facts.wallet + "  " + CHAIN_SHORT[chainId] + "  " + money + "  " + facts.markets.reduce((n, m) => n + m.open, 0) + " market(s)");
console.log("         prompt  " + promptPath);
console.log("         report  " + reportPath);
if (args["prompt-only"]) {
  console.log("--prompt-only: not launching the model.");
  process.exit(0);
}

// Approve mode: what an earlier pass queued and you did not approve is replaced by this pass's fresh decisions, so you
// are never asked about a trade decided at prices from hours ago. Not while you are approving (the executor's lock).
if (mode === "approve" && !holderOf(path.join(QUEUE, "execute.lock"), SENDING_MS)) {
  const replaced = queue.settle((q) => (Number(q.chain) === Number(chainId) && q.pass && q.pass !== stamp ? unsent(q, "stale", "not approved before a newer pass (" + stamp + ") decided this market again") : undefined));
  if (replaced.length) console.log("PASS     " + replaced.length + " trade(s) from an earlier pass were still waiting for approval: replaced by this pass's decisions");
}

// ------------------------------------------------------------------ the AI
// It can write into every file of this folder, and the limits, the list of markets and the bot's own program are among them (changed.ts)
const before = args.execute ? await beforeAi(dir, agent.name) : undefined;
if (args.execute && !before) {
  console.log("PASS     " + agent.name + " does not begin: .env cannot be read now, or the records of the bot cannot be written. The next run tries again.");
  process.exit(NOT_NOW);
}
const cmdline = command.replace("{prompt_file}", '"' + promptPath + '"');
console.log("         running " + cmdline);
const record = { agent: agent.id, model: agent.name, mode, wallet: facts.wallet, chain: chainId, cash: facts.cash?.amount ?? 0, bankroll, startedAt: new Date(started).toISOString(), status: "running", pid: process.pid, command: cmdline, report: reportPath, output: outputPath };
// written now and added to at the end, so a launcher killed mid-run (scheduler stopped, machine rebooted) still leaves a
// record of what was started and when
noteResult(dir, record);
// The model's environment. Python in UTF-8: a helper script that prints "→" to a Windows console otherwise dies on
// cp1252, which ends a pass before its report. No private key: the model never signs, every
// `npm run` command it starts loads .env for itself, and whatever the model can see can end up in its transcript.
// (On Windows the bot key is not in the environment at all: botkey.ts keeps it encrypted outside this folder.)
const modelEnv: NodeJS.ProcessEnv = { ...aiEnv(), PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
delete modelEnv.CYCLE_UNTIL;
// The facts of the pass, for the queue (PASS_DIR marks what this pass queued) and for a runner that is a script.
Object.assign(modelEnv, { PASS_CHAIN: String(chainId), PASS_REPORT: reportPath, PASS_DIR: dir, PASS_CASH: bankroll.toFixed(6) });
const child = spawn(cmdline, { cwd: ROOT, shell: true, env: modelEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let output = "";
const onData = (d: Buffer) => {
  output += d.toString();
  process.stdout.write(d);
};
child.stdout.on("data", onData);
child.stderr.on("data", onData);
// a runner that never reads stdin may close it first; that is not an error
child.stdin.on("error", () => {});
child.stdin.write(prompt);
child.stdin.end();
let late = false;
const timer = setTimeout(() => {
  late = true;
  console.error("\nPASS     its " + minutes + " minutes are over: ending the model and everything it started.");
  killTree(child.pid);
}, minutes * 60_000);
let stopped = false;
const watch = setInterval(() => {
  if (stopped || !existsSync(STOP_FILE)) return;
  stopped = true;
  console.log("\nPASS     the bot was stopped (npm stop): ending the model.");
  killTree(child.pid);
}, 2_000);
const code = await ended(child);
clearTimeout(timer);
clearInterval(watch);
writeFileSync(outputPath, output);

// The report is the decision. A model that ended without writing it decided nothing, whatever its exit code says, and
// the cycle runs that pass again from scratch: sending what it queued first would trade the same markets twice in one
// cycle, once undecided and once decided.
const decided = existsSync(reportPath);
/**
 * What this pass ends with when its AI did not get to its end. The AI's own number is in the record. Here a small number says something
 * else: 75 and 76, and those of the executor. Windows's word that it could not start the AI is passed on, because the cycle asks for it.
 */
const FAILED = code === 3221225794 ? code : 1;
/**
 * An AI that turns the bot away at once has not used anything up, so it may be asked again for as long as the cycle lasts:
 * two agents share a Claude plan, and its limit can lift hours before the next cycle. Only within the first minutes. A pass
 * that fails after an hour's work cost that hour, whatever it prints at its end.
 */
function turnedAway(): "signed out" | "usage limit" | undefined {
  if (code === 0 || decided || stopped || Date.now() - started > 3 * 60_000) return undefined;
  const end = output.slice(-4000);
  if (/(usage|session|weekly|rate|5-hour|opus|request) limit|limit (is |was |has been )?reached|hit your .{0,30}limit|out of (extra )?usage|quota/i.test(end)) return "usage limit";
  if (/authenticat|OAuth|not (logged|signed) in|\blog ?in\b|unauthorized|\b401\b/i.test(end)) return "signed out";
  return undefined;
}
const away = turnedAway();
noteResult(dir, { finishedAt: new Date().toISOString(), status: stopped && !decided ? "stopped" : (away ?? (late && !decided ? "out of time" : code === 0 ? "finished" : "failed")), exitCode: code });
console.log("");
console.log("pass finished with exit code " + code + " after " + ((Date.now() - started) / 60_000).toFixed(1) + " min; output in " + outputPath);
const cliName = agent.command && /^\s*codex\b/.test(agent.command) ? "codex" : "claude";
if (away === "signed out") console.error("PASS     " + agent.name + " could not sign in. Run this once in a terminal, then it goes on by itself: " + (cliName === "codex" ? "codex login" : "claude auth login"));
if (away === "usage limit") console.error("PASS     the AI plan of " + agent.name + " has reached its usage limit. The next runs try again until it lifts.");

// The last word in result.json: this process is about to exit, executor included. Until it is written, a live PID
// means the pass is still running (npm run cycle waits for it); once it is, a reused PID means nothing.
const exit = (status: number): Promise<never> => {
  noteResult(dir, { exitedAt: new Date().toISOString() });
  process.exit(status);
};
/** `npm <args>` with its output shown; past `minutes` it is ended with everything it started, not just its shell. */
async function runNpm(npmArgs: string[], minutes: number): Promise<number | null> {
  const [command, commandArgs] = direct(npmArgs);
  const c = spawn(command, commandArgs, { cwd: ROOT, env: freshEnvAfterAi(), stdio: "inherit", windowsHide: true });
  const callOff = endAfter(c.pid, minutes * 60_000, () => console.error("\n" + npmArgs.slice(1, 4).join(" ") + " exceeded " + minutes + " minutes: ending it; what it did not reach stays queued for the cycle's next run."));
  const status = await ended(c);
  callOff();
  return status;
}

// First of all, also when a person has stopped the bot: when that one starts it again, what was decided here is sent
const edited = before && (await afterAi(dir, before));
if (edited) {
  console.error("PASS     " + edited);
  await exit(STOPPED);
}
if (stopped) {
  // What it had decided stays queued: started again within the same cycle, the bot sends it where prices have not moved. What
  // it had not decided is no decision, and the pass runs again.
  if (!decided) queue.settle((q) => (q.pass === stamp ? unsent(q, "stale", "the bot was stopped before this pass had decided") : undefined));
  await exit(STOPPED);
}
if (args.execute && (code !== 0 || !decided)) {
  // What becomes of the queue is the cycle's call (cycle.ts, runCycle). A pass that wrote its report counts as decided:
  // a later run of the same cycle sends what it queued where prices have not moved. One that did not is undecided: what
  // it queued is filed stale, and the pass runs again while the cycle has attempts left. A run of the next cycle sends
  // neither: its own pass's executor files them stale.
  console.log(
    (code === 3221225794
      ? "Windows would not start the model (0xC0000142), so it decided nothing"
      : late && !decided
        ? "The model was not done in time, so it decided nothing"
        : code !== 0
        ? "The model step failed"
        : "The model ended without writing its report, so it decided nothing") +
      ", and the queue is NOT executed this round. " +
      (decided
        ? "Its report is written, so a later run of this cycle sends what it queued where prices have not moved (a run of the next cycle files it as stale instead)."
        : away
          ? "This is not counted as an attempt."
          : "With no report, the cycle's next run files what it queued as stale, and runs the pass again while the cycle has attempts left."),
  );
  // cashing in a resolved market needs no decision from the model, so it happens anyway (budget mode; in approve mode
  // `npm run approve` offers it to your wallet)
  if (mode === "budget" && !away) await runNpm(["run", "queue", "--", "redeem", "--yes", "--chain", String(chainId)], 120);
  if (code === 0) noteResult(dir, { status: "undecided" });
  // an exit 0 with no report is not a pass that finished: the cycle has to see it as one that did not decide
  await exit(away ? NOT_NOW : FAILED);
}
if (args.execute && mode === "approve") {
  // Nothing is sent without you. Count what waits for your approval, and say so where you will see it.
  const waitingNow = queue.pending().filter((q) => Number(q.chain) === Number(chainId)).length;
  // nobody has to come for less than a cent: `npm run approve` offers it to whoever is there anyway
  const { found, missed } = await toCollect(client, chainId, facts.wallet), collect = found.filter((f) => !f.speck).length, unread = missed.find((m) => m.later)?.why;
  const parts = [waitingNow ? waitingNow + " trade" + (waitingNow === 1 ? "" : "s") + " waiting for your approval" : "", collect ? collect + " resolved market" + (collect === 1 ? "" : "s") + " to collect" : ""].filter(Boolean);
  console.log("");
  console.log("APPROVE  " + (parts.length ? parts.join(", ") + ". Run `npm run approve` (or the 'Approve Seer trades' shortcut on your desktop)." : "nothing waits for your approval: this pass decided no trade."));
  if (unread) console.log("         It could not be read everywhere whether you have something to collect (" + unread.slice(0, 200) + "). The next pass looks again.");
  if (parts.length) notify("Seer bot: " + parts.join(", "), "Open 'Approve Seer trades' on your desktop to see them and approve or decline each one.");
  await exit(0);
}
if (args.execute) {
  console.log("");
  console.log("EXECUTE  running this chain's queue (budget mode: the agent's own wallet signs, within MAX_TRADE and MAX_DAILY) ...");
  // This pass's own decisions only: anything queued before it started (a cut-off pass of an earlier cycle, a trade
  // queued for the human to send) is filed as stale rather than traded at prices nobody looked at, and nothing older
  // than the usual 150 minutes is traded either. The start is passed as a moment, not as an age worked out now: each
  // item is held to an age limit when its turn comes, so trading the first decisions aged the last ones past it.
  // It begins no trade after 45 minutes and is ended after two hours: a trade that is on its way then would be cut in half.
  const status = await runNpm(["run", "queue", "--", "execute", "--yes", "--chain", String(chainId), "--queued-since", new Date(started).toISOString(), "--max-age-min", "150", "--minutes", "45"], 120);
  // 0xC0000142: Windows refused the launch, so the executor never ran and nothing was sent. The exit code stays: cycle.ts
  // sees this pass's folder and does not start it again, and its next run takes the pass up like any other attempt.
  if (status === 3221225794)
    console.log(
      "EXECUTE  Windows would not start the executor (0xC0000142), so nothing was sent; what this pass queued stays queued, and a later run of this cycle sends it where prices have not moved (a run of the next cycle files it as stale instead).",
    );
  await exit(status ?? 1);
}
// without --execute (the cloud's research job): a model that ended without its report decided nothing, and says so
await exit(code === 0 && decided ? 0 : FAILED);
