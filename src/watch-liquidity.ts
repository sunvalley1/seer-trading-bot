/**
 * npm run watch -- <market> [<market> ...] [--chain 10] [--interval 60] [--for 7200]
 *
 * Polls the outcome pools of one or more markets and exits the moment ANY of them has live liquidity
 * again. Whoever put the money into a pool can take all of it out: what stays is a price that looks normal, on
 * app.seer.pm an old figure of thousands, and nothing to trade against. If the money comes back before the event
 * closes, the time to trade may be short.
 *
 * A market that is settled, or whose question is closed, takes no new position whatever its pools hold: it is named with the
 * reason and not waited for.
 *
 * Exit codes: 0 = something became tradeable (details printed), 1 = the time budget ran out, there is nothing to wait for, or it could not
 * be read which market that is, 2 = what was typed has to be corrected.
 * Read-only; it signs nothing and sends nothing.
 */
import "./env.js";
import { formatUnits, type Address } from "viem";
import { chainArg } from "./args.js";
import { getPublicClient } from "./clients.js";
import type { ChainId } from "./config.js";
import { outcomeName } from "./describe.js";
import { amountArg, readOrEnd } from "./estimate.js";
import { MarketRefError, resolveMarket } from "./market-ref.js";
import { poolsIn, readSnapshots, whyNoNew, whyNoPool, type Snapshot } from "./snapshot.js";
import { count } from "./words.js";

const args = readOrEnd({ flags: [], values: ["interval", "for"] }, Infinity);
const refs = args._;
if (!refs.length) {
  console.error("usage: npm run watch -- <market> [<market> ...] [--chain 10] [--interval 60] [--for 7200]");
  process.exit(2);
}
function milliseconds(option: "interval" | "for", usual: number): number {
  try {
    return (amountArg(args, option, String(usual)) ?? usual) * 1000;
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}
const intervalMs = milliseconds("interval", 60);
const budgetMs = milliseconds("for", 7200);
const started = Date.now();

const chain = args.chain === undefined ? undefined : chainArg(args);
interface Target {
  chainId: ChainId;
  address: Address;
  name: string;
}
const targets: Target[] = [];
let mistyped = false;
for (const ref of refs) {
  try {
    const m = await resolveMarket(ref, { chain, rpc: args.rpc as string | undefined });
    if (m.kind === "futarchy") throw new Error("it is a futarchy proposal, which this command does not watch.");
    targets.push({ chainId: m.chainId, address: m.address, name: m.name });
  } catch (e) {
    mistyped ||= !(e instanceof MarketRefError && e.later);
    console.error("  ! " + ref + ": " + (e as Error).message);
  }
}
if (!targets.length) process.exit(mistyped ? 2 : 1);

console.log("WATCHING " + count(targets.length, "market") + " for liquidity, every " + intervalMs / 1000 + "s, for up to " + (budgetMs < 120_000 ? count(budgetMs / 1000, "second") : Math.round(budgetMs / 60_000) + " minutes"));
for (const t of targets) console.log("  " + t.address + "  " + t.name.slice(0, 84));
console.log("");

/** What can be traded with, one entry for each outcome that has a pool with money at its price. */
const pools = (s: Snapshot) => s.boards.flatMap((b) => b.best.flatMap((p, i) => (p ? [outcomeName(s.path.levels[s.path.levels.length - 1], i) + " " + p.price!.toFixed(4) + " (" + (p.quoteBalance === undefined ? "" : Number(formatUnits(p.quoteBalance, p.quote.decimals)).toFixed(2) + " ") + b.quote.symbol + ")"] : []))).join(" | ");

let cycle = 0;
/** The markets that take no new position, whatever is in their pools. */
const shut = new Set<Target>();
/** What was last said of a market: it is said once, not in every cycle. */
const said = new Map<Target, string>();
// it looks once in any case: that it took long to find out which market this is says nothing about its pools
do {
  cycle++;
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const live: Array<{ target: Target; pools: string }> = [];
  const summary: string[] = [];
  for (const chainId of new Set(targets.map((t) => t.chainId))) {
    const here = targets.filter((t) => t.chainId === chainId);
    // a chain that does not answer is not evidence of anything; it is just asked again in the next cycle
    const got = await readSnapshots(getPublicClient(chainId, args.rpc as string | undefined), chainId, here.map((t) => t.address)).catch((e: Error) => here.map(() => e));
    got.forEach((s, i) => {
      const target = here[i], why = s instanceof Error ? s.message.split("\n")[0] : whyNoNew(s, false), empty = !(s instanceof Error) && why === whyNoPool(poolsIn(s));
      summary.push(s instanceof Error ? "err" : !why ? "LIVE" : empty ? "dead" : "over");
      if (why && !empty && said.get(target) !== why) console.log("  " + target.address + "  " + why);
      if (why && !empty) said.set(target, why);
      else said.delete(target);
      if (why && !empty && !(s instanceof Error)) shut.add(target);
      else shut.delete(target);
      if (!(s instanceof Error) && !why) live.push({ target, pools: pools(s) });
    });
  }
  console.log(stamp + "  cycle " + cycle + "  [" + summary.join(" ") + "]");
  if (live.length) {
    console.log("");
    console.log("*** LIQUIDITY IS BACK ***");
    for (const { target, pools } of live) console.log("  " + target.address + "  " + target.name.slice(0, 60) + "\n      " + pools);
    console.log("");
    console.log("Re-run the plan immediately - these pools are thin and this may not last:");
    for (const { target } of live) console.log("  npm run plan -- " + target.address + " --chain " + target.chainId + " and your numbers");
    process.exit(0);
  }
  if (shut.size === targets.length) {
    console.log("");
    console.log("There is nothing to wait for: no new position can be opened in " + (targets.length === 1 ? "this market" : "these markets") + ", whatever is in the pools.");
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, intervalMs));
} while (Date.now() - started < budgetMs);
console.log("");
console.log("The time is up after " + count(cycle, "look") + ", and nothing can be traded yet. Run it again to go on watching.");
process.exit(1);
