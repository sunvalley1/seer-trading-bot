/**
 * `npm run queue -- add <market> --outcome <i> --route <direct|split|fade> --size <x> [--chain 100] [--allow-add] [--note "..."]`
 * `npm run queue -- list`
 * `npm run queue -- note [--chain 100]`   (what waits for approval, in Markdown, for the cloud's GitHub issue)
 * `npm run queue -- execute [--dry-run | --yes] [--approve] [--chain 100] [--max-age-min 150] [--queued-since <time>] [--max 25] [--unchanged-within 0.01]`
 * `npm run queue -- redeem [--dry-run | --yes] [--chain 100]`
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
 * Two ways to carry the queue out, one per BOT_MODE (settings.ts):
 *  - budget: `execute --yes` runs unattended and signs with the bot wallet's own key (botkey.ts: stored on this
 *    Windows machine, or PRIVATE_KEY in the cloud job that sends trades). MAX_TRADE and MAX_DAILY hold in
 *    `npm run trade` itself (limits.ts).
 *  - approve: `execute --yes --approve` (what `npm run approve` runs) shows you each trade and asks; a yes sends it to
 *    your browser wallet through the signer page, where you confirm each transaction. It needs you at the keyboard.
 * Every proposal must fit MAX_TRADE to be queued at all, in both modes.
 *
 * Chains: an item remembers the chain its market is on, and the executor passes it on to `npm run trade`. The
 * chain is --chain when given, else the one in an app.seer.pm link, else the chain whose scope list names the
 * market, else the folder's CHAIN_ID. `execute --chain <id>` runs only that chain's items.
 *
 * Redemption: after the trades, `execute` cashes in every resolved market on its chain that the wallet still holds
 * winning tokens in (redeem-sweep.ts finds them, `npm run redeem` sends), and files each one like a trade. It needs
 * no decision, so it also runs on its own (`redeem`) when a pass's model step fails, and a redemption that fails
 * is simply found again on the next run.
 *
 * Prices: `add` records every outcome's spot price when the trade is queued. `execute --unchanged-within <x>`
 * (what `npm run cycle` uses when it resumes a pass whose executor was cut off) first re-reads the prices of every
 * market it is about to trade, before executing anything, and files an item as "repriced" instead of trading it if
 * any outcome has moved more than x (0.01 = one point) since it was queued, or if no prices were recorded: the
 * decision was made at those prices, and a moved market needs a new pass, not an old order.
 *
 * Files (both ignored by git): .queue/pending.jsonl and .queue/executed.jsonl, one JSON object per line.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { getAddress, isAddress } from "viem";
import { parseArgs } from "./args.js";
import { canSignFor } from "./botkey.js";
import { getPublicClient } from "./clients.js";
import { direct } from "./launch.js";
import { parseChainId } from "./config.js";
import { findRedeemable } from "./redeem-sweep.js";
import { fetchSeerMarket, parseMarketRef } from "./seer-api.js";
import { botLabel, botMode, limits } from "./settings.js";
import { snapshot } from "./trade.js";
import "dotenv/config";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, ".queue");
const PENDING = path.join(DIR, "pending.jsonl");
const EXECUTED = path.join(DIR, "executed.jsonl");
const EXECUTOR_LOCK = path.join(DIR, "execute.lock");

interface Item {
  id: string;
  createdAt: string;
  model?: string;
  wallet?: string;
  chain: number;
  /**
   * "trade" (the default) runs `npm run trade`; "unwind" runs `npm run unwind` to exit the market's position;
   * "redeem" is never queued, only filed: the executor's sweep cashing in a resolved market
   */
  kind?: "trade" | "unwind" | "redeem";
  market: string;
  outcome: number;
  route: "direct" | "split" | "fade";
  size: string;
  allowAdd: boolean;
  /** unwind only: cap the round at this many complete sets */
  sets?: string;
  note?: string;
  /** every outcome's spot price when the item was queued (null where there is no pool) */
  prices?: (number | null)[];
  pricedAt?: string;
  /**
   * The folder (under .passes) of the pass that queued it, from the PASS_DIR that pass.ts gives its model; absent for a
   * trade queued from chat. No run of `execute` sends it before that pass has written its report (its decision), and
   * when a cycle gives up, cycle.ts files its passes' items stale by this and leaves a trade the human asked for to the
   * human's click.
   */
  pass?: string;
}
interface Executed extends Item {
  executedAt: string;
  status: "done" | "failed" | "stale" | "dry-run" | "unverified" | "repriced" | "declined";
  exitCode?: number;
  log?: string;
  reason?: string;
}

const readItems = <T>(file: string): T[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as T)
    : [];
const writeItems = (file: string, items: unknown[]) => writeFileSync(file, items.map((i) => JSON.stringify(i)).join("\n") + (items.length ? "\n" : ""));
const appendItem = (file: string, item: unknown) => appendFileSync(file, JSON.stringify(item) + "\n");

/**
 * pending.jsonl as it is on disk now. A trade can be queued (by a pass's model, or from chat) while an executor is
 * sending, so a run that rewrites the file reads it again first: writing back the list it read when it started would
 * erase that trade, neither sent nor filed. A line still being appended cannot be parsed yet, so a failed read is
 * tried again a moment later; if it keeps failing, `known` is used rather than stop with a trade sent and not filed.
 */
function pendingNow(known: Item[]): Item[] {
  for (let i = 0; i < 5; i++) {
    try {
      return readItems<Item>(PENDING);
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  return known;
}

mkdirSync(DIR, { recursive: true });

/** The pass this command runs inside, if any: pass.ts names its folder to the model in PASS_DIR. */
const passFolder = process.env.PASS_DIR ? path.basename(process.env.PASS_DIR) : undefined;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * One live executor per wallet folder. Both pass.ts (after its model) and cycle.ts (resuming a pass that was cut off)
 * start one, and each reads pending.jsonl once and rewrites it as it goes: two side by side would trade the same items
 * twice and overwrite each other's record. The lock holds this process's PID and is created atomically ("wx"); one
 * whose process is gone, or older than three hours, is a leftover and is taken over. A second live run says so and
 * exits 4, leaving the items queued for the next run.
 */
function takeExecutorLock(): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(EXECUTOR_LOCK, process.pid + " " + new Date().toISOString(), { flag: "wx" });
      process.on("exit", () => {
        try {
          if (readFileSync(EXECUTOR_LOCK, "utf8").startsWith(process.pid + " ")) unlinkSync(EXECUTOR_LOCK);
        } catch {
          /* gone already */
        }
      });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder = 0;
      let since = 0;
      try {
        const [pidText, at] = readFileSync(EXECUTOR_LOCK, "utf8").split(/\s+/);
        holder = Number(pidText);
        since = Date.parse(at ?? "");
      } catch {
        /* removed between the two calls: try again */
      }
      if (holder && holder !== process.pid && alive(holder) && Date.now() - since < 3 * 3600_000) {
        console.error("BUSY     another executor of this wallet is running (PID " + holder + ", since " + new Date(since).toISOString() + "); not starting a second beside it. The pending items stay queued.");
        return false;
      }
      try {
        unlinkSync(EXECUTOR_LOCK);
      } catch {
        /* someone else cleared it */
      }
    }
  }
  console.error("BUSY     could not take the executor lock (" + EXECUTOR_LOCK + "); not executing.");
  return false;
}
const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
const defaultChain = Number(process.env.CHAIN_ID ?? 100);
const wallet = process.env.LIQUIDITY_WALLET;
const model = botLabel();

// The bot trades the markets you listed (PASS_MARKET_LIST, set by `npm run setup`; PASS_MARKET_LIST_<chain> for a
// chain other than CHAIN_ID). Once any list is set, a trade on anything else - or on a chain with no list - is
// refused here, at the queue, so no pass can widen the scope by accident.
const scopeVar = (chain: number) => (process.env["PASS_MARKET_LIST_" + chain] !== undefined || chain !== defaultChain ? "PASS_MARKET_LIST_" + chain : "PASS_MARKET_LIST");
// entries are addresses, or app.seer.pm links ending in one (`npm run pass` turns slug links into addresses)
const scopeList = (chain: number) => (process.env[scopeVar(chain)] ?? "").split(/[\s,]+/).map((s) => (s.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? s).trim().toLowerCase()).filter(Boolean);
const scoped = Object.keys(process.env).some((k) => /^PASS_MARKET_LIST(_\d+)?$/.test(k) && (process.env[k] ?? "").trim() !== "");
const listedChains = Object.keys(process.env).map((k) => k.match(/^PASS_MARKET_LIST_(\d+)$/)?.[1]).filter((c): c is string => !!c).map(Number);

function chainFor(market: string): number {
  if (args.chain !== undefined) return Number(args.chain);
  const fromLink = parseMarketRef(market).chainId;
  if (fromLink) return Number(fromLink);
  const m = market.toLowerCase();
  const listing = listedChains.filter((c) => scopeList(c).some((a) => m.includes(a)));
  return listing.length === 1 ? listing[0] : defaultChain;
}


// Answers typed at the terminal (approve mode), read line by line through one reader for the whole run, so that
// answers given ahead of time (piped in, for a dry run) are kept rather than lost between questions.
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
  process.stdout.write(question);
  const a = await nextLine();
  if (a === undefined) {
    console.log("(no answer)");
    return "q";
  }
  const t = a.trim().toLowerCase();
  return t.startsWith("y") ? "y" : t.startsWith("q") ? "q" : "n";
}

/** Ends a child and everything under it (on Windows `kill` ends only the shell in front). */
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

/**
 * `npm <args>` with its output shown as it comes and kept for reading afterwards. Approve mode uses it, so you see
 * each step while your wallet asks you to confirm; past 15 minutes it is ended.
 */
function runLive(npmArgs: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; out: string; error?: Error }> {
  return new Promise((resolve) => {
    const [command, commandArgs] = direct(npmArgs);
    const c = spawn(command, commandArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    const tee = (d: Buffer) => {
      const s = d.toString();
      out += s;
      process.stdout.write(s);
    };
    c.stdout.on("data", tee);
    c.stderr.on("data", tee);
    const t = setTimeout(() => killTree(c.pid), 15 * 60_000);
    c.on("close", (status) => {
      clearTimeout(t);
      resolve({ status, out });
    });
    c.on("error", (e) => {
      clearTimeout(t);
      resolve({ status: null, out, error: e });
    });
  });
}

/** One trade in plain words, read from the chain, for you to approve or decline. */
async function describeForApproval(item: Item): Promise<string[]> {
  const lines: string[] = [];
  try {
    const chainId = parseChainId(item.chain);
    const ref = parseMarketRef(item.market);
    const address = isAddress(ref.idOrSlug, { strict: false }) ? getAddress(ref.idOrSlug) : (await fetchSeerMarket(chainId, ref.idOrSlug))?.id;
    if (!address) throw new Error("market not found");
    const snap = await snapshot(getPublicClient(chainId), chainId, address);
    const label = (i: number) => snap.outcomes[i] ?? "outcome " + i;
    const priceNow = (i: number) => (snap.spot[i] === undefined ? "no pool" : snap.spot[i]!.toFixed(3));
    const priceThen = (i: number) => (item.prices?.[i] === null || item.prices?.[i] === undefined ? "?" : item.prices[i]!.toFixed(3));
    lines.push("MARKET   " + snap.name);
    lines.push("         https://app.seer.pm/markets/" + chainId + "/" + address);
    if (item.kind === "unwind") lines.push("TRADE    exit your whole position in this market" + (item.sets ? " (in rounds of " + item.sets + " sets)" : ""));
    else if (item.route === "direct") lines.push("TRADE    buy \"" + label(item.outcome) + "\" with " + item.size + " " + snap.collateralSymbol);
    else if (item.route === "split") lines.push("TRADE    mint " + item.size + " complete sets and sell every outcome but \"" + label(item.outcome) + "\": you end up holding " + item.size + " \"" + label(item.outcome) + "\" tokens");
    else lines.push("TRADE    mint " + item.size + " complete sets and sell only \"" + label(item.outcome) + "\": you hold every other outcome, a position against \"" + label(item.outcome) + "\"");
    if (item.kind !== "unwind") lines.push("PRICE    \"" + label(item.outcome) + "\" now " + priceNow(item.outcome) + "   when the bot decided " + priceThen(item.outcome));
  } catch (e) {
    lines.push("MARKET   " + item.market + "   (could not read it now: " + (e as Error).message.split("\n")[0] + ")");
    lines.push("TRADE    " + (item.kind === "unwind" ? "unwind" : item.route + " outcome " + item.outcome + " size " + item.size));
  }
  if (item.note) lines.push("WHY      " + item.note);
  lines.push("QUEUED   " + item.createdAt + (item.pass ? "  by the pass " + item.pass : ""));
  return lines;
}

/** Every outcome's spot price in the market right now, read from its pools; undefined when it cannot be read. */
async function pricesNow(market: string, chain: number): Promise<(number | null)[] | undefined> {
  try {
    const chainId = parseChainId(chain);
    const ref = parseMarketRef(market);
    const address = isAddress(ref.idOrSlug, { strict: false }) ? getAddress(ref.idOrSlug) : (await fetchSeerMarket(chainId, ref.idOrSlug))?.id;
    if (!address) return undefined;
    const snap = await snapshot(getPublicClient(chainId), chainId, address);
    return snap.spot.map((p) => (p === undefined ? null : Number(p.toFixed(6))));
  } catch {
    return undefined;
  }
}

/** The largest move of any outcome between two price lists, or undefined when they cannot be compared. */
function largestMove(then?: (number | null)[], now?: (number | null)[]): number | undefined {
  if (!then || !now || then.length !== now.length) return undefined;
  let moved: number | undefined;
  then.forEach((p, i) => {
    const q = now[i];
    if (p === null || q === null || q === undefined) return;
    moved = Math.max(moved ?? 0, Math.abs(q - p));
  });
  return moved;
}

/**
 * Cashes in every resolved market on `chain` in which the wallet still holds tokens that pay something, one
 * `npm run redeem` each, filed in executed.jsonl. A resolved market pays what it pays: there is nothing for a
 * model to decide, so this runs whether or not a pass queued anything. In approve mode (`approving`) each one is
 * asked about first and sent to your browser wallet.
 */
async function redeemSweep(chain: number, dryRun: boolean, approving = false): Promise<void> {
  const account = getAddress(wallet!);
  const chainId = parseChainId(chain);
  let sweep: Awaited<ReturnType<typeof findRedeemable>>;
  try {
    sweep = await findRedeemable(getPublicClient(chainId), chainId, account);
  } catch (e) {
    console.log("");
    console.log("REDEEM   could not list the resolved markets on chain " + chain + ": " + (e as Error).message.split("\n")[0] + " (the next run tries again)");
    return;
  }
  console.log("");
  console.log("REDEEM   chain " + chain + ": " + sweep.found.length + " resolved market(s) with something to collect" + (sweep.worthless.length ? "; " + sweep.worthless.length + " hold only losing tokens and are left alone" : "") + (dryRun ? "  (dry run)" : ""));
  for (const r of sweep.found) {
    const redeemArgs = ["run", "redeem", "--", r.market, "--chain", String(chain), "--expect-account", account, ...(dryRun ? ["--account", account, "--dry-run"] : ["--yes"])];
    if (approving) {
      console.log("");
      console.log("COLLECT  about " + r.expected.toFixed(4) + " from the resolved market \"" + r.name.slice(0, 90) + "\"");
      const a = await ask("         Collect it now with your wallet? [y = yes, n = not now, q = stop] ");
      if (a === "q") break;
      if (a !== "y") continue;
    }
    console.log("  running  npm " + redeemArgs.join(" ") + "   (about " + r.expected.toFixed(4) + " to collect: " + r.name.slice(0, 60) + ")");
    let res: { status: number | null; error?: Error };
    let out: string;
    if (approving) {
      const live = await runLive(redeemArgs, approveEnv());
      res = live;
      out = live.out;
    } else {
      const [command, commandArgs] = direct(redeemArgs);
      const sync = spawnSync(command, commandArgs, { cwd: ROOT, encoding: "utf8", env: process.env, timeout: 15 * 60_000, windowsHide: true });
      res = sync;
      out = (sync.stdout ?? "") + (sync.stderr ?? "");
      process.stdout.write(out.split("\n").map((l) => "    | " + l).join("\n") + "\n");
    }
    if (dryRun) continue;
    const unverified = out.match(/Transaction (0x[0-9a-fA-F]{64}) was submitted, but its receipt could not be verified/);
    const now = new Date().toISOString();
    const result: Executed = {
      id: now.replace(/[:.]/g, "-") + "-redeem",
      createdAt: now,
      model,
      wallet: account,
      chain,
      kind: "redeem",
      market: r.market,
      outcome: -1,
      route: "direct",
      size: "0",
      allowAdd: false,
      note: r.name.slice(0, 100) + ": about " + r.expected.toFixed(4) + " to collect",
      executedAt: now,
      status: res.status === 0 ? "done" : unverified ? "unverified" : "failed",
      exitCode: res.status ?? undefined,
      log: out.match(/^LOG\s+(.+)$/m)?.[1]?.trim(),
    };
    if (unverified) result.reason = "transaction " + unverified[1] + " was SENT but its receipt could not be read; the next run sees whether the tokens are gone";
    else if (res.status !== 0) result.reason = "redeem exited " + res.status + (res.error ? ": " + res.error.message : "") + "; the next run tries again";
    appendItem(EXECUTED, result);
    if (result.status !== "done") console.log("  " + result.status.toUpperCase() + "  " + r.market + "  " + (result.reason ?? ""));
  }
}

/** The environment of a trade sent in approve mode: your browser wallet signs, and no key is passed on. */
function approveEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LIQUIDITY_SIGNER: "metamask" };
  delete env.PRIVATE_KEY;
  return env;
}

/** Why this process may not send the queue unattended, or undefined when it may (budget mode, with the bot's key). */
function cannotSendUnattended(): string | undefined {
  if (botMode() !== "budget" || (process.env.LIQUIDITY_SIGNER ?? "").toLowerCase() !== "key")
    return "This bot is in approve mode: each trade waits for you. Run `npm run approve` to see them and approve them in your wallet.";
  if (!canSignFor(wallet))
    return "Budget mode needs the bot wallet's key, and there is none for " + wallet + " here. Make the bot wallet with `npm run wallet -- new` (or `npm run setup`); in the cloud it is the BOT_PRIVATE_KEY secret.";
  return undefined;
}

function requireInScope(market: string, chain: number) {
  if (!scoped) return;
  const m = market.toLowerCase();
  if (scopeList(chain).some((a) => m.includes(a))) return;
  console.error("OUT OF SCOPE: " + market + " is not one of the markets this bot trades on chain " + chain + " (" + scopeVar(chain) + " in .env; `npm run setup` changes the list). Refusing to queue it.");
  process.exit(1);
}

/** MAX_TRADE holds for every proposal, in both modes: a bigger one is refused here and never reaches anyone. */
function requireWithinMaxTrade(size: string) {
  const { maxTrade } = limits();
  if (maxTrade === undefined || Number(size) <= maxTrade + 1e-9) return;
  console.error("OVER THE LIMIT: this trade is " + size + ", and this bot's limit is " + maxTrade + " per trade (MAX_TRADE in .env). Refusing to queue it: queue " + maxTrade + " or less, or no trade.");
  process.exit(1);
}

if (cmd === "add") {
  const market = args._[1];
  const outcome = Number(args.outcome);
  const route = String(args.route ?? "");
  const size = String(args.size ?? "");
  if (!market || !Number.isInteger(outcome) || outcome < 0 || !["direct", "split", "fade"].includes(route) || !(Number(size) > 0)) {
    console.error('usage: npm run queue -- add <market address|slug|url> --outcome <i> --route <direct|split|fade> --size <x> [--allow-add] [--note "..."]');
    process.exit(2);
  }
  const chain = chainFor(market);
  requireInScope(market, chain);
  requireWithinMaxTrade(size);
  const item: Item = {
    id: new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(16).slice(2, 8),
    createdAt: new Date().toISOString(),
    model,
    wallet: wallet && isAddress(wallet, { strict: false }) ? getAddress(wallet) : undefined,
    chain,
    market,
    outcome,
    route: route as Item["route"],
    size,
    allowAdd: !!args["allow-add"],
    note: typeof args.note === "string" ? args.note : undefined,
    prices: await pricesNow(market, chain),
    pricedAt: new Date().toISOString(),
    pass: passFolder,
  };
  appendItem(PENDING, item);
  console.log("queued " + item.id + ": " + route + " outcome " + outcome + " size " + size + " on " + market + " (chain " + chain + ")" + (item.allowAdd ? "  (--allow-add)" : ""));
  console.log(item.prices ? "prices when queued: " + item.prices.map((p) => (p === null ? "-" : p.toFixed(4))).join(" / ") : "(prices could not be read; a resumed execution will re-plan this one rather than trade it)");
  console.log(
    botMode() === "budget"
      ? "Budget mode: the queue's executor sends it after the pass, from the bot wallet, within MAX_TRADE and MAX_DAILY."
      : "Approve mode: it waits for the human, who approves or declines it with `npm run approve`.",
  );
  process.exit(0);
}

if (cmd === "add-unwind") {
  const market = args._[1];
  if (!market) {
    console.error('usage: npm run queue -- add-unwind <market address|slug|url> [--sets <n>] [--note "..."]');
    process.exit(2);
  }
  const chain = chainFor(market);
  requireInScope(market, chain);
  const item: Item = {
    id: new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(16).slice(2, 8),
    createdAt: new Date().toISOString(),
    model,
    wallet: wallet && isAddress(wallet, { strict: false }) ? getAddress(wallet) : undefined,
    chain,
    kind: "unwind",
    market,
    outcome: -1,
    route: "direct",
    size: "0",
    allowAdd: false,
    sets: typeof args.sets === "string" ? args.sets : undefined,
    note: typeof args.note === "string" ? args.note : undefined,
    prices: await pricesNow(market, chain),
    pricedAt: new Date().toISOString(),
    pass: passFolder,
  };
  appendItem(PENDING, item);
  console.log("queued " + item.id + ": unwind the position on " + market + " (chain " + chain + ")" + (item.sets ? " in rounds of " + item.sets + " sets" : ""));
  process.exit(0);
}

if (cmd === "list" || cmd === undefined) {
  const pending = readItems<Item>(PENDING);
  const executed = readItems<Executed>(EXECUTED);
  console.log("QUEUE  " + model + "  mode " + botMode() + "  wallet " + (wallet ?? "(unset)") + "  home chain " + defaultChain);
  console.log("");
  console.log("pending (" + pending.length + ")");
  const describe = (p: Item) =>
    "c" + p.chain + "  " +
    (p.kind === "redeem"
      ? "redeem  " + p.market
      : p.kind === "unwind"
        ? "unwind" + (p.sets ? " (rounds of " + p.sets + ")" : "") + "  " + p.market
        : p.route.padEnd(6) + " outcome " + p.outcome + "  size " + String(p.size).padStart(8) + "  " + p.market + (p.allowAdd ? "  --allow-add" : ""));
  for (const p of pending) console.log("  " + p.id + "  " + describe(p) + (p.note ? "   # " + p.note : ""));
  console.log("");
  console.log("executed, last 10 of " + executed.length);
  for (const e of executed.slice(-10)) console.log("  " + e.executedAt + "  " + e.status.padEnd(7) + " " + describe(e) + (e.log ? "   " + e.log : "") + (e.reason ? "   " + e.reason : ""));
  process.exit(0);
}

if (cmd === "note") {
  // What waits for approval, in Markdown, for the cloud's GitHub issue (approve mode). Prints nothing when nothing waits.
  const chain = args.chain !== undefined ? Number(args.chain) : defaultChain;
  const items = readItems<Item>(PENDING).filter((p) => Number(p.chain) === chain);
  if (!items.length) process.exit(0);
  const repo = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY ? process.env.GITHUB_SERVER_URL + "/" + process.env.GITHUB_REPOSITORY + "/blob/" + (process.env.GITHUB_REF_NAME ?? "main") + "/" : undefined;
  const out: string[] = ["The bot's latest pass queued **" + items.length + " trade" + (items.length === 1 ? "" : "s") + "** for your approval, from `" + (wallet ?? "?") + "`.", ""];
  const passes = [...new Set(items.map((p) => p.pass).filter(Boolean))];
  if (repo && passes.length) out.push("Its reasoning: " + passes.map((p) => "[report " + p + "](" + repo + ".passes/" + p + "/report.md)").join(", "), "");
  let n = 0;
  for (const item of items) {
    const lines = await describeForApproval(item);
    const link = lines.find((l) => l.trim().startsWith("https://"))?.trim();
    out.push("### " + ++n + ". " + (lines[0]?.replace(/^MARKET\s+/, "") ?? item.market), "");
    if (link) out.push(link, "");
    out.push("```text", ...lines.filter((l) => !l.trim().startsWith("https://") && !l.startsWith("MARKET")), "```", "");
  }
  out.push(
    "**To approve:** in your copy of this repository on your computer, run `npm run approve`. It pulls these, asks you about each one, and sends the ones you approve to your browser wallet for you to confirm.",
    "",
    "Nothing is sent without you. A trade whose market moves more than 2 points, or that waits more than 12 hours, is not offered; the next pass decides again.",
  );
  console.log(out.join("\n"));
  process.exit(0);
}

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
  const max = Number(args.max ?? 25);
  const queuedSince = args["queued-since"] !== undefined ? Date.parse(String(args["queued-since"])) : undefined;
  // Both checked before anything is touched. An age limit that cannot be read ("2h", or the flag with no value) would
  // file every item stale, even in a dry run, where a stale item leaves the queue too; a cutoff that cannot be read
  // would let everything through.
  if (!(maxAgeMin > 0)) {
    console.error("--max-age-min needs a number of minutes, such as 150; got " + String(args["max-age-min"]) + ".");
    process.exit(2);
  }
  if (queuedSince !== undefined && !Number.isFinite(queuedSince)) {
    console.error("--queued-since needs a time, such as 2026-11-05T15:30:00.000Z; got " + String(args["queued-since"]) + ".");
    process.exit(2);
  }
  /** Why an item is too old to trade now, or undefined when it is not. */
  const tooOld = (item: Item): string | undefined => {
    const created = Date.parse(item.createdAt);
    if (!Number.isFinite(created)) return "its queue time (" + String(item.createdAt) + ") cannot be read, so its age is unknown: re-plan instead";
    if (queuedSince !== undefined && created < queuedSince)
      return "queued " + item.createdAt + ", before --queued-since " + new Date(queuedSince).toISOString() + ": not a decision of the pass this run carries out, re-plan instead";
    const ageMin = (Date.now() - created) / 60_000;
    if (!(ageMin <= maxAgeMin)) return "queued " + ageMin.toFixed(0) + " min ago, older than --max-age-min " + maxAgeMin + ": its quote is fiction now, re-plan instead";
    return undefined;
  };
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error("LIQUIDITY_WALLET is not set in .env: the executor refuses to guess which wallet it is trading.");
    process.exit(2);
  }
  if (yes && approving && !process.stdin.isTTY) {
    // the questions are the point: a run nobody is watching (a scheduler, an agent's shell) must not answer them
    console.error("--approve asks you about each trade, so it needs a terminal. Run `npm run approve` yourself.");
    process.exit(2);
  }
  const why = yes && !approving ? cannotSendUnattended() : undefined;
  if (why) {
    console.error(why);
    process.exit(2);
  }
  if (yes && !takeExecutorLock()) process.exit(4);
  let pending = readItems<Item>(PENDING);
  // --chain: only that chain's items, so a pass on one chain carries out its own decisions and nothing else
  const onlyChain = args.chain !== undefined ? Number(args.chain) : undefined;
  // A nonce the chain has not mined blocks every transaction behind it, so sending more only lengthens the queue:
  // Opus spent 27 September adding trades behind one Gnosis transaction an endpoint had accepted and never gossiped.
  if (yes && onlyChain !== undefined) {
    const nonceClient = getPublicClient(parseChainId(String(onlyChain)));
    const [minedNonce, pendingNonce] = await Promise.all([
      nonceClient.getTransactionCount({ address: getAddress(wallet), blockTag: "latest" }),
      nonceClient.getTransactionCount({ address: getAddress(wallet), blockTag: "pending" }),
    ]);
    if (pendingNonce > minedNonce) {
      console.error("STUCK    " + (pendingNonce - minedNonce) + " transaction(s) of this wallet are pending on chain " + onlyChain + " (nonce " + minedNonce + " next to mine, " + pendingNonce + " sent).");
      console.error("         Nothing new can be mined behind them, so no trade is executed. Clear them first:");
      console.error("         npm run unstick -- --expect-account " + getAddress(wallet) + " --chain " + onlyChain + " --dry-run");
      process.exit(3);
    }
  }
  const onChain = pending.filter((p) => onlyChain === undefined || Number(p.chain) === onlyChain);
  // A trade a pass queued is that pass's to decide on until its report is written. Before then the pass may still be
  // running, or may have ended without deciding, and the cycle then files it stale and runs the pass again: sending it
  // here (from the human's click, say) would trade those markets twice in one cycle, once undecided. The pass's own
  // executor, and cycle.ts resuming it, run only once its report is there. A trade queued from chat has no pass.
  const undecided = (p: Item) => !!p.pass && !existsSync(path.join(ROOT, ".passes", p.pass, "report.md"));
  const waiting = onChain.filter((p) => !tooOld(p) && undecided(p));
  const todo = onChain.filter((p) => !waiting.includes(p));
  if (!todo.length) console.log((waiting.length ? "nothing to send" : "nothing queued") + (onlyChain !== undefined ? " on chain " + onlyChain : "") + ".");
  else
    console.log(
      "EXECUTE  " + model + "  wallet " + getAddress(wallet) + "  " + todo.length + " pending" + (onlyChain !== undefined ? " on chain " + onlyChain : "") + "  " +
        (dryRun ? "(dry run: every trade with --dry-run, nothing sent)" : approving ? "(you approve each one, then confirm it in your wallet)" : "(LIVE: --yes)"),
    );
  if (waiting.length)
    console.log("WAITING  " + waiting.length + " item(s) queued by a pass that has not written its report (" + [...new Set(waiting.map((p) => p.pass))].join(", ") + "): left pending, not sent; that pass decides them");
  // --unchanged-within: every market's prices are compared with what they were when its item was queued, all of
  // them before the first trade, so this run's own fills cannot count as the market having moved
  const tolerance = args["unchanged-within"] !== undefined ? Number(args["unchanged-within"]) : undefined;
  const repriced = new Map<string, string>();
  if (tolerance !== undefined) {
    const seen = new Map<string, (number | null)[] | undefined>();
    let checked = 0;
    for (const item of todo) {
      if (tooOld(item)) continue;
      checked++;
      const key = item.chain + ":" + item.market.toLowerCase();
      if (!seen.has(key)) seen.set(key, await pricesNow(item.market, item.chain));
      const moved = largestMove(item.prices, seen.get(key));
      if (moved === undefined || moved > tolerance) {
        repriced.set(item.id, item.prices ? (moved === undefined ? "its prices could not be read again" : "an outcome moved " + (moved * 100).toFixed(1) + " points since it was queued (limit " + (tolerance * 100).toFixed(1) + ")") : "no prices were recorded when it was queued");
      }
    }
    console.log("PRICES   " + (checked - repriced.size) + " item(s) at the prices they were queued at, " + repriced.size + " not" + (todo.length > checked ? "; " + (todo.length - checked) + " not read, being too old or queued before --queued-since (filed stale below)" : ""));
  }
  let ran = 0;
  let asked = 0;
  let stopAsking = false;
  for (const item of todo) {
    if (ran >= max || stopAsking) break;
    const old = tooOld(item);
    // a dry run passes --account so the trade command plans without opening a signer tab
    const tradeArgs =
      item.kind === "unwind"
        ? ["run", "unwind", "--", item.market, "--chain", String(item.chain), ...(item.sets ? ["--sets", item.sets] : []), "--expect-account", getAddress(wallet), ...(dryRun ? ["--account", getAddress(wallet), "--dry-run"] : ["--yes"])]
        : ["run", "trade", "--", item.market, "--chain", String(item.chain), "--outcome", String(item.outcome), "--route", item.route, "--size", item.size, "--expect-account", getAddress(wallet), ...(item.allowAdd ? ["--allow-add"] : []), ...(dryRun ? ["--account", getAddress(wallet), "--dry-run"] : ["--yes"])];
    let result: Executed;
    if (old) {
      result = { ...item, executedAt: new Date().toISOString(), status: "stale", reason: old };
      console.log("  stale    " + item.id + "  " + result.reason);
    } else if (repriced.has(item.id)) {
      result = { ...item, executedAt: new Date().toISOString(), status: "repriced", reason: repriced.get(item.id) + ": not traded, the market needs a new pass" };
      console.log("  repriced " + item.id + "  " + result.reason);
    } else {
      if (approving) {
        console.log("");
        asked++;
        console.log("──────── trade " + asked + " of " + todo.filter((p) => !tooOld(p) && !repriced.has(p.id)).length + " ────────");
        for (const l of await describeForApproval(item)) console.log(l);
        const a = await ask("Approve this trade? [y = yes, n = decline it, q = stop and keep the rest waiting] ");
        if (a === "q") {
          stopAsking = true;
          break;
        }
        if (a !== "y") {
          const declined: Executed = { ...item, executedAt: new Date().toISOString(), status: "declined", reason: "declined by the human at the approval prompt" };
          if (!dryRun) {
            pending = pendingNow(pending).filter((p) => p.id !== item.id);
            writeItems(PENDING, pending);
            appendItem(EXECUTED, declined);
          }
          console.log("  declined " + item.id + (dryRun ? "  (dry run: left in the queue)" : ""));
          continue;
        }
        if (!dryRun) console.log("Sending it to your wallet: confirm each transaction there (a split or fade asks more than once).");
      }
      console.log("");
      console.log("  running  npm " + tradeArgs.join(" "));
      let r: { status: number | null; error?: Error };
      let out: string;
      if (approving) {
        const live = await runLive(tradeArgs, approveEnv());
        r = live;
        out = live.out;
      } else {
        const [command, commandArgs] = direct(tradeArgs);
        const sync = spawnSync(command, commandArgs, { cwd: ROOT, encoding: "utf8", env: process.env, timeout: 15 * 60_000, windowsHide: true });
        r = sync;
        out = (sync.stdout ?? "") + (sync.stderr ?? "");
        process.stdout.write(out.split("\n").map((l) => "    | " + l).join("\n") + "\n");
      }
      const logMatch = out.match(/^LOG\s+(.+)$/m);
      // A trade that sent a transaction but could not read its receipt is NOT a failure: the transaction may well
      // have executed (one did, while the public RPC was refusing reads). Record it as unverified with the hash,
      // so nobody reads "failed" and trades again; the next pass sees the real position through `portfolio`.
      const unverified = out.match(/Transaction (0x[0-9a-fA-F]{64}) was submitted, but its receipt could not be verified/);
      result = { ...item, executedAt: new Date().toISOString(), status: dryRun ? "dry-run" : r.status === 0 ? "done" : unverified ? "unverified" : "failed", exitCode: r.status ?? undefined, log: logMatch?.[1]?.trim() };
      if (unverified) result.reason = "transaction " + unverified[1] + " was SENT but its receipt could not be read (RPC refused); it may have executed. Verify the hash and the wallet's position before assuming anything.";
      else if (r.status !== 0 && approving && /user rejected|user denied|rejected the request|denied transaction/i.test(out)) {
        // a no in the wallet is a decision, not a fault: nothing of this trade was sent past the rejected step
        result.status = "declined";
        result.reason = "rejected in the wallet" + (/hash\s+0x[0-9a-f]{64}/i.test(out) ? " after an earlier step had been sent: check the wallet's position" : "");
      } else if (r.status !== 0) result.reason = "trade exited " + r.status + (r.error ? ": " + r.error.message : "");
      ran++;
    }
    if (!dryRun || result.status === "stale" || result.status === "repriced") {
      // a live run or a stale item leaves the queue; a dry run keeps it so the human can still execute it
      pending = pendingNow(pending).filter((p) => p.id !== item.id);
      writeItems(PENDING, pending);
      appendItem(EXECUTED, result);
    }
    if (result.status === "failed") console.log("  FAILED   " + item.id + "  " + result.reason + "  (see " + (result.log ?? "the output above") + ")");
  }
  if (!stopAsking) await redeemSweep(onlyChain ?? defaultChain, dryRun, approving);
  console.log("");
  console.log("done. " + pendingNow(pending).length + " still pending. `npm run queue -- list` shows the record; `npm run portfolio -- --account " + getAddress(wallet) + (onlyChain !== undefined && onlyChain !== defaultChain ? " --chain " + onlyChain + " --scope" : "") + "` shows the book.");
  process.exit(0);
}

if (cmd === "redeem") {
  const dryRun = !!args["dry-run"];
  const yes = !!args.yes;
  if (!dryRun && !yes) {
    console.error("redeem needs --dry-run or --yes.");
    process.exit(2);
  }
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error("LIQUIDITY_WALLET is not set in .env: the executor refuses to guess which wallet it is redeeming for.");
    process.exit(2);
  }
  const why = yes ? cannotSendUnattended() : undefined;
  if (why) {
    // approve mode: nothing to do unattended; `npm run approve` offers each redemption to your wallet
    console.log(botMode() === "approve" ? "Approve mode: resolved markets are collected with your wallet when you run `npm run approve`." : why);
    process.exit(botMode() === "approve" ? 0 : 2);
  }
  if (yes && !takeExecutorLock()) process.exit(4);
  await redeemSweep(args.chain !== undefined ? Number(args.chain) : defaultChain, dryRun);
  process.exit(0);
}

console.error("unknown command: " + cmd + ". Use add, add-unwind, list, note, execute or redeem.");
process.exit(2);
