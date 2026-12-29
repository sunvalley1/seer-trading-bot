/** Exchanges for tests: pools with real swap arithmetic behind the addresses of src/dex.ts, on the fake node. */
import { isAddressEqual, zeroAddress, type Address } from "viem";
import type { ChainId } from "../src/config.js";
import { algebraFactoryLookupAbi, algebraPoolStateAbi, algebraQuoterAbi, DEXES, erc20FullAbi, quoterV2Abi, univ3FactoryAbi, univ3PoolAbi, v4QuoterAbi, v4StateAbi } from "../src/dex.js";
import { v4PoolId } from "../src/pools.js";
import { node, Revert } from "./fake-node.js";
import { FakePool } from "./fake-pool.js";

export { FakePool, type Coin, type Shape } from "./fake-pool.js";

/** Puts these pools behind the exchange of a chain. */
export function exchange(chainId: ChainId, pools: { plain?: FakePool[]; v4?: FakePool[] }): void {
  const dex = DEXES[chainId];
  const plain = pools.plain ?? [];
  const is = (p: FakePool, a: Address, b: Address) => (isAddressEqual(p.token.address, a) && isAddressEqual(p.quote.address, b)) || (isAddressEqual(p.token.address, b) && isAddressEqual(p.quote.address, a));
  const at = (a: Address, b: Address, fee?: number) => plain.find((p) => is(p, a, b) && (fee === undefined || Math.round(p.shape.fee * 1e6) === Number(fee)));
  const need = <T>(x: T | undefined): T => { if (!x) throw new Revert(); return x; }; // prettier-ignore
  const balances = new Map<string, Map<string, bigint>>();
  const hold = (token: Address, who: Address, amount: bigint) => {
    const of = balances.get(token.toLowerCase()) ?? new Map<string, bigint>();
    balances.set(token.toLowerCase(), of.set(who.toLowerCase(), amount));
  };
  for (const p of plain) {
    hold(p.token.address, p.address, p.tokenBalance);
    hold(p.quote.address, p.address, 10n ** 24n);
  }
  for (const [token, of] of balances) node.contract(token as Address, erc20FullAbi, { balanceOf: ([who]) => of.get(who.toLowerCase()) ?? 0n });
  if (dex.kind === "algebra") {
    node.contract(dex.factory, algebraFactoryLookupAbi, { poolByPair: ([a, b]) => at(a, b)?.address ?? zeroAddress });
    const quote = (exact: "in" | "out") => ([tokenIn, tokenOut, amount, limit]: [Address, Address, bigint, bigint]) => {
      const p = need(at(tokenIn, tokenOut));
      const r = p.swap(tokenIn, exact, amount, limit);
      return [exact === "in" ? r.out : r.in, Math.round(p.shape.fee * 1e6)];
    };
    node.contract(dex.quoter, algebraQuoterAbi, { quoteExactInputSingle: quote("in") as never, quoteExactOutputSingle: quote("out") as never });
    for (const p of plain) node.contract(p.address, [...algebraPoolStateAbi, ...univ3PoolAbi.filter((x) => x.name === "liquidity")], { globalState: () => [p.x96, 0, Math.round((p.shape.says ?? p.shape.fee) * 1e6), 0, 0, 0, true], liquidity: () => p.liquidity });
  } else {
    node.contract(dex.factory, univ3FactoryAbi, { getPool: ([a, b, fee]) => at(a, b, fee)?.address ?? zeroAddress });
    const quote = (exact: "in" | "out") => ([q]: [{ tokenIn: Address; tokenOut: Address; fee: number; amountIn?: bigint; amount?: bigint; sqrtPriceLimitX96: bigint }]) => {
      const r = need(at(q.tokenIn, q.tokenOut, q.fee)).swap(q.tokenIn, exact, (q.amountIn ?? q.amount)!, q.sqrtPriceLimitX96);
      return [exact === "in" ? r.out : r.in, r.after, 0, 100_000n];
    };
    node.contract(dex.quoter, quoterV2Abi, { quoteExactInputSingle: quote("in") as never, quoteExactOutputSingle: quote("out") as never });
    for (const p of plain) node.contract(p.address, univ3PoolAbi, { slot0: () => [p.x96, 0, 0, 0, 0, 0, true], liquidity: () => p.liquidity });
  }
  if (dex.v4) {
    const by = new Map((pools.v4 ?? []).map((p) => [v4PoolId(chainId, p.token.address, p.quote.address), p]));
    node.contract(dex.v4.stateView, v4StateAbi, { getSlot0: ([id]) => { const p = by.get(id); return p ? [p.x96, 0, 0, Math.round(p.shape.fee * 1e6)] : [0n, 0, 0, 0]; }, getLiquidity: ([id]) => by.get(id)?.liquidity ?? 0n }); // prettier-ignore
    const quote = (exact: "in" | "out") => ([q]: [{ poolKey: { currency0: Address; currency1: Address }; zeroForOne: boolean; exactAmount: bigint }]) => {
      const p = need(by.get(v4PoolId(chainId, q.poolKey.currency0, q.poolKey.currency1)));
      const r = p.swap(q.zeroForOne ? q.poolKey.currency0 : q.poolKey.currency1, exact, q.exactAmount);
      if (!r.full) throw new Revert();
      return [exact === "in" ? r.out : r.in, 100_000n];
    };
    node.contract(dex.v4.quoter, v4QuoterAbi, { quoteExactInputSingle: quote("in") as never, quoteExactOutputSingle: quote("out") as never });
  }
}
