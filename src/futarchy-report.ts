/**
 * `npm run market -- <futarchy proposal> --chain 1` lands here (market-report.ts hands a futarchy proposal over).
 *
 * Step 0 for a decision market: what it is and where it stands, every answer's conditional price against the asset's own spot price,
 * by which rules the oracle's answer becomes final, who has traded, and how deep each pool really is in both directions. Read-only.
 */
import { formatUnits, parseUnits, type Address, type PublicClient } from "viem";
import { swapHistory } from "./activity.js";
import type { Args } from "./args.js";
import type { ChainId } from "./config.js";
import { describe, oracleTerms, tradedLines } from "./describe.js";
import { defaultSizes } from "./futarchy-plan.js";
import { fmtAmount, fmtPrice, futarchySnapshot, indexedSwaps, pctVs, readSpot, swapAt } from "./futarchy.js";
import { asRecorded } from "./market-state.js";
import { usdPerToken } from "./money.js";
import { quoteAll } from "./pools.js";
import { botMode } from "./settings.js";
import { needsOf, readLine } from "./skill-files.js";
import { poolsIn, whyNoNew } from "./snapshot.js";

export async function futarchyMarketReport(client: PublicClient, chainId: ChainId, proposal: Address, args: Args): Promise<void> {
  const snap = await futarchySnapshot(client, chainId, proposal), M = snap.money, A = snap.asset, pools = poolsIn(snap);
  // the site's own index is the quickest and names the wallets; Seer's public one knows some proposals, and then the chain says the rest
  const [spot, history, usdMoney] = await Promise.all([
    readSpot(client, chainId, A, M).catch(() => ({ venues: [], reference: undefined })),
    indexedSwaps(chainId, pools).catch(() => swapHistory(client, chainId, pools)).catch((e: Error) => e),
    usdPerToken(client, chainId, M.address).then((x) => x.usd).catch(() => undefined),
  ]);
  const plain = spot.reference?.price, unattended = botMode() === "budget";
  console.log(describe(snap, { unattended, spot }));
  console.log("");
  for (const l of oracleTerms(snap)) console.log(l);
  console.log("");
  console.log("SPOT     What one " + A.symbol + " costs without any condition:" + (spot.venues.length ? "" : " no pool or price feed says it."));
  for (const v of spot.venues) console.log("         " + v.name.padEnd(38) + fmtPrice(v.price) + " " + M.symbol + "   " + (v.moneyDepth ? "holds " + v.moneyDepth.toFixed(3) + " " + M.symbol : "a price feed") + "   " + v.address + (v === spot.reference ? "   <- the one used here" : ""));
  if (spot.venues.length && !spot.reference) console.log("         None of these holds enough to be trusted. Give your own prices (--price), not --impact.");
  console.log("");
  if (history instanceof Error) console.log("TRADED   The pools' swaps could not be read: " + history.message.split("\n")[0]);
  else for (const l of tradedLines(snap, history)) console.log(l);
  if (whyNoNew(snap, unattended)) {
    const { levels, dead } = asRecorded(snap.path).path, me = proposal + " --chain " + chainId;
    console.log("");
    console.log(levels[levels.length - 1].payouts && dead === undefined ? "NEXT     Whoever holds a token that won: npm run redeem -- " + me : "NEXT     Whoever holds tokens of it looks for the way out with: npm run unwind -- " + me + " --dry-run");
    return;
  }

  const sizes = (args.sizes !== undefined ? String(args.sizes).split(",").map(Number) : defaultSizes(usdMoney, chainId).slice(0, 8)).filter((n) => n > 0);
  const priced = snap.boards[0].prices.flatMap((price, i) => (price === undefined ? [] : [{ i, price }]));
  const asks = priced.flatMap(({ i, price }) => sizes.map((size) => ({ i, price, size, money: parseUnits(fmtAmount(size, 12), M.decimals), asset: parseUnits(fmtAmount(size / price), A.decimals) })));
  const quotes = await quoteAll(client, chainId, asks.flatMap((a) => [swapAt(snap, a.i, "buy", { amountIn: a.money }), swapAt(snap, a.i, "sell", { amountIn: a.asset })]));
  const num = (x: bigint, decimals: number) => Number(formatUnits(x, decimals));
  for (const { i, price } of priced) {
    console.log("");
    console.log("DEPTH    \"" + snap.answers[i] + "\"   the pool's price is " + fmtPrice(price) + " " + M.symbol + " for one " + A.symbol + (plain ? "  (" + pctVs(price, plain) + " against the plain price)" : ""));
    console.log("  size (" + M.symbol + ")   BUY " + A.symbol + ": gets " + A.symbol.padEnd(12) + " on average   vs pool  vs plain    SELL " + A.symbol + " worth that: gets " + M.symbol.padEnd(8) + " on average   vs pool  vs plain");
    asks.forEach((a, k) => {
      if (a.i !== i) return;
      const buy = quotes[2 * k], sell = quotes[2 * k + 1], paid = buy.fills ? num(buy.amountIn, M.decimals) / num(buy.amountOut, A.decimals) : undefined, got = sell.fills ? num(sell.amountOut, M.decimals) / num(sell.amountIn, A.decimals) : undefined;
      console.log(
        "  " + fmtAmount(a.size).padStart(10) +
          "   " + (paid ? fmtAmount(num(buy.amountOut, A.decimals)) : "too big").padStart(16) + "  " + fmtPrice(paid).padEnd(11) + "  " + pctVs(paid, price).padStart(7) + "  " + pctVs(paid, plain).padStart(7) +
          "     " + (got ? fmtAmount(num(sell.amountOut, M.decimals)) : "too big").padStart(28) + "  " + fmtPrice(got).padEnd(11) + "  " + pctVs(got, price).padStart(7) + "  " + pctVs(got, plain).padStart(7),
      );
    });
  }
  console.log("");
  console.log(readLine(needsOf("futarchy", false)));
  console.log("NEXT     For each answer you have a view on: its chance, and what one " + A.symbol + " is worth in " + M.symbol + " if it wins. Then, with the numbers of the answers:");
  console.log("         npm run plan -- " + proposal + " --chain " + chainId + ' --own "0=<chance>,1=<chance>" --price "0=<' + M.symbol + '>,1=<' + M.symbol + '>" --weight <0 to 1> --bankroll <' + M.symbol + "> [--asset-bankroll <" + A.symbol + ">]");
  console.log("         or --impact \"0=8,1=-3\" in place of --price: how many percent above or below its price now.");
}
