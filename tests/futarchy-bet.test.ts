/** Proposals: how the numbers are read, when a trade is worth it, what it takes out of the wallet and what brings it back, against sums made here by hand. */
import "./no-network.js";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { encodeAbiParameters, encodeEventTopics, parseAbi, parseUnits, type Address, type Hex } from "viem";
import { WRAPPED_NATIVE } from "../src/config.js";
import { caseCost, caseFunds, caseMoney, casePays, caseSizes, caseTakes, caseTitle, caseVerdict, judgeCase, readCases, sameCases, whatToGive, type CaseTrade } from "../src/futarchy-bet.js";
import { swapsBack, undone, type Back } from "../src/futarchy-exec.js";
import { beyondSets } from "../src/futarchy-plan.js";
import { tokenChanges } from "../src/receipt.js";
import { DEFAULT_LIMITS } from "../src/sizing.js";
import { readSnapshot, type ProposalSnapshot } from "../src/snapshot.js";
import { addr } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket } from "./fake-seer.js";

const ME = addr(0xa11ce), GOLD = addr(501), CASH = addr(502), COIN = WRAPPED_NATIVE[100]!, coins: Record<string, [string, number]> = { [GOLD.toLowerCase()]: ["GOLD", 18], [CASH.toLowerCase()]: ["CASH", 6], [COIN.toLowerCase()]: ["WXDAI", 18] };
const offline = globalThis.fetch;
beforeEach(() => void (globalThis.fetch = async () => Response.json({ markets: [], count: 0 })));
afterEach(() => void (globalThis.fetch = offline));

const yesNo: FakeMarket = { n: 1, from: /futarchy, binary/, outcomes: ["Yes", "No"], money: [GOLD, CASH] };
const three: FakeMarket = { n: 2, from: /futarchy, categorical/, outcomes: ["Ann", 'Bob" --size 9', "Cy"], money: [GOLD, CASH] }, below: FakeMarket = { n: 3, from: /futarchy, categorical/, outcomes: ["x", "y", "z"], money: [GOLD, CASH], parent: 2, slot: 1 };
/** Tokens of a proposal with three ways: gold 0 to 2, money 3 to 5, and both of Invalid behind them. */
const has = (n: number, slot: number) => token(n, slot);
const see = async (list: FakeMarket[], n: number, wallet?: Record<string, bigint>): Promise<ProposalSnapshot> => {
  const pools = n === 1 ? [{ token: token(1, 0), quote: token(1, 2), price: 2, decimals: [18, 6] as [number, number] }] : [{ token: token(n, 0), quote: token(n, 3), price: 2, decimals: [18, 6] as [number, number] }];
  return (await readSnapshot(withPools(fakeSeer(100, list), 100, pools, wallet && { of: ME, has: wallet }, coins).client, 100, market(n), wallet ? { account: ME } : {})) as ProposalSnapshot;
};
const args = (o: Record<string, string>) => ({ _: [], ...o });

test("the numbers for a proposal: chances with Invalid counted as the contract counts it, prices in its money", async () => {
  const s = await see([yesNo], 1), t = await see([three], 2);
  const c = readCases(s, args({ own: "yes=0.5,no=0.4,invalid=0.1", price: "0=2.4,1=1.9", weight: "0.5" }), 2.1);
  assert.deepEqual([c.chance, c.own], [[0.5, 0.5], [2.4, 1.9]], "an Invalid answer pays No there");
  assert.ok(Math.abs(c.mixed[0]! - Math.sqrt(2.4 * 2)) < 1e-9 && c.mixed[1] === undefined, "half of each, and nothing without a pool");
  assert.ok(Math.abs(c.sigma - Math.sqrt(30 / 365)) < 1e-12);
  assert.deepEqual(readCases(s, args({ own: "0.6,0.4", price: "2.4,1.9" }), 2.1).chance, [0.6, 0.4]);
  assert.deepEqual(readCases(t, args({ own: "0.5,0.3,0.1,0.1", impact: "+10,-5%,0" }), 2).own.map((x) => Number(x!.toFixed(9))), [2.2, 1.9, 2]);
  assert.deepEqual(readCases(t, args({ own: "Cy=0.2", price: "cy=2" })).chance, [undefined, undefined, 0.2]);
  assert.equal(sameCases(t, args({ own: 'Ann=0.5,invalid=0.1,Bob" --size 9=0.2', price: "ann=2.4", vol: "0.8" }), readCases(t, args({ own: 'Ann=0.5,invalid=0.1,Bob" --size 9=0.2', price: "ann=2.4", vol: "0.8" }))), '--own "0=0.5,invalid=0.1,1=0.2" --price "0=2.4" --weight 0.25 --vol 0.8', "what a stranger wrote as a name never stands in a command");
});

test("numbers for a proposal that can mean something else are refused, with the right form", async () => {
  const s = await see([yesNo], 1), t = await see([three], 2), no = (x: ProposalSnapshot, typed: Record<string, string>, why: RegExp, spot?: number) => assert.throws(() => readCases(x, args(typed), spot), why);
  no(s, { own: "0.6,0.4" }, /^Error: It is not said what one GOLD is worth if an answer wins\. Give two things for each answer/);
  no(s, { price: "2.4,1.9" }, /^Error: It is not said how likely each answer is\. Give two things/);
  no(s, { own: "0.6,0.4", price: "2,2", impact: "3,3" }, /Give --price or --impact, not both/, 2);
  no(s, { own: "0.6,0.4", impact: "3,3" }, /nothing says that reliably now: give --price, in CASH for one GOLD\.$/);
  no(s, { own: "0.6,0.6", price: "2,2" }, /add up to 1\.2, and only one answer wins/);
  no(t, { own: "0.5,0.2,0.1,0.1", price: "2,2,2" }, /add up to 0\.9 with Invalid as the last, and one of these always happens/);
  no(t, { own: "0=0.5", price: "2,2" }, /this proposal has 3 answers besides Invalid, and you gave 2 numbers/);
  no(t, { own: "0=0.5", price: "invalid=2" }, /Invalid has no pool and no price, because everything comes back then/);
  no(t, { own: "0=0.5", price: "0=2,ann=2" }, /outcome 0 was given twice/);
  no(t, { own: "0=0.5", price: "Dan=2" }, /"Dan=2" does not say which answer it is for/);
  no(t, { own: "0=0.5", price: "0=0" }, /"0" is not a number that fits here/);
  // dollars, or the other way round: the plain price is 2 CASH for one GOLD
  for (const price of ["0=0.5", "0=2000"]) no(t, { own: "0=0.5", price }, /For outcome 0 you say (0\.5|2000) CASH for one GOLD, and the plain price says 2\. A price here is how much CASH one GOLD costs, not dollars and not the other way round\.$/, 2);
  no(t, { own: "0=0.5", price: "0=2", vol: "80" }, /--vol is how far GOLD moves in a year as a part of its price: write 0\.8 for 80%, not 80\.$/);
  assert.match(whatToGive(s, 2), /its chance, --own "0=0\.4,1=0\.55", and what one GOLD is worth in CASH if that answer wins, --price "0=2\.16,1=1\.94"/);
  // a pool can be out of date by twenty times, so its price is no example of what somebody may say
  assert.match(whatToGive(s), / if that answer wins, --price "0=<CASH>,1=<CASH>"\.$/);
});

test("a proposal that hangs on something: everything comes back when that does not come true, so each number is the chance of both together", async () => {
  const s = await see([three, below], 3), price = "2.4,1.9,2";
  assert.match(whatToGive(s), /^Give two things for each answer you have a view on: the chance that what this proposal depends on comes true and that answer wins, both together, --own "0=0\.15,1=0\.2", and what one GOLD is worth/);
  // 0.30 for what it depends on, and 0.4, 0.3, 0.2 and 0.1 after that: a whole list that does not add up to 1
  assert.deepEqual(readCases(s, args({ own: "0.12,0.09,0.06,0.03", price })).chance, [0.12, 0.09, 0.06]);
  // the chances once it has come true would make every gain more than three times too large
  for (const own of ["0.4,0.3,0.2,0.1", "0=0.4,1=0.3,2=0.28"]) assert.throws(() => readCases(s, args({ own, price })), /^Error: Your chances add up to (1|0\.98), which says that what this proposal depends on is as good as certain\. Each has to be the chance of both together, that it comes true and that this answer wins: multiply each of them by the chance that it comes true\. If that chance really is so high, give only the answer that you have the clearest view on\.$/, own);
  // 0.98 for what it depends on and 0.6 after that: one answer alone says it, and nobody can take that for something else
  assert.deepEqual(readCases(s, args({ own: "0=0.588", price: "0=2.4" })).chance, [0.588, undefined, undefined]);
  // once it has come true it is a proposal like any other
  const on = await see([{ ...three, payouts: [0, 1, 0, 0] }, below], 3);
  assert.match(whatToGive(on), /a view on: its chance, --own "0=0\.4,1=0\.55"/);
  assert.deepEqual(readCases(on, args({ own: "0.4,0.3,0.2,0.1", price })).chance, [0.4, 0.3, 0.2]);
  assert.throws(() => readCases(on, args({ own: "0.12,0.09,0.06,0.03", price })), /add up to 0\.3 with Invalid as the last, and one of these always happens/);
});

test("what a trade in a proposal costs is said beside the plain price, and how far it is from that: a person says yes to this line", async () => {
  const s = await see([yesNo], 1), says = (average: number, spot?: number, side: "buy" | "sell" = "buy") => caseCost(s, side, { size: 1, tokens: 1 / average, average, slippage: 0.005 }, average / 1.005, 0.003, spot).split(" worse than that.")[1];
  assert.equal(says(0.004021, 2.4779e-4), " Without any condition one costs about 2.4779e-4, and here it is about 16 times that.");
  assert.deepEqual([says(2.16, 2), says(1.9, 2, "sell"), says(2, 2), says(2)], [" Without any condition one costs about 2, and here it is 8% more.", " Without any condition one costs about 2, and here it is 5% less.", " Without any condition one costs about 2, and here it is as much.", ""]);
});

const buy: CaseTrade = { side: "buy", price: 2, mixed: 2.4, fee: 0.01, chance: 0.4, sigma: 0.3, limits: { ...DEFAULT_LIMITS, bankroll: 100 }, atRisk: 0, usd: 1.25, gasUsd: 0.02, asset: "GOLD", money: "CASH" }, sell: CaseTrade = { ...buy, side: "sell", mixed: 1.6 }, any: CaseTrade = { ...buy, limits: { ...buy.limits, minTradeUsd: 0 } };

test("a trade in a proposal gains only when its answer wins, and what it puts at stake is limited", () => {
  // 10 of the money for 4.8 gold: 2.0833 for one, and the pool with its fee would ask 2.0202
  const v = judgeCase(buy, { size: 10, bought: 4.8, spends: 10 }), edge = (4.8 * 2.4) / 10 - 1;
  assert.ok(v.ok, v.why);
  assert.ok(Math.abs(v.edge - edge) < 1e-12 && Math.abs(v.gainUsd - (0.4 * 10 * edge * 1.25 - 0.02)) < 1e-12 && Math.abs(v.slippage - (10 / 4.8 / (2 / 0.99) - 1)) < 1e-12);
  // 5 gold for 9.5 of the money, and they are worth 8 then
  const w = judgeCase(sell, { size: 5, bought: 9.5, spends: 10 });
  assert.ok(w.ok && Math.abs(w.edge - (9.5 / 8 - 1)) < 1e-12 && Math.abs(w.risk - 8) < 1e-12 && Math.abs(w.gainUsd - (0.4 * 1.5 * 1.25 - 0.02)) < 1e-12, w.why);
  const no = (t: CaseTrade, fill: { size: number; bought: number; spends: number }, why: RegExp) => { const x = judgeCase(t, fill); assert.ok(!x.ok); assert.match(x.why, why); }; // prettier-ignore
  no(buy, { size: 10, bought: 4.1, spends: 10 }, /^One GOLD costs 2\.439 CASH here and is worth 2\.4 by your number and the pool's together: no gain\.$/);
  no(buy, { size: 10, bought: 4.3, spends: 10 }, /that is 3\.2% in your favour, and 5% is the least\.$/);
  no({ ...buy, mixed: 9 }, { size: 10, bought: 4.1, spends: 10 }, /^At this size the fill is 20\.7\d% worse than the pool's price, over the limit of 15%\.$/);
  no(buy, { size: 21, bought: 10.2, spends: 21 }, /^It puts 21 CASH at stake, and 20 is the most \(20% of the bankroll for one answer\)\.$/);
  no({ ...buy, atRisk: 15 }, { size: 10, bought: 4.9, spends: 10 }, /and 5 is the most \(20% of the bankroll for one answer, less what is at stake there already\)/);
  // a coin that moves a lot: a quarter of 0.176 / (1.176 ** 2 + 0.176 ** 2), the mean gain over the mean of its square, is less than a fifth
  no({ ...buy, sigma: 1 }, { size: 10, bought: 4.9, spends: 10 }, /and 3\.112 is the most \(25% of the Kelly stake/);
  no(buy, { size: 0.1, bought: 0.049, spends: 0.1 }, /^This trade puts in \$0\.12, and \$0\.50 is the least for a trade \(MIN_TRADE\)\.$/);
  assert.ok(judgeCase(buy, { size: 1, bought: 0.49, spends: 0 }).ok, "what is there for that answer already is money in the case that it wins, the only one that this is about");
  no(any, { size: 0.1, bought: 0.049, spends: 0.1 }, /^The expected gain is \$0\.0088 and the gas in and out costs \$0\.02: at least \$0\.01 has to be left\.$/);
  no({ ...buy, gasUsd: 0.2 }, { size: 1.5, bought: 0.735, spends: 1.5 }, /./);
  no({ ...buy, gasUsd: 0.06 }, { size: 1, bought: 0.49, spends: 0 }, /^It spends nothing new, so the expected gain of \$0\.088 has to be 3 times the gas of \$0\.06\.$/);
  assert.equal(judgeCase({ ...buy, gasUsd: 0.06 }, { size: 1, bought: 0.49, spends: 0.05 }).ok, true, "a few new cents beside what is there: the gas is a part of all of it");
  // tokens for this answer that are there already: the least for a trade is about new money
  const there = { size: 0.3, bought: 0.147, spends: 0 };
  assert.equal(judgeCase({ ...buy, gasUsd: 0.0026 }, there).ok, true);
  no({ ...buy, gasUsd: 0.0027 }, there, /^It spends nothing new and puts in less than \$0\.50 \(MIN_TRADE\), so the expected gain of \$0\.0264 has to be 10 times the gas of \$0\.0027\.$/);
  no({ ...buy, gasUsd: 0.0001 }, { ...there, spends: 0.3 }, /^This trade puts in \$0\.37, and \$0\.50 is the least for a trade \(MIN_TRADE\)\.$/);
});

test("the sizes to try reach from what pays for the gas to what limits, wallet and pool allow", () => {
  const { sizes } = caseSizes(buy, { funds: 12, depth: 50 });
  assert.equal(sizes.length, 12);
  assert.ok(sizes.every((x, i) => !i || x > sizes[i - 1]) && sizes[11] === 12, sizes.join());
  assert.equal(sizes[0], 0.4, "half a dollar, where one of the money is $1.25");
  assert.ok(caseSizes(any, { funds: 12, depth: 50 }).sizes[0] < 0.4);
  assert.equal(caseSizes(buy, { funds: 0.35, depth: 50 }).why, "At most $0.43 can go in here, and $0.50 is the least for a trade (MIN_TRADE).");
  assert.equal(caseSizes(buy, { funds: 100, depth: 50 }).sizes.at(-1), 20);
  assert.equal(caseSizes(buy, { funds: 100, depth: 3 }).sizes.at(-1), 3);
  assert.equal(caseSizes(sell, { funds: 100, depth: 100 }).sizes.at(-1), 12.5, "20 of the money are 12.5 gold at 1.6");
  for (const [t, room, why] of [
    [{ ...buy, chance: 0 }, {}, /no chance/], [{ ...buy, mixed: 2 }, {}, /no gain\.$/], [buy, { funds: 0 }, /^The wallet has no CASH for it\.$/], [{ ...buy, atRisk: 20 }, {}, /^Nothing more may be put at stake here/], [buy, { depth: 0.01 }, /would gain \$0\.00\d+ and the gas/],
  ] as Array<[CaseTrade, object, RegExp]>) assert.match(caseSizes(t, { funds: 100, depth: 50, ...room }).why ?? "", why); // prettier-ignore
});

test("what a trade takes: what is there for that answer first, then sets, level by level, and the chain's own coin where that is the money", async () => {
  const u = (x: string) => parseUnits(x, 6), s = await see([three, below], 3, { [CASH]: u("50"), [has(2, 4)]: u("4"), [has(3, 3)]: u("1") });
  const t = caseTakes(s, "buy", 0, u("10"), s.wallet!);
  assert.deepEqual([t.splits.map((x) => [x.level, x.amount]), t.plain, t.wrap, t.missing], [[[0, u("5")], [1, u("9")]], u("5"), 0n, 0n]);
  assert.equal(caseFunds(s, "buy", 0, s.wallet!), u("55"));
  assert.deepEqual(caseMoney(s, "buy", 0, u("10"), t, 1.01), [
    "5 CASH of new money leaves the wallet ($5.05).",
    '1 CASH tokens for "x" are there already and are used.',
    "5 CASH make one token for each of the 4 ways that the proposal above can end.",
    "9 CASH tokens of the proposal above make one token for each of the 4 ways that this proposal can end.",
    'The CASH tokens for "x" are swapped, and the others stay in the wallet: they pay the CASH back if another answer wins.',
  ]);
  assert.equal(caseTakes(s, "buy", 0, u("60"), s.wallet!).missing, u("5"));
  assert.deepEqual(casePays(s, "sell", 2), ['If "z" wins, you have the CASH and the GOLD is gone. If it does not win, the GOLD comes back in full, and there is no CASH.', 'All of that only if "Bob\' --size 9" wins in the proposal "Proposal 2" (`' + market(2) + "`).", "If that does not happen, the GOLD comes back as well."]);
  // of two answers without a token for Invalid one is paid then, and whoever trades there has to know which
  assert.deepEqual(casePays(await see([yesNo], 1), "buy", 1), ['If "No (or Invalid)" wins, you have the GOLD and the CASH is gone. If it does not win, the CASH comes back in full, and there is no GOLD.']);
  assert.equal(caseTitle(s, "sell", 2), 'Sell GOLD for CASH for the case that "z" wins (outcome 2)');
  const own = await see([{ ...three, money: [GOLD, COIN] }], 2, { "": parseUnits("3", 18), [COIN]: parseUnits("1", 18) }), w = caseTakes(own, "buy", 0, parseUnits("3", 18), own.wallet!), over = caseTakes(own, "buy", 0, parseUnits("5", 18), own.wallet!);
  assert.deepEqual([w.wrap, w.missing], [parseUnits("2", 18), 0n]);
  assert.deepEqual([over.wrap, over.missing], [parseUnits("2.9", 18), parseUnits("1.1", 18)], "a tenth of the coin stays for the fees");
});

test("what is there already: the rest of a sale's sets is no purchase in the other cases", async () => {
  const s = await see([three], 2, { [has(2, 1)]: 5n, [has(2, 2)]: 5n, [has(2, 6)]: 5n, [has(2, 3)]: 9n }), y = await see([yesNo], 1, { [has(1, 0)]: 5n, [has(1, 3)]: 9n });
  assert.deepEqual([0, 1, 2].map((i) => [beyondSets(s, i, "buy"), beyondSets(s, i, "sell")]), [[0n, 9n], [0n, 0n], [0n, 0n]]);
  assert.deepEqual([0, 1].map((i) => [beyondSets(y, i, "buy"), beyondSets(y, i, "sell")]), [[5n, 0n], [0n, 9n]], "the same two tokens are a purchase at Yes and a sale at No");
});

/** A wallet in every case of a proposal, trading at fixed prices without fees. */
class Books {
  asset: bigint[];
  money: bigint[];
  constructor(readonly prices: number[], slots: number) {
    [this.asset, this.money] = [Array(slots).fill(0n), Array(slots).fill(0n)];
  }
  worth = (i: number, x: bigint) => (this.prices[i] === undefined ? undefined : (x * BigInt(Math.round(this.prices[i] * 1000))) / 1000n);
  trade(side: "buy" | "sell", i: number, gold: bigint) {
    const paid = this.worth(i, gold)!, [out, into] = side === "buy" ? [this.money, this.asset] : [this.asset, this.money], [goes, comes] = side === "buy" ? [paid, gold] : [gold, paid];
    for (const [k] of out.entries()) out[k] += k === i ? 0n : goes;
    into[i] += comes;
  }
  back(b: Back) {
    const x = this.worth(b.at, b.amount)!;
    if (b.side === "buy") assert.ok(x <= b.spare, "it has the money for it");
    this.asset[b.at] += b.side === "sell" ? -b.amount : b.amount;
    this.money[b.at] += b.side === "sell" ? x : -x;
  }
}
test("unwind: whatever was bought and sold in the cases, the swaps back leave nothing but complete sets", () => {
  let seed = 7;
  const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 400; k++) {
    const n = 2 + r(4), b = new Books(Array.from({ length: n }, () => (500 + r(3000)) / 1000), n + 1);
    for (let j = 0; j <= r(5); j++) b.trade(r(2) ? "buy" : "sell", r(n), BigInt(1 + r(50)) * 10n ** 9n);
    swapsBack(b.asset, b.money, b.worth, n).forEach((x) => b.back(x));
    for (const all of [b.asset, b.money]) assert.equal(new Set(all.map(String)).size, 1, "every case has the same: " + all);
  }
  // Yes or No has no token for Invalid: only buys, or only sales, and never the way that leaves something over
  for (let k = 0; k < 400; k++) {
    const b = new Books([(500 + r(3000)) / 1000, (500 + r(3000)) / 1000], 2), side = r(2) ? "buy" : "sell", i = r(2);
    for (let j = 0; j <= r(3); j++) b.trade(side, i, BigInt(1 + r(50)) * 10n ** 9n);
    swapsBack(b.asset, b.money, b.worth).forEach((x) => b.back(x));
    for (const all of [b.asset, b.money]) assert.equal(all[0], all[1], side + " at " + i + " for " + b.prices);
  }
  const one = new Books([2, undefined as unknown as number], 2);
  assert.deepEqual(swapsBack([5n, 0n], [0n, 9n], one.worth).map((b) => [b.at, b.side, b.amount]), [[0, "sell", 5n]]);
  assert.deepEqual(swapsBack([0n, 5n], [9n, 0n], one.worth).map((b) => [b.at, b.side, b.amount, b.spare]), [[0, "buy", 5n, 9n]], "only the other case has a pool");
  assert.deepEqual(swapsBack([5n, 5n], [3n, 3n], one.worth), []);
});

/** A pool of gold and money with a fee, whose price moves with every trade. */
class Curve {
  constructor(public gold: number, public money: number, readonly fee: number) {}
  /** what so much gold costs, and what it brings */
  costs = (gold: number) => (this.money * gold) / (this.gold - gold) / (1 - this.fee);
  brings = (gold: number) => (this.money * gold * (1 - this.fee)) / (this.gold + gold * (1 - this.fee));
  trade(side: "buy" | "sell", gold: number): number {
    const money = side === "buy" ? this.costs(gold) : this.brings(gold);
    this.money += side === "buy" ? money * (1 - this.fee) : -money;
    this.gold += side === "buy" ? -gold : gold * (1 - this.fee);
    return money;
  }
}
test("Yes or No: a trade moves the price of its own pool, and it is still the one that is taken back", () => {
  const u = (x: number) => parseUnits(x.toFixed(12), 18);
  let byPrice = 0;
  for (const side of ["buy", "sell"] as const)
    for (const i of [0, 1])
      for (const fee of [0.0001, 0.002443, 0.01])
        for (const price of [1.6, 1.9, 1.98, 2, 2.02, 2.07, 2.1, 2.6]) {
          const pools = [2, 2].map((p, k) => new Curve(100, 100 * (k === i ? p : price), fee)), gold = 2.4, money = pools[i].trade(side, gold), more = side === "buy" ? i : 1 - i;
          const asset = [0n, 0n], paid = [0n, 0n];
          asset[more] = u(gold);
          paid[1 - more] = u(money);
          const quote = (k: number, x: bigint) => undone({ order: { side: k === more ? "sell" : "buy" } as never, fee, amountIn: k === more ? x : u(pools[k].costs(gold)), amountOut: k === more ? u(pools[k].brings(gold)) : x });
          assert.deepEqual(swapsBack(asset, paid, quote).map((b) => [b.at, b.side]), [[i, side === "buy" ? "sell" : "buy"]], [side, i, fee, price].join(" "));
          if (swapsBack(asset, paid, (k, x) => u((Number(x) / 1e18) * (pools[k].money / pools[k].gold)))[0].at !== i) byPrice++;
        }
  assert.ok(byPrice > 0, "the prices alone would have pointed to the wrong pool");
});

test("coins that are made from the chain's own coin, or turned back into it, are counted, and only by the contract that makes them", () => {
  const abi = parseAbi(["event Deposit(address indexed dst, uint256 wad)", "event Withdrawal(address indexed src, uint256 wad)"]);
  const log = (address: Address, eventName: "Deposit" | "Withdrawal", who: Address, x: bigint) => ({ address, topics: encodeEventTopics({ abi, eventName, args: (eventName === "Deposit" ? { dst: who } : { src: who }) as never }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [x]) });
  assert.deepEqual(tokenChanges([log(COIN, "Deposit", ME, 7n), log(COIN, "Withdrawal", ME, 2n), log(COIN, "Deposit", addr(9), 100n), log(GOLD, "Deposit", ME, 100n)], ME), { [COIN.toLowerCase()]: 5n });
});

test("what a trade in a proposal can lose is said against having done nothing: what was paid or came in counts, too", async () => {
  const s = await see([three], 2), at = (mixed: number) => ({ chance: [0.4], own: [mixed], mixed: [mixed], weight: 1, vol: 1, days: 30, sigma: Math.sqrt(30 / 365) });
  const loses = (t: CaseTrade, size: number, bought: number) => caseVerdict(s, t.side, 0, judgeCase(t, { size, bought, spends: size }), at(t.mixed), 1.25).at(-1);
  // in 30 days it moves by 28.67%, and twice that down is 0.5636 of 2.4: 4.8 gold for 10 are worth 6.493 then
  assert.equal(loses(buy, 10, 4.8), 'LOSES    Only if "Ann" wins and one GOLD is worth less than 2.0833 CASH then. At 1.3527, which is a bad case for 30 days at --vol 1, that is 3.507 CASH ($4.384).');
  // up it is 1.7743 of 1.6: the 5 that were sold for 9.5 are worth 14.194 then
  assert.equal(loses(sell, 5, 9.5), 'LOSES    Only if "Ann" wins and one GOLD is worth more than 1.9 CASH then. At 2.8388, which is a bad case for 30 days at --vol 1, that is 4.694 CASH ($5.868).');
  assert.equal(loses(sell, 5, 60), 'LOSES    Only if "Ann" wins and one GOLD is worth more than 12 CASH then. Even at 2.8388, which is a bad case for 30 days at --vol 1, nothing is lost.');
});
