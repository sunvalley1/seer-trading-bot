/**
 * `npm run approve [-- --chain 100] [--agent opus] [--dry-run]`   (or double-click "Approve Seer trades" on the desktop)
 *
 * Approve mode. Shows you each trade the agents have queued, in plain words, and asks: yes, no, or stop. It goes through
 * every agent and every chain that has something waiting. A yes goes to your browser wallet (Rabby or MetaMask) through one
 * browser tab, the signer page, where you confirm it; nothing is sent otherwise. Afterwards it offers to collect any market
 * that has resolved in your favour.
 *
 * A trade is not offered if its market moved more than 2 points since the bot decided (the bot decides again on its
 * next run), or if it was decided more than 12 hours ago.
 *
 * --dry-run asks the same questions and simulates the trades you approve: no wallet, nothing sent, the queue kept.
 *
 * After `npm stop` it asks about no trade, only about what has been won.
 *
 * When the bot runs on GitHub (CLOUD.md), type it in a clone of your copy: it gets the bot's latest decisions from there first,
 * and saves your answers there afterwards, so that the bot knows them. Whose trades they are stands in cloud.json (cloud-copy.ts).
 */
import { AGENT, ownerOnly, withoutKeys } from "./env.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { isAddressEqual, type Address } from "viem";
import { walletAddress } from "./agent-wallets.js";
import { AGENTS, enabledAgents } from "./agents.js";
import { chainArg, parseArgs } from "./args.js";
import { afterCutOff, whyStopped } from "./changed.js";
import { checkedRpcUrls, getPublicClient } from "./clients.js";
import { isCloudCopy, useCloudCopy } from "./cloud-copy.js";
import { save } from "./cloud-save.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "./config.js";
import { isSetUp, NOT_SET_UP } from "./envfile.js";
import { forPerson, halfDone } from "./half-done.js";
import { direct } from "./launch.js";
import { letGo } from "./lock.js";
import { findRunningSigner, openInBrowser, startSignerService, type SignerService } from "./metamask-bridge.js";
import { CLOUD_FILE, inRepo, recordsOf, ROOT, STOP_FILE } from "./paths.js";
import { queueOf, SAME_PRICE, YES_HOURS } from "./queue-file.js";
import { atWork } from "./records.js";
import { toCollect } from "./redeem-sweep.js";
import { readScope, type ScopeEntry } from "./scope.js";
import { botLabel, botMode } from "./settings.js";
import { somethingOpen } from "./unfinished.js";
import { count, list } from "./words.js";

ownerOnly();
const args = parseArgs(process.argv.slice(2));
const only = args.chain === undefined ? undefined : chainArg(args);
const dryRun = !!args["dry-run"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks git something. Undefined when it has no answer. */
const git = (...gitArgs: string[]): string | undefined => {
  const r = spawnSync("git", gitArgs, { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
};
/** Many clones are older than the first run on GitHub, because the ChatGPT sign-in and the 12 words are made in them. They do not have cloud.json yet. */
const asksThere = () => git("fetch", "--quiet") !== undefined && git("cat-file", "-e", "@{upstream}:" + inRepo(CLOUD_FILE)) !== undefined;
const inCloud = isCloudCopy() || (!isSetUp() && asksThere());
if (!isSetUp() && !inCloud) {
  console.log(NOT_SET_UP);
  process.exit(2);
}
/** The queues that are kept in git, as they are where the bot runs on GitHub. A clone that is older than they are gets them with what is new there. */
const inGit = () => [undefined, ...AGENTS.map((a) => a.id)].map(queueOf).filter((q) => git("ls-files", "--error-unmatch", inRepo(q.pendingFile)) !== undefined);
/** Takes in what is new in the copy on GitHub, and puts there what was answered here. Returns why that did not work. */
function meetGitHub(waits: readonly number[]): string | undefined {
  // whoever works on the bot itself has commits that GitHub does not know yet, and sends them when they want to
  if (git("rev-list", "--count", "@{upstream}..HEAD") !== "0") return "this folder has commits of its own that are not there. Send them first: git push";
  if (git("diff", "--cached", "--quiet") === undefined) return "there are changes in this folder that wait for a commit: git status";
  return save("Approve: answers to the bot's trades", inGit().flatMap((q) => [q.pendingFile, q.executedFile]).map(inRepo), { branch: git("rev-parse", "--abbrev-ref", "HEAD")!, waits }).why;
}
let old = dryRun;
if ((inCloud || inGit().length) && !dryRun) {
  console.log("Getting the bot's latest decisions from GitHub ...");
  const why = meetGitHub([0, 3]);
  if (why) console.log("  That did not work (" + why + ")." + (isSetUp() || isCloudCopy() ? " Going on with what is here." : ""));
  old = !!why;
}
if (inCloud && !isCloudCopy()) {
  console.log(old ? "This folder does not have what the bot on GitHub has decided. To get it: git pull   and then: npm run approve" : "The bot on GitHub does not ask any more: each agent sends its own trades, within the limits. The page of its newest run says what they did.");
  process.exit(old ? 2 : 0);
}
if (inCloud) {
  try {
    useCloudCopy();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  // no bot was ever started here, so this is from an npm stop that was meant for another window of this command and was closed before its end (stop.ts)
  if (!dryRun) letGo(STOP_FILE);
}
if (botMode() !== "approve") {
  console.log("This bot is in budget mode: each agent sends its own trades from its own wallet, within the limits, and nothing waits for you. To see what they did: npm run status");
  process.exit(0);
}
let wallet: Address;
try {
  wallet = walletAddress(process.env.LIQUIDITY_WALLET ?? "");
} catch {
  console.error("It is not set which wallet you approve trades from. To set it: npm run setup");
  process.exit(2);
}
if (!dryRun && !process.stdin.isTTY) {
  console.error("npm run approve asks you about each trade, so it needs you at a terminal. Run it yourself, or double-click 'Approve Seer trades'.");
  process.exit(2);
}
// what waits may be from an AI that was cut off after it had changed the bot
if (!dryRun) await afterCutOff();
// what has been won is the person's, stopped or not, and nothing else of the bot asks them about it
const stopped = !dryRun && existsSync(STOP_FILE), itself = stopped ? whyStopped() : undefined;
if (stopped) console.log(itself ? itself + "\nUntil then you are asked about no trade, only about what you have won." : "The bot is stopped, so you are asked about no trade, only about what you have won. To start it again: npm start");

const bots = (AGENT || !enabledAgents().length ? [{ id: AGENT, name: botLabel() }] : enabledAgents()).map(({ id, name }) => ({ id, name, queue: queueOf(id) }));

// ------------------------------------------------------------------ anything to do?
/** What stopped in the middle before comes first: the person may want to end it, and no later trade does that by itself. */
async function halfDoneFirst(): Promise<void> {
  for (const bot of bots)
    for (const h of await halfDone(wallet, bot.id, only)) {
      told.push(h.e.id);
      console.log("\n" + forPerson(h, wallet, bot.id).join("\n") + "\n");
    }
}
/** the trades of which the person has been told that: the commands started here do not say it once more */
const told: string[] = [];
/** An agent's trades on a chain on which a person can be asked now: about what a pass has queued it decides with its report, at its end. */
const offered = ({ id, queue }: (typeof bots)[number], chain: ChainId) => queue.pending().filter((q) => Number(q.chain) === Number(chain) && (!q.pass || existsSync(path.join(recordsOf(id).passes, q.pass, "report.md"))));
interface Work {
  chain: ChainId;
  /** the agents with trades on this chain, with how many */
  waiting: Array<{ bot: (typeof bots)[number]; n: number }>;
  /** resolved markets to collect */
  collect: number;
}
let listed: ScopeEntry[];
try {
  listed = readScope();
} catch (e) {
  console.error((e as Error).message); // the list is damaged, and without it no trade can be checked
  process.exit(2);
}
const chains = [...new Set([...bots.flatMap((b) => b.queue.pending().map((q) => Number(q.chain) as ChainId)), ...listed.map((e) => e.chain)])].filter((c) => c in CHAINS && (only === undefined || c === only));
console.log("Looking for what waits for you ...");
/** the chains of which it could not be read, or not in time, what there is to collect */
const unread = new Set<ChainId>();
/** A site that is slow or does not answer is no reason to keep a person from their trades; the executor looks again after them. */
const settledFor = async (chain: ChainId): Promise<number> => {
  const r = await Promise.race([toCollect(getPublicClient(chain), chain, wallet), sleep(45_000).then(() => undefined)]);
  if (!r || r.missed.some((m) => m.later)) unread.add(chain);
  return r?.found.length ?? 0;
};
const work: Work[] = (
  await Promise.all(
    chains.map(async (chain) => ({
      chain,
      waiting: stopped ? [] : bots.map((bot) => ({ bot, n: offered(bot, chain).length })).filter((w) => w.n),
      collect: await settledFor(chain),
    })),
  )
).filter((w) => w.waiting.length || w.collect);
/** `npm run queue -- <words>` for one agent, at this terminal. Returns its exit code. */
function queueCommand(id: string | undefined, words: string[]): Promise<number> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...withoutKeys(process.env), LIQUIDITY_SIGNER: "metamask", SEER_TOLD: told.join(" "), ...(id ? { SEER_AGENT: id } : {}) };
    const [command, commandArgs] = direct(["run", "-s", "queue", "--", ...words]);
    const c = spawn(command, commandArgs, { cwd: ROOT, stdio: "inherit", env });
    c.on("close", (status) => resolve(status ?? 1));
    c.on("error", () => resolve(1));
  });
}
await halfDoneFirst();
// Somebody who has just sped up a transaction in the wallet, or cancelled one, comes to hear what became of its trade. For an agent
// with trades that wait the executor says that first; for the others nobody would.
let code = 0;
if (!dryRun) for (const { id } of bots.filter((b) => somethingOpen(b.id) && !work.some((w) => w.waiting.some((x) => x.bot === b)))) code = (await queueCommand(id, ["check"])) || code;
if (!work.length) {
  if (!stopped) console.log("No trade is waiting for your approval." + (atWork() ? " The bot is at work now, and you are told when one does." : ""));
  else if (!unread.size) console.log("There is nothing to collect now.");
  if (unread.size) console.log("Whether something has settled for you could not be read on " + list([...unread].map((c) => CHAIN_SHORT[c])) + " just now. Try again in a few minutes.");
  process.exit(code || (unread.size ? 8 : stopped ? 2 : 0));
}
console.log("For your wallet " + wallet + ":" + (dryRun ? "  (dry run: nothing is sent)" : ""));
for (const w of work) {
  console.log("  " + CHAIN_SHORT[w.chain] + ": " + [...w.waiting.map(({ bot, n }) => count(n, "trade") + " from " + bot.name), w.collect ? count(w.collect, "settled market") + " to collect" : ""].filter(Boolean).join(", "));
}

// ------------------------------------------------------------------ the signer page: one tab for every confirmation
let service: SignerService | undefined;
/** the address that the open tab shows */
let tab = "";
async function connect(chain: ChainId): Promise<boolean> {
  const running = await findRunningSigner();
  if (running && running.chainId === Number(chain)) console.log("Using the signer tab that is already open (" + running.url + ").");
  else {
    service = await startSignerService(chain, (await checkedRpcUrls(chain))[0], { openBrowser: false, wallet: process.env.SIGNER_WALLET, onEvent: (l) => console.log("  signer: " + l) });
    // on the next chain the same tab goes on: it loads itself again when the page answers, unless another program has its port by now
    const same = service.url === tab;
    if (!same) openInBrowser(service.url);
    console.log((same ? "The browser tab now signs on " + CHAIN_SHORT[chain] + " (" : "A browser tab opened (") + service.url + "). Connect your wallet there, with the account " + wallet + ".");
    tab = service.url;
  }
  // wait for that account, so that no trade you approve is refused for a wrong account in the tab
  let said = "", missed = 0;
  for (;;) {
    const s = await findRunningSigner();
    // one look without an answer, when the PC wakes for instance, is no tab that has stopped
    missed = s ? 0 : missed + 1;
    if (missed && missed < 4) {
      await sleep(1500);
      continue;
    }
    const account = s?.account;
    if (account && isAddressEqual(account, wallet)) break;
    const now = !s ? "the signer tab stopped; run npm run approve again" : account ? "the tab is connected to " + account + ": switch your wallet to " + wallet : "waiting for your wallet to connect in the tab ...";
    if (now !== said) console.log("  " + now);
    said = now;
    if (!s) return false;
    await sleep(1500);
  }
  console.log("  wallet connected: " + wallet);
  return true;
}
const stopSigner = () => {
  service?.close();
  service = undefined;
};
process.on("SIGINT", () => {
  stopSigner();
  process.exit(130);
});

// ------------------------------------------------------------------ the questions, one trade at a time (queue.ts)
/** Goes through one agent's trades on one chain. Exit 6: the person said stop. */
const askAbout = (id: string | undefined, chain: ChainId): Promise<number> => queueCommand(id, stopped ? ["redeem", "--yes", "--approve", "--chain", String(chain)] : ["execute", dryRun ? "--dry-run" : "--yes", "--approve", "--chain", String(chain), "--unchanged-within", String(SAME_PRICE), "--max-age-min", String(60 * YES_HOURS)]);

all: for (const w of work) {
  if (work.length > 1) console.log("\n" + CHAIN_SHORT[w.chain]);
  // of trades that are all too old by now it is only said that they are: nobody has to connect a wallet for that
  const asks = w.collect > 0 || w.waiting.some(({ bot }) => offered(bot, w.chain).some((q) => Date.now() - Date.parse(q.createdAt) <= YES_HOURS * 3600_000));
  if (!dryRun && asks && !(await connect(w.chain))) {
    code = 1;
    break;
  }
  // with nothing to approve, one look still collects what has settled: the wallet is the same for all agents
  for (const { bot } of w.waiting.length ? w.waiting : [{ bot: bots[0] }]) {
    if (w.waiting.length > 1) console.log("\nTrades that " + bot.name + " proposes on " + CHAIN_SHORT[w.chain]);
    const status = await askAbout(bot.id, w.chain);
    if (status === 6) {
      code = 0;
      break all;
    }
    code = status || code;
  }
  stopSigner();
}
stopSigner();
// a stopped bot asks about no trade, so nothing is said of those that wait, and in a clone of a copy on GitHub npm run status knows nothing
const left = work.reduce((n, w) => n + bots.reduce((m, bot) => m + offered(bot, w.chain).length, 0), 0);
const last = [stopped ? "" : left ? count(left, "trade") + " still " + (left === 1 ? "waits" : "wait") + " for you: npm run approve" : "Nothing else waits for you.", inCloud ? "" : "What you hold: npm run status"].filter(Boolean).join("      ");
if (last) console.log("\n" + last);

if (inGit().length && !dryRun) {
  const why = meetGitHub([0, 2, 5]);
  console.log(why ? "Your answers are not on GitHub yet (" + why + "). They are kept here, and go there when you type npm run approve again." : "Your answers are saved on GitHub, so the bot there knows them.");
}
process.exit(code);
