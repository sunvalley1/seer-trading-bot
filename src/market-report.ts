/**
 * `npm run market -- <link | address | slug> [--chain 10] [--sizes 1,5,25] [--activity-timeout 60]`
 *
 * What to look at before forming any opinion: what the market is and pays, where it stands and which answer stands at the oracle, the
 * prices in its pools, who has traded there, how deep each pool really is (what a size would cost), what a complete set would bring,
 * for a market that nobody trades itself which ones are traded in its place, and which text of the skill its kind needs.
 *
 * Read-only. Sends nothing, signs nothing. What one source does not say is said to be missing, and the rest is printed all the same.
 */
import "./env.js";
import type { PublicClient } from "viem";
import { ScanTimeout, blockBefore, swapHistory } from "./activity.js";
import { getPublicClient } from "./clients.js";
import { depthLines, groupLines, setLines } from "./depth.js";
import { describe, oracleTerms, tooSmall, tradedLines } from "./describe.js";
import { dollarsInOne } from "./entry.js";
import { readOrEnd } from "./estimate.js";
import { ifFutarchy } from "./futarchy.js";
import { beside } from "./groups.js";
import { marketFromArgs } from "./market-ref.js";
import { asRecorded, whyNot } from "./market-state.js";
import { cleanName } from "./names.js";
import { fetchSeerMarket } from "./seer-api.js";
import { botMode } from "./settings.js";
import { needsOf, readLine } from "./skill-files.js";
import { poolsIn, readMarketSnapshot, whyNoNew } from "./snapshot.js";

const args = readOrEnd({ flags: [], values: ["activity-timeout"], lists: ["sizes"] }), [ref] = args._;
if (!ref) {
  console.error("usage: npm run market -- <link> [--chain 10] [--sizes 1,5,25,100] [--activity-timeout 60]");
  process.exit(2);
}
const sizes = args.sizes === undefined ? [1, 5, 10, 25, 50, 100] : String(args.sizes).split(/[\s,]+/).filter(Boolean).map(Number), budget = Number(args["activity-timeout"] ?? 60);
if (!sizes.length || sizes.length > 12 || !sizes.every((x) => x >= 0.000001 && x < 1e9) || !(budget >= 0)) {
  console.error("--sizes takes up to 12 amounts, such as --sizes 1,5,25, and --activity-timeout a number of seconds.");
  process.exit(2);
}
const found = await marketFromArgs(ref, args), { chainId } = found;
await ifFutarchy(found, args, async (c, id, proposal) => (await import("./futarchy-report.js")).futarchyMarketReport(c, id, proposal, args));
const client = getPublicClient(chainId, args.rpc as string | undefined) as PublicClient, unattended = botMode() === "budget";
const why = (e: unknown) => ((e as Error)?.message || String(e)).split("\n")[0].replace(/\.$/, "");
const snap = await readMarketSnapshot(client, chainId, found.address).catch((e) => {
  console.error("This market could not be read: " + why(e) + ".");
  process.exit(1);
}); // prettier-ignore
/** A source that takes longer than this is not waited for. */
const PATIENCE = 45;
const inTime = <T>(work: Promise<T>, seconds = PATIENCE): Promise<T> => Promise.race([work, new Promise<never>((_, no) => setTimeout(() => no(new Error("there was no answer within " + seconds + " seconds")), seconds * 1000).unref())]);
const no = whyNoNew(snap, unattended);
// nearly all open markets on Base have pools with a few cents in them: whoever is told that a position can be opened there looks for an opinion in vain
const most = no ? undefined : await inTime(dollarsInOne(client, snap), 15).catch(() => undefined), small = most === undefined ? undefined : tooSmall(most);
console.log(describe(snap, { unattended, most }));

// ---- everything else is asked for at the same time, and printed in this order
/** Lines, or one line that says what is missing. */
const part = (work: Promise<string[]>, missing: string): Promise<string[]> => work.catch((e) => [missing + why(e) + "."]);
const none = Promise.resolve<string[]>([]), closed = whyNot(snap.state, false), boards = no ? [] : snap.boards.filter((b) => b.best.some(Boolean));
// what only Seer's website has: its category, when the market was made, the question as the oracle got it
const site = inTime(fetchSeerMarket(chainId, found.address));

const siteLines = site.then((api) => {
  if (!api) return ["SITE     Seer's website has no record of this market yet."];
  const asked = api.encodedQuestions ?? [];
  return [
    "SITE     Category " + cleanName((api.categories ?? []).join(", ")) + "; checked by the community: " + cleanName(api.verification?.status?.replaceAll("_", " ") ?? "not said", 40) + ". The oracle was asked this:",
    ...asked.slice(0, 3).map((q) => "         " + cleanName(q.replaceAll("\u241f", " | "), 2000)),
    ...(asked.length > 3 ? ["         and " + (asked.length - 3) + " more like these, one for each outcome."] : []),
  ];
});
// The pools' own swaps since the market was made say whether a price is anybody's opinion but its maker's. The index knows them in
// seconds; without it the logs are read, which takes minutes for an old market, so that has a limit (--activity-timeout, 0 for none).
const trades = async (): Promise<string[]> => {
  const pools = poolsIn(snap);
  if (!pools.length) return [];
  const fromBlock = async () => {
    const made = await site.then((api) => api?.blockTimestamp, () => undefined);
    return made ? blockBefore(client, made) : undefined;
  };
  try {
    return tradedLines(snap, await swapHistory(client, chainId, pools, { fromBlock, deadline: budget > 0 ? Date.now() + budget * 1000 : undefined }));
  } catch (e) {
    if (e instanceof ScanTimeout) return ["TRADED   Not counted: reading every swap since the market was made takes over " + budget + " seconds here (--activity-timeout 0 waits for it)."];
    throw e;
  }
};
const me = found.address + " --chain " + chainId, { levels, dead } = asRecorded(snap.path).path, settled = !!levels[levels.length - 1].payouts && dead === undefined;
const parts = [
  Promise.resolve(oracleTerms(snap)),
  part(siteLines, "SITE     Seer's website did not answer, so what it says is missing here: "),
  closed ? none : part(inTime(beside(client, chainId, snap.path, !no)).then((g) => groupLines(snap, g)), no ? "MARKETS  Whether people trade markets that depend on this one could not be found out: " : "PARTS    Whether this question goes on in other markets could not be found out: "),
  part(trades(), "TRADED   The pools' swaps could not be read: "),
  ...boards.map((b) => part(depthLines(client, snap, b, sizes), "DEPTH    What a size costs could not be found out: ")),
  ...boards.map((b) => part(setLines(client, snap, b), "SETS     The pools gave no quotes for complete sets: ")),
  Promise.resolve(no || small || settled ? [] : [readLine(needsOf(snap.type, snap.above.length > 0))]),
  Promise.resolve([
    settled ? "NEXT     Whoever holds a token that won: npm run redeem -- " + me
    : no || small ? "NEXT     Whoever holds tokens of it looks for the way out with: npm run unwind -- " + me + " --dry-run"
    : "NEXT     npm run plan -- " + me + " says which numbers it needs from you, and finds the trades that are worth making with them.",
  ]), // prettier-ignore
];
let read = false;
for (const lines of parts) {
  const some = await lines;
  if (!some.length) continue;
  // what the website says belongs to the oracle's lines, and what to do next to what to read for it
  if (!some[0].startsWith("SITE") && !(read && some[0].startsWith("NEXT"))) console.log("");
  read = some[0].startsWith("READ");
  some.forEach((l) => console.log(l));
}
process.exit(0);
