import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { allBets, betKey, betOf, costAtPrices, mix, outcomeWorth, ownWorth, readNumbers, readPart, readShares, worthOf, type Bet, type OnPath, type View } from "../src/view.js";

type N = number | undefined;
const near = (a: number | undefined, b: number, within = 1e-12) => holds(a !== undefined && Math.abs(a - b) <= within, () => a + " is not " + b);
const add = (xs: readonly N[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
const bet = (route: Bet["route"], outcome: number, prices: N[]): Bet => {
  const b = betOf(route, outcome, prices);
  assert.ok(b, route + " " + outcome + " is not possible at " + prices);
  return b;
};
/** an assertion in a loop: the message is only built when it fails */
const holds = (yes: boolean, what: () => unknown) => void (yes || assert.fail(JSON.stringify(what())));
/** the same numbers in every run: a property that fails must fail again */
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** n parts that add up to 1, some of them tiny */
function parts(rnd: () => number, n: number): number[] {
  const g = Array.from({ length: n }, () => (-Math.log(1 - rnd())) ** 2);
  return g.map((x) => x / add(g));
}
const LIVE: Array<{ prices: N[]; wholePath: boolean }> = (JSON.parse(readFileSync(new URL("./prices-of-548-markets.json", import.meta.url), "utf8")).rows as Array<Array<number | null>>).map(([wholePath, ...prices]) => ({ wholePath: wholePath === 1, prices: prices.map((p) => p ?? undefined) }));

/** every bet the pools allow, a split of any width, and some odd groups of sales */
function everyBet(prices: N[], rnd: () => number, wholePath = false): Bet[] {
  const pooled = prices.flatMap((p, i) => (p ? [i] : []));
  const odd = Array.from({ length: 6 }, () => pooled.filter(() => rnd() < 0.5)).filter((s) => s.length);
  return [...allBets(prices, { mostPools: 99, wholePath }), ...odd.map((sells): Bet => ({ route: "split", outcome: 0, sells, keeps: prices.map((_, i) => i).filter((i) => !sells.includes(i)) }))];
}

test("weight 0 gives back the pools' price of every outcome and the cost of every bet, exactly", () => {
  const rnd = dice(1);
  for (const { prices, wholePath } of LIVE) {
    const real = parts(rnd, prices.length);
    const view: View = { prices, own: wholePath ? real.map((x) => x * 0.4) : real, weight: 0, wholePath };
    prices.forEach((p, i) => assert.equal(outcomeWorth(view, i), p ?? view.own[i]));
    for (const b of everyBet(prices, rnd, wholePath)) {
      const cost = costAtPrices(prices, b)!, w = worthOf(view, b);
      if (w) assert.deepEqual([w.atPrices, w.expected], [cost, cost]);
      else assert.ok(cost <= 0 || cost >= 1, "a bet at " + cost + " has no worth");
    }
  }
});

test("an agent without a view: every bet is worth exactly what it costs, on the 548 live markets", () => {
  const rnd = dice(2);
  let bets = 0;
  for (const { prices, wholePath } of LIVE)
    for (const weight of [0, 0.25, 0.8, 1])
      for (const invalid of [undefined, 0, 0.02, 0.25])
        for (const b of everyBet(prices, rnd, wholePath)) {
          const own: N[] = prices.map((_, i) => (i === prices.length - 1 ? invalid : undefined));
          const w = worthOf({ prices, own, weight, wholePath }, b);
          if (w) holds(w.expected === w.atPrices, () => ({ prices, own, b, w }));
          bets++;
        }
  assert.ok(bets > 50_000, "only " + bets + " bets were tried");
});

test("an agent without a view: the same on random markets, whatever the prices add up to", () => {
  const rnd = dice(3);
  for (let k = 0; k < 2000; k++) {
    const n = 2 + Math.floor(rnd() ** 4 * 68), level = [0.3, 0.6, 0.95, 1, 1.08, 1.4][Math.floor(rnd() * 6)];
    const prices: N[] = parts(rnd, n).map((x) => (rnd() < 0.15 ? undefined : Math.min(0.999, x * level)));
    if (rnd() < 0.2) prices[0] = 0.001;
    if (rnd() < 0.2) prices[0] = 0.999;
    prices.push(rnd() < 0.8 ? undefined : [0.0001, 0.05, 0.25][Math.floor(rnd() * 3)]);
    const wholePath = rnd() < 0.2, view: View = { prices, own: prices.map(() => undefined), weight: rnd(), wholePath };
    for (const b of everyBet(prices, rnd, wholePath)) {
      const w = worthOf(view, b);
      if (w) holds(w.expected === w.atPrices, () => ({ view, b, w }));
    }
  }
});

test("typing the pools' own prices back is no view either", () => {
  const rnd = dice(4);
  for (const { prices, wholePath } of LIVE.filter((m) => add(m.prices) <= 1)) {
    const some: N[] = prices.map((p) => (rnd() < 0.6 ? p : undefined));
    for (const own of [prices, some])
      for (const b of everyBet(prices, rnd, wholePath)) {
        const w = worthOf({ prices, own, weight: 1, wholePath }, b);
        if (w) holds(w.expected <= w.atPrices + 1e-12, () => ({ prices, own, b, w }));
      }
  }
});

test("an agent that agrees with the pools is shown no bet, however it writes the prices down: 548 live markets", () => {
  let better = 0, asked = 0;
  for (const { prices, wholePath } of LIVE.filter((m) => !m.wholePath && m.prices.slice(0, -1).every((p) => p !== undefined))) {
    const last = prices.length - 1, real = prices.slice(0, last), total = add(real), top = real.indexOf(Math.max(...real.map((p) => p!)));
    const lists: N[][] = [];
    // scaled to add up to 1, exact and with three decimals, without a word about Invalid, with 0, 0.02 and 0.1 for it, and with one number alone
    for (const invalid of [undefined, 0, 0.02, 0.1]) {
      const exact = real.map((p) => ((1 - (invalid ?? 0)) * p!) / total);
      lists.push([...exact, invalid], [...exact.map((x) => Math.floor(1000 * x) / 1000), invalid], [...exact.map((x, i) => (i === top ? x : undefined)), invalid]);
    }
    if (add(prices) <= 1) lists.push([...real.map((p) => 0.98 * p!), undefined], prices); // or the prices as they are
    for (const own of lists)
      for (const b of allBets(prices)) {
        const w = worthOf({ prices, own, weight: 1, wholePath }, b);
        if (!w) continue;
        asked++;
        if (w.setIsBetter) better++;
        holds(w.expected - w.atPrices < Math.min(0.05, Math.max(w.atPrices / 2, 0.005)), () => ({ prices, own, b, w }));
      }
  }
  assert.ok(asked > 20_000 && better > 1000, asked + " bets, " + better + " of them worse than the set");
});

test("an agent without an opinion types prices in many ways, and is shown a bet by none of them", () => {
  const rnd = dice(12);
  let asked = 0;
  const live = LIVE.filter((m) => !m.wholePath && m.prices.slice(0, -1).filter((p) => p !== undefined).length > 1).map((m) => m.prices);
  const made = Array.from({ length: 600 }, () => {
    const n = 2 + Math.floor(rnd() ** 3 * 40), level = [0.3, 0.6, 0.85, 0.95, 1, 1.02, 1.08, 1.4][Math.floor(rnd() * 8)], open = rnd() < 0.3;
    return [...parts(rnd, n).map((x, i) => (open && i > 1 && rnd() < 0.2 ? undefined : Math.min(0.999, x * level))), rnd() < 0.6 ? undefined : [0.001, 0.05, 0.25][Math.floor(rnd() * 3)]] as N[];
  });
  for (const prices of [...live, ...made]) {
    const last = prices.length - 1, real = prices.slice(0, last), total = add(real), pool = prices[last] ?? 0, top = real.indexOf(Math.max(...real.map((p) => p ?? 0))), invalid = pool || 0.02, gap = Math.max(0, 1 - invalid - total);
    const names = prices.map((_, i) => (i === last ? "Invalid result" : "n" + i)), digits = 2 + Math.floor(rnd() * 3), say = (x: number) => String(Number(x.toFixed(digits))), open = real.filter((p) => p === undefined).length, less = 0.95 + 0.05 * rnd();
    // whoever has an outcome without a pool gives it nothing, or what the pools leave
    const list = (by: number, last: number, other = 0) => [...real.map((p) => say(p === undefined ? other : by * p)), say(last)].join(","), pairs = (slots: number[], by: number) => slots.map((i) => i + "=" + say(by * real[i]!)).join(",");
    const pooled = real.flatMap((p, i) => (p === undefined ? [] : [i]));
    for (const typed of [list(1 / total, 0), list(0.98 / total, 0.02), list(1 / (total + pool), pool / (total + pool)), list(1, invalid, gap / open), pairs(pooled, 1 / total), pairs(pooled, 1), pairs([top], 1 / total), pairs([top], 1), pairs(pooled.slice(0, 2), 1 / total), pairs(pooled, less / total), pairs(pooled.slice(0, 3), less)]) {
      let own: N[];
      try {
        own = readShares(typed, names, prices).own;
      } catch {
        continue; // refused, for example because the prices as they are do not add up to 1
      }
      for (const b of allBets(prices)) {
        const w = worthOf({ prices, own, weight: 1 }, b);
        if (!w) continue;
        asked++;
        holds(w.expected - w.atPrices < Math.min(0.05, Math.max(w.atPrices / 2, 0.005)), () => ({ prices, typed, own, b, w }));
      }
    }
  }
  assert.ok(asked > 20_000, "only " + asked);
});

test("prices times one factor: a single bet returns on average what the complete set returns for sure", () => {
  const prices: N[] = [0.3, 0.3, undefined], view: View = { prices, own: [0.5, 0.5, 0], weight: 1 }, buy = bet("direct", 0, prices);
  near(0.5 / 0.3, 1 / (0.3 + 0.3)); // so there is no reason to take the chance
  assert.deepEqual(worthOf(view, buy), { atPrices: 0.3, own: 0.5, expected: 0.3, setIsBetter: true, noSet: true });
  // a set is there to be bought only where Invalid has a pool, too, and all of them together cost less than 1
  for (const [invalid, noSet] of [[0.1, undefined], [0.45, true]] as const) assert.equal(worthOf({ ...view, prices: [0.3, 0.3, invalid] }, buy)!.noSet, noSet);
  assert.equal(outcomeWorth(view, 0), 0.3);
  assert.ok(worthOf({ ...view, own: [0.5, undefined, undefined] }, buy)!.setIsBetter); // one number alone: the other one gets the rest
  // whoever likes one of them more than the pools do has a view on that one, and none on the other, although it looks cheap too
  const more: View = { ...view, own: [0.58, 0.4, 0.02] };
  near(worthOf(more, buy)!.expected, 0.58, 1e-9);
  assert.ok(worthOf(more, bet("direct", 1, prices))!.setIsBetter);
  // with prices at 0.995 the set brings next to nothing: 0.92 for the favourite at 0.90 is a view, however small
  const close: N[] = [0.9, 0.095, undefined];
  for (const own of [[0.92, 0.06, 0.02], [0.92, 0.08, 0]]) near(worthOf({ prices: close, own, weight: 1 }, bet("direct", 0, close))!.expected, 0.92, 1e-9);
  // over 1 the set is made and all of it sold: 0.70 / 0.50 brings 0.20 for sure, and selling the first alone brings 0.70 - 0.5833 on average
  const over: N[] = [0.7, 0.5, undefined];
  const sold = worthOf({ prices: over, own: [0.7 / 1.2, 0.5 / 1.2, 0], weight: 1 }, bet("fade", 0, over))!;
  assert.deepEqual([sold.setIsBetter, sold.noSet], [true, undefined]);
  assert.equal(worthOf({ prices: over, own: [0.5, 0.5, 0], weight: 1 }, bet("fade", 0, over))!.setIsBetter, undefined);
  // a pool for Invalid counts too: three at 0.50 bring 1.50 for a set, whatever the first two add up to
  assert.ok(worthOf({ prices: [0.5, 0.5, 0.5], own: [0.45, 0.45, 0.1], weight: 1 }, bet("fade", 0, [0.5, 0.5, 0.5]))!.setIsBetter);
  // no set to trade: an outcome without a pool, or a factor that is a view on the outcome above
  const open: N[] = [0.3, 0.3, undefined, undefined];
  near(worthOf({ prices: open, own: [0.4, 0.4, 0.2, 0], weight: 1 }, bet("direct", 0, open))!.expected, 0.4, 1e-9);
  const path: N[] = [0.12, 0.28, undefined];
  near(worthOf({ prices: path, own: [0.18, 0.42, 0], weight: 1, wholePath: true }, bet("direct", 1, path))!.expected, 0.42, 1e-9);
});

test("a number for Invalid makes no other bet look better: it is mostly a default that nobody meant", () => {
  // the favourite at 0.975 is worth 0.98 x 0.975 to an agent that agrees; without this rule the set without it would be a bet at half its price
  const prices: N[] = [0.975, 0.025, undefined], own = [0.9555, 0.0245, 0.02], rest = bet("fade", 0, prices);
  near(ownWorth({ prices, own, weight: 1 }, rest), 0.0245);
  near(ownWorth({ prices, own: [0.9555, 0.0245, undefined], weight: 1 }, rest), 0.0245); // 0.02 is missing to 1, and that is Invalid too
  // where the pools leave something for Invalid it counts up to that
  const loose: N[] = [0.96, 0.025, undefined];
  near(ownWorth({ prices: loose, own, weight: 1 }, bet("fade", 0, loose)), 0.0245 + 0.015);
  const both: N[] = [0.5, 0.45, undefined];
  for (const invalid of [undefined, 0.02, 0.25]) assert.ok(worthOf({ prices: both, own: [0.5, undefined, invalid], weight: 1 }, bet("fade", 1, both))!.expected <= 0.55);
  // who means it says so and names it
  const named = betOf("split", 2, both)!;
  assert.deepEqual([named.sells, named.keeps], [[0, 1], [2]]);
  for (const own of [[undefined, undefined, 0.25], [0.4, 0.35, 0.25]]) near(worthOf({ prices: both, own, weight: 1 }, named)!.expected, 0.25, 1e-9); // and no set brings that for sure: it costs 0.95
  // the same where Invalid has a pool, here at 0.20: nobody is told to buy or to sell it, and a split that sells it along gains nothing by that
  const pool: N[] = [0.5, 0.3, 0.2], agrees = [0.61, 0.37, 0.02];
  assert.deepEqual(allBets(pool).map(betKey), ["buy 0", "buy 1", "sell 1,2", "sell 0,2", "sell 0", "sell 1"]);
  near(ownWorth({ prices: pool, own: [0.5, 0.48, 0.02], weight: 1 }, bet("split", 0, pool)), 0.5); // 1 - 0.48 - 0.02, and it costs 0.50
  near(ownWorth({ prices: pool, own: [undefined, 0.3, 0.02], weight: 1 }, bet("split", 0, pool)), 0.5); // 1 - 0.30 - 0.20
  near(worthOf({ prices: pool, own: agrees, weight: 1 }, bet("fade", 2, pool))!.expected, 0.98, 1e-9);
});

test("the plan's cases of a false edge show none", () => {
  // three levels of one opportunity: a price of 7.8 cents where all pools together add up to 36, and so on. Other and Invalid have no pool.
  for (const [price, total, others] of [[0.078, 0.3621, 7], [0.076, 0.3061, 9], [0.081, 0.4084, 6]] as const) {
    const prices: N[] = [price, ...Array<number>(others).fill((total - price) / others), undefined, undefined];
    const none = { prices, own: prices.map(() => undefined), weight: 0.25 };
    assert.equal(worthOf(none, bet("direct", 0, prices))!.expected, price); // scaled to 1 it would be 0.2154, 0.2483, 0.1983
    // and a full list in which the agent says the pool is right about this one
    const own = [price, ...Array<number>(others).fill((total - price) / others), 1 - total - 0.01, 0.01];
    for (const b of allBets(prices, { mostPools: 99 })) near(worthOf({ prices, own, weight: 0.5 }, b)!.expected, costAtPrices(prices, b)!);
  }
  // only Yes has a pool, at 1 cent, and the agent agrees
  const lonely: N[] = [0.01, undefined, undefined];
  for (const own of [[0.01, 0.97, 0.02], [0.01, undefined, undefined]]) for (const b of allBets(lonely)) near(worthOf({ prices: lonely, own, weight: 1 }, b)!.expected, costAtPrices(lonely, b)!);
  // 35 outcomes, the big one at 0.745, the agent says 0.75: half a point, not the 10 that scaling makes of it
  const many: N[] = [0.745, ...Array<number>(33).fill(0.0035), undefined];
  const own = [0.75, ...Array<number>(33).fill(0.0035), 1 - 0.75 - 33 * 0.0035];
  const half = worthOf({ prices: many, own, weight: 1 }, bet("direct", 0, many))!;
  assert.ok(half.own === 0.75 && half.expected >= 0.745 && half.expected <= 0.75);
});

test("with two outcomes whose prices add up to 1 it is the old blend, on both sides and by every route", () => {
  // the formula that was in trade.ts: own^w * market^(1-w) for each outcome, then scaled to add up to 1
  const old = (own: number[], market: number[], w: number) => {
    const raw = own.map((p, i) => p ** w * market[i] ** (1 - w));
    return raw.map((x) => x / add(raw));
  };
  const rnd = dice(5);
  for (let k = 0; k < 2000; k++) {
    const p = 0.001 + 0.998 * rnd(), q = 0.001 + 0.998 * rnd(), weight = rnd();
    const prices: N[] = [p, 1 - p, undefined], [yes, no] = old([q, 1 - q], [p, 1 - p], weight);
    const view: View = { prices, own: [q, 1 - q, 0], weight };
    near(worthOf(view, bet("direct", 0, prices))!.expected, yes, 1e-9);
    near(worthOf(view, bet("direct", 1, prices))!.expected, no, 1e-9);
    near(worthOf(view, bet("split", 0, prices))!.expected, yes, 1e-9);
    near(worthOf(view, bet("fade", 0, prices))!.expected, no, 1e-9);
  }
});

test("by hand: 0.60 at weight 0.25 against a price of 0.40 is 0.45", () => {
  // odds 1.5 and 2/3: 1.5^0.25 * (2/3)^0.75 = 1.10668 * 0.73778 = 0.81650, and 0.81650 / 1.81650 = 0.44949
  near(mix(0.6, 0.4, 0.25), 0.44949, 1e-5);
  // the opposite bet has the opposite odds
  near(mix(0.4, 0.6, 0.25), 1 - 0.44949, 1e-5);
  // exactly 0 or 1 is one in a million: odds of 1e-6 and 1 give 1e-3, and 0.001 / 1.001
  near(mix(0, 0.5, 0.5), 0.000999, 1e-6);
  near(mix(1, 0.5, 0.5), 0.999001, 1e-6);
  assert.throws(() => mix(0.5, 0.5, 1.1), /weight/);
  assert.throws(() => mix(NaN, 0.5, 0.5), /own number/);
});

test("the mix never leaves the space between the own number and the price", () => {
  const rnd = dice(6);
  for (let k = 0; k < 20000; k++) {
    const own = rnd() < 0.1 ? Math.round(rnd()) : rnd() ** 4, market = rnd() < 0.1 ? 1e-9 : rnd() ** 4, m = mix(own, market, rnd());
    holds(m >= Math.min(own, market) && m <= Math.max(own, market), () => ({ own, market, m }));
  }
});

test("by hand: what each bet costs and what the own numbers say, one winner of three", () => {
  // pools 0.50 / 0.30 / 0.17, Invalid without one; the agent says 0.40 / 0.40 / 0.18 / 0.02
  const prices: N[] = [0.5, 0.3, 0.17, undefined], view: View = { prices, own: [0.4, 0.4, 0.18, 0.02], weight: 1 };
  const w = (route: Bet["route"], i: number) => worthOf(view, bet(route, i, prices))!;
  near(w("direct", 1).atPrices, 0.3);
  near(w("direct", 1).own, 0.4);
  near(w("split", 1).atPrices, 1 - 0.5 - 0.17); // sells 0 and 2, keeps 1 and Invalid
  near(w("split", 1).own, 0.4 + 0.02);
  near(w("fade", 0).atPrices, 1 - 0.5); // sells 0, keeps 1, 2 and Invalid
  near(w("fade", 0).own, 0.4 + 0.18 + 0.02);
  near(w("fade", 0).expected, 0.6, 1e-9);
});

test("a number that is missing never makes the others look better than what is left for them", () => {
  // 0.10 / 0.30 / 0.60 and only "the second is worth 0.05": what is left, 0.95, belongs to the first and the third like 1 to 6
  const prices: N[] = [0.1, 0.3, 0.6, undefined], view: View = { prices, own: [undefined, 0.05, undefined, undefined], weight: 1 };
  near(ownWorth(view, bet("split", 0, prices)), 0.95 / 7);
  near(ownWorth(view, bet("fade", 1, prices)), 0.95);
  near(ownWorth(view, bet("fade", 2, prices)), 1 - (0.95 * 6) / 7);
  assert.equal(ownWorth(view, bet("direct", 0, prices)), 0.1); // nothing was said about it, so buying it is no bet
  // "the first is worth 0.70" alone is enough for the set minus the others
  near(ownWorth({ prices, own: [0.7, undefined, undefined, undefined], weight: 1 }, bet("split", 0, prices)), 0.7);
});

test("numbers for some outcomes: never above what the full list that follows from them would say", () => {
  const rnd = dice(7);
  for (let k = 0; k < 5000; k++) {
    const n = 2 + Math.floor(rnd() * 8), level = 0.3 + rnd() * 1.1;
    const prices: N[] = [...parts(rnd, n).map((x) => (rnd() < 0.15 ? undefined : Math.min(0.999, x * level))), undefined];
    const own: N[] = [...parts(rnd, n).map((x) => (rnd() < 0.5 ? x * 0.98 : undefined)), rnd() < 0.5 ? 0.02 : undefined];
    const last = n, left = 1 - add(own), free = own.map((x, i) => x === undefined && (prices[i] !== undefined || i !== last));
    if (own.every((x, i) => x === undefined || i === last) || !free.includes(true)) continue;
    // the full list: what is left goes to the others like their prices, and to those without a pool what the pools leave
    const bare = free.map((f, i) => f && prices[i] === undefined).filter(Boolean).length;
    const gap = Math.max(0, 1 - add(prices) - add(own.filter((_, i) => prices[i] === undefined)));
    const mass = free.map((f, i) => (f ? prices[i] ?? gap / bare : 0));
    if (!(add(mass) > 0)) continue;
    const full = own.map((x, i) => x ?? (left * mass[i]) / add(mass));
    for (const b of allBets(prices, { mostPools: 99 }).filter((x) => x.route !== "direct")) {
      const says = add(b.keeps.map((i) => full[i])), built = ownWorth({ prices, own, weight: 1 }, b)!;
      holds(built <= Math.max(says, 0) + 1e-9, () => ({ prices, own, b, says, built }));
    }
  }
});

test("a list with a number for every outcome: the bet is worth the numbers of what is kept", () => {
  const rnd = dice(8);
  for (let k = 0; k < 3000; k++) {
    const n = 2 + Math.floor(rnd() * 8), own = parts(rnd, n + 1);
    const prices: N[] = [...parts(rnd, n).map((x) => (rnd() < 0.15 ? undefined : Math.min(0.999, x * (0.3 + rnd())))), undefined];
    const room = Math.max(0, 1 - add(own.slice(0, n).map((x, i) => prices[i] ?? x))); // what the pools leave for Invalid
    for (const b of allBets(prices, { mostPools: 99 })) near(ownWorth({ prices, own, weight: 1 }, b), add(b.keeps.map((i) => (i === n ? Math.min(own[n], room) : own[i]))), 1e-9);
  }
});

test("a pool against the root collateral: the numbers hold the whole path, and a set is one of everything on every level", () => {
  // the condition is worth 0.40, its market says 0.30 / 0.70 if it comes true: pools at 0.12 / 0.28. The agent says 0.40 x (0.50 / 0.48 / 0.02).
  const prices: N[] = [0.12, 0.28, undefined], view: View = { prices, own: [0.2, 0.192, 0.008], weight: 1, wholePath: true };
  near(worthOf(view, bet("direct", 0, prices))!.own, 0.2);
  // selling the second for 0.28 keeps the first, this market's Invalid and every other answer above: worth 1 - 0.192, less what is said about Invalid
  near(worthOf(view, bet("split", 0, prices))!.atPrices, 0.72);
  near(worthOf(view, bet("split", 0, prices))!.own, 0.8);
  // selling both is a bet against the condition: 0.60 for all that is not this market, and it is worth 1 - 0.392 - 0.008
  assert.deepEqual(allBets(prices, { wholePath: true }).map(betKey), ["buy 0", "buy 1", "sell 1", "sell 0", "sell 0,1"]);
  near(worthOf(view, betOf("split", 2, prices)!)!.atPrices, 0.6);
  near(worthOf(view, betOf("split", 2, prices)!)!.own, 0.6);
  // the same without a view, and with one number that agrees: no edge
  near(worthOf({ prices, own: [0.12, undefined, undefined], weight: 1, wholePath: true }, bet("split", 0, prices))!.expected, 0.72);
});

test("what costs nothing or can never pay more than it costs is not a bet", () => {
  const over: N[] = [0.7, 0.6, undefined]; // both together bring 1.30 for a set that costs 1
  assert.ok(costAtPrices(over, { route: "split", outcome: 2, sells: [0, 1], keeps: [2] })! < 0);
  assert.equal(worthOf({ prices: over, own: [0.5, 0.48, 0.02], weight: 1 }, { route: "split", outcome: 2, sells: [0, 1], keeps: [2] }), undefined);
  const dear: N[] = [8.3144, undefined, undefined];
  assert.equal(worthOf({ prices: dear, own: [1, 0, 0], weight: 0.5 }, bet("direct", 0, dear)), undefined);
  assert.equal(worthOf({ prices: dear, own: [0.1, 0.8, 0.1], weight: 0.5 }, bet("fade", 0, dear)), undefined);
});

test("the bets of a market: each trade once, none without its pools, no split over more pools than allowed", () => {
  const yesNo: N[] = [0.6, 0.4, undefined];
  assert.deepEqual(allBets(yesNo).map(betKey), ["buy 0", "buy 1", "sell 1", "sell 0"]); // not "sell 0,1": that keeps nothing but Invalid
  assert.deepEqual(allBets(yesNo).slice(2).map((b) => [b.route, b.outcome, b.keeps]), [["split", 0, [0, 2]], ["split", 1, [1, 2]]]); // the fades would be the same two trades
  assert.deepEqual(allBets([0.3, undefined, undefined]).map(betKey), ["buy 0", "sell 0"]);
  assert.deepEqual(allBets([0.3, 0.2, undefined, undefined, undefined]).map(betKey), ["buy 0", "buy 1", "sell 1", "sell 0", "sell 0,1"]); // the third and the fourth can only be had together
  const ten: N[] = [...Array<number>(10).fill(0.09), undefined, undefined];
  assert.equal(allBets(ten).filter((b) => b.route === "split").length, 0);
  assert.equal(allBets(ten).length, 20);
  for (const [pools, splits] of [[8, 8], [9, 0]]) assert.equal(allBets([...Array<number>(pools).fill(0.1), undefined]).filter((b) => b.route === "split").length, splits);
  assert.equal(betOf("direct", 1, [0.3, undefined, undefined]), undefined);
  assert.equal(betOf("fade", 1, [0.3, undefined, undefined]), undefined);
  assert.deepEqual(betOf("split", 1, [0.3, undefined, undefined]), { route: "split", outcome: 1, sells: [0], keeps: [1, 2] });
  assert.equal(betOf("split", 0, [0.3, undefined, undefined]), undefined);
  assert.equal(betOf("split", 7, yesNo), undefined);
});

test("numbers that cannot be right are refused, not traded on", () => {
  const prices: N[] = [0.6, 0.4, undefined], b = bet("direct", 0, prices);
  assert.throws(() => worthOf({ prices, own: [0.8, 0.5, 0], weight: 0.5 }, b), /add up to 1\.3000/);
  assert.throws(() => worthOf({ prices, own: [NaN, 0.5, 0], weight: 0.5 }, b), /from 0 to 1/);
  assert.throws(() => worthOf({ prices, own: [92, undefined, undefined], weight: 0.5 }, b), /from 0 to 1/);
  assert.throws(() => worthOf({ prices, own: [0.5, 0.5], weight: 0.5 }, b), /as many own numbers as prices/);
  assert.throws(() => worthOf({ prices, own: [0.5, 0.5, 0], weight: NaN }, b), /weight/);
  // a price that is not a price is no pool
  assert.equal(betOf("direct", 0, [NaN, 0.4, undefined]), undefined);
  assert.equal(betOf("direct", 0, [0, 0.4, undefined]), undefined);
});

// ---------------------------------------------------------------- what an agent types

const THREE = ["Red", "Green, or blue", "Other", "Invalid result"];
const NO_POOLS = (names: string[]): N[] => names.map(() => undefined);
const says = (typed: string, names: string[], path?: OnPath) => readShares(typed, names, NO_POOLS(names), path).own;
const refuses = (typed: string, names: string[], message: RegExp, path?: OnPath) => {
  assert.throws(() => readShares(typed, names, NO_POOLS(names), path), (e: Error) => {
    assert.match(e.message, message);
    assert.match(e.message, /^[^\n]+\.$/, "one sentence");
    assert.doesNotMatch(e.message, /\. [A-Z]/, "more than one sentence: " + e.message);
    return true;
  });
};

test("own numbers as a full list, or as pairs by number or by name", () => {
  assert.deepEqual(says("0.5, 0.3,0.18,0.02", THREE), [0.5, 0.3, 0.18, 0.02]);
  assert.deepEqual(says("0=0.5,2=.1", THREE), [0.5, undefined, 0.1, undefined]);
  assert.deepEqual(says("#0=0.5, invalid=0.02", THREE), [0.5, undefined, undefined, 0.02]);
  assert.deepEqual(says("green, or blue=0.3,RED = 0.5", THREE), [0.5, 0.3, undefined, undefined]); // a name with a comma, any case
  assert.deepEqual(says('"Green, or  blue"=3e-1', THREE), [undefined, 0.3, undefined, undefined]);
  assert.deepEqual(says("a=b=0.4", ["a", "a=b", "Invalid result"]), [undefined, 0.4, undefined]);
  assert.deepEqual(says("0=0.5,rest=0.2,invalid=0.1", THREE), [0.5, 0.2, 0.2, 0.1]);
  assert.deepEqual(says("0=0.5,rest=0.25", THREE), [0.5, 0.25, 0.25, undefined]); // each of the others, and Invalid is not one of them
});

test("a list that is off by a rounding is scaled, and says so", () => {
  const { own, notes } = readShares("0.5,0.3,0.2,0.01", THREE, NO_POOLS(THREE));
  near(add(own), 1);
  near(own[0], 0.5 / 1.01);
  assert.match(notes[0], /add up to 1\.01\. They were scaled/);
  assert.deepEqual(readShares("0.5,0.3,0.18,0.02", THREE, NO_POOLS(THREE)).notes, []);
  near(add(readShares("0=0.5,1=0.3,2=0.21", THREE, NO_POOLS(THREE)).own), 1); // every outcome but Invalid has one
});

test("exactly 0 or 1 is taken at its word, with a warning", () => {
  assert.match(readShares("0=0", THREE, NO_POOLS(THREE)).notes[0], /one in a million/);
  assert.deepEqual(readShares("0.5,0.3,0.2,0", THREE, NO_POOLS(THREE)).notes, []); // for Invalid it is usual
});

test("a sum a little off 1 is said with the digits that show it", () => {
  const names = ["A", "B", "C", "Invalid result"], prices: N[] = [0.5, 0.3, 0.1, undefined];
  // four digits each, and C has no number: "add up to 1 ... make them smaller" was a riddle
  assert.throws(() => readShares("0=0.7001,1=0.3", names, prices), new Error("Your numbers add up to 1.0001, and all outcomes together pay 1: make them smaller."));
  assert.throws(() => readShares("0=0.7,1=0.6", names, prices), /^Error: Your numbers add up to 1\.3, /);
  // a complete list is brought to 1, and the note says from where
  for (const [typed, sum] of [["0=0.6001,1=0.3,2=0.1", "1.0001"], ["0.5999,0.27,0.11,0.02", "0.9999"], ["0=0.61,1=0.3,2=0.1", "1.01"]]) assert.equal(readShares(typed, names, prices).notes[0], "Your numbers add up to " + sum + ". They were scaled to add up to 1.");
  assert.ok(!readShares("0=0.6,1=0.3,2=0.1", names, prices).notes.some((n) => /add up to/.test(n)), "0.6 + 0.3 + 0.1 is 0.9999999999999999 here");
});

test("a number that only repeats the pool's price is read as no view", () => {
  const read = (typed: string, prices: N[], path?: OnPath) => readShares(typed, THREE, prices, path);
  const low: N[] = [0.3, 0.18, 0.12, undefined]; // they add up to 0.60
  assert.deepEqual(read("0=0.3", low), { own: [undefined, undefined, undefined, undefined], notes: ["For outcome 0 you gave the pool's price. That was read as no view."] });
  // scaled to 1, to 0.98 next to 2% for Invalid, and in whole cents
  for (const typed of ["0.5,0.3,0.2,0", "0.49,0.294,0.196,0.02", "0.49,0.29,0.2,0.02"]) {
    const { own, notes } = read(typed, low);
    assert.deepEqual(own.slice(0, 3), [undefined, undefined, undefined]);
    assert.deepEqual(notes, ["For outcomes 0, 1, 2 you gave the pool's price, scaled to add up to 1. That was read as no view. If you do mean it, every outcome looks too cheap here, which is no view on the answer, and a complete set (one token of every outcome) cannot be bought for less than the 1 that it pays."]);
  }
  // with a pool for Invalid a set can be bought for less than it pays, and without one it can still be made and sold for more
  for (const [prices, typed] of [[[0.3, 0.18, 0.12, 0.02], "0.49,0.294,0.196,0.02"], [[0.6, 0.36, 0.24, undefined], "0.5,0.3,0.2,0"]] as const)
    assert.match(read(typed, [...prices]).notes[0], / If you do mean it, the complete set \(one token of every outcome\) is the better trade: it brings as much for sure\.$/);
  // up to 5% less, for some of them: something was left for Invalid. Taken at its word the third is worth 0.0975 at a price of 0.05.
  const tail: N[] = [0.6, 0.35, 0.05, undefined];
  for (const typed of ["0=0.57,1=0.3325", "0=0.57,1=0.33", "0=0.6,1=0.35"]) assert.deepEqual(read(typed, tail), { own: [undefined, undefined, undefined, undefined], notes: ["For outcomes 0, 1 you gave the pool's price. That was read as no view."] });
  // a price over 1 can only be typed as 1: anything more is refused
  assert.deepEqual(read("0=1", [1.8, 0.5, undefined, undefined]), { own: [undefined, undefined, undefined, undefined], notes: ["For outcome 0 you gave the pool's price. That was read as no view."] });
  assert.deepEqual(read("0=0.6,1=0.336", tail).own, [undefined, 0.336, undefined, undefined]); // the price for one and 4% less for the other is no common factor
  assert.match(read("0=0.49,1=0.294", low).notes[0], /^For outcomes 0, 1 you gave the pool's price, scaled to add up to 1\./);
  for (const typed of ["0=0.55,1=0.32", "0=0.57,1=0.3", "0=0.57"]) assert.deepEqual(read(typed, tail).notes, [], typed); // 9% less, two different factors, and one alone
  // a view on the first; what the second is given, 0.27, is neither its price nor 0.30
  assert.deepEqual(read("0.55,0.27,0.18,0", low), { own: [0.55, 0.27, 0.18, 0], notes: [] });
  // half a cent in whole cents: 0.01 is no view on 0.0052, 0.012 is one
  const cheap: N[] = [0.9, 0.0052, 0.09, undefined];
  assert.deepEqual(read("1=0.01", cheap).own, [undefined, undefined, undefined, undefined]);
  assert.deepEqual(read("1=0.012", cheap).own, [undefined, 0.012, undefined, undefined]);
  assert.deepEqual(read("1=0", [0.9, 0.004, 0.09, undefined]).notes, ["For outcome 1 you gave the pool's price. That was read as no view."]); // and not a "never"
  // an outcome without a pool gets what the others leave, or nothing: the ones with a pool are still only their prices
  const open: N[] = [0.3, 0.2, undefined, undefined];
  assert.deepEqual(read("0.3,0.2,0.48,0.02", open).own, [undefined, undefined, 0.48, 0.02]);
  assert.deepEqual(read("0.588,0.392,0,0.02", open).own, [undefined, undefined, 0, 0.02]);
  assert.match(read("0.588,0.392,0,0.02", open).notes[0], /scaled to add up to 1\. That was read as no view\. If it is a view of your own, write it with three decimals, the last one not a 0, and more than 1% away from that\.$/); // no set to trade without the third
  assert.deepEqual(read("0.528,0.352,0.1,0.02", open).own, [undefined, undefined, 0.1, 0.02]);
  // one pool alone: what the other numbers leave for it is the number itself, and no price that was scaled
  const alone: N[] = [0.5667, undefined, undefined, undefined];
  assert.deepEqual(read("0.9,0.05,0.03,0.02", alone), { own: [0.9, 0.05, 0.03, 0.02], notes: [] });
  assert.deepEqual(read("0.5667,0.4,0.0133,0.02", alone).own, [undefined, 0.4, 0.0133, 0.02]); // the price is still no view
  near(read("0.9,0.05,0.03,0.02", [0.24, undefined, undefined, undefined], { parentValue: 0.4 }).own[0], 0.36);
  assert.throws(() => readShares("0=0.3", THREE, [0.3]), /as many prices as outcomes/);
});

test("where only one outcome has a pool, a full list still says something about it", () => {
  // what the others leave is exactly its number then, whatever it is, so "its price, scaled to what the others leave" would fit every list there is
  const YES_NO = ["Yes", "No", "Invalid result"], one: N[] = [0.5133, undefined, undefined], read = (typed: string) => readShares(typed, YES_NO, one);
  for (const typed of ["0.9601,0.0199,0.02", "0=0.9601,1=0.0199,invalid=0.02"]) assert.deepEqual(read(typed), { own: [0.9601, 0.0199, 0.02], notes: [] }, typed);
  near(worthOf({ prices: one, weight: 1, ...read("0.9,0.08,0.02") }, bet("direct", 0, one))!.expected, 0.9);
  near(worthOf({ prices: one, weight: 1, ...read("0.2,0.78,0.02") }, bet("fade", 0, one))!.expected, 0.78);
  // the price itself is none, with whatever for the others, and neither is the price of this one alone scaled to 1
  for (const typed of ["0.5133,0.4667,0.02", "0.51,0.47,0.02", "0=0.5133", "1,0,0", "0.98,0,0.02", "0=1", "0=0.98,invalid=0.02"]) assert.equal(read(typed).own[0], undefined, typed);
  // as good as sure is still a view: that price scaled to 1 is 1 to the last digit, and not 0.99
  for (const typed of ["0.99,0.005,0.005", "0=0.995", "0=0.99,1=0.01", "0=0.98"]) assert.deepEqual([read(typed).own[0], read(typed).notes], [Number(/0\.9\d+/.exec(typed)![0]), []], typed);
  // and with a pool for Invalid, too
  assert.deepEqual(readShares("0.96,0.02,0.02", YES_NO, [0.5, undefined, 0.02]).own, [0.96, 0.02, 0.02]);
  assert.equal(readShares("0=0.9615,invalid=0.0385", YES_NO, [0.5, undefined, 0.02]).own[0], undefined);
});

test("a number that only repeats a price is no reason for a bet, and still the agent's word", () => {
  // Pools at 0.30 / 0.20 / 0.50, "the first pays 0.01, the second 0.20". Read as nothing said, the second would get its part of what the first loses,
  // 0.99 x 0.20 / 0.70 = 0.283, and a set minus the others costs 0.20. The agent has said that it is worth 0.20.
  const prices: N[] = [0.3, 0.2, 0.5, undefined], said = readShares("0=0.01,1=0.2", THREE, prices), view: View = { prices, weight: 1, ...said };
  assert.deepEqual(said, { own: [0.01, undefined, undefined, undefined], literal: { own: [0.01, 0.2, undefined, undefined] }, notes: ["For outcome 1 you gave the pool's price. That was read as no view."] });
  near(worthOf(view, bet("split", 1, prices))!.own, 0.2);
  near(worthOf(view, bet("fade", 0, prices))!.own, 0.99); // the first is still too dear, and
  near(worthOf(view, bet("split", 2, prices))!.own, 1 - 0.01 - (0.99 * 0.2) / 0.7); // the third is what the rest goes to
  const rnd = dice(23);
  let good = 0, repeated = 0;
  for (let k = 0; k < 4000; k++) {
    const n = 2 + Math.floor(rnd() * 6), parentValue = rnd() < 0.4 ? 0.02 + 0.98 * rnd() : undefined, level = parentValue === undefined ? [0.5, 0.9, 1, 1, 1.1][Math.floor(rnd() * 5)] : 0.05 + 0.9 * rnd();
    const pools: N[] = [...parts(rnd, n).map((x, i) => (i > 1 && rnd() < 0.15 ? undefined : Math.min(0.999, x * level))), undefined], names = pools.map((_, i) => (i === n ? "Invalid result" : "n" + i));
    // every outcome gets a number of its own, its price, its price scaled to 1, or nothing
    const typed = parts(rnd, n).flatMap((x, i) => { const by = Math.floor(rnd() * 4), y = by === 0 ? x : pools[i] === undefined ? undefined : by === 1 ? pools[i] : by === 2 ? pools[i]! / add(pools) : undefined; return y === undefined ? [] : [i + "=" + y.toFixed(4)]; }).join(",");
    let view: View;
    try {
      view = { prices: pools, weight: 1, ...readShares(typed, names, pools, { parentValue }) };
    } catch {
      continue; // nothing typed, or more than 1 in all
    }
    if (view.literal) repeated++;
    // the agent's words made into a full list: what they leave goes to the others as the pools have them, and to those without a pool what the pools leave
    const whole = parentValue ?? 1, raw = readNumbers(typed, names).numbers, by = whole / (raw.slice(0, n).every((x) => x !== undefined) ? Math.max(1, add(raw)) : 1), words = raw.map((x) => (x === undefined ? undefined : x * by));
    const open = pools.flatMap((p, i) => (i < n && p === undefined && words[i] === undefined ? [i] : [])), gap = parentValue === undefined && open.length ? Math.max(0, 1 - add(pools) - add(words.filter((_, i) => pools[i] === undefined))) : 0;
    const weights = pools.map((p, i) => (words[i] !== undefined ? 0 : p ?? (open.includes(i) ? gap / open.length : 0))), left = whole - add(words), full = words.map((x, i) => x ?? (add(weights) > 0 ? (left * weights[i]!) / add(weights) : 0));
    for (const b of allBets(pools, view)) {
      const w = worthOf(view, b);
      if (!w || !(w.expected > w.atPrices + 1e-9)) continue;
      const meant = b.route === "direct" ? full[b.outcome] : 1 - add(b.sells.map((i) => full[i]));
      holds(w.own <= meant + 1e-9, () => ({ pools, parentValue, typed, view, b, w, meant }));
      if (w.expected - w.atPrices > 0.05) good++;
    }
  }
  assert.ok(good > 1500 && repeated > 1000, good + " bets, " + repeated + " views with a price in them");
});

test("everything unclear is refused in one sentence that shows the right form", () => {
  refuses("", THREE, /write one for each of the 4 outcomes/);
  refuses("0.5,0.5", THREE, /has 4 outcomes with Invalid as the last, and you gave 2 numbers/);
  refuses("50%,30%,18%,2%", THREE, /"50%" is a percentage: write it as a part of 1, 0\.5/);
  refuses("0=0.5%", THREE, /write it as a part of 1, 0\.005/);
  refuses("92,3,3,2", THREE, /92 is more than 1: write a part of 1, so 92% is 0\.92/);
  refuses("0=1.5", THREE, /1\.5 is more than 1/);
  refuses("0=-0.1", THREE, /"-0\.1" is not a number from 0 to 1/);
  refuses("0=NaN", THREE, /"NaN" is not a number/);
  refuses("0=0x1", THREE, /"0x1" is not a number/);
  refuses("0=", THREE, /A number is missing/);
  refuses("=0.5", THREE, /has no outcome in front of it/);
  refuses("0.5,,0.3,0.2", THREE, /A number is missing/);
  refuses("0=0.5,", THREE, /a comma too many/);
  refuses("0=0,5", THREE, /"5" has no number of its own/); // a decimal comma
  refuses("0.5,1=0.3", THREE, /"0\.5" has no number of its own/);
  refuses("purple=0.5", THREE, /no outcome called "purple": use its full name or its number/);
  refuses("green=0.5", THREE, /no outcome called "green"/); // half a name is not a name
  refuses("4=0.5", THREE, /no outcome number 4: its outcomes are number 0 to 3, and 3 is Invalid/);
  refuses("#9=0.5", THREE, /no outcome number 9/);
  refuses("0=0.5,red=0.4", THREE, /Outcome 0 \(Red\) was given twice/);
  refuses("rest=0.1,rest=0.2", THREE, /"rest" was given twice/);
  refuses("0=0.6,1=0.6", THREE, /add up to 1\.2, and all outcomes together pay 1/);
  refuses("0=0.5,rest=0.4", THREE, /add up to 1\.3 \(rest=0\.4 counts for each outcome that you did not name\)/);
  refuses("0.5,0.2,0.1,0.02", THREE, /add up to 0\.82 with Invalid as the last/);
  refuses("0=0.3,1=0.3,2=0.1", THREE, /so Invalid would get the other 0\.3: make them add up to 1, or write invalid=0\.3 if you mean it/);
});

test("a name that is also a number is only taken when it can mean one thing", () => {
  const digits = ["2", "3", "4+", "Invalid result"];
  refuses("3=0.5", digits, /"3" is not clear: write #1 for the outcome called "3"/); // or outcome number 3, which is Invalid
  refuses("0=0.5", digits, /"0" is not clear: write #0 for outcome number 0/);
  assert.deepEqual(says("#1=0.5,4+=0.2", digits), [undefined, 0.5, 0.2, undefined]);
  assert.deepEqual(says("2027=0.5", ["2026", "2027", "Invalid result"]), [undefined, 0.5, undefined]); // there is no outcome number 2027
  assert.deepEqual(says("1=0.5", ["0", "1", "2", "Invalid result"]), [undefined, 0.5, undefined, undefined]); // number and name are the same outcome
  assert.deepEqual(says("1,000=0.5", ["1,000", "2,000", "Invalid result"]), [0.5, undefined, undefined]);
});

test("a plain number is refused where another outcome is counted by it: names start at 1, outcome numbers at 0", () => {
  const projects = ["Project 1", "Project 2", "Project 3", "Invalid result"];
  refuses("1=0.5", projects, /^"1" is not clear, because an outcome of this market is called "Project 1": write #0 for it, or #1 for outcome number 1\.$/);
  // a stranger wrote the name: whatever stands in it stays inside our quotes
  refuses("1=0.5", ['1) Red" and "Blue', "Blue", "Invalid result"], /^"1" is not clear, because an outcome of this market is called "1\) Red' and 'Blue": write #0 for it, or #1 for outcome number 1\.$/);
  refuses("0=0.1,3=0.5", projects, /called "Project 3": write #2 for it, or #3 for outcome number 3\.$/); // number 3 is Invalid
  assert.deepEqual(says("0=0.5,#1=0.2,Project 3=0.3", projects), [0.5, 0.2, 0.3, undefined]);
  const counted = ["1. somebody", "2) Somebody else", "Team #3", "Round 04", "Invalid result"];
  refuses("1=0.5", counted, /called "1\. somebody": write #0 for it/);
  refuses("2=0.5", counted, /called "2\) Somebody else": write #1 for it/);
  refuses("3=0.5", counted, /called "Team #3": write #2 for it/);
  refuses("4=0.5", counted, /called "Round 04": write #3 for it/);
  // not refused: number and name mean the same outcome, or the digits are only a part of a longer number or word
  assert.deepEqual(says("1=0.5", ["Option 0", "Option 1", "Invalid result"]), [undefined, 0.5, undefined]);
  assert.deepEqual(says("1=0.5", ["Over 0.1", "Q1", "1,000 or more", "Invalid result"]), [undefined, 0.5, undefined, undefined]);
});

test("an outcome that is called #1 itself is never taken for its neighbour", () => {
  // ranks: "#1" is the name of outcome number 0, and read as a number it is the outcome called "#2"
  const ranks = ["#1", "#2", "#3 or worse", "Invalid result"];
  refuses("#1=0.5", ranks, /^An outcome of this market is called "#1" itself: write 0 for it, or 1 for outcome number 1\.$/);
  refuses("0=0.2,# 2=0.5", ranks, /called "#2" itself: write 1 for it, or 2 for outcome number 2\./);
  assert.deepEqual(says("0=0.5,1=0.2", ranks), [0.5, 0.2, undefined, undefined]);
  assert.deepEqual(says("#0=0.5,#3 or worse=0.2", ranks), [0.5, undefined, 0.2, undefined]);
  assert.deepEqual(says("#1=0.5", ["#0", "#1", "Invalid result"]), [undefined, 0.5, undefined]); // number and name are the same outcome
  refuses("#9=0.5", ["#9", "Other", "Invalid result"], /called "#9" itself: write 0 for it\.$/); // there is no outcome number 9
});

test("names that are used twice, or that are words of this syntax, need the number", () => {
  refuses("same=0.5", ["Same", "same", "same", "Invalid result"], /More than one outcome is called "same": use the number, #1 or #2/);
  assert.deepEqual(says("Same=0.5", ["Same", "same", "Invalid result"]), [0.5, undefined, undefined]); // the exact spelling is one of them
  refuses("invalid=0.5", ["Invalid", "Other", "Invalid result"], /called "invalid" itself: write #0 for it, or #2 for the last one, which is Invalid/);
  refuses("rest=0.5", ["Rest", "Other", "Invalid result"], /called "rest" itself: write #0 for it, and give the others one by one/);
});

test("numbers for the whole path may add up to less than 1, not to more", () => {
  assert.deepEqual(says("0.2,0.192,0,0.008", THREE, { absolute: true }), [0.2, 0.192, 0, 0.008]);
  refuses("0.6,0.5,0,0", THREE, /pay less than 1, because the path may not come true/, { absolute: true });
  refuses("0.6,0.38,0,0.02", THREE, /add up to 1, which says that the path to this market is as good as certain: .* give the chance of the path with --parent-value, or 1 if it has come true already/, { absolute: true });
  refuses("0=0.6,rest=0.2", THREE, /which says that the path to this market is as good as certain/, { absolute: true });
  // 0.392 / 0.588 are 0.40 / 0.60 with 2% left for Invalid: chances once the path has come true, and at pools of 0.16 / 0.24 the trade of a lifetime
  refuses("0=0.392,1=0.588,2=0", THREE, /add up to 0\.98, which says/, { absolute: true });
});

test("numbers that are true once the path has come true are multiplied by what the path is worth", () => {
  // pools against the root collateral, 0.16 and 0.24: together they say 0.40 for the path
  const names = ["Yes", "No", "Invalid result"], prices: N[] = [0.16, 0.24, undefined], read = (typed: string, parentValue = 0.4) => readShares(typed, names, prices, { parentValue });
  const all = (a: readonly N[], b: readonly N[]) => (assert.equal(a.length, b.length), a.forEach((x, i) => (b[i] === undefined ? assert.equal(x, undefined, "place " + i) : near(x, b[i]!))));
  const full = read("0.6,0.38,0.02");
  all(full.own, [0.24, 0.152, 0.008]);
  assert.equal(full.wholePath, true);
  assert.deepEqual(full.notes, []);
  // one number: the other outcome has what is left of 0.40, and stays without a view
  const one = read("0=0.6");
  all(one.own, [0.24, undefined, undefined]);
  all(one.follows!, [undefined, 0.16, undefined]);
  // 0.16 / 0.40 and 0.24 / 0.40 are the prices again; what is said about the path is said next to what the pools say
  assert.deepEqual(read("0.4,0.6,0").notes, ["For outcomes 0, 1 you gave only what the pools say. That was read as no view. If your view is on the path itself, use --absolute, with numbers that hold its chance."]);
  // the price as it stands holds the path already: 0.16 x 0.40 = 0.064 would be a strong view against it
  assert.deepEqual(read("0=0.16").own, [undefined, undefined, undefined]);
  assert.match(read("0=0.16").notes[0], /^For outcome 0 you gave only what the pools say\. That was read as no view\./);
  assert.deepEqual(read("0=0.32", 0.5).own, [undefined, undefined, undefined]); // 0.32 x 0.50 is the price
  const half = read("0.392,0.588,0.02", 0.5);
  all(half.own, [undefined, undefined, 0.01]);
  assert.equal(half.notes[1], "For the path to this market you say 0.5, and its pools together say 0.4: unless you know better, give 0.4.");
  assert.deepEqual(readShares("0=0.6", THREE, [0.16, 0.24, undefined, undefined], { parentValue: 0.9 }).notes, []); // with an outcome without a pool they do not say
  assert.deepEqual(readShares("0=0.7", names, [0.62, 0.45, undefined], { parentValue: 1 }).notes, []); // 1.07 together says 1, and not more
  // absolute numbers hold the path already. 0.40 is the first price scaled to 1: right once the path has come true, and not what was asked for
  const absolute = (typed: string) => readShares(typed, names, prices, { absolute: true });
  assert.deepEqual(absolute("0=0.16,1=0.2"), { own: [undefined, 0.2, undefined], literal: { own: [0.16, 0.2, undefined] }, wholePath: true, notes: ["For outcome 0 you gave the pool's price. That was read as no view."] });
  assert.deepEqual(absolute("0=0.3,1=0.25").notes, ["With these numbers the path to this market pays at least 0.55, and its pools together say 0.4: if they are true only once the path has come true, leave out --absolute and give --parent-value."]);
  // 0.40 / 0.35 with 3% left for Invalid, two of three outcomes: still the chances once the path has come true
  assert.deepEqual(readShares("0=0.388,1=0.3395", THREE, [0.16, 0.14, 0.1, undefined], { absolute: true }).notes, ["For outcomes 0, 1 you gave the pool's price, scaled to add up to 1. That was read as no view. If it is true only once the path has come true, multiply it by the chance of that. If it is a view of your own, write it with three decimals, the last one not a 0, and more than 1% away from that."]);
  assert.deepEqual(absolute("0=0.4"), { own: [undefined, undefined, undefined], wholePath: true, notes: ["For outcome 0 you gave the pool's price, scaled to add up to 1. That was read as no view. If it is true only once the path has come true, multiply it by the chance of that. If it is a view of your own, write it with three decimals, the last one not a 0, and more than 1% away from that."] });
  // An honest 0.15 can be it by accident: 0.059 where all prices together say 0.39. Written as the note says, it is a view.
  const by = (typed: string) => readShares(typed, THREE, [0.059, 0.2, 0.131, undefined], { absolute: true });
  assert.deepEqual([by("0=0.15").own[0], by("0=0.150").own[0], by("0=0.149").own[0], by("0=0.153").own[0]], [undefined, undefined, 0.149, 0.153]);
  refuses("0=0.5", THREE, /--absolute or --parent-value, not both/, { absolute: true, parentValue: 0.4 });
  for (const parentValue of [0, -0.1, 1.2, 40, NaN]) refuses("0=0.5", THREE, /more than 0 and at most 1, such as 0\.4/, { parentValue });
});

test("the usual 0.02 for Invalid is no reason to bet against a path that is almost certain", () => {
  // pools at 0.388 / 0.582, 0.97 for the path, and the agent agrees with that. All that is not this market costs 0.03, and with Invalid's 0.0194 it looked like 0.0494.
  const names = ["Yes", "No", "Invalid result"], prices: N[] = [0.388, 0.582, undefined], against = betOf("split", 2, prices)!, view: View = { prices, weight: 1, ...readShares("0.3,0.68,0.02", names, prices, { parentValue: 0.97 }) };
  near(costAtPrices(prices, against), 0.03);
  near(worthOf(view, against)!.own, 0.03);
  near(worthOf(view, bet("fade", 0, prices))!.own, 1 - 0.291 - 0.0194); // a real view is still one
  // whoever leaves the 2% out has said them all the same
  const silent = readShares("0=0.392,1=0.588", names, prices, { parentValue: 0.97 });
  assert.deepEqual(silent.own.slice(0, 2), [undefined, undefined]);
  near(silent.own[2], 0.0194);
  near(worthOf({ prices, weight: 1, ...silent }, against)!.own, 0.03);
  near(readShares("0=0.3,1=0.68", names, prices, { parentValue: 0.97 }).own[2], 0.0194);
});

test("a value for the path also says what the outcomes without a number are worth: no bet looks better than the agent's own words make it", () => {
  // Pools at 0.10 / 0.10 / 0.20, 0.90 for the path, "the first pays nothing": the other two share 0.90. A set minus the first two costs 0.80 and is worth 0.70.
  const prices: N[] = [0.1, 0.1, 0.2, undefined], said = readShares("0=0", THREE, prices, { parentValue: 0.9 }), view: View = { prices, weight: 1, ...said };
  near(said.follows![1], 0.3);
  near(said.follows![2], 0.6);
  near(worthOf(view, bet("split", 2, prices))!.atPrices, 0.8);
  near(worthOf(view, bet("split", 2, prices))!.own, 0.7);
  near(worthOf(view, bet("fade", 0, prices))!.own, 1); // what was said is still a view
  const rnd = dice(21);
  let good = 0;
  for (let k = 0; k < 3000; k++) {
    const n = 2 + Math.floor(rnd() * 6), level = 0.05 + 0.9 * rnd(), pools: N[] = [...parts(rnd, n).map((x) => x * level), rnd() < 0.8 ? undefined : 0.02], parentValue = 0.02 + 0.98 * rnd();
    const typed = parts(rnd, n).flatMap((x, i) => (rnd() < 0.5 ? [i + "=" + x.toFixed(4)] : [])).join(",");
    if (!typed) continue;
    const { own, follows, wholePath } = readShares(typed, pools.map((_, i) => (i === n ? "Invalid result" : "n" + i)), pools, { parentValue }), full = own.map((x, i) => x ?? follows![i] ?? 0);
    if (own.slice(0, n).every((x) => x !== undefined) || own.every((x) => x === undefined)) continue;
    near(add(full), parentValue, 1e-9);
    for (const b of allBets(pools, { wholePath })) {
      const w = worthOf({ prices: pools, own, follows, wholePath, weight: 1 }, b);
      if (!w) continue;
      const words = b.route === "direct" ? full[b.outcome] : 1 - add(b.sells.map((i) => full[i]));
      holds(w.own <= (b.route === "direct" && own[b.outcome] === undefined ? w.atPrices : words) + 1e-9, () => ({ pools, parentValue, typed, b, w, words }));
      if (w.expected - w.atPrices > 0.05) good++;
    }
  }
  assert.ok(good > 5000, "only " + good);
});

test("whoever types prices for a market on a path is shown no bet, whatever is said about the path", () => {
  const rnd = dice(22), live = LIVE.filter((m) => m.wholePath).map((m) => m.prices);
  assert.equal(live.length, 8);
  const made = Array.from({ length: 400 }, () => {
    const level = 0.03 + 0.95 * rnd();
    return [...parts(rnd, 2 + Math.floor(rnd() ** 3 * 40)).map((x) => x * level), undefined] as N[];
  });
  let asked = 0;
  for (const prices of [...live, ...made]) {
    const last = prices.length - 1, total = add(prices), real = prices.slice(0, last) as number[], top = real.indexOf(Math.max(...real)), digits = 2 + Math.floor(rnd() * 3), say = (x: number) => String(Number(x.toFixed(digits)));
    const names = prices.map((_, i) => (i === last ? "Invalid result" : "n" + i)), pairs = (slots: number[], by: number) => slots.map((i) => i + "=" + say(by * real[i])).join(","), all = real.map((_, i) => i);
    const scaled = [[...real.map((x) => say(x / total)), "0"].join(","), [...real.map((x) => say((0.98 * x) / total)), "0.02"].join(","), pairs(all, 1 / total), pairs(all.slice(0, 2), 1 / total), pairs([top], 1 / total)];
    const less = 0.95 + 0.05 * rnd(), ways: Array<[string, OnPath]> = [pairs(all, 1), pairs([top], 1), pairs([top], 1 / total), pairs(all, less), pairs(all.slice(-2), less / total)].map((typed) => [typed, { absolute: true }]);
    for (const parentValue of [Number(total.toFixed(digits)) || total, 0.02 + 0.98 * rnd(), 1]) for (const typed of [...scaled, pairs(all, 1), pairs([top], 1), pairs(all, less), pairs(all, less / total), pairs(all.slice(0, 2), less / total), ...(parentValue >= real[top] ? [pairs([top], 1 / parentValue)] : [])]) ways.push([typed, { parentValue }]);
    for (const [typed, path] of ways) {
      let said;
      try {
        said = readShares(typed, names, prices, path);
      } catch {
        continue; // refused: rounded numbers that do not add up to 1
      }
      for (const b of allBets(prices, said)) {
        const w = worthOf({ prices, weight: 1, ...said }, b);
        if (!w) continue;
        asked++;
        holds(w.expected - w.atPrices < Math.min(0.05, Math.max(w.atPrices / 2, 0.005)), () => ({ prices, typed, path, said, b, w }));
      }
    }
  }
  assert.ok(asked > 20_000, "only " + asked);
});

test("a part of 1, alone", () => {
  assert.equal(readPart(" 0.92 "), 0.92);
  assert.equal(readPart("1"), 1);
  assert.throws(() => readPart("Infinity"), /not a number/);
  assert.throws(() => readPart("1e3"), /1e3 is more than 1: write a part of 1\.$/);
});
