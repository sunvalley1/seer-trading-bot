import assert from "node:assert/strict";
import test from "node:test";
import { chancesFor, chancesFromPrices, findNone, howMany, ownPayouts, payouts, readChances, readScenarios, type Ticks } from "../src/multi-select.js";
import { allBets, betOf, costAtPrices, ownWorth, worthOf, type View } from "../src/view.js";

type N = number | undefined;
const near = (a: number | undefined, b: number, within = 1e-12) => assert.ok(a !== undefined && Math.abs(a - b) <= within, a + " is not " + b);
const all = (a: readonly N[], b: readonly N[], within = 1e-12) => {
  assert.equal(a.length, b.length);
  a.forEach((x, i) => (b[i] === undefined ? assert.equal(x, undefined, "place " + i) : near(x, b[i]!, within)));
};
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
const NO_POOLS = (n: number): N[] => Array<N>(n).fill(undefined);
const ticks = (chances: N[], more: Partial<Ticks> = {}): Ticks => ({ scenarios: [{ weight: 1, chances }], notes: [], ...more });

/** the payout rule itself, over every way the boxes can be ticked */
function everyWorld(p: number[]): { boxes: number[]; nothing: number } {
  const boxes = p.map(() => 0);
  let nothing = 0;
  for (let world = 0; world < 1 << p.length; world++) {
    const ticked = p.map((_, i) => ((world >> i) & 1) === 1), chance = p.reduce((c, q, i) => c * (ticked[i] ? q : 1 - q), 1), k = ticked.filter(Boolean).length;
    if (!k) nothing += chance;
    ticked.forEach((t, i) => t && (boxes[i] += chance / k));
  }
  return { boxes, nothing };
}

test("by hand: two boxes at 0.5 and 0.2", () => {
  // the first pays 1 when it is alone (0.8) and 1/2 when both are ticked (0.2): 0.5 x 0.9. The second: 0.2 x (0.5 + 0.5 / 2)
  const { boxes, nothing } = payouts([0.5, 0.2]);
  all(boxes, [0.45, 0.15]);
  near(nothing, 0.5 * 0.8);
  all(howMany([0.5, 0.2]), [0.4, 0.5, 0.1]);
});

test("the payouts are those of the rule itself, over every way the boxes can be ticked", () => {
  const rnd = dice(1);
  for (let k = 0; k < 150; k++) {
    const p = Array.from({ length: 1 + Math.floor(rnd() * 9) }, () => (rnd() < 0.1 ? Math.round(rnd()) : rnd() ** 2)), a = payouts(p), b = everyWorld(p);
    all(a.boxes, b.boxes);
    near(a.nothing, b.nothing);
    near(add(a.boxes) + a.nothing, 1);
  }
});

test("the vectors of the research report", () => {
  const v = (chances: N[], more: Partial<Ticks> = {}) => ownPayouts(ticks(chances, more), NO_POOLS(chances.length)).own;
  // three boxes, then "none", then Invalid
  all(v([0.1, 0.2, 0.3, undefined, undefined], { none: 3, invalid: 0 }), [0.077, 0.162, 0.257, 0.504, 0]);
  all(v([0.1, 0.2, 0.3, undefined, undefined], { none: 3, invalid: 0.05 }), [0.07315, 0.1539, 0.24415, 0.4788, 0.05]);
  // without a "none" box nothing ticked is paid to Invalid, on top of its own 5%: 0.05 + 0.95 x 0.504
  all(v([0.1, 0.2, 0.3, undefined], { none: 3, invalid: 0.05 }), [0.07315, 0.1539, 0.24415, 0.5288]);
  // exactly two of four win
  all(v([0.9, 0.6, 0.4, 0.1, undefined], { count: 2, invalid: 0.03 }), [0.4365, 0.291, 0.194, 0.0485, 0.03]);
  // two scenarios: in the bad one everything goes together
  const two = { scenarios: [{ weight: 0.9, chances: [0.05, 0.1, 0.2, undefined, undefined] }, { weight: 0.1, chances: [0.55, 1, 0.9, undefined, undefined] }], none: 3, invalid: 0.02, notes: [] };
  all(ownPayouts(two, NO_POOLS(5)).own, [0.056644, 0.120589, 0.199479, 0.603288, 0.02], 1e-6);
  all(chancesFor([0.077, 0.162, 0.257])!, [0.1, 0.2, 0.3], 1e-7);
});

test("from chances to payouts and back", () => {
  const rnd = dice(2);
  for (let k = 0; k < 60; k++) {
    const p = Array.from({ length: 1 + Math.floor(rnd() * 34) }, () => rnd() ** 4 * 0.9), { boxes, nothing } = payouts(p);
    if (nothing > 0.0011) all(chancesFor(boxes)!, p, 1e-6);
    else assert.equal(nothing < 0.0009 ? chancesFor(boxes) : undefined, undefined); // it would hang on the last digit of the prices
  }
  assert.equal(chancesFor([0.6, 0.4]), undefined); // no room for "nothing ticked": no answer
  assert.equal(chancesFor([0.9, 0.9]), undefined);
});

test("what the pools say about each box, for a table", () => {
  // two boxes at 0.45 and 0.15 with "none" at 0.40 are 50% and 20%, also when all prices are 10% too high
  for (const level of [1, 1.1]) all(chancesFromPrices([0.45 * level, 0.15 * level, 0.4 * level, undefined], { none: 2 })!, [0.5, 0.2, undefined, undefined], 1e-7);
  // exactly one of three wins: 0.60 / 0.25 / 0.10 are 63 / 26 / 11%, not the 88 / 48 / 22% of independent boxes
  all(chancesFromPrices([0.6, 0.25, 0.1, undefined], { count: 1 })!, [0.6 / 0.95, 0.25 / 0.95, 0.1 / 0.95, undefined]);
  assert.equal(chancesFromPrices([0.4703, 0.3106, 0.55, undefined]), undefined); // no "none" box and no room left: it cannot be told
  all(chancesFromPrices([0.45, undefined, 0.55, undefined], { none: 2 })!, [0.45, undefined, undefined, undefined], 1e-7);
});

test("an agent that says about the boxes what the pools say has no edge, at any weight", () => {
  const rnd = dice(3);
  for (let k = 0; k < 100; k++) {
    const p = Array.from({ length: 2 + Math.floor(rnd() * 5) }, () => rnd() ** 2 * 0.9), worth = payouts(p), prices: N[] = [...worth.boxes, worth.nothing, undefined], none = p.length;
    for (const own of [ownPayouts(ticks([...p, undefined, undefined], { none }), prices), ownPayouts(ticks([p[0], ...p.slice(1).map(() => undefined), undefined, undefined], { none }), prices), { own: prices.map(() => undefined) }])
      for (const b of allBets(prices)) {
        const w = worthOf({ prices, weight: rnd(), ...own }, b);
        if (w) holds(w.expected - w.atPrices < 1e-7, () => ({ p, b, w }));
      }
  }
});

test("agent and pools agree on \"none\" and differ in the boxes: no edge on \"none\"", () => {
  // mixed box by box this showed 7 points at weight 0.5
  const p = payouts([...Array<number>(11).fill(0.0288), ...Array<number>(22).fill(0.0006)]), prices: N[] = [...p.boxes, p.nothing, undefined];
  const own = ownPayouts(ticks([...Array<number>(33).fill(0.01), undefined, undefined], { none: 33 }), prices);
  const w = worthOf({ prices, weight: 0.5, ...own }, betOf("direct", 33, prices)!)!;
  assert.ok(Math.abs(w.expected - w.atPrices) < 0.002, w.expected + " against " + w.atPrices);
});

test("a box nobody spoke about stays without a view, and the others are still worth what follows from the pools", () => {
  // boxes at 50% and 20% by the pools; the agent says 80% for the first and nothing about the second
  const prices: N[] = [0.45, 0.15, 0.4, undefined], t = ownPayouts(ticks([0.8, undefined, undefined, undefined], { none: 2, invalid: 0 }), prices);
  all(t.own, [0.8 * 0.9, undefined, undefined, 0], 1e-8); // the second box is still ticked in 20%: 0.8 x (0.8 + 0.2 / 2)
  all(t.follows!, [undefined, 0.2 * (0.2 + 0.8 / 2), 0.2 * 0.8, undefined], 1e-8);
  const view: View = { prices, weight: 1, ...t };
  near(worthOf(view, betOf("direct", 0, prices)!)!.own, 0.72, 1e-8);
  assert.equal(worthOf(view, betOf("direct", 1, prices)!)!.own, 0.15); // the price: no view, no trade
  near(worthOf(view, betOf("fade", 2, prices)!)!.own, 0.72, 1e-8); // "none" can be at most what is left: the bet is worth at least the first box
});

test("chances for some boxes: no bet is ever valued above what the full model says", () => {
  const rnd = dice(4);
  let bets = 0;
  for (let k = 0; k < 1000; k++) {
    const n = 2 + Math.floor(rnd() * 6), market = payouts(Array.from({ length: n }, () => rnd() ** 2 * 0.9)), path = rnd() < 0.4 ? 0.05 + 0.95 * rnd() : undefined, level = (0.8 + rnd() * 0.5) * (path ?? 1);
    const prices: N[] = [...market.boxes.map((x) => Math.min(0.999, x * level)), Math.min(0.999, market.nothing * level), undefined], none = n;
    const parentValue = path === undefined ? undefined : Math.min(1, path * (0.5 + 1.5 * rnd())); // the agent's view on the path is not the pools'
    const chances: N[] = [...Array.from({ length: n }, () => (rnd() < 0.5 ? rnd() ** 2 : undefined)), undefined, undefined];
    // with nothing left for "none" the pools do not say how likely a box is, and the chances are refused
    if (chances.every((x) => x === undefined) || market.nothing < 0.002) continue;
    const t = ownPayouts(ticks(chances, { none, invalid: 0.02 }), prices, parentValue), full = t.own.map((x, i) => x ?? t.follows?.[i] ?? 0);
    if (t.own.every((x) => x === undefined)) continue; // the only number happens to be the price
    near(add(full), parentValue ?? 1, 1e-9);
    for (const b of allBets(prices, t)) {
      if (b.route === "direct") continue;
      const says = 1 - add(b.sells.map((i) => full[i])), built = ownWorth({ prices, weight: 1, ...t }, b)!; // what is kept, with all that is beside the path
      holds(built <= says + 1e-9, () => ({ chances, prices, b, says, built }));
      if (costAtPrices(prices, b)! > 0) bets++;
    }
  }
  assert.ok(bets > 4000, "only " + bets);
});

test("when nothing ticked would go to Invalid unseen, somebody has to say what is meant", () => {
  const p = [0.1, 0.2, 0.3, undefined];
  assert.throws(() => ownPayouts(ticks(p), NO_POOLS(4)), /nothing at all is ticked in 50\.4% of all cases, and then Invalid is paid: name the outcome that means "none of these" \(--none <number>\), or say --none invalid/);
  near(ownPayouts(ticks(p, { none: 3 }), NO_POOLS(4)).own[3], 0.504);
  near(ownPayouts(ticks([0.95, 0.7, undefined]), NO_POOLS(3)).own[2], 0.015); // 0.05 x 0.3: small enough to go through
  // "No" at 0.90 is this market's "none of these", and nobody said so: 0.1 x 0.95 is left for "nothing ticked"
  assert.throws(() => ownPayouts(ticks([0.05, 0.9, undefined]), NO_POOLS(3)), /in 9\.5% of all cases/);
  const { boxes } = payouts([0.05, 0.9]);
  near(boxes[1], 0.8775);
});

test("a box for \"none of these\" that nobody named never makes a bet on its own", () => {
  // the agent agrees with the pools, reads "No" as one winner among the others and types its number too; whatever comes through is not enough for a trade
  const rnd = dice(8);
  let through = 0;
  for (let k = 0; k < 6000; k++) {
    const n = 1 + Math.floor(rnd() * 5), sure = 1 - 0.1 * rnd() ** 2, g = Array.from({ length: n }, () => -Math.log(1 - rnd())), prices: N[] = [...g.map((x) => ((1 - sure) * x) / add(g)), sure, undefined];
    let own;
    try {
      own = ownPayouts(ticks(prices), prices.map((p) => (p === undefined ? undefined : p * 0.98))); // two percent lower, or it would be the prices themselves
    } catch {
      continue;
    }
    through++;
    for (const b of allBets(prices)) {
      const w = worthOf({ prices, weight: 1, ...own }, b);
      if (w) holds(w.expected - w.atPrices < Math.min(0.05, Math.max(w.atPrices / 2, 0.005)), () => ({ prices, own, b, w }));
    }
  }
  assert.ok(through > 800, "only " + through);
});

test("how often the unnamed boxes are ticked has to come from somewhere", () => {
  refuses(() => ownPayouts(ticks([0.9, undefined, undefined, undefined], { none: 2 }), [0.5, undefined, 0.4, undefined]), /^No pool says how likely outcome 1 is, and what the others pay depends on it: give it a chance, 1=<part of 1>\.$/);
  refuses(() => ownPayouts(ticks([undefined, undefined, 0.3, undefined], { none: 3 }), [undefined, undefined, 0.4, undefined]), /^No pool says how likely outcomes 0, 1 are, .* give each of them a chance, 0=<part of 1>\.$/);
  assert.deepEqual(ownPayouts(ticks([undefined, undefined, undefined, undefined], { none: 2 }), [0.5, 0.1, 0.4, undefined]), { own: [undefined, undefined, undefined, undefined], notes: [] });
});

test("without a box for \"none of these\" the pools do not say how likely the other boxes are", () => {
  // At 0.10 / 0.10 / 0.20 the set may be cheap, or nothing may be ticked in 60% of all cases. Read as the second, a set minus the first and the third, for 0.70,
  // counted as 0.79 to an agent that only said "not the first"; shared among the others as the pools do it is worth 0.33.
  const prices: N[] = [0.1, 0.1, 0.2, undefined], names = ["A", "B", "C", "Invalid result"];
  const said = ownPayouts(readChances("0=0.001", names, { none: 3 }), prices), view: View = { prices, weight: 1, ...said };
  assert.match(said.notes[0], /^The pools do not say how likely outcomes 1, 2 are\. They count at the lowest or at the highest chance the price can mean, whichever is worse for the bet\./);
  const without = worthOf(view, betOf("split", 1, prices)!)!.own; // the first and the third sold, B kept
  assert.ok(without > 0.3 && without < 0.34, "" + without);
  // the first alone is sold for 0.10 and will not be paid: next to the lowest chances it is worth the most, 0.001 x (0.9 x 0.8 + (0.1 x 0.8 + 0.9 x 0.2) / 2 + 0.1 x 0.2 / 3)
  near(worthOf(view, betOf("fade", 0, prices)!)!.own, 1 - 0.001 * (0.72 + 0.26 / 2 + 0.02 / 3), 1e-9);
  // to type the prices of the others says the same
  const same = ownPayouts(readChances("0=0.001,1=0.1,2=0.2", names, { none: 3 }), prices);
  for (const b of allBets(prices)) near(worthOf({ prices, weight: 1, ...same }, b)!.own, worthOf(view, b)!.own, 1e-12);
  // the highest chances: 0.25 / 0.25 / 0.5 of the set, so the third is always ticked and the others in 0.634 of all cases (x / 2 - x² / 6 = 0.25)
  near(said.follows![1], (3 - 3 ** 0.5) / 2 * (0.999 / 2 + 0.001 / 3), 1e-4);
  refuses(() => ownPayouts(readChances("0=0.001", names), prices), /^Say which outcome means "none of these" \(--none <number>\), or --none invalid if there is no such outcome: .*\(outcomes 1, 2\)\.$/);
  // B alone 0.999 x 0.4, with one other 0.001 x 0.4 + 0.999 x 0.6, with both 0.001 x 0.6
  const t = ownPayouts(readChances("0=0.001,rest=0.6", names, { none: 3 }), prices);
  near(t.own[1], 0.6 * (0.3996 + 0.5998 / 2 + 0.0006 / 3));
  near(t.own[3], 0.999 * 0.16);
  // 0.5 is the third price scaled to 1, by accident or not: no view, and the note says how to write one
  assert.match(ownPayouts(readChances("0=0.001,rest=0.5", names, { none: 3 }), prices).notes[0], /^For outcome 2 you gave the pool's price, scaled to add up to 1, as the chance, or up to 5% less\. .* has to differ by more than that/);
  // a known number of winners says enough: 0.7 of two winners is 0.35 of a set
  all(ownPayouts(readChances("0=0.7", names, { count: 2 }), prices).own, [0.35, undefined, undefined, undefined]);
});

test("several winners on a path, with pools against the root collateral", () => {
  // boxes at 0.45 / 0.15 and "none" at 0.40 under a path worth 0.40
  const names = ["Red", "Blue", "None", "Invalid result"], prices: N[] = [0.18, 0.06, 0.16, undefined], said = readChances("red=0.8", names, { none: 2, invalid: 0 });
  const t = ownPayouts(said, prices, 0.4);
  all(t.own, [0.4 * 0.72, undefined, undefined, 0], 1e-8);
  all(t.follows!, [undefined, 0.4 * 0.12, 0.4 * 0.16, undefined], 1e-8);
  assert.equal(t.wholePath, true);
  assert.deepEqual(t.notes, []);
  // against the path, for 0.60: Red is sold at its number, and the two nobody spoke about count for their prices, which is more than what follows for them
  near(worthOf({ prices, weight: 1, ...t }, betOf("split", 3, prices)!)!.own, 1 - 0.288 - 0.06 - 0.16, 1e-8);
  // another value for the path says the same about the boxes, and it is shown next to what the pools say
  const half = ownPayouts(said, prices, 0.5);
  all(half.own, [0.5 * 0.72, undefined, undefined, 0], 1e-8);
  assert.deepEqual(half.notes, ["For the path to this market you say 0.5, and its pools together say 0.4: unless you know better, give 0.4."]);
  assert.throws(() => ownPayouts(said, prices, 40), /more than 0 and at most 1/);
  // prices typed back as chances, divided by the path and as they stand, and scaled to 1 next to a wrong value for the path
  for (const [typed, path] of [["0=0.45,1=0.15", 0.4], ["0=0.18,1=0.06", 0.4], ["0=0.18", 0.4], ["0=0.45,1=0.15", 0.5]] as const) all(ownPayouts(readChances(typed, names, { none: 2 }), prices, path).own, [undefined, undefined, undefined, undefined]);
  assert.match(ownPayouts(readChances("0=0.18,1=0.06", names, { none: 2 }), prices, 0.4).notes[0], /^For outcomes 0, 1 you gave the pool's price as the chance, or up to 5% less\./);
  const mixed = ownPayouts(readChances("0=0.8,1=0.06", names, { none: 2, invalid: 0 }), prices, 0.4); // the price as it stands next to a view
  all([mixed.own[0], mixed.own[1]], [0.4 * 0.72, undefined], 1e-8);
  // "none" without a pool: what the prices leave is that box, or that the path fails
  // Blue at most: 0.75 / 0.25 of the set, Red always ticked and Blue in half of all cases, so Red at 0.8 is worth 0.8 x 0.75
  near(ownPayouts(said, [0.18, 0.06, undefined, undefined], 0.4).own[0], 0.4 * 0.6, 1e-6);
  near(ownPayouts(said, [0.45, 0.15, undefined, undefined]).own[0], 0.6, 1e-6);
  // exactly two of four win: 0.9 of two winners is 0.45 of a set, and the other three share the rest of 0.40
  const two = ownPayouts(readChances("0=0.9", ["A", "B", "C", "D", "Invalid result"], { count: 2 }), [0.16, 0.08, 0.08, 0.08, undefined], 0.4);
  all(two.own, [0.18, undefined, undefined, undefined, undefined]);
  all(two.follows!, [undefined, 0.22 / 3, 0.22 / 3, 0.22 / 3, undefined]);
  // the last of them without a pool: the pools leave 0.08, which is that outcome or a path that fails, so the other two are taken to share all 1.1 winners
  all(ownPayouts(readChances("0=0.9", ["A", "B", "C", "D", "Invalid result"], { count: 2 }), [0.16, 0.08, 0.08, undefined, undefined], 0.4).follows!, [undefined, 0.11, 0.11, 0, undefined]);
});

test("a price typed back as a chance is no view, alone and among others", () => {
  // two boxes at 50% each: both are ticked in a quarter of all cases, so 0.375 / 0.375 and 0.25 for "none"
  const prices: N[] = [0.375, 0.375, 0.25, undefined], silent = [undefined, undefined, undefined, undefined];
  const read = (typed: string, at = prices, more = {}) => ownPayouts(readChances(typed, at.map((_, i) => "n" + i), { none: at.length - 2, ...more }), at);
  // taken at its word it says 0.625 x 0.625 = 0.39 for "none"
  for (const typed of ["0.375,0.375", "0=0.38,1=0.375", "0=0.375", "0.3751,0.3749,"].map((x) => x.replace(/,$/, ""))) all(read(typed).own, silent);
  assert.deepEqual(read("0.375,0.375").notes, ["For outcomes 0, 1 you gave the pool's price as the chance, or up to 5% less. That was read as no view. A price is not the chance to win: winners share, so the chance behind it is higher. A view of your own has to differ by more than that, and a small one needs three decimals, such as 0.034."]);
  // a view on the first, the price for the second: it is ticked in half of all cases, as the pools say, and not in 37.5%
  const one = read("0=0.8,1=0.375");
  all(one.own, [0.8 * (0.5 + 0.5 / 2), undefined, 0.2 * 0.5, undefined], 1e-7);
  near(one.follows![1], 0.5 * (0.2 + 0.8 / 2), 1e-7);
  assert.match(one.notes[0], /^For outcome 1 you gave/);
  near(read("0=0.8,1=0.4").own[1], 0.4 * (0.2 + 0.8 / 2)); // 0.4 is a view
  // the chance behind the price says just as little
  assert.deepEqual({ ...read("0=0.8,1=0.5"), literal: one.literal }, { ...one, notes: ["For outcome 1 you gave the chance behind the pool's price. That was read as no view."] });
  // and still nobody sells the first box and "none" to keep the second: with the chance that was typed it is worth 0.225, with the one behind the price 0.3
  all(one.literal!.own, [0.8 * (0.625 + 0.375 / 2), 0.375 * (0.2 + 0.8 / 2), 0.2 * 0.625, undefined]);
  near(ownWorth({ prices: [0.8, 0.375, 0.1, undefined], weight: 1, ...one }, betOf("split", 1, prices)!), 0.225 + 1e-12, 1e-6);
  all(read("0.5,0.5").own, silent);
  // prices that do not add up to 1, scaled so that they do, with and without 2% for Invalid
  const low: N[] = [0.3, 0.3, 0.2, undefined];
  for (const [typed, more] of [["0.375,0.375", {}], ["0.3675,0.3675", { invalid: 0.02 }], ["0.37,0.37", { invalid: 0.02 }]] as const) all(read(typed, low, more).own, silent);
  assert.match(read("0.375,0.375", low).notes[0], /the pool's price, scaled to add up to 1, as the chance/);
  // scaled to 0.98 or 0.95 to leave something for Invalid, and nothing said about it: "none" at 0.40 would be worth 0.48. One number alone says as little as two.
  const more: N[] = [0.45, 0.15, 0.4, undefined];
  for (const typed of ["0.441,0.147", "0.44,0.15", "0.4275,0.1425", "0.4335,0.1497", "0=0.44"]) all(read(typed, more).own, silent);
  assert.match(read("0.441,0.147", more).notes[0], /^For outcomes 0, 1 you gave the pool's price as the chance/);
  assert.match(read("0.36,0.36", low).notes[0], /^For outcomes 0, 1 you gave the pool's price, scaled to add up to 1, as the chance/);
  // 0.42 is 7% less than the price and a view, and so is 0.3 at 0.15 (0.2 would be the chance behind it)
  for (const typed of ["0.4,0.13", "0=0.42"]) assert.ok(read(typed, more).own[0]! > 0.3, typed);
  assert.deepEqual(read("0.44,0.3", more).own.map((x) => x !== undefined), [false, true, true, false]);
  // 30 boxes at 0.0262: 0.03 is that price in whole cents, also next to a view on one of them. Taken at its word it says 0.33 for a "none" at
  // 0.21, although all that was said is that one outcome is MORE likely than the pools think.
  const many = payouts(Array<number>(30).fill(0.05)), cheap: N[] = [...many.boxes, many.nothing, undefined];
  all(read("rest=0.03", cheap).own, cheap.map(() => undefined));
  assert.match(read("rest=0.0262", cheap).notes[0], /^For 30 outcomes you gave/);
  near(read("3=0.2,rest=0.03", cheap).own[30], 0.8 * 0.95 ** 29, 1e-7);
  for (const [typed, each] of [["3=0.2,rest=0.034", 0.034], ["3=0.2,rest=0.01", 0.01]] as const) {
    const meant = read(typed, cheap);
    near(meant.own[30], 0.8 * (1 - each) ** 29, 1e-9);
    // 0.034 is a view against 29 boxes: at 0.0262 each of them is ticked in 5% of all cases
    assert.deepEqual(meant.notes.slice(0, -1), each === 0.01 ? [] : ["For 29 outcomes your chance is higher than the price, but winners share what is paid, so the pools think that they win more often than the price says. Yours counts as a view against them. If you mean the opposite, give a higher chance."]);
    assert.match(meant.notes.at(-1)!, /^Your chances leave 0\.\d+ for outcome 30, which wins only when nothing else does, and its price is 0\.2146\. So they count as a view for it\./);
  }
  // 30 boxes at 1.68%, typed as 0.02 each: the rounding alone took 5 points from "none"
  const small = payouts(Array<number>(30).fill(0.0168)), typed: N[] = [...small.boxes, small.nothing, undefined];
  all(read("rest=0.02", typed).own, typed.map(() => undefined));
  // The third box has no pool. "It will not be ticked" says nothing about "none", which costs 0.30, although the pools leave 0.40 for that box;
  // with a chance of its own for every box it does: 0.5 x 0.7 x 0.99
  const open: N[] = [0.2, 0.1, undefined, 0.3, undefined];
  assert.equal(read("0=0.2,1=0.1,2=0.01", open).own[3], undefined);
  assert.equal(read("0=0.5,1=0.1,2=0.01", open).own[3], undefined);
  near(read("0=0.5,1=0.3,2=0.01", open).own[3], 0.5 * 0.7 * 0.99, 1e-9);
  // the same with two scenarios, when the price stands in both, and with a known number of winners
  all(ownPayouts({ scenarios: [{ weight: 0.5, chances: [0.375, 0.375, undefined, undefined] }, { weight: 0.5, chances: [0.375, 0.6, undefined, undefined] }], none: 2, notes: [] }, prices).own.slice(0, 1), [undefined]);
  all(ownPayouts(ticks([0.5, undefined, undefined, undefined], { none: 3, count: 2 }), [0.5, 0.3, 0.2, undefined]).own, silent);
});

test("a price typed as a chance next to a real view, without a box for \"none of these\"", () => {
  // The first is always ticked, the others half of the time: worth 1/4 + 1/2 x 1/2 + 1/4 x 1/3 = 0.5833 and 0.2083 each. Taken as their chance, 0.208 makes the
  // others look unlikely: the first, ticked in 85% of all cases, was then worth 0.685 and a buy at 0.583. It is worth 0.85 x 0.5833 = 0.496.
  const prices: N[] = [0.5833, 0.2083, 0.2083, undefined], names = ["A", "B", "C", "Invalid result"];
  for (const typed of ["0.85,0.208,0.208", "0=0.85,rest=0.21"]) {
    const view: View = { prices, weight: 1, ...ownPayouts(readChances(typed, names, { none: 3 }), prices) };
    near(view.own[0], 0.85 * 0.5833, 0.005);
    for (const b of allBets(prices)) { const w = worthOf(view, b)!; holds(w.expected <= w.atPrices, () => ({ typed, b, w })); }
  }
  // the same with a "none" box that is worth nothing: the prices leave no room for it, so they do not say the chances either
  const names5 = ["A", "B", "C", "None", "Invalid result"], tight: N[] = [0.5833, 0.2083, 0.2083, 0.0002, undefined];
  near(ownPayouts(readChances("0.85,0.208,0.208", names5, { none: 3 }), tight).own[0], 0.85 * 0.5833, 0.005);
  // and with prices that add up to 0.80, typed as they are or scaled to add up to 1: 0.5833 / 0.2083 / 0.2083 are not chances there either
  const low: N[] = [0.4666, 0.1666, 0.1666, undefined];
  for (const typed of ["0.85,0.167,0.167", "0.85,0.208,0.208", "0.85,0.21,0.21"]) {
    const said = ownPayouts(readChances(typed, names, { none: 3 }), low);
    near(said.own[0], 0.85 * 0.5833, 0.005);
    assert.match(said.notes[0], typed === "0.85,0.167,0.167" ? /^For outcomes 1, 2 you gave the pool's price as the chance/ : /^For outcomes 1, 2 you gave the pool's price, scaled to add up to 1, as the chance/);
  }
  // the chances behind the prices say it right, and then selling the first is the trade; the 0.15 x 0.25 for "nothing ticked" goes to Invalid and is never counted for it
  const right: View = { prices, weight: 1, ...ownPayouts(readChances("0.85,0.5,0.5", names, { none: 3 }), prices) };
  near(worthOf(right, betOf("fade", 0, prices)!)!.own, 1 - 0.85 * 0.5833 - 0.0375, 0.001);
  // any number of boxes: whatever is bought is worth more than its price to somebody who knows how the boxes are ticked, all of them but his as the pools have it
  const rnd = dice(12);
  let bets = 0;
  for (let k = 0; k < 500; k++) {
    // one box is almost always ticked, so nothing is left for "nothing ticked"
    const n = 2 + Math.floor(rnd() * 6), chances = Array.from({ length: n }, (_, i) => (i === 0 ? 0.98 + 0.02 * rnd() : rnd() < 0.5 ? 0.02 + 0.9 * rnd() : 0.1 * rnd())), market = payouts(chances);
    const prices: N[] = [...market.boxes, undefined], j = Math.floor(rnd() * n), mine = chances.map((x, i) => (i === j ? Number((rnd() < 0.5 ? x * rnd() : x + (1 - x) * rnd()).toFixed(3)) : x)), true_ = payouts(mine);
    const said = ownPayouts(ticks(prices.map((p, i) => (p === undefined ? undefined : i === j ? mine[i] : Number(p.toFixed(3)))), { none: n }), prices);
    for (const b of allBets(prices)) {
      const w = worthOf({ prices, weight: 1, ...said }, b), pays = b.route === "direct" ? true_.boxes[b.outcome] : 1 - add(b.sells.map((i) => true_.boxes[i]));
      if (!w || !(w.expected > w.atPrices + 0.005)) continue;
      bets++;
      holds(pays > w.atPrices, () => ({ prices, j, mine: mine[j], was: chances[j], b, w, pays }));
    }
  }
  assert.ok(bets > 300, "only " + bets);
});

test("without a price for \"none of these\" the prices do not say how likely the boxes are", () => {
  // A has no pool and is ticked in 9 of 10 cases, B in half of them: B is worth 0.5 x (0.1 + 0.9 / 2) = 0.275, A 0.9 x (0.5 + 0.5 / 2) = 0.675, "none" 0.05. The pool of
  // B says just that, so whoever says "A: 0.9" agrees with it, and selling B costs 0.725 for what is worth 0.725. Read as B ticked in 0.275 of all cases, A was worth 0.776
  const names = ["A", "B", "None", "Invalid result"], boxes = ["A", "B", "Invalid result"], sell = betOf("fade", 1, [undefined, 0.275, undefined, undefined])!;
  // left out, or typed as its price, B counts at the highest chance the price can mean next to his number for A: always ticked, and A is worth 0.9 x 1/2
  for (const [list, prices] of [[names, [undefined, 0.275, undefined, undefined]], [boxes, [undefined, 0.275, undefined]]] as Array<[string[], N[]]>)
    for (const typed of ["0=0.9", "0=0.9,1=0.275"]) {
      const said = ownPayouts(readChances(typed, list, { none: 2 }), prices), w = worthOf({ prices, weight: 1, ...said }, sell)!;
      near(said.own[0], 0.45, 1e-6);
      near(said.literal!.own[0], 0.9 * (1 - 0.275 / 2), 1e-9);
      assert.ok(w.own <= w.atPrices, JSON.stringify({ typed, w }));
    }
  // with a price for "none" the prices say it, as before
  near(ownPayouts(readChances("0=0.9", names, { none: 2 }), [undefined, 0.275, 0.05, undefined]).own[0]!, 0.9 * (1 - 0.275 / 0.325 / 2), 1e-6);
  // One box is always ticked and two are in half of all cases: worth 0.5833 / 0.2083 / 0.2083, and here a fifth cheaper. A table shows nothing, and nobody who types the prices
  // back sees a bet
  assert.equal(chancesFromPrices([0.4666, 0.1666, 0.1666, undefined], { none: 3 }), undefined);
  assert.equal(chancesFromPrices([0.4666, 0.1666, 0.1666, undefined, undefined], { none: 3 }), undefined);
  // any market, cheap or dear: his chance for one box, and for the others nothing or their prices. What he buys is worth more than it costs, by his chance and the ones the
  // prices were made from
  const rnd = dice(41);
  let bets = 0;
  for (let k = 0; k < 900; k++) {
    const n = 2 + Math.floor(rnd() * 5), kind = k % 3, level = [1, 0.8, 0.95, 1.04][Math.floor(rnd() * 4)];
    // without a "none" box one box is almost always ticked
    const chances = Array.from({ length: n }, (_, i) => (kind === 2 && i === 0 ? 0.98 + 0.02 * rnd() : rnd() < 0.5 ? 0.02 + 0.9 * rnd() : 0.1 * rnd())), market = payouts(chances), bare = rnd() < 0.5 ? Math.floor(rnd() * n) : -1, j = rnd() < 0.7 ? Math.floor(rnd() * n) : bare;
    const last = kind === 2 ? n : n + 1, none = kind === 2 ? last : n, prices: N[] = [...market.boxes.map((x, i) => (i === bare ? undefined : Math.min(0.98, x * level))), ...(kind === 2 ? [] : [kind === 0 ? Math.min(0.98, market.nothing * level) : undefined]), undefined];
    if (!prices.some((p) => p !== undefined)) continue;
    const mine = chances.map((x, i) => (i === j ? Number((rnd() < 0.5 ? x * rnd() : x + (1 - x) * rnd()).toFixed(3)) : x)), true_ = payouts(mine);
    const typed = chances.map((_, i) => (i === j || i === bare ? mine[i] : kind && k % 2 ? Number(prices[i]!.toFixed(4)) : undefined));
    const said = ownPayouts(ticks([...typed, ...(kind === 2 ? [] : [undefined]), undefined], { none }), prices);
    for (const b of allBets(prices)) {
      const w = worthOf({ prices, weight: 1, ...said }, b), pays = b.route === "direct" ? (b.outcome === none ? true_.nothing : true_.boxes[b.outcome]) : 1 - add(b.sells.map((i) => (i === none ? true_.nothing : true_.boxes[i])));
      if (!w || !(w.expected > w.atPrices + Math.min(0.05, Math.max(w.atPrices / 2, 0.005)))) continue;
      bets++;
      holds(w.own < pays + 0.04 && pays > w.atPrices, () => ({ kind, level, prices, chances, mine, typed, b, w, pays }));
    }
  }
  assert.ok(bets > 300, "only " + bets);
});

test("without a \"none\" box, of the boxes nobody spoke about one can be likely and another one not", () => {
  // B has its price for a chance, 0.28, and D was left out. By these words, with D ticked as often as the pools have it (0.63), C pays 0.6 x (0.72 x 0.37 + (0.28 x 0.37 + 0.72 x 0.63) / 2 + 0.28 x 0.63 / 3)
  // and D 0.63 x (0.72 x 0.4 + (0.28 x 0.4 + 0.72 x 0.6) / 2 + 0.28 x 0.6 / 3), so everything but those two is worth 0.250. It costs 0.287, and with both boxes at their lowest chance it counted as 0.344
  const prices: N[] = [0.28, 0.26, 0.185, 0.268, undefined], names = ["B", "C", "D", "E", "Invalid result"], said = ownPayouts(readChances("b=0.28,c=0.6,e=0", names, { none: 4 }), prices), keep = betOf("split", 0, prices)!, w = worthOf({ prices, weight: 1, ...said }, keep)!;
  const c = 0.6 * (0.72 * 0.37 + (0.28 * 0.37 + 0.72 * 0.63) / 2 + (0.28 * 0.63) / 3), d = 0.63 * (0.72 * 0.4 + (0.28 * 0.4 + 0.72 * 0.6) / 2 + (0.28 * 0.6) / 3);
  near(w.atPrices, 0.287, 1e-9);
  near(1 - c - d, 0.24964, 1e-9);
  assert.ok(w.own <= 1 - c - d, JSON.stringify({ truth: 1 - c - d, w }));
  // a box without a view is never sold at less than what it pays when all of them are as likely as they can be
  said.literal!.follows!.forEach((x, i) => assert.ok(x === undefined || x >= (said.follows![i] ?? 0), String(i)));
  // found by the attack on the whole flow: the last box at its price, three left out, and the second one is dead. By these words the last one is worth 0.375 with "nothing ticked", and it cost 0.378
  const six: N[] = [0.1604, 0.2468, 0.0319, 0.059, 0.1272, 0.3684, undefined], v = worthOf({ prices: six, weight: 1, ...ownPayouts(readChances("1=0.02,3=0.06,5=0.37", ["a", "b", "c", "d", "e", "f", "Invalid"], { none: 6 }), six) }, betOf("split", 5, six)!)!;
  assert.ok(v.own < 0.378, JSON.stringify(v));
});

test("a bet against Invalid, where \"nothing ticked\" is paid by Invalid and nobody knows how likely that is", () => {
  // The second box is left out, or has its price for a chance. At 0.35, the lowest chance the price can mean, nothing is ticked in 0.7 x 0.65 of all cases, so "invalid=0" does not say
  // that Invalid, sold for 0.10, will pay nothing
  const names = ["A", "B", "Invalid result"], prices: N[] = [0.45, 0.35, 0.1], against = betOf("fade", 2, prices)!, about = betOf("direct", 2, prices)!;
  for (const typed of ["0=0.3", "0=0.3,1=0.35"]) {
    const view = (invalid?: number): View => ({ prices, weight: 1, ...ownPayouts(readChances(typed, names, { none: 2, invalid }), prices) });
    for (const invalid of [undefined, 0, 0.02]) for (const b of [against, about]) { const w = worthOf(view(invalid), b)!; assert.ok(w.own <= w.atPrices + 1e-12, JSON.stringify({ typed, invalid, b, w })); }
    // the other bets do not lose by it: selling the first box alone is worth 1 - 0.3 x (0.65 + 0.35 / 2)
    near(worthOf(view(0), betOf("fade", 0, prices)!)!.own, 1 - 0.3 * 0.825, 1e-9);
  }
  // with a chance for every box it is known: 0.7 x 0.1 for "nothing ticked"
  near(worthOf({ prices, weight: 1, ...ownPayouts(readChances("0.3,0.9", names, { none: 2, invalid: 0 }), prices) }, against)!.own, 0.93, 1e-9);
});

test("on a path a price is also a price as it stands once the path has come true, next to any other value for the path", () => {
  // Both are ticked in half of all cases, 0.375 each and 0.25 for "none", and the path is at 0.80. He says 0.72 for the path and 0.2 for Red, and copies 0.375 for Blue. Blue is
  // ticked half of the time, so it is worth 0.72 x 0.5 x 0.9 = 0.324. With 0.375 as its chance it was 0.243, and selling it for 0.30 looked good.
  const names = ["Red", "Blue", "None", "Invalid result"], prices: N[] = [0.3, 0.3, 0.2, undefined], said = ownPayouts(readChances("red=0.2,blue=0.375", names, { none: 2 }), prices, 0.72), view: View = { prices, weight: 1, ...said };
  all(said.own, [0.72 * 0.2 * 0.75, undefined, 0.72 * 0.8 * 0.5, undefined], 1e-8); // "none" follows from both boxes
  near(said.follows![1], 0.324, 1e-8);
  assert.match(said.notes[0], /^For outcome 1 you gave the pool's price as the chance, or up to 5% less\./);
  near(worthOf(view, betOf("fade", 1, prices)!)!.own, 1 - 0.324, 1e-8);
  const rnd = dice(43);
  let bets = 0;
  for (let k = 0; k < 600; k++) {
    const n = 2 + Math.floor(rnd() * 5), chances = Array.from({ length: n }, () => (rnd() < 0.5 ? 0.02 + 0.9 * rnd() : 0.1 * rnd())), market = payouts(chances), path = 0.2 + 0.7 * rnd(), his = Math.min(1, path * [0.8, 0.9, 1.1, 1.2][Math.floor(rnd() * 4)]);
    const prices: N[] = [...[...market.boxes, market.nothing].map((x) => Math.min(0.98, x * path)), undefined], j = Math.floor(rnd() * n), m = (j + 1) % n, mine = chances.map((x, i) => (i === j ? Number((rnd() < 0.5 ? x * rnd() : x + (1 - x) * rnd()).toFixed(3)) : x)), true_ = payouts(mine);
    const said = ownPayouts(ticks([...chances.map((_, i) => (i === j ? mine[i] : i === m ? Number((prices[i]! / path).toFixed(4)) : undefined)), undefined, undefined], { none: n }), prices, his);
    for (const b of allBets(prices, { wholePath: true })) {
      const w = worthOf({ prices, weight: 1, ...said }, b), pays = b.route === "direct" ? his * (b.outcome === n ? true_.nothing : true_.boxes[b.outcome]) : 1 - his * add(b.sells.map((i) => (i === n ? true_.nothing : true_.boxes[i])));
      if (!w || !(w.expected > w.atPrices + Math.min(0.05, Math.max(w.atPrices / 2, 0.005)))) continue;
      bets++;
      holds(w.own < pays + 0.01 && pays > w.atPrices, () => ({ prices, path, his, j, m, chances, mine, b, w, pays }));
    }
  }
  assert.ok(bets > 300, "only " + bets);
});

test("one price is a price also next to a real view: scaled to add up to 1, or a little less", () => {
  // Both at 0.47 and "none" at 0.01, together 0.95. Scaled to 1 a box is worth 0.4947, so it is ticked in 0.8974 of all cases (x - x² / 2). He says 0.4 for Red and copies 0.495 for Blue.
  // Then Blue is worth 0.8974 x (0.6 + 0.4 / 2) = 0.718. With 0.495 as its chance it was 0.396, and everything but Blue looked like 0.604 at a price of 0.53. It is worth 0.282.
  const names = ["Red", "Blue", "None", "Invalid result"], prices: N[] = [0.47, 0.47, 0.01, undefined], said = ownPayouts(readChances("red=0.4,blue=0.495", names, { none: 2 }), prices), view: View = { prices, weight: 1, ...said };
  assert.equal(said.own[1], undefined);
  near(said.own[0], 0.4 * (1 - 0.8974 / 2), 1e-4);
  near(said.follows![1], 0.8974 * 0.8, 1e-4);
  near(worthOf(view, betOf("fade", 1, prices)!)!.own, 1 - 0.8974 * 0.8, 1e-4);
  assert.match(said.notes[0], /^For outcome 1 you gave the pool's price, scaled to add up to 1, as the chance, or up to 5% less\. That was read as no view\./);
  // 0.45 is 4% less than the price: whoever writes it has the price in mind, and not that Blue is ticked half as often as the pools think
  assert.equal(ownPayouts(readChances("red=0.4,blue=0.45", names, { none: 2 }), prices).own[1], undefined);
  near(ownPayouts(readChances("red=0.4,blue=0.43", names, { none: 2 }), prices).own[1], 0.43 * 0.8, 1e-9);
  // any market with a "none" box, at prices that add up to 0.85 to 1.30 as in the live ones, sometimes with a box without a pool: one view, one price as it stands or scaled or a little less, the rest left out
  const rnd = dice(44);
  let bets = 0;
  for (let k = 0; k < 600; k++) {
    const n = 2 + Math.floor(rnd() * 5), chances = Array.from({ length: n }, () => (rnd() < 0.5 ? 0.02 + 0.9 * rnd() : 0.1 * rnd())), market = payouts(chances), level = 0.85 + 0.45 * rnd(), j = Math.floor(rnd() * n), m = (j + 1) % n, bare = n > 2 && rnd() < 0.3 ? (j + 2) % n : -1;
    const prices: N[] = [...[...market.boxes, market.nothing].map((x, i) => (i === bare ? undefined : Math.min(0.98, x * level))), undefined], mine = chances.map((x, i) => (i === j ? Number((rnd() < 0.5 ? x * rnd() : x + (1 - x) * rnd()).toFixed(3)) : x)), true_ = payouts(mine), copied = (rnd() < 0.3 ? 1 : 1 / add(prices)) * (rnd() < 0.5 ? 1 : 0.95 + 0.05 * rnd());
    const said = ownPayouts(ticks([...chances.map((x, i) => (i === j ? mine[i] : i === m ? Number((prices[i]! * copied).toFixed(4)) : i === bare ? x : undefined)), undefined, undefined], { none: n }), prices);
    for (const b of allBets(prices)) {
      const w = worthOf({ prices, weight: 1, ...said }, b), pays = b.route === "direct" ? (b.outcome === n ? true_.nothing : true_.boxes[b.outcome]) : 1 - add(b.sells.map((i) => (i === n ? true_.nothing : true_.boxes[i])));
      if (!w || !(w.expected > w.atPrices + Math.min(0.05, Math.max(w.atPrices / 2, 0.005)))) continue;
      bets++;
      holds(pays > w.atPrices, () => ({ prices, level, j, m, bare, chances, mine, b, w, pays }));
    }
  }
  assert.ok(bets > 300, "only " + bets);
});

test("a number between the price and the chance behind it is a view against the outcome, and that is said", () => {
  // Both at 0.40 and "none" at 0.20: a box is ticked in 0.5528 of all cases (x - x² / 2 = 0.4). Whoever takes his number for a price and writes 0.45 because he likes Red is sold Red
  const names = ["Red", "Blue", "None", "Invalid result"], prices: N[] = [0.4, 0.4, 0.2, undefined], notes = (typed: string, o = {}, at = prices) => ownPayouts(readChances(typed, names, { none: 2, ...o }), at).notes;
  const said = ownPayouts(readChances("red=0.45", names, { none: 2 }), prices), view: View = { prices, weight: 1, ...said };
  assert.ok(worthOf(view, betOf("direct", 0, prices)!)!.own < 0.4 && worthOf(view, betOf("fade", 0, prices)!)!.own > 0.6);
  assert.deepEqual(said.notes, ["For outcome 0 your chance is higher than the price, but winners share what is paid, so the pools think that it wins more often than the price says: in 0.5528 of all cases. Yours counts as a view against it. If you mean the opposite, give a higher chance."]);
  assert.equal(notes("red=0.45,blue=0.5")[0], "For outcomes 0, 1 your chance is higher than the price, but winners share what is paid, so the pools think that they win more often than the price says: in 0.5528, 0.5528 of all cases. Yours counts as a view against them. If you mean the opposite, give a higher chance.");
  for (const clear of ["red=0.6", "red=0.3", "red=0.6,blue=0.6"]) assert.deepEqual(notes(clear), [], clear);
  // nobody typed a number for "none": 0.4 x 0.7 is left for it, and it is traded on
  assert.deepEqual(notes("red=0.6,blue=0.3"), ["Your chances leave 0.28 for outcome 2, which wins only when nothing else does, and its price is 0.2. So they count as a view for it. If you do not mean that, the other chances are too low."]);
  // on a path worth 0.5 the price on the screen is 0.20, so 0.3 for Blue is above it too
  const onPath = ownPayouts(readChances("red=0.6,blue=0.3", names, { none: 2, invalid: 0.02 }), [0.2, 0.2, 0.1, undefined], 0.5).notes;
  assert.match(onPath[0], /^For outcome 1 your chance is higher than the price, .* a view against it\./);
  assert.match(onPath[1], /^Your chances leave 0\.1372 for outcome 2, .* its price is 0\.1\. /); // 0.5 x 0.98 x 0.28
  // on a path worth 0.5 the same prices are 0.20 / 0.20 / 0.10
  assert.match(ownPayouts(readChances("red=0.45", names, { none: 2 }), [0.2, 0.2, 0.1, undefined], 0.5).notes[0], /^For outcome 0 .* than the price says: in 0\.5528 of all cases\. Yours counts as a view against it\./);
  // without a price for "none" the chance can be anything up to the highest: 0.5 / 0.5 of the set, both always ticked
  assert.match(notes("red=0.45,blue=0.9", {}, [0.4, 0.4, undefined, undefined])[0], /^For outcomes 0, 1 .* so the pools may think that they win more often than the price says: in up to 1, 1 of all cases\. Yours can count as a view against them\./);
  // two winners for sure: a price of 0.40 is a chance of 0.80
  assert.match(ownPayouts(readChances("0=0.6", ["A", "B", "C", "D", "Invalid result"], { count: 2 }), [0.4, 0.3, 0.2, 0.1, undefined]).notes[0], /^For outcome 0 .* than the price says: in 0\.8 of all cases\. Yours counts as a view against it\./);
});

test("whoever types the prices back as chances, or the chances behind them, is shown no bet, whatever they add up to", () => {
  const rnd = dice(6);
  let asked = 0, silent = 0;
  for (let k = 0; k < 800; k++) {
    const n = 2 + Math.floor(rnd() ** 2 * 32), market = payouts(Array.from({ length: n }, () => rnd() ** (1 + 4 * rnd()) * 0.9)), level = [0.4, 0.7, 0.9, 0.98, 1, 1.02, 1.1, 1.3][Math.floor(rnd() * 8)];
    // with a "none" box and without one, and some boxes without a pool, about which nothing is said
    const none = rnd() < 0.7, prices: N[] = [...market.boxes.map((x) => (rnd() < 0.1 ? undefined : Math.min(0.999, x * level))), ...(none ? [rnd() < 0.1 ? undefined : Math.min(0.999, market.nothing * level)] : []), undefined];
    const last = prices.length - 1, total = add(prices), invalid = rnd() < 0.5 ? undefined : 0.02, digits = 2 + Math.floor(rnd() * 3), kind = Math.floor(rnd() * 4), less = kind === 3 && prices.slice(0, n).filter((p) => p !== undefined).length > 1 ? 0.95 + 0.05 * rnd() : 1; // a little left for Invalid
    const behind = kind === 2 ? chancesFromPrices(prices, { none: none ? n : last }) : undefined;
    // a box without a pool gets no number, or a small one that is no more than what the pools leave for it
    const open = prices.filter((p, i) => p === undefined && i !== last && !(none && i === n)).length, small = [0, 0.01, 0.02][Math.floor(rnd() * 3)], each = rnd() < 0.5 || small * open > 1 - total ? undefined : small;
    const chances = prices.map((p, i) => (i === last || (none && i === n) ? undefined : p === undefined ? each : Number(Math.min(1, behind?.[i] ?? (kind === 3 ? (less * p) / [1, total][k % 2] : kind ? (p * (1 - (invalid ?? 0))) / total : p)).toFixed(digits))));
    if (chances.every((x) => x === undefined)) continue;
    const own = ownPayouts(ticks(chances, { none: none ? n : last, invalid }), prices);
    if (own.notes.length) silent++;
    for (const b of allBets(prices)) {
      const w = worthOf({ prices, weight: 1, ...own }, b);
      if (!w) continue;
      asked++;
      holds(w.expected - w.atPrices < Math.min(0.05, Math.max(w.atPrices / 2, 0.005)), () => ({ prices, chances, own, b, w }));
    }
  }
  assert.ok(asked > 4_000 && silent > 400, asked + " bets, " + silent + " views that were only prices");
});

// ---------------------------------------------------------------- what an agent types

const NAMES = ["Red", "Green", "Blue", "None", "Invalid result"];
const refuses = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (e: Error) => {
    assert.match(e.message, message);
    assert.match(e.message, /^[^\n]+\.$/);
    assert.doesNotMatch(e.message.replace(/\{.*\}/, ""), /\. [A-Z]/, "more than one sentence: " + e.message);
    return true;
  });

test("the box for \"none of these\" is found by a clear name only", () => {
  assert.equal(findNone(NAMES), 3);
  assert.equal(findNone(["No Default to Any", "Red", "Blue", "Invalid result"]), 0);
  assert.equal(findNone(["Red", "None of the above", "Invalid result"]), 1);
  assert.equal(findNone(["Yes", "No", "Invalid result"]), undefined); // "No" is an answer like any other
  assert.equal(findNone(["Red", "No changes", "Invalid result"]), undefined);
  assert.equal(findNone(["Red", "Blue", "None"]), undefined); // the last one is Invalid, whatever it is called
});

test("chances as pairs or as a list of the boxes", () => {
  const o = { none: 3 };
  assert.deepEqual(readChances("red=0.92,rest=0.001,invalid=0.05", NAMES, o), { scenarios: [{ weight: 1, chances: [0.92, 0.001, 0.001, undefined, undefined] }], invalid: 0.05, none: 3, count: undefined, notes: [] });
  assert.deepEqual(readChances("0.9,0.8,0.7", NAMES, { ...o, invalid: 0.02 }).scenarios[0].chances, [0.9, 0.8, 0.7, undefined, undefined]); // they need not add up to 1
  assert.deepEqual(readChances("1=0.5", NAMES, o).scenarios[0].chances, [undefined, 0.5, undefined, undefined, undefined]);
  assert.equal(readChances("1=0.5", NAMES, o).invalid, undefined);
  assert.match(readChances("1=0", NAMES, o).notes[0], /one in a million/);
  refuses(() => readChances("0.9,0.8,0.7,0.1", NAMES, o), /This market has 3 outcomes that need a chance \(all but "None" and Invalid\), and you gave 4 numbers/);
  refuses(() => readChances("92,1,1", NAMES, o), /92 is more than 1: write a part of 1, so 92% is 0\.92/);
  refuses(() => readChances("red=NaN", NAMES, o), /"NaN" is not a number/);
  refuses(() => readChances("none=0.7,red=0.1", NAMES, o), /"None" wins only when nothing else is ticked, so its chance follows from the others: leave it out/);
  refuses(() => readChances("red=0.5,invalid=0.1", NAMES, { ...o, invalid: 0.1 }), /Invalid was given twice/);
  refuses(() => readChances("red=0.5", NAMES, { none: 9 }), /"none of these" has to be one of number 0 to 4/);
  refuses(() => readChances("red=0.5", NAMES, { invalid: 5 }), /chance of Invalid has to be a part of 1/);
});

test("a known number of winners: the chances add up to it", () => {
  assert.deepEqual(readChances("0.9,0.6,0.4,0.1", ["A", "B", "C", "D", "Invalid result"], { count: 2 }).scenarios[0].chances, [0.9, 0.6, 0.4, 0.1, undefined]);
  refuses(() => readChances("0.9,0.6,0.1,0.1", ["A", "B", "C", "D", "Invalid result"], { count: 2 }), /Exactly 2 outcomes win, so all chances together have to be 2, and yours add up to 1\.7/);
  refuses(() => readChances("red=0.9,blue=0.4", NAMES, { count: 1, none: 3 }), /Exactly 1 outcome wins, so all chances together have to be 1/);
  assert.deepEqual(readChances("red=0.9", NAMES, { count: 2, none: 3 }).scenarios[0].chances[0], 0.9); // some of them may be left out
  refuses(() => readChances("red=0.9", NAMES, { count: 7, none: 3 }), /whole number from 1 to 3/);
  refuses(() => readChances("red=0.9", NAMES, { count: 1.5 }), /whole number/);
});

test("with a known number of winners no outcome is worth more than its share", () => {
  // Two winners pay 0.50 each. 0.1 and 0.2 for the first two leave 1.7 winners for the others, which the pools have at 0.35 : 0.05. In that proportion the third would
  // win 1.49 times, so it wins once and the fourth gets 0.7. A set minus the others is worth 0.50; without this limit it counted as 0.74.
  const names = ["A", "B", "C", "D", "Invalid result"], prices: N[] = [0.3, 0.3, 0.35, 0.05, undefined], said = ownPayouts(readChances("0=0.1,1=0.2", names, { count: 2 }), prices), view: View = { prices, weight: 1, ...said };
  all(said.own, [0.05, 0.1, undefined, undefined, undefined]);
  all(said.follows!, [undefined, undefined, 0.5, 0.35, undefined]);
  near(worthOf(view, betOf("split", 2, prices)!)!.own, 0.5);
  near(worthOf(view, betOf("split", 3, prices)!)!.own, 0.35);
  // Three winners, and one outcome has no pool. What the pools leave would give it 0.59, and it can pay a third.
  const open: N[] = [0.05, 0.17, 0.13, 0.04, 0.12, undefined, undefined], few = ownPayouts(readChances("0=0.08,3=0.09,4=0", open.map((_, i) => "n" + i), { count: 3 }), open);
  all(few.follows!, [undefined, 1 / 3, 0.83 / 3, undefined, undefined, 1 / 3, undefined]);
  near(worthOf({ prices: open, weight: 1, ...few }, betOf("split", 5, open)!)!.own, 1 / 3); // it costs 0.49
  // the chances behind the prices add up to the number of winners, and none is over 1
  all(chancesFromPrices([0.7, 0.2, 0.1, undefined], { count: 2 })!, [1, 2 / 3, 1 / 3, undefined]);
  all(chancesFromPrices([0.4, 0.2, 0.1, undefined, undefined], { count: 2 })!, [0.8, 0.4, 0.2, undefined, undefined]); // the fourth has no pool, and the others leave 0.30 for it
  // with two of four left out they win at most twice
  refuses(() => readChances("0=0.1,1=0.1", names, { count: 3 }), /Exactly 3 outcomes win and you left out only 2, so your chances have to add up to at least 1, and they add up to 0\.2/);
  assert.doesNotThrow(() => readChances("0=0.5,1=0.5", names, { count: 3 }));
});

test("chances that add up to a little more than the number of winners still make payouts that add up to 1", () => {
  const own = ownPayouts(readChances("0=0.9,1=0.8,2=0.32", ["A", "B", "C", "D", "Invalid result"], { count: 2 }), [0.35, 0.3, 0.2, 0.15, undefined]).own;
  near(add(own), 1);
  near(own[0], 0.9 / 2.02);
});

test("a file with scenarios", () => {
  const file = '{ "invalid": 0.08, "scenarios": [{ "weight": 0.97, "rest": 0.0002, "pd": { "RED": 0.92 } }, { "weight": 0.03, "rest": 0.01, "pd": { "0": 0.92, "green": 0.5 } }] }';
  assert.deepEqual(readScenarios("\uFEFF" + file, NAMES, { none: 3 }), {
    scenarios: [{ weight: 0.97, chances: [0.92, 0.0002, 0.0002, undefined, undefined] }, { weight: 0.03, chances: [0.92, 0.5, 0.01, undefined, undefined] }],
    invalid: 0.08, none: 3, count: undefined, notes: [],
  });
  const reads = (text: string) => () => readScenarios(text, NAMES, { none: 3 });
  refuses(reads("{ invalid: 0.08 }"), /not valid JSON.*it has to look like/);
  refuses(reads('{ "invalid": 0.08 }'), /no list of scenarios/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "red": "92%" } }] }'), /"red" in scenario 1 is .*92%.*not a number: write a part of 1 such as 0\.12, without quotes/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "red": 92 } }] }'), /"red" in scenario 1: 92 is more than 1/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "red": 0.2, "red": 0.4 } }] }'), /twice/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "red": 0.2, "0": 0.4 } }] }'), /Outcome 0 \(Red\) was given twice in scenario 1/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "purple": 0.2 } }] }'), /no outcome called "purple"/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "pd": { "red": 0.2 } }] }'), /Outcome 1 \(Green\) has no chance in scenario 1: name it under pd, or add "rest"/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": { "invalid": 0.2 } }] }'), /as "invalid" at the top of the file/);
  refuses(reads('{ "scenarios": [{ "weight": 0.5, "rest": 0.1 }, { "weight": 0.2, "rest": 0.1 }] }'), /weights of the scenarios are their chances, so they have to add up to 1, and yours add up to 0\.7/);
  refuses(reads('{ "scenarios": [{ "rest": 0.1 }] }'), /"weight" in scenario 1 is missing/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "chances": {} }] }'), /Nobody knows what "chances" means in scenario 1: it can have weight, rest, pd/);
  refuses(reads('{ "scenarios": [{ "weight": 1, "rest": 0.1, "pd": [0.1] }] }'), /has to be a list of names with their chances/);
  refuses(() => readScenarios(file, NAMES, { none: 3, invalid: 0.1 }), /Invalid was given twice/);
});
