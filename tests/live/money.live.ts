/** The dollar values behind the limits, and the addresses they come from, checked on-chain again. Reads only. */
import assert from "node:assert/strict";
import test from "node:test";
import { formatUnits, isAddressEqual, parseAbi, parseUnits, type PublicClient } from "viem";
import { marketFactoryAbi } from "../../src/abis.js";
import { getPublicClient } from "../../src/clients.js";
import { BRIDGED_FROM, CHAIN_SHORT, CHAINS, SAVINGS_RATE, SEER_ADDRESSES, SPARK_PSM3, WRAPPED_1155_FACTORY, WRAPPED_NATIVE, type ChainId } from "../../src/config.js";
import { COIN, fairFor, SAVINGS } from "../../src/fund.js";
import { savingsRate, usdPerToken, usdPerUnit } from "../../src/money.js";

const abi = parseAbi([
  "function rateProvider() view returns (address)",
  "function susds() view returns (address)",
  "function usdc() view returns (address)",
  "function getConversionRate() view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function allMarkets() view returns (address[])",
  "function wrappedOutcome(uint256) view returns (address, bytes)",
  "function factory() view returns (address)",
  "function bridgeContract() view returns (address)",
  "function nativeTokenAddress(address) view returns (address)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function usds() view returns (address)",
  "function previewSwapExactIn(address, address, uint256) view returns (uint256)",
]);
const client = (chain: ChainId) => getPublicClient(chain) as PublicClient;

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  test("the money of " + CHAIN_SHORT[chain] + " has a value in dollars, and its outcome tokens are worth no more", { timeout: 180_000 }, async () => {
    const c = client(chain);
    const money = await c.readContract({ address: SEER_ADDRESSES[chain].MarketFactory, abi: marketFactoryAbi, functionName: "collateralToken" });
    const [best, high] = [await usdPerToken(c, chain, money), await usdPerUnit(c, chain, money)];
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + money + "  $" + best.usd.toFixed(5) + ", counted as $" + high?.usd.toFixed(5) + "  (" + high?.source + ")");
    assert.ok(high && high.usd >= best.usd && high.usd > 1 && high.usd < 1.6, "not a savings dollar's price");
    // what a person sends is a dollar each, and its names are the tokens' own
    const { address, decimals } = COIN[chain], dollar = await usdPerToken(c, chain, address ?? WRAPPED_NATIVE[chain]!);
    assert.ok(Math.abs(dollar.usd - 1) < 0.02, COIN[chain].symbol + " is $" + dollar.usd);
    const said = await Promise.all([money, ...(address ? [address] : [])].map((a) => Promise.all([c.readContract({ address: a, abi, functionName: "symbol" }), c.readContract({ address: a, abi, functionName: "decimals" })])));
    assert.deepEqual(said, [[SAVINGS[chain].symbol, 18], ...(address ? [[COIN[chain].symbol, decimals]] : [])]);
    // a hundred of them in savings dollars, at the rate of the savings, are worth as much by the price of those
    const units = Number(formatUnits(fairFor(chain, "in", parseUnits("100", decimals), await savingsRate(c, chain)), 18));
    assert.ok(Math.abs((units * best.usd) / (100 * dollar.usd) - 1) < 0.005, units + " is $" + units * best.usd);
    const market = (await c.readContract({ address: SEER_ADDRESSES[chain].MarketFactory, abi, functionName: "allMarkets" })).at(-1)!;
    const [token] = await c.readContract({ address: market, abi, functionName: "wrappedOutcome", args: [0n] });
    assert.ok(isAddressEqual(await c.readContract({ address: token, abi, functionName: "factory" }), WRAPPED_1155_FACTORY));
    assert.equal((await usdPerUnit(c, chain, token, money))?.usd, high.usd);
  });
}

test("sUSDS on Optimism and Base is swapped by Spark at the rate of the vault on Ethereum", { timeout: 120_000 }, async () => {
  const vault = await client(1).readContract({ address: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", abi, functionName: "convertToAssets", args: [10n ** 18n] });
  for (const chain of [10, 8453] as const) {
    const [[token, { provider, dollar }]] = Object.entries(SAVINGS_RATE[chain]!);
    const c = client(chain);
    const psm = SPARK_PSM3[chain]!;
    const [asks, susds, usdc, rate] = await Promise.all([
      c.readContract({ address: psm, abi, functionName: "rateProvider" }),
      c.readContract({ address: psm, abi, functionName: "susds" }),
      c.readContract({ address: psm, abi, functionName: "usdc" }),
      c.readContract({ address: provider, abi, functionName: "getConversionRate" }),
    ]);
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + formatUnits(rate, 27) + "   Ethereum " + formatUnits(vault, 18));
    assert.deepEqual([asks, susds.toLowerCase(), usdc], [provider, token, dollar]);
    assert.ok(Math.abs(Number(formatUnits(rate, 27)) / Number(formatUnits(vault, 18)) - 1) < 0.001);
  }
});

test("a token that is priced on Ethereum is the one its bridge says it is", { timeout: 120_000 }, async () => {
  const price = async (chain: ChainId, token: `0x${string}`, there: { chainId: ChainId; token: `0x${string}` }) => {
    const [here, name, there1] = await Promise.all([usdPerToken(client(chain), chain, token), client(chain).readContract({ address: token, abi, functionName: "symbol" }), client(there.chainId).readContract({ address: there.token, abi, functionName: "symbol" })]);
    const high = await usdPerUnit(client(chain), chain, token);
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + name.padEnd(7) + "$" + here.usd.toPrecision(6) + ", counted as $" + high?.usd.toPrecision(6) + "  (" + here.source + ")");
    assert.equal(name, there1);
    assert.ok(here.usd > 0 && high && high.usd >= here.usd);
  };
  for (const [token, there] of Object.entries(BRIDGED_FROM[100]!) as Array<[`0x${string}`, { chainId: ChainId; token: `0x${string}` }]>) {
    const bridge = await client(100).readContract({ address: token, abi, functionName: "bridgeContract" });
    assert.ok(isAddressEqual(await client(100).readContract({ address: bridge, abi, functionName: "nativeTokenAddress", args: [token] }), there.token));
    await price(100, token, there);
  }
  const [[usds, there]] = Object.entries(BRIDGED_FROM[8453]!) as Array<[`0x${string}`, { chainId: ChainId; token: `0x${string}` }]>;
  const psm = SPARK_PSM3[8453]!, [is, usdc] = await Promise.all([client(8453).readContract({ address: psm, abi, functionName: "usds" }), client(8453).readContract({ address: psm, abi, functionName: "usdc" })]);
  assert.ok(isAddressEqual(is, usds));
  assert.equal(await client(8453).readContract({ address: psm, abi, functionName: "previewSwapExactIn", args: [usds, usdc, 10n ** 21n] }), 10n ** 9n);
  await price(8453, usds, there);
});
