/**
 * `npm run approve [-- --chain 100] [--dry-run]`   (or double-click "Approve Seer trades" on the desktop)
 *
 * Approve mode. Shows you each trade the bot has queued, in plain words, and asks: yes, no, or stop. A yes goes to
 * your browser wallet (Rabby or MetaMask) through one browser tab, the signer page, where you confirm it; nothing is
 * sent otherwise. Afterwards it offers to collect any market that has resolved in your favour.
 *
 * A trade is not offered if its market moved more than 2 points since the bot decided (the bot decides again on its
 * next run), or if it was decided more than 12 hours ago.
 *
 * --dry-run asks the same questions and simulates the trades you approve: no wallet, nothing sent, the queue kept.
 * When the queue is kept in git (the cloud setup, CLOUD.md), it pulls the bot's latest decisions first and pushes
 * your answers back afterwards, so the cloud bot knows what you approved.
 */
import "./settings.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, isAddress, isAddressEqual, type Address } from "viem";
import { parseArgs } from "./args.js";
import { getPublicClient, getRpcUrl } from "./clients.js";
import { direct } from "./launch.js";
import { parseChainId } from "./config.js";
import { findRunningSigner, startSignerService, type SignerService } from "./metamask-bridge.js";
import { findRedeemable } from "./redeem-sweep.js";
import { botMode } from "./settings.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PENDING = path.join(ROOT, ".queue", "pending.jsonl");
const args = parseArgs(process.argv.slice(2));
const chainId = parseChainId(args.chain as string | undefined);
const dryRun = !!args["dry-run"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (botMode() !== "approve") {
  console.log("This bot is in budget mode: it sends its own trades from the bot wallet, within its limits. `npm run queue -- list` shows what it did.");
  process.exit(0);
}
const walletEnv = process.env.LIQUIDITY_WALLET;
if (!walletEnv || !isAddress(walletEnv, { strict: false })) {
  console.error("LIQUIDITY_WALLET is not set in .env (the wallet you approve trades from). Run `npm run setup`.");
  process.exit(2);
}
const wallet: Address = getAddress(walletEnv);
if (!dryRun && !process.stdin.isTTY) {
  console.error("npm run approve asks you about each trade, so it needs you at a terminal. Run it yourself (or double-click 'Approve Seer trades').");
  process.exit(2);
}

// ------------------------------------------------------------------ the cloud setup keeps the queue in git
const git = (gitArgs: string[]) => spawnSync("git", gitArgs, { cwd: ROOT, encoding: "utf8", windowsHide: true });
const queueInGit = git(["ls-files", "--error-unmatch", ".queue/pending.jsonl"]).status === 0;
if (queueInGit && !dryRun) {
  console.log("Getting the bot's latest decisions from GitHub (git pull) ...");
  const r = git(["pull", "--rebase", "--autostash"]);
  if (r.status !== 0) console.log("  git pull did not work (" + String(r.stderr || r.stdout).trim().split("\n")[0] + "); going on with what is here.");
}

// ------------------------------------------------------------------ anything to do?
const waiting = existsSync(PENDING)
  ? readFileSync(PENDING, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .filter((l) => {
        try {
          return Number(JSON.parse(l).chain) === Number(chainId);
        } catch {
          return false;
        }
      }).length
  : 0;
let collect = 0;
try {
  collect = (await findRedeemable(getPublicClient(chainId), chainId, wallet)).found.length;
} catch {
  /* the executor looks again */
}
if (!waiting && !collect) {
  console.log("Nothing is waiting for your approval.");
  process.exit(0);
}
console.log(
  [waiting ? waiting + " trade" + (waiting === 1 ? "" : "s") + " waiting for your approval" : "", collect ? collect + " resolved market" + (collect === 1 ? "" : "s") + " to collect" : ""].filter(Boolean).join(", ") +
    " for " + wallet + "." + (dryRun ? "  (dry run: nothing is sent)" : ""),
);

// ------------------------------------------------------------------ the signer page: one tab for every confirmation
let service: SignerService | undefined;
if (!dryRun) {
  const running = await findRunningSigner();
  if (running && running.chainId === Number(chainId)) console.log("Using the signer tab that is already open (" + running.url + ").");
  else {
    service = await startSignerService(chainId, getRpcUrl(chainId), { openBrowser: true, wallet: process.env.SIGNER_WALLET, onEvent: (l) => console.log("  signer: " + l) });
    console.log("A browser tab opened (" + service.url + "). Connect your wallet there, with the account " + wallet + ".");
  }
  // wait for that account, so that no trade you approve is refused for a wrong account in the tab
  let said = "";
  for (;;) {
    const s = await findRunningSigner();
    const account = s?.account;
    if (account && isAddressEqual(account, wallet)) break;
    const now = !s ? "the signer tab stopped; run npm run approve again" : account ? "the tab is connected to " + account + ": switch your wallet to " + wallet : "waiting for your wallet to connect in the tab ...";
    if (now !== said) console.log("  " + now);
    said = now;
    if (!s) process.exit(1);
    await sleep(1500);
  }
  console.log("  wallet connected: " + wallet);
}
const stopSigner = () => service?.close();
process.on("SIGINT", () => {
  stopSigner();
  process.exit(130);
});

// ------------------------------------------------------------------ the questions, one trade at a time (queue.ts)
const execArgs = ["run", "-s", "queue", "--", "execute", dryRun ? "--dry-run" : "--yes", "--approve", "--chain", String(chainId), "--unchanged-within", "0.02", "--max-age-min", "720"];
const code: number = await new Promise((resolve) => {
  const env: NodeJS.ProcessEnv = { ...process.env, LIQUIDITY_SIGNER: "metamask" };
  delete env.PRIVATE_KEY;
  const [command, commandArgs] = direct(execArgs);
  const c = spawn(command, commandArgs, { cwd: ROOT, stdio: "inherit", env });
  c.on("close", (status) => resolve(status ?? 1));
  c.on("error", () => resolve(1));
});
stopSigner();

if (queueInGit && !dryRun) {
  git(["add", "-f", ".queue/pending.jsonl", ".queue/executed.jsonl"]);
  const commit = git(["commit", "-m", "Approve: answers to the bot's trades"]);
  if (commit.status === 0) {
    const push = git(["push"]);
    console.log(push.status === 0 ? "Your answers are saved to GitHub, so the cloud bot knows them." : "Could not push your answers to GitHub (" + String(push.stderr).trim().split("\n")[0] + "). Run `git push` when you can.");
  }
}
process.exit(code);
