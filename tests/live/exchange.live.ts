/**
 * Pools, quotes, swaps and swap history on the chains as they are now. Reads and simulations only, nothing is signed. No market is
 * named here: the ones looked at are those on Seer's list that have money in them when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Address, PublicClient } from "viem";
import { swapHistory } from "../../src/activity.js";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, SEER_INDEX, type ChainId } from "../../src/config.js";
import { erc20FullAbi } from "../../src/dex.js";
import { quoteAll, readPools, roomFor, swapFor, WHY, worstAt, type Order, type Quote } from "../../src/pools.js";
import { searchSeerMarkets } from "../../src/seer-api.js";
import { simulateSequence, stopReason, type PlannedCall } from "../../src/simulate.js";

/** Contracts that hold a lot of the money Seer's markets are made of: Balancer's vault and Spark's PSM3. */
const RICH: Record<ChainId, Address> = { 1: "0xBA12222222228d8Ba445958a75a0704d566BF2C8", 100: "0xBA12222222228d8Ba445958a75a0704d566BF2C8", 10: "0xe0F9978b907853F354d79188A3dEfbD41978af62", 8453: "0x1601843c5E9bC251A3272907010AFa41Fa18347E" }; // prettier-ignore
const coin = (address: Address) => ({ address, decimals: 18 }); // right for every token of Seer's own markets
const whole = (x: bigint) => (Number(x) / 1e18).toPrecision(5);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  const name = CHAIN_SHORT[chain].padEnd(9);
  const client = getPublicClient(chain) as PublicClient;
  // root markets, so that the money is the chain's own collateral
  const found = (async () => {
    const markets = (await searchSeerMarkets(/./, { chainId: chain, maxPages: 6 })).filter((m) => m.wrappedTokens?.length && /^0x0+$/.test(m.parentMarket?.id ?? "0x0")).slice(0, 300);
    const t = Date.now();
    const lists = await readPools(client, chain, markets.flatMap((m) => m.wrappedTokens.map((token) => ({ token: coin(token), quotes: [coin(m.collateralToken)] }))));
    const pools = lists.flat();
    console.log("  " + name + lists.length + " outcomes of " + markets.length + " markets: " + pools.length + " pools, " + pools.filter((p) => p.live).length + " live, read in " + (Date.now() - t) + " ms");
    return pools;
  })();

  test("a swap on " + CHAIN_SHORT[chain] + " gives what was quoted, on every kind of pool", { timeout: 240_000 }, async () => {
    const live = (await found).filter((p) => p.live && p.price! > 0.02 && p.price! < 0.98);
    for (const venue of ["swapr", "univ3", "univ4"] as const) {
      // the deepest one that takes sales, too: some have all of their liquidity on one side of the price
      const deepest = live.filter((p) => p.venue === venue).sort((a, b) => (a.liquidity < b.liquidity ? 1 : -1)).slice(0, 8);
      if (!deepest.length) continue;
      const room = await roomFor(client, chain, deepest.flatMap((pool) => (["buy", "sell"] as const).map((side) => ({ pool, side, worst: worstAt(pool, side, 0.05) }))));
      const sizes = deepest.map((_, i) => { const [buy, sell] = [room[2 * i], room[2 * i + 1]], size = min(buy.amountIn, 10n ** 18n); return { size, tokens: buy.amountIn ? (buy.amountOut * size) / buy.amountIn : 0n, sells: sell.amountIn }; }); // prettier-ignore
      const best = sizes.findIndex((x) => x.tokens && x.sells >= x.tokens / 3n), pool = deepest[best];
      assert.ok(pool, "none of the " + deepest.length + " deepest pools of " + venue + " takes both a purchase and a sale");
      const [T, Q, me] = [pool.token.address, pool.quote.address, RICH[chain]], { size, tokens } = sizes[best];
      const order = (side: "buy" | "sell", o: Pick<Order, "amountIn" | "amountOut">, slippage = 0.05): Order => ({ pool, side, worst: worstAt(pool, side, slippage), ...o });
      const orders = [order("buy", { amountIn: size / 2n }), order("buy", { amountOut: tokens / 4n }), order("sell", { amountIn: tokens / 4n }, 0.08), order("sell", { amountOut: size / 8n }, 0.08), order("buy", { amountIn: 10n ** 30n }), order("sell", { amountIn: 10n ** 30n })];
      const quotes = await quoteAll(client, chain, orders);
      assert.deepEqual(quotes.slice(4).map((q) => q.why), ["size", "size"], "more than the pool has is refused, not filled in part");
      const steps = (q: Quote): PlannedCall[] => { const s = swapFor(chain, q, me, 0.2); return [{ label: "approve", address: s.approve.token, abi: erc20FullAbi, functionName: "approve", args: [s.approve.spender, s.approve.amount] }, { label: q.order.side, ...s }]; }; // prettier-ignore
      for (const [i, q] of quotes.slice(0, 4).entries()) {
        assert.ok(q.fills, q.order.side + ": " + WHY[q.why ?? "size"]);
        // A sale needs something to sell, so it comes after a purchase, and at the better price that one leaves: after the smaller of the two.
        // The larger one lifts the price of a pool with little in it by 5%, and what brings so much more than its quote is not sent (simulate.ts).
        const before = i < 2 ? [] : steps(quotes[1]);
        const [sim, first] = await Promise.all([simulateSequence(client, me, [...before, ...steps(q)]), simulateSequence(client, me, before)]);
        assert.equal(stopReason(sim), undefined);
        const change = (t: Address) => (sim.changes[t.toLowerCase()] ?? 0n) - (first.changes[t.toLowerCase()] ?? 0n);
        const [paid, got] = i < 2 ? [-change(Q), change(T)] : [-change(T), change(Q)];
        console.log("  " + name + venue.padEnd(6) + (q.order.side + " exact " + (q.order.amountIn === undefined ? "out" : "in")).padEnd(15) + whole(q.amountIn) + " -> " + whole(q.amountOut) + ", on the chain " + whole(paid) + " -> " + whole(got) + ", gas " + sim.results.at(-1)!.gasUsed);
        const near = (a: bigint, b: bigint) => Math.abs(Number(a - b)) <= Number(b) * (i < 2 ? 1e-6 : 0.06);
        assert.ok(near(paid, q.amountIn) && near(got, q.amountOut));
      }
    }
  });

  test("the swap history on " + CHAIN_SHORT[chain] + " is the same with and without Seer's public index", { timeout: 240_000 }, async (t) => {
    // the pools that hold most, a few at a time, because without the index every block of theirs is read
    const pools = (await found).filter((p) => p.live && p.venue !== "univ4").sort((a, b) => Number((b.quoteBalance ?? 0n) - (a.quoteBalance ?? 0n))).slice(0, 12);
    const began = Date.now();
    const h = await swapHistory(client, chain, pools);
    const swaps = h.perPool.reduce((n, a) => n + a.swaps, 0);
    console.log("  " + name + swaps + " swaps in " + pools.length + " pools in " + (Date.now() - began) + " ms; the last " + (h.lastSwapAt ? new Date(h.lastSwapAt * 1000).toISOString() : "never"));
    for (const [i, a] of h.perPool.entries()) if (!a.swaps && a.seedPrice) assert.ok(Math.abs(a.seedPrice / pools[i].price! - 1) < 1e-6, "a price moved without a swap");
    // as far back as can be read in a moment without it
    const head = await client.getBlockNumber();
    const from = head - { 1: 50_000n, 10: 300_000n, 100: 1_000_000n, 8453: 300_000n }[chain];
    const real = globalThis.fetch;
    t.after(() => void (globalThis.fetch = real));
    globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { if (String(a[0]) === SEER_INDEX) throw new Error("switched off for this test"); return real(...a); }) as typeof fetch; // prettier-ignore
    const recent = await swapHistory(client, chain, pools, { fromBlock: from });
    const since = h.perPool.filter((a) => (a.lastSwapBlock ?? 0n) >= from).length;
    console.log("  " + name + "every block since " + from + ": " + recent.perPool.reduce((n, a) => n + a.swaps, 0) + " swaps; " + since + " of the pools had their last one since then");
    for (const [i, a] of recent.perPool.entries()) {
      const full = h.perPool[i];
      if ((full.lastSwapBlock ?? 0n) < from) assert.equal(a.swaps, 0);
      else assert.equal(a.lastSwapBlock, full.lastSwapBlock);
      if (full.firstSwapBlock !== undefined && full.firstSwapBlock >= from) assert.deepEqual([a.swaps, a.buys, a.volume], [full.swaps, full.buys, full.volume]);
    }
  });
}
