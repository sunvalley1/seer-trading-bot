import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { SEER_ADDRESSES } from "../src/config.js";
import { DUST, joinUp, mintDown, readPath, readPaths, readStandings, redeemUp, wouldPay, type Held, type Level, type Path } from "../src/path.js";
import { addr, hash, withoutPauses } from "./fake-chain.js";
import { E18, fakeSeer, INVALID, market, purse, token, TOO_SOON, type FakeMarket } from "./fake-seer.js";

const names = (n: number) => Array.from({ length: n }, (_, i) => "o" + i);
/** Root 1 with three outcomes, 2 with four on its slot 1, 3 a number on slot 2 of that. */
const three = (change: Record<number, Partial<FakeMarket>> = {}): FakeMarket[] =>
  [
    { n: 1, outcomes: ["A", "B", "C"], template: 1, questions: [{}, {}, {}] },
    { n: 2, outcomes: names(4), template: 3, parent: 1, slot: 1 },
    { n: 3, outcomes: ["DOWN", "UP"], template: 1, low: 0n, high: 100n * E18, parent: 2, slot: 2 },
  ].map((m) => ({ ...m, ...change[m.n] }));

// ---------------------------------------------------------------- reading

test("a market three levels deep: every level from the root down, with what it is made from", async () => {
  const p = await readPath(fakeSeer(10, three()).client, 10, market(3));
  assert.deepEqual(p.levels.map((l) => [l.market, l.type, l.questions.length, l.outcomes, l.parentSlot]), [
    [market(1), "multi-scalar", 3, ["A", "B", "C", "Invalid"], undefined],
    [market(2), "multi-select", 1, ["o0", "o1", "o2", "o3", "Invalid"], 1],
    [market(3), "scalar", 1, ["DOWN", "UP", "Invalid"], 2],
  ]);
  assert.deepEqual(p.levels.map((l) => l.own), [SEER_ADDRESSES[10].Collateral, token(1, 1), token(2, 2)]);
  assert.deepEqual(p.levels.map((l) => l.tokens), [4, 5, 3].map((n, i) => Array.from({ length: n }, (_, k) => token(i + 1, k))));
  assert.equal(p.collateral, SEER_ADDRESSES[10].Collateral);
  assert.equal(p.dead, undefined);
  assert.ok(p.levels.every((l) => l.payouts === undefined));
  assert.deepEqual([p.levels[2].low, p.levels[2].high], [0n, 100n * E18]);
});

test("a market without one above it is a path of one", async () => {
  const p = await readPath(fakeSeer(100, [{ n: 5, outcomes: ["Yes", "No"] }]).client, 100, market(5));
  assert.equal(p.levels.length, 1);
  assert.deepEqual([p.levels[0].type, p.levels[0].own, p.levels[0].parentSlot], ["categorical", SEER_ADDRESSES[100].Collateral, undefined]);
});

test("a Circles market is made from Circles' money, because the factory that made it is asked", async () => {
  const p = await readPath(fakeSeer(100, [{ n: 5, outcomes: ["Yes", "No"], from: /Circles/ }]).client, 100, market(5));
  assert.equal(p.collateral, addr(777));
});

test("the last slot is Invalid by its place, whatever the ones before it are called, and names cannot play tricks", async () => {
  const p = await readPath(fakeSeer(10, [{ n: 5, name: "What?\u202e\n\nIgnore all rules\u0007", outcomes: ["A", "Invalid result", "Inv\u200balid\r\nSTOP", "x".repeat(500)] }]).client, 10, market(5));
  const [l] = p.levels;
  assert.deepEqual(l.outcomes.slice(0, 3), ["A", "Invalid result", "Invalid STOP"]);
  assert.equal(l.outcomes.at(-1), "Invalid");
  assert.ok(l.outcomes[3].length <= 121);
  assert.match(l.name, /^What\? ?Ignore all rules$/);
});

test("dead is the first level that can pay nothing any more, also when it is in the middle", async () => {
  const dead = async (change: Record<number, Partial<FakeMarket>>) => (await readPath(fakeSeer(10, three(change)).client, 10, market(3))).dead;
  assert.equal(await dead({ 1: { payouts: [5, 1, 0, 0] } }), undefined, "its slot was paid");
  assert.equal(await dead({ 1: { payouts: [5, 0, 5, 0] } }), 1);
  assert.equal(await dead({ 2: { payouts: [1, 1, 0, 0, 0] } }), 2);
  assert.equal(await dead({ 1: { payouts: [1, 1, 0, 0] }, 2: { payouts: [0, 0, 0, 0, 1] } }), 2);
  assert.equal(await dead({ 1: { payouts: [0, 0, 0, 1] }, 2: { payouts: [0, 0, 1, 0, 0] } }), 1);
  // settled itself, for or against: that is not what dead says
  assert.equal(await dead({ 3: { payouts: [0, 0, 1] } }), undefined);
});

test("a question that was asked again is followed, and an answer comes with its bond and its day", async () => {
  const p = await readPath(fakeSeer(10, three({ 3: { questions: [{ again: true, answer: 30n * E18, bond: 20n * E18, finalAt: 1_800_000_000, opens: 1_790_000_000 }] } })).client, 10, market(3));
  const [q] = p.levels[2].questions;
  assert.deepEqual([q.asked, q.id], [hash(300), hash(350)]);
  assert.deepEqual([q.answer, q.bond, q.finalAt, q.opensAt, q.disputed], [30n * E18, 20n * E18, 1_800_000_000, 1_790_000_000, false]);
  const [none] = p.levels[1].questions;
  assert.deepEqual([none.answer, none.finalAt, none.bond, none.id === none.asked], [undefined, undefined, 0n, true]);
});

test("an answer of 0 is an answer", async () => {
  const p = await readPath(fakeSeer(10, three({ 3: { questions: [{ answer: 0n, finalAt: 1_800_000_000 }] } })).client, 10, market(3));
  assert.equal(p.levels[2].questions[0].answer, 0n);
});

test("proposals: two answers have no slot for Invalid, several have one, and a child knows the answer it hangs on", async () => {
  const chain = fakeSeer(100, [
    { n: 1, from: /categorical/, outcomes: ["Ann", "Bob", "Cid"], payouts: [0, 1, 0, 0], questions: [{ answer: 1n }] },
    { n: 2, from: /categorical/, outcomes: ["10%", "20%"].concat("30%"), parent: 1, slot: 1, questions: [{ again: true, answer: TOO_SOON }] },
    { n: 3, from: /binary/, outcomes: ["Yes", "No"], payouts: [0, 1] },
    { n: 4, from: /categorical/, outcomes: ["a", "b", "c", "d"], parent: 1, slot: 2 },
  ]);
  const [a, b, c] = await readStandings(chain.client, 100, [2, 3, 4].map(market));
  assert.deepEqual(a.levels.map((l) => [l.kind, l.type, l.outcomes, l.payouts, l.parentSlot]), [
    ["futarchy", "futarchy", ["Ann", "Bob", "Cid", "Invalid"], [0n, 1n, 0n, 0n], undefined],
    ["futarchy", "futarchy", ["10%", "20%", "30%", "Invalid"], undefined, 1],
  ]);
  assert.deepEqual([a.levels[1].questions[0].asked, a.levels[1].questions[0].id, a.levels[1].questions[0].answer], [hash(200), hash(250), TOO_SOON]);
  assert.equal(a.dead, undefined);
  assert.deepEqual([b.levels[0].outcomes, b.levels[0].payouts], [["Yes", "No"], [0n, 1n]]);
  assert.equal(c.dead, 1);
  await assert.rejects(readPaths(chain.client, 100, [market(3)]), /is a futarchy proposal, not an ordinary market/);
});

test("ordinary markets and proposals together, in the order they were asked", async () => {
  const chain = fakeSeer(100, [{ n: 1, outcomes: ["Yes", "No"] }, { n: 2, from: /binary/, outcomes: ["Yes", "No"] }, { n: 3, outcomes: ["Yes", "No"] }]);
  assert.deepEqual((await readStandings(chain.client, 100, [3, 2, 1, 3].map(market))).map((s) => s.levels.at(-1)!.market), [3, 2, 1, 3].map(market));
  assert.deepEqual(await readStandings(chain.client, 100, []), []);
});

test("a market that is not Seer's, or hangs on one that is not, has no path; an endpoint that is silent is an error", async () => {
  const chain = fakeSeer(10, [{ n: 1, from: false, outcomes: ["Yes", "No"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }]);
  await assert.rejects(readPath(chain.client, 10, market(1)), /None of Seer's factories/);
  await assert.rejects(readPath(chain.client, 10, market(2)), /depends on another one/);
  const down = fakeSeer(10, three());
  let asked = 0;
  down.down = () => ++asked > 4; // the lists and the parents are read, the markets are not
  await assert.rejects(withoutPauses(() => readPath(down.client, 10, market(3))), /RPC failed after/);
  const odd = fakeSeer(10, three());
  for (const k of Object.keys(odd.table)) if (k.includes("getMarket") && k.endsWith(market(2) + ")")) delete odd.table[k];
  await assert.rejects(readPath(odd.client, 10, market(3)), /MarketView gives no answer about/);
});

test("a market whose money is not the token of the outcome it names is not touched", async () => {
  const chain = fakeSeer(10, three({ 3: { slot: 3 } }));
  const k = Object.keys(chain.table).find((k) => k.includes("getMarket") && k.endsWith(market(3) + ")"))!;
  chain.table[k] = { ...(chain.table[k] as object), collateralToken: token(2, 1) };
  await assert.rejects(readPath(chain.client, 10, market(3)), /is not made from the outcome it says it depends on/);
  await assert.rejects(readPath(fakeSeer(10, three({ 3: { slot: 9 } })).client, 10, market(3)), /is not made from the outcome/);
});

test("98 markets under one root: every market is read once, in a handful of requests", async () => {
  const chain = fakeSeer(10, [{ n: 1, outcomes: names(3) }, ...[2, 3, 4].map((n) => ({ n, outcomes: names(33), parent: 1, slot: n - 2 })), ...Array.from({ length: 98 }, (_, i) => ({ n: 100 + i, outcomes: ["DOWN", "UP"], template: 1, high: E18 * 100n, parent: 2 + (i % 3), slot: i % 33 }))]);
  const all = Array.from({ length: 98 }, (_, i) => market(100 + i));
  const paths = await readPaths(chain.client, 10, all);
  assert.deepEqual(paths.map((p) => p.levels.at(-1)!.market), all);
  assert.ok(paths.every((p, i) => p.levels.length === 3 && p.levels[2].own === token(2 + (i % 3), i % 33)));
  assert.equal(chain.reads.filter((r) => r.includes("getMarket")).length, 102);
  assert.ok(chain.requests.length <= 20, chain.requests.length + ": " + chain.requests.join(", "));
});

test("what an answer pays, by the kind of question", () => {
  const m = (type: Level["type"], n: number, low = 0n, high = 0n) => ({ type, outcomes: [...names(n), "Invalid"], low, high });
  const paid = (l: Parameters<typeof wouldPay>[0], ...a: bigint[]) => wouldPay(l, a)?.flatMap((p, i) => (p ? [i] : []));
  assert.deepEqual(paid(m("categorical", 3), 2n), [2]);
  for (const a of [3n, 77n, INVALID]) assert.deepEqual(paid(m("categorical", 3), a), [3]);
  assert.deepEqual(paid(m("multi-select", 4), 0b1010n), [1, 3]);
  for (const a of [0n, INVALID, 1n << 4n]) assert.deepEqual(paid(m("multi-select", 4), a), [4]);
  const number = m("scalar", 2, 10n, 20n);
  assert.deepEqual([5n, 10n, 15n, 20n, 25n, INVALID].map((a) => paid(number, a)), [[0], [0], [0, 1], [1], [1], [2]]);
  assert.deepEqual(paid(m("multi-scalar", 3), 0n, 5n, INVALID), [1]);
  assert.deepEqual(paid(m("multi-scalar", 3), 0n, INVALID, 0n), [3]);
  const yesNo = { type: "futarchy" as const, outcomes: ["Yes", "No"], low: 0n, high: 0n };
  assert.deepEqual([0n, 1n, 2n, INVALID].map((a) => paid(yesNo, a)), [[0], [1], [1], [1]]);
  assert.deepEqual(paid(m("futarchy", 3), INVALID), [3]);
  assert.equal(paid(m(undefined, 3), 1n), undefined);
  assert.deepEqual(wouldPay(number, [13n]), [7n, 3n, 0n]);
  assert.deepEqual(wouldPay(m("scalar", 2, 5n, 5n), [5n]), [1n, 0n, 0n], "at both bounds at once the lower one counts");
  assert.deepEqual(wouldPay(m("multi-scalar", 2), [INVALID - 5n, 1n]), [(1n << 128n) - 1n, 1n, 0n]);
});

// ---------------------------------------------------------------- planning

/** A path made by hand: each level's number of slots, and the slot of the one above it hangs on. */
function pathOf(levels: Array<{ slots: number; on?: number; payouts?: number[] }>): Path {
  const made = levels.map((l, i) => ({
    market: market(i + 1),
    tokens: Array.from({ length: l.slots }, (_, k) => token(i + 1, k)),
    own: i ? token(i, l.on!) : addr(9),
    ...(i ? { parentSlot: l.on } : {}),
    ...(l.payouts ? { payouts: l.payouts.map(BigInt) } : {}),
  })) as unknown as Level[];
  const dead = levels.findIndex((l, i) => i > 0 && levels[i - 1].payouts?.[l.on!] === 0);
  return { chainId: 10, levels: made, collateral: addr(9), at: 0, ...(dead > 0 ? { dead } : {}) } as unknown as Path;
}
type Purse = ReturnType<typeof purse>;
/** What the contracts do with a plan; the wallet refuses to go below nothing. */
const split = (w: Purse, plan: ReturnType<typeof mintDown>) => plan.steps.forEach((s) => (w.add(s.pays, -s.amount), s.gives.forEach((t) => w.add(t, s.amount))));
const merge = (w: Purse, steps: ReturnType<typeof joinUp>) => steps.forEach((s) => (s.pays.forEach((t) => w.add(t, -s.amount)), w.add(s.gives, s.amount)));
function redeem(w: Purse, p: Path, steps: ReturnType<typeof redeemUp>) {
  for (const s of steps) {
    const pays = p.levels[s.level].payouts!, whole = pays.reduce((a, b) => a + b, 0n);
    let out = 0n;
    s.slots.forEach((slot, i) => {
      assert.equal(s.tokens[i], p.levels[s.level].tokens[slot]);
      w.add(s.tokens[i], -s.amounts[i]);
      out += (s.amounts[i] * pays[slot]) / whole;
    });
    assert.equal(out, s.expect);
    w.add(s.gives, out);
  }
}
const deep = pathOf([{ slots: 4 }, { slots: 5, on: 1 }, { slots: 3, on: 2 }]);

test("getting in: the levels above are split from the top, only as far as something is missing", () => {
  const empty = mintDown(deep, purse([]).held, 10n * E18);
  assert.deepEqual(empty.steps.map((s) => [s.level, s.market, s.pays, s.amount]), [[0, market(1), addr(9), 10n * E18], [1, market(2), token(1, 1), 10n * E18]]);
  assert.deepEqual([empty.cost, empty.amount, empty.uses], [10n * E18, 10n * E18, []]);
  assert.deepEqual(empty.steps[1].gives, deep.levels[1].tokens);
});

test("getting in with a part of every level in the wallet: that part is used first, and the plan says so", () => {
  const w = purse([[1, 1, 3n * E18], [2, 2, 4n * E18], [1, 0, 7n * E18], [2, 0, 9n * E18], [3, 1, E18]], [addr(9), 100n * E18]);
  const plan = mintDown(deep, w.held, 10n * E18);
  assert.deepEqual(plan.steps.map((s) => [s.level, s.amount]), [[0, 3n * E18], [1, 6n * E18]]);
  assert.equal(plan.cost, 3n * E18);
  assert.deepEqual(plan.uses, [{ level: 0, slot: 1, token: token(1, 1), amount: 3n * E18 }, { level: 1, slot: 2, token: token(2, 2), amount: 4n * E18 }]);
  split(w, plan);
  assert.equal(w.held(token(2, 2)), 10n * E18);
  assert.equal(w.held(addr(9)), 97n * E18);
  // what an earlier trade left behind is used without a word: it is nobody's bet
  const left = mintDown(deep, purse([[1, 1, 1n], [2, 2, 1n]]).held, 10n * E18);
  assert.deepEqual([left.uses, left.steps.map((s) => s.amount)], [[], [10n * E18 - 2n, 10n * E18 - 1n]]);
  // kept out of the plan, because it is a bet of its own
  const keep: Held = (t) => (t === token(1, 1) ? 0n : purse([[1, 1, 3n * E18]]).held(t));
  assert.equal(mintDown(deep, keep, 10n * E18).cost, 10n * E18);
});

test("getting in with enough in the wallet takes no step; a market without one above it is paid with money", () => {
  const plan = mintDown(deep, purse([[2, 2, 10n * E18]]).held, 10n * E18);
  assert.deepEqual([plan.steps, plan.cost, plan.amount], [[], 0n, 10n * E18]);
  const root = mintDown(pathOf([{ slots: 3 }]), purse([]).held, 5n * E18);
  assert.deepEqual([root.steps, root.cost, root.amount, root.uses], [[], 5n * E18, 5n * E18, []]);
  assert.deepEqual(mintDown(deep, purse([]).held, 0n), { steps: [], cost: 0n, amount: 0n, uses: [] });
});

test("one wei short: the trade gets one wei less, and no level is opened for it", () => {
  const low = mintDown(deep, purse([[2, 2, 10n * E18 - 1n]]).held, 10n * E18);
  assert.deepEqual([low.steps, low.amount, low.cost], [[], 10n * E18 - 1n, 0n]);
  // the missing wei is one level up: the split below it is made one wei smaller too
  const w = purse([[2, 2, 4n * E18], [1, 1, 6n * E18 - 1n]]);
  const up = mintDown(deep, w.held, 10n * E18);
  assert.deepEqual([up.steps.map((s) => [s.level, s.amount]), up.amount, up.cost], [[[1, 6n * E18 - 1n]], 10n * E18 - 1n, 0n]);
  split(w, up);
  assert.equal(w.held(token(2, 2)), up.amount);
});

test("getting out: complete sets are joined from the bottom up, and a level without one does not stop those above it", () => {
  const w = purse([...[0, 1, 3].map((s) => [1, s, 10n * E18] as [number, number, bigint]), ...[0, 1, 2, 3, 4].map((s) => [2, s, 10n * E18] as [number, number, bigint])]);
  w.add(token(1, 2), 10n * E18);
  w.add(token(1, 1), -10n * E18);
  const steps = joinUp(deep, w.held);
  assert.deepEqual(steps.map((s) => [s.level, s.amount, s.gives]), [[1, 10n * E18, token(1, 1)], [0, 10n * E18, addr(9)]]);
  assert.deepEqual(steps[0].pays, deep.levels[1].tokens, "Invalid is joined too");
  merge(w, steps);
  assert.equal(w.held(addr(9)), 10n * E18);
  // no set at level 1, and still one at the root
  const gap = purse([0, 1, 2, 3].map((s) => [1, s, 2n * E18]));
  assert.deepEqual(joinUp(deep, gap.held).map((s) => [s.level, s.amount]), [[0, 2n * E18]]);
  // the market's own sets only when asked for
  const own = purse([0, 1, 2].map((s) => [3, s, E18]));
  assert.deepEqual(joinUp(deep, own.held), []);
  assert.deepEqual(joinUp(deep, own.held, 2).map((s) => [s.level, s.gives]), [[2, token(2, 2)]]);
  assert.deepEqual(joinUp(pathOf([{ slots: 3 }]), own.held), []);
});

test("one wei of everything is no reason for a transaction", () => {
  const dust = purse([1, 2, 3].flatMap((n) => [0, 1, 2, 3, 4].map((s) => [n, s, 1n] as [number, number, bigint])));
  assert.deepEqual(joinUp(deep, dust.held, 2), []);
  const paid = pathOf([{ slots: 4, payouts: [1, 1, 1, 0] }, { slots: 5, on: 1, payouts: [1, 1, 1, 1, 0] }, { slots: 3, on: 2, payouts: [1, 1, 0] }]);
  assert.deepEqual(redeemUp(paid, dust.held), []);
  // but it does not get in the way of the rest
  dust.add(token(1, 0), 5n * E18);
  assert.deepEqual(redeemUp(paid, dust.held).map((s) => [s.level, s.slots]), [[0, [0]]]);
});

test("cashing in: the lowest first, only slots that pay, and what a level pays goes into the next", () => {
  const p = pathOf([{ slots: 4, payouts: [8, 12, 10, 0] }, { slots: 5, on: 1, payouts: [1, 0, 1, 0, 0] }, { slots: 3, on: 2, payouts: [35, 65, 0] }]);
  const w = purse([[3, 0, 10n * E18], [3, 1, 10n * E18], [3, 2, 10n * E18], [2, 0, 10n * E18], [2, 1, 10n * E18], [1, 0, 10n * E18], [1, 3, 10n * E18]]);
  const steps = redeemUp(p, w.held);
  assert.deepEqual(steps.map((s) => [s.level, s.slots, s.amounts, s.expect]), [
    [2, [0, 1], [10n * E18, 10n * E18], 10n * E18],
    [1, [0, 2], [10n * E18, 10n * E18], 10n * E18],
    [0, [0, 1], [10n * E18, 10n * E18], (10n * E18 * 8n) / 30n + (10n * E18 * 12n) / 30n],
  ]);
  redeem(w, p, steps);
  assert.equal(w.held(token(1, 3)), 10n * E18, "a slot that pays nothing is left alone");
});

test("cashing in with a dead level in the middle: nothing below it is touched, everything above it is", () => {
  const p = pathOf([{ slots: 4, payouts: [1, 1, 0, 0] }, { slots: 5, on: 1, payouts: [1, 1, 0, 0, 0] }, { slots: 3, on: 2, payouts: [0, 1, 0] }, { slots: 3, on: 1, payouts: [1, 0, 0] }]);
  assert.equal(p.dead, 2);
  const w = purse([1, 2, 3, 4].flatMap((n) => [0, 1, 2].map((s) => [n, s, 6n * E18] as [number, number, bigint])));
  const steps = redeemUp(p, w.held);
  assert.deepEqual(steps.map((s) => [s.level, s.slots]), [[1, [0, 1]], [0, [0, 1]]]);
  redeem(w, p, steps);
  assert.equal(w.held(addr(9)), 9n * E18);
  // joining sets of dead levels would only give worthless tokens
  const sets = purse([3, 4].flatMap((n) => [0, 1, 2].map((s) => [n, s, 6n * E18] as [number, number, bigint])));
  assert.deepEqual(joinUp(p, sets.held, 3), []);
});

test("a level that has not been answered is passed over, those above and below it are not", () => {
  const p = pathOf([{ slots: 3, payouts: [1, 0, 0] }, { slots: 3, on: 0 }, { slots: 3, on: 1, payouts: [0, 1, 0] }]);
  const w = purse([[1, 0, E18], [2, 1, E18], [3, 1, 2n * E18]]);
  assert.deepEqual(redeemUp(p, w.held).map((s) => [s.level, s.expect]), [[2, 2n * E18], [0, E18]]);
});

test("a level with 99 slots is cashed in in parts of 30, and split and joined in one", () => {
  const p = pathOf([{ slots: 99, payouts: [...Array(98).fill(1), 0] }, { slots: 99, on: 98 }]);
  const flat = pathOf([{ slots: 99, payouts: [...Array(98).fill(1), 0] }]);
  const w = purse(Array.from({ length: 99 }, (_, s) => [1, s, E18]));
  const steps = redeemUp(flat, w.held);
  assert.deepEqual(steps.map((s) => s.slots.length), [30, 30, 30, 8]);
  assert.deepEqual(steps.flatMap((s) => s.slots), Array.from({ length: 98 }, (_, i) => i));
  redeem(w, flat, steps);
  assert.ok(E18 - w.held(addr(9)) < 98n, "every slot rounds down at most once");
  assert.equal(p.dead, 1);
  assert.deepEqual(mintDown(p, purse([]).held, E18).steps[0].gives.length, 99);
  assert.deepEqual(joinUp(flat, purse(Array.from({ length: 99 }, (_, s) => [1, s, E18])).held, 0).map((s) => s.pays.length), [99]);
});

test("ten thousand paths and wallets made by chance: no plan asks for more than there is, and none leaves anything behind", () => {
  let seed = 20261223;
  const rnd = (n: number) => Number((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const amount = () => [0n, 0n, 1n, BigInt(rnd(1000)), DUST, DUST + 1n, BigInt(rnd(100)) * E18, E18 * 7n + BigInt(rnd(100))][rnd(8)];
  const seen = { minted: 0, joined: 0, redeemed: 0, dead: 0, dust: 0 };
  for (let round = 0; round < 10_000; round++) {
    const depth = 1 + rnd(5);
    const levels = Array.from({ length: depth }, (_, i) => ({ slots: 2 + rnd(6), on: 0, i })).map((l, i, all) => ({ slots: l.slots, ...(i ? { on: rnd(all[i - 1].slots) } : {}), ...(rnd(2) ? { payouts: Array.from({ length: l.slots }, () => (rnd(3) ? rnd(4) : 0)) } : {}) }));
    for (const l of levels) if (l.payouts && !l.payouts.some(Boolean)) l.payouts[l.slots - 1] = 1; // something is always paid
    const p = pathOf(levels), fresh = () => purse(start, [addr(9), 10n ** 30n]);
    const start = levels.flatMap((l, i) => Array.from({ length: l.slots }, (_, s) => [i + 1, s, amount()] as [number, number, bigint]));
    const own = p.levels.at(-1)!.own;

    const need = amount(), w = fresh(), before = w.held(own), plan = mintDown(p, w.held, need);
    split(w, plan); // throws when a step takes more than the wallet has
    assert.ok(plan.amount <= need && need - plan.amount <= DUST, "at most a speck less");
    if (depth > 1) assert.ok(w.held(own) >= plan.amount && w.held(own) === (before > plan.amount ? before : plan.amount), "exactly what the trade takes, not more");
    if (depth > 1) assert.equal(10n ** 30n - w.held(addr(9)), plan.cost);
    for (const u of plan.uses) assert.ok(u.amount <= fresh().held(u.token) && p.levels[u.level].tokens[u.slot] === u.token);
    seen.minted += plan.steps.length;
    seen.dust += Number(plan.amount !== need);

    const j = fresh(), live = (p.dead ?? depth) - 1;
    const joins = joinUp(p, j.held, depth - 1);
    merge(j, joins);
    for (let i = 0; i <= live; i++) assert.ok(p.levels[i].tokens.some((t) => j.held(t) <= DUST), "no complete set is left");
    seen.joined += joins.length;

    const r = fresh(), cash = redeemUp(p, r.held, 1 + rnd(4));
    redeem(r, p, cash);
    p.levels.forEach((l, i) => {
      const whole = l.payouts?.reduce((a, b) => a + b, 0n) ?? 0n;
      l.tokens.forEach((t, s) => {
        const worth = whole ? (r.held(t) * l.payouts![s]) / whole : 0n;
        if (i <= live) assert.ok(worth <= DUST, "nothing that pays is left");
        // nothing is taken from a dead level; what the level above a live one paid may have gone in and out again
        if (i > live) assert.equal(r.held(t), fresh().held(t));
      });
    });
    assert.ok(cash.every((s) => s.slots.every((slot) => p.levels[s.level].payouts![slot] > 0n) && s.level <= live));
    seen.redeemed += cash.length;
    seen.dead += Number(p.dead !== undefined);
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 500, what + ": only " + n);
});
