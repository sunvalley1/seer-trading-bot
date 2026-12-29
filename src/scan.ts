/**
 * `npm run scan -- "<words of the question>" [--chain 10] [--all]`
 *
 * Which markets matching a pattern can actually be traded right now.
 *
 * This exists because the obvious sources lie. app.seer.pm reports `liquidityUSD` from its indexer, which can
 * stay stale for hours after the money has left, and an outcome pool that has been drained keeps its last
 * sqrt price forever - so a dead market still shows a plausible-looking price and a four-figure liquidity
 * number. The only trustworthy signal is the pool's own `liquidity`, read from the pool. That is what this
 * scans for, and it is the first thing to run before spending research effort on a market. A market that is
 * settled, or that hangs on an outcome which did not happen, is no candidate either, whatever its pools hold.
 *
 * Read-only.
 */
import "./env.js";
import { formatUnits, getAddress } from "viem";
import { chainArg, wordsArg } from "./args.js";
import { getPublicClient } from "./clients.js";
import { answerLine, outcomeName, pathLine } from "./describe.js";
import { readOrEnd } from "./estimate.js";
import { fmtAmount } from "./futarchy.js";
import { wordsOf } from "./kinds.js";
import { marketLink, refParts } from "./market-ref.js";
import { quoted } from "./names.js";
import { plainWords, searchSeerMarkets } from "./seer-api.js";
import { readSnapshots, whyNoNew, type MarketSnapshot, type Snapshot } from "./snapshot.js";
import { count } from "./words.js";

const args = readOrEnd({ flags: ["all"], values: [] }, Infinity);
const pattern = args._.join(" ").trim(), one = refParts(pattern);
if (!pattern) {
  console.error('usage: npm run scan -- "<words of the question, or a regular expression>" [--chain 10] [--all]');
  process.exit(2);
}
if (one.link || one.address) {
  console.error("scan looks for markets by the words of their questions. For one that you know already: npm run market -- <its link or address>");
  process.exit(2);
}
const chainId = chainArg(args);
const showAll = !!args.all;
const client = getPublicClient(chainId, args.rpc as string | undefined);

const words = wordsArg(pattern);
if (!plainWords(words)) console.log("Reading the names of all markets on this chain. On a slow line that takes a minute or two; plain words are quicker.");
const markets = await searchSeerMarkets(words, { chainId }).catch((e: Error) => {
  console.error("The names of the markets come from Seer's website, and it could not be read: " + e.message.replace(/\.$/, "") + ". Try again in a few minutes.");
  process.exit(1);
});
console.log("SCAN  " + words + "  on chain " + chainId + "  -  " + count(markets.length, "market") + " " + (markets.length === 1 ? "matches" : "match"));
console.log("");
if (!markets.length) {
  // whoever takes it for a search engine would believe that there is nothing on the topic
  console.log('No market on this chain has exactly that in its name. One word finds more than several in a row, and "one|another" finds either.');
  process.exit(0);
}

const live: MarketSnapshot[] = [];
const dead: string[] = [];
/** Markets whose state could NOT be established. Never folded into `dead`: "the RPC failed" is not "no liquidity". */
const unknown: string[] = [];

/** So many are read together. */
const PART = 60;
for (let i = 0; i < markets.length; i += PART) {
  const some = markets.slice(i, i + PART);
  let seen: Array<Snapshot | Error>;
  try {
    seen = await readSnapshots(client, chainId, some.map((m) => getAddress(m.id)));
  } catch (e) {
    unknown.push(...some.map((m) => quoted(m.marketName) + "   [" + (e as Error).message.split("\n")[0].slice(0, 100) + "]"));
    continue;
  }
  seen.forEach((s, k) => {
    const why = s instanceof Error ? s.message : whyNoNew(s, false);
    if (why === undefined) live.push(s as MarketSnapshot);
    else dead.push(quoted(some[k].marketName) + "   " + why + (some[k].liquidityUSD >= 1 ? "   (app.seer.pm says it has $" + some[k].liquidityUSD.toFixed(0) + " in its pools)" : ""));
  });
}

console.log("TRADEABLE (" + live.length + ") - a new position can be opened, and at least one outcome has a pool to trade in");
for (const s of live) {
  const path = pathLine(s.path);
  console.log("");
  console.log("  " + s.name.slice(0, 160));
  console.log("  " + marketLink(chainId, s.market, "market"));
  console.log("  " + wordsOf(s.path.levels[s.path.levels.length - 1]).short + (path ? "; " + path : ""));
  if (answerLine(s)) console.log("    " + answerLine(s));
  for (const b of s.boards) {
    const best = b.best.flatMap((p, i) => (p ? [outcomeName(s, i) + " " + fmtAmount(p.price!, 3)] : [])), money = b.pools.flat().reduce((sum, p) => sum + Number(formatUnits(p.quoteBalance ?? 0n, p.quote.decimals)), 0);
    if (best.length) console.log("    prices in " + (b.wholePath || path === undefined ? b.quote.symbol : "tokens of the market above") + ": " + best.slice(0, 10).join(" | ") + (best.length > 10 ? " | and " + (best.length - 10) + " more" : "") + "   (" + (money ? fmtAmount(money, 4) + " of that in the pools" : "how much is in the pools is not known") + ")");
  }
}
console.log("");
console.log("NOT TRADEABLE (" + dead.length + ")");
if (showAll) for (const d of dead) console.log("  " + d);
else if (dead.length) console.log("  (pass --all to list them with the reason)");
if (unknown.length) {
  console.log("");
  console.log("COULD NOT READ (" + unknown.length + ") - the RPC failed on these, so they are UNKNOWN, not dead. Re-run before concluding anything.");
  for (const u of unknown) console.log("  " + u);
}
console.log("");
console.log("Only the TRADEABLE list is worth researching. A drained pool keeps its last price, so a dead market");
console.log("still shows a normal-looking quote - and the indexed liquidity figure can lag reality by hours.");
process.exit(unknown.length && unknown.length === markets.length ? 1 : 0);
