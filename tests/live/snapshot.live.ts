/**
 * The picture of a market against the contracts it was read from, on the four chains as they are now. The pools, their prices and
 * the balances are read again here with calls and arithmetic of this file's own. No market is named: of every kind that the
 * factories hold, the one with the most pools is looked at. Reads only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { getAddress, isAddressEqual, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "../../src/config.js";
import { DEXES } from "../../src/dex.js";
import { readApart, readMany, type Call } from "../../src/many.js";
import { FACTORIES, originsOf } from "../../src/origin.js";
import { readStandings } from "../../src/path.js";
import { readSnapshots, tokensOf, whyNoNew, type Board, type Snapshot } from "../../src/snapshot.js";

const abi = parseAbi([
  "function allMarkets() view returns (address[])",
  "function poolByPair(address, address) view returns (address)",
  "function getPool(address, address, uint24) view returns (address)",
  "function globalState() view returns (uint160 price, int24 tick, uint16 fee, uint16 index, uint8 zero, uint8 one, bool unlocked)",
  "function slot0() view returns (uint160 price, int24 tick, uint16 index, uint16 cardinality, uint16 next, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function token0() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function getSlot0(bytes32) view returns (uint160 price, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32) view returns (uint128)",
]);

interface Found { pool: Address; price: number; liquidity: bigint; token: bigint; quote: bigint } // prettier-ignore
/** Every pool of a pair, asked pair by pair and pool by pool. */
async function poolsOf(client: PublicClient, chain: ChainId, token: Address, quote: Address): Promise<Found[]> {
  const dex = DEXES[chain], swapr = dex.kind === "algebra";
  const at = await readMany<Address>(client, swapr ? [{ address: dex.factory, abi, functionName: "poolByPair", args: [quote, token] }] : dex.feeTiers.map((t): Call => ({ address: dex.factory, abi, functionName: "getPool", args: [quote, token, t] })), "pools of " + token);
  return Promise.all(at.filter((p): p is Address => !isAddressEqual(p!, zeroAddress)).map(async (pool) => {
    const one = (address: Address, functionName: string, args: unknown[] = []): Call => ({ address, abi, functionName, args });
    const [state, liquidity, first, has, money, d, q] = (await readMany(client, [one(pool, swapr ? "globalState" : "slot0"), one(pool, "liquidity"), one(pool, "token0"), one(token, "balanceOf", [pool]), one(quote, "balanceOf", [pool]), one(token, "decimals"), one(quote, "decimals")], "pool " + pool)) as [readonly [bigint], bigint, Address, bigint, bigint, number, number];
    // the root of (base units of the second token for one of the first), times 2^96
    const perFirst = (state[0] * state[0] * 10n ** 24n) >> 192n, flat = Number(perFirst) / 1e24, price = (isAddressEqual(first, token) ? flat : 1 / flat) * 10 ** (Number(d) - Number(q));
    return { pool: getAddress(pool), price, liquidity, token: has, quote: money };
  })); // prettier-ignore
}
const kindOf = (s: Snapshot) => {
  const last = s.path.levels[s.path.levels.length - 1], here = s.boards.filter((b) => b.best.some(Boolean));
  return [s.kind === "futarchy" ? last.factory.name : (s.type ?? "unknown kind"), s.path.levels.length + (s.path.levels.length > 1 ? " levels" : " level"), ...(here.some((b) => b.wholePath) ? ["pools in the root's money"] : []), ...(here.some((b) => b.best.some((p) => p?.venue === "univ4")) ? ["hooked"] : []), ...(last.payouts ? ["settled"] : []), ...(s.path.dead === undefined ? [] : ["dead"])].join(", ");
};
const size = (s: Snapshot) => s.boards.reduce((n, b) => n + b.best.filter(Boolean).length, 0);
const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  const client = getPublicClient(chain) as PublicClient, name = CHAIN_SHORT[chain];
  test("every kind of market on " + name + ": pools, prices and balances as the contracts have them", { timeout: 300_000 }, async () => {
    const from = FACTORIES[chain].filter((f) => f.may !== "never"), lists = await readMany<readonly Address[]>(client, from.map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists");
    // the newest of every kind at every depth
    const some = lists.flatMap((l) => [...l!].slice(-1_500)), what = await readApart(some, (part) => readStandings(client, chain, part)), kinds = new Map<string, Address[]>();
    some.forEach((m, i) => {
      const s = what[i], key = s instanceof Error ? "" : [s.levels.at(-1)!.factory.name, s.levels.at(-1)!.type, s.levels.length, !!s.levels.at(-1)!.payouts, s.dead === undefined].join();
      kinds.set(key, [...(kinds.get(key) ?? []), m]);
    });
    const all = [...kinds].flatMap(([key, list]) => (key ? list.slice(-20) : [])), began = Date.now();
    const seen = await readSnapshots(client, chain, all), good = seen.filter((s): s is Snapshot => !(s instanceof Error));
    console.log("  " + name + ": of " + some.length + " markets " + (kinds.get("")?.length ?? 0) + " make no sense; " + all.length + " of the others, with " + good.reduce((n, s) => n + s.outcomes.length, 0) + " outcomes, read in " + ((Date.now() - began) / 1000).toFixed(1) + " s; " + good.filter((s) => !whyNoNew(s, false)).length + " of them take new positions");
    for (const [i, s] of seen.entries()) if (s instanceof Error) console.log("    " + all[i] + ": " + s.message.slice(0, 200));
    const best = new Map<string, Snapshot>();
    for (const s of good) if (size(s) > (best.has(kindOf(s)) ? size(best.get(kindOf(s))!) : 0)) best.set(kindOf(s), s);
    assert.ok(best.size, "no market with a pool at all");

    for (const [kind, s] of best) {
      /** Read again when something differs: somebody may have traded in between. */
      const check = async (last: boolean): Promise<boolean> => {
        const holder = s.boards.flatMap((b) => b.pools.flat()).find((p) => p.venue !== "univ4")?.address ?? DEXES[chain].v4!.poolManager;
        const [now] = await readSnapshots(client, chain, [s.market], { account: holder });
        if (now instanceof Error) throw now;
        let pools = 0;
        const wrong: string[] = [], say = (ok: boolean, what: string) => void (ok || wrong.push(what));
        const slots = now.boards.flatMap((b: Board) => b.pools.map((mine, slot) => ({ b, mine, slot })));
        for (let i = 0; i < slots.length; i += 12)
          await Promise.all(slots.slice(i, i + 12).map(async ({ b, mine, slot }) => {
            const token = now.kind === "futarchy" ? now.assetTokens[slot] : now.path.levels[now.path.levels.length - 1].tokens[slot], quote = now.kind === "futarchy" ? now.moneyTokens[slot] : b.quote.address;
            const theirs = await poolsOf(client, chain, token, quote), same = mine.filter((p) => p.venue !== "univ4");
            assert.deepEqual(same.map((p) => getAddress(p.address)).sort(), theirs.map((p) => p.pool).sort());
            for (const p of same) {
              const t = theirs.find((x) => isAddressEqual(x.pool, p.address))!;
              pools++;
              say(near(p.price ?? NaN, t.price) && p.liquidity === t.liquidity && p.tokenBalance === t.token && p.quoteBalance === t.quote, "pool " + p.address);
              assert.equal(p.live, p.liquidity > 0n && p.price !== undefined);
            }
            for (const p of mine.filter((x) => x.venue === "univ4")) {
              const at = { address: DEXES[chain].v4!.stateView, abi, args: [p.id] }, [state, liquidity] = (await readMany(client, [{ ...at, functionName: "getSlot0" }, { ...at, functionName: "getLiquidity" }], "hooked pool")) as [readonly [bigint], bigint];
              pools++;
              say(state[0] === p.sqrtPriceX96 && liquidity === p.liquidity, "hooked pool " + p.id);
            }
            const live = mine.filter((p) => p.live);
            assert.equal(b.best[slot], live[0]);
            assert.equal(b.prices[slot], live[0]?.price);
          })); // prettier-ignore
        const tokens = now.kind === "futarchy" ? [now.asset.address, now.money.address, ...now.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens])] : tokensOf(now.path);
        const held = await readMany<bigint>(client, tokens.map((t) => ({ address: t, abi, functionName: "balanceOf", args: [holder] })), "balances");
        tokens.forEach((t, i) => say(now.wallet!.held(t) === held[i], "balance of " + t));
        // what one of the tokens it is made from is worth: what the levels above say, multiplied
        if (now.kind === "market" && now.path.dead === undefined) {
          let worth = 1, known = true;
          for (const [i, below] of now.path.levels.slice(1).entries()) {
            const l = now.path.levels[i], slot = below.parentSlot!, whole = l.payouts?.reduce((a, b) => a + b, 0n), there = whole ? [] : (await poolsOf(client, chain, l.tokens[slot], l.own)).filter((p) => p.liquidity > 0n);
            if (whole) worth *= Number(l.payouts![slot]) / Number(whole);
            else if (there.length === 1) worth *= there[0].price;
            else known = false; // none, or several, of which the picture has taken the deepest
          }
          if (known) say(near(now.unit.now ?? NaN, worth), "worth of " + now.own.symbol + ": " + now.unit.now + " and " + worth);
        }
        if (wrong.length && !last) return false;
        assert.deepEqual(wrong, [], kind);
        console.log("    " + kind.padEnd(66) + String(now.outcomes.length).padStart(3) + " outcomes, " + String(pools).padStart(3) + " pools and " + String(tokens.length).padStart(3) + " balances are the same" + (now.kind === "market" && now.above.length ? "; one " + now.own.symbol + " is worth " + (now.unit.now?.toPrecision(4) ?? "?") + " " + now.root.symbol : ""));
        return true;
      };
      (await check(false)) || (await check(true));
    }
  });
}

test("one market, and the biggest family of markets under one root, in good time", { timeout: 240_000 }, async () => {
  const chain = 10, client = getPublicClient(chain) as PublicClient;
  const [all] = await readMany<readonly Address[]>(client, [{ address: FACTORIES[chain].find((f) => f.name === "ordinary")!.address, abi, functionName: "allMarkets" }], "the list");
  const families = new Map<string, Address[]>();
  for (const o of await originsOf(client, chain, all!)) if (o.parents.length === 2) families.set(o.parents[1].market, [...(families.get(o.parents[1].market) ?? []), o.market]);
  const family = [...families.values()].sort((a, b) => b.length - a.length)[0];
  for (const some of [family.slice(0, 1), family]) {
    const start = Date.now(), seen = await readSnapshots(client, chain, some, { account: "0xcA11bde05977b3631167028862bE2a173976CA11" }), ms = Date.now() - start;
    console.log("  " + some.length + " markets three levels deep, with a wallet: " + ms + " ms");
    assert.ok(seen.every((s) => !(s instanceof Error)));
    assert.ok(ms < (some.length === 1 ? 8_000 : 20_000), some.length + " markets took " + ms + " ms");
  }
});
