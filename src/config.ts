/**
 * The four chains, their endpoints, and the contracts and tokens that the bot knows on them.
 *
 * Where the addresses come from: Seer's own list, https://seer-3.gitbook.io/seer-documentation/developers/contracts/deployed-contracts,
 * and what the contracts say about each other. `npm run verify-dex` asks the chain for all of them again. None is ever made up.
 */
import { defineChain, type Address, type Chain } from "viem";
import { chainConfig } from "viem/op-stack";

export type ChainId = 100 | 1 | 8453 | 10;

/**
 * What viem knows of a chain (tests/chains.test.ts holds it against viem's own). They do not come from "viem/chains", because Node
 * then reads the files of all 700 chains there, and every command starts a second or two later. No address of an endpoint is in
 * them: which ones are asked is said in PUBLIC_RPC.
 */
const chain = (id: ChainId, name: string, coin: Chain["nativeCurrency"], blockTime: number, explorer: { name: string; url: string }, multicall3Since: number, more: Partial<Pick<Chain, "contracts" | "formatters" | "serializers">> = {}): Chain =>
  defineChain({ ...more, id, name, nativeCurrency: coin, blockTime, rpcUrls: { default: { http: [] } }, blockExplorers: { default: explorer }, contracts: { ...more.contracts, multicall3: { address: "0xca11bde05977b3631167028862be2a173976ca11", blockCreated: multicall3Since } } });
const ETHER = { name: "Ether", symbol: "ETH", decimals: 18 };
/** On the chains of the OP Stack a transaction also costs something on Ethereum: a receipt says how much it was, and one of the contracts how much it will be. */
const { formatters, serializers, contracts } = chainConfig;

export const CHAINS: Record<ChainId, Chain> = {
  100: chain(100, "Gnosis", { name: "xDAI", symbol: "XDAI", decimals: 18 }, 5_000, { name: "Gnosisscan", url: "https://gnosisscan.io" }, 21022491),
  1: chain(1, "Ethereum", ETHER, 12_000, { name: "Etherscan", url: "https://etherscan.io" }, 14353601),
  8453: chain(8453, "Base", ETHER, 2_000, { name: "Basescan", url: "https://basescan.org" }, 5022, { formatters, serializers, contracts }),
  10: chain(10, "OP Mainnet", ETHER, 2_000, { name: "Optimism Explorer", url: "https://optimistic.etherscan.io" }, 4286263, { formatters, serializers, contracts }),
};

export const CHAIN_NAMES: Record<ChainId, string> = {
  100: "Gnosis Chain",
  1: "Ethereum Mainnet",
  8453: "Base",
  10: "Optimism",
};

/** The same as people say them, for sentences a person reads. */
export const CHAIN_SHORT: Record<ChainId, string> = {
  100: "Gnosis",
  10: "Optimism",
  8453: "Base",
  1: "Ethereum",
};

/**
 * Public endpoints without a key, best first, one list per job:
 *   read      the state of the chain, hundreds of reads or 40 quotes in one request
 *   simulate  a whole trade before it is sent: eth_simulateV1 with 500M gas in a block, 68 calls and more. The first one here is never the
 *             one that is read from first: a price that is wrong or old there shows when another one checks the trade (simulate.ts)
 *   logs      event logs of any age; the widest range of blocks differs (1,000 to 100,000), one block always works
 * Each was asked for exactly that on 23 December 2026. Left out: 1rpc.io (over its usage limit within a few requests), drpc.org
 * on Ethereum and Optimism (refused most of them), publicnode for simulations on Optimism and Base (50M gas at most) and for old
 * logs, mainnet.base.org for logs (never), tenderly for simulations. rpc.mevblocker.io leaves about one request in ten without an answer,
 * and that takes twelve seconds each time, so it is the last one wherever others can do the same.
 *
 * Free endpoints change without notice, and some refuse whole countries: the chains' own mainnet.optimism.io and
 * rpc.gnosischain.com can answer 403 to every request from one place for weeks and be fine again after that. So every job has
 * several, of different operators, and one that fails is left alone for a while (src/clients.ts). RPC_URL_<chain> in .env goes
 * before all, and for `simulate` behind the first.
 */
export const PUBLIC_RPC: Record<ChainId, Record<"read" | "simulate" | "logs", readonly string[]>> = {
  100: {
    read: ["https://rpc.gnosis.gateway.fm", "https://gnosis-rpc.publicnode.com", "https://rpc.gnosischain.com", "https://gnosis.drpc.org"],
    simulate: ["https://rpc.gnosischain.com", "https://rpc.gnosis.gateway.fm", "https://gnosis.drpc.org"],
    logs: ["https://rpc.gnosischain.com", "https://rpc.gnosis.gateway.fm", "https://gnosis-rpc.publicnode.com"],
  },
  10: {
    read: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com", "https://optimism.public.blockpi.network/v1/rpc/public", "https://10.rpc.thirdweb.com"],
    simulate: ["https://optimism.public.blockpi.network/v1/rpc/public", "https://mainnet.optimism.io", "https://10.rpc.thirdweb.com"],
    logs: ["https://mainnet.optimism.io", "https://optimism.gateway.tenderly.co", "https://10.rpc.thirdweb.com"],
  },
  8453: {
    read: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.public.blockpi.network/v1/rpc/public", "https://8453.rpc.thirdweb.com"],
    simulate: ["https://base.public.blockpi.network/v1/rpc/public", "https://mainnet.base.org", "https://8453.rpc.thirdweb.com"],
    logs: ["https://base.gateway.tenderly.co", "https://8453.rpc.thirdweb.com"],
  },
  1: {
    read: ["https://eth.rpc.blxrbdn.com", "https://ethereum-rpc.publicnode.com", "https://ethereum.public.blockpi.network/v1/rpc/public", "https://1.rpc.thirdweb.com", "https://rpc.mevblocker.io"],
    simulate: ["https://ethereum.public.blockpi.network/v1/rpc/public", "https://eth.rpc.blxrbdn.com", "https://1.rpc.thirdweb.com", "https://rpc.mevblocker.io"],
    logs: ["https://rpc.mevblocker.io", "https://1.rpc.thirdweb.com", "https://mainnet.gateway.tenderly.co"],
  },
};
/** One transaction may not have more gas than this, on any of the four chains; the nodes refuse to even estimate above it. */
export const MAX_TX_GAS = 16_777_216n;

/** Native token used for gas AND for Reality.eth bonds (minBond is denominated in this). */
export const NATIVE_SYMBOL: Record<ChainId, string> = {
  100: "xDAI",
  1: "ETH",
  8453: "ETH",
  10: "ETH",
};

export interface SeerAddresses {
  MarketFactory: Address;
  /**
   * The newer reader, the one in Seer's own list of contracts. The one before it fails on a market that hangs on another
   * one and has more outcomes than that. This one's answer has a field more (baseQuestionsIds): address and ABI only work
   * together. Checked on 2026-12-23 against the markets' own getters on all four chains.
   */
  MarketView: Address;
  /** GnosisRouter on Gnosis, MainnetRouter on Ethereum, Router on OP-stack chains. */
  Router: Address;
  RealityProxy: Address;
  MarketImplementation: Address;
  /** Holds every outcome token's backing and says what each outcome was paid. The factory's own conditionalTokens(). */
  ConditionalTokens: Address;
  /** The oracle: Reality.eth 3.0. The factory's own realitio(). */
  Reality: Address;
  /** What an ordinary market without a parent is made from: sDAI or sUSDS. The factory's own collateralToken(). */
  Collateral: Address;
}

export const SEER_ADDRESSES: Record<ChainId, SeerAddresses> = {
  100: {
    MarketFactory: "0x83183DA839Ce8228E31Ae41222EaD9EDBb5cDcf1",
    MarketView: "0x010Bc82218C4857CBF5639B0046E0E05a678D8D4",
    Router: "0xeC9048b59b3467415b1a38F63416407eA0c70fB8",
    RealityProxy: "0xc260ADfAC11f97c001dC143d2a4F45b98e0f2D6C",
    MarketImplementation: "0x8F76bC35F8C72E5e2Ec55ebED785da5efaa9636a",
    ConditionalTokens: "0xCeAfDD6bc0bEF976fdCd1112955828E00543c0Ce",
    Reality: "0xE78996A233895bE74a66F451f1019cA9734205cc",
    Collateral: "0xaf204776c7245bF4147c2612BF6e5972Ee483701",
  },
  1: {
    MarketFactory: "0x1F728c2fD6a3008935c1446a965a313E657b7904",
    MarketView: "0xcBBbABD15895ae7b2e28BE6f250729098F1c69FA",
    Router: "0x886Ef0A78faBbAE942F1dA1791A8ed02a5aF8BC6",
    RealityProxy: "0xC72f738e331b6B7A5d77661277074BB60Ca0Ca9E",
    MarketImplementation: "0x8bdC504dC3A05310059c1c67E0A2667309D27B93",
    ConditionalTokens: "0xC59b0e4De5F1248C1140964E0fF287B192407E0C",
    Reality: "0x5b7dD1E86623548AF054A4985F7fc8Ccbb554E2c",
    Collateral: "0x83F20F44975D03b1b09e64809B757c47f942BEeA",
  },
  8453: {
    MarketFactory: "0x886Ef0A78faBbAE942F1dA1791A8ed02a5aF8BC6",
    MarketView: "0xDd193f64dbe184891f0beb3510AD69b5DC849BD1",
    Router: "0x3124e97ebF4c9592A17d40E54623953Ff3c77a73",
    RealityProxy: "0xfE8bF5140F00de6F75BAFa3Ca0f4ebf2084A46B2",
    MarketImplementation: "0xC72f738e331b6B7A5d77661277074BB60Ca0Ca9E",
    ConditionalTokens: "0xAb797C4C6022A401c31543E316D3cd04c67a87fC",
    Reality: "0x2F39f464d16402Ca3D8527dA89617b73DE2F60e8",
    Collateral: "0x5875eEE11Cf8398102FdAd704C9E96607675467a",
  },
  10: {
    MarketFactory: "0x886Ef0A78faBbAE942F1dA1791A8ed02a5aF8BC6",
    MarketView: "0xDd193f64dbe184891f0beb3510AD69b5DC849BD1",
    Router: "0x179d8F8c811B8C759c33809dbc6c5ceDc62D05DD",
    RealityProxy: "0xfE8bF5140F00de6F75BAFa3Ca0f4ebf2084A46B2",
    MarketImplementation: "0xAb797C4C6022A401c31543E316D3cd04c67a87fC",
    ConditionalTokens: "0x8bdC504dC3A05310059c1c67E0A2667309D27B93",
    Reality: "0x0eF940F7f053a2eF5D6578841072488aF0c7d89A",
    Collateral: "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0",
  },
};

/**
 * Seer's futarchy contracts per chain and family (see src/futarchy.ts for what the families are).
 */
export type FutarchyFamily = "binary" | "categorical";
export interface FutarchyDeployment {
  /** creates the proposals; allMarkets() is the list of genuine ones */
  factory: Address;
  /** split, merge and redeem */
  router: Address;
  /** what every proposal of this factory is an EIP-1167 clone of */
  implementation: Address;
}
/**
 * Read live on 2026-12-22/23: code, getters and selectors of each. Keyed by chain ON PURPOSE: the same two-outcome
 * addresses are the futarchy contracts on Ethereum and Base, but other contracts on Optimism.
 */
export const FUTARCHY: Partial<Record<ChainId, Partial<Record<FutarchyFamily, FutarchyDeployment>>>> = {
  100: {
    binary: { factory: "0xa6cB18FCDC17a2B44E5cAd2d80a6D5942d30a345", router: "0x7495a583ba85875d59407781b4958ED6e0E1228f", implementation: "0xd342Be91a711e70736C4f0880AF3438B835Eab66" },
    categorical: { factory: "0x4e79be3a63b09d22D4DAfcd66Feb00535A654295", router: "0x97Fa06A3067bC5faB00D28A30aC7E8555742a023", implementation: "0xec4fb999Db0e8cA28011D85EAD177810055b484c" },
  },
  1: {
    binary: { factory: "0xf9369c0F7a84CAC3b7Ef78c837cF7313309D3678", router: "0xAc9Bf8EbA6Bd31f8E8c76f8E8B2AAd0BD93f98Dc", implementation: "0x0956b70AC0Eca45DB9661a1cEE96B2e7062d8a1C" },
    categorical: { factory: "0x2342B838f9fAFb14789B91D6702123a481496041", router: "0xe5a4dFff551aDD6efd317b11E1E3aab556aDD300", implementation: "0xDd193f64dbe184891f0beb3510AD69b5DC849BD1" },
  },
  8453: {
    binary: { factory: "0xf9369c0F7a84CAC3b7Ef78c837cF7313309D3678", router: "0xAc9Bf8EbA6Bd31f8E8c76f8E8B2AAd0BD93f98Dc", implementation: "0x0956b70AC0Eca45DB9661a1cEE96B2e7062d8a1C" },
  },
};

/**
 * Tokens people price things IN, most money-like first: which collateral of a proposal is the money. On Gnosis about
 * 140 proposals were created with sDAI or WXDAI as collateralToken1 and GNO as collateralToken2.
 */
export const MONEY_TOKENS: Partial<Record<ChainId, Address[]>> = {
  100: ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d", "0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83", "0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0", "0x4ECaBa5870353805a9F068101A40E0f32ed605C6", "0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1", "0x6C76971f98945AE98dD7d4DFcA8711ebea946eA6", "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb"],
  1: ["0xdC035D45d973E3EC169d2276DDab16f1e407384F", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "0x6B175474E89094C44Da98b954EedeAC495271d0F", "0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f", "0x83F20F44975D03b1b09e64809B757c47f942BEeA", "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"],
  8453: ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "0x820C137fa70C8691f0e44Dc420a5e53c168921Dc", "0x5875eEE11Cf8398102FdAd704C9E96607675467a", "0x4200000000000000000000000000000000000006"],
};

/** Where the asset's own price is looked for when it has no direct pool with money in it: asset -> hub -> money. */
export const SPOT_HUBS: Partial<Record<ChainId, Address[]>> = {
  1: ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"],
  100: ["0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d", "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb"],
};

/** Chainlink USD feeds and vaults behind money.ts; every one read live (description(), latestRoundData()). */
export const USD_FEEDS: Partial<Record<ChainId, Record<string, Address>>> = {
  1: {
    "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", // WETH: ETH / USD
    "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0": "0x164b276057258d81941e97B0a900D4C7B358bCe0", // wstETH / USD Calculated
    "0xdc035d45d973e3ec169d2276ddab16f1e407384f": "0xfF30586cD0F29eD462364C7e81375FC0C71219b1", // USDS
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6", // USDC
    "0xdac17f958d2ee523a2206206994597c13d831ec7": "0x3E7d1eAB13ad0104d2750B8863b489D65364e32D", // USDT
    "0x6b175474e89094c44da98b954eedeac495271d0f": "0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9", // DAI
    "0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f": "0x3f12643D3f6f874d39C2a4c9f2Cd6f2DbAC877FC", // GHO
    "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9": "0x547a514d5e3769680Ce22B2361c10Ea13619e8a9", // AAVE
  },
  100: {
    "0xe91d153e0b41518a2ce8dd3d7944fa863463a97d": "0x678df3415fc31947dA4324eC63212874be5a82f8", // WXDAI: DAI / USD
    "0xddafbb505ad214d7b80b1f830fccc89b60fb7a83": "0x26C31ac71010aF62E6B486D1132E266D6298857D", // USDC
    "0x2a22f9c3b484c3629090feed35f17ff8f88f76f0": "0x26C31ac71010aF62E6B486D1132E266D6298857D", // USDC.e
    "0x6a023ccd1ff6f2045c3309768ead9e68f978f6e1": "0xa767f745331D267c7751297D982b050c93985627", // WETH: ETH / USD
    "0x9c58bacc331c9aa871afd802db6379a98e80cedb": "0x22441d81416430A54336aB28765abd31a792Ad37", // GNO
  },
  8453: { "0x4200000000000000000000000000000000000006": "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "0x7e860098F58bBFC8648a4311b374B1D669a2bc6B" },
  10: { "0x4200000000000000000000000000000000000006": "0x13e3Ee699D1909E989722E753853AE30b17e08c5", "0x0b2c639c533813f4aa9d7837caf62653d097ff85": "0x16a9FA2FDa030272Ce99B29CF780dFA30361E0f3" },
};
/**
 * A token that stands for one on Ethereum and is priced there. Gnosis: each token's bridgeContract(), the same for all four,
 * answers nativeTokenAddress(token) = this Ethereum address. Base: USDS is the usds() of Spark's PSM3, which swaps it one for
 * one for USDC. Read live on 2026-12-23; tests/live/money.live.ts checks it again.
 */
export const BRIDGED_FROM: Partial<Record<ChainId, Record<string, { chainId: ChainId; token: Address }>>> = {
  100: {
    "0x37b60f4e9a31a64ccc0024dce7d0fd07eaa0f7b3": { chainId: 1, token: "0x93ED3FBe21207Ec2E8f2d3c3de6e058Cb73Bc04d" }, // PNK
    "0x4ecaba5870353805a9f068101a40e0f32ed605c6": { chainId: 1, token: "0xdAC17F958D2ee523a2206206994597C13D831ec7" }, // USDT
    "0x6c76971f98945ae98dd7d4dfca8711ebea946ea6": { chainId: 1, token: "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0" }, // wstETH
    "0x177127622c4a00f3d409b75571e12cb3c8973d3c": { chainId: 1, token: "0xDEf1CA1fb7FBcDC777520aa7f396b4E015F497aB" }, // COW
  },
  8453: { "0x820c137fa70c8691f0e44dc420a5e53c168921dc": { chainId: 1, token: "0xdC035D45d973E3EC169d2276DDab16f1e407384F" } }, // USDS
};
/**
 * Dollars that exchanges also send on these chains, and that a person sends by mistake where the bot asks for USDC. It never trades with
 * them, but it has to see them, to say so and to send them back. Bridged USDC calls itself USDC like the real one, so the names are those
 * of Optimism's own list of tokens. Read live on 2026-12-25: the bridged ones name the coin of Ethereum that they stand for.
 */
export const OTHER_DOLLARS: Partial<Record<ChainId, Record<string, string>>> = {
  10: {
    "0x7f5c764cbc14f9669b88837ca1490cca17c31607": "USDC.e",
    "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58": "USDT",
    "0x01bff41798a0bcf287b996046ca68b395dbc1071": "USDT0",
    "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1": "DAI",
  },
  8453: {
    "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca": "USDbC",
    "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2": "USDT",
    "0x50c5725949a6f0c72e6c4a641f24049a917db0cb": "DAI",
  },
};
/** ERC-4626 money: worth convertToAssets(1) of its asset. */
export const VAULT_MONEY: Partial<Record<ChainId, Record<string, Address>>> = {
  1: { "0x83f20f44975d03b1b09e64809b757c47f942beea": "0x6B175474E89094C44Da98b954EedeAC495271d0F", "0xa3931d71877c0e7a3148cb7eb4463524fec27fbd": "0xdC035D45d973E3EC169d2276DDab16f1e407384F" },
  100: { "0xaf204776c7245bf4147c2612bf6e5972ee483701": "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d" },
};

/**
 * sUSDS on Optimism and Base is a bridged token, no vault, so it does not say itself what it is worth. Spark's PSM3 there
 * swaps it at the rate of this provider (1e27 = one dollar coin). Read live on 2026-12-23: rateProvider() of PSM3
 * 0x1601843c5E9bC251A3272907010AFa41Fa18347E on Base and 0xe0F9978b907853F354d79188A3dEfbD41978af62 on Optimism, whose
 * susds() is this token; both gave 1.1207075, the rate of the vault on Ethereum. `dollar` is the chain's USDC, the coin
 * the PSM pays, and it has a feed above. tests/live/money.live.ts checks all of this again.
 */
export const SAVINGS_RATE: Partial<Record<ChainId, Record<string, { provider: Address; dollar: Address }>>> = {
  10: { "0xb5b2dc7fd34c249f4be7fb1fcea07950784229e0": { provider: "0x6E53585449142A5E6D5fC918AE6BEa341dC81C68", dollar: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" } },
  8453: { "0x5875eee11cf8398102fdad704c9e96607675467a": { provider: "0x65d946e533748A998B1f0E430803e39A6388f7a1", dollar: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" } },
};

/**
 * Spark's exchange for its own savings dollar (PSM3): USDC for sUSDS and back at the rate above, without a fee, as long as it has the
 * one that is wanted. From Spark's registry of addresses. Read live on 2026-12-24: usdc(), susds() and rateProvider() are the ones
 * above; the one on Base held 1.0 million USDC and 3.8 million sUSDS, the one on Optimism 4 USDC and half a sUSDS.
 */
export const SPARK_PSM3: Partial<Record<ChainId, Address>> = {
  10: "0xe0F9978b907853F354d79188A3dEfbD41978af62",
  8453: "0x1601843c5E9bC251A3272907010AFa41Fa18347E",
};
/**
 * Makes sDAI out of plain xDAI on Gnosis, and plain xDAI out of sDAI, each in one transaction. It is the savingsXDaiAdapter() of
 * Seer's own router. Read live on 2026-12-24: sDAI() and wxdai() are the tokens above, and its source is on Sourcify.
 */
export const SAVINGS_XDAI_ADAPTER: Address = "0xD499b51fcFc66bd31248ef4b28d656d67E591A94";

/** Every outcome token on every chain is made by this factory, and says so (factory() read live on four chains, 2026-12-23). */
export const WRAPPED_1155_FACTORY: Address = "0xD194319D1804C1051DD21Ba1Dc931cA72410B79f";

/**
 * The public index of Seer's events on all four chains: balances of every outcome token, and which market a token belongs to.
 * Its _meta says up to which block it has read. The address is the one Seer's own site used on 2026-12-23, and it changes
 * when they put up a new version: whoever asks it has to be able to read the chain instead.
 */
export const SEER_INDEX = "https://indexer.hyperindex.xyz/798eb82/v1/graphql";

/** The chain's wrapped native token (WETH9 on Ethereum), which a buy may top up from ETH. Checked by verify-dex. */
export const WRAPPED_NATIVE: Partial<Record<ChainId, Address>> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  100: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
  8453: "0x4200000000000000000000000000000000000006",
  10: "0x4200000000000000000000000000000000000006",
};

/**
 * Endpoints that keep a signed transaction out of the public mempool, so nobody can sandwich a swap: tried first, and
 * the public endpoints only if none of them accepts it. On Ethereum a swap seen in the public mempool can be
 * front-run for up to its slippage tolerance; on Gnosis and Optimism there is no such mempool to speak of.
 */
export const PRIVATE_BROADCAST_RPC: Partial<Record<ChainId, string[]>> = {
  1: ["https://rpc.mevblocker.io", "https://rpc.flashbots.net/fast"],
};

export function appMarketUrl(chainId: ChainId, market: Address): string {
  return `https://app.seer.pm/markets/${chainId}/${market}`;
}

export function parseChainId(value: string | number | undefined): ChainId {
  // `--chain` with nothing after it arrives as true, which Number() makes 1: Ethereum
  const id = (value as unknown) === true ? NaN : Number(value ?? (process.env.CHAIN_ID?.trim() || 100));
  if (!(id in CHAINS)) {
    throw new Error(((value as unknown) === true ? "--chain needs a number after it" : `There is no chain "${value ?? process.env.CHAIN_ID}" here`) + ": 100 (Gnosis), 10 (Optimism), 8453 (Base) or 1 (Ethereum).");
  }
  return id as ChainId;
}
