import assert from "node:assert/strict";
import test from "node:test";
import { ownPayouts, readChances, readScenarios } from "../src/multi-select.js";
import { bestSize, closerSizes, DEFAULT_LIMITS, judge, ROOT, sizesToTry, unitOf, type Trade, type Unit } from "../src/sizing.js";
import { allBets, readShares, worthOf, type Said, type View } from "../src/view.js";

// The whole way from what an agent types to a trade, as `plan` goes it: read, worth, sizes, quotes, judge, a second look, the best size. Every
// trade that comes out is valued a second time, by what was literally typed and without the code under test. The single functions have their
// own tests; this one finds what falls between them.

type N = number | undefined;
const add = (xs: readonly N[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const picker = (rnd: () => number) => <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
function parts(rnd: () => number, n: number): number[] {
  const g = Array.from({ length: n }, () => (-Math.log(1 - rnd())) ** 1.5);
  return g.map((x) => x / add(g));
}

/** a pool with a constant product: what comes out when `amount` goes in */
const swap = (from: number, to: number, amount: number) => to - (from * to) / (from + amount);

/** The flow. `gains` is what a trade brings in dollars after gas when one token of its bet is really worth `each`. */
function trades(view: View, unit: Unit, rnd: () => number) {
  const { prices } = view, pick = picker(rnd), depth = 10 ** (0.5 + 3.5 * rnd()), fee = pick([0, 0.0001, 0.003, 0.01]), usd = pick([1, 1, 1.2, 2000]), gasUsd = pick([0.0005, 0.01, 0.3]);
  const limits = { ...DEFAULT_LIMITS, bankroll: 10 ** (4 * rnd()) }, money = (i: number) => depth * Math.sqrt(prices[i]!), tokens = (i: number) => depth / Math.sqrt(prices[i]!);
  return allBets(prices, view).flatMap((bet) => {
    const worth = worthOf(view, bet);
    if (!worth) return [];
    const t: Trade = { bet, prices, worth, fees: prices.map(() => fee), unit, limits, usd, gasUsd };
    const look = (sizes: number[]) =>
      sizes.map((size) => {
        if (bet.route === "direct") return judge(t, { size, bought: swap(money(bet.outcome), tokens(bet.outcome), size * (1 - fee)), spends: size });
        const sold = bet.sells.map((i) => swap(tokens(i), money(i), size * (1 - fee)));
        return judge(t, { size, sold, spends: unit === ROOT ? size - add(sold) : size });
      });
    const first = look(sizesToTry(t, { funds: 1e9 }).sizes), best = bestSize([...first, ...look(closerSizes(first))]);
    return best ? [{ bet, best, gains: (each: number) => (each * best.tokens - best.net) * unit.now! * usd - gasUsd }] : [];
  });
}

/** `words`: what each outcome pays by what was literally typed. A set minus what is sold is everything else, also what stands in no place of the list. */
function check(view: View, unit: Unit, words: number[], only: boolean, rnd: () => number, typed: unknown): number {
  const found = trades(view, unit, rnd);
  for (const { bet, best, gains } of found) {
    const each = bet.route === "direct" ? words[bet.outcome] : 1 - add(bet.sells.map((i) => words[i]));
    if (only || !(gains(each) > 0)) assert.fail((only ? "a trade for somebody who typed only prices: " : "a trade that loses by the agent's own words: ") + JSON.stringify({ typed, view, bet, best, each }));
  }
  return found.length;
}

/** What is typed: nothing but prices in one form (as they are, scaled to 1, the chances behind them), or numbers of its own mixed with prices and gaps. Rounded, and undefined where nothing is said. */
function whatIsTyped(rnd: () => number, only: boolean, all: boolean, prices: readonly N[], mine: readonly number[], forms: Array<(i: number) => number>): N[] {
  const form = Math.floor(rnd() * forms.length), digits = 2 + Math.floor(3 * rnd()), less = only && form < 2 && mine.length > 2 && rnd() < 0.3 ? 0.95 + 0.05 * rnd() : 1; // a little left for Invalid, without a word
  return mine.map((own, i) => {
    const price = prices[i] === undefined ? undefined : less * forms[form](i), x = only ? (all || i < 2 || rnd() < 0.6 ? price : undefined) : rnd() < 0.3 && !(all && price === undefined) ? price : all || rnd() < 0.6 ? own : undefined;
    return x === undefined ? undefined : Number(Math.min(1, x).toFixed(digits));
  });
}

test("one winner, a range, shares: what comes out of the whole flow gains by the agent's own words, and nothing comes out for prices", () => {
  const rnd = dice(31), pick = picker(rnd);
  let traded = 0, asked = 0, silent = 0;
  for (let k = 0; k < 2400; k++) {
    // pools against the market's own token, or against the root collateral with the numbers said in either way
    const path = pick([undefined, "absolute", "parent value"]), n = pick([2, 2, 3, 4, 6, 12]), level = pick([0.5, 0.8, 0.95, 1, 1, 1.02, 1.1, 1.3]) * (path ? 0.03 + 0.95 * rnd() : 1);
    const prices: N[] = [...parts(rnd, n).map((x, i) => (i > 1 && rnd() < 0.1 ? undefined : Math.min(0.999, x * level))), undefined], total = add(prices), names = prices.map((_, i) => (i === n ? "Invalid result" : "n" + i));
    const parentValue = path === "parent value" ? pick([Math.min(1, total), 0.02 + 0.98 * rnd(), 1]) : undefined, whole = parentValue ?? 1, only = rnd() < 0.4;
    const mine = parts(rnd, n).map((x) => (path === "absolute" ? x * 0.9 * rnd() : x)), typed = whatIsTyped(rnd, only, rnd() < 0.4, prices, mine, [(i) => prices[i]!, (i) => prices[i]! / total]);
    const text = typed.flatMap((x, i) => (x === undefined ? [] : [i + "=" + x])).join(",");
    let said: Said;
    try {
      said = readShares(text, names, prices, { absolute: path === "absolute", parentValue });
    } catch {
      continue; // nothing typed, or more than all outcomes can pay
    }
    asked++;
    if (said.own.every((x) => x === undefined)) silent++;
    // a full list: what the typed numbers leave goes to the others as the pools have them. What the pools themselves leave is the chance that the path fails, or
    // belongs to the outcomes without a pool; with a value for the path all of that value is shared
    const sum = add(typed), by = path !== "absolute" && typed.every((x) => x !== undefined) ? whole * Math.min(1, 1 / sum) : whole, given = typed.map((x) => (x === undefined ? undefined : x * by));
    const bare = prices.slice(0, n).some((p, i) => p === undefined && given[i] === undefined), gap = path === "absolute" || (!path && bare) ? Math.max(0, 1 - total - add(given.filter((_, i) => prices[i] === undefined))) : 0;
    const open = prices.map((p, i) => (given[i] === undefined ? p ?? 0 : 0)), left = Math.max(0, whole - add(given)) / (add(open) + gap || 1);
    traded += check({ prices, weight: pick([1, 1, 0.5, 0.25]), ...said }, path ? ROOT : pick([ROOT, unitOf([{ type: "categorical", pays: 0.4 }]), unitOf([{ type: "multi-scalar", pays: 1 / 98 }])]), prices.map((_, i) => given[i] ?? left * open[i]), only, rnd, { text, path, parentValue });
  }
  assert.ok(asked > 1500 && traded > 400 && silent > 300, asked + " views, " + silent + " of them only prices, " + traded + " trades");
});

/** `winners` among boxes by their weights, none more than once */
function among(winners: number, weights: number[]): number[] {
  let low = 0, high = 1e9;
  for (let round = 0; round < 200; round++) {
    const by = (low + high) / 2;
    if (add(weights.map((w) => Math.min(1, by * w))) < winners) low = by;
    else high = by;
  }
  return weights.map((w) => Math.min(1, high * w));
}
/** the payout rule itself, over every way the boxes can be ticked */
function everyWorld(chances: number[]): { boxes: number[]; nothing: number } {
  const boxes = chances.map(() => 0);
  let nothing = 0;
  for (let world = 0; world < 1 << chances.length; world++) {
    const ticked = chances.map((_, i) => ((world >> i) & 1) === 1), chance = chances.reduce((c, p, i) => c * (ticked[i] ? p : 1 - p), 1), k = ticked.filter(Boolean).length;
    if (!k) nothing += chance;
    ticked.forEach((t, i) => t && (boxes[i] += chance / k));
  }
  return { boxes, nothing };
}

test("several winners: what comes out of the whole flow gains by the agent's own words, and nothing comes out for prices", () => {
  const rnd = dice(32), pick = picker(rnd);
  let traded = 0, asked = 0, silent = 0;
  for (let k = 0; k < 1600; k++) {
    // with a box for "none of these", without one, with a known number of winners, with pools against the root collateral, and with a file of two scenarios
    const kind = pick(["none", "none", "no none", "count", "path", "scenarios"]), n = 2 + Math.floor(rnd() * 5), count = kind === "count" ? 1 + Math.floor(rnd() * (n - 1)) : undefined, box = kind !== "no none" && kind !== "count";
    const fit = (chances: number[]) => {
      for (let round = 0; count && round < 60; round++) chances = chances.map((c) => Math.min(0.99, (c * count) / add(chances)));
      return chances;
    };
    // the market is made from chances, so what the pools think about a box is known here without asking the code
    const chances = fit(Array.from({ length: n }, () => 0.95 * rnd() ** pick([0.7, 1.5, 3]))), mine = fit(Array.from({ length: n }, () => 0.95 * rnd() ** pick([0.7, 2])));
    const made = everyWorld(chances), level = pick([0.5, 0.8, 0.95, 1, 1, 1.02, 1.1, 1.3]) * (kind === "path" ? 0.03 + 0.95 * rnd() : 1), values = count ? chances.map((c) => c / count) : [...made.boxes, ...(box ? [made.nothing] : [])];
    const prices: N[] = [...values.map((x, i) => (x * level < 1e-5 || (count && i > 1 && rnd() < 0.15) ? undefined : Math.min(0.999, x * level))), undefined], last = prices.length - 1, total = add(prices);
    const parentValue = kind === "path" ? pick([Math.min(1, total), 0.02 + 0.98 * rnd()]) : undefined, two = kind === "scenarios", only = !two && rnd() < 0.4, invalid = rnd() < 0.5 ? 0.02 : undefined;
    // the prices do not say the chances with a pool missing, and where "none" has no price or next to none
    const theySay = !prices.slice(0, n).includes(undefined) && (count !== undefined || (box && made.nothing > 0.001 * (1 + 1e-6)));
    const typed = whatIsTyped(rnd, only, two || rnd() < 0.4, prices, mine, [(i) => prices[i]!, (i) => prices[i]! / total, ...(theySay ? [(i: number) => chances[i]] : [])]);
    const names = prices.map((_, i) => (i === last ? "Invalid result" : box && i === n ? "None" : "n" + i)), text = typed.flatMap((x, i) => (x === undefined ? [] : [i + "=" + x])).join(",");
    // in the second scenario some boxes are more or less likely, and the others are as in the first
    const other = two ? typed.map((x) => (rnd() < 0.5 ? x : Number(rnd().toFixed(3)))) : typed, weight = two ? 0.7 : 1, file = (chances: N[]) => Object.fromEntries(chances.map((x, i) => [i, x]));
    let said: Said;
    try {
      const o = { none: box ? n : last, count, invalid };
      said = ownPayouts(two ? readScenarios(JSON.stringify({ scenarios: [{ weight, pd: file(typed) }, { weight: 1 - weight, pd: file(other) }] }), names, o) : readChances(text, names, o), prices, parentValue);
    } catch {
      continue; // nothing typed, or chances that do not fit the number of winners
    }
    asked++;
    if (said.own.slice(0, last).every((x) => x === undefined)) silent++;
    const sure = (1 - (invalid ?? 0)) * (parentValue ?? 1);
    let words: number[];
    if (count) {
      const sum = add(typed), by = typed.every((x) => x !== undefined) ? sum : Math.max(sum, count), boxes = prices.slice(0, n), bare = boxes.filter((p, i) => p === undefined && typed[i] === undefined).length;
      const gap = Math.max(1e-9, 1 - total - add(boxes.map((p, i) => (p === undefined ? (sure * (typed[i] ?? 0)) / by : 0)))), others = among(count * (1 - sum / by), boxes.map((p, i) => (typed[i] !== undefined ? 0 : p ?? gap / bare)));
      words = prices.map((_, i) => (i === last ? 0 : sure * (typed[i] !== undefined ? typed[i]! / by : others[i] / count)));
    } else {
      const worlds = [typed, other].map((given) => everyWorld(chances.map((c, i) => given[i] ?? c))), mean = (a: number, b: number) => weight * a + (1 - weight) * b, nothing = mean(worlds[0].nothing, worlds[1].nothing);
      words = [...worlds[0].boxes.map((x, i) => mean(x, worlds[1].boxes[i])), ...(box ? [nothing, 0] : [nothing])].map((x) => sure * x);
    }
    words[last] += (invalid ?? 0) * (parentValue ?? 1);
    traded += check({ prices, weight: pick([1, 1, 0.5, 0.25]), ...said }, parentValue ? ROOT : pick([ROOT, unitOf([{ type: "multi-select", pays: 0.3 }])]), words, only, rnd, { text, other: two && other, kind, count, invalid, parentValue });
  }
  assert.ok(asked > 1000 && traded > 400 && silent > 200, asked + " views, " + silent + " of them only prices, " + traded + " trades");
});
