/** The way out of a position in numbers: what is sold where, what is bought back, and how many sets are put together. */
import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { formatUnits, type Address } from "viem";
import { SEER_ADDRESSES } from "../src/config.js";
import { readMarketSnapshot } from "../src/snapshot.js";
import { wayOut, type ExitOptions, type WayOut } from "../src/ways-out.js";
import { fakeSeer, market, purse, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const GNO = SEER_ADDRESSES[100].Collateral, OP = SEER_ADDRESSES[10].Collateral;
const e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
const num = (x: bigint) => Math.round(Number(formatUnits(x, 18)) * 1e4) / 1e4;
type Has = Array<[n: number, slot: number, amount: number]>;
/** The pools here take any size at their price without a fee, up to what they `take`: every number can be worked out in one's head. */
async function way(chain: 10 | 100, markets: FakeMarket[], pools: FakePool[], has: Has, cash: number, o: Partial<ExitOptions> = {}, n = markets.at(-1)!.n): Promise<WayOut> {
  const seer = withPools(fakeSeer(chain, markets), chain, pools), s = await readMarketSnapshot(seer.client, chain, market(n), { leaving: true });
  return wayOut(seer.client, chain, s, purse(has.map(([m, slot, x]) => [m, slot, e(x)]), [chain === 100 ? GNO : OP, e(cash)]).held, { maxSlippage: 0.15, slippage: 0, fee: 0, prices: new Map(), ...o });
}
/** in short: [sold], [bought back], sets, [what stays and why], what it is worth */
const short = (w: WayOut) => [w.sells.map((l) => [l.slot, num(l.quote.amountIn), num(l.quote.amountOut)]), w.buys.map((l) => [l.slot, num(l.quote.amountOut), num(l.quote.amountIn)]), num(w.sets), w.stays.map((x) => [x.slot, num(x.amount), x.why]), w.value === undefined ? undefined : Math.round(w.value * 1e4) / 1e4];
const yesNo: FakeMarket = { n: 1, outcomes: ["Yes", "No"] };
const at = (n: number, slot: number, quote: Address, price: number, more: Partial<FakePool> = {}): FakePool => ({ token: token(n, slot), quote, price, ...more });

test("what is missing is bought back when that costs less than selling the rest brings, and else all of it is sold", async () => {
  const has: Has = [[1, 1, 300], [1, 2, 300]];
  const cheap = await way(100, [yesNo], [at(1, 0, GNO, 0.02), at(1, 1, GNO, 0.97)], has, 100);
  assert.deepEqual(short(cheap), [[], [[0, 300, 6]], 300, [], 294]);
  assert.deepEqual(cheap.other, { sets: 0n, value: 291 });
  const dear = await way(100, [yesNo], [at(1, 0, GNO, 0.05), at(1, 1, GNO, 0.97)], has, 100);
  assert.deepEqual(short(dear), [[[1, 300, 291]], [], 0, [[2, 300, "it has no pool"]], 291]);
  assert.ok(dear.other!.sets > 0n && dear.other!.value < 291, "what the other kind of way would bring");
});

test("sets that are there go back one for one, unless the pools pay more than 1 for all outcomes together", async () => {
  const has: Has = [[1, 0, 10], [1, 1, 12], [1, 2, 10]];
  assert.deepEqual(short(await way(100, [yesNo], [at(1, 0, GNO, 0.4), at(1, 1, GNO, 0.5)], has, 0)), [[[1, 2, 1]], [], 10, [], 11]);
  assert.deepEqual(short(await way(100, [yesNo], [at(1, 0, GNO, 0.6), at(1, 1, GNO, 0.5)], has, 0)), [[[0, 10, 6], [1, 12, 6]], [], 0, [[2, 10, "it has no pool"]], 12]);
});

test("an outcome that has no pool and is not there means: no sets, sell", async () => {
  assert.deepEqual(short(await way(100, [yesNo], [at(1, 0, GNO, 0.3), at(1, 1, GNO, 0.1)], [[1, 0, 10]], 100)), [[[0, 10, 3]], [], 0, [], 3]);
});

test("with little money it goes in rounds, and nothing is sold that the next one needs", async () => {
  const pools = [at(1, 0, GNO, 0.1), at(1, 1, GNO, 0.85)], has: Has = [[1, 1, 300], [1, 2, 300]];
  const w = await way(100, [yesNo], pools, has, 3);
  assert.deepEqual([short(w), w.again], [[[], [[0, 30, 3]], 30, [[1, 270, "for the next round"], [2, 270, "for the next round"]], 270], true], "270 is what comes in the end");
  // with more rounds than are reasonable, or no money at all, some is sold for it
  const none = await way(100, [yesNo], pools, has, 0);
  assert.ok(none.sells.length === 1 && none.sets > e(200) && none.again, JSON.stringify(short(none)));
  const needs = none.buys.reduce((a, l) => a + l.quote.amountIn, 0n), got = none.sells.reduce((a, l) => a + l.quote.amountOut, 0n);
  assert.ok(needs <= got && got - needs < e(5), num(needs) + " of " + num(got));
  // so little that it would take twenty rounds: what it pays for is done now, and the next round sees
  const little = await way(100, [yesNo], [at(1, 0, GNO, 0.83), at(1, 1, GNO, 0.07, { takes: e(1) })], [[1, 1, 10], [1, 2, 5]], 0);
  assert.deepEqual([little.sells.length, little.again, Math.abs(num(little.sets) - 0.07 / 0.83) < 0.002], [1, true, true], JSON.stringify(short(little)));
  // a step that a person asked for is one round
  const step = await way(100, [yesNo], pools, has, 3, { cap: e(50) });
  assert.deepEqual([num(step.sets), step.again, step.stays[0].why], [30, false, "for another time: buying back all that is missing takes more than the wallet has now"]);
});

test("the sets that are there pay for the first ones that are not", async () => {
  // six No are missing, and nothing can be sold for the money: the four sets bring it
  const w = await way(100, [yesNo], [at(1, 1, GNO, 0.02)], [[1, 0, 10], [1, 1, 4], [1, 2, 10]], 0);
  assert.deepEqual([short(w), w.again, w.more], [[[], [], 4, [[0, 6, "for the next round"], [2, 6, "for the next round"]], 9.88], true, true]);
});

test("what is only missing for more sets does not stand in the way of these, and what just goes into a pool is sold there", async () => {
  // of the ten Invalid that are left over, five need nothing but a No for 0.06. With a Yes as well a set would cost more than 1
  const over = await way(100, [yesNo], [at(1, 0, GNO, 0.95, { takes: e(1) }), at(1, 1, GNO, 0.06)], [[1, 0, 5], [1, 2, 10]], 100);
  assert.ok(num(over.sets) >= 4 && num(over.sets) <= 5 && over.value! > 4.7, JSON.stringify(short(over)));
  // the pools pay 1.05 for one of each, but only for three of them
  const three = await way(100, [yesNo], [at(1, 0, GNO, 0.6, { takes: e(3) }), at(1, 1, GNO, 0.45, { takes: e(3) })], [[1, 0, 10], [1, 1, 10], [1, 2, 10]], 0);
  assert.ok(Math.abs(num(three.sets) - 7) < 0.01 && three.value! > 10.149, JSON.stringify(short(three)));
});

test("a step takes at most so many tokens of each outcome", async () => {
  const pools = [at(1, 0, GNO, 0.02), at(1, 1, GNO, 0.97)];
  assert.deepEqual(short(await way(100, [yesNo], pools, [[1, 1, 300], [1, 2, 300]], 100, { cap: e(50) })), [[], [[0, 50, 1]], 50, [1, 2].map((i) => [i, 250, "over what --sets allows this time"]), 49]);
  assert.deepEqual(short(await way(100, [yesNo], pools, [[1, 1, 300]], 100, { cap: e(50) })), [[[1, 50, 48.5]], [], 0, [[1, 250, "over what --sets allows this time"]], 48.5]);
});

test("what a pool does not take within the limit stays; a second pool gets it in the next round", async () => {
  const one = await way(100, [yesNo], [at(1, 0, GNO, 0.5, { takes: e(4) })], [[1, 0, 10]], 0);
  assert.deepEqual([one.sells.length, Math.round(num(one.sells[0].quote.amountIn) * 100) / 100, one.again, one.stays[0].why], [1, 4, false, "its pool takes no more within 15% of its price"]);
  const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }];
  const pools = [at(2, 0, token(1, 0), 0.5, { takes: e(4) }), at(2, 0, OP, 0.2, { takes: e(3) }), at(1, 0, OP, 0.5)];
  const both = await way(10, two, pools, [[2, 0, 10]], 0);
  assert.deepEqual([both.sells.map((l) => l.quote.order.pool.quote.address), both.again], [[token(1, 0)], true]);
});

test("a market that hangs on another one: its own money counts in full as far as it completes sets there", async () => {
  const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }];
  // 10 Yes bring 5 A, or 1.5 of the root's money; an A is worth 0.2 by itself and 1 where B and Invalid are there too
  const pools = [at(2, 0, token(1, 0), 0.5), at(2, 0, OP, 0.15), at(1, 0, OP, 0.2)];
  const alone = await way(10, two, pools, [[2, 0, 10]], 0), joined = await way(10, two, pools, [[2, 0, 10], [1, 1, 5], [1, 2, 5]], 0);
  assert.deepEqual([alone, joined].map((w) => [w.sells[0].quote.order.pool.quote.address, short(w)[4]]), [[OP, 1.5], [token(1, 0), 5]]);
  // nobody says what an A is worth: money at hand comes first, and without it any A is better than none
  const unknown = pools.slice(0, 2);
  assert.equal((await way(10, two, unknown, [[2, 0, 10]], 0)).sells[0].quote.order.pool.quote.address, OP);
  const only = await way(10, two, pools.slice(0, 1), [[2, 0, 10]], 0, { fee: 5 });
  assert.deepEqual([only.sells.length, only.value], [1, undefined]);
});

test("where the pools are against the root's money, what is missing is bought back with that, as long as the sets go all the way back into it", async () => {
  // as in an opportunity: three tokens in the market below, and nobody trades A or anything else against it
  const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], pools = [at(2, 0, OP, 0.3), at(2, 1, OP, 0.1)];
  // ten sets were made, down to here, and the Yes sold
  const mine: Has = [[2, 1, 10], [2, 2, 10]], above: Has = [[1, 1, 10], [1, 2, 10]];
  assert.deepEqual(short(await way(10, two, pools, [...mine, ...above], 100)), [[], [[0, 10, 3]], 10, [], 7]);
  // the money for a third of it. What the sets bring is a token of the market above, so no next round is paid with it: some No go for the rest
  const part = await way(10, two, pools, [...mine, ...above], 1), symbol = (await readMarketSnapshot(withPools(fakeSeer(10, two), 10, pools).client, 10, market(2))).root.symbol;
  assert.ok(num(part.sets) > 4.99 && num(part.sets) <= 5 && !part.again && Math.abs(part.value! - 4) < 0.01, JSON.stringify(short(part)));
  assert.equal(part.note, "Buying back all that is missing takes up to 3.0000 " + symbol + ", and the wallet has 1.0000. With enough it would be about 7.0000 " + symbol + " that comes back.");
  const none = await way(10, two, pools, [...mine, ...above], 0, { only: "merge" });
  assert.deepEqual([none.sets, none.note], [0n, "Buying back all that is missing takes up to 3.0000 " + symbol + ", and the wallet has 0.0000. With enough it would be about 7.0000 " + symbol + " that comes back."]);
  // half of the sets above are gone: for more than five there is nothing but an A that nobody buys
  assert.deepEqual(short(await way(10, two, pools, [...mine, [1, 1, 5], [1, 2, 5]], 100)).slice(1, 3), [[[0, 5, 1.5]], 5]);
  assert.deepEqual(short(await way(10, two, pools, mine, 100)), [[[1, 10, 1]], [], 0, [[2, 10, "it has no pool"]], 1]);
  // a pool against A is no way for somebody who has none, and the better one for somebody who has
  const both = [...pools, at(2, 0, token(1, 0), 0.2)];
  assert.deepEqual(short(await way(10, two, both, [...mine, ...above], 100)).slice(1, 3), [[[0, 10, 3]], 10]);
  assert.deepEqual(short(await way(10, two, both, [...mine, ...above, [1, 0, 2]], 100)).slice(1, 3), [[[0, 10, 2]], 10]);
});

test("what completes sets above counts in full, although nobody puts a price on the rest", async () => {
  // a swap is 0.003 here, putting three outcomes together 0.0056, and nobody trades A
  const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], A = token(1, 0), above = (x: number): Has => [[1, 1, x], [1, 2, x]], fee = 0.01;
  const full = (w: WayOut) => [short(w).slice(0, 3), Number(w.value!.toFixed(4)), Number((w.unpriced ?? 0).toFixed(4))];
  // the two sets are 2 A, and with B and Invalid there 2 of the money. What the other Yes and No bring comes on top, and has no price
  const both = await way(10, two, [at(2, 0, A, 0.75), at(2, 1, A, 0.1)], [[2, 0, 3], [2, 1, 3], [2, 2, 2], ...above(2)], 0, { fee });
  assert.deepEqual([full(both), both.stays, both.other], [[[[[0, 1, 0.75], [1, 1, 0.1]], [], 2], 1.9884, 0.85], [], undefined]);
  // a position that has gained since it was made from three sets: 3 of the 3.6 A are money
  assert.deepEqual(full(await way(10, two, [at(2, 0, A, 0.9)], [[2, 0, 4], ...above(3)], 0, { fee })), [[[[0, 4, 3.6]], [], 0], 2.997, 0.6]);
  // a person is asked twice for the sale, and four times for the sets: not at the price of 98 A, whatever those are worth
  assert.deepEqual(full(await way(10, two, [at(2, 0, A, 0.5, { takes: e(4) })], [[2, 0, 100], [2, 1, 100], [2, 2, 100], ...above(1)], 0, { fee, mostCalls: 12 })), [[[], [], 100], 0.9944, 99]);
  // the two sets complete all that is there above, so one more A is worth its price, or nobody knows what: money at hand is more
  for (const pool of [[at(1, 0, OP, 0.2)], []])
    assert.deepEqual(full(await way(10, two, [at(2, 0, A, 0.5), at(2, 0, OP, 0.15), ...pool], [[2, 0, 3], [2, 1, 2], [2, 2, 2], ...above(2)], 0, { fee })), [[[[0, 1, 0.15]], [], 2], 2.1414, 0], "A trades: " + pool.length);
  // and that is said, because nobody knows here how many are taken there at that price
  const priced = await way(10, two, [at(2, 0, A, 0.5), at(1, 0, OP, 0.2)], [[2, 0, 3], [2, 1, 2], [2, 2, 2], ...above(2)], 0, { fee });
  assert.deepEqual([full(priced), Number(priced.above?.toFixed(4)), both.above], [[[[[0, 1, 0.5]], [], 2], 2.0914, 0], 0.1, undefined]);
  // the No alone complete all five sets, so there the Yes bring more in money: 0.62 instead of 0.98 A
  assert.deepEqual(full(await way(10, two, [at(2, 0, A, 0.49), at(2, 0, OP, 0.31), at(2, 1, A, 0.48)], [[2, 0, 2], [2, 1, 12], ...above(5)], 0, { fee })), [[[[0, 2, 0.62], [1, 12, 5.76]], [], 0], 5.614, 0.76]);
  // no A ever pays more than 1: what cannot bring its fee even then stays
  const speck = await way(10, two, [at(2, 0, A, 0.75)], [[2, 0, 0.002]], 0, { fee });
  assert.deepEqual([speck.sells, speck.stays.map((x) => [x.why, x.little])], [[], [["selling it would cost more than it brings", true]]]);
});

test("two markets below the money: what completes sets in both is money, although nobody trades the tokens in between", async () => {
  // made from money, two of everything. The pools pay 0.4 of the money for a Yes and a No together, and the sets bring all of it
  const deep: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["C", "D"], parent: 1, slot: 0 }, { n: 3, outcomes: ["Yes", "No"], parent: 2, slot: 0 }], C = token(2, 0);
  const pools = [at(3, 0, OP, 0.3), at(3, 1, OP, 0.1)], mine = (x: number): Has => [[3, 0, x], [3, 1, x], [3, 2, x]], above = (n: number, x: number): Has => [[n, 1, x], [n, 2, x]];
  const w = await way(10, deep, pools, [...mine(2), ...above(2, 2), ...above(1, 2)], 0);
  assert.deepEqual([short(w), w.unpriced, w.other?.sets, Number(w.other?.value.toFixed(6))], [[[], [], 2, [], 2], undefined, 0n, 0.8]);
  // One of the two is money when only one set can be completed at the top, and also when two can and one comes out of what is held in the
  // middle already. What the other one is worth nobody knows, so it goes for the money at hand.
  for (const there of [[...above(2, 2), ...above(1, 1)], [[2, 0, 1], ...above(2, 3), ...above(1, 2)]] as Has[])
    assert.deepEqual(short(await way(10, deep, pools, [...mine(2), ...there], 0)).slice(0, 5), [[[0, 1, 0.3], [1, 1, 0.1]], [], 1, [[2, 1, "it has no pool"]], 1.4]);
  // the one in the middle is settled, and C and D share the prize there: a C is half an A, and that completes a set
  const shared = [deep[0], { ...deep[1], template: 3, payouts: [1, 1, 0] }, deep[2]];
  assert.deepEqual(short(await way(10, shared, [at(3, 0, OP, 0.3), at(3, 0, C, 0.5)], [[3, 0, 4], ...above(1, 2)], 0)).slice(0, 5), [[[0, 4, 1.2]], [], 0, [], 1.2]);
  assert.deepEqual(short(await way(10, shared, [at(3, 0, OP, 0.2), at(3, 0, C, 0.5)], [[3, 0, 4], ...above(1, 2)], 0)).slice(0, 5), [[[0, 4, 2]], [], 0, [], 1]);
});

test("below a settled market a token is worth what the answer there pays, and nothing has to be completed for it", async () => {
  // A and B won together, so an A pays a half, whatever else is in the wallet: 5 A for the Yes are less than 3 of the money
  const shared: FakeMarket[] = [{ n: 1, outcomes: ["A", "B", "C"], template: 3, payouts: [1, 1, 0, 0] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], above: Has = [1, 2, 3].map((slot) => [1, slot, 10]);
  assert.deepEqual(short(await way(10, shared, [at(2, 0, token(1, 0), 0.5), at(2, 0, OP, 0.3)], [[2, 0, 10], ...above], 0)), [[[0, 10, 3]], [], 0, [], 3]);
  assert.deepEqual(short(await way(10, shared, [at(2, 0, token(1, 0), 0.5), at(2, 0, OP, 0.2)], [[2, 0, 10], ...above], 0)), [[[0, 10, 5]], [], 0, [], 2.5]);
  assert.deepEqual(short(await way(10, shared, [], [[2, 0, 2], [2, 1, 2], [2, 2, 2], ...above], 0)), [[], [], 2, [], 1]);
});

test("where the condition did not come true, whatever somebody pays in real money is taken, and no sets are made", async () => {
  const lost: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], payouts: [0, 1, 0] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], has: Has = [[2, 0, 10], [2, 1, 10], [2, 2, 10]];
  const w = await way(10, lost, [at(2, 0, token(1, 0), 0.5), at(2, 0, OP, 0.02)], has, 100);
  assert.deepEqual(short(w), [[[0, 10, 0.2]], [], 0, [1, 2].map((i) => [i, 10, "what this market depends on did not happen, and nobody gives money for it"]), 0.2]);
});

test("what costs more than it brings is left out", async () => {
  // a swap is 0.3 here, putting three outcomes together 0.56
  const pools = [at(1, 0, GNO, 0.5), at(1, 1, GNO, 0.01)];
  assert.deepEqual(short(await way(100, [yesNo], pools, [[1, 0, 10], [1, 1, 10]], 0, { fee: 1 })), [[[0, 10, 5]], [], 0, [[1, 10, "selling it would cost more than it brings"]], 4.7]);
  const speck = await way(100, [yesNo], pools, [[1, 0, 0.2], [1, 1, 0.2], [1, 2, 0.2]], 0, { fee: 1 });
  assert.deepEqual([speck.sells.length, speck.sets, speck.tooDear, speck.stays.map((x) => x.little)], [0, 0n, false, [true, true, true]]);
  // what has no pool may still pay 1 each one day, and a small step says nothing about all of it
  const more = await way(100, [yesNo], pools, [[1, 0, 0.4], [1, 2, 0.4]], 0, { fee: 1 }), step = await way(100, [yesNo], pools, [[1, 0, 10]], 0, { fee: 1, cap: e(0.1) });
  assert.deepEqual([more.stays, step.stays].map((all) => all.map((x) => [x.why, x.little])), [[["selling it would cost more than it brings", true], ["it has no pool", undefined]], [["selling it would cost more than it brings", undefined]]]);
  // A pool that has room for a speck: that is what stands in the way, and the ten could still bring something. In a later round it is held to the price of the first one
  const full = await way(100, [yesNo], [at(1, 0, GNO, 0.5, { takes: e(0.01) })], [[1, 0, 10]], 0, { fee: 1 });
  assert.deepEqual([full.sells, full.stays, full.tooDear], [[], [{ slot: 0, amount: e(10), why: "its pool takes nothing within 15% of its price" }], true]);
  const prices = new Map<string, number>();
  await way(100, [yesNo], [at(1, 0, GNO, 0.6)], [[1, 0, 10]], 0, { fee: 1, prices });
  for (const more of [{}, { takes: e(0.01) }])
    assert.deepEqual((await way(100, [yesNo], [at(1, 0, GNO, "takes" in more ? 0.52 : 0.5, more)], [[1, 0, 10]], 0, { fee: 1, prices })).stays.map((x) => [x.why, x.little]), [["its pool takes no more within 15% of the price that it had at first", undefined]]);
  const asked = await way(100, [yesNo], pools, [[1, 0, 0.2], [1, 1, 0.2], [1, 2, 0.2]], 0, { fee: 1, only: "merge" });
  assert.deepEqual([asked.sets, asked.note], [0n, "Putting 0.2000 complete sets together would cost more than it brings."]);
});

test("only sets, or only sales, when that was asked for", async () => {
  const pools = [at(1, 0, GNO, 0.4), at(1, 1, GNO, 0.5)], has: Has = [[1, 0, 10], [1, 1, 15], [1, 2, 10]];
  assert.deepEqual(short(await way(100, [yesNo], pools, has, 100, { only: "merge" })), [[], [], 10, [[1, 5, "nothing is sold with --merge-only"]], 10]);
  assert.deepEqual(short(await way(100, [yesNo], pools, has, 100, { only: "sell" })), [[[0, 10, 4], [1, 15, 7.5]], [], 0, [[2, 10, "it has no pool"]], 11.5]);
  const poor = await way(100, [yesNo], [at(1, 0, GNO, 0.4), at(1, 1, GNO, 0.3)], [[1, 1, 10], [1, 2, 10]], 0, { only: "merge" });
  assert.deepEqual([poor.sets, poor.note], [0n, "Buying back all that is missing takes up to 4.0000 sMONEY, and the wallet has 0.0000."]);
});

test("a wallet that asks for each transaction is not asked fifteen times while there is a shorter way", async () => {
  const many: FakeMarket = { n: 1, outcomes: Array.from({ length: 13 }, (_, i) => "o" + i) }, all: Has = Array.from({ length: 14 }, (_, i) => [1, i, 10]);
  const pools = [0, 1].map((i) => at(1, i, GNO, 0.3));
  const w = await way(100, [many], pools, all, 0, { mostCalls: 12 });
  assert.deepEqual([w.sells.map((l) => l.slot), w.sets, w.note], [[0, 1], 0n, "Putting 10.0000 complete sets together would bring more, but your wallet would ask you 15 times. To do that: --merge-only"]);
  assert.equal(num((await way(100, [many], pools, all, 0)).sets), 10, "one that asks nobody just does it");
  assert.equal(num((await way(100, [many], [], all, 0, { mostCalls: 12 })).sets), 10, "without a buyer there is no shorter way");
});

test("nothing within the limit, but somebody further down: that is said, so that a person can decide", async () => {
  // a pool without money at its price, and one that is empty altogether
  const w = await way(100, [yesNo], [at(1, 0, GNO, 0.5, { takes: 0n })], [[1, 0, 10]], 0);
  assert.deepEqual([w.sells.length, w.tooDear, w.stays[0].why], [0, false, "nobody buys it within 15% of its pool's price"]);
});
