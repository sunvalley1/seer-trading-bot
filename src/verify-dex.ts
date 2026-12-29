/**
 * `npm run verify-dex -- [--chain 10] [--proposal 0x..]`
 *
 * Re-checks, against the live chain, every address `dex.ts` relies on. The ethskills rule is that an address
 * is only as good as the last time something read it back from the chain, and a wrong router address here
 * would send real collateral to a contract that is not the one we think it is.
 *
 * Checks:
 *   1. every configured address has code, and the contracts of one exchange belong together: router, quoter and position
 *      manager name the same factory, the v4 ones the same PoolManager. Code alone proves nothing: at the addresses of
 *      Optimism's quoter and router Base has other people's contracts.
 *   2. the routers and quoters have exactly the functions we encode (SwapRouter02 has no deadline field; SwapRouter v1
 *      does - getting this backwards silently mis-encodes every swap; Algebra's router on Gnosis has a deadline and no fee
 *      on exact-input)
 *   3. the Seer Router exposes splitPosition / mergePositions / redeemPositions
 *   4. the Seer Router's conditionalTokens matches what the market factory was configured with
 *   5. the quoters answer for real pools, with prices that fit the pools' own, and refuse what a pool does not have
 *
 * A read that nobody answers says nothing about an address: the check then ends unfinished, with exit code 1, and calls nothing wrong.
 */
import "./env.js";
import { formatUnits, toFunctionSelector, type Address, type Hex, type PublicClient, getAddress, isAddress, isAddressEqual, parseAbi, parseUnits } from "viem";
import { chainArg } from "./args.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_NAMES, CHAIN_SHORT, SEER_ADDRESSES, FUTARCHY, WRAPPED_NATIVE } from "./config.js";
import { futarchyRouterAbi, swapAt } from "./futarchy.js";
import { checkSeerContracts } from "./origin.js";
import { readSnapshots } from "./snapshot.js";
import { erc20FullAbi, getDex } from "./dex.js";
import { readOrEnd } from "./estimate.js";
import { noAnswer, refused } from "./many.js";
import { quoteAll, readPools, worstAt, type Pool } from "./pools.js";
import { searchSeerMarkets } from "./seer-api.js";
import { count } from "./words.js";

const args = readOrEnd({ flags: [], values: ["proposal"] }, 0);
const chainId = chainArg(args);
const client = getPublicClient(chainId, args.rpc as string | undefined);
const dex = getDex(chainId);
const seer = SEER_ADDRESSES[chainId];

let failures = 0;
const ok = (label: string, pass: boolean, detail = "") => {
  console.log("  [" + (pass ? "ok" : "FAIL") + "] " + label + (detail ? "  " + detail : ""));
  if (!pass) failures++;
};

let begun = false;
function silent(): never {
  console.error((begun ? "\n" : "") + "Could not read " + CHAIN_SHORT[chainId] + " just now, so " + (begun ? "this was not finished. That says nothing about the addresses" : "nothing was checked") + ". Try again in a few minutes.");
  process.exit(1);
}
/** What went wrong with a read, in one line. It ends here where that is only the network. */
function why(e: unknown): string {
  // viem's own errors have a short message. What the bot's reads throw after they have asked again and again says so in its words
  if (noAnswer(e) || ((e as { shortMessage?: string }).shortMessage !== undefined && !refused(e))) silent();
  return (e as Error).message.split("\n")[0];
}

console.log("VERIFY  " + CHAIN_NAMES[chainId] + " (" + chainId + ")  -  " + dex.name);
console.log("");

/** A selector that is not in a contract's code is a function it does not have. */
const has = (code: Hex, signature: string) => code.includes(toFunctionSelector(signature).slice(2));
const codeAt = async (address: Address): Promise<Hex> => (await client.getCode({ address }).catch(silent)) ?? "0x";

console.log("code present");
const v4 = dex.v4;
const addresses: Array<[string, Address]> = [
  ["AMM factory", dex.factory],
  ["AMM router", dex.router],
  ["AMM quoter", dex.quoter],
  ["AMM position manager", dex.nfpm],
  ...(v4 ? ([["v4 PoolManager", v4.poolManager], ["v4 StateView", v4.stateView], ["v4 quoter", v4.quoter], ["v4 router", v4.router], ["Seer's v4 hook", v4.hook]] as Array<[string, Address]>) : []),
  ["Seer Router", seer.Router],
  ["Seer MarketView", seer.MarketView],
  ["Seer MarketFactory", seer.MarketFactory],
  ["Multicall3", "0xcA11bde05977b3631167028862bE2a173976CA11"],
];
const code = new Map(await Promise.all(addresses.map(async ([, address]) => [address, await codeAt(address)] as const)));
begun = true;
for (const [label, address] of addresses) ok(label.padEnd(22) + address, code.get(address)!.length > 2, code.get(address)!.length > 2 ? (code.get(address)!.length - 2) / 2 + " bytes" : "NO CODE AT THIS ADDRESS");

console.log("");
console.log("contracts of one exchange");
const familyAbi = parseAbi(["function factory() view returns (address)", "function poolManager() view returns (address)"]);
const belongs: Array<[string, Address, "factory" | "poolManager", Address]> = [
  ["router", dex.router, "factory", dex.factory],
  ["quoter", dex.quoter, "factory", dex.factory],
  ["position manager", dex.nfpm, "factory", dex.factory],
  ...(v4 ? ([["StateView", v4.stateView], ["v4 quoter", v4.quoter], ["v4 router", v4.router], ["Seer's v4 hook", v4.hook]] as const).map(([label, a]): (typeof belongs)[number] => [label, a, "poolManager", v4.poolManager]) : []),
];
const says = await Promise.all(belongs.map(([, address, functionName]) => client.readContract({ address, abi: familyAbi, functionName }).catch((e) => void why(e))));
belongs.forEach(([label, , functionName, to], i) => ok(label + "." + functionName + "() is the one above", !!says[i] && isAddressEqual(says[i]!, to), says[i] ?? "no answer"));

console.log("");
console.log("what we encode");
const router = code.get(dex.router)!;
const quoter = code.get(dex.quoter)!;
if (dex.kind === "univ3") {
  ok("exactInputSingle without deadline (what dex.ts encodes)", has(router, "function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))"));
  ok("exactInputSingle with deadline is NOT this router", !has(router, "function exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))"));
  ok("exactOutputSingle without deadline", has(router, "function exactOutputSingle((address,address,uint24,address,uint256,uint256,uint160))"));
  ok("multicall with a deadline, which every swap goes through", has(router, "function multicall(uint256,bytes[])"));
  ok("quoter answers quoteExactInputSingle", has(quoter, "function quoteExactInputSingle((address,address,uint256,uint24,uint160))"));
  ok("quoter answers quoteExactOutputSingle", has(quoter, "function quoteExactOutputSingle((address,address,uint256,uint24,uint160))"));
} else {
  // Algebra (Swapr v3 on Gnosis): what dex.ts's algebraRouterAbi / algebraQuoterAbi encode
  ok("exactInputSingle with deadline, no fee (what dex.ts encodes)", has(router, "function exactInputSingle((address,address,address,uint256,uint256,uint256,uint160))"));
  ok("exactOutputSingle with fee and deadline", has(router, "function exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))"));
  ok("the Uniswap-shaped exactInputSingle is NOT this router", !has(router, "function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))"));
  ok("quoter answers quoteExactInputSingle (flat arguments)", has(quoter, "function quoteExactInputSingle(address,address,uint256,uint160)"));
  ok("quoter answers quoteExactOutputSingle (flat arguments)", has(quoter, "function quoteExactOutputSingle(address,address,uint256,uint160)"));
  ok("multicall, for an exact amount out", has(router, "function multicall(bytes[])"));
}
ok("sweepToken, which hands on an exact amount out or nothing", has(router, "function sweepToken(address,uint256,address)"));
if (v4) {
  const key = "(address,address,uint24,int24,address)";
  ok("v4 router: swapExactTokensForTokens and swapTokensForExactTokens", ["swapExactTokensForTokens", "swapTokensForExactTokens"].every((f) => has(code.get(v4.router)!, "function " + f + "(uint256,uint256,bool," + key + ",bytes,address,uint256)")));
  ok("v4 quoter: both quotes", ["quoteExactInputSingle", "quoteExactOutputSingle"].every((f) => has(code.get(v4.quoter)!, "function " + f + "((" + key + ",bool,uint128,bytes))")));
  ok("StateView: getSlot0 and getLiquidity", has(code.get(v4.stateView)!, "function getSlot0(bytes32)") && has(code.get(v4.stateView)!, "function getLiquidity(bytes32)"));
}

console.log("");
console.log("Seer Router interface");
const seerCode = code.get(seer.Router)!;
for (const sig of [
  "function splitPosition(address,address,uint256)",
  "function mergePositions(address,address,uint256)",
  "function redeemPositions(address,address,uint256[],uint256[])",
]) {
  ok(sig, seerCode.includes(toFunctionSelector(sig).slice(2)));
}
const ctAbi = [{ type: "function", name: "conditionalTokens", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const;
const factoryCtAbi = [{ type: "function", name: "conditionalTokens", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const;
try {
  const routerCt = await client.readContract({ address: seer.Router, abi: ctAbi, functionName: "conditionalTokens" });
  const factoryCt = await client.readContract({ address: seer.MarketFactory, abi: factoryCtAbi, functionName: "conditionalTokens" });
  ok("Router and MarketFactory share one ConditionalTokens", routerCt.toLowerCase() === factoryCt.toLowerCase(), routerCt);
} catch (e) {
  ok("ConditionalTokens cross-check", false, why(e));
}

{
  const wrong = await checkSeerContracts(client as PublicClient, chainId).catch((e) => [why(e)]);
  ok("Seer's factories, routers and oracle are the ones in config.ts", !wrong.length, wrong.join("; "));
}

for (const [family, dep] of Object.entries(FUTARCHY[chainId] ?? {})) {
  const futarchyRouter = dep.router;
  console.log("");
  console.log("Futarchy, " + family + " proposals (futarchy.seer.pm)");
  let proposals: Address[] = [];
  try {
    const abi = parseAbi(["function proposal() view returns (address)", "function marketsCount() view returns (uint256)", "function proposals(uint256) view returns (address)"]);
    const [impl, count] = await Promise.all([client.readContract({ address: dep.factory, abi, functionName: "proposal" }), client.readContract({ address: dep.factory, abi, functionName: "marketsCount" })]);
    ok("factory " + dep.factory + " clones the configured implementation", impl.toLowerCase() === dep.implementation.toLowerCase(), count + " proposals");
    const newest = Array.from({ length: Math.min(Number(count), 10) }, (_, i) => count - 1n - BigInt(i));
    proposals = await Promise.all(newest.map((i) => client.readContract({ address: dep.factory, abi, functionName: "proposals", args: [i] })));
  } catch (e) {
    ok("factory " + dep.factory + " answers", false, why(e));
  }
  if (typeof args.proposal === "string" && isAddress(args.proposal, { strict: false })) proposals = [getAddress(args.proposal)];
  const fcode = await codeAt(futarchyRouter);
  ok("code at " + futarchyRouter, fcode.length > 2, fcode.length > 2 ? (fcode.length - 2) / 2 + " bytes" : "NO CODE AT THIS ADDRESS");
  for (const sig of [
    "function splitPosition(address,address,uint256)",
    "function mergePositions(address,address,uint256)",
    "function redeemPositions(address,address,uint256)",
    "function redeemProposal(address,uint256,uint256)",
  ]) {
    ok(sig, fcode.includes(toFunctionSelector(sig).slice(2)));
  }
  try {
    const ct = await client.readContract({ address: futarchyRouter, abi: futarchyRouterAbi, functionName: "conditionalTokens" });
    const ctCode = await codeAt(ct);
    ok("conditionalTokens() has code", ctCode.length > 2, ct);
  } catch (e) {
    ok("conditionalTokens() answers", false, why(e));
  }
  const wrapped = WRAPPED_NATIVE[chainId];
  if (wrapped) {
    const wcode = await codeAt(wrapped);
    const [sym, dec] = await Promise.all([
      client.readContract({ address: wrapped, abi: erc20FullAbi, functionName: "symbol" }).catch(() => "?"),
      client.readContract({ address: wrapped, abi: erc20FullAbi, functionName: "decimals" }).catch(() => 0),
    ]);
    ok("wrapped native token " + wrapped + " answers deposit() and withdraw(uint256)", wcode.includes(toFunctionSelector("function deposit()").slice(2)) && wcode.includes(toFunctionSelector("function withdraw(uint256)").slice(2)), sym + ", " + dec + " decimals");
  }
  if (dex.v2Factory) {
    const v2code = await codeAt(dex.v2Factory);
    ok("Uniswap v2 factory " + dex.v2Factory + " answers getPair", v2code.includes(toFunctionSelector("function getPair(address,address)").slice(2)));
  }
  // on the deepest pool of the newest proposals, unless --proposal names one. A proposal whose oracle reports to another
  // ConditionalTokens than the router's comes back as an error
  const read = await readSnapshots(client as PublicClient, chainId, proposals, { leaving: true }).catch((e) => proposals.map(() => new Error(why(e))));
  const snaps = read.flatMap((s) => (s instanceof Error || s.kind !== "futarchy" ? [] : [s]));
  const refusal = read.flatMap((s) => (s instanceof Error ? [s.message.split("\n")[0]] : []))[0];
  if (!proposals.length) console.log("  [warn] this factory has no proposal yet, so none was read.");
  else ok("its newest proposals can be read, and their oracle and the router share one ConditionalTokens", snaps.length > 0, snaps.length + " of " + proposals.length + (refusal ? "; " + refusal : ""));
  const pools = snaps.flatMap((snap) => snap.pools.flatMap((pool, i) => (pool?.live ? [{ snap, pool, i }] : [])));
  const best = pools.reduce<(typeof pools)[number] | undefined>((x, p) => (!x || p.pool.liquidity > x.pool.liquidity ? p : x), undefined);
  if (best) {
    try {
      const { snap, pool, i } = best;
      ok("one with a live pool is read as a proposal", true, snap.proposal + ", " + snap.answers.length + " answers, " + snap.asset.symbol + " / " + snap.money.symbol);
      const [got] = await quoteAll(client as PublicClient, chainId, [swapAt(snap, i, "buy", { amountIn: parseUnits("0.001", snap.money.decimals) })]);
      ok("the quoter fills a buy in it", got.fills, "0.001 " + snap.money.symbol + " -> " + Number(formatUnits(got.amountOut, snap.asset.decimals)).toPrecision(3) + " " + snap.asset.symbol + ", fee " + (pool.fee * 100).toFixed(2) + "%");
      const [back] = got.fills ? await quoteAll(client as PublicClient, chainId, [swapAt(snap, i, "sell", { amountIn: got.amountOut })]) : [];
      if (back?.fills) ok("and the reverse sell", true, Number(formatUnits(back.amountOut, snap.money.decimals)).toPrecision(3) + " " + snap.money.symbol + " back");
      else console.log("  [warn] the pool takes no sale of what that bought: nobody has left money for it. That says nothing about the addresses.");
    } catch (e) {
      ok("futarchy quotes", false, why(e));
    }
  } else if (snaps.length) console.log("  [warn] none of its " + snaps.length + " newest proposals has a live pool, so the quoter was not tried on one.");
}

console.log("");
console.log("live pools");
// This section proves the factory/quoter WORK, by exercising them against pools that really have money in
// them. It is deliberately NOT a pass/fail on the addresses: whether any given market happens to be funded
// right now is a fact about the market, not about our configuration. Conflating the two produced a
// "do not trade this chain" verdict during development purely because one sampled market had been drained.
try {
  const sample = (await searchSeerMarkets(/./, { chainId, maxPages: 6 })).filter((m) => m.wrappedTokens?.length).slice(0, 400);
  const coin = (address: Address) => ({ address, decimals: 18 }); // right for every token of Seer's own markets
  const pools = (await readPools(client as PublicClient, chainId, sample.flatMap((m) => m.wrappedTokens.map((token) => ({ token: coin(token), quotes: [coin(m.collateralToken)] }))))).flat();
  const venues = [...new Set<Pool["venue"]>([dex.kind === "algebra" ? "swapr" : "univ3", ...(v4 ? (["univ4"] as const) : [])])];
  for (const venue of venues) {
    const name = venue === "univ4" ? "v4" : dex.name;
    // in the middle of the scale, where neither side can run out for a small trade
    const live = pools.filter((p) => p.venue === venue && p.live && p.price! > 0.02 && p.price! < 0.98);
    const pool = live.reduce<Pool | undefined>((x, p) => (!x || p.liquidity > x.liquidity ? p : x), undefined);
    if (!pool) {
      console.log("  [warn] no live " + name + " pool among " + sample.length + " markets, so its quoter was not exercised. That says nothing about the addresses.");
      continue;
    }
    const small = 10n ** 14n;
    const [buy, sell, all] = await quoteAll(client as PublicClient, chainId, [
      { pool, side: "buy", amountIn: small, worst: worstAt(pool, "buy", 0.05 + pool.fee) },
      { pool, side: "sell", amountIn: small, worst: worstAt(pool, "sell", 0.05 + pool.fee) },
      { pool, side: "buy", amountIn: 10n ** 30n, worst: worstAt(pool, "buy", 0.5) },
    ]);
    const price = pool.price!;
    // right after the fee, and only a little worse for the size
    const fits = (q: typeof buy, after: number) => q.fills && Math.abs(q.average / after - 1) < 0.02;
    ok(name + ": finds pools (" + live.length + " live in " + sample.length + " markets)", true, (pool.id ?? pool.address) + ", fee " + (pool.fee * 100).toFixed(2) + "%");
    ok(name + ": a small buy costs the pool's price and the fee", fits(buy, price / (1 - pool.fee)), "price " + price.toFixed(4) + ", paid " + buy.average.toFixed(4));
    ok(name + ": a small sale brings the pool's price less the fee", fits(sell, price * (1 - pool.fee)), "price " + price.toFixed(4) + ", got " + sell.average.toFixed(4));
    ok(name + ": a size the pool does not have is refused", !all.fills);
  }
} catch (e) {
  console.log("  [warn] the live pools could not be read: " + why(e));
}

console.log("");
console.log(failures === 0 ? "All checks passed." : count(failures, "check") + " FAILED. Do not trade on " + CHAIN_SHORT[chainId] + " until this is resolved.");
process.exitCode = failures === 0 ? 0 : 1;
