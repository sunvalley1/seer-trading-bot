import assert from "node:assert/strict";
import "./no-network.js";
import test from "node:test";
import { SEER_ADDRESSES } from "../src/config.js";
import { atRiskEach, atRiskNow, exposures } from "../src/exposure.js";
import { asItWillBe, readMarketSnapshot, type MarketSnapshot } from "../src/snapshot.js";
import { addr } from "./fake-chain.js";
import { E18, fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ME = addr(0xa11ce), GNO = SEER_ADDRESSES[100].Collateral, e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
type Has = Array<[n: number, slot: number, amount: number]>;
/** Can be lost in market `n` and under its root, rounded to four digits. `said`: what one own token of it pays if its path comes true, by somebody's word. */
async function risk(n: number, markets: FakeMarket[], pools: FakePool[], has: Has, others: number[] = [], together: number[] = [], said?: number) {
  const seer = withPools(fakeSeer(100, markets), 100, pools, { of: ME, has: Object.fromEntries(has.map(([m, slot, x]) => [token(m, slot), e(x)])) });
  const s = await readMarketSnapshot(seer.client, 100, market(n), { leaving: true });
  const at = await atRiskNow(seer.client, s, ME, { others: others.map(market), together: together.map(market) }, said);
  return [Number(at.market.toFixed(4)), Number(at.root.toFixed(4))];
}
const yesNo: FakeMarket = { n: 1, outcomes: ["Yes", "No"] }, child: FakeMarket = { n: 2, parent: 1, slot: 0, outcomes: ["A", "B"] };
const at = (n: number, slot: number, price: number, quote = GNO): FakePool => ({ token: token(n, slot), quote, price });

test("nothing is at risk in an empty wallet or in complete sets, and in a bet it is what the bet is worth now", async () => {
  assert.deepEqual(await risk(1, [yesNo], [at(1, 0, 0.3)], []), [0, 0]);
  assert.deepEqual(await risk(1, [yesNo], [at(1, 0, 0.3)], [[1, 0, 5], [1, 1, 5], [1, 2, 5]]), [0, 0]);
  assert.deepEqual(await risk(1, [yesNo], [at(1, 0, 0.3)], [[1, 0, 10]]), [3, 3]);
});

test("a bet under an outcome counts in its own market and once under the root, next to its sisters", async () => {
  const markets = [yesNo, child, { ...child, n: 3, slot: 1 }], pools = [at(1, 0, 0.4), at(1, 1, 0.6), at(2, 0, 0.5, token(1, 0)), at(3, 0, 0.5, token(1, 1))];
  // 10 sets were made, the 10 Yes went into 20 A at 0.50: without A the No and the Invalid still bring back the 10
  assert.deepEqual(await risk(2, markets, pools, [[2, 0, 20], [1, 1, 10], [1, 2, 10]]), [10, 10]);
  // the No went into the other child: one of the two loses for sure, whatever wins above, and both can
  const both: Has = [[2, 0, 20], [3, 0, 20], [1, 2, 10]];
  assert.deepEqual((await risk(2, markets, pools, both, [3])), [10, 10]);
  assert.deepEqual((await risk(2, markets, pools, both))[0], 10);
});

test("what went from an outcome into other markets is known, so that the rest of its sets is not taken for a bet", async () => {
  const markets = [yesNo, child, { ...child, n: 3, slot: 1 }, { ...child, n: 4 }], pools = [at(1, 0, 0.4), at(1, 1, 0.6), at(2, 0, 0.5, token(1, 0)), at(3, 0, 0.5, token(1, 1))];
  const below = async (has: Has, others: number[]) => {
    const seer = withPools(fakeSeer(100, markets), 100, pools, { of: ME, has: Object.fromEntries(has.map(([m, slot, x]) => [token(m, slot), e(x)])) });
    const s = await readMarketSnapshot(seer.client, 100, market(3), { leaving: true }), now = await atRiskNow(seer.client, s, ME, { others: others.map(market), together: [] });
    return [0, 1, 2].map((slot) => Number(now.below(token(1, slot))) / 1e18);
  };
  assert.deepEqual(await below([[2, 0, 20], [1, 1, 10], [1, 2, 10]], [2, 4]), [20, 0, 0], "20 tokens cost no more than 20");
  assert.deepEqual(await below([[2, 0, 20], [2, 2, 5], [4, 1, 3], [1, 1, 10], [1, 2, 10]], [2, 4]), [23, 0, 0], "two markets under one outcome add up");
  assert.deepEqual(await below([[2, 0, 20], [1, 1, 10], [1, 2, 10]], []), [0, 0, 0], "a market that nobody named is not looked at");
});

test("what can be lost once more is in the wallet is what can be lost when it is there: a plan and the trade after it count the same", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: ["Yes", "No", "Else"] }, child, { ...child, n: 3, slot: 1 }, { n: 4, parent: 1, slot: 2, outcomes: ["DOWN", "UP"], template: 1, high: 100n * E18 }];
  const pools = [at(1, 0, 0.4), at(1, 1, 0.35), at(1, 2, 0.2), at(2, 0, 0.5, token(1, 0)), at(3, 0, 0.3, token(1, 1)), at(3, 1, 0.65, token(1, 1)), at(4, 1, 0.55, token(1, 2))], related = { others: [2, 3, 4, 1].map(market), together: [] };
  const world = (has: Has) => withPools(fakeSeer(100, markets), 100, pools, { of: ME, has: Object.fromEntries(has.map(([m, slot, x]) => [token(m, slot), e(x)])) }).client;
  const look = async (has: Has, account?: typeof ME, list = [2, 3, 4]) => { const client = world(has); return { client, s: await Promise.all(list.map((n) => readMarketSnapshot(client, 100, market(n), { account, leaving: true }))) }; }; // prettier-ignore
  // 10 sets for the first market and their rest; then 6 of the No go on into the second one, and 3 of the Else into the number
  const first: Has = [[1, 1, 10], [1, 2, 10], [1, 3, 10], [2, 0, 20]], all: Has = [[1, 1, 4], [1, 2, 7], [1, 3, 10], [2, 0, 20], [3, 0, 6], [3, 2, 6], [4, 1, 5]];
  const came = (now: Has, then: Has) => (t: string) => then.concat(now.map(([m, slot, x]) => [m, slot, -x])).reduce((a, [m, slot, x]) => a + (token(m, slot).toLowerCase() === t.toLowerCase() ? BigInt(Math.sign(x)) * e(Math.abs(x)) : 0n), 0n);
  const brings = (more: (t: string) => bigint) => (s: MarketSnapshot) => asItWillBe(s, more, () => undefined);
  const near = (a: { market: number; root: number }, b: { market: number; root: number }, what: string) => assert.ok(Math.abs(a.market - b.market) < 1e-9 && Math.abs(a.root - b.root) < 1e-9, what + ": " + [a.market, a.root, "and it is", b.market, b.root].join(" "));
  const now = await look(all, ME), there = await Promise.all(now.s.map((s) => atRiskNow(now.client, s, ME, related))), was = await look(first, ME), before = await atRiskEach(was.client, was.s, ME, was.s.map(() => related));
  assert.ok(there.every((x) => x.market > 0 && x.root > 0));
  before.forEach((x, i) => near(x.with(brings(came(first, all))), there[i], "after the first trade, market " + (i + 2)));
  before.forEach((x, i) => near(x.with(brings(() => 0n)), x, "nothing more, market " + (i + 2)));
  // and where nobody has said whose wallet it is: from the markets alone, the root's own prices with them
  const { s } = await look([], undefined, [2, 3, 4, 1]), nobody = exposures([], s.map((x) => ({ s: x })), s.map(() => related));
  nobody.slice(0, 3).forEach((x, i) => (assert.deepEqual([x.market, x.root, x.below(token(1, 0))], [0, 0, 0n]), near(x.with(brings(came([], all))), there[i], "from nothing, market " + (i + 2))));
});

test("a settled market has nothing left to lose, and what hangs on it has", async () => {
  const pools = [at(2, 0, 0.5, token(1, 0))];
  assert.deepEqual(await risk(2, [{ ...yesNo, payouts: [1, 0, 0], questions: [{ answer: 0n }] }, child], pools, [[1, 0, 7], [2, 0, 20]]), [10, 10]);
  assert.deepEqual(await risk(2, [{ ...yesNo, payouts: [0, 1, 0], questions: [{ answer: 1n }] }, child], pools, [[1, 1, 7], [2, 0, 20]]), [0, 0]);
});

test("markets that were named as one bet count under one root, others do not", async () => {
  const markets = [yesNo, { n: 5, outcomes: ["Yes", "No"] }], pools = [at(1, 0, 0.3), at(5, 0, 0.2)], has: Has = [[1, 0, 10], [5, 0, 10]];
  assert.deepEqual(await risk(1, markets, pools, has, [5]), [3, 3]);
  assert.deepEqual(await risk(1, markets, pools, has, [5], [1, 5]), [3, 5]);
});

/** A contest: two bundles that share the total, in each three of which several can win, and a number for each of those. No pool but in the last ones. */
const top: FakeMarket = { n: 1, template: 1, outcomes: ["Bundle A", "Bundle B"], questions: [{}, {}] }, bundle = (n: number, slot: number): FakeMarket => ({ n, parent: 1, slot, template: 3, outcomes: ["x", "y", "z"] });
const number = (n: number, parent: number, slot: number): FakeMarket => ({ n, parent, slot, template: 1, outcomes: ["DOWN", "UP"], high: 10n * E18 });
const contest = [top, bundle(2, 0), bundle(3, 1), number(4, 2, 0), number(5, 2, 1), number(6, 3, 0)];
const in_ = (n: number, parent: number, slot: number, down: number): FakePool[] => [at(n, 0, down, token(parent, slot)), at(n, 1, 1 - down, token(parent, slot))];
/** what is left of `made` sets of the first market, of both bundles, and of what these numbers were bought with */
const sets = (made: number, used: Array<[number, number]>): Has => [[1, 2, made], ...[2, 3].flatMap((n) => [0, 1, 2, 3].filter((slot) => !used.some(([m, x]) => m === n && x === slot)).map((slot): [number, number, number] => [n, slot, made]))];

test("in a contest what is held in the other markets counts with the measure that somebody gives for this one, and as a whole one without it", async () => {
  const pools = [...in_(4, 2, 0, 0.5), ...in_(5, 2, 1, 0.5), ...in_(6, 3, 0, 0.5)], has: Has = [...sets(60, [[2, 0], [3, 0]]), [4, 1, 120], [6, 1, 120]];
  assert.deepEqual(await risk(5, contest, pools, has, [4, 6]), [0, 120], "each could get all of it");
  // six tokens like these pay 1 together: each gets a sixth when all get the same
  assert.deepEqual(await risk(5, contest, pools, has, [4, 6], [], 1 / 6), [0, 20]);
  assert.deepEqual(await risk(5, contest, pools, has, [4, 6], [], 0.01), [0, 20], "a small word for this one says nothing about the others");
  assert.deepEqual(await risk(5, contest, pools, has, [4, 6], [], 0.25), [0, 30], "but a large one does");
  assert.deepEqual(await risk(5, contest, pools, has, [4, 6], [], 1), [0, 120], "never more than a whole one each");
  // for the market itself it is exact
  assert.deepEqual(await risk(4, contest, pools, has, [5, 6], [], 0.1), [6, 16]);
});

test("a price that fell is a loss that is made already: what is left of the sets is no bet against that outcome", async () => {
  const has: Has = [...sets(60, [[2, 0]]), [4, 1, 120]], fell = [...in_(4, 2, 0, 0.8), ...in_(5, 2, 1, 0.5)], rose = [...in_(4, 2, 0, 0.25), ...in_(5, 2, 1, 0.5)];
  assert.deepEqual(await risk(5, contest, fell, has, [4, 6], [], 1 / 6), [0, 4], "24 tokens of the outcome above are left of it");
  assert.deepEqual(await risk(5, contest, rose, has, [4, 6], [], 1 / 6), [0, 15], "and what it has won since then can be lost again");
  // it was sold with a gain, and 90 tokens of the outcome came back: 60 go into the sets, and 30 are a bet on it, at a third of a half
  const sold: Has = [...sets(60, []).filter(([n, slot]) => n !== 2 || slot), [2, 0, 90]];
  assert.deepEqual(await risk(5, contest, rose, sold, [4, 6], [], 1 / 6), [0, 5]);
});

test("several markets are measured together, each by the word about it", async () => {
  const pools = [...in_(4, 2, 0, 0.5), ...in_(5, 2, 1, 0.5), ...in_(6, 3, 0, 0.5)], has: Has = [...sets(60, [[2, 0], [3, 0]]), [4, 1, 120], [6, 1, 120]];
  const seer = withPools(fakeSeer(100, contest), 100, pools, { of: ME, has: Object.fromEntries(has.map(([m, slot, x]) => [token(m, slot), e(x)])) });
  const all = await Promise.all([4, 5, 6].map((n) => readMarketSnapshot(seer.client, 100, market(n), { leaving: true }))), none = { others: [], together: [] };
  const each = async (said: Array<number | undefined>) => (await atRiskEach(seer.client, all, ME, [none, none, none], said)).map((x) => [Number(x.market.toFixed(4)), Number(x.root.toFixed(4))]);
  assert.deepEqual(await each([0.1, 0.2, 0.05]), [[6, 9], [0, 9], [3, 9]]);
  assert.deepEqual(await each([0.1, 0.2, undefined]), [[6, 18], [0, 18], [60, 18]], "nobody said anything about the last one: next to the others it counts with an equal part, more than that by as much as the largest word has");
});

test("what was bought with the root's money counts with its price, also where nobody trades the outcome above", async () => {
  // one question in three parts, each on the outcome that stands for all others in the part before it
  const parts: FakeMarket[] = [{ n: 1, outcomes: ["a", "b", "Other"] }, { n: 2, parent: 1, slot: 2, outcomes: ["c", "d", "Other"] }, { n: 3, parent: 2, slot: 2, outcomes: ["e", "f", "Other"] }];
  const pools = [at(1, 0, 0.2), at(1, 1, 0.15), at(2, 0, 0.1), at(2, 1, 0.1), at(3, 0, 0.05), at(3, 1, 0.12)];
  assert.deepEqual(await risk(2, parts, pools, [[2, 0, 80]], [1, 3]), [8, 8]);
  assert.deepEqual(await risk(3, parts, pools, [[2, 0, 80]], [1, 2]), [0, 8]);
  assert.deepEqual(await risk(1, parts, pools, [[1, 0, 30], [2, 0, 80], [3, 1, 50]], [2, 3]), [20, 20], "6 and 8 and 6, and only one of them can win");
  assert.deepEqual(await risk(3, parts, pools, [[1, 0, 30], [2, 0, 80], [3, 1, 50]], [1, 2]), [6, 20]);
  // complete sets down to the last part lose nothing, and one outcome sold out of them only what the others are worth less then
  const sets: Has = [[1, 0, 10], [1, 1, 10], [1, 3, 10], [2, 0, 10], [2, 1, 10], [2, 3, 10], ...[0, 1, 2, 3].map((slot): [number, number, number] => [3, slot, 10])];
  assert.deepEqual(await risk(3, parts, pools, sets, [1, 2]), [0, 0]);
  assert.deepEqual((await risk(3, parts, pools, sets.filter(([n, slot]) => n !== 1 || slot !== 0), [1, 2]))[1], 8, "without a, that pays 0.2, 10 sets are worth 8, and nothing is left if it wins");
});

test("under a number the outcome above counts with its expected share", async () => {
  const pools = [at(1, 0, 0.4), at(1, 1, 0.6), at(2, 0, 0.5, token(1, 0))];
  assert.deepEqual(await risk(2, [{ ...yesNo, template: 1, high: 10n * E18 }, child], pools, [[2, 0, 20], [1, 1, 10], [1, 2, 10]]), [4, 4]);
});
