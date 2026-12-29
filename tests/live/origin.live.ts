/**
 * Seer's contracts, factories and markets as they are on the four chains now, reading only. No market is named here: every market
 * of every factory is looked at.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { parseAbi, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "../../src/config.js";
import { readMany } from "../../src/many.js";
import { checkSeerContracts, FACTORIES, forgetFactoryLists, originOf, originsOf } from "../../src/origin.js";

const abi = parseAbi(["function allMarkets() view returns (address[])"]);

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  const client = getPublicClient(chain);
  test("Seer's contracts on " + CHAIN_SHORT[chain] + " are the ones in config.ts", { timeout: 120_000 }, async () => {
    assert.deepEqual(await checkSeerContracts(client, chain), []);
  });
  test("every market of every factory on " + CHAIN_SHORT[chain], { timeout: 240_000 }, async () => {
    const lists = await readMany<readonly Address[]>(client, FACTORIES[chain].map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists");
    const all = lists.flatMap((l) => [...l!]);
    forgetFactoryLists();
    const start = Date.now();
    const origins = await originsOf(client, chain, all);
    const ms = Date.now() - start;
    const count = (f: (o: (typeof origins)[number]) => boolean) => origins.filter(f).length;
    console.log("  " + CHAIN_SHORT[chain] + ": " + all.length + " markets in " + ms + " ms; trade " + count((o) => o.may === "trade") + ", leave only " + count((o) => o.may === "leave") + ", never " + count((o) => o.may === "never") + "; deepest " + Math.max(...origins.map((o) => o.parents.length + 1)) + " levels");
    for (const o of origins.filter((o) => o.may === "never" || (o.may === "leave" && o.factory?.may === "trade"))) console.log("    " + o.market + ": " + o.why);
    assert.deepEqual(origins.map((o) => o.market), all);
    assert.ok(origins.every((o, i) => o.factory === FACTORIES[chain][lists.findIndex((l) => l!.includes(all[i]))]));
    // a market is made with what it hangs on, so nothing hangs on itself, however far up one looks
    assert.ok(origins.every((o) => new Set([o.market, ...o.parents.map((p) => p.market)]).size === o.parents.length + 1));
  });
}

test("one market, asked for the first time and again", { timeout: 60_000 }, async () => {
  const client = getPublicClient(100);
  const [last] = (await readMany<readonly Address[]>(client, [{ address: FACTORIES[100][0].address, abi, functionName: "allMarkets" }], "the list"))[0]!.slice(-1);
  forgetFactoryLists();
  for (const what of ["first", "again"]) {
    const start = Date.now();
    assert.equal((await originOf(client, 100, last)).may, "trade");
    console.log("  " + what + ": " + (Date.now() - start) + " ms");
  }
});

test("an address that is no market of Seer's", { timeout: 60_000 }, async () => {
  const o = await originOf(getPublicClient(10), 10, FACTORIES[10][0].address);
  console.log("  " + o.why);
  assert.equal(o.may, "never");
});
