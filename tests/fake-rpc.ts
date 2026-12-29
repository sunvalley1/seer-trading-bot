/**
 * An endpoint of all chains for the programs that a test starts, on 127.0.0.1: it knows the markets, coins and tokens the test
 * gives it, prices every dollar at a dollar, and refuses the rest. With `env` a program asks this endpoint, and nothing else in
 * the world answers it.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, getAddress, multicall3Abi, numberToHex, parseAbi, parseEther, parseUnits, zeroAddress, type Abi, type AbiFunction, type AbiParameter, type Address, type Hex } from "viem";
import { marketFactoryAbi, marketViewAbi } from "../src/abis.js";
import { SEER_ADDRESSES, type ChainId } from "../src/config.js";
import { COIN } from "../src/fund.js";
import { algebraPoolStateAbi, algebraQuoterAbi, quoterV2Abi, univ3PoolAbi, v4StateAbi } from "../src/dex.js";
import type { MarketInfo } from "../src/market-view.js";
import { openAnywhere } from "./any-port.js";
import { FakePool } from "./fake-pool.js";

const tokenAbi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function getConversionRate() view returns (uint256)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);
const contractAbi = parseAbi([
  "function marketName() view returns (string)",
  "function templateId() view returns (uint256)",
  "function questionsIds() view returns (bytes32[])",
  "function parentMarket() view returns (address)",
  "function parentOutcome() view returns (uint256)",
  "function allMarkets() view returns (address[])",
  "function poolByPair(address, address) view returns (address)",
  "function getPool(address, address, uint24) view returns (address)",
  "function liquidity() view returns (uint128)",
]);
const known = [...tokenAbi, ...contractAbi, ...parseAbi(["function getEthBalance(address) view returns (uint256)"]), ...univ3PoolAbi, ...algebraPoolStateAbi, ...algebraQuoterAbi, ...quoterV2Abi, ...v4StateAbi, ...(marketViewAbi as unknown as Abi), ...(marketFactoryAbi as unknown as Abi).filter((f) => f.type === "function" && f.name === "collateralToken")] as Abi;

export interface FakeWallet {
  /** of the chain's own coin, for fees */
  coin?: string;
  nonce?: number;
  /** by the token's address */
  tokens?: Record<string, string>;
}

/** Nothing, in the shape the ABI asks for. */
function nothing(p: AbiParameter): unknown {
  if (p.type.endsWith("[]")) return [];
  if ("components" in p) return Object.fromEntries((p.components as AbiParameter[]).map((c) => [c.name, nothing(c)]));
  if (p.type === "address") return zeroAddress;
  if (p.type === "string") return "";
  if (p.type === "bool") return false;
  if (/^bytes\d+$/.test(p.type)) return "0x" + "0".repeat(2 * Number(p.type.slice(5)));
  if (p.type === "bytes") return "0x";
  return Number(/\d+/.exec(p.type)?.[0] ?? 256) <= 48 ? 0 : 0n;
}
const VIEW = (marketViewAbi as unknown as AbiFunction[]).find((f) => f.name === "getMarket")!.outputs[0] as AbiParameter & { components: AbiParameter[] };
const EMPTY = nothing(VIEW) as MarketInfo;
/** a question that nobody has answered yet */
export const QUESTION = nothing({ ...VIEW.components.find((c) => c.name === "questions")!, type: "tuple" }) as MarketInfo["questions"][number];

/** Address number n. */
export const addr = (n: number): Address => getAddress("0x" + n.toString(16).padStart(40, "0"));
export const POOL = addr(0x9001);
/** What gas costs on each chain on a quiet day. */
const GAS_PRICE: Record<ChainId, bigint> = { 1: 10n ** 8n, 10: 10n ** 6n, 100: 10n ** 9n, 8453: 6n * 10n ** 6n };
/** Everything counts in 18 decimals but USDC, which people send on two of the chains. */
const decimalsOf = (chain: ChainId, token: Address) => (COIN[chain].address?.toLowerCase() === token.toLowerCase() ? COIN[chain].decimals : 18);
/** the price 1, as a pool keeps it */
const ONE = 1n << 96n;

export async function fakeRpc(money: Partial<Record<ChainId, { address: Address; symbol: string }>>) {
  const gasPrice = { ...GAS_PRICE };
  const markets = new Map<string, MarketInfo>();
  const wallets = new Map<string, FakeWallet>();
  const down = new Set<number>();
  const mute = new Set<number>();
  /** how long every answer takes, in ms, and on how many chains at once somebody waited for one meanwhile */
  const slow = { ms: 0, atOnce: 0 };
  const waiting: number[] = [];
  let pools = true;
  /** how many seconds ago the dollar prices were written */
  let priceAge = 0;
  /** the tokens of the markets that were given prices: they have the pools that go with these, and no other */
  const own = new Set<string>();
  /** pools with a price of their own, by chain */
  const priced: Array<{ chain: number; pool: FakePool }> = [];
  const at = (chain: number, of: (p: FakePool) => boolean) => priced.find((x) => x.chain === chain && of(x.pool))?.pool;
  const same = (a: unknown, b: Address) => String(a).toLowerCase() === b.toLowerCase();
  const between = (chain: number, a: unknown, b: unknown) => at(chain, (p) => [p.token, p.quote].every((c) => same(a, c.address) || same(b, c.address)));
  /** what a program asked that this endpoint has no answer for */
  const refused: string[] = [];
  const asked: string[] = [];
  const key = (chain: number, a: string) => chain + " " + a.toLowerCase();

  function call(chain: ChainId, to: Address, data: Hex): Hex {
    if (data.startsWith("0x82ad56cb")) {
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      const results = (args![0] as ReadonlyArray<{ target: Address; callData: Hex }>).map((c) => {
        try {
          return { success: true, returnData: call(chain, c.target, c.callData) };
        } catch {
          return { success: false, returnData: "0x" as Hex };
        }
      });
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results as never });
    }
    let name = "", args: readonly unknown[] = [];
    try {
      const d = decodeFunctionData({ abi: known, data });
      [name, args] = [d.functionName, d.args ?? []];
    } catch {
      /* said below */
    }
    asked.push(name + "(" + args.map(String).join(",") + ")");
    const root = money[chain];
    const market = markets.get(key(chain, to));
    const answer = (): unknown => {
      if (name === "allMarkets") return to.toLowerCase() === SEER_ADDRESSES[chain].MarketFactory.toLowerCase() ? [...markets].filter(([k]) => k.startsWith(chain + " ")).map(([, m]) => m.id) : [];
      if (market && name === "parentMarket") return market.parentMarket.id;
      if (market && ["marketName", "templateId", "questionsIds", "parentOutcome"].includes(name)) return market[name as keyof MarketInfo];
      if (name === "poolByPair" || name === "getPool") {
        const its = between(chain, args[0], args[1]);
        if (its) return name === "poolByPair" || Number(args[2]) === Math.round(its.shape.fee * 1e6) ? its.address : zeroAddress;
        return pools && !own.has(key(chain, String(args[0]))) && !own.has(key(chain, String(args[1]))) ? POOL : zeroAddress;
      }
      const pool = at(chain, (p) => same(to, p.address));
      if (name === "liquidity") return pool ? pool.liquidity : 1n;
      if (pool && name === "globalState") return [pool.x96, 0, Math.round(pool.shape.fee * 1e6), 0, 0, 0, true];
      if (pool && name === "slot0") return [pool.x96, 0, 0, 0, 0, 0, true];
      if (name === "quoteExactInputSingle" || name === "quoteExactOutputSingle") {
        const [q] = args as [{ tokenIn: Address; tokenOut: Address; amountIn?: bigint; amount?: bigint; sqrtPriceLimitX96: bigint }], long = args.length > 1, exact = name === "quoteExactInputSingle" ? "in" : "out";
        const its = long ? between(chain, args[0], args[1]) : q.tokenIn && between(chain, q.tokenIn, q.tokenOut);
        if (its) {
          const r = long ? its.swap(args[0] as Address, exact, args[2] as bigint, args[3] as bigint) : its.swap(q.tokenIn, exact, (q.amountIn ?? q.amount)!, q.sqrtPriceLimitX96), other = exact === "in" ? r.out : r.in;
          return long ? [other, Math.round(its.shape.fee * 1e6)] : [other, r.after, 0, 100_000n];
        }
      }
      if (name === "getMarket") return markets.get(key(chain, String(args[1])));
      if (name === "collateralToken") return root?.address;
      // that pool has the price 1 and 50 of everything in it, and gives one for one whatever is asked; none is on Uniswap v4
      if (name === "globalState") return [ONE, 0, 100, 0, 0, 0, true];
      if (name === "slot0") return [ONE, 0, 0, 0, 0, 0, true];
      if (name === "quoteExactInputSingle" || name === "quoteExactOutputSingle") {
        const asked = args[0] as { amountIn?: bigint; amount?: bigint };
        return args.length > 1 ? [args[2], 100] : [asked.amountIn ?? asked.amount, ONE, 0, 0n];
      }
      if (name === "getSlot0") return [0n, 0, 0, 0];
      if (name === "getLiquidity") return 0n;
      if (name === "getEthBalance") return parseEther(wallets.get(key(chain, String(args[0])))?.coin ?? "0");
      if (name === "balanceOf" && same(args[0], POOL)) return parseEther("50");
      if (name === "balanceOf" && at(chain, (p) => same(args[0], p.address))) return 10n ** 24n;
      if (name === "symbol") return root && same(to, root.address) ? root.symbol : "TOKEN";
      if (name === "decimals") return decimalsOf(chain, to);
      if (name === "balanceOf") return parseUnits(Object.entries(wallets.get(key(chain, String(args[0])))?.tokens ?? {}).find(([t]) => t.toLowerCase() === to.toLowerCase())?.[1] ?? "0", decimalsOf(chain, to));
      if (name === "convertToAssets") return args[0];
      if (name === "getConversionRate") return 10n ** 27n;
      if (name === "latestRoundData") return [1n, 10n ** 18n, 0n, BigInt(Math.floor(Date.now() / 1000) - priceAge), 1n];
      return undefined;
    };
    const value = answer();
    if (value === undefined) {
      if (!market) refused.push(chain + " " + to + " " + (name || data.slice(0, 10))); // a market says no to what only a proposal has
      throw new Error("execution reverted");
    }
    const outputs = (known.find((f) => f.type === "function" && f.name === name && (f.inputs.length === args.length)) as AbiFunction).outputs;
    return encodeAbiParameters(outputs, (outputs.length === 1 ? [value] : value) as never);
  }

  function reply(chain: ChainId, method: string, params: any[]): unknown {
    if (method === "eth_chainId") return numberToHex(chain);
    if (method === "eth_blockNumber") return "0x1";
    if (method === "eth_getBlockByNumber") return { number: "0x1", baseFeePerGas: numberToHex(gasPrice[chain]), timestamp: numberToHex(Math.floor(Date.now() / 1000)), transactions: [] };
    if (method === "eth_maxPriorityFeePerGas") return numberToHex(1_000_000);
    if (method === "eth_gasPrice") return numberToHex(gasPrice[chain]);
    if (method === "eth_getBalance") return numberToHex(parseEther(wallets.get(key(chain, params[0]))?.coin ?? "0"));
    if (method === "eth_getTransactionCount") return numberToHex(wallets.get(key(chain, params[0]))?.nonce ?? 0);
    if (method === "eth_getCode") return markets.has(key(chain, params[0])) || SEER_ADDRESSES[chain].MarketFactory.toLowerCase() === params[0].toLowerCase() ? "0x60" : "0x";
    if (method === "eth_call") return call(chain, params[0].to, params[0].data ?? params[0].input);
    refused.push(chain + " " + method);
    throw new Error("this endpoint does not do " + method);
  }

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      // a program of another test can still ask here, because its own endpoint had this port before
      if (!body) return void res.writeHead(400).end();
      const chain = Number(req.url!.slice(1)) as ChainId;
      if (mute.has(chain)) return void mute.add(-1);
      if (down.has(chain)) return void res.writeHead(503).end();
      const one = (q: { id: number; method: string; params?: any[] }) => {
        try {
          return { jsonrpc: "2.0", id: q.id, result: reply(chain, q.method, q.params ?? []) };
        } catch (e) {
          return { jsonrpc: "2.0", id: q.id, error: { code: 3, message: (e as Error).message } };
        }
      };
      const q = JSON.parse(body);
      const answer = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(q) ? q.map(one) : one(q)));
      if (!slow.ms) return void answer();
      waiting.push(chain);
      slow.atOnce = Math.max(slow.atOnce, new Set(waiting).size);
      setTimeout(() => (waiting.splice(waiting.indexOf(chain), 1), answer()), slow.ms);
    });
  });
  await openAnywhere(server);
  const { port } = server.address() as AddressInfo;
  return {
    /** an ordinary yes/no market, or what `over` makes of it; its last outcome is Invalid, as on the chain */
    market(chain: ChainId, address: Address, over: Partial<MarketInfo> = {}): void {
      const outcomes = over.outcomes ?? ["Yes", "No", "Invalid result"];
      const questionsIds = over.questionsIds ?? [("0x" + "11".repeat(32)) as Hex];
      const wrappedTokens = outcomes.map((_, i) => addr(Number(BigInt(address) % 1_000_000n) * 100 + i + 1));
      markets.set(key(chain, address), { ...EMPTY, id: address, marketName: "Will it rain?", outcomes, wrappedTokens, collateralToken: money[chain]!.address, templateId: 2n, questionsIds, questions: questionsIds.map(() => QUESTION), ...over });
    },
    /**
     * What the outcomes of a market cost, each in a pool of its own with real swap arithmetic; undefined for one without a pool. `money`: what
     * a pool takes until its token costs 1. The market's own tokens are the ones that market() gave it. Returns these pools.
     */
    prices(chain: ChainId, address: Address, each: ReadonlyArray<number | undefined>, money = 10_000): FakePool[] {
      const { wrappedTokens, collateralToken } = markets.get(key(chain, address))!, mine = new Set(wrappedTokens.map((t) => t.toLowerCase()));
      priced.splice(0, priced.length, ...priced.filter((x) => x.chain !== chain || !mine.has(x.pool.token.address.toLowerCase())));
      wrappedTokens.forEach((token, i) => {
        const price = each[i];
        own.add(key(chain, token));
        if (price !== undefined) priced.push({ chain, pool: new FakePool({ address: token, decimals: 18 }, { address: collateralToken, decimals: decimalsOf(chain, collateralToken) }, { price, from: 0.0001, to: 0.9999, money, fee: 0.0001 }) });
      });
      return priced.filter((x) => x.chain === chain && mine.has(x.pool.token.address.toLowerCase())).map((x) => x.pool);
    },
    wallet: (chain: ChainId, address: string, has: FakeWallet): void => void wallets.set(key(chain, address), has),
    down,
    /** chains of which nobody hears anything, as on a PC that is offline; -1 is among them as soon as somebody has asked one */
    mute,
    slow,
    /** what gas costs from now on */
    gas: (chain: ChainId, wei: bigint): void => void (gasPrice[chain] = wei),
    /** whether people trade the markets here, which they do unless told otherwise; what a pool holds this endpoint cannot say */
    pools: (on: boolean): void => void (pools = on),
    /** the dollar prices are as many seconds old from now on; the bot takes none that is older than two days */
    priceAge: (seconds: number): void => void (priceAge = seconds),
    refused,
    asked,
    /** what a contract says, for another endpoint that has no markets of its own (fake-ledger.ts) */
    call,
    tokenOf: (chain: ChainId, market: Address, outcome: number): Address => markets.get(key(chain, market))!.wrappedTokens[outcome],
    /** for the program: this endpoint for every chain, and a wall around it */
    env: {
      ...Object.fromEntries(Object.keys(SEER_ADDRESSES).map((c) => ["RPC_URL_" + c, "http://127.0.0.1:" + port + "/" + c])),
      NODE_USE_ENV_PROXY: "1",
      HTTPS_PROXY: "http://127.0.0.1:9",
      HTTP_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
    } as Record<string, string>,
    close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))),
  };
}
