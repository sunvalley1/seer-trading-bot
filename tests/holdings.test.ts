/** What a wallet holds, read while the endpoints are in trouble. "It has nothing" and "nobody answered" must never look the same. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { decodeFunctionResult, encodeFunctionResult, formatUnits, parseAbi, toFunctionSelector, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { marketViewAbi } from "../src/abis.js";
import { readBook } from "../src/book.js";
import { getPublicClient } from "../src/clients.js";
import { SEER_ADDRESSES } from "../src/config.js";
import { erc20FullAbi } from "../src/dex.js";
import { FACTORIES, forgetFactoryLists } from "../src/origin.js";
import { findRedeemable } from "../src/redeem-sweep.js";
import type { SeerMarket } from "../src/seer-api.js";
import { Down, node } from "./fake-node.js";
import { exchange } from "./fake-pools.js";

const ME: Address = "0x00000000000000000000000000000000000a11ce";
const CASH: Address = "0x2000000000000000000000000000000000000002";
const E18 = 10n ** 18n;
const NOTHING = ("0x" + "0".repeat(64)) as `0x${string}`, ONE = ("0x" + "1".padStart(64, "0")) as `0x${string}`;
const token = (n: number): Address => `0x5${String(n).padStart(39, "0")}`;
/** settled for the second outcome, of which the wallet has ten; nothing at all in the other one */
const markets = [1, 2].map((n) => ({ id: `0x4${String(n).padStart(39, "0")}`, chainId: 10, marketName: "Made-up question " + n, outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: [0, 1, 2].map((i) => token(10 * n + i)), collateralToken: CASH, parentMarket: { id: zeroAddress }, payoutReported: true })) as unknown as SeerMarket[];

const list = globalThis.fetch;
let site = 200;
globalThis.fetch = (async (...a: Parameters<typeof fetch>) => (String(a[0]).endsWith("/markets-search") ? new Response(JSON.stringify({ markets, count: markets.length }), { status: site }) : list(...a))) as typeof fetch;

beforeEach(() => {
  node.reset();
  site = 200;
  node.methods.graphql = ({ params: [query] }) => query.includes("TokenBalance") ? { TokenBalance: [{ token: token(21), balance: String(10n * E18), account: ME, chainId: "10" }], _meta: [{ progressBlock: 1, isReady: true }] } : { OutcomeTokenMarket: [{ token: token(21), market: { address: markets[1].id } }] };
  forgetFactoryLists();
  for (const f of FACTORIES[10]) node.contract(f.address, parseAbi(["function allMarkets() view returns (address[])"]), { allMarkets: () => (f.address === SEER_ADDRESSES[10].MarketFactory ? markets.map((m) => m.id) : []) });
  for (const m of markets) node.contract(m.id, parseAbi(["function parentMarket() view returns (address)", "function parentOutcome() view returns (uint256)"]), { parentMarket: () => zeroAddress, parentOutcome: () => 0n });
  exchange(10, { plain: [] });
  for (const t of markets.flatMap((m) => m.wrappedTokens)) node.contract(t, erc20FullAbi, { balanceOf: ([who]) => (t === token(21) && who.toLowerCase() === ME ? 10n * E18 : 0n), symbol: () => "T", decimals: () => 18 });
  node.contract(CASH, erc20FullAbi, { symbol: () => "CASH", balanceOf: () => 0n, decimals: () => 18 });
  const parent = { id: zeroAddress, marketName: "", outcomes: [], wrappedTokens: [], conditionId: NOTHING, payoutReported: false, payoutNumerators: [] };
  const view = { collateralToken1: zeroAddress, collateralToken2: zeroAddress, parentMarket: parent, parentOutcome: 0n, outcomesSupply: 0n, lowerBound: 0n, upperBound: 0n, parentCollectionId: NOTHING, conditionId: NOTHING, questionId: NOTHING, templateId: 2n, questions: [{ content_hash: NOTHING, arbitrator: zeroAddress, opening_ts: 1_700_000_000, timeout: 86_400, finalize_ts: 1_700_100_000, is_pending_arbitration: false, bounty: 0n, best_answer: ONE, history_hash: NOTHING, bond: 1n, min_bond: 1n }], questionsIds: [ONE], baseQuestionsIds: [ONE], payoutReported: true, payoutNumerators: [0n, 1n, 0n] };
  node.contract(SEER_ADDRESSES[10].MarketView, marketViewAbi, { getMarket: ([, id]) => { const m = markets.find((x) => x.id === id.toLowerCase())!; return { ...m, ...view, encodedQuestions: [[m.marketName, '"Yes","No"', "misc", "en_US"].join("\u241f")] }; } }); // prettier-ignore
});
const client = () => getPublicClient(10) as PublicClient;
const book = async () => (await readBook(client(), 10, ME, markets.map((m) => m.id))).positions.map((p) => [p.s.name, Number(formatUnits(p.ofRoot, 18))]);
const sweep = async () => (await findRedeemable(client(), 10, ME)).found.map((r) => [r.name, r.expected]);

test("a position is found while the first endpoints refuse to answer", async () => {
  const answer = node.methods.eth_call;
  const refusing = new Set<string>();
  node.methods.eth_call = (asked) => {
    if (refusing.size < 2) refusing.add(asked.host);
    if (refusing.has(asked.host)) throw new Down(429);
    return answer(asked);
  };
  assert.deepEqual([await book(), await sweep()], [[["Made-up question 2", 10]], [["Made-up question 2", 10]]]);
});

test("while the public index is silent, every settled market of the website is looked at; when both are, that is an error", async () => {
  node.methods.graphql = () => { throw new Down(503); }; // prettier-ignore
  assert.deepEqual(await sweep(), [["Made-up question 2", 10]]);
  site = 503;
  await assert.rejects(sweep, /^Error: Seer's public index did not answer \(HTTP 503\), and app\.seer\.pm did not answer \(HTTP 503\)$/);
});

test("a position is found although an endpoint leaves out the end of a long answer", async () => {
  const abi = parseAbi(["struct Result { bool success; bytes returnData; }", "function aggregate3(uint256) returns (Result[])"]);
  const whole = node.methods.eth_call;
  node.methods.eth_call = (asked) => {
    const data = whole(asked) as Hex;
    if (!String(asked.params[0].data ?? asked.params[0].input).startsWith(toFunctionSelector("aggregate3((address,bool,bytes)[])"))) return data;
    return encodeFunctionResult({ abi, functionName: "aggregate3", result: decodeFunctionResult({ abi, functionName: "aggregate3", data }).slice(0, 1) });
  };
  assert.deepEqual([await book(), await sweep()], [[["Made-up question 2", 10]], [["Made-up question 2", 10]]]);
});

test("when none answers, that is an error: neither an empty wallet nor nothing to collect", async () => {
  node.methods.eth_call = () => { throw new Down(429); }; // prettier-ignore
  await assert.rejects(book, /RPC failed after/);
  await assert.rejects(sweep, /RPC failed after/);
  // and when only the wallet's own tokens get no answer, neither
  node.methods.eth_call = (asked) => { if (JSON.stringify(asked.params).toLowerCase().includes("70a08231000000000000000000000000" + ME.slice(2))) throw new Down(429); return node.call(asked.params[0]); }; // prettier-ignore
  await assert.rejects(book, /the wallet's balances on Optimism: RPC failed after/);
  await assert.rejects(sweep, /the wallet's balances on Optimism: RPC failed after/);
});
