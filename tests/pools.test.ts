import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { Down, node, NodeError, Revert } from "./fake-node.js";
import { exchange, FakePool, type Coin, type Shape } from "./fake-pools.js";
import { decodeFunctionData, decodeFunctionResult, encodeFunctionResult, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { getPublicClient } from "../src/clients.js";
import { PUBLIC_RPC, type ChainId } from "../src/config.js";
import { algebraRouterAbi, DEXES, erc20FullAbi, isTransportError, routerExtrasAbi, univ3RouterAbi, v4RouterAbi } from "../src/dex.js";
import { anyPrice, asSent, limitX96, priceOf, quoteAll, readPools, roomFor, swapFor, WHY, worstAt, type Order, type Pool, type Side } from "../src/pools.js";
import type { ContractCall } from "../src/tx.js";

delete process.env.RPC_URL;
const ME: Address = "0x00000000000000000000000000000000000a11ce";
const E18 = 10n ** 18n;
// one address below the outcome token's and one above: a pool's own price is upside down in one of the two
const LOW: Coin = { address: "0x1000000000000000000000000000000000000001", decimals: 18 };
const YES: Coin = { address: "0x5000000000000000000000000000000000000005", decimals: 18 };
const HIGH: Coin = { address: "0x9000000000000000000000000000000000000009", decimals: 18 };
const CENTS: Coin = { address: "0x9000000000000000000000000000000000000006", decimals: 6 };
const shape: Shape = { price: 0.4, from: 0.1, to: 0.9, money: 100, fee: 0.0001 };
const client = (chain: ChainId = 10) => getPublicClient(chain) as PublicClient;
const near = (a: number, b: number, share = 1e-6) => assert.ok(Math.abs(a - b) <= Math.abs(b) * share, a + " is not " + b);
/** The deepest one that lives and is quoted in this token. */
const bestPool = (pools: readonly Pool[], quote: Address) => pools.find((p) => p.live && p.quote.address.toLowerCase() === quote.toLowerCase());
const whole = (x: bigint, c: Coin) => Number(x) / 10 ** c.decimals;
/** addresses come back from the chain in mixed case */
const low = (x: unknown) => JSON.parse(JSON.stringify(x ?? null, (_, v) => (typeof v === "bigint" ? String(v) : typeof v === "string" ? v.toLowerCase() : v)));
const same = (a: unknown, b: unknown, what?: string) => (what ? assert.deepEqual(low(a), low(b), what) : assert.deepEqual(low(a), low(b)));

/** What the wallet pays and gets when the router carries out a call: the pool's arithmetic, the router's own checks, and of several calls in one all or none. */
function carryOut(chain: ChainId, pool: FakePool, call: ContractCall): { pays: bigint; gets: bigint } | "fails" {
  const abi = [...(chain === 100 ? algebraRouterAbi : univ3RouterAbi), ...routerExtrasAbi];
  const calls = call.functionName === "multicall" ? (call.args!.at(-1) as Hex[]).map((data) => decodeFunctionData({ abi, data })) : [call];
  const has: Record<string, bigint> = {};
  let pays = 0n;
  for (const { functionName, args } of calls as ContractCall[]) {
    if (functionName === "sweepToken") {
      const [, least, to] = low(args) as string[];
      const held = has[DEXES[chain].router.toLowerCase()] ?? 0n;
      if (held < BigInt(least)) return "fails";
      Object.assign(has, { [DEXES[chain].router.toLowerCase()]: 0n, [to]: held });
      continue;
    }
    const p = args![0] as { tokenIn: Address; recipient: Address; amountIn: bigint; amountOut: bigint; amountOutMinimum: bigint; amountInMaximum: bigint; sqrtPriceLimitX96?: bigint; limitSqrtPrice?: bigint };
    const exactIn = functionName === "exactInputSingle";
    const r = pool.swap(p.tokenIn, exactIn ? "in" : "out", exactIn ? p.amountIn : p.amountOut, p.sqrtPriceLimitX96 ?? p.limitSqrtPrice);
    if (exactIn ? r.out < p.amountOutMinimum : r.in > p.amountInMaximum) return "fails";
    pays += r.in;
    has[p.recipient.toLowerCase()] = r.out;
  }
  return { pays, gets: has[ME] ?? 0n };
}

beforeEach(() => node.reset());

/** One pool on the exchange of a chain, as readPools() reports it. */
async function only(chain: ChainId, token: Coin, quote: Coin, s: Partial<Shape> = {}, v4 = false): Promise<Pool> {
  const p = new FakePool(token, quote, { ...shape, ...s });
  exchange(chain, v4 ? { v4: [p] } : { plain: [p] });
  const [[pool]] = await readPools(client(chain), chain, [{ token, quotes: [quote] }]);
  return pool;
}

test("a pool knows its price in its quote token, whichever of the two addresses is lower and whatever their decimals", async () => {
  for (const [token, quote] of [[YES, LOW], [YES, HIGH], [YES, CENTS], [CENTS, YES], [{ ...YES, decimals: 6 }, LOW]] as Array<[Coin, Coin]>)
    for (const [chain, v4] of [[10, false], [100, false], [8453, true]] as Array<[ChainId, boolean]>) {
      const pool = await only(chain, token, quote, {}, v4);
      near(pool.price!, 0.4);
      near(priceOf(limitX96(pool, "buy", 0.5, 0), pool), 0.5);
      assert.deepEqual([pool.venue, pool.live, pool.quote.address], [v4 ? "univ4" : chain === 100 ? "swapr" : "univ3", true, quote.address]);
      assert.equal(pool.tokenBalance === undefined, v4, "a v4 pool's money is in the pot of all of them");
    }
});

test("buying and selling: within the limit it fills, beyond it does not, and the limit counts the fee", async () => {
  for (const quote of [LOW, HIGH, CENTS])
    for (const chain of [10, 100] as ChainId[])
      for (const side of ["buy", "sell"] as Side[])
        for (const fee of [0.0001, 0.01]) {
          const worst = side === "buy" ? 0.5 : 0.3;
          const pool = await only(chain, YES, quote, { fee });
          const [room] = await roomFor(client(chain), chain, [{ pool, side, worst }]);
          assert.ok(room.amountIn > 0n && room.amountOut > 0n);
          const there = (x: bigint, c: Coin) => BigInt(Math.round((Number(x) / 10 ** c.decimals) * 10 ** c.decimals)); // the way a size takes through a plan
          const [pays, gets] = side === "buy" ? [quote, YES] : [YES, quote];
          const all = await quoteAll(client(chain), chain, [{ pool, side, worst, amountIn: there(room.amountIn, pays) }, { pool, side, worst, amountOut: there(room.amountOut, gets) }]);
          assert.deepEqual(all.map((q) => q.fills), [true, true], "all the room there is can be used");
          const orders: Order[] = [
            { pool, side, worst, amountIn: (room.amountIn * 99n) / 100n },
            { pool, side, worst, amountIn: (room.amountIn * 101n) / 100n },
            { pool, side, worst, amountOut: (room.amountOut * 99n) / 100n },
            { pool, side, worst, amountOut: (room.amountOut * 101n) / 100n },
            { pool, side, worst, amountIn: 10n ** 30n },
          ];
          const quotes = await quoteAll(client(chain), chain, orders);
          assert.deepEqual(quotes.map((q) => q.fills), [true, false, true, false, false], [quote.address, chain, side, fee].join(" "));
          assert.deepEqual(quotes.filter((q) => !q.fills).map((q) => [q.why, q.amountIn, q.amountOut]), Array(3).fill(["size", 0n, 0n]));
          // the last token of the largest trade costs exactly the worst price, so the pool's own price there is better by the fee
          const last = side === "buy" ? worst * (1 - fee) : worst / (1 - fee);
          near(priceOf(quotes[0].limitX96, pool), last);
          for (const q of [quotes[0], quotes[2]]) {
            const [money, tokens] = side === "buy" ? [q.amountIn, q.amountOut] : [q.amountOut, q.amountIn];
            near(q.average, whole(money, quote) / whole(tokens, YES), 1e-9);
            assert.ok(side === "buy" ? q.average > 0.4 && q.average < worst : q.average < 0.4 && q.average > worst);
          }
        }
});

test("a price that is past the limit already, an empty pool and one without outcome tokens each say so", async () => {
  const pool = await only(10, YES, HIGH);
  const why = async (o: Partial<Order>) => (await quoteAll(client(), 10, [{ pool, side: "buy", amountIn: E18, worst: 0.5, ...o }]))[0].why;
  assert.equal(await why({ worst: 0.4 }), "price", "equal to the pool's price leaves nothing for the fee");
  assert.equal(await why({ side: "sell", worst: 0.4 }), "price");
  assert.equal(await why({ amountIn: 0n }), "size");
  assert.equal(await why({ pool: { ...pool, tokenBalance: 77n } }), "nothing");
  assert.equal(await why({ pool: { ...pool, tokenBalance: 77n, live: false } }), "empty");
  assert.equal(await why({ pool: { ...pool, sqrtPriceX96: 0n, price: undefined }, worst: 0 }), "empty", "made but never given a price");
  assert.equal(Object.values(WHY).every((w) => w.length > 10), true);
  await assert.rejects(quoteAll(client(), 10, [{ pool, side: "buy", amountIn: E18, worst: NaN }]), /worst price/);
  await assert.rejects(quoteAll(client(), 10, [{ pool, side: "buy", amountIn: E18, amountOut: E18, worst: 0.5 }]), /one of the two/);
});

test("money that waits further down can be sold to, although there is none at the price shown", async () => {
  const pool = await only(100, YES, LOW, { price: 0.6, from: 0.1, to: 0.5 });
  assert.equal(pool.live, false);
  assert.equal(bestPool([pool], LOW.address), undefined, "its price is not the market's");
  const [q, none] = await quoteAll(client(100), 100, [{ pool, side: "sell", amountIn: E18, worst: 0.4 }, { pool, side: "sell", amountIn: E18, worst: 0.55 }]);
  assert.ok(q.fills && q.average < 0.5 && q.average > 0.4);
  assert.equal(none.fills, false);
});

test("all the room of a Swapr pool can still be used when its fee has drifted a little since", async () => {
  // to the end of what the pool has, and to a limit close to its price, where every millionth of the fee takes 0.04% of the room
  for (const worst of [0.9, 0.402]) {
    node.reset();
    const before = await only(100, YES, HIGH, { fee: 0.002604, to: 0.45 });
    const [room] = await roomFor(client(100), 100, [{ pool: before, side: "buy", worst }]);
    assert.ok(room.amountIn > 0n);
    for (const fee of [0.002574, 0.002596, 0.002612, 0.002634]) {
      node.reset();
      const now = await only(100, YES, HIGH, { fee, to: 0.45 });
      const quotes = await quoteAll(client(100), 100, [{ pool: { ...now, fee: before.fee }, side: "buy", worst, amountIn: room.amountIn }, { pool: now, side: "buy", worst, amountOut: room.amountOut }]);
      assert.deepEqual(quotes.map((q) => [q.fills, q.fee]), [[true, fee], [true, fee]], worst + " " + fee);
    }
  }
});

test("on Swapr the fee of the swap counts, not the one the pool shows", async () => {
  const fake = new FakePool(YES, HIGH, { ...shape, fee: 0.015, says: 0.00755 });
  exchange(100, { plain: [fake] });
  const [[pool]] = await readPools(client(100), 100, [{ token: YES, quotes: [HIGH] }]);
  assert.equal(pool.fee, 0.015);
  // and when it has changed since the pool was read, the quote is made again with a limit for the new fee
  const old = { ...pool, fee: 0.0001 };
  const [q] = await quoteAll(client(100), 100, [{ pool: old, side: "buy", amountIn: E18, worst: 0.5 }]);
  assert.deepEqual([q.fills, q.fee], [true, 0.015]);
  near(priceOf(q.limitX96, pool), 0.5 * 0.985);
  const [a, b] = await roomFor(client(100), 100, [{ pool: old, side: "buy", worst: 0.5 }, { pool, side: "buy", worst: 0.5 }]);
  assert.deepEqual(a, b);
});

test("a v4 pool is held to the average price and never asked for more than it has", async () => {
  for (const quote of [LOW, HIGH])
    for (const side of ["buy", "sell"] as Side[]) {
      const pool = await only(8453, YES, quote, {}, true);
      const worst = side === "buy" ? 0.5 : 0.3;
      const [room] = await roomFor(client(8453), 8453, [{ pool, side, worst }]);
      const ask = (amountIn: bigint, w = worst) => ({ pool, side, worst: w, amountIn });
      const [fits, dear, over, out] = await quoteAll(client(8453), 8453, [ask(room.amountIn), ask((room.amountIn * 13n) / 10n), ask(10n ** 27n), { pool, side, worst, amountOut: room.amountOut / 2n }]);
      assert.deepEqual([fits.fills, dear.fills, over.fills, out.fills], [true, false, false, true]);
      assert.equal(fits.limitX96, 0n);
      assert.ok(side === "buy" ? fits.average <= worst : fits.average >= worst);
      const [empty] = await quoteAll(client(8453), 8453, [{ ...ask(E18), pool: { ...pool, live: false } }]);
      assert.equal(empty.why, "empty");
    }
});

test("the room of a hooked pool is found although its money ends long before the limit", async () => {
  const pool = await only(8453, YES, HIGH, { price: 0.4, from: 0.39, to: 0.41, money: 5 }, true);
  for (const side of ["buy", "sell"] as Side[]) {
    const [near, far] = await roomFor(client(8453), 8453, [{ pool, side, worst: side === "buy" ? 0.4095 : 0.3905 }, { pool, side, worst: anyPrice(pool, side) }]);
    assert.ok(near.amountOut > 0n && far.amountOut >= (near.amountOut * 9n) / 10n, side + ": " + near.amountOut + " and " + far.amountOut);
    const [q] = await quoteAll(client(8453), 8453, [{ pool, side, amountIn: far.amountIn, worst: anyPrice(pool, side) }]);
    assert.ok(q.fills);
  }
});

test("one outcome against two tokens: both pools, the first quote token first, and never one price for both", async () => {
  const parent = new FakePool(YES, LOW, { ...shape, price: 0.5 });
  const root = new FakePool(YES, HIGH, { ...shape, price: 0.2 });
  exchange(10, { plain: [root, parent] });
  const [pools] = await readPools(client(), 10, [{ token: YES, quotes: [LOW, HIGH] }]);
  same(pools.map((p) => [p.address, p.quote.address]), [[parent.address, LOW.address], [root.address, HIGH.address]]);
  near(bestPool(pools, HIGH.address)!.price!, 0.2);
  near(bestPool(pools, LOW.address)!.price!, 0.5);
});

test("of several live pools of a pair the deepest comes first, not the lowest fee; drained ones come last and stay in the list", async () => {
  const small = new FakePool(YES, HIGH, { ...shape, money: 1, fee: 0.0001 });
  const big = new FakePool(YES, HIGH, { ...shape, money: 100, fee: 0.003 });
  const drained = new FakePool(YES, HIGH, { ...shape, price: 0.95, fee: 0.0005 });
  const hooked = new FakePool(YES, HIGH, { ...shape, money: 10, fee: 0.0001 });
  exchange(10, { plain: [small, drained, big], v4: [hooked] });
  const [pools, none] = await readPools(client(), 10, [{ token: YES, quotes: [HIGH] }, { token: { ...YES, address: LOW.address }, quotes: [HIGH] }]);
  assert.deepEqual(pools.map((p) => [p.venue, p.fee, p.live]), [["univ3", 0.003, true], ["univ4", 0.0001, true], ["univ3", 0.0001, true], ["univ3", 0.0005, false]]);
  assert.deepEqual(none, []);
});

test("a market with 68 outcomes takes a handful of requests", async () => {
  const coins = Array.from({ length: 68 }, (_, i): Coin => ({ address: `0x5${i.toString(16).padStart(39, "0")}`, decimals: 18 }));
  exchange(100, { plain: coins.map((c, i) => new FakePool(c, HIGH, { ...shape, price: 0.2 + i / 1000 })) });
  const lists = await readPools(client(100), 100, coins.map((token) => ({ token, quotes: [HIGH, LOW] })));
  assert.equal(lists.flat().length, 68);
  lists.forEach((l, i) => near(l[0].price!, 0.2 + i / 1000));
  const quotes = await quoteAll(client(100), 100, lists.map(([pool]) => ({ pool, side: "buy" as const, amountIn: E18, worst: worstAt(pool, "buy", 0.1) })));
  assert.ok(quotes.every((q) => q.fills));
  assert.ok(node.asked.length < 12, node.asked.length + " requests");
});

test("an endpoint in trouble is an error, never an empty pool", async () => {
  const pools = { 10: await only(10, YES, HIGH), 100: await only(100, YES, HIGH), 8453: await only(8453, YES, HIGH, {}, true) };
  const trouble = { 10: new NodeError(-32603, "Internal error"), 100: new NodeError(-32005, "rate limit exceeded"), 8453: new Down(503) };
  node.methods.eth_call = ({ host }) => { throw trouble[([10, 100, 8453] as const).find((c) => PUBLIC_RPC[c].read.some((u) => u.includes(host)))!]; }; // prettier-ignore
  const asks = ([10, 100, 8453] as const).flatMap((c) => [
    quoteAll(client(c), c, [{ pool: pools[c], side: "buy", amountIn: E18, worst: 0.5 }]),
    roomFor(client(c), c, [{ pool: pools[c], side: "sell", worst: 0.3 }]),
    readPools(client(c), c, [{ token: YES, quotes: [HIGH] }]),
  ]);
  await Promise.all(asks.map((ask) => assert.rejects(ask, (e) => isTransportError(e))));
});

test("an endpoint that answers with nothing is passed over, not taken for an empty pool", async () => {
  for (const [chain, v4] of [[10, false], [100, false], [8453, true]] as Array<[ChainId, boolean]>) {
    node.reset();
    const pool = await only(chain, YES, HIGH, {}, v4);
    const answer = node.methods.eth_call;
    const first = new URL(PUBLIC_RPC[chain].read[0]).host;
    node.methods.eth_call = (asked) => (asked.host === first ? "0x" : answer(asked));
    const [q] = await quoteAll(client(chain), chain, [{ pool, side: "buy", amountIn: E18, worst: 0.5 }]);
    assert.equal(q.fills, true);
    assert.equal((await readPools(client(chain), chain, [{ token: YES, quotes: [HIGH] }]))[0].length, 1);
    assert.ok(node.asked.some((a) => a.host === first && a.method === "eth_call"), "it was asked first");
    if (!v4) continue;
    node.methods.eth_call = () => "0x";
    await assert.rejects(quoteAll(client(chain), chain, [{ pool, side: "buy", amountIn: E18, worst: 0.5 }]), (e) => isTransportError(e));
  }
});

test("what an endpoint leaves out of its answer is asked again, not taken for a pool that is missing or cannot fill", async () => {
  const pool = await only(10, YES, LOW);
  const ask = async () => [await readPools(client(), 10, [{ token: YES, quotes: [LOW] }]), await quoteAll(client(), 10, [1n, 2n, 3n].map((n) => ({ pool, side: "buy", worst: 0.5, amountIn: n * E18 })))];
  const right = await ask();
  const abi = parseAbi(["struct Result { bool success; bytes returnData; }", "function aggregate3(uint256) returns (Result[])"]);
  const whole = node.methods.eth_call;
  for (const kept of [0, 1]) {
    node.methods.eth_call = (asked) => {
      const data = whole(asked) as Hex;
      if (asked.params[0].to.toLowerCase() !== "0xca11bde05977b3631167028862be2a173976ca11") return data;
      return encodeFunctionResult({ abi, functionName: "aggregate3", result: decodeFunctionResult({ abi, functionName: "aggregate3", data }).slice(0, kept) });
    };
    assert.deepEqual(await ask(), right);
  }
});

test("a reader that refuses is an error too: no pool and an empty one are known only when it answers", async () => {
  await only(8453, YES, HIGH, {}, true);
  const { stateView } = DEXES[8453].v4!;
  const ask = () => readPools(client(8453), 8453, [{ token: YES, quotes: [HIGH] }]);
  assert.equal((await ask())[0].length, 1);
  for (const name of ["getSlot0", "getLiquidity"]) {
    const good = node.contracts.get(stateView.toLowerCase())!.on[name];
    node.contract(stateView, [], { [name]: () => { throw new Revert(); } }); // prettier-ignore
    await assert.rejects(ask(), /v4 pool reader .* refused to answer/);
    node.contract(stateView, [], { [name]: good });
  }
});

test("the transaction carries the pool, the limit, the least amount and a deadline of the quote it was made from", async () => {
  const soon = (d: unknown) => Number(d) - Date.now() / 1000 > 300 && Number(d) - Date.now() / 1000 < 2400;
  for (const quote of [LOW, HIGH])
    for (const [chain, v4] of [[10, false], [100, false], [8453, true]] as Array<[ChainId, boolean]>)
      for (const side of ["buy", "sell"] as Side[]) {
        const pool = await only(chain, YES, quote, {}, v4);
        const worst = side === "buy" ? 0.5 : 0.3;
        const [i, o] = await quoteAll(client(chain), chain, [{ pool, side, worst, amountIn: E18 }, { pool, side, worst, amountOut: E18 }]);
        const [paid, got] = side === "buy" ? [quote.address, YES.address] : [YES.address, quote.address];
        const [byIn, byOut] = [swapFor(chain, i, ME, 0.01), swapFor(chain, o, ME, 0.01)];
        const router = v4 ? DEXES[chain].v4!.router : DEXES[chain].router;
        for (const s of [byIn, byOut]) same([s.address, s.approve.spender, s.approve.token], [router, router, paid]);
        assert.deepEqual([byIn.approve.amount, byIn.atLeast, byOut.atLeast], [E18, (i.amountOut * 99n) / 100n, E18]);
        assert.equal(byOut.approve.amount, (o.amountIn * 101n) / 100n + 1n);
        if (v4) {
          const [amount, least, zeroForOne, key, , to, deadline] = byIn.args as [bigint, bigint, boolean, { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }, Hex, Address, bigint];
          assert.deepEqual([byIn.functionName, amount, least, to], ["swapExactTokensForTokens", E18, byIn.atLeast, ME]);
          assert.equal(zeroForOne ? key.currency0 : key.currency1, paid);
          same([key.fee, key.tickSpacing, key.hooks], [100, 60, DEXES[chain].v4!.hook]);
          assert.ok(soon(deadline));
          assert.deepEqual([byOut.functionName, byOut.args![0], byOut.args![1]], ["swapTokensForExactTokens", E18, byOut.approve.amount]);
          continue;
        }
        const inside = (s: typeof byIn) => {
          if (chain === 100) return { name: s.functionName, p: s.args![0] as Record<string, unknown>, deadline: (s.args![0] as { deadline: bigint }).deadline };
          const { functionName, args } = decodeFunctionData({ abi: univ3RouterAbi, data: (s.args![1] as Hex[])[0] });
          return { name: functionName as string, p: args[0] as Record<string, unknown>, deadline: s.args![0] };
        };
        const [a, b] = [inside(byIn), inside(byOut)];
        same([a.name, a.p.tokenIn, a.p.tokenOut, a.p.recipient, a.p.amountIn, a.p.amountOutMinimum], ["exactInputSingle", paid, got, ME, E18, byIn.atLeast]);
        same([b.name, b.p.tokenIn, b.p.tokenOut, b.p.recipient, b.p.amountOut, b.p.amountInMaximum], ["exactOutputSingle", paid, got, ME, E18, byOut.approve.amount]);
        assert.deepEqual([a.p.sqrtPriceLimitX96 ?? a.p.limitSqrtPrice, b.p.sqrtPriceLimitX96 ?? b.p.limitSqrtPrice], [i.limitX96, o.limitX96]);
        assert.ok(i.limitX96 > 0n && soon(a.deadline) && soon(b.deadline));
      }
});

test("an exact amount out comes whole or not at all, also when somebody else has emptied the pool in between", async () => {
  for (const quote of [LOW, HIGH])
    for (const chain of [10, 100] as ChainId[]) {
      const pool = await only(chain, YES, quote);
      const [q] = await quoteAll(client(chain), chain, [{ pool, side: "buy", worst: 0.5, amountOut: 20n * E18 }]);
      assert.ok(q.fills);
      const ready = asSent(chain, ME, swapFor(chain, q, ME, 0.02));
      assert.deepEqual(carryOut(chain, new FakePool(YES, quote, shape), ready), { pays: q.amountIn, gets: 20n * E18 });
      // what is left ends at 0.45: less than was asked for, and cheaper than what was allowed for all of it
      assert.equal(carryOut(chain, new FakePool(YES, quote, { ...shape, to: 0.45, money: 3 }), ready), "fails");
      same(low(asSent(chain, ME, ready)).args.at(-1).length, low(ready).args.at(-1).length, "a call that has been here before stays the same");
      assert.deepEqual(carryOut(chain, new FakePool(YES, quote, shape), asSent(chain, ME, ready)), { pays: q.amountIn, gets: 20n * E18 });
      const { functionName, args } = decodeFunctionData({ abi: routerExtrasAbi, data: (ready.args!.at(-1) as Hex[])[1] });
      same([functionName, args], ["sweepToken", [YES.address, 20n * E18, ME]]);
      assert.throws(() => asSent(chain, ME, swapFor(chain, q, HIGH.address, 0.02)), /would not go to the wallet/);
    }
});

test("what is quoted for a whole position is what its swap does, however far that moves the price", async () => {
  for (const quote of [LOW, HIGH])
    for (const chain of [10, 100] as ChainId[]) {
      const trade = async (s: Shape, order: { side: Side } & ({ amountIn: bigint } | { amountOut: bigint })) => {
        node.reset();
        const pool = await only(chain, YES, quote, s), [q] = await quoteAll(client(chain), chain, [{ pool, ...order, worst: anyPrice(pool, order.side) }]);
        assert.ok(q.fills);
        assert.deepEqual(carryOut(chain, new FakePool(YES, quote, s), asSent(chain, ME, swapFor(chain, q, ME, 0.02))), { pays: q.amountIn, gets: q.amountOut });
        return q;
      };
      // buying back what was sold into a thin pool: from 0.001 to 0.046
      const back = await trade({ price: 0.001, from: 0.0001, to: 0.99, money: 10, fee: 0.0001 }, { side: "buy", amountOut: 280n * E18 });
      near(whole(back.amountIn, quote), 1.905, 0.001);
      // selling all of a position into one: from 0.6 to about 0.005
      const all = await trade({ price: 0.6, from: 0.001, to: 0.99, money: 1, fee: 0.0001 }, { side: "sell", amountIn: 58n * E18 });
      assert.ok(all.amountOut > 3n * E18, String(all.amountOut));
    }
});

test("no swap for a size that does not fill, and none that a caller has weakened", async () => {
  const pool = await only(8453, YES, HIGH, {}, true);
  const [no, yes] = await quoteAll(client(8453), 8453, [{ pool, side: "buy", amountIn: 10n ** 30n, worst: 0.5 }, { pool, side: "buy", amountIn: E18, worst: 0.5 }]);
  assert.throws(() => swapFor(8453, no, ME, 0.01), /cannot fill this size within the limit/);
  assert.throws(() => swapFor(8453, yes, ME, 1), /tolerance/);
  const good = swapFor(8453, yes, ME, 0.01);
  const weak = (at: number, v: unknown) => ({ ...good, args: good.args!.map((a, i) => (i === at ? v : a)) });
  assert.throws(() => asSent(8453, ME, weak(1, 0n)), /accepts any price/);
  assert.throws(() => asSent(8453, ME, weak(5, HIGH.address)), /would not go to the wallet/);
  assert.throws(() => asSent(8453, ME, { ...good, functionName: "exactInput" }), /not one this program makes/);
  const later = asSent(8453, ME, weak(6, 1n));
  assert.ok((later.args![6] as bigint) > BigInt(Math.floor(Date.now() / 1000)), "the deadline counts from the sending");
  assert.equal(good.abi, v4RouterAbi);
  // Swapr: its struct has its own names for the same three things
  const [q] = await quoteAll(client(100), 100, [{ pool: await only(100, YES, HIGH), side: "sell", amountIn: E18, worst: 0.3 }]);
  const s = swapFor(100, q, ME, 0.01);
  const p = s.args![0] as object;
  assert.throws(() => asSent(100, ME, { ...s, args: [{ ...p, limitSqrtPrice: 0n }] }), /no price limit/);
  assert.throws(() => asSent(100, ME, { ...s, args: [{ ...p, amountOutMinimum: 0n }] }), /accepts any price/);
  assert.equal(asSent(100, ME, s).abi, algebraRouterAbi);
  const other = { address: YES.address, abi: s.abi, functionName: "anything", args: [] };
  assert.equal(asSent(100, ME, other), other, "what is not a swap passes untouched");
});

test("with a limit a thousand times away an order still fills whole or not at all, and its swap still carries the limit", async () => {
  for (const chain of [10, 100] as ChainId[]) {
    const pool = await only(chain, YES, CENTS), worst = anyPrice(pool, "buy");
    const ask = async (amount: { amountIn: bigint } | { amountOut: bigint }) => (await quoteAll(client(chain), chain, [{ pool, side: "buy", ...amount, worst }]))[0];
    const q = await ask({ amountIn: 10n ** 6n }), near09 = (await quoteAll(client(chain), chain, [{ pool, side: "buy", amountIn: 10n ** 6n, worst: 0.9 }]))[0];
    assert.equal(q.amountOut, near09.amountOut, "where the limit is does not change what a trade brings that does not get there");
    const back = await ask({ amountOut: q.amountOut });
    assert.ok(Math.abs(Number(back.amountIn) - 1e6) <= 2, String(back.amountIn));
    for (const much of [{ amountIn: 10n ** 15n }, { amountOut: 10n ** 27n }, { amountIn: 0n }]) assert.deepEqual([(await ask(much)).fills, (await ask(much)).amountOut], [false, 0n]);
    for (const one of [q, back]) {
      assert.ok(one.limitX96 > 0n && priceOf(one.limitX96, pool) > q.average * 100, "far away: what protects the money is the amount beside it");
      assert.equal(asSent(chain, ME, swapFor(chain, one, ME, 0)).address, DEXES[chain].router);
    }
  }
});

test("a contract's no and an endpoint's trouble are told apart by the node's own words", async () => {
  const read = () => client(1).readContract({ address: LOW.address, abi: erc20FullAbi, functionName: "symbol" }).then(() => assert.fail("it answered"), (e: unknown) => isTransportError(e)); // prettier-ignore
  for (const [trouble, code, words] of [[false, 3, "execution reverted"], [false, -32000, "execution reverted: STF"], [false, -32000, "invalid opcode: INVALID"], [true, -32603, "Internal error"], [true, -32000, "Remote Error"], [true, -32005, "rate limit exceeded"]] as Array<[boolean, number, string]>) {
    node.methods.eth_call = () => { throw new NodeError(code, words); }; // prettier-ignore
    assert.equal(await read(), trouble, words);
  }
  node.methods.eth_call = () => { throw new Down(502); }; // prettier-ignore
  assert.equal(await read(), true);
  node.methods.eth_call = ({ params: [tx] }) => node.call(tx);
  assert.equal(await read(), false, "nothing stands at that address");
  node.methods.eth_call = () => "0x";
  assert.equal(await read(), true, "nothing stands anywhere");
});
