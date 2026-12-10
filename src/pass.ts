/**
 * `npm run pass -- [--chain 100] [--execute] [--markets "<regex>"] [--timeout-min 45] [--prompt-only]`
 *
 * Runs one unattended trading pass: builds the pass prompt from PASS.md plus the facts of the moment (wallet, mode,
 * bankroll, limits, markets in scope, report path), launches the AI's CLI with that prompt on stdin, and records
 * everything under .passes/<timestamp>/. The AI researches and queues its trades; it never sends one. With --execute,
 * what happens next depends on BOT_MODE (settings.ts):
 *   budget   the queue executor sends this pass's trades from the bot wallet, within MAX_TRADE and MAX_DAILY
 *   approve  nothing is sent: you get a Windows notification, and `npm run approve` shows you each trade
 * Without --execute (the cloud's research job) the pass stops at the queue, and the next job takes it from there.
 *
 * Which CLI runs the AI comes from PASS_COMMAND in .env (`npm run setup` writes it), for example
 *   PASS_COMMAND=claude -p --allowedTools Bash,Read,Grep,Glob,WebFetch,WebSearch,Write
 *   PASS_COMMAND=codex exec --full-auto
 * The prompt is written to stdin; a CLI that needs a file instead can use the placeholder {prompt_file}.
 *
 * One pass covers one chain: the folder's own (CHAIN_ID, Gnosis by default) unless --chain names another. The markets
 * it may trade are PASS_MARKET_LIST (PASS_MARKET_LIST_<chain> for another chain); the queue refuses any other.
 *
 * This is the piece the scheduler calls (npm run cycle, scripts/schedule.ps1, or the GitHub workflow). It never signs.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatUnits, getAddress, isAddress, type Address } from "viem";
import { parseArgs } from "./args.js";
import { getPublicClient } from "./clients.js";
import { CHAINS, parseChainId, SEER_ADDRESSES } from "./config.js";
import { erc20FullAbi, withRetry } from "./dex.js";
import { marketFactoryAbi } from "./abis.js";
import { readMarket } from "./market-view.js";
import { direct } from "./launch.js";
import { findRedeemable } from "./redeem-sweep.js";
import { fetchSeerMarket, parseMarketRef } from "./seer-api.js";
import { botLabel, botMode, limits } from "./settings.js";
import "dotenv/config";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
const model = botLabel();
const mode = botMode();
const { bankrollMax, maxTrade, maxDaily } = limits();
const wallet = process.env.LIQUIDITY_WALLET;
const passCommand = process.env.PASS_COMMAND;
const homeChain = parseChainId(process.env.CHAIN_ID);
const chainId = parseChainId((args.chain as string | undefined) ?? process.env.CHAIN_ID);
const home = Number(chainId) === Number(homeChain);
const scopeRaw = process.env["PASS_MARKET_LIST_" + chainId] ?? (home ? process.env.PASS_MARKET_LIST : undefined);
const scopeKey = process.env["PASS_MARKET_LIST_" + chainId] !== undefined ? "PASS_MARKET_LIST_" + chainId : "PASS_MARKET_LIST";
const scopeEntries = (scopeRaw ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
const markets = String(args.markets ?? process.env["PASS_MARKETS_" + chainId] ?? (home ? process.env.PASS_MARKETS : undefined) ?? "");
if (!scopeEntries.length && !markets.trim()) {
  console.log("PASS     no markets to trade on chain " + chainId + ": PASS_MARKET_LIST" + (home ? "" : "_" + chainId) + " is empty. `npm run setup` sets it.");
  process.exit(home ? 2 : 0);
}
// a research pass over a few markets takes 10-30 minutes; PASS_TIMEOUT_MIN sets the limit
const timeoutMin = Number(args["timeout-min"] ?? process.env.PASS_TIMEOUT_MIN ?? 60);

if (!wallet || !isAddress(wallet, { strict: false })) {
  console.error("LIQUIDITY_WALLET is not set in .env: which wallet does this bot trade? Run `npm run setup`.");
  process.exit(2);
}
if (!passCommand && !args["prompt-only"]) {
  console.error("PASS_COMMAND is not set in .env: the command that runs the AI, e.g.");
  console.error("  PASS_COMMAND=claude -p --allowedTools Bash,Read,Grep,Glob,WebFetch,WebSearch,Write");
  console.error("  PASS_COMMAND=codex exec --full-auto");
  process.exit(2);
}

// The list may hold app.seer.pm links, as a GitHub variable typed by hand does: each becomes its market's address,
// and the addresses are what the AI's `queue add` is checked against (it inherits this environment).
const scope: string[] = [];
const wrong: string[] = [];
for (const entry of scopeEntries) {
  const ref = parseMarketRef(entry);
  if (ref.chainId && Number(ref.chainId) !== Number(chainId)) {
    wrong.push(entry + " is on chain " + ref.chainId + ", not " + CHAINS[chainId].name + " (chain " + chainId + ")");
    continue;
  }
  const found = isAddress(ref.idOrSlug, { strict: false }) ? ref.idOrSlug : (await fetchSeerMarket(chainId, ref.idOrSlug).catch(() => undefined))?.id;
  if (!found || !isAddress(found, { strict: false })) wrong.push("Seer does not know the market " + entry);
  else if (!scope.includes(getAddress(found))) scope.push(getAddress(found));
}
if (wrong.length) {
  for (const w of wrong) console.error("PASS     " + w);
  console.error("PASS     correct " + scopeKey + " and run again.");
  await new Promise((r) => setTimeout(r, 250)); // let the Seer API connection close: Node on Windows can crash if exit cuts it
  process.exit(2);
}
if (scope.length) process.env[scopeKey] = scope.join(",");

const stamp = new Date().toISOString().replace(/[:.]/g, "-") + (home ? "" : "-chain" + chainId);
const dir = path.join(ROOT, ".passes", stamp);
mkdirSync(dir, { recursive: true });
const reportPath = path.join(dir, "report.md");
const promptPath = path.join(dir, "prompt.md");
const outputPath = path.join(dir, "output.log");

// cash on hand, read from the chain: the bankroll the pass is allowed to reason about
const client = getPublicClient(chainId);
let cash = 0;
let collateralSymbol = "collateral";
try {
  // the chain's collateral is whatever the Seer MarketFactory mints sets against (sUSDS on Optimism, sDAI on Gnosis)
  // patient on purpose: a laptop that just woke has DNS and the VPN still settling, and on 26 September a single
  // timed-out read here killed two of Opus's passes outright ("could not read the wallet's collateral balance"),
  // each costing an attempt of the cycle. Eight tries back off to about a minute, which a wake comfortably fits.
  const collateral = (await withRetry(() => client.readContract({ address: SEER_ADDRESSES[chainId].MarketFactory, abi: marketFactoryAbi, functionName: "collateralToken" }), "collateralToken", 8)) as Address;
  const [bal, sym, dec] = await Promise.all([
    withRetry(() => client.readContract({ address: collateral, abi: erc20FullAbi, functionName: "balanceOf", args: [getAddress(wallet)] }), "balanceOf", 8),
    withRetry(() => client.readContract({ address: collateral, abi: erc20FullAbi, functionName: "symbol" }), "symbol", 8),
    withRetry(() => client.readContract({ address: collateral, abi: erc20FullAbi, functionName: "decimals" }), "decimals", 8),
  ]);
  cash = Number(formatUnits(bal, Number(dec)));
  collateralSymbol = sym;
} catch (e) {
  console.error("could not read the wallet's collateral balance: " + (e as Error).message.split("\n")[0]);
  process.exit(1);
}
// What the AI may plan with: the wallet's cash, but never more than BANKROLL_MAX. In approve mode the wallet is your
// own, and its whole balance is not the bot's to size against.
const bankroll = bankrollMax !== undefined ? Math.min(cash, bankrollMax) : cash;

// Approve mode: what an earlier pass queued and you did not approve is replaced by this pass's fresh decisions, so you
// are never asked about a trade decided at prices from hours ago. Not while you are approving (the executor's lock).
const PENDING = path.join(ROOT, ".queue", "pending.jsonl");
const EXECUTED = path.join(ROOT, ".queue", "executed.jsonl");
type QueuedItem = { id: string; chain: number; pass?: string; [k: string]: unknown };
const readPending = (): QueuedItem[] =>
  existsSync(PENDING)
    ? readFileSync(PENDING, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as QueuedItem];
          } catch {
            return [];
          }
        })
    : [];
function approving(): boolean {
  try {
    const [pid] = readFileSync(path.join(ROOT, ".queue", "execute.lock"), "utf8").split(/\s+/);
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// What each market in scope is, read from the chain: a conditional market and a scalar one are traded differently
// (see the skill), and the model should know which it is looking at before it reads a single price. Best effort:
// a slow RPC leaves the list unannotated rather than stopping the pass.
const notes = new Map<string, string>();
let anyConditional = false;
let anyScalar = false;
try {
  const parents = new Map<string, Awaited<ReturnType<typeof readMarket>>>();
  for (const a of scope) {
    if (!isAddress(a, { strict: false })) continue;
    const info = await readMarket(client, chainId, getAddress(a));
    const parts: string[] = [];
    if (!/^0x0{40}$/i.test(info.parentMarket.id)) {
      anyConditional = true;
      const pid = info.parentMarket.id.toLowerCase();
      if (!parents.has(pid)) parents.set(pid, await readMarket(client, chainId, getAddress(info.parentMarket.id)));
      const parent = parents.get(pid)!;
      parts.push('conditional on "' + (parent.outcomes[Number(info.parentOutcome)] ?? "?") + '" of ' + (Number(parent.templateId) === 3 ? "multi-select " : "") + "parent " + getAddress(info.parentMarket.id));
    }
    if (Number(info.templateId) === 1 && info.upperBound > info.lowerBound) {
      anyScalar = true;
      parts.push("scalar " + formatUnits(info.lowerBound, 18) + ".." + formatUnits(info.upperBound, 18));
    }
    if (parts.length) notes.set(a.toLowerCase(), parts.join(", "));
  }
} catch (e) {
  console.error("(could not annotate the scope from the chain: " + (e as Error).message.split("\n")[0] + ")");
}
const chainFlag = home ? "" : " --chain " + chainId;

const template = readFileSync(path.join(ROOT, "PASS.md"), "utf8");
const facts = [
  "",
  "## The facts of this pass",
  "",
  "- Bot: **" + model + "**, mode **" + mode + "** (" +
    (mode === "budget"
      ? "a script sends the trades you queue from the bot wallet after you stop"
      : "every trade you queue waits for the human, who approves or declines it") +
    ")",
  "- Wallet: `" + getAddress(wallet) + "` on chain " + chainId + " (" + CHAINS[chainId].name + ")",
  "- Folder: `" + ROOT + "`",
  "- Cash in the wallet right now: " + cash.toFixed(2) + " " + collateralSymbol + ". **Bankroll for this pass (`--bankroll`): " + bankroll.toFixed(2) + " " + collateralSymbol + "**" +
    (bankrollMax !== undefined && cash > bankrollMax ? " (capped by BANKROLL_MAX)" : "") + ".",
  ...(maxTrade !== undefined ? ["- Limit per trade: **" + maxTrade + " " + collateralSymbol + "** (MAX_TRADE): the queue refuses a bigger `--size`."] : []),
  ...(mode === "budget" && maxDaily !== undefined ? ["- Limit per 24 hours: " + maxDaily + " " + collateralSymbol + " (MAX_DAILY), enforced when trades are sent."] : []),
  ...(scope.length
    ? [
        "- Markets in scope: **exactly these, and nothing else** (the queue refuses any other market):",
        ...scope.map((a) => "    - `" + a + "`  https://app.seer.pm/markets/" + chainId + "/" + a + (notes.has(a.toLowerCase()) ? "  (" + notes.get(a.toLowerCase()) + ")" : "")),
      ]
    : ["- Markets to consider: those matching `" + markets + "` in `npm run scan -- \"" + markets + "\"`."]),
  ...(home
    ? []
    : [
        "- **This pass is on chain " + chainId + ", not the folder's default chain " + homeChain + ".** Give every command `--chain " + chainId + "` (or the full app.seer.pm link",
        "  as the market): `npm run market`, `plan`, `fleet` (\"chain\": " + chainId + " per market), `trade --dry-run`, `unwind --dry-run`, `queue -- add`.",
        "  Your book here: `npm run portfolio -- --account " + getAddress(wallet) + " --chain " + chainId + " --scope`.",
      ]),
  ...(anyConditional || anyScalar
    ? [
        "- " + [anyConditional ? "conditional" : "", anyScalar ? "scalar" : ""].filter(Boolean).join(" and ") + " markets are in scope: read the skill's section **Conditional and scalar markets** before estimating any of them.",
      ]
    : []),
  "- Time: " + new Date().toISOString(),
  "- Time limit: **" + new Date(Date.now() + timeoutMin * 60_000).toISOString() + "** (" + timeoutMin + " minutes from now). A pass still running then is ended and its trades are not sent.",
  "- Write the report to: `" + reportPath + "` (with the shell if a file-writing tool is refused; a pass without its report decided nothing)",
  "- Queue trades with `npm run queue -- add ..." + chainFlag + "`; do not execute anything.",
  "",
].join("\n");
const prompt = template + facts;
writeFileSync(promptPath, prompt);
if (mode === "approve" && !args["prompt-only"] && !approving()) {
  const items = readPending();
  const replaced = items.filter((q) => Number(q.chain) === Number(chainId) && q.pass && q.pass !== stamp);
  if (replaced.length) {
    mkdirSync(path.dirname(PENDING), { recursive: true });
    const keep = items.filter((q) => !replaced.includes(q));
    writeFileSync(PENDING, keep.map((q) => JSON.stringify(q)).join("\n") + (keep.length ? "\n" : ""));
    for (const q of replaced) appendFileSync(EXECUTED, JSON.stringify({ ...q, executedAt: new Date().toISOString(), status: "stale", reason: "not approved before a newer pass (" + stamp + ") decided this market again" }) + "\n");
    console.log("PASS     " + replaced.length + " trade(s) from an earlier pass were still waiting for approval: replaced by this pass's decisions");
  }
}
console.log("PASS     " + model + " (" + mode + ")  wallet " + getAddress(wallet) + "  chain " + chainId + "  cash " + cash.toFixed(2) + "  bankroll " + bankroll.toFixed(2) + " " + collateralSymbol + "  " + (scope.length ? scope.length + " markets in scope" : "markets /" + markets + "/"));
console.log("         prompt  " + promptPath);
console.log("         report  " + reportPath);
if (args["prompt-only"]) {
  console.log("--prompt-only: not launching the model.");
  process.exit(0);
}

const cmdline = passCommand!.replace("{prompt_file}", '"' + promptPath + '"');
console.log("         running " + cmdline);
const started = Date.now();
// written now and overwritten at the end, so a launcher killed mid-run (scheduler stopped, machine rebooted)
// still leaves a record of what was started and when
writeFileSync(path.join(dir, "result.json"), JSON.stringify({ model, mode, wallet: getAddress(wallet), chain: chainId, cash, bankroll, markets, startedAt: new Date(started).toISOString(), status: "running", pid: process.pid, command: cmdline, report: reportPath, output: outputPath }, null, 2));
// The model's environment. Python in UTF-8: a helper script that prints "→" to a Windows console otherwise dies on
// cp1252, and on 18 September that ended a pass before its report. No private key: the model never signs, every
// `npm run` command it starts loads .env for itself, and whatever the model can see can end up in its transcript.
// (On Windows the bot key is not in the environment at all: botkey.ts keeps it encrypted outside this folder.)
const modelEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
delete modelEnv.PRIVATE_KEY;
delete modelEnv.BOT_PRIVATE_KEY;
// the facts of the pass, for the queue (PASS_DIR marks what this pass queued) and for a runner that is a script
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
/**
 * Ends a child and everything under it. On Windows `child.kill()` ends only the shell that `shell: true` puts in
 * front, and the model or executor beneath it runs on: Opus's "killed" pass of 1 October ran to 141.9 minutes, and an
 * executor left running that way would trade beside the next one.
 */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}
const timer = setTimeout(() => {
  console.error("\npass exceeded " + timeoutMin + " minutes: ending the model and everything it started.");
  killTree(child.pid);
}, timeoutMin * 60_000);
const code: number | null = await new Promise((resolve) => child.on("close", (c) => resolve(c)));
clearTimeout(timer);
writeFileSync(outputPath, output);
const result = { model, mode, wallet: getAddress(wallet), chain: chainId, cash, bankroll, markets, startedAt: new Date(started).toISOString(), finishedAt: new Date().toISOString(), status: code === 0 ? "finished" : "failed", exitCode: code, command: cmdline, report: reportPath, output: outputPath };
writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2));
console.log("");
console.log("pass finished with exit code " + code + " after " + ((Date.now() - started) / 60_000).toFixed(1) + " min; output in " + outputPath);
if (/authenticate|OAuth|not logged in|login/i.test(output) && code !== 0) {
  console.error("The model CLI could not sign in. For Claude Code run `claude login` once in a terminal on this machine; for another CLI, its own login command. Then run the pass again.");
}

// The last word in result.json: this process is about to exit, executor included. Until it is written, a live PID
// means the pass is still running (npm run cycle waits for it); once it is, a reused PID means nothing.
const exit = (status: number) => {
  writeFileSync(path.join(dir, "result.json"), JSON.stringify({ ...result, exitedAt: new Date().toISOString() }, null, 2));
  process.exit(status);
};
/** `npm <args>` with its output shown; past `minutes` it is ended with everything it started, not just its shell. */
function runNpm(npmArgs: string[], minutes: number): Promise<number | null> {
  return new Promise((resolve) => {
    const [command, commandArgs] = direct(npmArgs);
    const c = spawn(command, commandArgs, { cwd: ROOT, env: process.env, stdio: "inherit", windowsHide: true });
    const t = setTimeout(() => {
      console.error("\n" + npmArgs.slice(1, 4).join(" ") + " exceeded " + minutes + " minutes: ending it; what it did not reach stays queued for the cycle's next run.");
      killTree(c.pid);
    }, minutes * 60_000);
    c.on("close", (status) => {
      clearTimeout(t);
      resolve(status);
    });
    c.on("error", () => {
      clearTimeout(t);
      resolve(null);
    });
  });
}
// The report is the decision. A model that ended without writing it decided nothing, whatever its exit code says, and
// the cycle runs that pass again from scratch: sending what it queued first would trade the same markets twice in one
// cycle, once undecided and once decided (on 16 September an exit 0 without a report sent 18 trades this way).
const decided = existsSync(reportPath);
if (args.execute && (code !== 0 || !decided)) {
  // What becomes of the queue is the cycle's call (cycle.ts, runCycle). A pass that wrote its report counts as decided:
  // a later run of the same cycle sends what it queued where prices have not moved. One that did not is undecided: what
  // it queued is filed stale, and the pass runs again while the cycle has attempts left. A run of the next cycle sends
  // neither: its own pass's executor files them stale.
  console.log(
    (code === 3221225794
      ? "Windows would not start the model (0xC0000142), so it decided nothing"
      : code !== 0
        ? "The model step failed"
        : "The model ended without writing its report, so it decided nothing") +
      ", and the queue is NOT executed this round. " +
      (decided
        ? "Its report is written, so a later run of this cycle sends what it queued where prices have not moved (a run of the next cycle files it as stale instead)."
        : "With no report, the cycle's next run files what it queued as stale, and runs the pass again while the cycle has attempts left."),
  );
  // cashing in a resolved market needs no decision from the model, so it happens anyway (budget mode; in approve mode
  // `npm run approve` offers it to your wallet)
  if (mode === "budget") await runNpm(["run", "queue", "--", "redeem", "--yes", "--chain", String(chainId)], 60);
  if (code === 0) result.status = "undecided";
  // an exit 0 with no report is not a pass that finished: the cycle has to see it as one that did not decide
  exit(code || 1);
}
if (args.execute && mode === "approve") {
  // Nothing is sent without you. Count what waits for your approval, and say so where you will see it.
  const waitingNow = readPending().filter((q) => Number(q.chain) === Number(chainId)).length;
  let collect = 0;
  try {
    collect = (await findRedeemable(client, chainId, getAddress(wallet))).found.length;
  } catch {
    /* the next pass looks again */
  }
  const parts = [waitingNow ? waitingNow + " trade" + (waitingNow === 1 ? "" : "s") + " waiting for your approval" : "", collect ? collect + " resolved market" + (collect === 1 ? "" : "s") + " to collect" : ""].filter(Boolean);
  console.log("");
  console.log("APPROVE  " + (parts.length ? parts.join(", ") + ". Run `npm run approve` (or the 'Approve Seer trades' shortcut on your desktop)." : "nothing waits for your approval: this pass decided no trade."));
  if (parts.length && process.platform === "win32" && !process.env.CI) {
    spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "notify.ps1"), "-Title", "Seer bot: " + parts.join(", "), "-Message", "Open 'Approve Seer trades' on your desktop to see them and approve or decline each one."], { stdio: "ignore", windowsHide: true, timeout: 30_000 });
  }
  exit(0);
}
if (args.execute) {
  console.log("");
  console.log("EXECUTE  running this chain's queue (budget mode: the bot wallet signs, within MAX_TRADE and MAX_DAILY) ...");
  // This pass's own decisions only: anything queued before it started (a cut-off pass of an earlier cycle, a trade
  // queued for the human to send) is filed as stale rather than traded at prices nobody looked at, and nothing older
  // than the usual 150 minutes is traded either. The start is passed as a moment, not as an age worked out now: each
  // item is held to an age limit when its turn comes, so trading the first decisions aged the last ones past it.
  const status = await runNpm(["run", "queue", "--", "execute", "--yes", "--chain", String(chainId), "--queued-since", new Date(started).toISOString(), "--max-age-min", "150"], 60);
  // 0xC0000142: Windows refused the launch, so the executor never ran and nothing was sent. The exit code stays: cycle.ts
  // sees this pass's folder and does not start it again, and its next run takes the pass up like any other attempt.
  if (status === 3221225794)
    console.log(
      "EXECUTE  Windows would not start the executor (0xC0000142), so nothing was sent; what this pass queued stays queued, and a later run of this cycle sends it where prices have not moved (a run of the next cycle files it as stale instead).",
    );
  exit(status ?? 1);
}
// without --execute (the cloud's research job): a model that ended without its report decided nothing, and says so
exit(code === 0 && !decided ? 1 : (code ?? 1));
