/** What a wallet holds and what closing it brings, on made-up markets. Every number here can be worked out in one's head. */
import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { formatUnits } from "viem";
import { readBook, type Book } from "../src/book.js";
import { SEER_ADDRESSES } from "../src/config.js";
import { addr, withoutPauses } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ME = addr(0xa11ce), GNO = SEER_ADDRESSES[100].Collateral, OP = SEER_ADDRESSES[10].Collateral;
const e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
const num = (x: bigint) => Math.round(Number(formatUnits(x, 18)) * 1e6) / 1e6;
/** what the wallet holds: [market number, slot, amount] */
type Has = Array<[n: number, slot: number, amount: number]>;
const read = async (chain: 10 | 100, markets: FakeMarket[], pools: FakePool[], has: Has, ask = markets.map((m) => m.n), change?: (table: Record<string, unknown>) => void) => {
  const seer = withPools(fakeSeer(chain, markets), chain, pools, { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) });
  change?.(seer.table);
  return { seer, book: await readBook(seer.client, chain, ME, ask.map(market)) };
};
/** a position in short: market, rows [slot, in the wallet, from below, sold or cashed in, for how much], sets, own, root, left */
const short = (b: Book) => b.positions.map((p) => [Number(BigInt(p.s.market)), p.rows.map((r) => [r.slot, num(r.held), num(r.fromBelow), num(r.goes), num(r.brings)]), num(p.sets), num(p.ofOwn), num(p.ofRoot), num(p.stuck)]);
const total = (b: Book) => b.totals.map((t) => num(t.brings));
const yesNo: FakeMarket = { n: 1, outcomes: ["Yes", "No"] };
/** 2 hangs on "B" of 1 */
const two: FakeMarket[] = [{ n: 1, outcomes: ["A", "B", "C"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 1 }];

test("complete sets go back one for one, the rest is sold, and what nobody buys counts for nothing", async () => {
  const { book } = await read(100, [yesNo], [{ token: token(1, 0), quote: GNO, price: 0.3 }], [[1, 0, 5], [1, 1, 3], [1, 2, 2]]);
  assert.deepEqual(short(book), [[1, [[0, 5, 0, 3, 0.9], [1, 3, 0, 0, 0], [2, 2, 0, 0, 0]], 2, 0, 2.9, 1]]);
  assert.deepEqual(book.positions[0].rows.map((r) => r.why), [undefined, "it has no pool", undefined], "of Invalid nothing is left over");
  assert.deepEqual([total(book), book.unread, book.proposals], [[2.9], [], []]);
});

test("specks that a trade left are no position, and neither is a market in which nothing is held", async () => {
  const { book } = await read(100, [yesNo, { n: 2, outcomes: ["Yes", "No"] }], [], [[1, 0, 0.000001]]);
  assert.deepEqual([book.positions, book.totals], [[], []]);
});

test("what a child brings goes on in the market above: it completes sets there, and only the rest needs a buyer", async () => {
  const pools: FakePool[] = [{ token: token(2, 0), quote: token(1, 1), price: 0.5 }, { token: token(1, 1), quote: OP, price: 0.2 }];
  const { book } = await read(10, two, pools, [[2, 0, 8], [1, 0, 3], [1, 2, 3], [1, 3, 10]], [2]);
  // 8 Yes sell for 4 B; 3 of those make sets with A, C and Invalid; the last one sells for 0.2
  assert.deepEqual(short(book), [
    [2, [[0, 8, 0, 8, 4]], 0, 4, 0, 0],
    [1, [[0, 3, 0, 0, 0], [1, 0, 4, 1, 0.2], [2, 3, 0, 0, 0], [3, 10, 0, 0, 0]], 3, 0, 3.2, 7],
  ]);
  assert.deepEqual(total(book), [3.2]);
});

test("a token with pools against both kinds of money goes where it brings more in the end", async () => {
  const pools: FakePool[] = [{ token: token(2, 0), quote: token(1, 1), price: 0.5 }, { token: token(2, 0), quote: OP, price: 0.15 }, { token: token(1, 1), quote: OP, price: 0.2 }];
  const sold = async (has: Has, all = pools) => (await read(10, two, all, [[2, 0, 10], ...has], [2])).book;
  // by itself: 10 sell for 5 B, which are worth 1 here, or straight for 1.5
  const straight = await sold([]);
  assert.deepEqual([short(straight), total(straight)], [[[2, [[0, 10, 0, 10, 1.5]], 0, 0, 1.5, 0]], [1.5]]);
  assert.equal(straight.positions[0].rows[0].into.address, OP);
  // the wallet still has the other parts of the sets that B came from, so there each B is worth 1
  const joined = await sold([[1, 0, 5], [1, 2, 5], [1, 3, 5]]);
  assert.deepEqual([joined.positions.map((p) => [num(p.ofOwn), num(p.ofRoot)]), total(joined)], [[[5, 0], [0, 5]], [5]]);
  // nobody says what B is worth: then the money at hand counts, but not against what completes sets
  assert.deepEqual(total(await sold([], pools.slice(0, 2))), [1.5]);
  assert.deepEqual(total(await sold([[1, 0, 4], [1, 2, 4], [1, 3, 4]], pools.slice(0, 2))), [4]);
});

test("markets with the same tokens are one position", async () => {
  const twin: FakeMarket = { n: 5, outcomes: ["Yes", "No"] };
  const { book } = await read(100, [yesNo, twin], [{ token: token(1, 0), quote: GNO, price: 0.3 }], [[1, 0, 10]], [1, 5], (table) => {
    const key = Object.keys(table).find((k) => k.includes(".getMarket(") && k.toLowerCase().includes(market(5).slice(2).toLowerCase()))!;
    table[key] = { ...(table[key] as object), wrappedTokens: [0, 1, 2].map((i) => token(1, i)) };
  });
  assert.deepEqual([book.positions.map((p) => [p.s.market, p.twins]), total(book)], [[[market(1), [market(5)]]], [3]]);
});

test("a token of two markets that hang on each other the other way round is counted once", async () => {
  // 3: question 2 on the first outcome of 1; 4: question 1 on the first outcome of 2. "Both" is one and the same token.
  const markets: FakeMarket[] = [{ n: 1, outcomes: ["a", "b"] }, { n: 2, outcomes: ["c", "d"] }, { n: 3, outcomes: ["c", "d"], parent: 1, slot: 0 }, { n: 4, outcomes: ["a", "b"], parent: 2, slot: 0 }];
  const { book } = await read(10, markets, [{ token: token(3, 0), quote: OP, price: 0.25 }], [[3, 0, 8]], [3, 4], (table) => {
    const key = Object.keys(table).find((k) => k.includes(".getMarket(") && k.toLowerCase().includes(market(4).slice(2).toLowerCase()))!;
    table[key] = { ...(table[key] as object), wrappedTokens: [token(3, 0), token(4, 1), token(4, 2)] };
  });
  assert.deepEqual([short(book).map((p) => p[0]), total(book)], [[3], [2]]);
});

test("a settled market pays what its answer says, whatever its pools still offer", async () => {
  const shares: FakeMarket = { n: 1, outcomes: ["x", "y"], template: 1, questions: [{}, {}], payouts: [3, 1, 0] };
  const { book } = await read(100, [shares], [{ token: token(1, 0), quote: GNO, price: 0.01 }], [[1, 0, 4], [1, 1, 4], [1, 2, 1]]);
  assert.deepEqual(short(book), [[1, [[0, 4, 0, 4, 3], [1, 4, 0, 4, 1], [2, 1, 0, 1, 0]], 0, 0, 4, 0]]);
  assert.equal(book.positions[0].rows[2].why, "the answer pays it nothing");
});

test("a final answer counts before anybody has recorded it, in the market and in the one above it", async () => {
  const final = (answer: bigint) => ({ questions: [{ answer, finalAt: 1_700_000_000 }] }), has: Has = [[1, 0, 4], [1, 1, 3], [1, 2, 2]];
  const { book } = await read(100, [{ ...yesNo, ...final(0n) }], [{ token: token(1, 0), quote: GNO, price: 0.4 }], has);
  assert.deepEqual(short(book), [[1, [[0, 4, 0, 4, 4], [1, 3, 0, 3, 0], [2, 2, 0, 2, 0]], 0, 0, 4, 0]]);
  // 2 hangs on "B": that has won now, or lost
  const [above, child] = two, below: Has = [[2, 0, 6], [2, 1, 6], [2, 2, 6]], sold = async (answer: bigint) => total((await read(10, [{ ...above, ...final(answer) }, child], [], below, [2])).book);
  assert.deepEqual([await sold(1n), await sold(0n)], [[6], []]);
});

test("where the condition did not come true only a buyer with the root's money counts", async () => {
  const [above, child] = two, pools: FakePool[] = [{ token: token(2, 0), quote: token(1, 1), price: 0.5 }];
  const lost = [{ ...above, payouts: [1, 0, 0, 0] }, child], has: Has = [[2, 0, 6], [2, 1, 6], [2, 2, 6], [1, 0, 2]];
  const { book } = await read(10, lost, pools, has, [2]);
  assert.deepEqual([book.positions[0].rows.map((r) => [num(r.brings), r.why]), num(book.positions[0].sets), num(book.positions[0].stuck)], [[0, 1, 2].map(() => [0, "what this market depends on did not happen"]), 0, 0]);
  assert.deepEqual(total(book), [2], "the market above pays what is held of its winner");
  const buyer = await read(10, lost, [...pools, { token: token(2, 0), quote: OP, price: 0.01 }], has, [2]);
  assert.deepEqual(total(buyer.book), [2.06]);
});

test("of more than a pool takes, as much counts as it takes", async () => {
  const { book } = await read(100, [yesNo], [{ token: token(1, 0), quote: GNO, price: 0.5, takes: e(4) }], [[1, 0, 10]]);
  const [p] = book.positions, [row] = p.rows;
  assert.ok(Math.abs(num(row.goes) - 4) < 0.001 && Math.abs(num(row.brings) - 2) < 0.001 && Math.abs(num(p.stuck) - 6) < 0.001, JSON.stringify([num(row.goes), num(row.brings), num(p.stuck)]));
  assert.equal(row.why, "its pool does not take more");
});

test("a market that is not Seer's is named with the reason, and the others are counted; no answer at all is an error", async () => {
  const markets: FakeMarket[] = [yesNo, { n: 7, outcomes: ["Yes", "No"], from: false }];
  const { seer, book } = await read(100, markets, [{ token: token(1, 0), quote: GNO, price: 0.3 }], [[1, 0, 10], [7, 0, 10]]);
  assert.deepEqual([total(book), book.unread.map((u) => u.market)], [[3], [market(7)]]);
  assert.match(book.unread[0].why, /Seer/);
  for (const down of [true, (_: string, reads: readonly string[]) => reads.some((r) => r.includes(".balanceOf(" + ME.toLowerCase())), (_: string, reads: readonly string[]) => reads.some((r) => r.includes(".quoteExact"))]) {
    seer.down = down;
    await withoutPauses(() => assert.rejects(readBook(seer.client, 100, ME, [market(1)]), /RPC failed after/));
  }
});

test("proposals of which something is held are in it, by themselves", async () => {
  const proposals: FakeMarket[] = [1, 2].map((n) => ({ n, outcomes: ["Yes", "No"], from: /futarchy, binary/ }));
  const { book } = await read(100, proposals, [], [[2, 3, 1]]);
  assert.deepEqual([book.proposals.map((p) => p.market), book.positions, book.totals], [[market(2)], [], []]);
});

test("a list of markets in which nothing is held is read without their pools", async () => {
  const many: FakeMarket[] = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, outcomes: ["Yes", "No"] }));
  const { seer, book } = await read(100, many, [{ token: token(3, 0), quote: GNO, price: 0.5 }], [[3, 0, 1]]);
  const looked = new Set(seer.reads.filter((r) => r.includes(".poolByPair(")).flatMap((r) => r.split("(")[1].slice(0, -1).split(",")));
  assert.deepEqual([total(book), [...looked].sort()], [[0.5], [GNO, token(3, 0), token(3, 1), token(3, 2)].map((t) => t.toLowerCase()).sort()]);
});
