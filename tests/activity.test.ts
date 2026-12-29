import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { node, NodeError } from "./fake-node.js";
import { encodeAbiParameters, encodeEventTopics, keccak256, parseAbi, toHex, type Address, type Hex, type PublicClient } from "viem";
import { blockBefore, ScanTimeout, swapHistory } from "../src/activity.js";
import { getPublicClient } from "../src/clients.js";
import { DEXES } from "../src/dex.js";
import { indexedSwaps } from "../src/futarchy.js";
import { v4PoolId, type Pool } from "../src/pools.js";

delete process.env.RPC_URL;
const E18 = 10n ** 18n;
const Q96 = 2n ** 96n;
const [LOW, YES, NO, HIGH] = ["0x1000000000000000000000000000000000000001", "0x5000000000000000000000000000000000000005", "0x6000000000000000000000000000000000000006", "0x9000000000000000000000000000000000000009"] as Address[];
const [ANN, BOB, ROUTER] = ["0x00000000000000000000000000000000000000a1", "0x00000000000000000000000000000000000000b2", "0x00000000000000000000000000000000000000cc"] as Address[];
const POT = DEXES[10].v4!.poolManager;
const place = (token: Address, quote: Address, at?: Address) => ({ venue: at ? "univ3" : "univ4", address: at ?? POT, id: at ? undefined : v4PoolId(10, token, quote), token: { address: token, decimals: 18 }, quote: { address: quote, decimals: 18 } }) satisfies Partial<Pool>; // prettier-ignore
// the money is the pool's first token in one, its second in the other, and the third lies in the pot that all v4 pools share
const ONE = place(YES, LOW, "0x00000000000000000000000000000000000f0001");
const TWO = place(NO, HIGH, "0x00000000000000000000000000000000000f0002");
const SHARED = place(YES, HIGH);
const pools = [ONE, TWO, SHARED];
const client = () => getPublicClient(10) as PublicClient;

const plain = parseAbi(["event Initialize(uint160 sqrtPriceX96, int24 tick)", "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"]);
const v4 = parseAbi(["event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)", "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]); // prettier-ignore

const HEAD = 1_000_000n;
const time = (block: bigint) => 1_790_000_000 + Number(block) * 2;
interface Log { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex } // prettier-ignore
let logs: Log[] = [];
let index: { rows: Array<Record<string, string>>; tokens: string[]; made: bigint; upTo: bigint; ready: boolean };
/** the widest range each endpoint answers */
let widest: Record<string, bigint> = {};
let asked: Array<[from: bigint, to: bigint]> = [];

/** One swap: what the trader paid in the pool's money (positive) or got (negative). */
function swap(p: Partial<Pool> & (typeof pools)[number], block: bigint, quote: bigint, from: Address, { silent = false } = {}): void {
  const tx = keccak256(toHex(block + from + p.address + logs.length));
  const first = p.quote.address.toLowerCase() < p.token.address.toLowerCase();
  const amounts = first ? [quote, -2n * quote] : [-2n * quote, quote];
  const [topics, data] = p.id
    ? [encodeEventTopics({ abi: v4, eventName: "Swap", args: { id: p.id, sender: ROUTER } }), encodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }, { type: "uint24" }], [-amounts[0], -amounts[1], Q96, 1n, 0, 100])]
    : [encodeEventTopics({ abi: plain, eventName: "Swap", args: { sender: ROUTER, recipient: ROUTER } }), encodeAbiParameters([{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }], [amounts[0], amounts[1], Q96, 1n, 0])];
  logs.push({ address: p.address, topics: topics as Hex[], data, blockNumber: toHex(block), logIndex: toHex(logs.length), transactionHash: tx });
  if (!silent) transfer(p, block, from, tx);
}
const transfer = (p: (typeof pools)[number], block: bigint, by: Address, tx: Hex = keccak256(toHex(String(block)))) => void index.rows.push({ from: by, to: p.address.toLowerCase(), blockNumber: String(block), timestamp: String(time(block)), token_id: p.token.address.toLowerCase(), transactionHash: tx, transactionFrom: by }); // prettier-ignore
function start(p: (typeof pools)[number], block: bigint, sqrtPriceX96: bigint): void {
  const [topics, data] = p.id
    ? [encodeEventTopics({ abi: v4, eventName: "Initialize", args: { id: p.id, currency0: YES, currency1: HIGH } }), encodeAbiParameters([{ type: "uint24" }, { type: "int24" }, { type: "address" }, { type: "uint160" }, { type: "int24" }], [100, 60, ROUTER, sqrtPriceX96, 0])]
    : [encodeEventTopics({ abi: plain, eventName: "Initialize" }), encodeAbiParameters([{ type: "uint160" }, { type: "int24" }], [sqrtPriceX96, 0])];
  logs.push({ address: p.address, topics: topics as Hex[], data, blockNumber: toHex(block), logIndex: toHex(logs.length), transactionHash: keccak256(data) });
}

beforeEach(() => {
  node.reset();
  [logs, asked, widest] = [[], [], {}];
  index = { rows: [], tokens: [YES, NO], made: 100_000n, upTo: HEAD, ready: true };
  node.methods.eth_blockNumber = () => toHex(HEAD);
  node.methods.eth_getBlockByNumber = ({ params: [n] }) => ({ number: n, timestamp: toHex(n === "latest" ? 1 : time(BigInt(n))), transactions: [] });
  node.methods.eth_getLogs = ({ host, params: [f] }) => {
    const [from, to] = [BigInt(f.fromBlock), BigInt(f.toBlock)];
    const most = widest[host] ?? 10_000n;
    if (to - from >= most) throw new NodeError(-32005, "Log response size exceeded. Maximum allowed number of requested blocks is " + most);
    asked.push([from, to]);
    const has = (one: string | string[] | undefined, x: string) => one === undefined || [one].flat().some((y) => y.toLowerCase() === x.toLowerCase());
    return logs.filter((l) => has(f.address, l.address) && has(f.topics[0], l.topics[0]) && has(f.topics[1], l.topics[1] ?? "") && BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to);
  };
  node.methods.graphql = ({ params: [query, v] }) => {
    if (query.includes("OutcomeTokenMarket")) return { OutcomeTokenMarket: index.tokens.filter((t) => v.ids.includes("10:" + t)).map((token) => ({ token, market: { blockNumber: String(index.made) } })), _meta: [{ progressBlock: Number(index.upTo), isReady: index.ready }] };
    const mine = index.rows.filter((r) => [r.from, r.to].some((a) => v.own.includes(a) || (v.pots.includes(a) && v.tokens.includes(r.token_id)))).sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber));
    return { Transfer: mine.slice(v.offset, v.offset + 1_000) };
  };
});
const down = () => { node.methods.graphql = () => { throw new Error("no connection"); }; }; // prettier-ignore

test("the swaps of a whole market: counted by side, with their money and the wallets that sent them", async () => {
  start(ONE, 100_050n, Q96 / 2n);
  start(SHARED, 100_050n, Q96 / 2n);
  for (const p of pools) transfer(p, 100_300n, ANN); // the creator's liquidity: no swap
  swap(ONE, 200_000n, 3n * E18, ANN);
  swap(ONE, 700_000n, -E18, BOB);
  swap(TWO, 200_000n, 5n * E18, ANN);
  swap(SHARED, 700_001n, 2n * E18, ANN);
  swap(SHARED, 900_000n, -E18 / 2n, BOB);
  const h = await swapHistory(client(), 10, pools);
  assert.deepEqual(h.perPool.map((a) => [a.swaps, a.buys, a.sells, a.volume, [...a.traders], a.firstSwapBlock, a.lastSwapBlock]), [
    [2, 1, 1, 4n * E18, [ANN, BOB], 200_000n, 700_000n],
    [1, 1, 0, 5n * E18, [ANN], 200_000n, 200_000n],
    [2, 1, 1, (5n * E18) / 2n, [ANN, BOB], 700_001n, 900_000n],
  ]); // prettier-ignore
  // half of 2^96 is a price of a quarter in the pool's own terms, which are upside down where the money is the first token
  assert.deepEqual(h.perPool.map((a) => a.seedPrice), [4, undefined, 0.25]);
  assert.equal(h.lastSwapAt, time(900_000n));
  assert.ok(asked.length <= 16 && asked.every(([a, b]) => b - a < 9_000n), "looked at the named blocks only: " + asked.length);
});

test("two markets can share their tokens, and so a pool: its swaps are told for both", async () => {
  swap(ONE, 200_000n, 3n * E18, ANN);
  swap(ONE, 700_000n, -E18, BOB);
  for (const helped of [true, false]) {
    if (!helped) down();
    const h = await swapHistory(client(), 10, [ONE, TWO, { ...ONE, address: ONE.address.toUpperCase().replace("0X", "0x") as Address }], { fromBlock: 190_000n });
    assert.deepEqual(h.perPool.map((a) => [a.swaps, a.volume]), [[2, 4n * E18], [0, 0n], [2, 4n * E18]], helped ? "with the index" : "without");
  }
});

test("nobody has traded: zero for a market the index knows, and only for one", async () => {
  const none = await swapHistory(client(), 10, [ONE, TWO]);
  assert.deepEqual([none.perPool.map((a) => a.swaps), none.lastSwapAt], [[0, 0], undefined]);
  index.tokens = [YES];
  swap(TWO, 600_000n, E18, BOB, { silent: true });
  await assert.rejects(swapHistory(client(), 10, [ONE, TWO]), /could not be read/);
  const h = await swapHistory(client(), 10, [ONE, TWO], { fromBlock: 590_000n });
  assert.deepEqual(h.perPool.map((a) => a.swaps), [0, 1]);
  assert.deepEqual([...h.perPool[1].traders], [ROUTER], "the event's own word, where nobody knows the sender");
  assert.match(h.source, /since block 590000/);
});

test("what came after the index's last block is read from the chain", async () => {
  index.upTo = HEAD - 30_000n;
  swap(ONE, 200_000n, E18, ANN);
  swap(ONE, HEAD - 10n, E18, BOB, { silent: true });
  // the index's word on how far it is can be newer than the transfers it gave
  swap(ONE, index.upTo - 5n, E18, BOB, { silent: true });
  assert.equal((await swapHistory(client(), 10, [ONE])).perPool[0].swaps, 3);
});

test("without the index every block is looked through, within the time given", async (t) => {
  for (const how of ["down", "behind", "not ready"]) {
    if (how === "down") down();
    index.ready = how !== "not ready";
    index.upTo = how === "behind" ? HEAD - 80_000n : HEAD;
    logs = [];
    asked = [];
    swap(ONE, 960_000n, E18, ANN, { silent: true });
    swap(ONE, 999_000n, -E18, ANN, { silent: true });
    await assert.rejects(swapHistory(client(), 10, [ONE]), /could not be read/, how);
    const h = await swapHistory(client(), 10, [ONE], { fromBlock: 950_000n });
    assert.deepEqual([h.perPool[0].swaps, h.perPool[0].buys, h.lastSwapAt], [2, 1, time(999_000n)], how);
    assert.equal(asked.reduce((sum, [a, b]) => sum + b - a + 1n, 0n), 50_001n, "each block once");
  }
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const answer = node.methods.eth_getLogs;
  node.methods.eth_getLogs = (q) => { t.mock.timers.tick(1_000); return answer(q); }; // prettier-ignore
  await assert.rejects(swapHistory(client(), 10, [ONE], { fromBlock: 0n, deadline: Date.now() + 20_000 }), ScanTimeout);
});

test("an endpoint that allows fewer blocks at a time gets smaller questions, and no swap is counted twice", async () => {
  for (const host of ["mainnet.optimism.io", "optimism.gateway.tenderly.co", "10.rpc.thirdweb.com"]) widest[host] = 1_000n;
  for (let i = 0n; i < 20n; i++) swap(i % 2n ? ONE : SHARED, 970_000n + i * 450n, E18, ANN);
  const named = await swapHistory(client(), 10, pools);
  assert.deepEqual(named.perPool.map((a) => a.swaps), [10, 0, 10]);
  assert.ok(asked.every(([a, b]) => b - a < 1_000n));
  down();
  // whose trade it was is not in a v4 event: the transaction says it
  node.methods.eth_getTransactionByHash = ({ params: [hash] }) => ({ hash, from: BOB, blockNumber: "0x1", type: "0x2" });
  const scanned = await swapHistory(client(), 10, pools, { fromBlock: 965_000n });
  assert.deepEqual(scanned.perPool.map((a) => [a.swaps, [...a.traders]]), [[10, [ROUTER]], [0, []], [10, [BOB]]]); // prettier-ignore
});

test("an endpoint that allows only a few addresses at a time is asked about so many", async () => {
  const many = Array.from({ length: 23 }, (_, i) => place(toHex(0xe000 + i, { size: 20 }), LOW, toHex(0xd000 + i, { size: 20 }))), answer = node.methods.eth_getLogs, sizes: number[] = [];
  node.methods.eth_getLogs = (q) => {
    sizes.push([q.params[0].address].flat().length);
    if (sizes.at(-1)! > 10) throw new NodeError(-32602, "A maximum of 10 addresses is allowed. No limit on a dedicated node: https://www.allnodes.com/publicnode", 403);
    return answer(q);
  };
  for (const [i, p] of many.entries()) swap(p, 990_000n + BigInt(i), E18, ANN, { silent: true });
  down();
  for (const fromBlock of [999_900n, 985_000n]) {
    sizes.length = 0;
    const { perPool } = await swapHistory(client(), 10, [...many, SHARED], { fromBlock });
    assert.deepEqual(perPool.map((a) => a.swaps), [...many.map(() => (fromBlock > 990_000n ? 0 : 1)), 0]);
    assert.ok(sizes.length < 30 && sizes.filter((n) => n > 10).length <= 9, "asked for " + sizes);
  }
});

test("a limit on requests is waited for, not answered with ten times as many", async () => {
  down();
  let refused = 0;
  const answer = node.methods.eth_getLogs;
  node.methods.eth_getLogs = (q) => { if (refused++ < 6) throw new NodeError(-32016, "Your IP has exceeded its requests per second capacity.", 429); return answer(q); }; // prettier-ignore
  swap(ONE, 995_000n, E18, ANN, { silent: true });
  assert.equal((await swapHistory(client(), 10, [ONE], { fromBlock: 991_001n })).perPool[0].swaps, 1);
  assert.deepEqual(asked, [[991_001n, HEAD]], "one range, in one piece");
});

test("more transfers than the index gives in one answer", async () => {
  for (let i = 0n; i < 1_300n; i++) swap(ONE, 300_000n + i * 7n, i % 3n ? E18 : -E18, i % 2n ? ANN : BOB);
  const [a] = (await swapHistory(client(), 10, [ONE])).perPool;
  assert.deepEqual([a.swaps, a.buys, a.sells, a.volume, a.traders.size], [1_300, 866, 434, 1_300n * E18, 2]);
});

test("the block of a moment, on a chain that became ten times faster", async () => {
  // Base: 2 seconds per block, and 0.2 since November 2026
  const [turn, head] = [53_555_781, 74_000_000];
  const at = (n: number) => 1_700_000_000 + Math.floor(n <= turn ? n * 2 : turn * 2 + (n - turn) * 0.2);
  node.methods.eth_blockNumber = () => toHex(head);
  let reads = 0;
  node.methods.eth_getBlockByNumber = ({ params: [n] }) => { if (n !== "latest") reads++; return { number: n, timestamp: toHex(at(n === "latest" ? head : Number(n))), transactions: [] }; }; // prettier-ignore
  const base = getPublicClient(8453) as PublicClient;
  for (const n of [1_000_000, 40_000_000, turn - 5, turn + 5, 60_000_000, head - 10]) {
    reads = 0;
    const got = at(Number(await blockBefore(base, at(n))));
    assert.ok(got <= at(n) && got >= at(n) - 3_600, n + ": " + (at(n) - got) + " s early");
    assert.ok(reads < 30, reads + " reads");
  }
  assert.equal(await blockBefore(base, at(head) + 60), BigInt(head), "not here yet");
});

test("a proposal's swaps from the index of its own site: bought is what brought money into the pool, although that index calls it the token out", async (t) => {
  const pool = (address: string, token: string, quote: string) => ({ venue: "univ3", address, token: { address: token, decimals: 18 }, quote: { address: quote, decimals: 18 } }) as unknown as Pool;
  const [GNO, SDAI, WETH, USDS] = ["0xfa759356d99abb2c1b6a14badaf2f15c4bdc3e76", "0xf1dc38488ec2760c0d4b291966e37595321dd0fa", "0x642a8d92b4fc8ecd504dfc169fbd15275354e620", "0xee3db3b2f2296a92d8e57bf61e9423b0e7f5e7e1"];
  // its answers of 27 December 2026. By the events sDAI went in for GNO twice, GNO went in for sDAI once, and WETH went in for USDS
  const row = (amount0: string, amount1: string, amountIn: string, tokenIn: string, amountOut: string, tokenOut: string) => ({ id: amount0, timestamp: "1782551000", origin: ANN, amount0, amount1, amountIn, amountOut, tokenIn: { id: tokenIn }, tokenOut: { id: tokenOut } });
  const swaps: Record<string, unknown[]> = {
    "0xf738ad8c0b45a962f9ccfbead7cc9ae734fc4869": [
      row("17.622", "-0.123098482706225656", "0.123098482706225656", GNO, "17.622", SDAI),
      row("0.003780820005331304", "-0.000070462118215221", "0.000070462118215221", GNO, "0.003780820005331304", SDAI),
      row("-0.005820552811495354", "0.000108846635322278", "0.005820552811495354", SDAI, "0.000108846635322278", GNO),
    ],
    "0xa95d30c125c20d001f6aed9f2eff1b8e5577dca3": [row("0.566923598914218788", "-914.020527414857467582", "914.020527414857467582", USDS, "0.566923598914218788", WETH)],
  };
  const [first, second] = Object.keys(swaps);
  t.mock.method(globalThis, "fetch", async (_: unknown, init: { body: string }) => Response.json({ data: { swaps: swaps[/pool: \\"(0x\w+)/.exec(init.body)![1]] ?? [] } }));
  const h = await indexedSwaps(100, [pool(first, GNO, SDAI), pool(second, WETH, USDS)]);
  assert.deepEqual(h.perPool.map((a) => [a.swaps, a.buys, a.sells, a.volume]), [[3, 2, 1, 17_631_601_372_816_826_658n], [1, 0, 1, 914_020_527_414_857_467_582n]]);
  // asked for any chain but Ethereum it answers with what it has of Gnosis: a pool on Base would be one that nobody has traded in
  await assert.rejects(indexedSwaps(8453, [pool("0x5f38deac5442f47915ffc315f82fd6b63bd934f7", GNO, SDAI)]), /does not have Base/);
});
