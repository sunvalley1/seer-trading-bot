import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ownPayouts, readChances } from "../src/multi-select.js";
import { bestSize, choose, closerSizes, DEFAULT_LIMITS, edgeFloor, inMoney, judge, kelly, lostTogether, outlook, ROOT, sharedMint, sizesToTry, unitOf, whyNone, type Candidate, type Fill, type Holding, type SizingLimits, type Trade, type Verdict } from "../src/sizing.js";
import { allBets, betOf, NO_SET, readShares, worthOf, type Bet, type View } from "../src/view.js";

type N = number | undefined;
const near = (a: number | undefined, b: number, within = 1e-6) => assert.ok(a !== undefined && Math.abs(a - b) <= within, a + " is not " + b);
const add = (xs: readonly N[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
/** an assertion in a loop: the message is only built when it fails */
const holds = (yes: boolean, what: () => unknown) => void (yes || assert.fail(JSON.stringify(what())));
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function parts(rnd: () => number, n: number): number[] {
  const g = Array.from({ length: n }, () => (-Math.log(1 - rnd())) ** 2);
  return g.map((x) => x / add(g));
}
const LIVE: Array<{ prices: N[]; wholePath: boolean }> = (JSON.parse(readFileSync(new URL("./prices-of-548-markets.json", import.meta.url), "utf8")).rows as Array<Array<number | null>>).map(([wholePath, ...prices]) => ({ wholePath: wholePath === 1, prices: prices.map((p) => p ?? undefined) }));
const limits = (more: Partial<SizingLimits> = {}): SizingLimits => ({ ...DEFAULT_LIMITS, bankroll: 500, ...more });

/** A pool with the same depth L at every price, like one position over the whole range: enough to make quotes that belong to a price. */
const buys = (price: number, L: number, fee: number, pay: number) => L * (1 / Math.sqrt(price) - 1 / (Math.sqrt(price) + (pay * (1 - fee)) / L));
const sells = (price: number, L: number, fee: number, tokens: number) => L * (Math.sqrt(price) - 1 / (1 / Math.sqrt(price) + (tokens * (1 - fee)) / L));
const quote = (bet: Bet, prices: readonly N[], L: number, fee: number, size: number): Fill => {
  const sold = bet.sells.map((i) => sells(prices[i]!, L, fee, size));
  return bet.route === "direct" ? { size, bought: buys(prices[bet.outcome]!, L, fee, size), spends: size } : { size, sold, spends: Math.max(0, size - add(sold)) };
};
/** a trade on a view, everything else ordinary */
const trade = (view: View, route: Bet["route"], outcome: number, more: Partial<Trade> = {}): Trade => {
  const bet = betOf(route, outcome, view.prices)!;
  return { bet, prices: view.prices, worth: worthOf(view, bet)!, unit: ROOT, limits: limits(), usd: 1, gasUsd: 0, ...more };
};

// ---------------------------------------------------------------- one worked example for each route and each kind of market

test("example: Yes/No, bought directly", () => {
  // Pools at 0.60 and 0.38 with a fee of 1%, Invalid has none. The agent says 0.75 / 0.23 / 0.02 and half trusts itself.
  const view: View = { prices: [0.6, 0.38, undefined], weight: 0.5, ...readShares("0.75,0.23,0.02", ["Yes", "No", "Invalid result"], [0.6, 0.38, undefined]) };
  const t = trade(view, "direct", 0, { fees: [0.01, 0.01, undefined], usd: 1.2, gasUsd: 0.01, symbol: "sUSDS" });
  // odds 0.75/0.25 = 3 and 0.60/0.40 = 1.5: half and half is the root of 4.5 = 2.12132, and 2.12132 / 3.12132 = 0.679623
  near(t.worth.expected, 0.679623);
  // 10 sUSDS buy 16 tokens: 0.625 each. A fee of 1% alone makes it 0.60 / 0.99 = 0.606061.
  const v = judge(t, { size: 10, bought: 16, spends: 10 });
  assert.equal(v.ok, true, v.why);
  near(v.average, 0.625);
  near(v.slippage, 0.625 / (0.6 / 0.99) - 1); // 3.1%
  near(v.edge, 0.054623); // over 0.05, the floor from 10 cents up
  near(v.gain, 0.679623 * 16 - 10, 1e-5); // 0.87397 sUSDS
  near(v.gainUsd, 0.87397 * 1.2 - 0.01, 1e-5);
  near(v.kelly, 0.054623 / 0.375, 2e-6); // 14.6% of the bankroll
  near(v.mayLose, (0.25 * 500 * 0.054623) / 0.375, 1e-3); // a quarter of it: 18.2 sUSDS
  near(v.risk, 10);
});

test("example: the same view by a split, which is the same as fading No", () => {
  const view: View = { prices: [0.6, 0.38, undefined], own: [0.75, 0.23, 0.02], weight: 0.5 };
  const t = trade(view, "split", 0, { fees: [0.01, 0.01, undefined] });
  // 20 sets, all 20 No sold for 7.40: Yes and Invalid are kept for 12.60, 0.63 each
  near(t.worth.atPrices, 1 - 0.38);
  near(t.worth.own, 1 - 0.23);
  // odds 0.77/0.23 = 3.347826 and 0.62/0.38 = 1.631579: the root of the product is 2.337144, 2.337144 / 3.337144 = 0.700343
  near(t.worth.expected, 0.700343);
  const v = judge(t, { size: 20, sold: [7.4], spends: 12.6 });
  assert.equal(v.ok, true, v.why);
  near(v.average, 0.63);
  near(v.slippage, 0.63 / (0.62 + 0.38 * 0.01) - 1); // 1.0% over what the set costs with the fee
  near(v.saleSlippage, 1 - 0.37 / (0.38 * 0.99)); // the sale: 1.6% under its price
  near(v.gain, 20 * (0.700343 - 0.63), 1e-5);
  assert.deepEqual(judge(trade(view, "fade", 1, { fees: t.fees }), { size: 20, sold: [7.4], spends: 12.6 }), v);
});

test("example: one winner of many, an outcome without a pool, and a fade of the favourite", () => {
  // 0.62 / 0.20 / "Other" without a pool / Invalid. The agent says 0.45 / 0.22 / 0.31 / 0.02 and trusts itself fully.
  const view: View = { prices: [0.62, 0.2, undefined, undefined], own: [0.45, 0.22, 0.31, 0.02], weight: 1 };
  const fade = judge(trade(view, "fade", 0), { size: 40, sold: [23.2], spends: 16.8 }); // 0.58 each: 6.5% under the price
  assert.equal(fade.ok, true, fade.why);
  near(fade.average, 0.42); // (40 - 23.2) / 40
  near(fade.edge, 0.53 - 0.42); // 0.22 + 0.31: the 0.02 for Invalid is no reason to bet where the pools leave it nothing
  near(fade.slippage, 0.42 / 0.38 - 1); // 10.5%
  // the way to "Other" is to sell both: 40 sets, 23.2 and 7.6 come back, 9.2 for 40 tokens of Other and Invalid
  const other = trade(view, "split", 2), v = judge(other, { size: 40, sold: [23.2, 7.6], spends: 9.2 });
  near(other.worth.atPrices, 0.18);
  near(other.worth.own, 0.31);
  near(v.average, 0.23);
  assert.match(v.why, /27\.78% worse than the pools' prices, over the limit of 15%/); // both sales are within it, and still the set is 28% dearer than it looks
});

test("example: a range. The number is what UP is expected to pay, not a chance", () => {
  // the range is 10 to 30, the agent expects 24 on average: UP pays (24 - 10) / 20 = 0.70, less 2% for Invalid
  const up = 0.98 * 0.7, view: View = { prices: [0.45, 0.54, undefined], own: [0.98 - up, up, 0.02], weight: 0.5 };
  const v = judge(trade(view, "direct", 1), { size: 5, bought: 9, spends: 5 });
  // odds 0.686/0.314 = 2.184713 and 0.54/0.46 = 1.173913: the root of the product is 1.601450, 1.601450 / 2.601450 = 0.615599
  near(v.edge, 0.615599 - 5 / 9);
  assert.equal(v.ok, true, v.why);
});

test("example: shares of a total, where most outcomes cost a cent or two", () => {
  // the agent expects this one to get 2.5% of the total, the pool says 1.2%
  const view: View = { prices: [0.012, 0.9, undefined, undefined], own: [0.025, undefined, undefined, undefined], weight: 1 };
  const v = judge(trade(view, "direct", 0), { size: 1, bought: 80, spends: 1 });
  near(v.average, 0.0125);
  near(v.floor, 0.00625); // half the price: a fixed 5 cents would never let it trade
  near(v.edge, 0.0125);
  near(v.kelly, 0.0125 / 0.9875);
  assert.equal(v.ok, true, v.why);
});

test("example: several winners. Chances of a tick become payouts first", () => {
  // two boxes and "None". The agent gives the first box 80% and says nothing about the second, which the pools put at 20%.
  const names = ["Red", "Blue", "None", "Invalid result"], prices: N[] = [0.45, 0.15, 0.4, undefined];
  const view: View = { prices, weight: 0.5, ...ownPayouts(readChances("red=0.8", names, { none: 2, invalid: 0 }), prices) };
  // Red pays 1 when it is alone and 1/2 together with Blue: 0.8 x (0.8 + 0.2 / 2) = 0.72
  near(worthOf(view, betOf("direct", 0, prices)!)!.own, 0.72);
  // odds 0.72/0.28 = 2.571429 and 0.45/0.55 = 0.818182: the root of the product is 1.450495, 1.450495 / 2.450495 = 0.591919
  const v = judge(trade(view, "direct", 0), { size: 10, bought: 21, spends: 10 });
  near(v.edge, 0.591919 - 10 / 21, 1e-5);
  assert.equal(v.ok, true, v.why);
});

test("example: a market that hangs on one of 98 shares, paid in its own tokens", () => {
  // the bankroll is 100 sUSDS, UP costs 0.88 and is expected to pay 0.93, the parent's outcome gets 1/98 of the total
  const unit = unitOf([{ type: "multi-scalar", pays: 1 / 98 }]), view: View = { prices: [0.12, 0.88, undefined], own: [0.05, 0.93, 0.02], weight: 1 };
  assert.deepEqual(unit, { ifTrue: 1 / 98, now: 1 / 98, most: 1 });
  const t = trade(view, "direct", 1, { unit, limits: limits({ bankroll: 100, minEdge: 0.04 }), gasUsd: 0.004, symbol: "sUSDS" });
  // Kelly (0.93 - 0.88) / 0.12 = 41.7%, a quarter 10.4%: 10.42 sUSDS, and one own token risks 1/98 of one, so 1,020.8 own tokens
  near(judge(t, { size: 100, bought: 100 / 0.88, spends: 100 }).mayLose * 98, 1020.83, 0.01);
  // 100 sUSDS make only 100 of them, and a wallet with more than its bankroll does not use more
  for (const funds of [100, 5000]) assert.equal(sizesToTry(t, { funds }).sizes.at(-1), 100);
  assert.equal(sizesToTry(t, { funds: 5000, held: 300 }).sizes.at(-1), 400); // 300 are there already
  assert.match(judge(t, { size: 101, bought: 114, spends: 101 }).why, /takes 101 sUSDS out of the wallet, and the agent works with 100 in all/);
  const v = judge(t, { size: 100, bought: 113, spends: 100 });
  near(v.risk, 100 / 98); // about 1 sUSDS: the other 97 tokens of every set pay the rest back
  near(v.atWorst, 100); // but all of it if the outcome above gets the whole total, because the other 97 pay nothing then
  near(v.gain, 0.93 * 113 - 100); // 5.09 own tokens
  near(v.gainUsd, 5.09 / 98 - 0.004); // 4.8 cents
  assert.equal(v.ok, true, v.why);
});

test("example: a market that hangs on another one, with pools against the root collateral", () => {
  // the condition is worth 0.40. The agent says 0.60 / 0.38 / 0.02 if it comes true, so 0.24 / 0.152 / 0.008 for the whole path.
  const prices: N[] = [0.16, 0.24, undefined], view: View = { prices, weight: 1, ...readShares("0.6,0.38,0.02", ["Yes", "No", "Invalid result"], prices, { parentValue: 0.4 }) };
  const direct = judge(trade(view, "direct", 0), { size: 4, bought: 24, spends: 4 });
  near(direct.average, 1 / 6);
  near(direct.edge, 0.24 - 1 / 6);
  assert.equal(direct.ok, true, direct.why);
  // The fade makes sets on both levels, sells the second outcome for 0.23 and keeps everything else: this market's other tokens and all the
  // other answers above. That costs 0.77 and is worth 1 - 0.152, less the 0.008 that is said about Invalid.
  const fade = judge(trade(view, "fade", 1), { size: 10, sold: [2.3], spends: 7.7 });
  near(fade.average, 0.77);
  near(fade.edge, 0.84 - 0.77);
  assert.equal(fade.ok, true, fade.why);
});

test("example: under several winners an own token pays 1/k. With k unknown the stake is counted as if it were 1", () => {
  const unknown = unitOf([{ type: "multi-select", pays: 0.35 }]), known = unitOf([{ type: "multi-select", pays: 0.35, winners: 2 }]);
  assert.deepEqual(unknown, { ifTrue: undefined, now: 0.35, most: 1 });
  assert.deepEqual(known, { ifTrue: 0.5, now: 0.35, most: 0.5 });
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.7, 0.3, 0], weight: 1 };
  // Kelly 0.2 / 0.5 = 40%, a quarter 10% of 500 = 50: 50 own tokens, or 100 when each can lose only 0.5
  assert.equal(sizesToTry(trade(view, "direct", 0, { unit: unknown }), { funds: 1e6 }).sizes.at(-1), 50);
  assert.equal(sizesToTry(trade(view, "direct", 0, { unit: known }), { funds: 1e6 }).sizes.at(-1), 100);
  // no number market on the path: the worst case is the one that the limits count with
  for (const unit of [unknown, known, ROOT]) { const v = judge(trade(view, "direct", 0, { unit }), { size: 20, bought: 39, spends: 20 }); near(v.atWorst, v.risk); }
});

test("the unit of a path is the product of its levels", () => {
  assert.deepEqual(unitOf([]), ROOT);
  const deep = unitOf([{ type: "multi-scalar", pays: 0.02 }, { type: "categorical", pays: 0.6 }]);
  near(deep.ifTrue, 0.02);
  near(deep.now, 0.012);
  assert.deepEqual(unitOf([{ type: "categorical" }]), { ifTrue: 1, now: undefined, most: 1 });
  assert.deepEqual(unitOf([{ type: "scalar" }]), { ifTrue: undefined, now: undefined, most: 1 });
  // one of two winners, then UP of a range that is expected to pay 0.3 and can pay 1
  assert.deepEqual(unitOf([{ type: "multi-select", pays: 0.4, winners: 2 }, { type: "scalar", pays: 0.3 }]), { ifTrue: 0.15, now: 0.12, most: 0.5 });
});

// ---------------------------------------------------------------- what must never happen

test("an agent without a view is never told to trade: 548 live markets, every bet, every size", () => {
  const rnd = dice(1);
  let judged = 0;
  for (const { prices, wholePath } of LIVE)
    for (const invalid of [undefined, 0, 0.25]) {
      const view: View = { prices, own: prices.map((_, i) => (i === prices.length - 1 && prices[i] === undefined ? invalid : undefined)), weight: rnd(), wholePath };
      for (const bet of allBets(prices, { wholePath })) {
        const worth = worthOf(view, bet);
        if (!worth) continue;
        const fee = [0, 0.003, 0.01][Math.floor(rnd() * 3)], known = rnd() < 0.5, t: Trade = { bet, prices, worth, unit: ROOT, limits: limits({ minGainUsd: 0 }), usd: 1, gasUsd: 0, fees: known ? prices.map(() => fee) : undefined };
        assert.deepEqual(sizesToTry(t, { funds: 1000 }).sizes, []);
        for (const size of [0.01, 1, 100]) {
          const v = judge(t, quote(bet, prices, 10 ** (rnd() * 4), fee, size));
          holds(!v.ok, () => ({ prices, bet, v }));
          judged++;
        }
      }
    }
  assert.ok(judged > 10_000, "only " + judged);
});

test("an agent without a view is never told to trade: random markets, and quotes that are any number at all", () => {
  const rnd = dice(2);
  for (let k = 0; k < 4000; k++) {
    const n = 2 + Math.floor(rnd() ** 3 * 30), level = [0.3, 0.6, 0.95, 1, 1.08, 1.4][Math.floor(rnd() * 6)];
    const prices: N[] = [...parts(rnd, n).map((x) => (rnd() < 0.15 ? undefined : Math.min(0.999, x * level))), rnd() < 0.8 ? undefined : [0.0001, 0.05, 0.25][Math.floor(rnd() * 3)]];
    if (rnd() < 0.2) prices[0] = 0.001;
    const wholePath = rnd() < 0.2, view: View = { prices, own: prices.map(() => undefined), weight: rnd(), wholePath }, bets = allBets(prices, { wholePath });
    if (!bets.length) continue;
    const bet = bets[Math.floor(rnd() * bets.length)], worth = worthOf(view, bet);
    if (!worth) continue;
    const size = 10 ** (rnd() * 6 - 3), odd = () => rnd() * 1.2;
    const fill: Fill = bet.route === "direct" ? { size, bought: (size / prices[bet.outcome]!) * odd(), spends: rnd() < 0.3 ? 0 : size } : { size, sold: bet.sells.map((i) => (rnd() < 0.05 ? undefined : size * prices[i]! * odd())), spends: size };
    const unit = rnd() < 0.5 ? ROOT : { ifTrue: rnd() < 0.5 ? undefined : 1 / 98, now: 1 / 98 };
    // also when every limit that could stop it is switched off
    const v = judge({ bet, prices, worth, unit, limits: limits({ minGainUsd: 0, maxSlippage: 1, minEdge: rnd() < 0.5 ? 0 : 0.05 }), usd: 1, gasUsd: 0 }, fill);
    holds(!v.ok, () => ({ prices, bet, fill, v }));
  }
});

test("a trade that is let through gains by the agent's own numbers, after fees and gas, and stays inside every limit", () => {
  const rnd = dice(3);
  let ok = 0, sided: Record<string, number> = { direct: 0, split: 0, fade: 0 };
  for (let k = 0; k < 9000; k++) {
    const n = 2 + Math.floor(rnd() * 6), level = 0.5 + rnd() * 0.7, wholePath = rnd() < 0.15;
    const prices: N[] = [...parts(rnd, n).map((x) => (rnd() < 0.15 ? undefined : Math.min(0.999, x * level))), undefined];
    // own numbers: full, in part, and also exactly 0 and 1
    const full = rnd() < 0.15 ? Array.from({ length: n }, (_, i) => (i === k % n ? 1 : 0)) : parts(rnd, n).map((x) => x * 0.98), some = rnd() < 0.4;
    const own: N[] = [...full.map((x) => (some && rnd() < 0.5 ? undefined : x * (wholePath ? 0.5 : 1))), some || full.includes(1) ? undefined : 0.02 * (wholePath ? 0.5 : 1)];
    const view: View = { prices, own, weight: rnd() < 0.2 ? 1 : rnd(), wholePath }, bets = allBets(prices, { wholePath });
    if (!bets.length) continue;
    const bet = bets[Math.floor(rnd() * bets.length)], worth = worthOf(view, bet);
    if (!worth) continue;
    const unit = rnd() < 0.5 ? ROOT : { ifTrue: rnd() < 0.3 ? undefined : 1 / 98, now: 1 / 98 }, fee = [0, 0.003, 0.01, 0.06][Math.floor(rnd() * 4)];
    const t: Trade = { bet, prices, worth, unit, limits: limits({ bankroll: 10 ** (rnd() * 3) }), usd: 1.2, gasUsd: rnd() < 0.3 ? 5 : 0.004, fees: rnd() < 0.5 ? prices.map(() => fee) : undefined, atRisk: rnd() < 0.3 ? { market: rnd(), root: rnd() * 5 } : undefined };
    const L = 10 ** (rnd() * 5 - 1); // also pools with a few cents in them
    for (const size of sizesToTry(t, { funds: 1000, steps: 5 }).sizes) {
      const v = judge(t, quote(bet, prices, L, fee, size));
      if (!v.ok) continue;
      ok++;
      sided[bet.route]++;
      const bring: number = (worth.own * v.tokens - v.net) * (unit.now ?? 0) * 1.2 - t.gasUsd;
      holds(bring >= 0.01 - 1e-9, () => ({ bring, view, bet, v }));
      assert.ok(v.average < 1 && v.net > 0 && v.edge >= v.floor - 1e-9 && v.slippage <= 0.15 && v.saleSlippage <= 0.15);
      const W = t.limits.bankroll, already = t.atRisk ?? { market: 0, root: 0 };
      assert.ok(v.risk <= Math.min(0.2 * W - already.market, 0.2 * W - already.root, 0.25 * v.kelly * W - already.market) + 1e-9);
      assert.ok(v.risk >= v.net * (unit.ifTrue ?? 1) - 1e-12);
      // and the bankroll grows on average, even when the payout is all or nothing
      const lose = v.risk / W, win = (v.tokens * (unit.ifTrue ?? 1)) / W - lose;
      assert.ok(worth.expected * Math.log(1 + win) + (1 - worth.expected) * Math.log(1 - lose) > 0);
      // gas is a small part of the new money, or, where there is next to none, of the gain
      if (v.spends * 1.2 >= 0.01) assert.ok(t.gasUsd <= 0.1 * v.spends * 1.2 + 1e-9);
      else assert.ok(v.gainUsd + t.gasUsd >= 3 * t.gasUsd);
    }
  }
  assert.ok(ok > 1000 && Object.values(sided).every((x) => x > 100), ok + " " + JSON.stringify(sided));
});

test("the edges of what can be asked", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.8, 0.18, 0.02], weight: 1 }, t = trade(view, "direct", 0), good: Fill = { size: 10, bought: 19, spends: 10 };
  assert.equal(judge(t, good).ok, true);
  const says = (more: Partial<Trade>, fill: Fill, why: RegExp) => {
    const v = judge({ ...t, ...more }, fill);
    assert.equal(v.ok, false);
    assert.match(v.why, why);
    assert.match(v.why, /\.$/);
  };
  says({}, { size: 10, bought: 0, spends: 10 }, /pool of outcome 0 gives no quote at this size/);
  says({}, { size: 10, bought: 9, spends: 10 }, /can never pay more than 1/);
  says({}, { size: 10, bought: 13, spends: 10 }, /costs 0\.7692 and is expected to pay 0\.8: a gain of 0\.03077, and 0\.05 is the least/);
  says({}, { size: 10, bought: 12, spends: 10 }, /expected to pay 0\.8: no gain/); // a fee above the edge looks the same
  const none = trade({ ...view, own: [undefined, undefined, undefined] }, "direct", 0, { limits: limits({ minEdge: 0, minGainUsd: 0 }) });
  says(none, { size: 10, bought: 20.1, spends: 10 }, /no more than the pools' prices say, so there is no view to trade on/); // half a percent better than the price
  says({}, { size: 10, bought: 15, spends: 10 }, /33\.33% worse than the pools' prices, over the limit of 15%/);
  says({}, { size: 10, bought: 25, spends: 10 }, /not from the same moment/); // 0.40 where the pool says 0.50
  says({ atRisk: { market: 0, root: 95 } }, good, /It can lose 10 root collateral, and 5 is the most \(20% of the bankroll for one root market and all that hangs on it, less what can be lost there already\)/);
  says({ limits: limits({ bankroll: 20 }), symbol: "sDAI" }, good, /It can lose 10 sDAI, and 2\.889 is the most \(25% of the Kelly stake, which would be the best one if the estimate were exactly right\)\.$/);
  says({ gasUsd: 6 }, good, /expected gain is \$5\.2 and the gas in and out costs \$6: at least \$0\.01 has to be left/);
  says({ gasUsd: 2 }, good, /gas of \$2 is 20% of what is spent, over the limit of 10%/);
  says({ gasUsd: 2 }, { ...good, spends: 0 }, /spends nothing new, so the expected gain of \$5\.2 has to be 3 times the gas of \$2/);
  assert.equal(judge({ ...t, gasUsd: 1.5 }, { ...good, spends: 0 }).ok, true);
  // the few new cents that a later trade of a plan needs when a sale before it brought a hair less: all that goes in is what the gas is a part of
  says({ gasUsd: 0.1 }, { ...good, spends: 0.05 }, /gas of \$0\.1 is 200% of what is spent, over the limit of 10%/);
  assert.equal(judge({ ...t, gasUsd: 0.1 }, { ...good, spends: 0.05, puts: 10 }).ok, true);
  says({ gasUsd: 1.1 }, { ...good, spends: 0.05, puts: 10 }, /gas of \$1\.1 is 11% of what is spent, over the limit of 10%/);
  says({ unit: { ifTrue: 1 } }, good, /say it with --parent-value/);
  assert.throws(() => judge({ ...t, limits: limits({ bankroll: 0 }) }, good), /needs a bankroll/);
  assert.throws(() => judge({ ...t, limits: limits({ maxSlippage: 15 }) }, good), /slippage limit has to be a part of 1/);
  assert.throws(() => judge({ ...t, usd: NaN }, good), /worth in dollars is not known/);
  assert.throws(() => judge({ ...t, gasUsd: NaN }, good), /gas is not known/);
  assert.throws(() => judge({ ...t, fees: [3000, 3000, undefined] }, good), /0\.003 for 0\.3%/);
  assert.throws(() => judge({ ...t, prices: [0.6, 0.4, undefined] }, good), /not worked out from these prices/);
  assert.throws(() => judge(t, { size: 0, bought: 0, spends: 0 }), /above 0/);
});

test("what is not a number never switches a limit off", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.8, 0.18, 0.02], weight: 1 }, t = trade(view, "direct", 0), good: Fill = { size: 10, bought: 19, spends: 10 };
  for (const atRisk of [{ market: NaN, root: 0 }, { market: 0, root: NaN }, { market: -1, root: 0 }]) assert.throws(() => judge({ ...t, atRisk }, good), /How much can be lost already is not known/);
  for (const more of [{ bankroll: NaN }, { kellyFraction: NaN }, { maxPerMarket: NaN }, { maxPerRoot: NaN }, { maxSlippage: NaN }, { minEdge: NaN }, { minGainUsd: NaN }, { maxGasShare: NaN }]) assert.throws(() => judge({ ...t, limits: limits(more) }, good), /\.$/);
  for (const bad of [{ ...good, size: NaN }, { ...good, spends: NaN }]) assert.throws(() => judge(t, bad), /has to be/);
  for (const bad of [{ ...good, bought: NaN }, { ...good, bought: undefined }]) assert.equal(judge(t, bad).ok, false);
  assert.equal(judge({ ...t, worth: { ...t.worth, expected: NaN } }, good).ok, false);
  assert.deepEqual(sizesToTry(t, { funds: NaN }).sizes, []);
  assert.deepEqual(sizesToTry(t, { funds: 100, depth: NaN }).sizes, []);
  const list = [candidate("a", [verdict(10, 1, 10)], { above: [{ market: "r", slot: 0 }] })];
  assert.throws(() => choose(list, { limits: limits(), cash: NaN }), /What the wallet can spend is not known/);
  assert.throws(() => choose(list, { limits: limits(), cash: 100, atRisk: () => NaN }), /How much can be lost already is not known/);
  assert.equal(choose(list, { limits: limits(), cash: 5, held: () => NaN }).taken.length, 0); // nothing is there, so 10 have to be made
  assert.throws(() => outlook({ tokens: [1, 0, 0], pays: [NaN, 0.5, 0] }), /one expected payout for each outcome/);
  assert.throws(() => outlook({ tokens: [1, NaN, 0], pays: [0.5, 0.5, 0] }), /one amount/);
  // a pool that asks 8.31 for a token: it still pays 1 at most
  near(outlook({ tokens: [10, 0, 0], pays: [8.31, 0.1, undefined] }).expected, 10);
});

test("slippage of a split counts every outcome that was meant to be sold", () => {
  // 0.50 / 0.30 / 0.17, and the pool of the second gives no quote. Counted over what is really sold it would look 0.2% too dear.
  const view: View = { prices: [0.5, 0.3, 0.17, undefined], own: [0.05, 0.05, 0.88, 0.02], weight: 1 };
  const silent = judge(trade(view, "split", 2), { size: 10, sold: [4.99, undefined], spends: 5 });
  assert.equal(silent.ok, false);
  assert.match(silent.why, /pool of outcome 1 gives no quote/);
  // a favourite at 0.93 sold 15% under its price passes the limit of the sale, and the rest then costs 3 times what it looks like
  const high: View = { prices: [0.93, 0.06, undefined], own: [0.5, 0.48, 0.02], weight: 1 }, dear = judge(trade(high, "fade", 0), { size: 10, sold: [7.91], spends: 2.09 });
  assert.ok(dear.saleSlippage < 0.15 && dear.average / 0.07 > 2.9);
  assert.match(dear.why, /worse than the pools' prices/);
  // the other way round: the set is hardly dearer, and the small sale goes for half its price
  const small: View = { prices: [0.1, 0.88, undefined], own: [0.01, 0.97, 0.02], weight: 1 }, cheap = judge(trade(small, "fade", 0), { size: 10, sold: [0.5], spends: 9.5 });
  assert.ok(cheap.slippage < 0.06 && cheap.saleSlippage > 0.49);
  assert.equal(cheap.ok, false);
  // 0.05 / 0.92 / nothing: at size zero a fade of the 0.92 is not 60% too dear, because the outcome without a pool has a price in the set
  const third: View = { prices: [0.05, 0.92, undefined, undefined], own: [0.05, 0.6, 0.33, 0.02], weight: 1 };
  near(judge(trade(third, "fade", 1), { size: 1e-6, sold: [0.92e-6], spends: 0.08e-6 }).slippage, 0);
});

test("a fee is not slippage: a set minus a favourite can be bought when the pools' fee is known", () => {
  const view: View = { prices: [0.97, 0.03, undefined], own: [0.85, 0.13, 0.02], weight: 1 }, fill: Fill = { size: 10, sold: [9.6], spends: 0.4 };
  assert.match(judge(trade(view, "fade", 0), fill).why, /33\.33% worse/); // 0.04 for what looks like 0.03
  const v = judge(trade(view, "fade", 0, { fees: [0.01, 0.01, undefined] }), fill);
  near(v.slippage, 0.04 / 0.0397 - 1);
  assert.equal(v.ok, true, v.why);
});

// ---------------------------------------------------------------- the pieces

test("the floor: half the price under 10 cents, never under half a cent, 5 cents from there up", () => {
  for (const [price, floor] of [[0.001, 0.005], [0.01, 0.005], [0.02, 0.01], [0.05, 0.025], [0.1, 0.05], [0.5, 0.05], [0.95, 0.05]]) near(edgeFloor(price), floor, 1e-12);
  near(edgeFloor(0.5, 0.08), 0.08);
  near(edgeFloor(0.01, 0.002), 0.002); // who asks for less gets less
});

test("Kelly by hand, and never more than the best part for a payout in between", () => {
  near(kelly(0.6, 0.5), 0.2); // (0.6 - 0.5) / 0.5
  near(kelly(0.93, 0.88), 0.05 / 0.12);
  assert.equal(kelly(0.4, 0.5), 0);
  assert.equal(kelly(1, 1.2), 0);
  // payouts of a range, of a share, of 1/k: look for the best part by trying them all
  const best = (price: number, pays: Array<[chance: number, pays: number]>) => {
    let top = { f: 0, growth: 0 };
    for (let f = 0; f < 1; f += 0.001) {
      const growth = pays.reduce((a, [c, y]) => a + c * Math.log(1 - f + (f * y) / price), 0);
      if (growth > top.growth) top = { f, growth };
    }
    return top.f;
  };
  const rnd = dice(4);
  near(best(0.5, [[0.6, 1], [0.4, 0]]), 0.2, 0.0011);
  for (let k = 0; k < 200; k++) {
    const chances = parts(rnd, 4), pays = chances.map((c): [number, number] => [c, rnd()]), average = pays.reduce((a, [c, y]) => a + c * y, 0), price = average * (0.5 + rnd() * 0.5);
    holds(kelly(average, price) <= best(price, pays) + 0.0011, () => ({ price, pays }));
  }
});

test("the sizes to quote: up to the smallest of stake, wallet and pool, down to what can pay for its gas", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.7, 0.28, 0.02], weight: 1 }, any = limits({ minTradeUsd: 0 }), t = trade(view, "direct", 0, { gasUsd: 0.03, limits: any });
  // Kelly 40%, a quarter 10% of 500: 50. One unit gains 0.7 / 0.5 - 1 = 0.40, so 0.10 pays for 3 cents of gas and the cent on top
  const { sizes } = sizesToTry(t, { funds: 1000 });
  assert.equal(sizes.length, 12);
  assert.deepEqual([sizes[0], sizes.at(-1)], [0.1, 50]);
  sizes.slice(1).forEach((x, i) => near(x / sizes[i], 500 ** (1 / 11), 0.01));
  assert.equal(sizesToTry(t, { funds: 12.34567 }).sizes.at(-1), 12.34); // never rounded up over what is there
  assert.equal(sizesToTry(t, { funds: 1000, depth: 7 }).sizes.at(-1), 7);
  assert.ok(sizesToTry(t, { funds: 1000, held: 3.3 }).sizes.includes(3.3)); // what the wallet has already spends nothing new
  // half a dollar is the least that a trade puts in, whatever its gas costs, and a quarter of a coin that is worth two dollars is that
  assert.deepEqual([1, 2].map((usd) => sizesToTry(trade(view, "direct", 0, { gasUsd: 0.03, usd }), { funds: 1000 }).sizes[0]), [0.5, 0.25]);
  assert.equal(sizesToTry(trade(view, "direct", 0, { gasUsd: 0.03, limits: limits({ minTradeUsd: 7 }) }), { funds: 1000 }).sizes[0], 7);
  assert.deepEqual(sizesToTry(trade(view, "direct", 0, { gasUsd: 0.03 }), { funds: 0.5 }).sizes, [0.5]);
  assert.equal(sizesToTry(trade(view, "direct", 0, { gasUsd: 0.03 }), { funds: 0.3 }).why, "At most $0.30 can go in here, and $0.50 is the least for a trade (MIN_TRADE).");
  assert.match(sizesToTry(trade(view, "direct", 0, { gasUsd: 0.3 }), { funds: 0.3 }).why!, /^Even at the pools' prices a size of 0\.3 would gain \$0\.12 and the gas/); // then the gas is the reason
  // a set minus the other outcome costs 0.50 in the end: 100 sets for the same stake
  assert.equal(sizesToTry(trade(view, "split", 0), { funds: 1000 }).sizes.at(-1), 100);
});

test("a second look between the best size and its neighbours comes close to the best there is", () => {
  const rnd = dice(7), part: number[] = [];
  for (let k = 0; k < 700; k++) {
    const n = 2 + Math.floor(rnd() * 4), prices: N[] = [...parts(rnd, n), undefined], view: View = { prices, own: [...parts(rnd, n), 0], weight: 0.3 + 0.7 * rnd() }, bets = allBets(prices), bet = bets[Math.floor(rnd() * bets.length)], worth = worthOf(view, bet);
    if (!worth) continue;
    const t = trade(view, bet.route, bet.outcome, { gasUsd: 0.01, limits: limits({ bankroll: 10 ** (1 + rnd() * 3), minTradeUsd: 0 }) }), L = 10 ** (rnd() * 4), look = (sizes: number[]) => sizes.map((size) => judge(t, quote(bet, prices, L, 0, size)));
    const first = look(sizesToTry(t, { funds: 1e9 }).sizes);
    if (!bestSize(first)) continue;
    const second = look(closerSizes(first)), low = first[0].size, high = first.at(-1)!.size, most = bestSize(look(Array.from({ length: 150 }, (_, i) => low * (high / low) ** (i / 149))))!;
    assert.ok(second.length >= 3 && second.length <= 5);
    part.push(bestSize([...first, ...second])!.gainUsd / most.gainUsd);
  }
  part.sort((a, b) => a - b);
  assert.ok(part.length > 150 && part[Math.floor(part.length / 2)] > 0.9 && part[Math.floor(part.length / 20)] > 0.8, part.length + " trades, half of them over " + part[Math.floor(part.length / 2)]);
  // by hand: the best is 20, its neighbours 10 and 40
  const at = (size: number, gainUsd: number, ok = true) => verdict(size, gainUsd, size, { ok });
  assert.deepEqual(closerSizes([at(40, 1), at(10, 1), at(20, 2)]), [13.33, 16.66, 26.66, 33.33]);
  assert.deepEqual(closerSizes([at(10, 1), at(20, 2)]), [12, 14, 16, 18]);
  assert.deepEqual(closerSizes([at(10, -0.5, false), at(20, 3, false)]), [12, 14, 16, 18]); // 10 too small for its gas, 20 too large for a limit: between them may be one
  assert.deepEqual([closerSizes([at(10, -1, false)]), closerSizes([at(10, 1)]), closerSizes([])], [[], [], []]);
});

test("a trade that puts in too little is refused, and what counts is its new money and what it takes from the wallet", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.7, 0.28, 0.02], weight: 1 }, t = trade(view, "direct", 0), of = (size: number, more: Partial<Fill> = {}, usd = 1) => judge({ ...t, usd }, { ...quote(t.bet, view.prices, 1e6, 0, size), ...more }).why;
  const small = (is: string) => "This trade puts in $" + is + ", and $0.50 is the least for a trade (MIN_TRADE).";
  assert.equal(of(0.4), small("0.40"));
  assert.equal(of(0.4, {}, 1.2), small("0.48"));
  assert.match(of(0.4, {}, 1.25), /^It uses /);
  // what a dollar coin is worth moves by a hair between plan and trade
  assert.deepEqual([of(0.4951).slice(0, 7), of(0.4949)], ["It uses", small("0.49")]);
  // it lives from complete sets that are there: no new money, and what they are worth is what it puts in
  assert.match(of(2, { spends: 0, puts: 2 }), /^It uses /);
});

test("the least for a trade is about new money: one that needs none, because the sets are there, may be smaller where it gains ten times its gas", () => {
  // 2 tokens of the outcome above for 4 of this one: worth 0.15 each, so 0.30 goes in, and the gain is (4 x 0.7 - 2) x 0.15 = 0.12
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.7, 0.28, 0.02], weight: 1 }, t = trade(view, "direct", 0, { unit: { ifTrue: 1, now: 0.15 } }), there: Fill = { size: 2, bought: 4, spends: 0, puts: 0.3 };
  const says = (gasUsd: number, more: Partial<Fill> = {}, least = 0.5) => judge({ ...t, gasUsd, limits: limits({ minTradeUsd: least }) }, { ...there, ...more }).why;
  assert.match(says(0.0119), /^It uses /);
  assert.equal(says(0.0121), "It spends nothing new and puts in less than $0.50 (MIN_TRADE), so the expected gain of $0.12 has to be 10 times the gas of $0.0121.");
  assert.match(says(0.0399, {}, 0.3), /^It uses /, "as large as every other one: three times the gas is enough");
  assert.match(says(0.0001, { size: 0.15, bought: 0.3, puts: 0.0225 }), /^The expected gain is \$0\.009 and the gas in and out costs \$0\.0001: at least \$0\.01 has to be left\.$/);
  // a cent of new money is new money
  assert.equal(says(0, { spends: 0.01 }), "This trade puts in $0.30, and $0.50 is the least for a trade (MIN_TRADE).");
  // what sales bring back a moment later has left the wallet all the same
  assert.equal(says(0, { newMoney: 0.3 }), "This trade puts in $0.30, and $0.50 is the least for a trade (MIN_TRADE).");
});

test("no size to quote comes with the reason", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.7, 0.28, 0.02], weight: 1 };
  const why = (more: Partial<Trade>, funds = 100, v = view) => sizesToTry(trade(v, "direct", 0, more), { funds }).why ?? "";
  assert.match(why({}, 0), /wallet has nothing/);
  assert.match(why({ gasUsd: 100 }), /would gain \$20 and the gas in and out costs \$100/);
  assert.match(why({ atRisk: { market: 100, root: 100 } }), /Nothing more may be lost here/);
  assert.match(why({ unit: { ifTrue: 1 } }), /--parent-value/);
  assert.match(why({}, 100, { ...view, weight: 0.1 }), /costs 0\.5 and is expected to pay 0\.5212: a gain of 0\.02117, and 0\.05 is the least that is worth a trade\.$/);
  assert.match(why({}, 100, { ...view, own: [undefined, undefined, undefined] }), /no gain/);
  for (const [invalid, says] of [[0.1, "the complete set (one token of every outcome) brings as much for sure, so look at it instead."], [undefined, NO_SET]] as const)
    assert.equal(why({}, 100, { ...view, prices: [0.3, 0.3, invalid], own: [0.5, 0.5, 0] }), "One token costs 0.3 and your numbers make it worth 0.5, but only because the prices do not add up to 1: " + says);
});

test("the best size is the one with the largest gain, not the largest one that is allowed", () => {
  const view: View = { prices: [0.5, 0.5, undefined], own: [0.8, 0.18, 0.02], weight: 1 }, t = trade(view, "direct", 0, { limits: limits({ bankroll: 1e6, maxSlippage: 1 }) });
  const verdicts = [100, 200, 300, 400, 500, 600].map((size) => judge(t, quote(t.bet, view.prices, 1000, 0, size)));
  // the last token of a trade may cost 0.80: that is where (sqrt(0.5) + size / 1000)^2 = 0.8, at 187
  assert.ok(verdicts[2].ok && verdicts[2].size > 200);
  const best = bestSize(verdicts)!;
  assert.equal(best.size, 200);
  assert.match(best.why, /next larger size, 300, would gain less/);
  assert.equal(bestSize(verdicts.map((v) => ({ ...v, ok: false }))), undefined);
  assert.match(bestSize([verdicts[0], { ...verdicts[1], ok: false, why: "Too much." }])!.why, /200, was refused\. Too much\./);
  assert.match(bestSize([verdicts[0]])!.why, /largest size that was tried/);
  assert.equal(whyNone([]), "No size was tried.");
  // in a plan: the largest one was too large from the beginning, and the others would have been fine without the trades before them
  const no = (gainUsd: number, why: string, more: Partial<Verdict> = {}): Verdict => ({ ...best, ok: false, gainUsd, why, ...more });
  assert.equal(whyNone([no(1, "small, and no room", { crowdedOut: true }), no(2, "no room", { crowdedOut: true }), no(3, "too large")]), "no room");
  assert.equal(whyNone([no(1, "small"), no(3, "too large"), no(NaN, "no quote")]), "too large");
});

// ---------------------------------------------------------------- worst cases

test("the worst case of a holding is the smallest amount of any slot, in every kind of market", () => {
  const rnd = dice(5);
  for (let k = 0; k < 300; k++) {
    const boxes = 1 + Math.floor(rnd() * 7), tokens = Array.from({ length: boxes + 1 }, () => (rnd() < 0.3 ? 0 : rnd() * 10)), pays = parts(rnd, boxes + 1);
    const o = outlook({ tokens, pays });
    // several winners: every way to tick the boxes, and nothing ticked
    const paid = [tokens[boxes]], byCount: Record<number, number[]> = {};
    for (let world = 1; world < 1 << boxes; world++) {
      const ticked = tokens.slice(0, boxes).filter((_, i) => (world >> i) & 1), pay = add(ticked) / ticked.length;
      paid.push(pay);
      (byCount[ticked.length] ??= [tokens[boxes]]).push(pay);
    }
    near(o.least, Math.min(...paid), 1e-9);
    near(o.most, Math.max(...paid), 1e-9);
    near(o.expected, add(tokens.map((x, i) => x * pays[i])), 1e-9);
    for (const [count, all] of Object.entries(byCount)) {
      const known = outlook({ tokens, pays, winners: Number(count) });
      near(known.least, Math.min(...all), 1e-9);
      near(known.most, Math.max(...all), 1e-9);
    }
    // a range: any split between the two ends
    if (boxes === 2) for (let up = 0; up <= 1; up += 0.05) assert.ok(tokens[0] * (1 - up) + tokens[1] * up >= Math.min(tokens[0], tokens[1]) - 1e-9);
  }
});

test("complete sets cannot lose, and count as 1 whatever the prices add up to", () => {
  assert.deepEqual(outlook({ tokens: [10, 10, 10], pays: [0.2, 0.3, undefined] }), { least: 10, most: 10, expected: 10, risk: 0 });
  // 10 sets and 5 more of the first: the 5 are all there is to lose
  const o = outlook({ tokens: [15, 10, 10], pays: [0.6, 0.4, 0] });
  near(o.expected, 13);
  near(o.risk, 3);
  near(o.least, 10);
});

test("tokens without a known payout: only what does not depend on them is said", () => {
  // after fading the first outcome all others are held alike: what they pay together is known
  near(outlook({ tokens: [0, 8, 8, 8], pays: [0.3, undefined, undefined, undefined] }).expected, 8 * 0.7);
  const o = outlook({ tokens: [0, 8, 2, 0], pays: [0.3, undefined, undefined, undefined] });
  assert.equal(o.expected, undefined);
  near(o.risk, 8 * 0.7); // it is counted as if the larger holding took it all
});

test("a market below another: what its tokens pay counts in the slot they hang on", () => {
  // 100 sets of the first market; the 100 tokens of its first outcome went into 125 of the market below at 0.80
  const child: Holding = { tokens: [125, 0, 0], pays: [0.8, 0.2, 0] }, root: Holding = { tokens: [0, 100, 100], pays: [0.3, 0.68, 0.02], below: [{ slot: 0, market: child }] };
  const o = outlook(root);
  near(o.least, 0); // the first outcome wins and the bet below is lost
  near(o.most, 125);
  near(o.expected, 100); // 125 x 0.8 is worth the 100 that went in, so it still is a complete set
  near(o.risk, 100);
  // the same under a market of 98 shares: that outcome gets about 1/98 of the total, so about 1 can be lost, not 100
  const shares: Holding = { tokens: [0, ...Array<number>(97).fill(100), 100], pays: [...Array<number>(98).fill(1 / 98), 0], below: [{ slot: 0, ifTrue: 1 / 98, market: child }] };
  near(outlook(shares).risk, 100 / 98);
  // two markets on the same slot can both be lost, two on different slots of one winner cannot, and it is still counted as one bet
  near(outlook({ ...root, below: [{ slot: 0, market: { ...child, tokens: [60, 0, 0] } }, { slot: 0, market: { ...child, tokens: [65, 0, 0] } }] }).risk, 100);
});

test("in root collateral and dollars, after the gas for cashing in", () => {
  const o = outlook({ tokens: [0, 50, 0], pays: [0.4, 0.6, 0] });
  assert.deepEqual(inMoney(o, ROOT, 1.2, 0.5), { root: { least: 0, most: 50, expected: 30 }, dollars: { least: 0, most: 59.5, expected: 35.5 } });
  // own tokens that pay 1/2 if their path comes true, and are worth 0.35 now
  const below = inMoney(o, unitOf([{ type: "multi-select", pays: 0.35, winners: 2 }]), 1);
  near(below.root.most, 25);
  near(below.root.expected, 10.5);
  near(inMoney(o, unitOf([{ type: "scalar", pays: 0.35 }]), 1).root.most, 50); // UP of a range is expected to pay 0.35, and can pay 1
  assert.equal(inMoney(outlook({ tokens: [9, 9, 9], pays: [0.5, 0.5, 0] }), { ifTrue: 1, now: 0.4 }, 1).root.least, 0); // even a complete set, when the path can fail
  assert.equal(inMoney(o, { ifTrue: 1 }, 1).dollars.expected, undefined);
});

// ---------------------------------------------------------------- one mint for many, and the best of many

test("one mint serves every market below it, and only the largest need counts", () => {
  const under = (slot: number, amount: number) => ({ above: [{ market: "root", slot }], amount });
  assert.deepEqual(sharedMint([under(0, 100), under(1, 60), under(2, 100)]), { sets: [{ market: "root", amount: 100 }], cost: 100 });
  assert.deepEqual(sharedMint([under(0, 100), under(0, 60)]).cost, 160); // two markets on the same outcome need their own tokens each
  assert.equal(sharedMint([under(0, 100), under(1, 60)], (_, slot) => (slot === 0 ? 70 : 0)).cost, 60);
  assert.deepEqual(sharedMint([]), { sets: [], cost: 0 });
  // what can be lost: only one outcome of each market comes true, and what hangs on no outcome can be lost in any case
  const loses = (lose: number, ...slots: number[]) => ({ lose, above: slots.map((slot, i) => ({ market: ["root", "middle"][i], slot })) });
  assert.equal(lostTogether([loses(60, 0), loses(50, 1), loses(20, 1)]), 70);
  assert.equal(lostTogether([loses(3), loses(5, 0), loses(4, 0, 1), loses(7, 0, 2), loses(10, 1)]), 3 + 5 + 7);
  assert.equal(lostTogether([]), 0);
  // the market at the root is settled and three outcomes have won: what hangs on each of them is decided, and all of it can be lost
  const won = (lose: number, slot: number, winners = 3) => ({ lose, above: [{ market: "root", slot, winners }] });
  assert.equal(lostTogether([won(5, 0), won(4, 1), won(2, 1), won(3, 4)]), 14);
  assert.equal(lostTogether([won(5, 0, 1), won(4, 1, 1)]), 5);
  // three levels: 30 of the third need 30 sets of the second, which need 30 of the root's slot 4, next to the 50 for a market of the second level there
  const deep = sharedMint([{ above: [{ market: "root", slot: 4 }, { market: "second", slot: 1 }], amount: 30 }, { above: [{ market: "root", slot: 4 }], amount: 50 }, { above: [{ market: "root", slot: 2 }], amount: 65 }]);
  assert.deepEqual(deep, { sets: [{ market: "root", amount: 80 }, { market: "second", amount: 30 }], cost: 80 });
});

const verdict = (size: number, gainUsd: number, risk: number, more: Partial<Verdict> = {}): Verdict => ({ ok: true, why: "It fits.", size, net: size, tokens: size * 2, average: 0.5, slippage: 0, saleSlippage: 0, edge: 0.1, floor: 0.05, gain: gainUsd, gainUsd, kelly: 0.4, risk, atWorst: risk, mayLose: 100, spends: size, ...more });
const candidate = (id: string, sizes: Verdict[], more: Partial<Candidate> = {}): Candidate => ({ id, root: id, market: id, bet: { route: "direct", outcome: 0, sells: [], keeps: [0] }, sizes, ...more });

test("the best of many: by gain, at most so many, and every other one says why not", () => {
  const list = [candidate("a", [verdict(10, 1, 10)]), candidate("b", [verdict(10, 3, 10)]), candidate("c", [verdict(10, 2, 10)]), candidate("d", [{ ...verdict(5, -1, 5), ok: false, why: "No gain." }]), candidate("e", [], { why: "The wallet has nothing to trade with." }), candidate("f", [])];
  const c = choose(list, { limits: limits(), cash: 100, most: 2 });
  assert.deepEqual(c.taken.map((t) => t.id), ["b", "c"]);
  assert.deepEqual(c.left, [{ id: "a", why: "There are 2 trades already, the most at once; this one would gain $1." }, { id: "d", why: "No gain." }, { id: "e", why: "The wallet has nothing to trade with." }, { id: "f", why: "No size was tried." }]);
  near(c.gainUsd, 5);
  near(c.needs, 20);
});

test("a choice uses no more than the bankroll, also when the wallet has more", () => {
  const list = ["a", "b"].map((id) => candidate(id, [verdict(60, 2, 5)]));
  const c = choose(list, { limits: limits({ bankroll: 100 }), cash: 1000 });
  assert.deepEqual(c.taken.map((t) => t.id), ["a"]);
  assert.match(c.left[0].why, /would need 120 root collateral for this and the trades taken with it, and it can spend 100\./);
});

test("one root is one bet: its children share one limit, and a smaller size may still fit", () => {
  // 20% of 500 is 100 for the root; each child can lose 60 or 30
  const child = (id: string, gain: number, root = "r") => candidate(id, [verdict(60, gain, 60), verdict(30, gain * 0.6, 30)], { root });
  const c = choose([child("x", 9), child("y", 8), child("z", 7), child("other", 1, "s")], { limits: limits(), cash: 1000 });
  assert.deepEqual(c.taken.map((t) => [t.id, t.verdict.size]), [["x", 60], ["y", 30], ["other", 60]]);
  assert.match(c.left[0].why, /counts as one bet, and 10 root collateral is left of its limit; this one can lose 30/);
  assert.match(c.taken[1].verdict.why, /larger size would gain more, and does not fit/);
  // what can be lost there already counts too
  assert.deepEqual(choose([child("x", 9)], { limits: limits(), cash: 1000, atRisk: () => 45 }).taken.map((t) => t.verdict.size), [30]);
});

test("one market is one bet: two of its pools may be used, but not for more than its best bet alone", () => {
  const buy = (id: string, outcome: number, risk: number, gain: number) => candidate(id, [verdict(risk, gain, risk, { mayLose: 50 })], { root: "r", market: "m", bet: { route: "direct", outcome, sells: [], keeps: [outcome] } });
  const c = choose([buy("one", 0, 40, 5), buy("two", 1, 10, 2), buy("three", 2, 10, 1)], { limits: limits(), cash: 1000 });
  assert.deepEqual(c.taken.map((t) => t.id), ["one", "two"]);
  assert.match(c.left[0].why, /Other bets in the same market already use what may be lost there: 0 root collateral is left/);
});

test("no pool is used twice, also not by a twin of the market", () => {
  const split: Bet = { route: "split", outcome: 1, sells: [0], keeps: [1, 2] };
  const c = choose([candidate("buy", [verdict(10, 5, 10)], { market: "m" }), candidate("split", [verdict(10, 4, 10)], { market: "m", bet: split }), candidate("twin", [verdict(10, 3, 10)], { market: "m" })], { limits: limits(), cash: 1000 });
  assert.deepEqual(c.taken.map((t) => t.id), ["buy"]);
  assert.match(c.left[0].why, /same pool as buy, and both quotes cannot be true at once/);
  // pools against two different tokens are two pools
  assert.equal(choose([candidate("own", [verdict(10, 5, 10)], { market: "m", quote: "own" }), candidate("root", [verdict(10, 4, 10)], { market: "m", quote: "root" })], { limits: limits(), cash: 1000 }).taken.length, 2);
});

test("one mint for many markets: 98 children do not need 98 times the money", () => {
  const list = Array.from({ length: 98 }, (_, i) => candidate("child " + String(i).padStart(2, "0"), [verdict(100, 1 + i / 100, 100 / 98)], { root: "r", above: [{ market: "r", slot: i }] }));
  const c = choose(list, { limits: limits({ bankroll: 100 }), cash: 100 });
  assert.equal(c.taken.length, 5);
  assert.deepEqual([c.needs, c.sets], [100, [{ market: "r", amount: 100 }]]);
  assert.equal(c.taken[0].id, "child 97");
  // a trade in the root market itself needs money of its own
  const own = choose([...list, candidate("root", [verdict(40, 50, 10)], { root: "r", market: "r" })], { limits: limits({ bankroll: 100 }), cash: 100 });
  assert.deepEqual(own.taken.map((t) => t.id), ["root"]);
  assert.match(own.left[0].why, /would need 140 root collateral for this and the trades taken with it, and it can spend 100/);
});

test("the choice keeps every limit, does not depend on the order, and is never worse than the best single trade", () => {
  const rnd = dice(6);
  for (let k = 0; k < 150; k++) {
    const list = Array.from({ length: 1 + Math.floor(rnd() * 14) }, (_, i) => {
      const root = "r" + Math.floor(rnd() * 3), below = rnd() < 0.5, unit = below ? 1 / 10 : 1, most = 5 + rnd() * 60;
      const sizes = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => { const size = (rnd() * most) / unit; return verdict(size, rnd() * 5, size * unit, { mayLose: most }); });
      return candidate("c" + i, sizes, { root, market: below ? root + "/" + Math.floor(rnd() * 3) : root, bet: { route: "direct", outcome: Math.floor(rnd() * 4), sells: [], keeps: [0] }, above: below ? [{ market: root, slot: Math.floor(rnd() * 3) }] : undefined });
    });
    const o = { limits: limits({ bankroll: 200 }), cash: 10 + rnd() * 400, most: 1 + Math.floor(rnd() * 6), atRisk: () => 5 }, c = choose(list, o);
    assert.deepEqual([...c.taken.map((t) => t.id), ...c.left.map((l) => l.id)].sort(), list.map((x) => x.id).sort());
    assert.ok(c.left.every((l) => /\.$/.test(l.why)));
    assert.ok(c.taken.length <= o.most && c.needs <= o.cash + 1e-6);
    const of = (id: string) => list.find((x) => x.id === id)!;
    for (const key of ["root", "market"] as const) for (const name of new Set(c.taken.map((t) => of(t.id)[key]))) {
      const here = c.taken.filter((t) => of(t.id)[key] === name), risk = add(here.map((t) => t.verdict.risk));
      assert.ok(risk <= (key === "root" ? 35 : Math.max(...here.map((t) => t.verdict.mayLose))) + 1e-6);
      if (key === "market") assert.equal(new Set(here.map((t) => of(t.id).bet.outcome)).size, here.length);
    }
    const shuffled = [...list].map((x) => ({ x, r: rnd() })).sort((a, b) => a.r - b.r).map(({ x }) => ({ ...x, sizes: [...x.sizes].reverse() }));
    assert.deepEqual(choose(shuffled, o), c);
    const alone = list.map((x) => choose([x], o).gainUsd);
    assert.ok(c.gainUsd >= Math.max(...alone) - 1e-9);
  }
  assert.throws(() => choose([candidate("a", []), candidate("a", [])], { limits: limits(), cash: 1 }), /name of its own/);
});
