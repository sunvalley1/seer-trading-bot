/** The way out against pools whose price moves with every token: nothing that was not tried may bring clearly more. */
import assert from "node:assert/strict";
import test from "node:test";
import type { Address, PublicClient } from "viem";
import { getPublicClient } from "../src/clients.js";
import { readPools } from "../src/pools.js";
import { ROOT } from "../src/sizing.js";
import type { MarketSnapshot } from "../src/snapshot.js";
import { wayOut, type WayOut } from "../src/ways-out.js";
import { node } from "./fake-node.js";
import { exchange, FakePool, type Shape } from "./fake-pools.js";

const CASH = { address: "0x2000000000000000000000000000000000000002" as Address, decimals: 18, symbol: "CASH" };
const token = (i: number) => ({ address: `0x5${String(i).padStart(39, "0")}` as Address, decimals: 18 });
const e = (x: number) => BigInt(Math.round(x * 1e9)) * 10n ** 9n, num = (x: bigint) => Number(x) / 1e18;
/** Outcomes with a pool each, or without one; the last is Invalid. */
async function market(shapes: Array<Partial<Shape> | undefined>) {
  node.reset();
  const pools = shapes.map((x, i) => x && new FakePool(token(i), CASH, { price: 0.5, from: 0.001, to: 0.999, money: 100, fee: 0.01, ...x }));
  exchange(100, { plain: pools.flatMap((p) => p ?? []) });
  const client = getPublicClient(100) as PublicClient, tokens = shapes.map((_, i) => token(i).address);
  const read = await readPools(client, 100, shapes.map((_, i) => ({ token: token(i), quotes: [CASH] })));
  const s = { chainId: 100, outcomes: shapes.map((_, i) => "o" + i), boards: [{ quote: CASH, wholePath: false, pools: read, best: [], prices: [] }], own: CASH, root: CASH, above: [], unit: ROOT, path: { collateral: CASH.address, levels: [{ tokens, outcomes: shapes.map((_, i) => "o" + i), own: CASH.address }] } } as unknown as MarketSnapshot;
  /** What so many sets bring, the pools asked one by one: the rest is sold down to 85% of the price, and the missing ones are bought up to 15% of what the others of a set are worth, where it begins to be missing. */
  const brings = (has: readonly number[], sets: number) => {
    return has.reduce((sum, h, i) => {
      const missing = has.reduce((all, x, k) => (x <= h ? all + (pools[k]?.shape.price ?? 0) : all), 0), dearer = 1 + (0.15 * (1 - missing)) / missing;
      const p = pools[i], x = Math.abs(h - sets);
      if (x < 1e-9 || !p) return h < sets - 1e-9 ? -Infinity : sum;
      if (h > sets) {
        let goes = x;
        while (p.swap(p.token.address, "in", e(goes)).out / 10n ** 9n === 0n) goes /= 2;
        // the last token must bring 85%: found by halving
        const last = (a: number) => (num(p.swap(p.token.address, "in", e(a)).out) - num(p.swap(p.token.address, "in", e(a * 0.999)).out)) / (a * 0.001);
        if (last(goes) < 0.85 * p.shape.price) for (let low = 0, high = goes, k = 0; k < 40; k++) (goes = (low + high) / 2), last(goes) < 0.85 * p.shape.price ? (high = goes) : (low = goes);
        return sum + num(p.swap(p.token.address, "in", e(goes)).out);
      }
      const r = p.swap(CASH.address, "out", e(x)), last = (num(r.in) - num(p.swap(CASH.address, "out", e(x * 0.999)).in)) / (x * 0.001);
      return r.full && last <= p.shape.price * dearer ? sum - num(r.in) : -Infinity;
    }, sets);
  };
  return { s, client, brings };
}
const out = async (m: Awaited<ReturnType<typeof market>>, has: readonly number[], cash = 1e6): Promise<WayOut> =>
  wayOut(m.client, 100, m.s, (t) => (t === CASH.address ? e(cash) : e(has[m.s.path.levels[0].tokens.indexOf(t)])), { maxSlippage: 0.15, slippage: 0, fee: 0, prices: new Map() });

test("no other number of sets brings clearly more, whatever the pools look like", async () => {
  const cases: Array<[Array<Partial<Shape> | undefined>, number[]]> = [
    [[{ price: 0.02, money: 60 }, { price: 0.97 }, undefined], [0, 300, 300]],
    [[{ price: 0.02, money: 5 }, { price: 0.97, money: 5 }, undefined], [0, 300, 300]],
    [[{ price: 0.1, money: 30 }, { price: 0.88, money: 1 }, undefined], [0, 100, 300]],
    [[{ price: 0.3 }, { price: 0.3 }, { price: 0.35 }, undefined], [0, 50, 80, 80]],
    [[{ price: 0.05, money: 20 }, { price: 0.15, money: 20 }, { price: 0.78, money: 500 }, undefined], [0, 0, 200, 200]],
    [[{ price: 0.6 }, { price: 0.45 }, undefined], [40, 40, 40]],
  ];
  for (const [shapes, has] of cases) {
    const m = await market(shapes), w = await out(m, has), top = Math.max(...has), all = Array.from({ length: 1001 }, (_, i) => (top * i) / 1000).map((n) => m.brings(has, n)), best = Math.max(...all);
    const got = w.sells.reduce((a, l) => a + num(l.quote.amountOut), 0) + num(w.sets) - w.buys.reduce((a, l) => a + num(l.quote.amountIn), 0);
    assert.ok(Math.abs(got - w.value!) < 0.001, "what it says is what the quotes say");
    assert.ok(got > best * 0.997, JSON.stringify(shapes) + ": " + got + " of " + best);
  }
});
