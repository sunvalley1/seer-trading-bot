/** Where gas is dear: what costs more than it brings is left alone, and it is said. On made-up markets on Ethereum. */
import assert from "node:assert/strict";
import test from "node:test";
import { SEER_ADDRESSES, USD_FEEDS, VAULT_MONEY, WRAPPED_NATIVE } from "../src/config.js";
import { feeOf, joinRule, Work } from "../src/exits.js";
import { readPath } from "../src/path.js";
import { findRedeemable } from "../src/redeem-sweep.js";
import { readWallet } from "../src/snapshot.js";
import { addr } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket } from "./fake-seer.js";

const ME = addr(0xa11ce), MONEY = SEER_ADDRESSES[1].Collateral, GWEI = 10n ** 9n;
const e = (x: number) => BigInt(Math.round(x * 1e6)) * 10n ** 12n;
type Has = Array<[n: number, slot: number, amount: number]>;
const feed = (of: string, usd: number) => {
  const f = USD_FEEDS[1]![of.toLowerCase()];
  return { [f + ".decimals"]: 8, [f + ".latestRoundData"]: [1n, BigInt(usd) * 10n ** 8n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] };
};
/** A coin costs $1,000 and gas 10 gwei, so a million gas costs $10; the money of the markets is worth $2. */
function ethereum(markets: FakeMarket[], has: Has) {
  const seer = withPools(fakeSeer(1, markets), 1, [], { of: ME, has: Object.fromEntries(has.map(([n, slot, x]) => [token(n, slot), e(x)])) });
  Object.assign(seer.table, feed(WRAPPED_NATIVE[1]!, 1000), feed(VAULT_MONEY[1]![MONEY.toLowerCase()], 1), { [MONEY + ".convertToAssets"]: 2n * 10n ** 18n });
  Object.assign(seer.client, { getBlock: async () => ({ timestamp: BigInt(seer.now), number: 1n, baseFeePerGas: 9n * GWEI }), estimateFeesPerGas: async () => ({ maxFeePerGas: 30n * GWEI, maxPriorityFeePerGas: GWEI }) });
  globalThis.fetch = (async (url: unknown, init: { body: string }) => {
    if (!String(url).includes("graphql")) throw new Error("a test tried to reach " + url);
    const held = (JSON.parse(init.body) as { query: string }).query.includes("TokenBalance");
    return Response.json({ data: held ? { TokenBalance: has.map(([n, slot, x]) => ({ token: token(n, slot).toLowerCase(), balance: String(e(x)), account: ME.toLowerCase(), chainId: "1" })), _meta: [{ progressBlock: 1, isReady: true }] } : { OutcomeTokenMarket: has.map(([n, slot]) => ({ token: token(n, slot).toLowerCase(), market: { address: market(n) } })) } });
  }) as typeof fetch;
  return seer;
}

test("complete sets are put together when they bring more than the fee, and not when they cannot", async () => {
  const markets: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }];
  // three outcomes with their approvals are 0.56 million gas, $5.60, which is a little under 2.80 of this money
  for (const [sets, joins] of [[2, false], [4, true]] as const) {
    const { client } = ethereum(markets, [0, 1, 2].map((slot) => [1, slot, sets])), path = await readPath(client, 1, market(2));
    const fee = await feeOf(client, 1, MONEY);
    assert.ok(fee > 4.7 && fee <= 5, "a million gas is worth " + fee);
    const work = new Work(client, 1, { mode: "key", address: ME, walletClient: () => { throw new Error("nothing is sent here"); } } as never, await readWallet(client, 1, ME, [MONEY, ...path.levels.flatMap((l) => l.tokens)])); // prettier-ignore
    const rule = await joinRule(work, path, work.held, { _: [] });
    assert.equal(rule.join(0), joins);
    if (!joins) assert.match(rule.notes[0], /^Complete sets of "Market 1" stay as they are: the fees would be more than the 2\.0000 they can bring at most\. To put them together all the same: --join$/);
    assert.equal((await joinRule(work, path, work.held, { _: [], join: true })).join(0), true, "who asks for it gets it");
  }
});

test("a market that pays less than cashing in costs is left for later, with a sentence", async () => {
  const settled: FakeMarket[] = [{ n: 1, outcomes: ["A", "B"], payouts: [1, 0, 0] }, { n: 2, outcomes: ["A", "B"], payouts: [1, 0, 0] }];
  const { found, unread, worthless } = await findRedeemable(ethereum(settled, [[1, 0, 1], [2, 0, 3]]).client, 1, ME);
  assert.deepEqual([found.map((f) => f.name), worthless], [["Market 2"], []]);
  assert.deepEqual(unread.map((u) => u.market), [market(1)]);
  assert.match(unread[0].why, /^cashing in the 1\.0 it pays would cost 1\.5 times as much in fees now$/);
  // the queue files a sentence with one of these words under "did not answer, ask again"
  assert.doesNotMatch(unread[0].why, /RPC failed|not answer|answers|fetch failed|timed? ?out|HTTP/i);
});
