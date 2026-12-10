/**
 * `npm run setup`   a few questions, then this folder's .env is written (no key ever goes in it)
 *
 * The same without questions, which is what an AI assistant setting the bot up for you runs:
 *   npm run setup -- --mode approve --wallet 0xYOURS --markets "<link> <link>" --ai claude --schedule no
 *   npm run setup -- --mode budget --markets "<link>" --bankroll 20 --max-trade 5 --max-daily 10 --ai claude --schedule yes
 *
 * Options: --mode approve|budget   --wallet 0x..   --markets "<app.seer.pm links or addresses>"   --bankroll <x>
 *          --max-trade <x>   --max-daily <x>   --ai claude|codex   --schedule yes|no   --times 11:00,21:00
 *          --shortcut yes|no (approve mode's desktop shortcut, default yes)   --yes
 * --yes takes the default for anything not given instead of asking. In budget mode it makes the bot wallet when this
 * folder has none (npm run wallet -- new does the same); in approve mode --wallet is your own wallet's address.
 */
import "./settings.js";
import { spawnSync } from "node:child_process";
import path from "node:path";
import readline from "node:readline/promises";
import { getAddress, isAddress, type Address } from "viem";
import { parseArgs } from "./args.js";
import { canSignFor, keyFile, newBotKey } from "./botkey.js";
import { getPublicClient } from "./clients.js";
import { CHAINS, parseChainId } from "./config.js";
import { ENV_FILE, ROOT, setEnvValues } from "./envfile.js";
import { readMarket } from "./market-view.js";
import { fetchSeerMarket, parseMarketRef } from "./seer-api.js";

const args = parseArgs(process.argv.slice(2));
const interactive = !args.yes && !!process.stdin.isTTY;
const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : undefined;
const chainId = parseChainId((args.chain as string | undefined) ?? process.env.CHAIN_ID ?? "100");
const win = process.platform === "win32";

async function ask(question: string, given: unknown, fallback: string): Promise<string> {
  if ((given !== undefined && given !== true) || !rl) {
    const value = given !== undefined && given !== true ? String(given).trim() : fallback;
    console.log(question + ": " + value);
    return value;
  }
  const a = (await rl.question(question + (fallback ? " [" + fallback + "]" : "") + ": ")).trim();
  return a || fallback;
}
function fail(why: string): never {
  console.error("\n" + why);
  rl?.close();
  process.exit(2);
}
const positive = (v: string, name: string) => (Number(v) > 0 ? String(Number(v)) : fail(name + " must be a number above 0; got " + v + "."));

console.log("Seer trading bot setup. Answers go into " + ENV_FILE + " (no key goes in it). Enter keeps the [default].\n");

// ------------------------------------------------------------------ 1. mode
console.log("1. How should the bot trade?");
console.log("   approve  it proposes trades; you approve each one in your own browser wallet (nothing moves without you)");
console.log("   budget   it trades by itself from a small wallet made only for it, within the limits you set");
const mode = (await ask("   Mode", args.mode, process.env.BOT_MODE === "budget" ? "budget" : "approve")).toLowerCase();
if (mode !== "approve" && mode !== "budget") fail("Mode must be approve or budget.");

// ------------------------------------------------------------------ 2. wallet
console.log("\n2. Wallet");
let wallet: Address;
if (mode === "approve") {
  const w = await ask("   Your wallet address (the account in Rabby or MetaMask that will trade)", args.wallet, process.env.LIQUIDITY_WALLET ?? "");
  if (!isAddress(w, { strict: false })) fail("That is not a wallet address (0x followed by 40 characters).");
  wallet = getAddress(w);
} else {
  const current = (args.wallet as string | undefined) ?? process.env.LIQUIDITY_WALLET;
  if (current && isAddress(current, { strict: false }) && canSignFor(current)) {
    wallet = getAddress(current);
    console.log("   Bot wallet " + wallet + " (its key is already on this PC)");
  } else if (args.wallet !== undefined) {
    fail("There is no key for " + String(args.wallet) + " on this PC. Leave --wallet out and setup makes a new bot wallet.");
  } else if (!win) {
    fail("Budget mode on this machine needs Windows (its key is stored with Windows data protection). In the cloud, follow CLOUD.md.");
  } else {
    const made = newBotKey();
    wallet = made.address;
    console.log("   Made a new bot wallet: " + wallet);
    console.log("   Its key is at " + made.file + ", encrypted for your Windows account. It is never shown to the AI.");
  }
}

// ------------------------------------------------------------------ 3. markets
console.log("\n3. Which markets? Paste Seer market links (app.seer.pm/markets/100/...), separated by spaces or commas.");
const client = getPublicClient(chainId);
let addresses: Address[] = [];
for (let tries = 0; !addresses.length; tries++) {
  const raw = await ask("   Markets", tries ? undefined : args.markets, process.env.PASS_MARKET_LIST ?? "");
  const refs = raw.split(/[\s,]+/).filter(Boolean);
  if (!refs.length) fail("The bot needs at least one market.");
  const found: Address[] = [];
  let bad = 0;
  for (const ref of refs) {
    try {
      const parsed = parseMarketRef(ref);
      if (parsed.chainId && Number(parsed.chainId) !== Number(chainId)) throw new Error("it is on chain " + parsed.chainId + ", and this bot trades " + CHAINS[chainId].name + " (chain " + chainId + ")");
      const address = isAddress(parsed.idOrSlug, { strict: false }) ? getAddress(parsed.idOrSlug) : ((await fetchSeerMarket(chainId, parsed.idOrSlug))?.id as Address | undefined);
      if (!address) throw new Error("Seer does not know this market");
      const info = await readMarket(client, chainId, getAddress(address));
      console.log("   ok  " + info.marketName.slice(0, 100));
      found.push(getAddress(address));
    } catch (e) {
      bad++;
      console.log("   ??  " + ref + ": " + (e as Error).message.split("\n")[0]);
    }
  }
  if (bad && !rl) fail("Fix the market(s) above and run setup again.");
  if (!bad) addresses = [...new Set(found)];
  else console.log("   Try again with the ones that work, or correct them.");
}

// ------------------------------------------------------------------ 4. limits
console.log("\n4. Limits, in sDAI. The bot never plans with more than the first, never trades more than the second at once" + (mode === "budget" ? ", and never spends more than the third in a day." : "."));
const bankroll = positive(await ask("   Most it may plan with (BANKROLL_MAX)", args.bankroll, process.env.BANKROLL_MAX ?? "20"), "BANKROLL_MAX");
const maxTrade = positive(await ask("   Most per trade (MAX_TRADE)", args["max-trade"], process.env.MAX_TRADE ?? "5"), "MAX_TRADE");
const maxDaily = mode === "budget" ? positive(await ask("   Most per 24 hours (MAX_DAILY)", args["max-daily"], process.env.MAX_DAILY ?? "10"), "MAX_DAILY") : process.env.MAX_DAILY ?? "10";

// ------------------------------------------------------------------ 5. the AI
console.log("\n5. Which AI does the research? claude (Claude Code) or codex (Codex CLI).");
const ai = (await ask("   AI", args.ai, process.env.PASS_COMMAND?.startsWith("codex") ? "codex" : "claude")).toLowerCase();
if (ai !== "claude" && ai !== "codex") fail("AI must be claude or codex.");
const passCommand = ai === "claude" ? "claude -p --allowedTools Bash,Read,Grep,Glob,WebFetch,WebSearch,Write" : "codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check";
const installed = spawnSync(win ? "where" : "which", [ai], { encoding: "utf8", windowsHide: true }).status === 0;
if (!installed) console.log("   " + ai + " is not installed yet: " + (ai === "claude" ? "npm install -g @anthropic-ai/claude-code, then run `claude` once to sign in." : "npm install -g @openai/codex, then `codex login`."));

// ------------------------------------------------------------------ 6. schedule
let schedule = "no";
let times = String(args.times ?? process.env.CYCLE_STARTS ?? "11:00,21:00");
if (win) {
  console.log("\n6. Run by itself twice a day (Windows Task Scheduler, no window opens)?");
  schedule = (await ask("   Schedule (yes or no)", args.schedule, "yes")).toLowerCase().startsWith("y") ? "yes" : "no";
  if (schedule === "yes") times = await ask("   At what times (24h, comma-separated)", args.times, times);
}
rl?.close();

// ------------------------------------------------------------------ write it down
setEnvValues({
  BOT_MODE: mode,
  CHAIN_ID: String(chainId),
  LIQUIDITY_WALLET: wallet,
  PASS_MARKET_LIST: addresses.join(","),
  BANKROLL_MAX: bankroll,
  MAX_TRADE: maxTrade,
  MAX_DAILY: maxDaily,
  PASS_COMMAND: passCommand,
  CYCLE_STARTS: times,
});
console.log("\nSaved to " + ENV_FILE + ".");

if (schedule === "yes") {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "schedule.ps1"), "-DailyAt", times], { cwd: ROOT, stdio: "inherit", windowsHide: true });
  if (r.status !== 0) console.log("Scheduling did not work (see above). You can run it later: powershell -ExecutionPolicy Bypass -File scripts\\schedule.ps1");
}
const shortcut = win && mode === "approve" && !/^n/i.test(String(args.shortcut ?? "yes"));
if (shortcut) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "approve-shortcut.ps1")], { cwd: ROOT, stdio: "inherit", windowsHide: true });
  if (r.status !== 0) console.log("Could not make the desktop shortcut; run npm run approve instead.");
}

// ------------------------------------------------------------------ what now
console.log("\nDone. Next:");
if (mode === "budget") {
  console.log("  1. Send the bot wallet " + wallet + " a small budget in sDAI (about " + bankroll + ") and 0.1 xDAI for gas, on Gnosis.");
  console.log("     Only what you are OK losing. `npm run wallet -- status` shows what it holds; `npm run wallet -- withdraw` sends it back.");
} else {
  console.log("  1. Keep some sDAI and a little xDAI for gas in " + wallet + " on Gnosis. Nothing moves without your OK.");
}
console.log("  2. Try one research run now, which sends nothing: npm run pass");
console.log("     It writes a report in .passes\\ and queues the trades it would make (npm run queue -- list).");
console.log(
  "  3. " +
    (mode === "approve"
      ? "Approve or decline them: npm run approve" + (shortcut ? " (or the 'Approve Seer trades' shortcut on your desktop)" : "")
      : schedule === "yes"
        ? "From now on it runs at " + times + " and sends its own trades within your limits."
        : "To let it send trades by itself: npm run pass -- --execute (or schedule it: scripts\\schedule.ps1)."),
);
if (mode === "budget" && canSignFor(wallet)) console.log("\nThe bot key stays at " + keyFile(wallet) + ". `npm run wallet -- export` shows it, to keep a backup.");
process.exit(0);
