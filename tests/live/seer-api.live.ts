/**
 * Seer's website and the public index against the chains, reading only. No market and no wallet is named here: they are whatever the
 * factories and the index hold when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isAddressEqual, parseAbi, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, SEER_INDEX, type ChainId } from "../../src/config.js";
import { readMany } from "../../src/many.js";
import { FACTORIES, originsOf } from "../../src/origin.js";
import { childrenOf, holdingsOf, marketsById, searchSeerMarkets, verificationOf } from "../../src/seer-api.js";

const abi = parseAbi(["function allMarkets() view returns (address[])", "function balanceOf(address) view returns (uint256)"]);
const low = (a: Address) => a.toLowerCase();

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  test("Seer's list on " + CHAIN_SHORT[chain] + " is the factories' list, and its children are the chain's", { timeout: 240_000 }, async () => {
    const client = getPublicClient(chain);
    const from = FACTORIES[chain].filter((f) => f.kind === "market" && f.may === "trade");
    const lists = await readMany<readonly Address[]>(client, from.map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists");
    const made = lists.flatMap((l) => [...l!]);
    const start = Date.now();
    const listed = await searchSeerMarkets(/^/, { chainId: chain });
    const ms = Date.now() - start;
    const has = new Set(listed.map((m) => low(m.id)));
    const missing = made.filter((m) => !has.has(low(m)));
    console.log("  " + CHAIN_SHORT[chain] + ": " + listed.length + " markets in " + ms + " ms; made on the chain and not listed: " + missing.length + (missing.length ? " " + missing.slice(0, 3) : ""));
    // one made in the last minutes may not be there yet
    assert.ok(missing.length <= 2);
    assert.ok(listed.every((m) => made.some((x) => low(x) === low(m.id))));

    const origins = await originsOf(client, chain, made);
    const children = new Map<string, string[]>();
    for (const o of origins) if (o.parents.length) children.set(low(o.parents[0].market), [...(children.get(low(o.parents[0].market)) ?? []), low(o.market)]);
    const biggest = [...children].sort((a, b) => b[1].length - a[1].length).slice(0, 4);
    for (const [parent, kids] of biggest) {
      const got = await childrenOf(chain, parent as Address);
      assert.deepEqual(got.map((m) => low(m.id)).sort(), kids.sort());
    }
    if (biggest.length) console.log("    children of " + biggest.length + " markets: " + biggest.map(([, kids]) => kids.length).join(", ") + ", the same as on the chain");
  });
}

test("what the community says of markets, by their addresses", { timeout: 120_000 }, async () => {
  for (const chain of [100, 1] as ChainId[]) {
    const all = await searchSeerMarkets(/^/, { chainId: chain });
    const ids = all.map((m) => m.id);
    const start = Date.now();
    const said = await verificationOf(chain, ids.slice(0, 500));
    const count = new Map<string, number>();
    for (const v of said.values()) count.set(v.status + (v.itemID ? " with an entry" : ""), (count.get(v.status + (v.itemID ? " with an entry" : "")) ?? 0) + 1);
    console.log("  " + CHAIN_SHORT[chain] + ": " + said.size + " in " + (Date.now() - start) + " ms: " + JSON.stringify(Object.fromEntries(count)));
    assert.equal(said.size, Math.min(500, ids.length));
    assert.ok([...said.values()].some((v) => v.status === "verified" && v.itemID));
  }
  assert.equal((await marketsById(100, ["0x000000000000000000000000000000000000dEaD"])).size, 0);
});

test("what a wallet holds according to the index is what the chain says", { timeout: 120_000 }, async () => {
  for (const chain of [10, 100] as ChainId[]) {
    const r = await fetch(SEER_INDEX, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: "{ TokenBalance(where: {chainId: {_eq: " + chain + "}}, order_by: {balance: desc}, limit: 1, offset: 40) { account } }" }) });
    const [{ account }] = ((await r.json()) as { data: { TokenBalance: Array<{ account: Address }> } }).data.TokenBalance;
    const start = Date.now();
    const { holdings, block } = await holdingsOf(chain, account);
    const ms = Date.now() - start;
    const client = getPublicClient(chain);
    const head = Number(await client.getBlockNumber());
    const real = await readMany<bigint>(client, holdings.map((h) => ({ address: h.token, abi, functionName: "balanceOf", args: [account] })), "balances", 200);
    const wrong = holdings.filter((h, i) => real[i] !== h.amount);
    console.log("  " + CHAIN_SHORT[chain] + ": " + holdings.length + " tokens in " + ms + " ms, " + holdings.filter((h) => h.market).length + " of them with their market, " + wrong.length + " differ from the chain; " + (head - block) + " blocks behind");
    assert.ok(holdings.length > 0 && wrong.length <= holdings.length / 50, wrong.map((h) => h.token).join());
    assert.ok(Math.abs(head - block) < 2000);
    // a token's market does have that token
    const withMarket = holdings.filter((h) => h.market).slice(0, 100);
    const known = await marketsById(chain, withMarket.map((h) => h.market!));
    for (const h of withMarket) assert.ok(known.get(low(h.market!)) === undefined || known.get(low(h.market!))!.wrappedTokens.some((t) => isAddressEqual(t, h.token)), h.token + " is not a token of " + h.market);
  }
});
