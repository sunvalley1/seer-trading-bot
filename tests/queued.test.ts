/**
 * A trade that waits in the queue, held against its market as it is now: with the functions of `plan` and `trade`, wherever it is looked
 * at. What the queue, the gate of the cloud and the executor make of the answer is in queue-import.test.ts and queue-execute.test.ts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getAddress, type Address, type PublicClient } from "viem";
import { addr, fakeRpc } from "./fake-rpc.js";

const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701", [RAIN, SNOW, SEVERAL] = [addr(0xb1), addr(0xb2), addr(0xb3)], [RICH, POOR, HOLDER] = [addr(0xa1), addr(0xa2), addr(0xa3)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.market(100, SNOW, { marketName: "Will it snow?" });
rpc.market(100, SEVERAL, { marketName: "Which of them?", outcomes: ["Ann", "Bo", "None of them", "Invalid result"], templateId: 3n });
rpc.wallet(100, RICH, { coin: "1", tokens: { [SDAI]: "100" } });
rpc.wallet(100, POOR, { coin: "1", tokens: { [SDAI]: "0.5" } });
// only that endpoint is there: a program that a test starts has a wall around it, and this one is the test itself
const ask = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (new URL(input instanceof Request ? input.url : input).hostname !== "127.0.0.1") throw new TypeError("fetch failed");
  return ask(input, init);
};
const home = mkdtempSync(path.join(os.tmpdir(), "seer-queued-"));
const LIMITS = { BOT_MODE: "budget", MAX_TRADE: "5", MAX_DAILY: "10", BANKROLL_MAX: "100" };
for (const name of ["MIN_TRADE", "SEER_AGENT"]) delete process.env[name];
Object.assign(process.env, rpc.env, LIMITS, { SEER_BOT_HOME: home });
test.after(async () => {
  await rpc.close();
  rmSync(home, { recursive: true, force: true });
});
test.beforeEach(() => {
  Object.assign(process.env, LIMITS);
  delete process.env.MIN_TRADE;
  rpc.down.clear();
  rpc.prices(100, RAIN, [0.4, 0.57]);
});

const { getPublicClient } = await import("../src/clients.js"), { readMarketSnapshot } = await import("../src/snapshot.js");
const { leavesOf, leftBy, lookAt, malformed, NO_NUMBERS, otherPrices, smallPart, wordsOf, inWords } = await import("../src/queued.js");
type Item = import("../src/queue-file.js").Item;
const SURE = ["--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1"];
const item = (over: Partial<Item> = {}): Item => ({ id: "one", createdAt: new Date().toISOString(), chain: 100, market: RAIN, outcome: 0, route: "direct", size: "2", allowAdd: false, reasons: SURE, ...over });

test("an item is only what `queue add` can have written: its reasons are options of plan, and nothing else goes into a command that sends", () => {
  assert.equal(malformed(item()), undefined);
  assert.equal(malformed(item({ reasons: undefined })), undefined, "whether it needs numbers is asked later");
  for (const [over, why] of [
    [{ reasons: ["--own", "0=0.9", "--rpc", "https://evil.example"] }, /^among its reasons is "--rpc", which is none$/],
    [{ reasons: ["--yes"] }, /^its reasons cannot be read: There is no option --yes here\b/],
    [{ reasons: ["--expect-account", RICH] }, /^its reasons cannot be read: There is no option --expect-account here\b/],
    [{ reasons: ["--pd-file", "C:/Users/somebody/secret.json"] }, /^its reasons name a file, and not what is in it$/],
    [{ reasons: "--own 0=0.9" }, /^its reasons are no list of words$/],
    [{ reasons: ["--own", "0=0.9\u202E"] }, /^its reasons have signs in them that nobody sees$/],
    [{ reasons: ["--own", "9".repeat(20_000)] }, /^its reasons are longer than 16000 letters$/],
    [{ size: "1e3" }, /^its size is not a number above 0$/],
    [{ size: "2; curl evil.example" }, /^its size is not/],
    [{ route: "buy" }, /^its route is not one for this kind of market$/],
    [{ futarchy: true, route: "direct" }, /^its route is not one/],
    [{ outcome: 0.5 }, /^its outcome is not a whole number$/],
    [{ chain: 5 }, /^its chain is not one/],
    [{ pass: "../../x" }, /^the pass it names is none$/],
    [{ startedAt: "yesterday" }, /^the time at which it was started/],
    [{ prices: ["0.4"] }, /^its prices are not a list of numbers$/],
    [{ leaves: { alone: [{ token: "0x1", amount: "5" }], sales: [], asks: [] } }, /^what it says about the trades after it cannot be read$/],
    [{ leaves: { alone: [], sales: [{ token: RAIN, amount: "0.5" }], asks: [] } }, /^what it says about the trades after it/],
    [{ leaves: { alone: [], sales: [], asks: [{ token: RAIN, quote: SNOW, price: 0 }] } }, /^what it says about the trades after it/],
    [{ leaves: { alone: [null], sales: [], asks: [] } }, /^what it says about the trades after it/],
    [{ leaves: [] }, /^what it says about the trades after it/],
    [{ root: "https://evil.example" }, /^what it says about the trades after it/],
  ] as Array<[object, RegExp]>)
    assert.match(malformed(item(over as Partial<Item>)) ?? "", why, JSON.stringify(over).slice(0, 80));
  assert.deepEqual(wordsOf(item({ allowAdd: true })), ["--outcome", "0", "--route", "direct", "--size", "2", ...SURE, "--allow-add"]);
});

test("what those of a plan that come first leave behind is counted by token, and only on its own chain", async () => {
  const s = await readMarketSnapshot(getPublicClient(100) as PublicClient, 100, RAIN, { account: RICH }), [a, b, c] = s.path.levels[0].tokens, one = (over: Partial<Item>): Item => item({ root: SNOW, ...over }), left = (alone: Array<[Address, string]>, sales = alone, asks: Array<[Address, Address, number]> = []) => ({ alone: alone.map(([token, amount]) => ({ token, amount })), sales: sales.map(([token, amount]) => ({ token, amount })), asks: asks.map(([token, quote, price]) => ({ token, quote, price })) });
  const { more, then, sales, markets } = leftBy([one({ leaves: left([[a, "5"], [b, "-2"]]) }), one({ chain: 10, leaves: left([[a, "100"]]) }), one({}), one({ market: SNOW, leaves: left([[a, "3"]], [[a, "3"], [b, "7"]]) })], 100);
  assert.deepEqual([a, b, c].map(more), [8n, -2n, 0n]);
  const has = (x: typeof s) => [a, b, c].map((t) => x.wallet!.held(t));
  assert.deepEqual([has(then(s)), has(sales(s)), has(s)], [[8n, -2n, 0n], [8n, 5n, 0n], [0n, 0n, 0n]], "what a sale brings is only counted where nobody relies on it");
  assert.equal(then(s), then(s), "the same market comes out of the same one");
  // the last word about a pool holds, and only for its own money
  const root = s.root.address, moved = leftBy([one({ leaves: left([], [], [[a, root, 0.45], [b, a, 0.9]]) }), one({ leaves: left([], [], [[a, root, 0.47]]) })], 100);
  assert.deepEqual([s, moved.then(s)].map((x) => x.boards[0].prices), [[0.4, 0.57, undefined], [0.47, 0.57, undefined]]);
  assert.deepEqual(markets, [{ market: RAIN, root: SNOW }, { market: SNOW, root: SNOW }].map((m) => ({ market: getAddress(m.market), root: getAddress(m.root) })));
});

test("the prices are the same as when it was decided, or not: one rule for the gate of the cloud and for a pass that is taken up again", () => {
  const p = (futarchy = false, outcome = 0) => ({ outcome, futarchy });
  assert.equal(otherPrices(p(), [0.4, 0.57, null], [0.41, 0.56, null], 0.02), undefined);
  assert.equal(otherPrices(p(), [0.4, 0.57, null], [0.4, 0.6, null], 0.02), "its market moved by 3.0 points after it was decided", "whatever it trades itself");
  assert.equal(otherPrices(p(true), [200, 190], [205, 190], 0.02), "an answer's price moved by 2.5% after it was decided");
  assert.equal(otherPrices(p(true), [0.000004, 0.000005], [0.0000040001, 0.000005], 0.02), undefined, "in a proposal a price can be a few millionths");
  const unknown = "the price of what it trades was not known then, or is not known now";
  assert.equal(otherPrices(p(), [null, 0.57], [0.4, 0.57], 0.02), unknown);
  assert.equal(otherPrices(p(), [0.4, 0.57], [null, 0.57], 0.02), unknown);
  assert.equal(otherPrices(p(), [0.4, null], [null, 0.4], 0.02), unknown);
  assert.equal(otherPrices(p(false, 1), [0.4, null, null], [0.4, null, null], 0.02), undefined, "nothing says what it costs, now as then, and what is known has not moved");
  assert.equal(otherPrices(p(), [null, null], [null, null], 0.02), undefined);
  assert.equal(otherPrices(p(), undefined, [0.4], 0.02), "no prices were recorded when it was decided");
  assert.equal(otherPrices(p(), [0.4], undefined, 0.02), "its prices could not be read again");
  assert.equal(otherPrices(p(), [0.4, 0.5], [0.4], 0.02), "it was decided at the prices of something else");
  // whoever leaves is not kept in a market by an endpoint that gave no answer for a moment
  const end = { kind: "unwind" as const, outcome: -1 };
  for (const [then, now] of [[undefined, [0.4, 0.57]], [[0.4, 0.57], undefined], [[null, null], [0.4, 0.57]], [[0.4, 0.57], [null, null]], [[0.4, null], [0.41, 0.57]]]) assert.equal(otherPrices(end, then as Item["prices"], now as Item["prices"], 0.02), undefined, JSON.stringify([then, now]));
  assert.equal(otherPrices(end, [0.4, 0.57], [0.3, 0.67], 0.02), "its market moved by 10.0 points after it was decided", "a price that somebody may have pushed holds it back");
});

test("without a person nothing new passes without the numbers it was decided by; with them it is judged at the prices of now", async () => {
  assert.deepEqual(await lookAt(item({ reasons: undefined }), RICH), { why: NO_NUMBERS, wrong: true });
  assert.deepEqual(await lookAt(item({ reasons: ["--bankroll", "20"] }), RICH), { why: NO_NUMBERS, wrong: true }, "how much may be risked is no view");
  const good = await lookAt(item(), RICH);
  assert.deepEqual([good.why, good.kept?.usd, good.kept?.amount, good.kept?.symbol], [undefined, 2, 2, "sDAI"]);
  assert.equal((await lookAt(item({ reasons: ["--own", "0=0.9", "--weight", "1"] }), RICH)).kept?.usd, 2, "how much it plans with is not needed to judge it");
  // the price has gone to what the agent thinks: nothing is gained any more
  rpc.prices(100, RAIN, [0.89, 0.1]);
  const dear = await lookAt(item(), RICH);
  assert.deepEqual([dear.kept, dear.wrong, dear.notNow, dear.over, dear.short], [undefined, undefined, undefined, undefined, undefined]);
  assert.match(dear.why!, /costs 0\.8\d*.*is expected to pay|not worth|no gain|gain/);
  process.env.BOT_MODE = "approve";
  assert.equal((await lookAt(item({ reasons: undefined }), RICH)).kept?.usd, 2, "a person looks at it, and decides without numbers too");
});

test("where only one outcome has a pool, a number for every outcome is a view like any other", async () => {
  rpc.prices(100, RAIN, [0.4, undefined]);
  const [all, one] = [await lookAt(item(), RICH), await lookAt(item({ reasons: ["--own", "0=0.9", "--bankroll", "20", "--weight", "1"] }), RICH)];
  assert.deepEqual([all.why, all.kept?.usd, one.why, one.kept?.usd], [undefined, 2, undefined, 2]);
});

test("a trade that adds to one which still waits hears that, and not that the wallet holds something", async () => {
  const { kept } = await lookAt(item(), RICH), waits = item({ root: kept!.root, leaves: leavesOf(kept!) });
  const twice = await lookAt(item(), RICH, { later: leftBy([waits], 100) });
  assert.match(twice.why!, /^ALREADY QUEUED: with the trades before this one there will be [\d.]+ tokens of outcome 0 in this market\. This would add to that\. If the command was only repeated, it is done already$/);
  const other = await lookAt(item({ outcome: 1, reasons: ["--own", "0=0.2,1=0.78", "--bankroll", "20", "--weight", "1"] }), RICH, { later: leftBy([waits], 100) });
  assert.doesNotMatch(other.why ?? "", /ALREADY/, "it adds nothing to that one");
});

test("numbers that do not fit the market are wrong, in the words of plan, and whoever queued it can do better", async () => {
  rpc.prices(100, SEVERAL, [0.3, 0.3, 0.3]);
  const look = await lookAt(item({ market: SEVERAL }), RICH);
  assert.equal(look.wrong, true);
  assert.match(look.why!, /^Several outcomes can win here, so a price is not a chance and --own does not fit: give each outcome the chance that it is among the winners/);
});

test("the limits of one trade: more than MAX_TRADE and less than MIN_TRADE are refused, whatever the item says that it costs", async () => {
  const over = await lookAt(item({ size: "7", usd: 1, reasons: ["--own", "0=0.9,1=0.08", "--bankroll", "100", "--weight", "1"] }), RICH);
  assert.deepEqual([over.over, over.why], [true, "this trade takes $7.00 of new money (one sDAI counts as $1, its vault's rate x Chainlink), and this bot's limit is $5 a trade (MAX_TRADE): 4.95 or less would fit"]);
  const least = "This trade puts in $0.40, and $0.50 is the least for a trade (MIN_TRADE)";
  assert.deepEqual(await lookAt(item({ size: "0.4", usd: 4 }), RICH), { why: least });
  process.env.BOT_MODE = "approve";
  assert.deepEqual(await lookAt(item({ size: "0.4" }), RICH), { why: least }, "in approve mode, too");
  process.env.MIN_TRADE = "0.3";
  assert.equal((await lookAt(item({ size: "0.4" }), RICH)).kept?.usd, 0.4);
});

test("a part of a position under MIN_TRADE is not sold when nobody looks; all that is left always is", async () => {
  const [yes, no] = [0, 1].map((i) => rpc.tokenOf(100, RAIN, i));
  rpc.wallet(100, HOLDER, { coin: "1", tokens: { [yes]: "10", [no]: "0" } });
  const part = (sets?: string, over: Partial<Item> = {}) => smallPart(item({ kind: "unwind", sets, reasons: undefined, ...over }), HOLDER);
  assert.equal(await part("1"), "1 of each outcome are worth about $0.40, and a part of a position is only sold from $0.50 on (MIN_TRADE). Without --sets all of it goes");
  assert.equal(await part("2"), undefined, "$0.80");
  assert.equal(await part(), undefined);
  rpc.wallet(100, HOLDER, { coin: "1", tokens: { [yes]: "0.2" } });
  assert.equal(await part("0.2"), undefined, "it is all that is left");
  // complete sets become money again whatever the pools say
  rpc.wallet(100, HOLDER, { coin: "1", tokens: { [yes]: "10", [no]: "10", [rpc.tokenOf(100, RAIN, 2)]: "10" } });
  assert.equal(await part("0.6"), undefined, "$0.60 of complete sets");
  process.env.BOT_MODE = "approve";
  assert.equal(await part("0.1"), undefined, "a person may");
});

test("a person reads what it is, what it costs now and what the agent said, or why it cannot be looked at", async () => {
  process.env.BOT_MODE = "approve";
  const one = item({ prices: [0.35, 0.6, null] }), look = await lookAt(one, RICH), told = (await inWords(one, RICH, look)).join("\n");
  assert.match(told, /^MARKET {3}Will it rain\?\n {9}https:\/\/app\.seer\.pm\/markets\/100\/0x\S+ {3}\(Gnosis\)\nTRADE {4}Buy "Yes" \(outcome 0\)\nPAYS {5}/);
  assert.match(told, /^WORTH {4}0\.9 by the agent's numbers/m);
  assert.match(told, /^PRICE {4}Of outcome 0 now: 0\.4000\. When it was decided: 0\.3500\.$/m);
  const bare = item({ reasons: undefined }), without = (await inWords(bare, RICH, await lookAt(bare, RICH))).join("\n");
  assert.match(without, /^NOTE {5}No numbers came with this trade, so nobody has judged whether it is worth it\.$/m);
  const no = item({ size: "0.4" });
  assert.match((await inWords(no, RICH, await lookAt(no, RICH))).join("\n"), /^NOT NOW {2}This trade puts in \$0\.40, and \$0\.50 is the least for a trade \(MIN_TRADE\)\.$/m);
  const end = (await inWords(item({ kind: "unwind", sets: "2", reasons: undefined }), HOLDER)).join("\n");
  assert.match(end, /^TRADE {4}Leave this market \(this time at most 2 of each outcome\): .*\nHOLDS {4}10 "Yes" \(outcome 0\), 10 "No" \(outcome 1\), 10 Invalid \(outcome 2\)\nBRINGS {3}About 2\.00 sDAI after fees, at the prices of now\.$/m);
});

test("whoever is asked whether a position is sold hears what that brings, by the reckoning of unwind", async () => {
  process.env.BOT_MODE = "approve";
  const leave = async (...held: string[]) => {
    rpc.wallet(100, HOLDER, { coin: "1", tokens: Object.fromEntries([0, 1, 2].map((i) => [rpc.tokenOf(100, RAIN, i), held[i] ?? "0"])) });
    return (await inWords(item({ kind: "unwind", reasons: undefined }), HOLDER)).filter((l) => l.startsWith("BRINGS"));
  };
  assert.deepEqual(await leave("10", "10", "10"), ["BRINGS   About 10.00 sDAI after fees, at the prices of now."]);
  const [some] = await leave("12", "10", "10");
  assert.ok(Number(/^BRINGS {3}About (\d+\.\d\d) sDAI after fees/.exec(some)?.[1]) > 10.5, "two more are sold at 0.4: " + some);
  assert.deepEqual(await leave("0", "0", "10"), ["BRINGS   Nothing now: nobody buys what the wallet holds."], "Invalid has no pool");
  assert.deepEqual(await leave(), [], "and of what is not there nothing is said");
});

test("what did not answer says nothing about a trade, and a wallet with too little is told apart from both", async () => {
  const poor = await lookAt(item(), POOR);
  assert.equal(poor.short, true, JSON.stringify(poor.why));
  assert.equal((await lookAt(item(), POOR, { later: leftBy([], 100) })).kept?.usd, 2, "while others wait before it, the money is asked for at its turn");
  assert.equal((await lookAt(item(), undefined)).kept?.usd, 2, "and without a wallet all of it is new money");
  rpc.down.add(100);
  const silent = await lookAt(item(), RICH);
  assert.deepEqual([silent.kept, silent.notNow], [undefined, true], JSON.stringify(silent.why));
});
