/** One pool with real swap arithmetic, for a stand-in exchange: on the fake node (fake-pools.ts), or behind an address of its own (fake-rpc.ts). */
import { isAddressEqual, type Address } from "viem";

/** what a contract says when it reverts, in a node's words */
export class Revert extends Error {
  constructor(public readonly reason = "") {
    super(reason);
  }
}

const Q96 = 2 ** 96;
const [MIN, MAX] = [4295128739n, 1461446703485210103287273052203988822378723970342n];

export interface Shape {
  /** quote token per outcome token */
  price: number;
  /** where the liquidity begins and ends, in the same terms */
  from: number;
  to: number;
  /** quote tokens the pool would take to go from its price up to `to` */
  money: number;
  /** as a fraction */
  fee: number;
  /** Swapr: what its own fee field says, when that is not what a swap pays */
  says?: number;
  /** what the pool holds of the outcome token; enough by default */
  holds?: bigint;
}
export interface Coin {
  address: Address;
  decimals: number;
}

const below = (a: Address, b: Address) => a.toLowerCase() < b.toLowerCase();
let made = 0;

export class FakePool {
  readonly address: Address = `0x${(0xf001_0000_0000 + ++made).toString(16).padStart(40, "0")}`;
  /** the pool's own terms: square roots of token1 per token0, in base units */
  sqrt: number;
  private low: number;
  private high: number;
  private L: number;
  constructor(
    readonly token: Coin,
    readonly quote: Coin,
    readonly shape: Shape,
  ) {
    const own = (price: number) => {
      const raw = price * 10 ** (quote.decimals - token.decimals);
      return Math.sqrt(below(token.address, quote.address) ? raw : 1 / raw);
    };
    this.sqrt = own(shape.price);
    [this.low, this.high] = [own(shape.from), own(shape.to)].sort((a, b) => a - b);
    const [a, b] = [Math.sqrt(shape.price < shape.to && shape.price > shape.from ? shape.price : shape.from), Math.sqrt(shape.to)];
    // money for a range is L x (b - a) when the quote token is what is counted along the price
    this.L = (shape.money * 10 ** quote.decimals) / (b - a) / 10 ** ((quote.decimals - token.decimals) / 2);
  }
  get x96(): bigint {
    return BigInt(Math.round(this.sqrt * Q96));
  }
  /** at the current price */
  get liquidity(): bigint {
    return this.sqrt > this.low && this.sqrt < this.high ? BigInt(Math.floor(this.L)) : 0n;
  }
  get tokenBalance(): bigint {
    return this.shape.holds ?? 10n ** 24n;
  }
  /** What a swap gives; \`limit\` in the pool's own terms. */
  swap(tokenIn: Address, exact: "in" | "out", amount: bigint, limit?: bigint): { in: bigint; out: bigint; after: bigint; full: boolean } {
    const zeroForOne = below(tokenIn, isAddressEqual(tokenIn, this.token.address) ? this.quote.address : this.token.address);
    const stop = limit === undefined || limit === 0n ? (zeroForOne ? MIN + 1n : MAX - 1n) : limit;
    if (zeroForOne ? stop >= this.x96 : stop <= this.x96) throw new Revert("SPL");
    const end = Number(stop) / Q96;
    // the part of the way that has liquidity
    const start = zeroForOne ? Math.min(this.sqrt, this.high) : Math.max(this.sqrt, this.low);
    const last = zeroForOne ? Math.max(end, this.low) : Math.min(end, this.high);
    const ways = zeroForOne ? start - last : last - start;
    const most = ways > 0 ? (zeroForOne ? { in: this.L * (1 / last - 1 / start), out: this.L * (start - last) } : { in: this.L * (last - start), out: this.L * (1 / start - 1 / last) }) : { in: 0, out: 0 };
    const net = exact === "in" ? Number(amount) * (1 - this.shape.fee) : Number(amount);
    if (net >= most[exact]) return { in: BigInt(Math.ceil(most.in / (1 - this.shape.fee))), out: BigInt(Math.floor(most.out)), after: stop, full: false };
    const there = exact === "in" ? (zeroForOne ? 1 / (1 / start + net / this.L) : start + net / this.L) : zeroForOne ? start - net / this.L : 1 / (1 / start - net / this.L);
    // never below nothing: these are plain numbers, and a tiny swap in a deep pool is smaller than their last digit
    const out = Math.max(0, zeroForOne ? this.L * (start - there) : this.L * (1 / start - 1 / there));
    const paid = Math.max(0, zeroForOne ? this.L * (1 / there - 1 / start) : this.L * (there - start));
    return { in: exact === "in" ? amount : BigInt(Math.ceil(paid / (1 - this.shape.fee))), out: exact === "out" ? amount : BigInt(Math.floor(out)), after: BigInt(Math.round(there * Q96)), full: true };
  }
}
