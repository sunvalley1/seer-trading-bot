import assert from "node:assert/strict";
import "./no-network.js";
import test from "node:test";
import { formatUnits } from "viem";
import { SEER_ADDRESSES } from "../src/config.js";
import { again, betName, betsAbove, fillOf, freeOf, look, sizeText, takes, worstText, workOf, type Means } from "../src/entry.js";
import { estimate, type Typed } from "../src/estimate.js";
import { bestSize, choose, DEFAULT_LIMITS, type SizingLimits } from "../src/sizing.js";
import { readMarketSnapshot, type MarketSnapshot } from "../src/snapshot.js";
import { quoteBets } from "../src/trade.js";
import { allBets, betOf, type Route } from "../src/view.js";
import type { FakeChain } from "./fake-chain.js";
import { E18, fakeSeer, market, purse, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ROOT = SEER_ADDRESSES[100].Collateral, e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n, num = (x: bigint) => Number(formatUnits(x, 18));
const at = (n: number, slot: number, price: number, quote = ROOT, more: Partial<FakePool> = {}): FakePool => ({ token: token(n, slot), quote, price, holds: [10_000n * E18, 10_000n * E18], ...more });
const one: FakeMarket = { n: 1, outcomes: ["Yes", "No"] }, two: FakeMarket = { n: 2, parent: 1, slot: 0, outcomes: ["A", "B"] }, three: FakeMarket = { n: 3, parent: 2, slot: 1, outcomes: ["C", "D"] };
async function read(n: number, markets: FakeMarket[], pools: FakePool[]): Promise<{ s: MarketSnapshot; seer: FakeChain }> {
  const seer = withPools(fakeSeer(100, markets), 100, pools);
  return { seer, s: await readMarketSnapshot(seer.client, 100, market(n), { leaving: true }) };
}
const bet = (s: MarketSnapshot, board: number, route: Route, outcome: number) => betOf(route, outcome, s.boards[board].prices)!;

test("a token above counts as far as complete sets go, and what is there beyond that is a bet of its own", async () => {
  const { s } = await read(3, [one, two, three], [at(3, 0, 0.5, token(2, 1))]);
  const free = (what: Array<[number, number, number]>) => {
    const { held } = purse(what.map(([n, slot, x]) => [n, slot, e(x)])), f = freeOf(s.path, held);
    return { yes: num(f(token(1, 0))), b: num(f(token(2, 1))), bets: betsAbove(s.path, held).map((x) => [x.level, x.slot, num(x.amount)]) };
  };
  assert.deepEqual(free([]), { yes: 0, b: 0, bets: [] });
  assert.deepEqual(free([[1, 0, 5]]), { yes: 0, b: 0, bets: [[0, 0, 5]] });
  assert.deepEqual(free([[1, 0, 5], [1, 1, 3], [1, 2, 4]]), { yes: 3, b: 0, bets: [[0, 0, 2]] });
  // sets of market 2 were made from Yes: with the No and the Invalid still there they are money, without them they are the bet on Yes
  assert.deepEqual(free([[2, 0, 4], [2, 1, 4], [2, 2, 4]]), { yes: 0, b: 0, bets: [[1, 1, 4]] });
  assert.deepEqual(free([[1, 1, 4], [1, 2, 4], [2, 0, 4], [2, 1, 6], [2, 2, 4]]), { yes: 0, b: 4, bets: [[1, 1, 2]] });
  assert.deepEqual(free([[1, 0, 2], [1, 1, 5], [1, 2, 5], [2, 0, 4], [2, 1, 4], [2, 2, 4]]), { yes: 1, b: 4, bets: [[0, 0, 1]] });
  assert.equal(freeOf(s.path, () => 7n)(token(1, 1)), 7n, "what is not on the path is as it is");
});

test("what is left of the sets of another trade under the same parent is free for the next one, and a bet still is not", async () => {
  const { s } = await read(3, [one, two, three], [at(3, 0, 0.5, token(2, 1))]);
  // sets of both levels were made, and the A of all of them went into another market
  const sets: Array<[number, number, number]> = [[1, 1, 10], [1, 2, 10], [2, 1, 10], [2, 2, 10]], sister = (x: number) => (t: string) => (t === token(2, 0) ? e(x) : 0n);
  const free = (what: Array<[number, number, number]>, below?: (t: string) => bigint) => {
    const { held } = purse(what.map(([n, slot, x]) => [n, slot, e(x)])), f = freeOf(s.path, held, below);
    return [num(f(token(2, 1))), ...betsAbove(s.path, held, f).map((x) => num(x.amount))];
  };
  assert.deepEqual(free(sets), [0, 10], "nobody knows where the A went");
  assert.deepEqual(free(sets, sister(20)), [10]);
  assert.deepEqual(free(sets, sister(4)), [4, 6], "of 10 sets that lack an A only 4 can have lost it there");
  // 3 more B were bought on their own
  assert.deepEqual(free([[1, 1, 10], [1, 2, 10], [2, 1, 13], [2, 2, 10]], sister(20)), [10, 3]);
});

test("what a bet takes: complete sets of every level above, less what is there, and all of it is new money", async () => {
  const { s } = await read(3, [one, two, three], [at(3, 0, 0.5, token(2, 1)), at(3, 0, 0.1)]), none = purse([]).held;
  const own = takes(s, s.boards[0], bet(s, 0, "direct", 0), 10n * E18, none);
  assert.deepEqual(own.mint.steps.map((x) => [x.level, num(x.amount)]), [[0, 10], [1, 10]]);
  assert.equal(num(own.newMoney), 10);
  const some = takes(s, s.boards[0], bet(s, 0, "direct", 0), 10n * E18, purse([[1, 0, 2n * E18], [2, 1, 3n * E18]]).held);
  assert.deepEqual(some.mint.steps.map((x) => [x.level, num(x.amount)]), [[0, 5], [1, 7]]);
  assert.equal(num(some.newMoney), 5);
  // pools against the root's money: the token is bought with it, and only a set needs what is above
  const direct = takes(s, s.boards[1], bet(s, 1, "direct", 0), 10n * E18, none), fade = takes(s, s.boards[1], bet(s, 1, "fade", 0), 10n * E18, none);
  assert.deepEqual([direct.mint.steps.length, num(direct.newMoney), fade.mint.steps.length, num(fade.newMoney)], [0, 10, 2, 10]);
  assert.deepEqual(workOf(s, bet(s, 0, "direct", 0), own).transactions, 6, "two sets, one swap, and an approval before each");
  assert.deepEqual(workOf(s, bet(s, 1, "direct", 0), direct).transactions, 2);
});

test("the fill counts sales as money back only where they bring the root's money", async () => {
  const { s, seer } = await read(2, [one, two], [at(1, 0, 0.4), at(2, 0, 0.3, token(1, 0)), at(2, 1, 0.6, token(1, 0)), at(2, 0, 0.12), at(2, 1, 0.24)]);
  const fill = async (board: number, route: Route, size: number) => {
    const b = bet(s, board, route, 0), t = takes(s, s.boards[board], b, e(size), purse([]).held), [q] = await quoteBets(seer.client, 100, s.boards[board], [{ bet: b, size: t.size }]);
    return fillOf(s, s.boards[board], q, t);
  };
  const near = (x: number | undefined, y: number) => assert.ok(Math.abs(x! - y) < 1e-6, x + " is not " + y);
  const own = await fill(0, "split", 10), root = await fill(1, "split", 10), direct = await fill(0, "direct", 3);
  near(own.sold![0], 6);
  assert.equal(own.spends, 10);
  near(root.sold![0], 2.4);
  near(root.spends, 7.6);
  near(direct.bought, 10);
  assert.equal(direct.spends, 3);
});

test("tokens of money with 6 decimals count in 6", async () => {
  const { s, seer } = await read(1, [one], [at(1, 0, 0.4), at(1, 1, 0.5)]);
  s.root.decimals = 6;
  for (const b of s.boards) for (const p of b.best) if (p) (p.token = { ...p.token, decimals: 6 }), (p.quote = { ...p.quote, decimals: 6 });
  const b = bet(s, 0, "direct", 0), t = takes(s, s.boards[0], b, 3_000_000n, () => 0n), [q] = await quoteBets(seer.client, 100, s.boards[0], [{ bet: b, size: t.size }]);
  assert.ok(Math.abs(fillOf(s, s.boards[0], q, t).bought! - 7.5) < 1e-4);
});

const LIMITS: SizingLimits = { ...DEFAULT_LIMITS, bankroll: 100 };
const means = (o: Partial<Means> = {}): Means => ({ held: purse([]).held, cash: 50, usd: 1.2, usdPerGas: 1e-9, ...o });
async function sizes(n: number, markets: FakeMarket[], pools: FakePool[], typed: Typed, o: Partial<Means> = {}, limits = LIMITS) {
  const { s, seer } = await read(n, markets, pools), est = estimate(s, typed), looked = await look(seer.client, s, est.sides, limits, means(o));
  return { s, seer, looked, best: looked.map((l) => ({ id: l.id, v: bestSize(l.sizes), why: l.why })) };
}

test("a view against the pools becomes a trade, and no view becomes none", async () => {
  const pools = [at(1, 0, 0.4), at(1, 1, 0.55)];
  const { best } = await sizes(1, [one], pools, { own: "0=0.7", weight: "1" }), direct = best.find((x) => x.id === "buying outcome 0")!;
  assert.ok(direct.v!.ok && direct.v!.size > 5 && direct.v!.risk <= 20.000001, JSON.stringify(direct));
  // the pools fill at one price here, so the most that may be lost decides: a quarter of the Kelly stake or 20% of the bankroll
  assert.ok(Math.abs(direct.v!.size - Math.min(20, 25 * ((0.7 - direct.v!.average) / (1 - direct.v!.average)))) < 0.3, String(direct.v!.size));
  const none = await sizes(1, [one], pools, { own: "0.4,0.55,0.05" });
  assert.ok(none.best.every((x) => !x.v && x.why), JSON.stringify(none.best));
});

test("no more new money than the wallet or a limit gives, and sets that are there already are used first", async () => {
  const pools = [at(1, 0, 0.4), at(2, 0, 0.3, token(1, 0)), at(2, 1, 0.6, token(1, 0))], typed: Typed = { own: "0=0.7", weight: "1" };
  const poor = await sizes(2, [one, two], pools, typed, { cash: 2 });
  for (const l of poor.looked) for (const v of l.sizes) assert.ok(num(l.took.get(v.size)!.newMoney) <= 2.000001);
  const held = purse([[1, 0, 3n * E18], [1, 1, 3n * E18], [1, 2, 3n * E18]]).held;
  const { looked } = await sizes(2, [one, two], pools, typed, { cash: 0, held }), l = looked.find((x) => x.bet.route === "direct" && x.bet.outcome === 0)!, best = bestSize(l.sizes)!;
  assert.ok(best.size <= 3 && best.spends === 0, JSON.stringify(best));
});

test("the expected gain counts at what the token above is worth now, and pays for the gas in and out", async () => {
  const pools = [at(1, 0, 0.4), at(2, 0, 0.3, token(1, 0))], typed: Typed = { own: "0=0.7", weight: "1" };
  const v = (await sizes(2, [one, two], pools, typed)).best.find((x) => x.id === "buying outcome 0")!.v!;
  // in tokens of the outcome above the gain is large, and one of them is worth 0.40 now
  assert.ok(Math.abs(v.gainUsd - (v.gain * 0.4 * 1.2 - 2.9e-3)) < 2e-3, JSON.stringify(v));
  const dear = await sizes(2, [one, two], pools, typed, { usdPerGas: 1e-4 });
  assert.match(dear.best.find((x) => x.id === "buying outcome 0")!.why!, /the gas in and out costs \$/);
});

test("both kinds of pools are looked at side by side, by name, and only one of two bets in the same pool is taken", async () => {
  const pools = [at(1, 0, 0.4), at(2, 0, 0.3, token(1, 0)), at(2, 1, 0.6, token(1, 0)), at(2, 0, 0.1), at(2, 1, 0.24)];
  const { s, looked } = await sizes(2, [one, two], pools, { own: "0=0.7", parentValue: "0.4", weight: "1" });
  assert.equal(betName(s, s.boards[1], bet(s, 1, "direct", 0)), "buying outcome 0 in the pools against sMONEY");
  // whatever a market has, no two bets in it are called the same: choose() goes by the name
  for (const n of [2, 3, 6, 7, 8, 9]) {
    const { s: many } = await read(1, [{ n: 1, outcomes: Array.from({ length: n }, (_, i) => "o" + i) }], Array.from({ length: n }, (_, i) => at(1, i, 0.9 / n))), names = allBets(many.boards[0].prices).map((b) => betName(many, many.boards[0], b));
    assert.equal(new Set(names).size, names.length, names.join("\n"));
  }
  assert.ok(looked.some((l) => l.id === "making sets and selling outcome 1 in the pools against the token of the outcome above"));
  const choice = choose(looked, { limits: LIMITS, cash: 50, symbol: "sMONEY" });
  assert.ok(choice.taken.length >= 1 && choice.taken.reduce((a, t) => a + t.verdict.risk, 0) <= 20.000001, JSON.stringify(choice.taken));
  // against the root's money the same token costs 0.1 instead of 0.3 x 0.4
  assert.match(choice.taken[0].id, /in the pools against sMONEY$/);
});

test("a complete set of too many outcomes for one transaction is not proposed, and neither is what the caller leaves out", async () => {
  const many = Array.from({ length: 95 }, (_, i) => "n" + i), pools = [at(1, 0, 0.3), at(1, 1, 0.2)], { s, seer } = await read(1, [{ ...one, outcomes: many }], pools);
  const est = estimate(s, { own: "0=0.05", weight: "1" }), looked = await look(seer.client, s, est.sides, LIMITS, means());
  assert.match(looked.find((l) => l.bet.sells.join() === "0")!.why!, /would need more gas than a transaction may have/);
  const small = await read(1, [one], [at(1, 0, 0.4), at(1, 1, 0.55)]), left = await look(small.seer.client, small.s, estimate(small.s, { own: "0=0.7", weight: "1" }).sides, LIMITS, means(), { leaveOut: (w) => (w.transactions > 2 ? "too many" : undefined) });
  assert.deepEqual(left.filter((l) => l.bet.route !== "direct").map((l) => l.why), ["too many", "too many"]);
});

test("what trade would refuse for its many sales is not proposed: eight pools, and the outcome without one is got by selling all of them", async () => {
  const names = Array.from({ length: 9 }, (_, i) => "n" + i), pools = names.slice(0, 8).map((_, i) => at(1, i, 0.11));
  const { best } = await sizes(1, [{ ...one, outcomes: names }], pools, { own: "8=0.9,0=0.01", weight: "1" }), eight = best.find((l) => l.id === "making sets and selling outcomes 0, 1, 2, 3, 4, 5, 6, 7")!;
  assert.deepEqual([eight.v, eight.why], [undefined, "This would sell 8 outcomes one after the other, and 7 are the most in one trade: until the last one the prices would be others."]);
  assert.ok(best.some((l) => l.v?.ok), "selling fewer of them is still a bet");
});

test("below a number market the most that can be lost is said, and it is never more than the money that was counted", async () => {
  let worse = 0;
  for (const yes of [0.1, 0.5, 0.9]) for (const price of [0.1, 0.4, 0.8]) for (const has of [0, 2]) {
    const markets: FakeMarket[] = [{ ...one, template: 1, high: 10n * E18 }, two], pools = [at(1, 0, yes), at(2, 0, price, token(1, 0)), at(2, 1, 0.9 - price, token(1, 0)), at(2, 0, price * yes), at(2, 1, (0.9 - price) * yes)];
    const held = purse(has ? [0, 1, 2].map((slot) => [1, slot, BigInt(has) * E18]) : []).held;
    const { looked } = await sizes(2, markets, pools, { own: "0=" + Math.min(0.99, price + 0.3).toFixed(2), parentValue: String(yes), weight: "1" }, { held });
    for (const l of looked) for (const v of l.sizes) {
      const counted = num(l.took.get(v.size)!.newMoney) + (l.above ? has : 0);
      assert.ok(v.atWorst <= counted + 1e-6, JSON.stringify({ yes, price, has, id: l.id, v, counted }));
      if (worstText(v, "x", "y")) worse++;
    }
  }
  assert.ok(worse > 20, "too few cases in which it matters: " + worse);
  assert.equal(worstText({ risk: 4, atWorst: 10 }, '"UP"', "sMONEY"), 'If "UP" gets everything, this can lose 10 sMONEY.');
  assert.equal(worstText({ risk: 4, atWorst: 4.05 }, '"UP"', "sMONEY"), undefined);
});

test("a size is written without an exponent and with the digits its token has, and the second look forgives a hair", () => {
  assert.deepEqual([1234, 0.00001234, 5, 0.5005, 1e6].map((x) => sizeText(x, 18)), ["1234", "0.00001234", "5", "0.5005", "1000000"]);
  assert.equal(sizeText(0.0123456, 6), "0.012346");
  assert.deepEqual(again({ ...LIMITS, maxPerMarket: 1 }), { ...LIMITS, kellyFraction: 0.275, maxPerMarket: 1, maxPerRoot: 0.22000000000000003, minEdge: 0.045000000000000005, minGainUsd: 0.009000000000000001 });
});
