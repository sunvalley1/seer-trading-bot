/** The words of a bet, for every kind of market: whoever reads them knows nothing else about what its tokens pay. */
import assert from "node:assert/strict";
import test from "node:test";
import { SEER_ADDRESSES } from "../src/config.js";
import { freeOf, takes } from "../src/entry.js";
import { betTitle, costLine, doneLine, moneyLines, payLines, verdictLines } from "../src/entry-text.js";
import { estimate } from "../src/estimate.js";
import { readMarketSnapshot, type MarketSnapshot } from "../src/snapshot.js";
import type { Verdict } from "../src/sizing.js";
import { betOf, worthOf, type Route } from "../src/view.js";
import { E18, fakeSeer, market, purse, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ROOT = SEER_ADDRESSES[100].Collateral;
const at = (n: number, slot: number, price: number, quote = ROOT): FakePool => ({ token: token(n, slot), quote, price, holds: [10_000n * E18, 10_000n * E18] });
async function read(markets: FakeMarket[], pools: FakePool[], n = 1): Promise<MarketSnapshot> {
  return readMarketSnapshot(withPools(fakeSeer(100, markets), 100, pools, undefined, { [ROOT]: ["sMONEY", 18] }).client, 100, market(n), { leaving: true });
}
const says = (s: MarketSnapshot, route: Route, outcome: number, board = 0) => {
  const b = s.boards[board], bet = betOf(route, outcome, b.prices)!;
  return [betTitle(s, b, bet), ...payLines(s, b, bet)];
};
const three = ["A", "B", "C"], pools = [at(1, 0, 0.3), at(1, 1, 0.3), at(1, 2, 0.3)];

test("one right answer: it pays 1 or nothing, and what is kept pays unless what was sold wins", async () => {
  const s = await read([{ n: 1, outcomes: three }], pools);
  assert.deepEqual(says(s, "direct", 1), ['Buy "B" (outcome 1)', "Each token pays 1 sMONEY if this outcome is the answer, and nothing if it is not."]);
  assert.deepEqual(says(s, "split", 1), ['Get "B" (outcome 1) by making complete sets and selling "A" (outcome 0) and "C" (outcome 2)', 'You keep one token each of "B" (outcome 1) and Invalid. Together they pay 1 sMONEY unless one of those that were sold is the answer.']);
  assert.deepEqual(says(s, "fade", 1), ['Bet against "B" (outcome 1): make complete sets and sell only this outcome', 'You keep one token each of "A" (outcome 0), "C" (outcome 2) and Invalid. Together they pay 1 sMONEY unless "B" (outcome 1) is the answer.']);
});

test("several right answers share what is paid, and nothing is said to pay 1", async () => {
  const s = await read([{ n: 1, outcomes: three, template: 3 }], pools);
  assert.equal(s.type, "multi-select");
  assert.deepEqual(says(s, "direct", 1)[1], "With k right answers each token pays 1/k of 1 sMONEY if this outcome is one of them, and nothing if it is not.");
  assert.deepEqual(says(s, "split", 1)[1], 'You keep one token each of "B" (outcome 1) and Invalid. Together they pay 1 sMONEY less what those that were sold get.');
  assert.deepEqual(says(s, "fade", 1)[1], 'You keep one token each of "A" (outcome 0), "C" (outcome 2) and Invalid. Together they pay 1 sMONEY less what "B" (outcome 1) gets.');
});

test("a number pays a part, and several numbers their shares of the total", async () => {
  const range = await read([{ n: 1, outcomes: ["DOWN", "UP"], template: 1, low: 0n, high: 100n * E18 }], pools.slice(0, 2));
  assert.equal(range.type, "scalar");
  assert.deepEqual(says(range, "direct", 1), ['Buy "UP" (outcome 1)', "Each token pays the part of 1 sMONEY that the final number gives this side of the range, between nothing and all of it."]);
  assert.match(says(range, "split", 1)[1], /Together they pay 1 sMONEY less what "DOWN" \(outcome 0\) gets\.$/);
  const shares = await read([{ n: 1, outcomes: three, template: 1, questions: [{}, {}, {}] }], pools);
  assert.equal(shares.type, "multi-scalar");
  assert.deepEqual(says(shares, "direct", 1)[1], "Each token pays the part of 1 sMONEY that is this outcome's share of the total.");
});

test("below another market it is paid in its tokens and only if it comes true, and in pools against the money itself all of it is lost if not", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: three, name: "Which way?" }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 2 }], s = await read(markets, [at(2, 0, 0.4, token(1, 2)), at(2, 1, 0.55, token(1, 2)), at(2, 0, 0.1)], 2);
  assert.deepEqual(s.boards.map((b) => b.wholePath), [false, true]);
  const [title, pays, only, lost] = says(s, "direct", 0);
  assert.deepEqual([title, pays], ['Buy "Yes" (outcome 0)', 'Each token pays one of the "C" tokens of the market above if this outcome is the answer, and nothing if it is not.']);
  assert.match(only, /^All of that only if "C" .*"Which way\?"/);
  assert.equal(lost, "If that does not happen, the tokens pay nothing. The other tokens of the sets that are made above stay in the wallet and pay their own part.");
  const whole = says(s, "direct", 0, 1);
  assert.deepEqual([whole[0], whole.at(-1)], ['Buy "Yes" (outcome 0), in the pools against sMONEY', "If that does not happen, the tokens pay nothing and all that was spent is lost."]);
  // the way of the money: sets above for a pool against their token, none for the other
  const b = s.boards[0], bet = betOf("direct", 0, b.prices)!, { held } = purse([], [ROOT, 100n * E18]), t = takes(s, b, bet, 5n * E18, freeOf(s.path, held));
  assert.deepEqual(moneyLines(s, b, bet, t, 1.25, held, freeOf(s.path, held)), [
    "5 sMONEY of new money leaves the wallet ($6.25), on this way:",
    '5 sMONEY make 5 complete sets of "Which way?", one token of each of its 4 outcomes',
    '5 "C" tokens of "Which way?": that buys outcome 0 here. The other tokens of the sets stay in the wallet',
  ]);
  const root = s.boards[1], straight = betOf("direct", 0, root.prices)!;
  assert.deepEqual(moneyLines(s, root, straight, takes(s, root, straight, 5n * E18, freeOf(s.path, held)), undefined, held, freeOf(s.path, held)), ["5 sMONEY of new money leaves the wallet (nothing says how much that is in dollars). It buys outcome 0 here."]);
  assert.equal(costLine(s, b, bet, { net: 5, tokens: 12, average: 5 / 12, slippage: 0.0417 }), 'COSTS    5 "C" tokens of the market above for 12 tokens, 0.4167 each. The pool\'s price is 0.4 and its fee 0.01%; the fill is 4.17% worse than that.');
});

test("what can be lost under an outcome that has to win, and under a number, whose token pays a share whatever happens", async () => {
  const under = async (above: Partial<FakeMarket>, board = 0) => {
    const s = await read([{ n: 1, outcomes: ["DOWN", "UP"], name: "Above", ...above }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 1 }], [at(1, 1, 0.4), at(2, 0, 0.4, token(1, 1)), at(2, 0, 0.16)], 2), { sides } = estimate(s, { own: "0=0.7", weight: "1", parentValue: "0.4" }), side = sides[board];
    const bet = betOf("direct", 0, side.board.prices)!, v = { net: 10, tokens: 25, average: 0.4, slippage: 0, edge: 0.3, gainUsd: 2, risk: 4, atWorst: 10 } as Verdict;
    return verdictLines(s, side, bet, v, worthOf(side.view, bet)!, 1.25).slice(3);
  };
  assert.deepEqual(await under({ template: 1, high: 10n * E18 }), ['LOSES    4 sMONEY ($5) if it goes wrong, with the "UP" tokens of the market above counted at the share that they are expected to pay.', '         If "UP" gets everything, this can lose 10 sMONEY.']);
  assert.deepEqual((await under({}))[0], "LOSES    4 sMONEY ($5) if it goes wrong, which can only happen when what this market depends on comes true.");
  // where nobody said what a token gets when several win, it was counted as a whole one, and no share was expected
  const whole = 'LOSES    4 sMONEY ($5) if it goes wrong, with each of the "UP" tokens of the market above counted as a whole sMONEY, the most that one can pay.';
  assert.equal((await under({ template: 3 }))[0], whole);
  const chain: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], template: 1, questions: [{}, {}], high: 10n * E18 }, { n: 2, template: 3, outcomes: ["DOWN", "UP"], parent: 1, slot: 0 }, { n: 3, outcomes: ["Yes", "No"], parent: 2, slot: 1 }], deep = await read(chain, [at(3, 0, 0.4, token(2, 1))], 3);
  const [side] = estimate(deep, { own: "0=0.7", weight: "1", parentValue: "0.1" }).sides, bet = betOf("direct", 0, side.board.prices)!, v = { net: 4, tokens: 10, average: 0.4, slippage: 0, edge: 0.3, gainUsd: 2, risk: 4, atWorst: 4 } as Verdict;
  assert.deepEqual(verdictLines(deep, side, bet, v, worthOf(side.view, bet)!, 1.25).slice(3), [whole]);
  // bought with the money itself, all of it is gone in every case but one
  assert.deepEqual((await under({}, 1))[0], "LOSES    4 sMONEY ($5) if it goes wrong.");
});

test("what came in and what went out names the tokens above, too: a sale brings some, and what was there already is used up", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: three, name: "Which way?" }, { n: 2, outcomes: ["Yes", "No"], name: "Then?", parent: 1, slot: 2 }, { n: 3, outcomes: ["On", "Off"], parent: 2, slot: 0 }];
  const done = async (n: number, route: Route, changes: Array<[slot: `${number}-${number}` | "money", number]>) => {
    const above = n === 1 ? ROOT : token(n - 1, n === 2 ? 2 : 0), s = await read(markets, [at(n, 0, 0.4, above), at(n, 1, 0.55, above)], n);
    const of = new Map(changes.map(([what, x]) => [(what === "money" ? ROOT : token(...(what.split("-").map(Number) as [number, number]))).toLowerCase(), BigInt(Math.round(1000 * x)) * 10n ** 15n]));
    return doneLine(s, betOf(route, 0, s.boards[0].prices)!, (t) => of.get(t.toLowerCase()) ?? 0n);
  };
  assert.equal(await done(2, "split", [["2-0", 3], ["2-2", 3], ["1-2", 1.65], ["money", -3]]), '3 "Yes" (outcome 0), 3 Invalid and 1.65 "C" tokens of the market above came in, and 3 sMONEY went out.');
  assert.equal(await done(2, "direct", [["2-0", 12], ["1-2", -5]]), '12 "Yes" (outcome 0) came in, and 5 "C" tokens of the market above went out.');
  assert.equal(await done(2, "direct", [["2-0", 12], ["1-2", -1], ["money", -4]]), '12 "Yes" (outcome 0) came in, and 4 sMONEY and 1 "C" tokens of the market above went out.');
  // two markets above: the farther one is called by its name
  assert.equal(await done(3, "direct", [["3-0", 12], ["2-0", -1], ["1-2", -2], ["money", -2]]), '12 "On" (outcome 0) came in, and 2 sMONEY, 1 "Yes" tokens of the market above and 2 "C" tokens of "Which way?" went out.');
  // the sales can bring more than the sets have cost
  assert.equal(await done(1, "split", [["1-0", 3], ["1-3", 3], ["money", 0.02]]), '3 "A" (outcome 0) and 3 Invalid came in, and 0.02 sMONEY came back.');
});
