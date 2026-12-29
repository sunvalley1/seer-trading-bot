/**
 * A chain made of a table, for tests: "<address>.<function>" or "<address>.<function>(<arguments>)", and what it answers. Whatever
 * is not in the table is refused, as a contract without that function does. A single read and one inside Multicall3 go through the
 * same table, and both are packed and unpacked with an ABI: this file's on the one side, the code's own on the other.
 */
import { decodeFunctionData, decodeFunctionResult, encodeFunctionData, encodeFunctionResult, getAddress, parseAbi, toFunctionSelector, type Abi, type AbiFunction, type Address, type Hex, type PublicClient } from "viem";
import { marketViewAbi } from "../src/abis.js";
import { algebraPoolStateAbi, algebraQuoterAbi, quoterV2Abi, univ3PoolAbi, v4QuoterAbi, v4StateAbi } from "../src/dex.js";

const known = [
  ...parseAbi([
    "function allMarkets() view returns (address[])",
    "function marketName() view returns (string)",
    "function getChainId() view returns (uint256)",
    "function questionsIds() view returns (bytes32[])",
    "function templateId() view returns (uint256)",
    "function parentMarket() view returns (address)",
    "function parentOutcome() view returns (uint256)",
    "function numOutcomes() view returns (uint256)",
    "function outcomes(uint256) view returns (string)",
    "function wrappedOutcome(uint256) view returns (address, bytes)",
    "function conditionId() view returns (bytes32)",
    "function questionId() view returns (bytes32)",
    "function encodedQuestion() view returns (string)",
    "function conditionalTokens() view returns (address)",
    "function realitio() view returns (address)",
    "function realityProxy() view returns (address)",
    "function wrapped1155Factory() view returns (address)",
    "function collateralToken() view returns (address)",
    "function collateralToken1() view returns (address)",
    "function collateralToken2() view returns (address)",
    "function questionTimeout() view returns (uint32)",
    "function market() view returns (address)",
    "function proposal() view returns (address)",
    "function payoutDenominator(bytes32) view returns (uint256)",
    "function payoutNumerators(bytes32, uint256) view returns (uint256)",
    "function getOutcomeSlotCount(bytes32) view returns (uint256)",
    "function reopened_questions(bytes32) view returns (bytes32)",
    "function getOpeningTS(bytes32) view returns (uint32)",
    "function getTimeout(bytes32) view returns (uint32)",
    "function getFinalizeTS(bytes32) view returns (uint32)",
    "function getBestAnswer(bytes32) view returns (bytes32)",
    "function getBond(bytes32) view returns (uint256)",
    "function getMinBond(bytes32) view returns (uint256)",
    "function isPendingArbitration(bytes32) view returns (bool)",
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address, address) view returns (uint256)",
    "function convertToAssets(uint256) view returns (uint256)",
    "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
    "function getEthBalance(address) view returns (uint256)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function poolByPair(address, address) view returns (address)",
    "function getPool(address, address, uint24) view returns (address)",
    "function liquidity() view returns (uint128)",
    "function getLiquidity(bytes32) view returns (uint128)",
    "struct Session { address deployer; address parentMarket; address[] childMarkets; uint64 openedAt; uint64 completedAt; uint256 expectedChildCount; string metadataUri; }",
    "function sessionCount() view returns (uint256)",
    "function getSession(uint256) view returns (Session)",
  ]),
  ...([marketViewAbi, algebraPoolStateAbi, univ3PoolAbi, v4StateAbi, algebraQuoterAbi, quoterV2Abi, v4QuoterAbi].flat() as unknown as Abi),
] as Abi;
/** viem works out the selector of every function for every read, and that was most of the time these tests took. */
const bySelector = new Map(known.filter((f): f is AbiFunction => f.type === "function").map((f) => [toFunctionSelector(f), [f] as Abi]));
const multicall = parseAbi(["struct Asked { address target; bool allowFailure; bytes callData; }", "struct Said { bool success; bytes returnData; }", "function aggregate3(Asked[] calls) view returns (Said[])"]);

export type Table = Record<string, unknown>;
export interface FakeChain {
  client: PublicClient;
  table: Table;
  /** one line per request: the single read, or how many reads it carried */
  requests: string[];
  /** every read, also those inside a bigger request */
  reads: string[];
  /** more reads than this in one request are too much for the endpoint */
  most: number;
  /** an answer to many reads ends after this many of them, and says nothing about the rest */
  short: number;
  /** what fails like an endpoint that is not there: every request, or those that match. `reads`: what is asked in it, written as in `reads` above. */
  down: boolean | ((request: string, reads: readonly string[]) => boolean);
  code: Record<string, Hex>;
  now: number;
  /** what this chain says to one packed read, for another made-up chain that has these contracts, too; undefined when it has no such row */
  raw: (to: Address, data: Hex) => Hex | undefined;
}

/** The same row however its address and arguments are written, big letters or small. */
function anyCase(rows: Table): { table: Table; find: (key: string) => unknown } {
  const has = new Map(Object.entries(rows).map(([key, value]) => [key.toLowerCase(), { key, value }]));
  const table = new Proxy({} as Table, {
    get: (_, key) => has.get(String(key).toLowerCase())?.value,
    set: (_, key, value) => Boolean(has.set(String(key).toLowerCase(), { key: String(key), value })),
    has: (_, key) => has.has(String(key).toLowerCase()),
    deleteProperty: (_, key) => (has.delete(String(key).toLowerCase()), true),
    ownKeys: () => [...has.values()].map((r) => r.key),
    getOwnPropertyDescriptor: (_, key) => (has.has(String(key).toLowerCase()) ? { configurable: true, enumerable: true, writable: true, value: has.get(String(key).toLowerCase())!.value } : undefined),
  });
  return { table, find: (key) => has.get(key.toLowerCase())?.value };
}

/** A value that is a function is called with the arguments of the read. */
export function fakeChain(rows: Table = {}): FakeChain {
  const { table, find: row } = anyCase(rows);
  const it: FakeChain = { client: undefined as unknown as PublicClient, table, requests: [], reads: [], most: 1000, short: 1000, down: false, code: {}, now: Math.floor(Date.now() / 1000), raw: () => undefined };
  const open = (address: Address, data: Hex) => {
    const abi = bySelector.get(data.slice(0, 10) as Hex) ?? known, { functionName, args } = decodeFunctionData({ abi, data });
    const key = address.toLowerCase() + "." + functionName;
    return { abi, functionName, args, key, exact: key + "(" + (args ?? []).map(String).join(",").toLowerCase() + ")" };
  };
  const find = ({ abi, functionName, args, key, exact }: ReturnType<typeof open>): Hex | undefined => {
    it.reads.push(exact);
    const found = row(exact) ?? row(key);
    const value = typeof found === "function" ? found(...(args ?? [])) : found;
    return value === undefined ? undefined : encodeFunctionResult({ abi, functionName, result: value } as Parameters<typeof encodeFunctionResult>[0]);
  };
  it.raw = (to, data) => {
    try {
      return find(open(to, data));
    } catch {
      return undefined; // no function that this file knows
    }
  };
  const request = (what: string, reads: string[] = []) => {
    it.requests.push(what);
    if (it.down === true || (typeof it.down === "function" && it.down(what, reads))) throw new Error("HTTP request failed. fetch failed");
  };
  it.client = {
    readContract: async ({ address, abi, functionName, args }: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }) => {
      if (functionName === "aggregate3") {
        const calls = (args![0] as Array<{ target: Address; callData: Hex }>).map((c) => open(c.target, c.callData));
        request(calls.length + " reads", calls.map((c) => c.exact));
        if (calls.length > it.most) throw new Error("RPC Request failed: out of gas");
        const said = calls.slice(0, it.short).map(find).map((data) => ({ success: data !== undefined, returnData: data ?? ("0x" as Hex) }));
        return decodeFunctionResult({ abi: multicall, functionName: "aggregate3", data: encodeFunctionResult({ abi: multicall, functionName: "aggregate3", result: said }) });
      }
      const one = open(address, encodeFunctionData({ abi, functionName, args }));
      request(getAddress(address) + "." + functionName, [one.exact]);
      const data = find(one);
      if (data === undefined) throw new Error('The contract function "' + functionName + '" reverted.');
      return decodeFunctionResult({ abi, functionName, args, data });
    },
    getCode: async ({ address }: { address: Address }) => {
      request("code of " + getAddress(address));
      return it.code[address.toLowerCase()];
    },
    getBlock: async () => {
      request("block");
      return { timestamp: BigInt(it.now), number: 1n };
    },
  } as unknown as PublicClient;
  return it;
}

/** Address number n, to tell them apart in a failure. */
export const addr = (n: number): Address => getAddress("0x" + n.toString(16).padStart(40, "0"));
export const hash = (n: number): Hex => ("0x" + n.toString(16).padStart(64, "0")) as Hex;

/** The pauses between two tries of a read take no time while this runs. */
export async function withoutPauses<T>(work: () => Promise<T>): Promise<T> {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void) => real(f, 0)) as typeof setTimeout;
  try {
    return await work();
  } finally {
    globalThis.setTimeout = real;
  }
}
