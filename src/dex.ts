/**
 * The exchanges Seer outcome tokens trade on, per chain: addresses and ABIs. src/pools.ts finds the pools of a market, quotes, and
 * builds swaps with a price limit.
 *
 * Seer itself only mints and burns complete sets; every price comes from a pool of one outcome token and one other token.
 *   - Gnosis (100): Swapr v3 (Algebra). One pool per pair, no fee tier, `globalState()`, the router takes a deadline.
 *   - Ethereum (1), Optimism (10), Base (8453): Uniswap v3. A pool per fee tier, `slot0()`, SwapRouter02 (no deadline field).
 *     A few outcomes there trade in a Uniswap v4 pool with Seer's own limit-order hook instead.
 *
 * Where the addresses come from: read off the live chain, never typed from memory. The routers, quoters and position managers
 * name the factory below as theirs, and the v4 contracts the PoolManager. Optimism's Uniswap v3 addresses hold an unrelated
 * contract on Base, so code at an address proves nothing. `npm run verify-dex` repeats all of these checks.
 */
import { parseAbi, type Abi, type Address } from "viem";
import { chainTime } from "./clock.js";
import { MAX_TX_GAS, type ChainId } from "./config.js";
/**
 * Swapr v3 (Algebra) on Gnosis, verified on Blockscout on 6 and 7 September 2026.
 */
const SWAPR_GNOSIS = {
  factory: "0xA0864cCA6E114013AB0e27cbd5B6f4c8947da766", // AlgebraFactory (Swapr v3)
  nfpm: "0x91fd594c46d8b01e62dbdebed2401dde01817834", // NonfungiblePositionManager
  router: "0xffb643e73f280b97809a8b41f7232ab401a04ee1", // SwapRouter
  // Algebra Quoter. Verified 2026-09-18 by reading the chain: factory() returns the AlgebraFactory above, the
  // bytecode dispatches quoteExactInputSingle(address,address,uint256,uint160) (0x2d9ebd1d) and
  // quoteExactOutputSingle(address,address,uint256,uint160) (0x9e73c81d), and a live quote on a Seer outcome
  // pool matched that pool's globalState price to the 4th decimal.
  quoter: "0xcBaD9FDf0D2814659Eb26f600EFDeAF005Eda0F7",
} as const satisfies Record<string, Address>;

export type DexKind = "algebra" | "univ3";

export interface DexConfig {
  kind: DexKind;
  name: string;
  factory: Address;
  router: Address;
  /** Uniswap's QuoterV2; on Gnosis the Algebra Quoter (flat arguments, no fee) */
  quoter: Address;
  nfpm: Address;
  /** Uniswap fee tiers a pool can have. The order means nothing: the deepest live pool of a pair wins. */
  feeTiers: number[];
  poolUrl: (pool: Address) => string;
  /** Uniswap v2 factory, read only for an asset's unconditional spot price next to a futarchy proposal */
  v2Factory?: Address;
  v4?: V4Contracts;
}

/** Uniswap v4: all pools live in one contract, and a pool is named by a hash of its key. Read on-chain on 22 December 2026. */
export interface V4Contracts {
  poolManager: Address;
  stateView: Address;
  quoter: Address;
  /** takes a plain ERC-20 approval, no Permit2 */
  router: Address;
  /** Seer's limit-order hook. Every hooked pool found has it, with the fee and tick spacing of V4_POOL. */
  hook: Address;
}
/** What a hooked pool's key holds besides its two tokens and the hook. */
export const V4_POOL = { fee: 100, tickSpacing: 60 } as const;
const V4_ROUTER: Address = "0x00000000000044a361Ae3cAc094c9D1b14Eece97"; // the same on every chain

export const DEXES: Record<ChainId, DexConfig> = {
  1: {
    kind: "univ3",
    name: "Uniswap v3",
    factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", // SwapRouter02
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e", // QuoterV2
    nfpm: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
    feeTiers: [100, 500, 3000, 10000], // seen: 0.01% on the markets, 0.05% on the answers of futarchy proposals
    poolUrl: (p) => "https://app.uniswap.org/explore/pools/ethereum/" + p,
    v2Factory: "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f",
    v4: {
      poolManager: "0x000000000004444c5dc75cB358380D2e3dE08A90",
      stateView: "0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227",
      quoter: "0x52F0E24D1c21C8A0cB1e5a5dD6198556BD9E1203",
      router: V4_ROUTER,
      hook: "0xE10A429d18E90fbD44be3678d2AE1ef3c1691040",
    },
  },
  100: {
    kind: "algebra",
    name: "Swapr v3 (Algebra)",
    factory: SWAPR_GNOSIS.factory,
    router: SWAPR_GNOSIS.router,
    quoter: SWAPR_GNOSIS.quoter,
    nfpm: SWAPR_GNOSIS.nfpm,
    feeTiers: [0],
    poolUrl: (p) => "https://gnosisscan.io/address/" + p,
  },
  10: {
    kind: "univ3",
    name: "Uniswap v3",
    factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", // SwapRouter02
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e", // QuoterV2
    nfpm: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
    feeTiers: [100, 500, 3000, 10000], // seen: 0.01%
    poolUrl: (p) => "https://app.uniswap.org/explore/pools/optimism/" + p,
    v4: {
      poolManager: "0x9a13F98Cb987694C9F086b1F5eB990EeA8264Ec3",
      stateView: "0xc18a3169788F4F75A170290584ECA6395C75Ecdb",
      quoter: "0x1f3131A13296FB91C90870043742C3CDBFF1A8d7",
      router: V4_ROUTER,
      hook: "0x1f78E79C20d1E77526aC21E3651FABFc22035040",
    },
  },
  8453: {
    kind: "univ3",
    name: "Uniswap v3",
    factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
    router: "0x2626664c2603336E57B271c5C0b26F421741e481", // SwapRouter02
    quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a", // QuoterV2
    nfpm: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1",
    feeTiers: [100, 500, 3000, 10000], // seen: 0.01% and 0.3%
    poolUrl: (p) => "https://app.uniswap.org/explore/pools/base/" + p,
    v4: {
      poolManager: "0x498581fF718922c3f8e6A244956aF099B2652b2b",
      stateView: "0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71",
      quoter: "0x0d5e0F971ED27FBfF6c2837bf31316121532048D",
      router: V4_ROUTER,
      hook: "0x19E8B37E9f4d69927Da1e13e989a2f955ee39040",
    },
  },
};

export function getDex(chainId: ChainId): DexConfig {
  const dex = DEXES[chainId];
  if (!dex) throw new Error("Seer has no exchange on chain " + chainId + ".");
  return dex;
}

// ---------------------------------------------------------------- ABIs

export const univ3FactoryAbi = [
  { type: "function", name: "getPool", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }, { type: "uint24" }], outputs: [{ type: "address" }] },
] as const satisfies Abi;

export const algebraFactoryLookupAbi = [
  { type: "function", name: "poolByPair", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "address" }] },
] as const satisfies Abi;

export const univ3PoolAbi = [
  {
    type: "function",
    name: "slot0",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "observationIndex", type: "uint16" },
      { name: "observationCardinality", type: "uint16" },
      { name: "observationCardinalityNext", type: "uint16" },
      { name: "feeProtocol", type: "uint8" },
      { name: "unlocked", type: "bool" },
    ],
  },
  { type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ type: "uint128" }] },
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "fee", stateMutability: "view", inputs: [], outputs: [{ type: "uint24" }] },
] as const satisfies Abi;

export const algebraPoolStateAbi = [
  {
    type: "function",
    name: "globalState",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "price", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "fee", type: "uint16" },
      { name: "timepointIndex", type: "uint16" },
      { name: "communityFeeToken0", type: "uint8" },
      { name: "communityFeeToken1", type: "uint8" },
      { name: "unlocked", type: "bool" },
    ],
  },
] as const satisfies Abi;

export const quoterV2Abi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "amountIn", type: "uint256" },
          { name: "fee", type: "uint24" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "quoteExactOutputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "amount", type: "uint256" },
          { name: "fee", type: "uint24" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [
      { name: "amountIn", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const satisfies Abi;

/**
 * Algebra Quoter (Swapr v3, Gnosis): flat arguments and no fee tier, unlike Uniswap's QuoterV2 tuple. Like
 * QuoterV2 it is not a view: it runs the swap and reverts with the result, so it is called through eth_call.
 */
export const algebraQuoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tokenIn", type: "address" },
      { name: "tokenOut", type: "address" },
      { name: "amountIn", type: "uint256" },
      { name: "limitSqrtPrice", type: "uint160" },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "fee", type: "uint16" },
    ],
  },
  {
    type: "function",
    name: "quoteExactOutputSingle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tokenIn", type: "address" },
      { name: "tokenOut", type: "address" },
      { name: "amountOut", type: "uint256" },
      { name: "limitSqrtPrice", type: "uint160" },
    ],
    outputs: [
      { name: "amountIn", type: "uint256" },
      { name: "fee", type: "uint16" },
    ],
  },
] as const satisfies Abi;

/**
 * Algebra SwapRouter (Swapr v3, Gnosis). exactInputSingle has a deadline and no fee field; exactOutputSingle
 * keeps a uint24 fee field that Algebra ignores. Both selectors (0xbc651188, 0xdb3e2198) are in the deployed
 * bytecode; the Uniswap-shaped variants are not.
 */
export const algebraRouterAbi = [
  {
    type: "function",
    name: "exactInputSingle",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "recipient", type: "address" },
          { name: "deadline", type: "uint256" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
          { name: "limitSqrtPrice", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "exactOutputSingle",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "recipient", type: "address" },
          { name: "deadline", type: "uint256" },
          { name: "amountOut", type: "uint256" },
          { name: "amountInMaximum", type: "uint256" },
          { name: "limitSqrtPrice", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountIn", type: "uint256" }],
  },
] as const satisfies Abi;

/** Long enough for a person to confirm it in a browser wallet, short enough that a stuck swap does not go through hours later. */
const SWAP_DEADLINE_SECONDS = 30 * 60;
export const swapDeadline = () => BigInt(Math.floor(chainTime()) + SWAP_DEADLINE_SECONDS);

/** SwapRouter02 (Uniswap v3): the params tuple has NO deadline field. Verified against the bytecode. */
export const univ3RouterAbi = [
  {
    type: "function",
    name: "exactInputSingle",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "recipient", type: "address" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "exactOutputSingle",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "recipient", type: "address" },
          { name: "amountOut", type: "uint256" },
          { name: "amountInMaximum", type: "uint256" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountIn", type: "uint256" }],
  },
] as const satisfies Abi;

/** SwapRouter02's own way to give a swap a deadline: it refuses the calls inside once the time has passed. */
export const swapRouter02Abi = parseAbi(["function multicall(uint256 deadline, bytes[] data) payable returns (bytes[])"]);

/** What the routers of both exchanges offer besides swaps: several calls in one, and handing on what they hold, if it is at least so much. */
export const routerExtrasAbi = parseAbi(["function multicall(bytes[] data) payable returns (bytes[])", "function sweepToken(address token, uint256 amountMinimum, address recipient) payable"]);

/** Uniswap v4: reading a pool, quoting it, and swapping through the V4 router. A quote reverts when the pool cannot fill it. */
export const v4StateAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)", "function getLiquidity(bytes32 poolId) view returns (uint128)"]);
const V4_KEY = "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";
export const v4QuoterAbi = parseAbi([
  V4_KEY,
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function quoteExactOutputSingle(QuoteExactSingleParams params) returns (uint256 amountIn, uint256 gasEstimate)",
]);
export const v4RouterAbi = parseAbi([
  V4_KEY,
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, bool zeroForOne, PoolKey poolKey, bytes hookData, address receiver, uint256 deadline) payable returns (int256)",
  "function swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, bool zeroForOne, PoolKey poolKey, bytes hookData, address receiver, uint256 deadline) payable returns (int256)",
]);

export const erc20FullAbi = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const satisfies Abi;

/** Seer Router: complete-set mint/burn and redemption. Selectors verified in the deployed bytecode. */
export const seerRouterAbi = [
  { type: "function", name: "splitPosition", stateMutability: "nonpayable", inputs: [{ name: "collateralToken", type: "address" }, { name: "market", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "mergePositions", stateMutability: "nonpayable", inputs: [{ name: "collateralToken", type: "address" }, { name: "market", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  {
    type: "function",
    name: "redeemPositions",
    stateMutability: "nonpayable",
    inputs: [
      { name: "collateralToken", type: "address" },
      { name: "market", type: "address" },
      { name: "outcomeIndexes", type: "uint256[]" },
      { name: "amounts", type: "uint256[]" },
    ],
    outputs: [],
  },
] as const satisfies Abi;

// ---------------------------------------------------------------- asking a chain

/**
 * A contract call that reverted told us something true about the chain. A transport that timed out or got
 * rate-limited told us nothing at all - and silently turning the second into a default is how a scan decides
 * a funded market is empty. Public RPCs rate-limit hard when a scan makes hundreds of calls, so the two must
 * never be conflated: reverts are returned to the caller to interpret, transport failures are retried and
 * then thrown.
 *
 * Every endpoint of config.ts words a revert as code 3, "execution reverted" (asked on 23 December 2026), and an old contract's
 * failed check as "invalid opcode". viem also calls a bare "Internal error" (-32603) a revert, so what counts is what the
 * node said, not viem's name for it. "gas required exceeds" is a no as well, unless that node gives less than a transaction may have.
 */
export function isTransportError(e: unknown): boolean {
  const causes: Array<{ name?: string; code?: unknown; details?: string; message?: string; cause?: unknown }> = [];
  for (let x = e as (typeof causes)[number] | undefined; x && causes.length < 12; x = x.cause as typeof x) causes.push(x);
  if (/RPC failed after/.test(causes[0]?.message ?? "")) return true;
  // an answer that is empty or of another shape: whatever stands at this address does not have the function
  if (causes.some((x) => /ZeroDataError$|^AbiDecoding|^PositionOutOfBounds|^InvalidBytesBoolean/.test(x.name ?? ""))) return false;
  if (causes.some((x) => x.code === 3)) return false;
  const node = causes.filter((x) => x.name === "RpcRequestError").map((x) => x.details ?? "");
  const said = (node.length ? node : causes.map((x) => x.message ?? "")).join(" ");
  const gas = /gas required exceeds\D{0,20}(\d+)/i.exec(said)?.[1];
  return gas ? BigInt(gas) < MAX_TX_GAS : !/revert|invalid opcode|InvalidFEOpcode/i.test(said);
}

export async function withRetry<T>(fn: () => Promise<T>, label: string, attempts = 4): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (!isTransportError(e)) throw e;
      await new Promise((r) => setTimeout(r, 250 * 2 ** i));
    }
  }
  const { message = "", details } = (lastError ?? {}) as { message?: string; details?: string };
  throw new Error(label + ": RPC failed after " + attempts + " attempts - " + (details || message).split("\n")[0].slice(0, 200));
}
