import assert from "node:assert/strict";
import "./no-network.js";
import test from "node:test";
import type { Looked } from "../src/entry.js";
import { leftLines, whyNoTrade } from "../src/plan-text.js";
import type { View } from "../src/view.js";

const looked = (prices: View["prices"], own: View["own"], outcome: number, now = 1): Looked =>
  ({ id: outcome + (now < 1 ? ":parent" : ":direct"), side: { view: { prices, own, weight: 0.5 }, unit: { ifTrue: 1, now, most: 1 } }, bet: { route: "direct", outcome, sells: [], keeps: [outcome] }, sizes: [] }) as unknown as Looked;
const why = (l: Looked) => ({ l, why: "why " + l.id });

test("what was not taken: the bet that came nearest to a trade is read first, wherever its outcome stands", () => {
  // 40 outcomes at 0.02 and numbers for 14 of them. Only the one for outcome 33 is higher than its price, and in the order of the outcomes it is the twelfth.
  const prices: View["prices"] = [...Array.from({ length: 40 }, () => 0.02), undefined], own = prices.map((_, i) => (i === 33 ? 0.03 : i % 3 === 0 && i < 40 ? 0.01 : undefined));
  const lines = leftLines(prices.slice(0, 40).map((_, i) => why(looked(prices, own, i))));
  assert.deepEqual(lines.slice(0, 2), ["NOT TAKEN", "  33:direct: why 33:direct"]);
  assert.deepEqual(lines.slice(-2), ["  and 4 more bets that your numbers speak about", "  and 26 bets that your numbers say nothing about"]);
  assert.equal(lines.length, 13);
});

test("a plan without a trade ends with the reason when every bet that the numbers speak about has the same one", () => {
  const prices: View["prices"] = [0.3, 0.3, 0.3, undefined], own: View["own"] = [0.5, 0.45, undefined, undefined], bets = [0, 1, 2].map((i) => looked(prices, own, i)), none = "None of the 3 bets is worth it.";
  assert.equal(whyNoTrade(bets.map((l, i) => ({ l, why: i < 2 ? "The wallet has nothing to trade with." : "It costs what it is worth." })), none), "The wallet has nothing to trade with.");
  assert.equal(whyNoTrade(bets.map((l, i) => ({ l, why: "why " + i })), none), none);
  // a bet that costs more than it is worth is no trade anyhow: what stands in the way of the other one is the reason
  assert.equal(whyNoTrade([{ l: bets[0], why: "The wallet has nothing to trade with." }, { l: looked(prices, [0.5, 0.2, undefined, undefined], 1), why: "No gain." }], none), "The wallet has nothing to trade with.");
  // one bet has one reason, whatever the numbers speak about; and where they speak about none, the prices say as much as they do
  assert.equal(whyNoTrade([{ l: bets[2], why: "why 2" }], none), "why 2");
  assert.equal(whyNoTrade([bets[2], looked(prices, own, 3)].map((l) => ({ l, why: "why" })), none), none);
});

test("what was not taken: what a trade would have gained at its best size goes before what it is worth more than it costs", () => {
  // the first one looks better, and still loses at every size that was tried: its pool is thin
  const [thin, deep] = [looked([0.3, 0.6, undefined], [0.5, undefined, undefined], 0), looked([0.3, 0.6, undefined], [undefined, 0.65, undefined], 1)], tried = (l: Looked, ...gains: number[]) => ({ ...l, sizes: gains.map((gainUsd) => ({ gainUsd })) }) as unknown as Looked;
  assert.deepEqual(leftLines([why(tried(thin, -0.4, NaN, -0.2)), why(tried(deep, -0.3, 0.004))]).map((l) => l.trim()), ["NOT TAKEN", "1:direct: why 1:direct", "0:direct: why 0:direct"]);
});

test("what was not taken: a pool against the token of the outcome above counts by what one of those tokens is worth", () => {
  // 0.10 over the price, in tokens that are worth 0.10 each, is less than 0.03 over it in the money itself
  const lines = leftLines([why(looked([0.3, 0.6, undefined], [0.5, undefined, undefined], 0, 0.1)), why(looked([0.3, 0.64, undefined], [undefined, 0.7, undefined], 1))]);
  assert.deepEqual(lines, ["NOT TAKEN", "  1:direct: why 1:direct", "  0:parent: why 0:parent"]);
});
