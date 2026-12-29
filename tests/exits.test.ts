/** Out of a market and up through the ones above it, on made-up markets: what is cashed in, what is put together, what waits. */
import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, formatUnits, type Address, type Hex } from "viem";
import { SEER_ADDRESSES } from "../src/config.js";
import { carryOut, cashIn, dependents, joinRule, stateLines, upLines, upSteps, waiting, wayUp, Work, worthless, type UpStep } from "../src/exits.js";
import { asRecorded, judgeState } from "../src/market-state.js";
import { readPath } from "../src/path.js";
import { findRedeemable } from "../src/redeem-sweep.js";
import { readWallet } from "../src/snapshot.js";
import { seerRouter } from "../src/trade.js";
import { addr, withoutPauses } from "./fake-chain.js";
import { fakeSeer, market, purse, token, TOO_SOON, withPools, type FakeMarket } from "./fake-seer.js";

const ME = addr(0xa11ce), GNO = SEER_ADDRESSES[100].Collateral;
const e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n, num = (x: bigint) => Math.round(Number(formatUnits(x, 18)) * 1e4) / 1e4;
type Has = Array<[n: number, slot: number, amount: number]>;
const held = (has: Has) => purse(has.map(([n, slot, x]) => [n, slot, e(x)])).held;
/** in short: [what, level, slots or "sets", amounts, what comes] */
const short = (ups: UpStep[]) => ups.map((u) => (u.kind === "redeem" ? ["redeem", u.level, u.slots, u.amounts.map(num), num(u.expect)] : ["join", u.level, "sets", num(u.amount), num(u.amount)]));
/** 1 has 2 below its first outcome, and that one 3 below its second */
const three = (...payouts: Array<number[] | undefined>): FakeMarket[] => [{ n: 1, outcomes: ["A", "B"], payouts: payouts[0] }, { n: 2, outcomes: ["C", "D"], parent: 1, slot: 0, payouts: payouts[1] }, { n: 3, outcomes: ["Yes", "No"], parent: 2, slot: 1, payouts: payouts[2] }];
const pathTo = async (markets: FakeMarket[], n = markets.at(-1)!.n) => readPath(fakeSeer(100, markets).client, 100, market(n));

test("everything that is settled is cashed in with the market, and what comes of it goes on in the one above", async () => {
  const all = await pathTo(three([1, 0, 0], [0, 1, 0], [1, 0, 0]));
  assert.deepEqual(short(wayUp(all, held([[3, 0, 5], [3, 1, 5], [2, 1, 1], [1, 0, 2], [1, 1, 9]]), 2, () => false)), [["redeem", 2, [0], [5], 5], ["redeem", 1, [1], [6], 6], ["redeem", 0, [0], [8], 8]]);
  // the one in the middle is open: what comes out below stops there, and what is held above is cashed in all the same
  const open = await pathTo(three([1, 0, 0], undefined, [1, 0, 0])), has = held([[3, 0, 5], [2, 0, 4], [2, 2, 4], [1, 0, 2]]);
  assert.deepEqual(short(wayUp(open, has, 2, () => false)), [["redeem", 2, [0], [5], 5], ["redeem", 0, [0], [2], 2]]);
  // with its sets put together four of them go on up to the money
  assert.deepEqual(short(wayUp(open, has, 2, () => true)), [["redeem", 2, [0], [5], 5], ["join", 1, "sets", 4, 4], ["redeem", 0, [0], [6], 6]]);
});

test("below an outcome that lost nothing is touched, and it is said that it is worth nothing", async () => {
  const p = await pathTo(three([1, 0, 0], [1, 0, 0], [1, 0, 0])), has = held([[3, 0, 5], [2, 1, 5], [2, 0, 1], [1, 1, 3]]);
  assert.deepEqual(short(wayUp(p, has, 2, () => true)), [["redeem", 1, [0], [1], 1], ["redeem", 0, [0], [1], 1]]);
  assert.deepEqual(worthless(p, has), ['5.0000 "Yes" in "Market 3"', '5.0000 "D" in "Market 2"', '3.0000 "B" in "Market 1"']);
  assert.deepEqual(waiting(p, has), []);
  // what its own answer pays is not what a token brings, and an open market says so in a line of its own
  const says = async (x: number[] | undefined, up: number[]) => { const q = await pathTo(three([1, 0, 0], up, x)); return stateLines(judgeState(q, "nothing"), q); };
  assert.deepEqual(await says([3, 1, 0], [1, 0, 0]), ['This market is settled: it pays "Yes" 75% and "No" 25%. But it depends on an outcome that did not happen, so its tokens are worth nothing.']);
  assert.deepEqual(await says([3, 1, 0], [0, 1, 0]), ['This market is settled: it pays "Yes" 75% and "No" 25%.']);
  const open = await says(undefined, [1, 0, 0]);
  assert.ok(open.length === 2 && !/worth nothing/.test(open[0]) && /got nothing there\. So the tokens of this market will never pay anything\.$/.test(open[1]), JSON.stringify(open));
});

test("an answer that is final counts although nobody has told the market yet, and telling it comes first", async () => {
  const past = 1_700_000_000, markets: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], questions: [{ answer: 0n, finalAt: past }] }, { n: 2, outcomes: ["C", "D"], parent: 1, slot: 0, questions: [{ answer: 1n, finalAt: past }] }];
  const { path, record } = asRecorded(await pathTo(markets)), again = asRecorded(path);
  assert.deepEqual([path.levels.map((l) => l.payouts), [...record].sort()], [[[1n, 0n, 0n], [0n, 1n, 0n]], [0, 1]]);
  assert.deepEqual([again.path, [...again.record].sort()], [path, [0, 1]], "asked once more it says the same");
  const ups = wayUp(path, held([[2, 1, 3]]), 1, () => false), steps = upSteps(100, path, ups, record, "sDAI");
  assert.deepEqual(steps.map((s) => [s.functionName, s.label]), [
    ["resolve", "record the answer of this market"],
    ["redeemPositions", 'redeem 3.0000 D for 3.0000 "A" tokens of the market above'],
    ["resolve", "record the answer of the market above"],
    ["redeemPositions", "redeem 3.0000 A for 3.0000 sDAI"],
  ]);
  assert.deepEqual([steps[0].address, steps[1].args], [market(2), [GNO, market(2), [1n], [e(3)]]], "the root's money is the first argument on every level");
  assert.match(upLines(path, ups, record, "sDAI")[0], /^cash in 3\.0000 "D" of "Market 2": 3\.0000 "A" tokens of the market above\. Its answer is final and nobody has recorded it yet, so that is done first$/);
  // the answer above is final and says B: then everything below is lost, whatever its own market says
  markets[0].questions = [{ answer: 1n, finalAt: past }];
  const lost = asRecorded(await pathTo(markets)).path;
  assert.deepEqual([lost.dead, short(wayUp(lost, held([[2, 1, 3], [1, 1, 2]]), 1, () => false))], [1, [["redeem", 0, [1], [2], 2]]]);
  // these can still change, or were closed before they could be answered
  for (const q of [{ answer: 0n, finalAt: 4_000_000_000 }, { answer: TOO_SOON, finalAt: past }, { answer: 0n, finalAt: past, disputed: true }, {}]) {
    markets[0].questions = [q];
    assert.equal(asRecorded(await pathTo(markets)).path.levels[0].payouts, undefined, JSON.stringify(q, (_, v) => String(v)));
  }
});

test("of many outcomes that pay, at most thirty go into one transaction, and the answer is recorded once", async () => {
  const n = 70, p = asRecorded(await pathTo([{ n: 1, outcomes: Array.from({ length: n }, (_, i) => "o" + i), template: 1, questions: Array.from({ length: n }, (_, i) => ({ answer: BigInt(i + 1), finalAt: 1_700_000_000 })) }]));
  const steps = upSteps(100, p.path, wayUp(p.path, held(Array.from({ length: n }, (_, i) => [1, i, 1])), 0, () => false), p.record, "sDAI");
  assert.deepEqual(steps.map((s) => [s.functionName, s.takes.length]), [["resolve", 0], ["redeemPositions", 30], ["redeemPositions", 30], ["redeemPositions", 10]]);
});

const PURSE = { of: ME, has: {} as Record<string, bigint> };
/** A chain with a wallet on it; what a test needs of Work besides reading is not here. */
async function wallet(markets: FakeMarket[], has: Has, n: number, signer: object = {}, by?: object) {
  const seer = withPools(fakeSeer(100, markets), 100, [], { ...PURSE, has: Object.fromEntries(has.map(([m, slot, x]) => [token(m, slot), e(x)])) }), path = await readPath(seer.client, 100, market(n));
  const work = new Work(seer.client, 100, { mode: "key", address: ME, walletClient: () => { throw new Error("nothing is sent here"); }, ...signer } as never, await readWallet(seer.client, 100, ME, [path.collateral, ...path.levels.flatMap((l) => l.tokens)]), by as never); // prettier-ignore
  return { seer, path, work };
}

test("sets above are put together unless something else in the wallet hangs on them, at any depth", async () => {
  const markets: FakeMarket[] = [...three(), { n: 4, outcomes: ["x", "y"], parent: 1, slot: 1 }, { n: 5, outcomes: ["x", "y"], parent: 4, slot: 0 }, { n: 6, outcomes: ["x", "y"], parent: 1, slot: 1, payouts: [1, 0, 0] }];
  const sets: Has = [[2, 0, 2], [2, 1, 2], [2, 2, 2], [1, 0, 1], [1, 1, 4], [1, 2, 4]], levels = async (more: Has, args: object = {}, signer?: object) => {
    const { path, work } = await wallet(markets, [...sets, ...more], 3, signer), rule = await joinRule(work, path, work.held, { _: [], ...args });
    return [[1, 0].filter(rule.join), rule.notes.length];
  }; // prettier-ignore
  assert.deepEqual(await levels([]), [[1, 0], 0]);
  assert.deepEqual(await levels([[5, 1, 3]]), [[1], 1], "5 hangs on 4, and that one on 1");
  assert.deepEqual(await levels([[6, 1, 3]]), [[1, 0], 0], "6 is settled, so nothing is made for it any more");
  // three sets of 1 can be put together here
  assert.deepEqual(await levels([[5, 2, 3]]), [[1, 0], 0], "in 5 only Invalid is left, which stays behind when somebody gets out");
  assert.deepEqual([await levels([[5, 1, 0.2]]), await levels([[5, 1, 0.1]])], [[[1], 1], [[1, 0], 0]], "and so little of another outcome is what a trade left over");
  assert.deepEqual(await levels([[5, 1, 3]], { join: true }), [[1, 0], 0]);
  assert.deepEqual(await levels([], { "no-join": true }), [[], 0]);
  const { path, work, seer } = await wallet(markets, [...sets, [5, 1, 3], [3, 0, 1]], 2);
  assert.deepEqual((await dependents(seer.client, 100, path, ME)).map((d) => [d.name, [...d.levels].sort()]), [["Market 3", [0, 1]], ["Market 5", [0]]]);
  // nobody could be asked: they are put together, because that loses nothing
  seer.down = (_, reads) => reads.some((r) => r.includes(".allMarkets"));
  await withoutPauses(async () => {
    const rule = await joinRule(work, path, work.held, { _: [] });
    assert.deepEqual([rule.join(0), rule.notes.length], [true, 1]);
  });
});

test("a person is not asked fourteen times for sets that can wait", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: Array.from({ length: 12 }, (_, i) => "o" + i) }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }], has: Has = Array.from({ length: 13 }, (_, i) => [1, i, 1]);
  for (const [signer, joins] of [[{ mode: "metamask" }, false], [{ mode: "metamask", batch: async () => [] }, true], [{ mode: "key" }, true]] as const) {
    const { path, work } = await wallet(markets, has, 2, signer), rule = await joinRule(work, path, work.held, { _: [] });
    assert.equal(rule.join(0), joins, JSON.stringify(signer));
    if (!joins) assert.match(rule.notes[0], /stay as they are: your wallet would ask you 14 times\. To put them together all the same: --join$/);
  }
});

test("what is missing in approvals is asked for once, for all steps together, and counted down", async () => {
  const { seer, path, work } = await wallet(three([1, 0, 0], [0, 1, 0], [1, 0, 0]), [[3, 0, 5], [2, 1, 1], [1, 0, 2]], 3), router = seerRouter(100);
  for (const t of path.levels.flatMap((l) => l.tokens)) seer.table[t + ".allowance(" + ME + "," + router + ")"] = 0n;
  seer.table[token(1, 0) + ".allowance(" + ME + "," + router + ")"] = e(100);
  const steps = upSteps(100, path, wayUp(path, work.held, 2, () => false), new Set(), "sDAI"), asked = seer.requests.length;
  assert.deepEqual((await work.approvals([...steps, steps[0]])).map((c) => [c.label, c.address, c.args]), [["approve Yes -> Seer Router", token(3, 0), [router, e(10)]], ["approve D -> Seer Router", token(2, 1), [router, e(6)]]]);
  await work.approvals(steps);
  assert.equal(seer.requests.length, asked + 1, "all of them in one request, and only once");
});

test("what may have happened is never tried again; what surely did not is looked at anew, twice", async () => {
  const quiet = console.log;
  /** how often it was sent, how often the wallet was read again, and what it ended with */
  const goes = async (...ends: Array<string | undefined>) => {
    let sends = 0, looks = 0;
    const sim = { supported: true, results: [{ label: "merge", ok: true, gasUsed: 100_000n }], firstFailure: -1, gasUsed: 100_000n, changes: {} };
    const work = { sent: 1, offered: 1, moved: true, client: {}, chainId: 100, signer: { address: ME }, asksForEach: false, check: async () => ({ sim, calls: [{}] }), lookAgain: async () => void looks++, send: async () => { const e = ends[sends++]; if (e) throw new Error(e); } } as unknown as Work; // prettier-ignore
    const tries = { failed: 0 }, one = () => carryOut(work, [], { tries, tokens: [], dryRun: false });
    console.log = () => {};
    try {
      let done = false;
      while (!done) done = await one();
      return [sends, looks, "done"];
    } catch (e) {
      return [sends, looks, (e as Error).message];
    } finally {
      console.log = quiet;
    }
  };
  await withoutPauses(async () => {
    assert.deepEqual(await goes("merge reverted", undefined), [2, 1, "done"]);
    const [sends, looks, text] = await goes("merge reverted", "merge reverted", "merge reverted");
    assert.deepEqual([sends, looks], [3, 2]);
    assert.match(String(text), /^merge reverted\n1 transaction before that went through, so a part of it is done\. Run the same command again: it goes on with what the wallet holds then\.$/);
    for (const e of ["Transaction 0x12 was submitted, but its receipt could not be verified.", "Transaction 0x12 never happened: it was cancelled", '"merge" was sent (0x12) and is not confirmed after 5 minutes: the network has it', 'Your wallet did not say whether it has sent "merge": timeout.', 'the signer page stopped while waiting for "merge" (fetch failed); start it again with npm run signer', 'the signer page was restarted; "merge" was lost'])
      assert.deepEqual(await goes(e), [1, 0, e]);
    for (const e of ["User rejected the request.", 'You said no to "merge" in your wallet, so it was not sent.']) assert.deepEqual((await goes(e)).slice(0, 2), [1, 0]);
    // the same a moment later, however often it is tried
    for (const e of ['not enough XDAI for the network fee of "merge": the wallet has 0.0000100 and must hold 0.000363 XDAI to be allowed to send it', '1 transaction(s) of this wallet are still waiting, and "merge" would wait behind them, so it was not sent. Try again in a few minutes.', "The total cost (gas * gas fee + value) of executing this transaction exceeds the balance of the account."])
      assert.deepEqual((await goes(e)).slice(0, 2), [1, 0], e);
  });
});

test("somebody else was quicker: nothing is left to do, and that was no dry run", async () => {
  const quiet = console.log, has = token(1, 0) + ".balanceOf(" + ME + ")";
  const goes = async (dryRun: boolean) => {
    let taken = () => {};
    const one = async () => {
      taken();
      throw new Error('"redeem" would fail now, so it was not sent: the wallet has less than that');
    };
    const { seer, path, work } = await wallet([{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }], [[1, 0, 2]], 1, { walletClient: () => ({}) }, { one });
    seer.table[token(1, 0) + ".allowance(" + ME + "," + seerRouter(100) + ")"] = e(9);
    taken = () => void (seer.table[has] = 0n);
    work.check = async (steps) => ({ calls: steps, sim: { supported: true, results: [], firstFailure: -1, gasUsed: 1n, changes: { [GNO.toLowerCase()]: e(2) } } }) as never;
    work.planned = 1;
    console.log = () => {};
    await cashIn({ work, path, read: async () => path, args: { _: [], "dry-run": dryRun }, money: { symbol: "sMONEY" } }).finally(() => (console.log = quiet));
    return [work.sent, num(work.held(token(1, 0))), work.idle(dryRun)];
  };
  await withoutPauses(async () => {
    assert.deepEqual(await goes(false), [0, 0, true]);
    assert.deepEqual(await goes(true), [0, 2, false]);
  });
});

test("when it breaks off, what happened before is told as it was: a permission moves nothing, and a transaction that failed was sent all the same", async () => {
  const quiet = console.log, again = " Run the same command again: it goes on with what the wallet holds then.";
  /** The three redemptions of a path, each with a permission before it; the n-th transaction ends with `why`. */
  const goes = async (n: number, why: string, mode = "metamask", waits = true) => {
    let asked = 0;
    const one = async (_w: unknown, _c: unknown, _id: number, call: { address: Address; functionName: string }, label: string, log: (l: string) => void) => {
      const last = ++asked === n;
      if (!last || waits) log("  submitted " + label.padEnd(37) + " 0x" + "1".repeat(64));
      if (last) throw new Error(why);
      return { changes: call.functionName === "approve" ? {} : { [GNO.toLowerCase()]: e(1) } };
    };
    const { seer, path, work } = await wallet(three([1, 0, 0], [0, 1, 0], [1, 0, 0]), [[3, 0, 5], [2, 1, 1], [1, 0, 2]], 3, { mode, walletClient: () => ({}) }, { one });
    for (const t of path.levels.flatMap((l) => l.tokens)) seer.table[t + ".allowance(" + ME + "," + seerRouter(100) + ")"] = 0n;
    const steps = upSteps(100, path, wayUp(path, work.held, 2, () => false), new Set(), "sDAI");
    work.check = async () => ({ calls: [], sim: { supported: true, results: [], firstFailure: -1, gasUsed: 1n, changes: {} } }) as never;
    console.log = () => {};
    try {
      await carryOut(work, steps, { tries: { failed: 2 }, tokens: [], dryRun: false });
      return [work.sent, "done"];
    } catch (x) {
      return [work.sent, (x as Error).message];
    } finally {
      console.log = quiet;
    }
  };
  const rejected = "User rejected the request.", failed = "Transaction 0x" + "1".repeat(64) + " reverted";
  await withoutPauses(async () => {
    assert.deepEqual(await goes(0, ""), [6, "done"]);
    assert.deepEqual(await goes(1, rejected, "metamask", false), [0, "You said no in your wallet.\nNothing was sent."]);
    assert.deepEqual(await goes(3, rejected, "metamask", false), [2, "You said no in your wallet.\n2 transactions were sent, but nothing has moved: only the network fees are gone." + again]);
    assert.deepEqual(await goes(1, failed, "key"), [0, failed + "\n1 transaction was sent, but nothing has moved: only the network fees are gone." + again]);
    assert.deepEqual(await goes(5, failed, "key"), [4, failed + "\n4 transactions before that went through, so a part of it is done." + again]);
  });
});

test("a wallet that takes many calls with one confirmation: one transaction for all, or one for each, and when it stops in between that is told", async () => {
  const quiet = console.log, again = " Run the same command again: it goes on with what the wallet holds then.", hash = (i: number): Hex => `0x${String(i).padStart(64, "0")}`;
  const pays = (x: number) => ({ address: GNO, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: addr(9), to: ME } }), data: encodeAbiParameters([{ type: "uint256" }], [e(x)]) });
  /** `sends`: how many of the calls it sends one by one; 0: all of them in one transaction, -1: and that one is named for each call. `says`: the page itself tells that it stopped. */
  const goes = async (outcomes: number, sends: number, says = false) => {
    const markets: FakeMarket[] = outcomes ? [{ n: 1, outcomes: Array.from({ length: outcomes }, (_, i) => "o" + i), payouts: [...Array(outcomes).fill(1), 0] }] : three([1, 0, 0], [0, 1, 0], [1, 0, 0]);
    const has: Has = outcomes ? Array.from({ length: outcomes }, (_, i) => [1, i, 1]) : [[3, 0, 5], [2, 1, 1], [1, 0, 2]], receipts = new Map<Hex, object>(), lists: number[] = [];
    const batch = async (calls: Array<{ to: Address; label: string }>) => {
      const from = receipts.size, all = sends > 0 ? calls.slice(0, sends).map((c) => ({ to: c.to, logs: c.label.startsWith("redeem") ? [pays(1)] : [] })) : [{ to: ME, logs: [pays(1)] }];
      lists.push(calls.length);
      all.forEach((r, i) => receipts.set(hash(from + i), { ...r, status: "success", transactionHash: hash(from + i) }));
      const hashes = all.map((_, i) => hash(from + i));
      if (says) throw Object.assign(new Error("Your wallet has sent some of them."), { hashes });
      return sends < 0 ? calls.map(() => hashes[0]) : hashes;
    };
    const { seer, path, work } = await wallet(markets, has, outcomes ? 1 : 3, { mode: "metamask", batch });
    Object.assign(seer.client, { waitForTransactionReceipt: async ({ hash: h }: { hash: Hex }) => receipts.get(h) });
    for (const t of path.levels.flatMap((l) => l.tokens)) seer.table[t + ".allowance(" + ME + "," + seerRouter(100) + ")"] = 0n;
    work.check = async () => ({ calls: [], sim: { supported: true, results: [], firstFailure: -1, gasUsed: 1n, changes: {} } }) as never;
    console.log = () => {};
    const end = await carryOut(work, upSteps(100, path, wayUp(path, work.held, path.levels.length - 1, () => false), new Set(), "sDAI"), { tries: { failed: 2 }, tokens: [], dryRun: false }).then(() => "done", (x: Error) => x.message).finally(() => (console.log = quiet));
    return [lists, work.offered, num(work.change(GNO)), end];
  };
  await withoutPauses(async () => {
    assert.deepEqual(await goes(0, 0), [[6], 1, 1, "done"]);
    assert.deepEqual(await goes(0, -1), [[6], 1, 1, "done"], "counted once");
    assert.deepEqual(await goes(0, 6), [[6], 6, 3, "done"]);
    assert.deepEqual(await goes(0, 5), [[6], 5, 2, 'Your wallet has sent 5 of the 6 transactions, up to "redeem 6.0000 D for 6.0000 "A" tokens of the market above", and not the others.\n5 transactions before that went through, so a part of it is done.' + again]);
    assert.deepEqual(await goes(0, 1), [[6], 1, 0, 'Your wallet has sent 1 of the 6 transactions, up to "approve Yes -> Seer Router", and not the others.\n1 transaction was sent, but nothing has moved: only the network fees are gone.' + again]);
    assert.deepEqual(await goes(0, 5, true), [[6], 5, 2, "Your wallet has sent some of them.\n5 transactions before that went through, so a part of it is done." + again]);
    // 40 outcomes that pay: 40 permissions and two redemptions, not more than thirty at once
    assert.deepEqual(await goes(40, 0), [[30, 12], 2, 2, "done"]);
  });
});

// ---------------------------------------------------------------- what the queue looks for

/** The index as it answers about this wallet; a token of market 9 is one that no market is known for. */
const index = (has: Has) => {
  globalThis.fetch = (async (url: unknown, init: { body: string }) => {
    if (!String(url).includes("graphql")) throw new Error("a test tried to reach " + url);
    const { query } = JSON.parse(init.body) as { query: string };
    if (query.includes("TokenBalance")) return Response.json({ data: { TokenBalance: has.map(([n, slot, x]) => ({ token: token(n, slot).toLowerCase(), balance: String(e(x)), account: ME.toLowerCase(), chainId: "100" })), _meta: [{ progressBlock: 1, isReady: true }] } });
    return Response.json({ data: { OutcomeTokenMarket: has.filter(([n]) => n !== 9).map(([n, slot]) => ({ token: token(n, slot).toLowerCase(), market: { address: market(n) } })) } });
  }) as typeof fetch;
};
const sweep = async (markets: FakeMarket[], has: Has, change?: (table: Record<string, unknown>) => void) => {
  const seer = withPools(fakeSeer(100, markets), 100, [], { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) });
  change?.(seer.table);
  index(has);
  const r = await findRedeemable(seer.client, 100, ME);
  return { found: r.found.map((f) => [Number(BigInt(f.market)), f.expected, f.conditional]), worthless: r.worthless, unread: r.unread.map((u) => Number(BigInt(u.market))) };
};

test("one line for each way up: a market above is named by itself only when nothing below leads to it", async () => {
  // 3 pays into 2, 2 into 1, and 1 in money: one run from 3 does it all, with what is held above
  assert.deepEqual(await sweep(three([1, 0, 0], [0, 1, 0], [1, 0, 0]), [[3, 0, 5], [2, 1, 1], [1, 0, 2]]), { found: [[3, 8, false]], worthless: [], unread: [] });
  // the lowest one is open: the others start at 2
  assert.deepEqual((await sweep(three([1, 0, 0], [0, 1, 0]), [[3, 0, 5], [2, 1, 1], [1, 0, 2]])).found, [[2, 3, false]]);
  // the one in the middle is open: what comes of 3 stops there, and the same run cashes in what is held of 1
  assert.deepEqual((await sweep(three(undefined, undefined, [1, 0, 0]), [[3, 0, 5]])).found, [[3, 5, true]]);
  assert.deepEqual((await sweep(three([1, 0, 0], undefined, [1, 0, 0]), [[3, 0, 5], [1, 0, 2]])).found, [[3, 2, false]]);
  // two markets on the same outcome: the money that both bring is not counted twice
  const both: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }, ...[2, 3].map((n) => ({ n, outcomes: ["Yes", "No"], parent: 1, slot: 0, payouts: [1, 0, 0] }))];
  const { found } = await sweep(both, [[2, 0, 5], [3, 0, 7], [1, 0, 1]]);
  assert.deepEqual([found.length, found.reduce((a, [, x]) => a + Number(x), 0)], [2, 13]);
});

test("tokens that lost are named and left alone, and a market that makes no sense does not hide the others", async () => {
  assert.deepEqual(await sweep([{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }, { n: 2, outcomes: ["C", "D"], payouts: [0, 1, 0] }, { n: 3, outcomes: ["E"], from: false }], [[1, 1, 4], [2, 1, 6], [3, 0, 1], [9, 0, 2]]), { found: [[2, 6, false]], worthless: ["Market 1"], unread: [3] });
  // below an outcome that lost
  assert.deepEqual(await sweep(three([0, 1, 0], undefined, [1, 0, 0]), [[3, 0, 5], [1, 1, 2]]), { found: [[1, 2, false]], worthless: ["Market 3"], unread: [] });
});

test("the index is silent: Seer's site names what is over, also where nobody has recorded the answer, and a proposal is named by itself", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], questions: [{ answer: 1n, finalAt: 1_700_000_000 }] }, { n: 2, outcomes: ["C", "D"], payouts: [1, 0, 0] }, { n: 3, outcomes: ["E", "F"] }], has: Has = [[1, 1, 3], [2, 0, 4], [3, 0, 5]];
  const seer = withPools(fakeSeer(100, markets), 100, [], { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) }), asked: string[] = [];
  const row = (n: number, finalizeTs: number, payoutReported: boolean) => ({ id: market(n), chainId: 100, type: "Generic", marketName: "Market " + n, wrappedTokens: [0, 1, 2].map((i) => token(n, i)), finalizeTs, payoutReported });
  globalThis.fetch = (async (url: unknown) => {
    asked.push(String(url));
    if (String(url).includes("graphql")) return new Response("Internal Server Error", { status: 500 });
    return Response.json({ markets: [row(1, 1_700_000_000, false), row(2, 1_700_000_000, true), row(3, 33_260_976_000, false)], count: 3 });
  }) as typeof fetch;
  const r = await withoutPauses(() => findRedeemable(seer.client, 100, ME));
  assert.deepEqual([r.found.map((f) => [Number(BigInt(f.market)), f.expected]).sort(), r.unread, r.proposals], [[[1, 3], [2, 4]], [], []]);
  assert.ok(asked.some((u) => u.includes("graphql")) && asked.some((u) => u.includes("markets-search")));
  // the index knows of a proposal: what it pays is another question, but nobody may believe that there is nothing
  const both: FakeMarket[] = [{ n: 1, outcomes: ["Yes", "No"], from: /futarchy, binary/ }, { n: 2, outcomes: ["C", "D"], payouts: [1, 0, 0] }], own: Has = [[1, 0, 3], [2, 0, 4]];
  const two = withPools(fakeSeer(100, both), 100, [], { of: ME, has: Object.fromEntries(own.map(([n, slot, x]) => [token(n, slot), e(x)])) });
  index(own);
  const s = await findRedeemable(two.client, 100, ME);
  assert.deepEqual([s.found.map((f) => Number(BigInt(f.market))), s.unread, s.proposals], [[2], [], [market(1)]]);
});

test("markets with the same tokens are one way, and one whose answer nobody recorded is found too", async () => {
  const twins: FakeMarket[] = [1, 2].map((n) => ({ n, outcomes: ["A", "B"], payouts: [1, 0, 0] }));
  const r = await sweep(twins, [[1, 0, 4], [2, 0, 0.0000001]], (table) => {
    const key = Object.keys(table).find((k) => k.includes(".getMarket(") && k.toLowerCase().includes(market(2).slice(2).toLowerCase()))!;
    table[key] = { ...(table[key] as object), wrappedTokens: [0, 1, 2].map((i): Address => token(1, i)) };
  });
  assert.deepEqual([r.found.length, r.found[0][1]], [1, 4]);
  assert.deepEqual((await sweep([{ n: 1, outcomes: ["A", "B"], questions: [{ answer: 1n, finalAt: 1_700_000_000 }] }], [[1, 1, 3]])).found, [[1, 3, false]]);
});
