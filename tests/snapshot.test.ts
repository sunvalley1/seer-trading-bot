import "./no-network.js";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { FUTARCHY, SEER_ADDRESSES, type ChainId } from "../src/config.js";
import { asItWillBe, mainBoard, readSnapshot, readSnapshots, readWallet, tokensOf, whyNoNew, type MarketSnapshot, type ProposalSnapshot, type Snapshot } from "../src/snapshot.js";
import { addr, withoutPauses, type FakeChain } from "./fake-chain.js";
import { E18, fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ME = addr(0xa11ce), OP = SEER_ADDRESSES[10].Collateral, GNO = SEER_ADDRESSES[100].Collateral;
const offline = globalThis.fetch;
let asked: string[] = [];
beforeEach(() => {
  asked = [];
  // Seer's site knows none of these markets, which is an answer
  globalThis.fetch = async (url) => (asked.push(String(url)), Response.json({ markets: [], count: 0 }));
});
afterEach(() => void (globalThis.fetch = offline));

const see = async (seer: FakeChain, chain: ChainId, n: number, o = {}) => (await readSnapshot(seer.client, chain, market(n), o)) as MarketSnapshot;
const yesNo: FakeMarket = { n: 1, outcomes: ["Yes", "No"] };
const near = (a: number | undefined, b: number, what = "") => assert.ok(a !== undefined && Math.abs(a - b) < 1e-6 * b, what + " " + a + " is not " + b);
const codes = (s: Snapshot) => s.state.notes.map((n) => n.level + " " + n.code);
/** Root 1, one answer of three; 2 on its slot 1, several answers of four; 3 a number on slot 2 of that. */
const three = (change: Record<number, Partial<FakeMarket>> = {}): FakeMarket[] =>
  [
    { n: 1, outcomes: ["A", "B", "C"] },
    { n: 2, outcomes: ["o0", "o1", "o2", "o3"], template: 3, parent: 1, slot: 1 },
    { n: 3, outcomes: ["DOWN", "UP"], template: 1, low: 0n, high: 100n * E18, parent: 2, slot: 2 },
  ].map((m) => ({ ...m, ...change[m.n] }));

// ---------------------------------------------------------------- one market

test("a market by itself: one board, and a price only where a pool has money at it", async () => {
  const seer = withPools(fakeSeer(100, [yesNo]), 100, [{ token: token(1, 0), quote: GNO, price: 0.3 }, { token: token(1, 1), quote: GNO, price: 0.6, liquidity: 0n }]);
  const s = await see(seer, 100, 1);
  assert.deepEqual([s.kind, s.type, s.name, s.outcomes, s.above, s.unit], ["market", "categorical", "Market 1", ["Yes", "No", "Invalid"], [], { ifTrue: 1, now: 1, most: 1 }]);
  assert.deepEqual([s.own, s.root], [{ address: GNO, symbol: "sMONEY", decimals: 18 }, { address: GNO, symbol: "sMONEY", decimals: 18 }]);
  assert.equal(s.boards.length, 1);
  const [b] = s.boards;
  near(b.prices[0], 0.3);
  assert.deepEqual([b.prices[1], b.prices[2], b.best[1], b.wholePath], [undefined, undefined, undefined, false], "what is left of a price in an empty pool is no price");
  assert.equal(b.pools[1].length, 1, "but the pool is there");
  assert.deepEqual([codes(s), whyNoNew(s, true), s.wallet], [[], undefined, undefined]);
});

test("three levels: pools against the parent's token and against the root's money are two boards, and what the levels above are worth", async () => {
  const pools: FakePool[] = [
    { token: token(3, 0), quote: token(2, 2), price: 0.45 },
    { token: token(3, 1), quote: token(2, 2), price: 0.5 },
    { token: token(3, 1), quote: OP, price: 0.04, tier: 3000 },
    { token: token(2, 2), quote: token(1, 1), price: 0.25 },
    { token: token(1, 1), quote: OP, price: 0.4, v4: true },
  ];
  const s = await see(withPools(fakeSeer(10, three()), 10, pools), 10, 3);
  assert.deepEqual([s.own.address, s.own.symbol, s.root.address], [token(2, 2), "T2_2", OP]);
  assert.deepEqual(s.boards.map((b) => [b.quote.address, b.wholePath, b.best.map((p) => p?.venue)]), [[token(2, 2), false, ["univ3", "univ3", undefined]], [OP, true, [undefined, "univ3", undefined]]]);
  [0.45, 0.5].forEach((p, i) => near(s.boards[0].prices[i], p));
  near(s.boards[1].prices[1], 0.04);
  assert.equal(s.boards[1].prices[0], undefined, "never filled in from the other board");
  assert.deepEqual(s.above.map((a) => [a.market, a.slot, a.token, a.type]), [[market(1), 1, token(1, 1), "categorical"], [market(2), 2, token(2, 2), "multi-select"]]);
  near(s.above[0].pays, 0.4);
  near(s.above[1].pays, 0.25);
  near(s.unit.now, 0.1);
  assert.equal(s.unit.ifTrue, undefined, "how many win above is not known, so neither is what a token pays then");
  assert.equal(mainBoard(s), s.boards[0]);
});

test("a level above that was settled is worth what it pays, and a token above may have a price in the root's money only", async () => {
  const s = await see(withPools(fakeSeer(10, three({ 1: { payouts: [0, 1, 0, 0] }, 2: { payouts: [0, 1, 1, 0, 0] } })), 10, [{ token: token(1, 1), quote: OP, price: 0.9 }]), 10, 3);
  assert.deepEqual([s.above.map((a) => a.pays), s.unit], [[1, 0.5], { ifTrue: 0.5, now: 0.5, most: 0.5 }]);
  const only = await see(withPools(fakeSeer(10, three()), 10, [{ token: token(2, 2), quote: OP, price: 0.07 }]), 10, 3);
  near(only.unit.now, 0.07);
  near(only.above[1].atRoot, 0.07);
  const dead = await see(withPools(fakeSeer(10, three({ 1: { payouts: [1, 0, 0, 0] } })), 10, [{ token: token(3, 0), quote: token(2, 2), price: 0.45 }]), 10, 3);
  assert.equal(dead.unit.now, 0);
  assert.deepEqual(codes(dead), ["stop dead"]);
  assert.match(whyNoNew(dead, false)!, /will never pay anything/);
});

test("the market as it will be once some trades are made is the one that is read then: prices, what the levels above are worth, and the wallet", async () => {
  const [one, two] = [token(1, 1), token(2, 2)], moves: Array<[FakePool["token"], FakePool["quote"], number, number]> = [[token(3, 0), two, 0.45, 0.52], [token(3, 1), OP, 0.04, 0.03], [two, one, 0.25, 0.3], [one, OP, 0.4, 0.45]];
  const world = (then: 0 | 1, change = {}) =>
    withPools(fakeSeer(10, three(change)), 10, [...moves.map(([t, quote, ...price]) => ({ token: t, quote, price: price[then] })), { token: token(3, 1), quote: two, price: 0.5 }, { token: two, quote: OP, price: 0.1 }], { of: ME, has: then ? { [OP]: 60n, [one]: 2n, [token(3, 0)]: 7n } : { [OP]: 100n, [one]: 5n } });
  const came: Record<string, bigint> = { [OP]: -40n, [one]: -3n, [token(3, 0)]: 7n };
  for (const change of [{}, { 1: { payouts: [0, 1, 0, 0] } }, { 1: { payouts: [1, 0, 0, 0] } }])
    for (const n of [1, 2, 3]) {
      const now = await see(world(0, change), 10, n, { account: ME }), read = await see(world(1, change), 10, n, { account: ME });
      const thought = asItWillBe(now, (t) => came[t] ?? 0n, (t, quote) => moves.find((m) => m[0] === t && m[1] === quote)?.[3]);
      const numbers = (s: MarketSnapshot) => [...s.boards.flatMap((b) => b.prices), ...s.above.flatMap((a) => [a.pays, a.atRoot]), s.unit.ifTrue, s.unit.now, s.unit.most];
      numbers(read).forEach((x, i) => (x ? near(numbers(thought)[i], x, "market " + n + ", number " + i) : assert.equal(numbers(thought)[i], x)));
      assert.deepEqual(tokensOf(now.path).map(thought.wallet!.held), tokensOf(now.path).map(read.wallet!.held));
      assert.notDeepEqual(numbers(read), numbers(now), "something has changed");
      assert.equal(asItWillBe(now, () => 1n, () => undefined).boards, now.boards, "where no price moves whoever compares sees it at once");
    }
});

test("what the wallet holds, on every level, and an error for what nobody asked about", async () => {
  const has = { "": 5n * E18, [OP]: 7n, [token(1, 1)]: 1n, [token(2, 2)]: 2n, [token(3, 0)]: 3n, [token(2, 4)]: 4n };
  const s = await see(withPools(fakeSeer(10, three()), 10, [], { of: ME, has }), 10, 3, { account: ME });
  const { held, native, account } = s.wallet!;
  assert.deepEqual([account, native, held(OP), held(token(1, 1)), held(token(2, 2)), held(token(3, 0)), held(token(2, 4)), held(token(3, 2))], [ME, 5n * E18, 7n, 1n, 2n, 3n, 4n, 0n]);
  assert.throws(() => held(token(9, 0)), /Nobody asked how much of/);
});

// ---------------------------------------------------------------- many markets

test("many markets at once, in the same order: what they share is read once, and what is wrong with one stays with that one", async () => {
  const children = Array.from({ length: 40 }, (_, i): FakeMarket => ({ n: 10 + i, outcomes: ["DOWN", "UP"], template: 1, low: 0n, high: 100n * E18, parent: 1, slot: i % 3 }));
  const seer = withPools(fakeSeer(10, [{ n: 1, outcomes: ["A", "B", "C"] }, ...children, { n: 90, outcomes: ["Yes"], from: false }, { n: 91, outcomes: [] }]), 10, [...children.map((c): FakePool => ({ token: token(c.n, 0), quote: token(1, c.slot!), price: 0.5 })), { token: token(1, 0), quote: OP, price: 0.2 }], { of: ME, has: { [token(12, 1)]: 5n } });
  const list = [90, 11, 91, ...children.map((c) => c.n), 11];
  const got = await readSnapshots(seer.client, 10, list.map(market), { account: ME });
  assert.deepEqual(got.map((s) => (s instanceof Error ? 0 : Number(BigInt(s.market)))), list.map((n) => (n >= 90 ? 0 : n)));
  assert.match((got[0] as Error).message, /None of Seer's factories on Optimism made/);
  assert.match((got[2] as Error).message, /makes no sense/);
  const c = got[4] as MarketSnapshot;
  near(c.boards[0].prices[0], 0.5);
  assert.equal((got[5] as MarketSnapshot).wallet!.held(token(12, 1)), 5n);
  assert.ok(seer.requests.length < 45, "requests: " + seer.requests.length);
  const twice = seer.reads.filter((r, i) => seer.reads.indexOf(r) < i && /getpool\(/i.test(r));
  assert.deepEqual(twice, [], "no pool is looked for twice");
  assert.deepEqual(await readSnapshots(seer.client, 10, []), []);
});

test("an outage is an error for all, never an empty pool or an empty wallet; a silent site is a note, and nobody asks it on the way out", async () => {
  const seer = withPools(fakeSeer(100, [yesNo]), 100, [{ token: token(1, 0), quote: GNO, price: 0.3 }]);
  for (const what of [/\.poolByPair/, /\.globalState/, /\.balanceOf/, /\.symbol/]) {
    seer.down = (_, reads) => reads.some((r) => what.test(r));
    await withoutPauses(() => assert.rejects(see(seer, 100, 1, { account: ME }), /RPC failed after/, String(what)));
  }
  seer.down = false;
  asked = [];
  await see(seer, 100, 1, { leaving: true });
  assert.deepEqual(asked, []);
  await see(seer, 100, 1);
  assert.equal(asked.length, 1);
  globalThis.fetch = offline;
  const s = await see(seer, 100, 1);
  assert.deepEqual([codes(s), whyNoNew(s, true)], [["note site-silent"], undefined]);
  assert.deepEqual(codes(await see(seer, 100, 1, { leaving: true })), []);
  seer.down = true;
  await withoutPauses(() => assert.rejects(readWallet(seer.client, 100, ME, [GNO]), /the wallet's balances on Gnosis: RPC failed after/));
});

// ---------------------------------------------------------------- whether a position may be opened

test("nothing is opened where there is nothing to trade, and it is said which of three it is", async () => {
  const why = async (...pools: Array<Partial<FakePool>>) => {
    const s = await see(withPools(fakeSeer(8453, [yesNo]), 8453, pools.map((p) => ({ token: token(1, 0), quote: SEER_ADDRESSES[8453].Collateral, price: 0.4, ...p }))), 8453, 1);
    assert.equal(whyNoNew(s, true), whyNoNew(s, false));
    return whyNoNew(s, false);
  };
  assert.match((await why())!, /^Nobody has made a pool for this market/);
  assert.match((await why({ liquidity: 0n }))!, /^There is no money in this market's pools now/);
  const leftover: Partial<FakePool> = { price: 1, tier: 3000, holds: [0n, E18 / 40n] };
  assert.match((await why(leftover, { ...leftover, token: token(1, 1) }))!, /^There is nothing left to buy/);
  assert.equal(await why({ holds: [0n, E18] }), undefined, "one can still sell into it");
  assert.equal(await why({ holds: [E18, 0n] }), undefined);
  assert.equal(await why({ v4: true }), undefined, "what is in a v4 pool cannot be read");
  assert.equal(await why({ liquidity: 0n }, { tier: 500 }), undefined, "one of two is enough");
});

test("where it comes from and where it stands count before the pools, and what only a person may decide is refused when nobody looks", async () => {
  const on = async (chain: ChainId, m: Partial<FakeMarket>, money = SEER_ADDRESSES[chain].Collateral) => await see(withPools(fakeSeer(chain, [{ ...yesNo, ...m }]), chain, [{ token: token(1, 0), quote: money, price: 0.4 }]), chain, 1);
  const answered = await on(100, { questions: [{ answer: 0n, finalAt: 4e9 }] });
  assert.equal(whyNoNew(answered, false), undefined);
  assert.match(whyNoNew(answered, true)!, /^Somebody answered "Yes"/);
  assert.match(whyNoNew(await on(100, { payouts: [1, 0, 0] }), false)!, /is settled/);
  assert.match(whyNoNew(await on(100, { from: /test/ }), false)!, /test site/);
  const circles = await on(100, { from: /Circles/ }, addr(777));
  assert.deepEqual([circles.root.address, circles.root.symbol], [addr(777), "COIN"]);
  assert.equal(whyNoNew(circles, false), undefined);
  assert.match(whyNoNew(circles, true)!, /cannot tell what that is worth in dollars/);
});

// ---------------------------------------------------------------- proposals

const PROPOSAL: FakeMarket = { n: 1, outcomes: ["Yes", "No"], from: /futarchy, binary/ };
const PICK: FakeMarket = { n: 1, outcomes: ["Red", "Blue", "None"], from: /futarchy, categorical/ };
const prop = async (seer: FakeChain, n = 1, o = {}, chain: ChainId = 100) => (await readSnapshot(seer.client, chain, market(n), o)) as ProposalSnapshot;

test("a Yes/No proposal: four tokens, no Invalid, and prices in units of its money whatever that counts in", async () => {
  const names = { [addr(501).toLowerCase()]: ["GOLD", 18], [addr(502).toLowerCase()]: ["COINS", 6] } as Record<string, [string, number]>;
  const seer = withPools(fakeSeer(100, [PROPOSAL]), 100, [{ token: token(1, 0), quote: token(1, 2), price: 1500, decimals: [18, 6] }], { of: ME, has: { [token(1, 3)]: 9n, [addr(502)]: 8n } }, names);
  const s = await prop(seer, 1, { account: ME });
  assert.deepEqual([s.family, s.slots, s.answers, s.slotNames, s.invalidPays, s.hasInvalidSlot, s.router], ["binary", 2, ["Yes", "No"], ["Yes", "No (or Invalid)"], 1, false, FUTARCHY[100]!.binary!.router]);
  assert.deepEqual([s.asset, s.money], [{ address: addr(501), symbol: "GOLD", decimals: 18 }, { address: addr(502), symbol: "COINS", decimals: 6 }]);
  assert.deepEqual([s.assetTokens, s.moneyTokens], [[token(1, 0), token(1, 1)], [token(1, 2), token(1, 3)]]);
  near(s.boards[0].prices[0], 1500);
  assert.deepEqual([s.pools[1], s.boards.length, s.boards[0].wholePath], [undefined, 1, false]);
  assert.deepEqual([s.wallet!.held(token(1, 3)), s.wallet!.held(addr(502)), s.wallet!.held(token(1, 0))], [9n, 8n, 0n]);
  assert.deepEqual([s.finalized, s.winningSlot, whyNoNew(s, true)], [false, undefined, undefined]);
});

test("a proposal with several answers that hangs on another one: Invalid is last on both sides, and the levels carry the slot above", async () => {
  const money = SEER_ADDRESSES[100].Collateral; // money is the first of the two here, so the two sides change places
  const seer = withPools(fakeSeer(100, [{ ...PICK, money: [money, addr(502)] }, { ...PICK, n: 2, outcomes: ["Up", "Down"].concat("Same"), parent: 1, slot: 1, money: [money, addr(502)], questions: [{ answer: 2n, finalAt: 1_700_000_000 }] }]), 100, [{ token: token(2, 3), quote: token(2, 0), price: 2 }]);
  const s = await prop(seer, 2);
  assert.deepEqual([s.family, s.reversed, s.slots, s.slotNames, s.invalidPays, s.asset.address, s.money.address], ["categorical", true, 4, ["Up", "Down", "Same", "Invalid"], 3, addr(502), money]);
  assert.deepEqual(s.levels, [
    { proposal: market(1), assetTokens: [token(1, 3), token(1, 4), token(1, 5), token(1, 7)], moneyTokens: [token(1, 0), token(1, 1), token(1, 2), token(1, 6)] },
    { proposal: market(2), parentSlot: 1, assetTokens: [token(2, 3), token(2, 4), token(2, 5), token(2, 7)], moneyTokens: [token(2, 0), token(2, 1), token(2, 2), token(2, 6)] },
  ]);
  near(s.boards[0].prices[0], 2);
  assert.deepEqual([s.finalized, codes(s)], [true, ["stop final"]]);
  assert.match(whyNoNew(s, false)!, /The answer is final: "Same"/);
});

test("a proposal that is not built like Seer's is not touched, and an old one can only be left", async () => {
  const why = async (m: FakeMarket, more: Record<string, unknown> = {}, ...others: FakeMarket[]) => {
    const seer = withPools(fakeSeer(100, [m, ...others]), 100, []);
    Object.assign(seer.table, more);
    return (await readSnapshots(seer.client, 100, [market(m.n)]))[0];
  };
  const says = (x: Snapshot | Error, words: RegExp) => (assert.ok(x instanceof Error), assert.match(x.message, words));
  says(await why({ ...PROPOSAL, money: [addr(501), addr(501)] }), /is made from .* twice/);
  says(await why({ ...PROPOSAL, from: /futarchy, categorical/ }), /has 2 ways to end, which is not how Seer's categorical proposals are built/);
  says(await why(PROPOSAL, { [addr(601) + ".conditionalTokens"]: addr(9) }), /keeps its tokens somewhere else than Seer's others/);
  says(await why({ ...PICK, n: 2, parent: 1, slot: 0 }, {}, { ...PICK, money: [addr(501), addr(503)] }), /hangs together with .*, which is of another kind or made from other money/);
  const old = await why({ ...PROPOSAL, from: /first version/ });
  assert.ok(!(old instanceof Error) && old.kind === "futarchy");
  assert.match(whyNoNew(old, false)!, /a futarchy factory that Seer no longer uses/);
});

test("a pool of a proposal with a little of dear money in it is no leftover", async () => {
  const s = await prop(withPools(fakeSeer(100, [PROPOSAL]), 100, [{ token: token(1, 0), quote: token(1, 2), price: 0.001, holds: [0n, E18 / 50n] }]));
  assert.equal(whyNoNew(s, false), undefined);
});
