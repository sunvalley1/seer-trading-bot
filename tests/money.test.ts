import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ContractFunctionRevertedError, getAddress, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { BRIDGED_FROM, PUBLIC_RPC, SAVINGS_RATE, SPOT_HUBS, USD_FEEDS, VAULT_MONEY, WRAPPED_1155_FACTORY, type ChainId } from "../src/config.js";
import { getDex } from "../src/dex.js";
import { deepest, unitsFor, usdPerToken, usdPerUnit } from "../src/money.js";
import { withoutPauses } from "./fake-chain.js";

type Answer = unknown | ((args: never[]) => unknown);
/** A chain on which only these reads answer, each "<address>.<function>"; every other reverts. Counts what is read. */
function chain(answers: Record<string, Answer>) {
  const reads: string[] = [];
  const known = new Map(Object.entries(answers).map(([k, v]) => [k.toLowerCase(), v]));
  const client = {
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
      const key = (address + "." + functionName).toLowerCase();
      reads.push(key);
      if (!known.has(key)) throw new ContractFunctionRevertedError({ abi: parseAbi(["function x()"]), functionName });
      const v = known.get(key);
      return typeof v === "function" ? v(args) : v;
    },
  } as unknown as PublicClient;
  return { client, reads };
}
const feed = (chainId: ChainId, token: string, usd: number, ageS = 60) => {
  const f = USD_FEEDS[chainId]![token.toLowerCase()];
  assert.ok(f, "no feed for " + token);
  return { [f + ".decimals"]: 8, [f + ".latestRoundData"]: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - ageS), 1n] };
};
const close = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a / b - 1) < 1e-6, a + " is not " + b);

const SDAI = Object.keys(VAULT_MONEY[100]!)[0] as Address;
const XDAI = VAULT_MONEY[100]![SDAI];
const [SUSDS, psm] = Object.entries(SAVINGS_RATE[10]!)[0] as [Address, { provider: Address; dollar: Address }];
const WETH = Object.keys(USD_FEEDS[8453]!)[0] as Address;
const sdai = (rate: number, dai: number) => ({ [SDAI + ".convertToAssets"]: BigInt(Math.round(rate * 1e9)) * 10n ** 9n, ...feed(100, XDAI, dai) });
const susds = (rate: number, usdc: number) => ({ [psm.provider + ".getConversionRate"]: BigInt(Math.round(rate * 1e9)) * 10n ** 18n, ...feed(10, psm.dollar, usdc) });

// usdPerUnit() keeps its answers for a while, so each test asks about a chain and token of its own.

// For a limit another endpoint is asked as well, through viem. Where a test says nothing about it, it knows no price.
const word = (n: bigint) => n.toString(16).padStart(64, "0");
globalThis.fetch = async (_url, init) => Response.json({ jsonrpc: "2.0", id: JSON.parse(String(init?.body)).id, error: { code: 3, message: "execution reverted", data: "0x" } });

test("a savings dollar counts as what it converts to, with a dollar never below a dollar", async () => {
  close((await usdPerToken(chain(sdai(1.27, 0.998)).client, 100, SDAI)).usd, 1.27 * 0.998);
  const { client, reads } = chain(sdai(1.27, 0.998));
  const first = await usdPerUnit(client, 100, SDAI);
  close(first?.usd, 1.27);
  const n = reads.length;
  assert.equal(await usdPerUnit(client, 100, SDAI.toLowerCase() as Address), first);
  assert.equal(reads.length, n, "an answer is kept");
});

test("an endpoint cannot make a savings dollar small, so that a limit in dollars lets more of them through", async () => {
  // each question about a token of its own, because an answer is kept: the root only makes it another question
  const asked = (n: number) => getAddress("0x" + String(n).repeat(40)), limit = (answers: Record<string, Answer>, chainId: ChainId, token: Address, n: number) => usdPerUnit(chain(answers).client, chainId, token, asked(n));
  // a rate below one is no rate: it began at one and only grows
  await assert.rejects(usdPerToken(chain(sdai(0.1, 1)).client, 100, SDAI), /cannot be read just now/);
  assert.equal(await limit(sdai(0.1, 1), 100, SDAI, 1), undefined, "and without a price nothing is traded");
  await assert.rejects(usdPerToken(chain(susds(0.1, 1)).client, 10, SUSDS), /cannot be read just now/);
  // nor is the dollar in it ever less than a dollar to a limit, whatever the feed is said to say
  close((await limit(sdai(1.27, 0.0001), 100, SDAI, 2))?.usd, 1.27);
  close((await limit(susds(1.12, 0.5), 10, SUSDS, 3))?.usd, 1.12);
  close((await usdPerToken(chain(sdai(1.27, 0.5)).client, 100, SDAI)).usd, 0.635); // what it is worth is another question
});

test("an answer is kept for one command, not for the days a program may run", async (t) => {
  const token = Object.keys(USD_FEEDS[1]!)[1] as Address;
  let usd = 3000;
  const { client } = chain(Object.fromEntries(Object.keys(feed(1, token, 1)).map((k) => [k, () => feed(1, token, usd)[k]])));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  close((await usdPerUnit(client, 1, token))?.usd, 3060);
  usd = 4000;
  t.mock.timers.tick(5 * 60_000);
  close((await usdPerUnit(client, 1, token))?.usd, 3060);
  t.mock.timers.tick(6 * 60_000);
  close((await usdPerUnit(client, 1, token))?.usd, 4080);
});

test("sUSDS on Optimism and Base is worth what Spark swaps it at", async () => {
  close((await usdPerToken(chain(susds(1.12, 1.001)).client, 10, SUSDS)).usd, 1.12 * 1.001);
  const v = await usdPerUnit(chain(susds(1.12, 1.001)).client, 10, SUSDS);
  close(v?.usd, 1.12 * 1.001);
  assert.match(v?.source ?? "", /Spark's swap rate/);
});

test("when Spark does not answer, sUSDS counts as the vault on Ethereum says; when that does not either, as more than it can be worth", async () => {
  const token = Object.keys(SAVINGS_RATE[8453]!)[0] as Address;
  const silent = chain({}).client;
  // Ethereum is asked through viem, which gets its answers here: at first only reverts, then the vault's
  let vault: bigint | undefined;
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [{ data: string }] };
    const answers: Record<string, bigint[]> = { "0x07a2d13a": [vault ?? 0n], "0x313ce567": [8n], "0xfeaf968c": [1n, 100_050_000n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] };
    const answer = vault && answers[params[0].data.slice(0, 10)];
    return Response.json({ jsonrpc: "2.0", id, ...(answer ? { result: "0x" + answer.map((n) => n.toString(16).padStart(64, "0")).join("") } : { error: { code: 3, message: "execution reverted", data: "0x" } }) });
  };
  try {
    const guess = await usdPerUnit(silent, 8453, token);
    assert.equal(guess?.source, "an upper estimate");
    assert.ok(guess.usd > 1.1208 && guess.usd < 1.1208 * 1.15 ** 10, String(guess.usd));
    vault = 1_120_700_000_000_000_000n;
    const v = await usdPerUnit(silent, 8453, token, token); // the second token only makes it another question than the one before
    close(v?.usd, 1.1207 * 1.0005);
    assert.match(v?.source ?? "", /vault's rate .* on Ethereum/);
  } finally {
    globalThis.fetch = real;
  }
});

test("a token bridged from Ethereum is worth what it is worth there, and its own small pools are not asked", async () => {
  // Ethereum answers through viem: a feed at $2,000, or nothing at all
  let up = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    if (!up) throw new Error("fetch failed");
    const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [{ to: string; data: string }] };
    const said = { "0x313ce567": [8n], "0xfeaf968c": [1n, 200_000_000_000n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] }[params[0].data.slice(0, 10)];
    const feeds = Object.values(USD_FEEDS[1]!).map((f) => f.toLowerCase());
    return Response.json({ jsonrpc: "2.0", id, ...(said && feeds.includes(params[0].to.toLowerCase()) ? { result: "0x" + said.map((n) => n.toString(16).padStart(64, "0")).join("") } : { error: { code: 3, message: "execution reverted", data: "0x" } }) });
  };
  try {
    let asked = 0;
    for (const chainId of [100, 8453] as const)
      for (const [token, there] of Object.entries(BRIDGED_FROM[chainId]!)) {
        if (!USD_FEEDS[there.chainId]![there.token.toLowerCase()]) continue; // priced by its pools there
        asked++;
        const { client, reads } = chain({});
        const p = await usdPerToken(client, chainId, token as Address);
        assert.deepEqual([p.usd, p.source, reads], [2000, "Chainlink on Ethereum", []]);
      }
    assert.equal(asked, 3);
    // and when Ethereum is silent, nothing is guessed: a limit then refuses the trade
    up = false;
    const [token] = Object.keys(BRIDGED_FROM[8453]!) as Address[];
    assert.equal(await withoutPauses(() => usdPerUnit(chain({}).client, 8453, token)), undefined);
  } finally {
    globalThis.fetch = real;
  }
});

test("other money counts for a little more than its price, because the price may lag", async () => {
  close((await usdPerToken(chain(feed(8453, WETH, 3000)).client, 8453, WETH)).usd, 3000);
  close((await usdPerUnit(chain(feed(8453, WETH, 3000)).client, 8453, WETH))?.usd, 3060);
});

test("one endpoint cannot call a coin cheap, so that a limit in dollars lets more of it through: another one is asked too, and the higher price counts", async () => {
  // a coin with a feed on its own chain, and one that is priced on Ethereum
  const coin = getAddress(Object.keys(USD_FEEDS[100]!)[3]), [from] = Object.entries(BRIDGED_FROM[100]!).find(([, t]) => USD_FEEDS[1]![t.token.toLowerCase()] && t.token.toLowerCase() !== Object.keys(USD_FEEDS[1]!)[4])!;
  const says: Record<string, number | undefined> = {}, asked = new Set<string>(), real = globalThis.fetch;
  let savings = 0;
  globalThis.fetch = async (url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: [{ data: string }] }, usd = says[String(url)];
    if (method === "eth_call") asked.add(String(url));
    const said = usd && method === "eth_call" ? { "0x313ce567": [8n], "0xfeaf968c": [1n, BigInt((savings ? 1 : usd) * 1e8), 0n, BigInt(Math.floor(Date.now() / 1000)), 1n], "0x07a2d13a": [BigInt(Math.round(savings * 1e18))] }[params[0].data.slice(0, 10)] : undefined;
    return Response.json({ jsonrpc: "2.0", id, ...(said ? { result: "0x" + said.map(word).join("") } : { error: { code: 3, message: "execution reverted", data: "0x" } }) });
  };
  // the root only makes it another question than the one before
  let n = 0;
  const limit = async (here: number, token: Address = coin) => (await usdPerUnit(chain(here ? feed(100, coin, here) : {}).client, 100, token, getAddress("0x" + String(++n).repeat(40))))?.usd;
  try {
    const [checks, reads, other] = [PUBLIC_RPC[100].simulate, PUBLIC_RPC[1].read, PUBLIC_RPC[1].simulate].map(([first]) => new URL(first).href);
    says[checks] = 120;
    close(await limit(40), 120 * 1.02);
    assert.deepEqual([...asked], [checks], "the one that checks a trade, and not the one that the prices come from");
    close(await limit(300), 300 * 1.02);
    close(await limit(0), 120 * 1.02); // the first one has no price: the other one's is one all the same
    // nor a savings dollar as cheap as the dollar that it began at
    savings = 1.27;
    const saved = async (rate: number) => (await usdPerUnit(chain(sdai(rate, 1)).client, 100, SDAI, getAddress("0x" + String(++n).repeat(40))))?.usd;
    close(await saved(1), 1.27);
    close(await saved(1.3), 1.3);
    savings = 0;
    says[checks] = undefined;
    close(await limit(40), 40 * 1.02);
    asked.clear();
    [says[reads], says[other]] = [40, 120];
    close(await limit(0, from as Address), 120 * 1.02);
    assert.deepEqual([...asked].sort(), [reads, other].sort(), "on Ethereum these are two as well");
  } finally {
    globalThis.fetch = real;
  }
});

test("a feed that stopped is no price, and what cannot be told is undefined and asked again", async () => {
  const token = Object.keys(USD_FEEDS[10]!)[0] as Address;
  assert.equal(await usdPerUnit(chain(feed(10, token, 3000, 49 * 3600)).client, 10, token), undefined);
  close((await usdPerUnit(chain(feed(10, token, 3000)).client, 10, token))?.usd, 3060);
  assert.equal(await usdPerUnit(chain({}).client, 10, getAddress("0x" + "77".repeat(20))), undefined);
});

test("an outcome token is worth at most one unit of the collateral at the root of its market", async () => {
  const token = getAddress("0x" + "88".repeat(20));
  const { client } = chain({ [token + ".factory"]: WRAPPED_1155_FACTORY, ...sdai(1.27, 1) });
  assert.equal(await usdPerUnit(client, 100, token), undefined, "by itself it does not say what it belongs to");
  const v = await usdPerUnit(client, 100, token, SDAI);
  close(v?.usd, 1.27);
  assert.match(v?.source ?? "", /outcome token/);
  const stranger = getAddress("0x" + "99".repeat(20));
  assert.equal(await usdPerUnit(chain({ [stranger + ".factory"]: token, ...sdai(1.27, 1) }).client, 100, stranger, SDAI), undefined, "any other token is not");
});

test("a pool counts only when real money is in it, and the deepest one wins", () => {
  const pool = (price: number, moneyDepth: number) => ({ name: "pool", address: SDAI, price, moneyDepth });
  assert.equal(deepest([pool(1, 999)], 1), undefined);
  assert.equal(deepest([pool(1, 5000), pool(2, 9000), pool(3, 10)], 1)?.price, 2);
  assert.equal(deepest([pool(1, 5000)], undefined), undefined);
});

test("where several pools price a token, the deepest is believed, and a limit counts the dearest", async () => {
  // Anyone can open a pool with a low price in it and park money there. The others still say what the token is worth.
  const [token, deep, dear, poor] = ["61", "62", "63", "64"].map((b) => getAddress("0x" + b.repeat(20)));
  const [weth, usdc] = SPOT_HUBS[1]!;
  const dex = getDex(1);
  const pool = (address: Address, price: number, tokensOf: 18 | 6) => ({ [address + ".slot0"]: [BigInt(Math.round(Math.sqrt(price * 10 ** (tokensOf - 18)) * 2 ** 96))], [address + ".liquidity"]: 1n, [address + ".token0"]: token });
  const pools = (over: Record<string, Answer> = {}) => chain({
    ...Object.fromEntries([[token, 18], [weth, 18], [usdc, 6]].flatMap(([a, d]) => [[a + ".symbol", "T"], [a + ".decimals", d]])),
    ...feed(1, weth, 3000), ...feed(1, usdc, 1),
    [dex.factory + ".getPool"]: ([, b, fee]: [Address, Address, number]) => (b === weth ? { 3000: deep }[fee] : { 500: dear, 100: poor }[fee]) ?? zeroAddress,
    [dex.v2Factory + ".getPair"]: zeroAddress,
    ...pool(deep, 0.001, 18), ...pool(dear, 4.5, 6), ...pool(poor, 90, 6),
    [weth + ".balanceOf"]: 10n ** 19n,
    [usdc + ".balanceOf"]: ([of]: [Address]) => (of === dear ? 2_000_000_000n : 900_000_000n),
    ...over,
  }).client;
  const p = await usdPerToken(pools(), 1, token);
  close(p.usd, 3);
  assert.equal(p.pool?.address, deep);
  close((await usdPerUnit(pools(), 1, token))?.usd, 4.5 * 1.05);
  // a coin whose feed has stopped prices nothing, and the pools against the other one still do; one that could not be read may hide the dearest pool
  close((await usdPerToken(pools(feed(1, weth, 3000, 49 * 3600)), 1, token)).usd, 4.5);
  const silent = USD_FEEDS[1]![weth.toLowerCase()] + ".latestRoundData";
  await assert.rejects(usdPerToken(pools({ [silent]: () => { throw new Error("fetch failed"); } }), 1, token), /RPC failed after/);
});

test("a limit in dollars becomes units rounded down, a little under it", () => {
  assert.equal(unitsFor(5, 1), 4.95);
  assert.equal(unitsFor(5, 1.273), 3.888);
  assert.equal(unitsFor(5, 3060), 0.001617);
  for (const usd of [1.273, 1.1207, 3060, 0.0000021, 61234]) assert.ok(unitsFor(20, usd) * usd <= 20 * 0.99 + 1e-12 && unitsFor(20, usd) * usd > 20 * 0.98, String(usd));
  for (const [d, u] of [[0, 1], [5, NaN], [5, 0], [NaN, 1]]) assert.equal(unitsFor(d, u), 0);
});
