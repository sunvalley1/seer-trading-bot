/**
 * readPath() against the contracts' own getters on the four chains, reading only. No market is named here: the ones looked at are
 * the deepest and the newest that the factories hold when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isAddressEqual, parseAbi, type Address, type Hex } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { readMany } from "../../src/many.js";
import { FACTORIES, originsOf } from "../../src/origin.js";
import { readPath, readPaths, readStandings, type Asked } from "../../src/path.js";

const abi = parseAbi([
  "function allMarkets() view returns (address[])",
  "function numOutcomes() view returns (uint256)",
  "function outcomes(uint256) view returns (string)",
  "function wrappedOutcome(uint256) view returns (address, bytes)",
  "function conditionId() view returns (bytes32)",
  "function questionsIds() view returns (bytes32[])",
  "function payoutDenominator(bytes32) view returns (uint256)",
  "function payoutNumerators(bytes32, uint256) view returns (uint256)",
]);
const line = (l: Asked) => l.type + " " + l.outcomes.length + " slots" + (l.parentSlot === undefined ? "" : " on slot " + l.parentSlot) + (l.payouts ? ", settled" : "");

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  const client = getPublicClient(chain);
  const where = " on " + CHAIN_SHORT[chain];
  test("the deepest markets and the newest of each kind" + where + ", level by level", { timeout: 240_000 }, async () => {
    const lists = await readMany<readonly Address[]>(client, FACTORIES[chain].map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists");
    const ordinary = lists.flatMap((l, i) => (FACTORIES[chain][i].kind === "market" && FACTORIES[chain][i].may === "trade" ? [...l!] : []));
    const origins = (await originsOf(client, chain, ordinary)).filter((o) => o.may === "trade");
    const deepest = Math.max(...origins.map((o) => o.parents.length));
    const newest = await readPaths(client, chain, origins.slice(-150).map((o) => o.market));
    const chosen = new Map(newest.map((p) => [p.levels.at(-1)!.type, p]));
    chosen.set(undefined, await readPath(client, chain, origins.filter((o) => o.parents.length === deepest).at(-1)!.market));
    for (const p of chosen.values()) {
      console.log("  " + p.levels.map(line).join("  >  ") + (p.dead ? "  dead from level " + p.dead : ""));
      for (const [i, l] of p.levels.entries()) {
        const all = Array.from({ length: l.tokens.length }, (_, k) => BigInt(k)), at = { address: l.market, abi } as const, tokens = { address: SEER_ADDRESSES[chain].ConditionalTokens, abi } as const;
        const [n, condition, questions] = (await readMany(client, [{ ...at, functionName: "numOutcomes" }, { ...at, functionName: "conditionId" }, { ...at, functionName: "questionsIds" }], "a market")) as [bigint, Hex, readonly Hex[]];
        assert.equal(l.outcomes.length, Number(n) + 1);
        assert.equal(l.condition, condition);
        assert.deepEqual(l.questions.map((q) => q.asked), [...questions]);
        const got = await readMany<readonly [Address, Hex]>(client, all.map((k) => ({ ...at, functionName: "wrappedOutcome", args: [k] })), "its tokens");
        assert.deepEqual(l.tokens, got.map((g) => g![0]));
        assert.ok(isAddressEqual(l.own, i ? p.levels[i - 1].tokens[l.parentSlot!] : p.collateral));
        const paid = await readMany<bigint>(client, [{ ...tokens, functionName: "payoutDenominator", args: [condition] }, ...all.map((k) => ({ ...tokens, functionName: "payoutNumerators", args: [condition, k] }))], "its payouts");
        assert.deepEqual(l.payouts ? [...l.payouts] : undefined, paid[0] ? paid.slice(1) : undefined);
      }
    }
  });
}

test("one market, and the biggest family of markets under one root, in good time", { timeout: 240_000 }, async () => {
  const chain = 10, client = getPublicClient(chain);
  const [all] = await readMany<readonly Address[]>(client, [{ address: SEER_ADDRESSES[chain].MarketFactory, abi, functionName: "allMarkets" }], "the list");
  const families = new Map<string, Address[]>();
  for (const o of await originsOf(client, chain, all!)) if (o.parents.length === 2) families.set(o.parents[1].market, [...(families.get(o.parents[1].market) ?? []), o.market]);
  const family = [...families.values()].sort((a, b) => b.length - a.length)[0];
  for (const some of [family.slice(0, 1), family]) {
    const start = Date.now();
    const got = await readStandings(client, chain, some);
    const ms = Date.now() - start;
    console.log("  " + some.length + " markets three levels deep: " + ms + " ms");
    assert.deepEqual(got.map((s) => s.levels.at(-1)!.market), some);
    assert.ok(ms < (some.length === 1 ? 5_000 : 20_000));
  }
});

test("proposals of every futarchy factory, against the oracle", { timeout: 240_000 }, async () => {
  for (const chain of [100, 1] as ChainId[]) {
    const client = getPublicClient(chain);
    const from = FACTORIES[chain].filter((f) => f.kind === "futarchy");
    const lists = await readMany<readonly Address[]>(client, from.map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists");
    const some = lists.flatMap((l) => l!.slice(-3));
    const start = Date.now();
    const got = await readStandings(client, chain, some);
    console.log("  " + CHAIN_SHORT[chain] + ": " + some.length + " proposals in " + (Date.now() - start) + " ms; " + [...new Set(got.map((s) => s.levels.map(line).join("  >  ")))].join("; "));
    for (const s of got) {
      const l = s.levels.at(-1)!;
      const [paid] = await readMany<bigint>(client, [{ address: SEER_ADDRESSES[chain].ConditionalTokens, abi, functionName: "payoutDenominator", args: [l.condition] }], "its payouts");
      assert.equal(Boolean(l.payouts), paid! > 0n);
      assert.equal(l.outcomes.length === 2, /binary|first version/.test(l.factory.name));
      assert.ok(l.name && l.questions.length === 1);
    }
  }
});
