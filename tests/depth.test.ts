/** What the market report says about sizes, complete sets and the markets that belong to the one it is about. */
import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { Address } from "viem";
import { SEER_ADDRESSES } from "../src/config.js";
import { depthLines, groupLines, setLines } from "../src/depth.js";
import { mostInOne } from "../src/entry.js";
import { readPaths } from "../src/path.js";
import { DEFAULT_LIMITS } from "../src/sizing.js";
import { readMarketSnapshot, type MarketSnapshot } from "../src/snapshot.js";
import { E18, fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const GNO = SEER_ADDRESSES[100].Collateral;
const at = (n: number, slot: number, price: number, quote: Address = GNO, more: Partial<FakePool> = {}): FakePool => ({ token: token(n, slot), quote, price, ...more });
async function seen(markets: FakeMarket[], pools: FakePool[], n = markets.at(-1)!.n): Promise<{ client: ReturnType<typeof fakeSeer>["client"]; s: MarketSnapshot }> {
  const { client } = withPools(fakeSeer(100, markets), 100, pools);
  return { client, s: await readMarketSnapshot(client, 100, market(n)) };
}
/** the cells of a row, by the number of its outcome */
const row = (lines: string[], slot: number) => lines.find((l) => new RegExp("^ +" + slot + "  ").test(l))?.trim().split(/ {2,}/);

test("what a size costs, by the way that is cheaper for the same money", async () => {
  const { client, s } = await seen([{ n: 1, outcomes: ["A", "B", "C"] }], [at(1, 0, 0.5, GNO, { takes: 50n * E18 }), at(1, 1, 0.3), at(1, 2, 0.1)]);
  const lines = await depthLines(client, s, s.boards[0], [1, 10, 100]);
  // A: 100 buys 200 tokens and the pool has 50. Selling B and C for 0.4 of each set leaves 0.6, which is dearer, and the only way for 100
  assert.deepEqual(row(lines, 0), ["0", '"A"', "0.5000", "0.5000", "0.5000", "0.6000*"]);
  // B: a set without A (which cannot be sold in such a number) and C is not cheaper than 0.3 either
  assert.deepEqual(row(lines, 1), ["1", '"B"', "0.3000", "0.3000", "0.3000", "0.3000"]);
  assert.equal(row(lines, 3), undefined, "Invalid has no pool and is nothing to buy");
  assert.match(lines[0], /^DEPTH {4}What one token costs on average, fees included, when so much is spent on it, in \w+:$/);
  assert.match(lines.join("\n"), /\* cheaper than in its own pool, or the only way/);
  // the prices of the others add up to more than they should: then the sets are the cheaper way, at any size
  const odd = await seen([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 0.5), at(1, 1, 0.6)]);
  assert.deepEqual(row(await depthLines(odd.client, odd.s, odd.s.boards[0], [1]), 0), ["0", '"A"', "0.5000", "0.4000*"]);
});

test("how much one trade can put in at the most, whatever somebody thinks: each bet as much as the smallest of its pools takes", async () => {
  const most = async (markets: FakeMarket[], pools: FakePool[]) => ((x) => mostInOne(x.client, x.s, DEFAULT_LIMITS))(await seen(markets, pools)), near = (a: number | undefined, b: number) => assert.ok(Math.abs(a! - b) < 0.001 * b, a + " is not " + b), takes = (x: number) => ({ takes: BigInt(1000 * x) * 10n ** 15n });
  const abc: FakeMarket[] = [{ n: 1, outcomes: ["A", "B", "C"] }];
  // against C: as many complete sets as its pool takes tokens. To buy it is less money, and to keep only A the pool of B takes 2
  near(await most(abc, [at(1, 0, 0.5, GNO, takes(3)), at(1, 1, 0.3, GNO, takes(2)), at(1, 2, 0.1, GNO, takes(40))]), 40);
  // at 3 cents nobody can win enough by selling it, however much its pool takes: what is left is to buy it
  near(await most([{ n: 1, outcomes: ["A", "B", "C"] }], [at(1, 2, 0.03, GNO, takes(40))]), 1.2);
  // below another market a token of that one counts as a whole, because it comes out of a set
  const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }];
  near(await most(two, [at(1, 0, 0.01), at(2, 0, 0.6, token(1, 0), takes(0.2))]), 0.2);
  // and what its pools against the root's money take counts too
  near(await most(two, [at(1, 0, 0.01), at(2, 0, 0.6, token(1, 0), takes(0.2)), at(2, 0, 0.2, GNO, takes(7))]), 7);
  // no pool, or one whose price leaves nothing to win: that is not about how much the pools take
  assert.deepEqual([await most(abc, []), await most([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 1)])], [undefined, undefined]);
});

test("one outcome without a pool is had through the others; two of them are not, because both would be kept", async () => {
  const one = await seen([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 0.3)]), lines = await depthLines(one.client, one.s, one.s.boards[0], [1, 5]);
  assert.deepEqual(row(lines, 1), ["1", '"B"', "no pool", "0.7000*", "0.7000*"]);
  // the prices above this table say of such a pool that it has no money at its price any more
  const dry = await seen([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 0.3), at(1, 1, 0.6, GNO, { liquidity: 0n })]);
  assert.deepEqual(row(await depthLines(dry.client, dry.s, dry.s.boards[0], [1]), 1), ["1", '"B"', "no money", "0.7000*"]);
  const two = await seen([{ n: 1, outcomes: ["A", "B", "C"] }], [at(1, 0, 0.3)]);
  assert.deepEqual((await depthLines(two.client, two.s, two.s.boards[0], [1])).filter((l) => /^ +\d/.test(l)).length, 1);
  const none = await seen([{ n: 1, outcomes: ["A", "B"] }], []);
  assert.deepEqual(await depthLines(none.client, none.s, none.s.boards[0], [1]), []);
});

test("with many outcomes nobody sells all others, and with the root's money there are no sets", async () => {
  const names = Array.from({ length: 12 }, (_, i) => "o" + i), wide = await seen([{ n: 1, outcomes: names }], names.map((_, i) => at(1, i, 0.2)));
  const lines = await depthLines(wide.client, wide.s, wide.s.boards[0], [1]);
  assert.ok(lines.length === 14 && !lines.join().includes("*"), lines.join("\n")); // each could be had for less than nothing by selling the others
  const deep = await seen([{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], [at(2, 0, 0.6, token(1, 0)), at(2, 1, 0.4, token(1, 0)), at(2, 0, 0.3), at(2, 1, 0.2)]);
  assert.deepEqual(deep.s.boards.map((b) => b.wholePath), [false, true]);
  const [own, root] = await Promise.all(deep.s.boards.map((b) => depthLines(deep.client, deep.s, b, [1])));
  assert.match(own[0], /in "A" tokens of the market above:$/);
  assert.ok(/in the pools against \w+ itself:$/.test(root[0]) && !root.join().includes("*"), root.join("\n"));
  assert.deepEqual(await setLines(deep.client, deep.s, deep.s.boards[1]), []);
});

test("what a complete set brings now, and why it cannot be had", async () => {
  const over = await seen([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 0.5), at(1, 1, 0.6)]), lines = await setLines(over.client, over.s, over.s.boards[0]);
  assert.match(lines[1], /make them and sell each outcome that has a pool, 2 sales: \+1 \w+$/);
  assert.match(lines[2], /buy every outcome and put them together, 3 purchases: not possible, 1 outcome cannot be bought$/);
  const all = await seen([{ n: 1, outcomes: ["A", "B"] }], [at(1, 0, 0.5), at(1, 1, 0.4), at(1, 2, 0.05, GNO, { takes: 5n * E18 })]);
  assert.match((await setLines(all.client, all.s, all.s.boards[0])).join("\n"), /sell every outcome, 3 sales: not possible, a pool cannot take that many\n.*: not possible, a pool cannot give that many$/);
});

test("the markets that are traded instead of this one are named with the outcome they are for, and only some of many", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: Array.from({ length: 15 }, (_, i) => "o" + i) }, ...Array.from({ length: 15 }, (_, i) => ({ n: 2 + i, name: "How much for o" + i + "?", outcomes: ["DOWN", "UP"], parent: 1, slot: i }))];
  const { client, s } = await seen(markets, [], 1), paths = (await readPaths(client, 100, markets.map((m) => market(m.n)))).filter((p) => !(p instanceof Error)) as never[];
  const many = groupLines(s, { group: { id: "children:100:" + market(1), name: "x" }, markets: paths.slice(1), left: 1 });
  assert.equal(many[0], "MARKETS  Nobody trades this market itself. 15 that depend on its answer are traded, the first 12 of them: 1 more market belongs to it that nothing can be opened in now.");
  assert.deepEqual([many.length, many[1], many[2].trim()], [26, '  for "o0": "How much for o0?"', "https://app.seer.pm/markets/100/" + market(2)]);
  const all = "  npm run group -- " + market(1) + " --chain 100 shows all of them in one table, and finds the trades over all of them that are worth making with your numbers.";
  assert.equal(many[25], all);
  assert.equal(groupLines(s, { group: { id: "children:100:" + market(1), name: "x" }, markets: paths.slice(1, 2) }).length, 3, "one market needs no table");
  assert.deepEqual(groupLines(s, { markets: paths.slice(0, 1) }), []);
  const parts = groupLines(s, { group: { id: "opportunity:x", name: "x" }, markets: paths.slice(0, 2) });
  assert.deepEqual([parts[0], parts.length, parts[2]], ["PARTS    This question is spread over several markets, each with a part of the options. The other one:", 3, all]);
});
