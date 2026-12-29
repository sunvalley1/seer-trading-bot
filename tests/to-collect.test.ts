/** What a wallet can cash in, markets and futarchy proposals together: what the queue sends by itself, and what a person is told of. On made-up markets. */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { SEER_ADDRESSES, USD_FEEDS, VAULT_MONEY, WRAPPED_NATIVE, type ChainId } from "../src/config.js";
import { toCollect } from "../src/redeem-sweep.js";
import { codeCopy } from "./code-copy.js";
import { addr, withoutPauses } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket } from "./fake-seer.js";

const ME = addr(0xa11ce), e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
type Has = Array<[n: number, slot: number, amount: number]>;
/** `index`: Seer's public index knows what the wallet holds; without it nothing answers but the chain */
async function look(chain: ChainId, markets: FakeMarket[], has: Has, { index = true, traded = [] as number[], by = toCollect, change = (_: Record<string, unknown>, _client: object, _now: number) => {} } = {}) {
  const seer = withPools(fakeSeer(chain, markets), chain, [], { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) }, { [addr(501).toLowerCase()]: ["GOLD", 18], [addr(502).toLowerCase()]: ["PAID", 18] });
  change(seer.table, seer.client, seer.now);
  globalThis.fetch = (async (_: unknown, init?: { body: string }) => {
    if (!index) return new Response("", { status: 503 });
    const held = JSON.parse(init!.body).query.includes("TokenBalance");
    return Response.json({ data: held ? { TokenBalance: has.map(([n, slot, x]) => ({ token: token(n, slot).toLowerCase(), balance: String(e(x)), account: ME.toLowerCase(), chainId: String(chain) })), _meta: [{ progressBlock: 1, isReady: true }] } : { OutcomeTokenMarket: has.map(([n, slot]) => ({ token: token(n, slot).toLowerCase(), market: { address: market(n) } })) } });
  }) as typeof fetch;
  const r = await withoutPauses(() => by(seer.client, chain, ME, traded.map(market)));
  return { found: r.found.map((f) => [Number(BigInt(f.market)), f.expected, !!f.futarchy]), missed: r.missed.map((m) => [m.what, m.later]), why: r.missed.map((m) => m.why), worthless: r.worthless };
}

// slots 0 and 1 of a Yes/No proposal are its GOLD, 2 and 3 its PAID
const proposal = (n: number, payouts?: number[]): FakeMarket => ({ n, outcomes: ["Yes", "No"], from: /futarchy, binary/, payouts });
// only one with more answers can hang on another: 0 to 2 are its GOLD, 3 to 5 its PAID, and the two of Invalid come last
const vote = (n: number, payouts?: number[], parent?: number): FakeMarket => ({ n, outcomes: ["Ann", "Bob", "Cy"], from: /futarchy, categorical/, payouts, ...(parent ? { parent, slot: 0 } : {}) });
const ANN = [1, 0, 0, 0], BOB = [0, 1, 0, 0];

test("a settled proposal that the wallet holds something of is found beside the markets, with what both of its coins bring", async () => {
  const r = await look(100, [{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }, proposal(2, [0, 1]), proposal(3), proposal(4, [1, 0])], [[1, 0, 4], [2, 1, 3], [2, 3, 2], [2, 0, 9], [3, 0, 5], [4, 1, 7]]);
  assert.deepEqual(r.found, [[1, "4.0000 sDAI", false], [2, "3 GOLD + 2 PAID", true]], "3 is open, and of 4 only what lost is there: " + r.why);
  assert.deepEqual(r.missed, []);
});

test("what comes out is told with its name: the money of the group where a market is made of that, and tokens of the market above while that one is open", async () => {
  const won = [1, 0, 0], markets: FakeMarket[] = [{ n: 1, outcomes: ["Ann", "Bob"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0, payouts: won }, { n: 3, outcomes: ["Yes", "No"], from: /Circles/, payouts: won }];
  const r = await look(100, markets, [[2, 0, 5], [3, 0, 7]]);
  assert.deepEqual([r.found, r.missed], [[[2, '5.0000 "Ann" tokens of the market above', false], [3, "7.0000 COIN", false]], []], r.why.join("\n"));
  const silent = await look(100, markets.slice(2), [[3, 0, 7]], { change: (table) => void delete table[addr(777) + ".symbol"] });
  assert.deepEqual([silent.found, silent.missed], [[[3, "7.0000 of its money", false]], []], "a name that nobody says holds up nothing: " + silent.why);
});

test("one that hangs on another is named, and the one above only where nothing below leads to it", async () => {
  const has: Has = [[2, 3, 5], [3, 0, 1]], below = (upper?: number[], lower?: number[]) => look(100, [vote(2, upper), vote(3, lower, 2)], has).then((r) => (assert.deepEqual(r.why, []), r.found));
  assert.deepEqual(await below(ANN, ANN), [[3, "1 GOLD + 0 PAID", true]], "one run goes up by itself");
  assert.deepEqual(await below(ANN), [[2, "0 GOLD + 5 PAID", true]]);
  assert.deepEqual(await below(ANN, BOB), [[2, "0 GOLD + 5 PAID", true]], "nothing of the lower one pays, so no run begins there");
  assert.deepEqual(await below(undefined, ANN), [[3, "1 GOLD + 0 PAID", true]]);
  assert.deepEqual(await below(BOB, ANN), [], "the upper one ended another way, and of that nothing is there");
  // only the lower one is known to anybody, and what pays is above it
  assert.deepEqual((await look(100, [vote(2, ANN), vote(3, undefined, 2)], [[2, 3, 5]], { index: false, traded: [3] })).found, [[2, "0 GOLD + 5 PAID", true]]);
});

test("the index is silent: what the bot has traded is looked at all the same, and nobody says that this was all", async () => {
  const r = await look(100, [proposal(2, [1, 0]), proposal(3, [1, 0])], [[2, 0, 1], [3, 0, 1]], { index: false, traded: [2, 2, 77] });
  assert.deepEqual([r.found, r.missed], [[[2, "1 GOLD + 0 PAID", true]], [["which settled markets the wallet holds", true], ["the futarchy proposal " + market(77), false]]], r.why.join("\n"));
});

test("a list of markets that is damaged keeps it from looking: that is said and not thrown, and what the bot has traded is looked at", async (t) => {
  const copy = codeCopy();
  t.after(() => copy.remove());
  copy.write("markets.json", "{ half of it");
  const { toCollect: by } = (await import(pathToFileURL(path.join(copy.root, "src", "redeem-sweep.ts")).href)) as typeof import("../src/redeem-sweep.js");
  const r = await look(100, [{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }, proposal(2, [1, 0])], [[1, 0, 4], [2, 0, 1]], { traded: [2], by });
  assert.deepEqual([r.found, r.missed], [[[2, "1 GOLD + 0 PAID", true]], [["which settled markets the wallet holds", true]]], r.why.join("\n"));
  assert.deepEqual(r.why, ["markets.json is damaged: it is not complete JSON. Correct it, or delete it and paste your markets again."]);
});

test("of two markets with the same tokens the one on the bot's list is named: it is the one that the person knows", async (t) => {
  const copy = codeCopy();
  t.after(() => copy.remove());
  copy.write("markets.json", JSON.stringify({ markets: [{ ref: market(2), chain: 100, address: market(2), kind: "market", site: "address", name: "", active: false, addedAt: "" }] }));
  const { toCollect: by } = (await import(pathToFileURL(path.join(copy.root, "src", "redeem-sweep.ts")).href)) as typeof import("../src/redeem-sweep.js");
  const twins: FakeMarket[] = [1, 2].map((n) => ({ n, outcomes: ["A", "B"], payouts: [1, 0, 0] })), change = (table: Record<string, unknown>) => {
    const row = Object.keys(table).find((k) => k.includes(".getMarket(") && k.toLowerCase().includes(market(2).slice(2).toLowerCase()))!;
    table[row] = { ...(table[row] as object), wrappedTokens: [0, 1, 2].map((i) => token(1, i)) };
  };
  // the index knows the tokens as those of number 1. What lost beside them is not one more market
  const has: Has = [[1, 0, 4], [1, 2, 4]], one = await look(100, twins, has, { by, change }), other = await look(100, twins, has, { change });
  assert.deepEqual([one.found, one.worthless, other.found, other.worthless], [[[2, "4.0000 sDAI", false]], [], [[1, "4.0000 sDAI", false]], []]);
});

test("a proposal that brings less than its fees is left for later, and where nobody knows what a coin is worth it is not", async () => {
  // on Ethereum with gas at 10 gwei and a coin at $1,000 this takes about $6, and one of the money is worth $2
  const money = SEER_ADDRESSES[1].Collateral, feed = (of: string, usd: number) => ({ [USD_FEEDS[1]![of.toLowerCase()] + ".decimals"]: 8, [USD_FEEDS[1]![of.toLowerCase()] + ".latestRoundData"]: [1n, BigInt(usd) * 10n ** 8n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] });
  const dear = (has: Has) => look(1, [2, 3].map((n) => ({ ...proposal(n, [1, 0]), money: [addr(501), money] as [typeof money, typeof money] })), has, {
    change: (table, client, now) => {
      Object.assign(table, feed(WRAPPED_NATIVE[1]!, 1000), feed(VAULT_MONEY[1]![money.toLowerCase()], 1), { [money + ".convertToAssets"]: 2n * 10n ** 18n });
      Object.assign(client, { getBlock: async () => ({ timestamp: BigInt(now), number: 1n, baseFeePerGas: 9n * 10n ** 9n }), estimateFeesPerGas: async () => ({ maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 10n ** 9n }) });
    },
  });
  const r = await dear([[2, 2, 1], [3, 2, 4]]);
  assert.deepEqual([r.found.map(([n]) => n), r.missed], [[3], [["the futarchy proposal " + market(2), false]]], r.why.join("\n"));
  assert.match(r.why[0], /^cashing in the 0 GOLD \+ 1 sMONEY it pays would cost 3\.0 times as much in fees now$/);
  assert.deepEqual((await dear([[2, 0, 0.001]])).found.map(([n]) => n), [2], "nobody says what GOLD is worth");
});
