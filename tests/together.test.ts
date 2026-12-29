/** Trades in several markets that are made one after the other: what a later one finds in the wallet, and what it costs then. No network. */
import assert from "node:assert/strict";
import "./no-network.js";
import test from "node:test";
import type { Allowance } from "../src/allowance.js";
import { SEER_ADDRESSES } from "../src/config.js";
import { look, type Means } from "../src/entry.js";
import { estimate, ownPays } from "../src/estimate.js";
import { exposures } from "../src/exposure.js";
import { bestSize, DEFAULT_LIMITS } from "../src/sizing.js";
import { readMarketSnapshot } from "../src/snapshot.js";
import { planTogether, type Wish } from "../src/together.js";
import { E18, fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const top: FakeMarket = { n: 1, outcomes: ["Left", "Right", "Back"] }, below = (n: number, slot: number): FakeMarket => ({ n, parent: 1, slot, outcomes: ["A", "B"] });
/** `takes`: no more than so many tokens can be sold to it */
const pool = (n: number, slot: number, price: number, takes?: number): FakePool => ({ token: token(n, 0), quote: token(1, slot), price, holds: [10_000n * E18, 10_000n * E18], ...(takes ? { takes: BigInt(takes) * E18 } : {}) });
const limits = { ...DEFAULT_LIMITS, maxPerRoot: 1, bankroll: 100 }, nothing = () => 0n;
/** for a wallet with nothing in it */
const wished = (list: Array<Omit<Wish, "atRisk" | "sides">>): Wish[] => {
  const all = list.map((w) => ({ ...w, sides: estimate(w.s, w.numbers).sides }));
  return exposures([], all.map(({ s, sides }) => ({ s, pays: ownPays(sides) })), all.map(() => ({ others: [], together: [] }))).map((atRisk, i) => ({ ...all[i], atRisk }));
};
const money = (gasUsd: number): Allowance => ({ limitUsd: 1, usd: 1, gasUsd, cash: 100, bankroll: 100, one: 100, all: 100, notes: [], unattended: true });
/** Two markets on two outcomes of one parent, each token above worth 0.3. The pool of the second one takes only 5. */
async function two() {
  const { client } = withPools(fakeSeer(100, [top, below(2, 0), below(3, 1)]), 100, [pool(2, 0, 0.4), pool(3, 1, 0.4, 5)]);
  const wish = async (n: number) => {
    const s = await readMarketSnapshot(client, 100, market(n), { leaving: true });
    return { s, numbers: { own: "0=0.8", weight: "1", parentValue: "0.3", unitValue: "1" }, name: "market " + n };
  };
  return { client, wishes: wished([await wish(2), await wish(3)]) };
}

test("the gas of the sets above is paid once: a trade that is not worth it alone is made after the one that makes them", async () => {
  const { client, wishes } = await two(), plan = (list: Wish[], gasUsd: number) => planTogether(client, list, { money: money(gasUsd), limits });
  // so expensive that the second one cannot pay for sets of its own
  let gas = 1e-8;
  while ((await plan([wishes[1]], gas)).taken.length) gas *= 1.1;
  const both = await plan(wishes, gas), [one, later] = both.taken;
  assert.deepEqual(both.taken.map((x) => x.wish.name), ["market 2", "market 3"]);
  assert.equal(one.later, false);
  assert.equal(later.later, true, "it takes less new money than it would by itself");
  assert.ok(one.t.mint.steps.length === 1 && later.t.mint.steps.length === 0 && later.t.mint.uses.length === 1, "the first makes the sets and the second uses what is left of them");
  assert.ok(both.gainUsd > one.v.gainUsd && Math.abs(both.gainUsd - one.v.gainUsd - later.v.gainUsd) < 1e-9);
  // and the first one still has to be worth it with the gas of all sets, because it is judged alone when it is made
  while ((await plan([wishes[0]], gas)).taken.length) gas *= 1.3;
  assert.deepEqual((await plan(wishes, gas)).taken, []);
});

test("together they take what the largest one takes, and that is what the wallet has to have", async () => {
  const { client, wishes } = await two(), both = await planTogether(client, wishes, { money: money(1e-9), limits });
  assert.equal(both.taken.length, 2);
  const sizes = both.taken.map((x) => x.v.size);
  assert.ok(Math.abs(both.needs - Math.max(...sizes)) < 1e-6, both.needs + " " + sizes);
  assert.equal(sizes[0], Math.max(...sizes), "the largest one makes the sets");
});

test("what hangs on different answers of one market is not lost together: only one of them comes true, and the sets have lost nothing in the others", async () => {
  // A has no pool, so the only bet is to make sets and sell B: half of what goes in comes back at once
  const sold = (n: number, slot: number): FakePool => ({ ...pool(n, slot, 0.5), token: token(n, 1) }), { client } = withPools(fakeSeer(100, [top, below(2, 0), below(3, 1), below(4, 1)]), 100, [sold(2, 0), sold(3, 1), sold(4, 1)]);
  const wish = async (n: number) => ({ s: await readMarketSnapshot(client, 100, market(n), { leaving: true }), numbers: { own: "0=0.8,1=0.18", weight: "1", parentValue: "0.3", unitValue: "1" }, name: "market " + n });
  const [left, right, too] = wished([await wish(2), await wish(3), await wish(4)]), plan = async (list: Wish[]) => {
    const { taken, atWorst, needs } = await planTogether(client, list, { money: money(1e-9), limits });
    assert.equal(taken.length, list.length);
    return { lose: taken.map((x) => x.v.atWorst), atWorst, needs };
  };
  const apart = await plan([left, right]), same = await plan([right, too]);
  assert.ok(Math.abs(apart.atWorst - Math.max(...apart.lose)) < 1e-9 && apart.atWorst < 0.6 * apart.needs, "on two answers: " + JSON.stringify(apart));
  assert.ok(Math.abs(same.atWorst - same.lose[0] - same.lose[1]) < 1e-9, "on the same answer: " + JSON.stringify(same));
});

test("under a market that several outcomes have won already everything can be lost, because each of them pays its part whatever happens below the others", async () => {
  const won: FakeMarket = { ...top, template: 3, payouts: [1, 1, 0, 0] }, { client } = withPools(fakeSeer(100, [won, below(2, 0), below(3, 1)]), 100, [pool(2, 0, 0.4), pool(3, 1, 0.4)]);
  const wish = async (n: number) => ({ s: await readMarketSnapshot(client, 100, market(n), { leaving: true }), numbers: { own: "0=0.8", weight: "1" }, name: "market " + n }), wishes = wished([await wish(2), await wish(3)]);
  const { taken, atWorst, needs } = await planTogether(client, wishes, { money: money(1e-9), limits }), [a, b] = taken.map((x) => x.v.atWorst);
  assert.equal(taken.length, 2);
  assert.ok(Math.abs(atWorst - Math.min(a + b, needs)) < 1e-9 && a + b > 1.5 * Math.max(a, b), atWorst + " of " + a + " and " + b);
});

test("a small trade is not given up for one that only needs more of the sets: it needs no new money after that one, and where its gas is too much for that it is made first", async () => {
  const { client } = withPools(fakeSeer(100, [top, below(2, 0), below(3, 1), below(4, 1)]), 100, [pool(2, 0, 0.7), pool(3, 1, 0.3, 2), pool(4, 1, 0.5, 2)]);
  const wish = async (n: number, own: string) => ({ s: await readMarketSnapshot(client, 100, market(n), { leaving: true }), numbers: { own, weight: "1", parentValue: "0.3", unitValue: "1" }, name: "market " + n });
  const [large, less, best, small] = wished([await wish(2, "0=0.8"), await wish(2, "0=0.78"), await wish(3, "0=0.75"), await wish(4, "0=0.9")]);
  for (const gas of [1e-9, 3e-8]) {
    const plan = (list: Wish[]) => planTogether(client, list, { money: money(gas), limits });
    // the small one gains more than the large one, or less
    for (const [first, one] of [[less, best], [large, small]]) {
      const alone = [await plan([first]), await plan([one])], [{ v: a }, { v: b }] = alone.map((x) => x.taken[0]), both = await plan([first, one]), said = one.name + ", gas " + gas + ": " + a.gainUsd + " and " + b.gainUsd + ", together " + both.gainUsd + " for " + both.needs;
      assert.ok(a.size > 5 * b.size && a.gainUsd > b.gainUsd === (one === small), said);
      assert.deepEqual(both.taken.map((x) => x.wish.name), gas < 1e-8 ? ["market 2", one.name] : [one.name, "market 2"], said);
      if (gas < 1e-8) assert.ok(both.taken[1].t.newMoney === 0n && b.size * 0.3 < limits.minTradeUsd, "it lives from the sets of the first one, and they are worth less than the least for a trade");
      assert.ok(both.gainUsd > a.gainUsd + b.gainUsd - 1e-6 && Math.abs(both.needs - a.size) < 1e-6, said);
    }
  }
});

test("a trade that is not made only because of what the ones above leave is told exactly that", async () => {
  // each of them takes the whole wallet, so whichever comes second finds all the sets it needs, and those are worth $0.30. Alone its gas is a twentieth of what goes in; after the other one it is an eighth of the gain
  const { client } = withPools(fakeSeer(100, [top, below(2, 0), below(3, 1)]), 100, [pool(2, 0, 0.4), pool(3, 1, 0.4)]);
  const wish = async (n: number, own: string) => ({ s: await readMarketSnapshot(client, 100, market(n), { leaving: true }), numbers: { own, weight: "1", parentValue: "0.3", unitValue: "0.3" }, name: "market " + n });
  const wishes = wished([await wish(2, "0=0.8"), await wish(3, "0=0.75")]), { taken, left } = await planTogether(client, wishes, { money: { ...money(3e-8), cash: 1, bankroll: 1, one: 1, all: 1 }, limits: { ...limits, bankroll: 1, kellyFraction: 1, maxPerMarket: 1 } });
  assert.deepEqual(taken.map((x) => [x.wish.name, x.v.size]), [["market 2", 1]]);
  assert.match(left.find((x) => x.l.id === "in market 3, buying outcome 0")!.why, /^After the trades above: It spends nothing new and puts in less than \$0\.50 \(MIN_TRADE\), so the expected gain of \$0\.2\d* has to be 10 times the gas of \$0\.0\d*\.$/);
});

test("several bets in one market: each of them still fits into what it may lose when its turn comes, because trade judges it alone", async () => {
  // all three pools are shallow, so that no single bet uses up what the best of them may lose
  const deep = [1000, 1000, 8], root = SEER_ADDRESSES[100].Collateral;
  const { client } = withPools(fakeSeer(100, [{ n: 1, outcomes: ["A", "B", "C"] }]), 100, [0.1, 0.2, 0.68].map((price, i) => ({ token: token(1, i), quote: root, price, holds: [10_000n * E18, 10_000n * E18], takes: BigInt(deep[i]) * E18 })));
  const s = await readMarketSnapshot(client, 100, market(1), { leaving: true }), [wish] = wished([{ s, numbers: { own: "0=0.2,1=0.32,2=0.46", weight: "1" } }]);
  const { taken, left } = await planTogether(client, [wish], { money: money(1e-9), limits: { ...DEFAULT_LIMITS, bankroll: 100 } });
  assert.ok(taken.length >= 2, "too few trades to say anything");
  let before = 0;
  for (const { l, v } of taken) {
    assert.ok(before + v.risk <= v.mayLose + 1e-9, l.id + " can lose " + v.risk + " and may lose " + v.mayLose + ", less the " + before + " of those before it");
    before += v.risk;
  }
  assert.ok(taken.length + left.length === (await look(client, s, wish.sides, limits, { held: nothing, cash: 100, usd: 1, usdPerGas: 1e-9 })).length, "every bet is taken, or comes back with a reason");
});

test("a sale brings in tokens of the outcome above, and the next trade in that market spends nothing new: it is only planned where it is worth its gas then too", async () => {
  // the first two outcomes are too dear and the third has no pool, so the only bets are to make sets and sell; the second pool takes little
  const { client } = withPools(fakeSeer(100, [top, { n: 2, parent: 1, slot: 0, outcomes: ["A", "B", "C"] }]), 100, [pool(2, 0, 0.45), { ...pool(2, 0, 0.35, 3), token: token(2, 1) }]);
  const s = await readMarketSnapshot(client, 100, market(2), { leaving: true }), [wish] = wished([{ s, numbers: { own: "0=0.25,1=0.15,2=0.58", weight: "1", parentValue: "0.5", unitValue: "1" } }]);
  const seen: number[] = [];
  for (let gas = 1e-8; gas < 2e-7; gas *= 1.2) {
    const { taken, needs } = await planTogether(client, [wish], { money: money(gas), limits });
    seen.push(taken.length);
    if (taken.length < 2) continue;
    const [one, two] = taken, brought = one.v.size - one.v.net, then = two.l.again({ held: (t) => (t === s.own.address ? BigInt(Math.floor(brought * 1e6)) * 10n ** 12n : 0n) }), v = then.sizes.find((x) => x.size === two.v.size)!;
    assert.ok(brought > two.v.size && then.took.get(v.size)!.newMoney === 0n, "the first sale pays for the second trade");
    assert.ok(v.ok, "gas " + gas + ": trade would refuse the second one. " + v.why);
    // nobody can say before the first sale what it will bring, so the wallet has to have the money for both
    assert.ok(Math.abs(needs - one.v.size - two.v.size) < 1e-6);
  }
  assert.ok(seen.includes(2) && seen.at(-1) === 1, "the second trade is worth it until its gas is too dear: " + seen);
});

test("the same quotes are judged again with something else in the wallet: less new money, less gas, the same fill", async () => {
  const { client, wishes: [, wish] } = await two(), means: Means = { held: nothing, cash: 100, usd: 1, usdPerGas: 1e-9 }; // prettier-ignore
  const [l] = (await look(client, wish.s, wish.sides, limits, means)).filter((x) => bestSize(x.sizes)?.ok), own = wish.s.own.address, then = l.again({ held: (t) => (t === own ? 1000n * E18 : 0n) });
  assert.deepEqual(then.sizes.map((v) => v.size), l.sizes.map((v) => v.size));
  const [a, b] = [l, then].map((x) => x.sizes.at(-1)!);
  assert.equal(b.average, a.average);
  assert.ok(b.gainUsd > a.gainUsd, "the gas of the sets is saved: " + b.gainUsd + " " + a.gainUsd);
  assert.ok(l.took.get(a.size)!.newMoney > 0n && then.took.get(a.size)!.newMoney === 0n);
  // and back again, as often as somebody asks
  assert.deepEqual(then.again({ held: nothing }).sizes, l.sizes);
});
