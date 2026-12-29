/** What the portfolio says about a position, in full and in short. Every number here can be worked out in one's head. */
import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { inFull, inShort, isOver } from "../src/book-text.js";
import { readBook, type Position } from "../src/book.js";
import { SEER_ADDRESSES } from "../src/config.js";
import { addr } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ME = addr(0xa11ce), GNO = SEER_ADDRESSES[100].Collateral;
const e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
async function book(markets: FakeMarket[], pools: FakePool[], has: Array<[n: number, slot: number, amount: number]>): Promise<Position[]> {
  const seer = withPools(fakeSeer(100, markets), 100, pools, { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) });
  return (await readBook(seer.client, 100, ME, markets.map((m) => market(m.n)))).positions;
}
const from = (lines: string[], start: RegExp) => lines.slice(lines.findIndex((l) => start.test(l))).map((l) => l.trim().replace(/ {2,}/g, " | "));

test("an open position: what each outcome would sell for now, what goes back as sets, and what nobody buys", async () => {
  const [p] = await book([{ n: 1, outcomes: ["Yes", "No"] }], [{ token: token(1, 0), quote: GNO, price: 0.3 }], [[1, 0, 5], [1, 1, 3], [1, 2, 2]]);
  assert.deepEqual(from(inFull(p), /^ +tokens/), [
    "tokens | from below | outcome",
    '5 | 0 "Yes": 3 sell for 0.9 sMONEY, 0.3 each (the pool\'s price is 0.3)',
    '3 | 1 "No": 1 bring nothing, because it has no pool',
    "2 | 2 Invalid: all in complete sets",
    "2 complete sets go back into 2 sMONEY",
    "CLOSED NOW it brings 2.9 sMONEY. 1 token that nobody buys now is left over",
  ]);
  assert.deepEqual(from(inShort(p), /^HOLDS/), ['HOLDS | 3 "Yes" (0.3 each), 1 "No" and 2 complete sets', "Closed now it brings 2.9 sMONEY. 1 token that nobody buys now is left over"]);
});

test("where everything that is missing for complete sets can be bought, the sum is said not to be all that unwind can get", async () => {
  const yesNo: FakeMarket = { n: 1, outcomes: ["Yes", "No"] }, yes = { token: token(1, 0), quote: GNO, price: 0.3 }, more = /losed now it brings (nothing|3 sMONEY)\. 20 tokens that nobody buys now are left over\. Buying back what is missing for complete sets can bring more: npm run unwind does that where it pays, and with --dry-run it says how much$/im;
  const [missing] = await book([yesNo], [yes], [[1, 1, 10], [1, 2, 10]]), [none] = await book([yesNo], [yes], [[1, 1, 10]]), [over] = await book([{ ...yesNo, payouts: [0, 1, 0] }], [yes], [[1, 1, 10], [1, 2, 10]]);
  for (const tell of [inFull, inShort]) {
    assert.match(tell(missing).join("\n"), more);
    assert.doesNotMatch(tell(none).join("\n"), /missing for complete sets/, "nobody sells Invalid");
    assert.doesNotMatch(tell(over).join("\n"), /missing for complete sets/, "it is settled");
  }
});

test("a sale that goes further down than unwind does by itself is told as one", async () => {
  const [p] = await book([{ n: 1, outcomes: ["Yes", "No"] }], [{ token: token(1, 0), quote: GNO, price: 0.3 }], [[1, 0, 10]]), sold = (each: number): Position => ({ ...p, rows: [{ ...p.rows[0], brings: e(10 * each) }] });
  for (const tell of [inFull, inShort]) {
    // the price goes from 0.3 to 0.255, and the mean of that is 0.2766
    assert.doesNotMatch(tell(sold(0.278)).join("\n"), /max-slippage/);
    assert.match(tell(sold(0.275)).join("\n"), /losed now it brings 3 sMONEY\. To sell all of that a price has to fall by more than 15%, and there npm run unwind stops unless --max-slippage says otherwise$/im);
  }
  // the pool's fee is part of the 15%, for unwind and here: with 1% the price itself goes to 0.2576, and the mean less the fee is 0.2752
  p.s.boards[0].best[0]!.fee = 0.01;
  assert.doesNotMatch(inFull(sold(0.2755)).join("\n"), /max-slippage/);
  assert.match(inFull(sold(0.2749)).join("\n"), /max-slippage/);
});

test("what a market hangs on is in every form, and its money is called by what it is", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 1, questions: [{ answer: 0n, finalAt: 4_000_000_000 }] }];
  const [child, parent] = await book(markets, [{ token: token(2, 0), quote: token(1, 1), price: 0.5 }], [[2, 0, 8], [1, 0, 3], [1, 2, 3]]);
  assert.match(inFull(child).join("\n"), /ONLY IF  "B" is the answer in "Market 1"/);
  const short = inShort(child).join("\n");
  assert.match(short, /\nONLY IF  "B" in "Market 1"\n/);
  assert.match(short, /\n +Somebody answered "Yes" /, "an answer that stands is worth a line, that there is none is not");
  assert.match(short, /\nHOLDS    8 "Yes" \(0\.5 each\)\n +Closed now it brings 4 "B" tokens of the market above$/);
  assert.match(inShort(parent).join("\n"), /HOLDS    1 "B" and 3 complete sets, with what comes back from below\n +Closed now it brings 3 sMONEY\. 1 token that nobody buys now/);
  assert.doesNotMatch(inShort(parent).join("\n"), /Nobody has answered/);
});

test("a settled market: what won is cashed in, what lost is said once, and a market where all lost has nothing left", async () => {
  const won: FakeMarket = { n: 1, outcomes: ["A", "B", "C"], payouts: [1, 0, 0, 0] };
  const [p] = await book([won], [], [[1, 0, 5], [1, 1, 3], [1, 2, 2]]);
  assert.equal(isOver(p), false);
  const lines = from(inFull(p), /^ +tokens/);
  assert.equal(lines[1], '5 | 0 "A": 5 pay 5 sMONEY');
  assert.match(lines[2], /^2 outcomes: worth nothing, because the answer pays them nothing$/);
  assert.equal(lines.at(-1), "It is settled: npm run redeem -- " + market(1) + " --chain 100");
  assert.match(inShort(p).join("\n"), /HOLDS    5 "A"\n +Closed now it brings 5 sMONEY\n +It is settled: npm run redeem/);
  assert.equal(inFull(p, true).filter((l) => /worth nothing|bring nothing/.test(l)).length, 2, "with --all each of them");
  const [over] = await book([won], [], [[1, 1, 3]]);
  assert.equal(isOver(over), true);
});

test("many outcomes: those with nothing over are one line, and in short only the largest are named", async () => {
  const outcomes = Array.from({ length: 12 }, (_, i) => "o" + i);
  const [p] = await book([{ n: 1, outcomes }], [], [...outcomes, "Invalid"].map((_, i) => [1, i, i < 8 ? 2 + i : 2]));
  const full = from(inFull(p), /^ +tokens/);
  assert.deepEqual([full.length, full[8]], [11, "6 more outcomes: all in complete sets"]);
  assert.match(inShort(p).join("\n"), /HOLDS    7 "o7", 6 "o6", 5 "o5", 4 "o4", 3 "o3", 3 tokens of 2 more outcomes and 2 complete sets\n/);
  // a sale at the bottom brings a little less than the sets above were made from: a speck of all the others stays
  const [rest] = await book([{ n: 1, outcomes }], [], [...outcomes, "Invalid"].map((_, i) => [1, i, i ? 2.0009 : 2])), said = from(inFull(rest), /^ +tokens/);
  assert.deepEqual([said.length, said[1], said[2]], [5, "2 | 0 \"o0\": all in complete sets", "12 more outcomes: 0.0009 of each bring nothing, because they have no pool"]);
  assert.equal(from(inFull(rest, true), /^ +tokens/).filter((l) => l.endsWith("0.0009 bring nothing, because it has no pool")).length, 12, "with --all each of them");
});
