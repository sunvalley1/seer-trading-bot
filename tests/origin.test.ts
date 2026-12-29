import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { toFunctionSelector, zeroAddress, type Address, type Hex } from "viem";
import { FUTARCHY, SEER_ADDRESSES, WRAPPED_1155_FACTORY, type ChainId } from "../src/config.js";
import { checkSeerContracts, FACTORIES, forgetFactoryLists, originOf, originsOf, type Origin } from "../src/origin.js";
import { addr, fakeChain, withoutPauses, type FakeChain, type Table } from "./fake-chain.js";

const factory = (chain: ChainId, name: RegExp) => FACTORIES[chain].find((f) => name.test(f.name))!;
/** A chain with these markets: number -> [factory, number of the market above, its outcome]. Each factory lists its own. */
function world(chain: ChainId, markets: Record<number, [RegExp, number?, number?]>): FakeChain {
  forgetFactoryLists();
  const table: Table = {};
  for (const f of FACTORIES[chain]) table[f.address + ".allMarkets"] = Object.entries(markets).flatMap(([n, [name]]) => (factory(chain, name) === f ? [addr(Number(n))] : []));
  for (const [n, [, above = 0, slot = 0]] of Object.entries(markets)) Object.assign(table, { [addr(Number(n)) + ".parentMarket"]: above ? addr(above) : zeroAddress, [addr(Number(n)) + ".parentOutcome"]: BigInt(slot) });
  return fakeChain(table);
}
const USDT: Address = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
/** Ends with the reason that a person reads, unless the market may be used like this. */
async function requireSeer(client: FakeChain["client"], chain: ChainId, m: Address, to: "trade" | "leave" = "trade"): Promise<Origin> {
  const o = await originOf(client, chain, m);
  if (o.may !== "trade" && o.may !== to) throw new Error(o.why);
  return o;
}

test("a market of Seer's factory may be traded, with every market above it from the same place", async () => {
  const chain = world(10, { 1: [/ordinary/], 2: [/ordinary/, 1, 3], 3: [/ordinary/, 2, 66] });
  const o = await requireSeer(chain.client, 10, addr(3));
  assert.equal(o.may, "trade");
  assert.equal(o.why, undefined);
  assert.deepEqual(o.parents.map((p) => [p.market, p.slot]), [[addr(2), 66], [addr(1), 3]]);
  assert.deepEqual((await requireSeer(chain.client, 10, addr(1))).parents, []);
});

test("Circles markets are traded like any other, and say which factory made them", async () => {
  const o = await requireSeer(world(100, { 1: [/Circles/] }).client, 100, addr(1));
  assert.deepEqual([o.may, o.factory?.name], ["trade", "Circles"]);
});

test("a contract that none of the factories made is never touched, whatever it answers", async () => {
  const chain = world(100, { 1: [/ordinary/] });
  Object.assign(chain.table, { [addr(9) + ".parentMarket"]: zeroAddress, [addr(9) + ".parentOutcome"]: 0n, [addr(9) + ".marketName"]: "Looks fine" });
  for (const to of ["trade", "leave"] as const) await assert.rejects(requireSeer(chain.client, 100, addr(9), to), /None of Seer's factories on Gnosis made 0x0+9\. A contract can be built to look like a Seer market/);
  assert.ok(!chain.reads.some((r) => r.startsWith(addr(9).toLowerCase())), "it is not even asked");
});

test("a real market that hangs on a made-up one is refused, and the made-up one is not asked what it hangs on", async () => {
  const chain = world(100, { 1: [/ordinary/, 7, 0], 2: [/ordinary/, 1, 0] });
  for (const m of [1, 2]) await assert.rejects(requireSeer(chain.client, 100, addr(m), "leave"), new RegExp("depends on another one, " + addr(7) + ", that none of Seer's factories on Gnosis made"));
  assert.ok(!chain.reads.some((r) => r.startsWith(addr(7).toLowerCase())));
});

test("the test factory and the first futarchy factory: nothing is opened, everything can be left; also when only the market above is from there", async () => {
  const chain = world(100, { 1: [/^test$/], 2: [/first version/], 3: [/ordinary/, 1, 0] });
  await assert.rejects(requireSeer(chain.client, 100, addr(1)), /This market comes from Seer's test site, where any answer is final after a minute\. This bot opens nothing there\. What you hold can still be sold, merged and redeemed\.$/);
  await assert.rejects(requireSeer(chain.client, 100, addr(2)), /This proposal comes from a futarchy factory that Seer no longer uses/);
  await assert.rejects(requireSeer(chain.client, 100, addr(3)), /The market above this one comes from Seer's test site/);
  for (const m of [1, 2, 3]) assert.equal((await requireSeer(chain.client, 100, addr(m), "leave")).may, "leave");
});

test("the prototype and a mix of an ordinary market with a proposal are never touched", async () => {
  const chain = world(100, { 1: [/prototype/], 2: [/categorical/], 3: [/ordinary/, 2, 0] });
  delete chain.table[addr(1) + ".parentMarket"];
  await assert.rejects(requireSeer(chain.client, 100, addr(1), "leave"), /can do nothing with it/);
  await assert.rejects(requireSeer(chain.client, 100, addr(3), "leave"), /depends on one from another of Seer's factories, of another kind or made from other money/);
});

test("a market made from other money than the one above it is never touched: there somebody else can take what is put in", async () => {
  // simulated with Seer's own contracts on 2026-12-23: a Circles market on an ordinary one cost whoever minted there all of it
  const chain = world(100, { 1: [/ordinary/], 2: [/Circles/, 1, 0], 3: [/Circles/], 4: [/ordinary/, 3, 0], 5: [/ordinary/, 4, 0], 6: [/Circles/, 3, 0], 7: [/^test$/, 1, 0], 8: [/binary/], 9: [/categorical/, 8, 0], 10: [/categorical/], 11: [/categorical/, 10, 0] });
  const got = await originsOf(chain.client, 100, Array.from({ length: 11 }, (_, i) => addr(i + 1)));
  assert.deepEqual(got.map((o) => o.may), ["trade", "never", "trade", "never", "never", "trade", "leave", "trade", "never", "trade", "trade"]);
  for (const i of [1, 3, 4, 8]) assert.match(got[i].why!, /^This market depends on one from another of Seer's factories, .* so this bot does not touch it\.$/);
});

test("a proposal made from USDT: on Ethereum nothing can be opened, on Gnosis it is like any other", async () => {
  const eth = world(1, { 1: [/binary/], 2: [/binary/], 3: [/binary/] });
  Object.assign(eth.table, { [addr(1) + ".collateralToken1"]: addr(50), [addr(1) + ".collateralToken2"]: USDT, [addr(2) + ".collateralToken1"]: USDT.toLowerCase(), [addr(2) + ".collateralToken2"]: addr(50), [addr(3) + ".collateralToken1"]: addr(50), [addr(3) + ".collateralToken2"]: addr(51) });
  for (const m of [1, 2]) {
    await assert.rejects(requireSeer(eth.client, 1, addr(m)), /made from USDT, and on Ethereum Seer's futarchy contract cannot take that in\. So nothing can be opened here\.$/);
    await requireSeer(eth.client, 1, addr(m), "leave");
  }
  assert.equal((await requireSeer(eth.client, 1, addr(3))).may, "trade");
  delete eth.table[addr(3) + ".collateralToken2"];
  await assert.rejects(requireSeer(eth.client, 1, addr(3), "leave"), /does not say what it is made from/);
  const gnosis = world(100, { 1: [/binary/] });
  assert.equal((await requireSeer(gnosis.client, 100, addr(1))).may, "trade");
});

test("an endpoint that does not answer is an error, not a no, and the next question asks again", async () => {
  const chain = world(10, { 1: [/ordinary/], 2: [/ordinary/, 1, 0] });
  chain.down = true;
  await assert.rejects(withoutPauses(() => originOf(chain.client, 10, addr(1))), /RPC failed after/);
  chain.down = false;
  assert.equal((await originOf(chain.client, 10, addr(1))).may, "trade");
  // the list is known by now; the market above is not
  chain.down = true;
  await assert.rejects(withoutPauses(() => originOf(chain.client, 10, addr(2))), /RPC failed after/);
});

test("a factory without a list, and a market that does not say what it hangs on, are errors too", async () => {
  const silent = world(10, { 1: [/ordinary/] });
  delete silent.table[SEER_ADDRESSES[10].MarketFactory + ".allMarkets"];
  await assert.rejects(originOf(silent.client, 10, addr(1)), /ordinary factory on Optimism .* gave no list of its markets, so nothing can be checked/);
  for (const [missing, says] of [["parentMarket", /which market it depends on/], ["parentOutcome", /which outcome it depends on/]] as const) {
    const chain = world(10, { 1: [/ordinary/], 2: [/ordinary/, 1, 0] });
    delete chain.table[addr(2) + "." + missing];
    await assert.rejects(originOf(chain.client, 10, addr(2)), says);
  }
});

test("the lists are read once, and again only for a market they do not have", async () => {
  const chain = world(10, { 1: [/ordinary/] });
  const lists = () => chain.reads.filter((r) => r.includes("allMarkets")).length;
  await originOf(chain.client, 10, addr(1));
  await originOf(chain.client, 10, addr(1).toLowerCase() as Address);
  assert.equal(lists(), 1);
  // somebody made another market since
  await new Promise((r) => setTimeout(r, 5));
  Object.assign(chain.table, { [SEER_ADDRESSES[10].MarketFactory + ".allMarkets"]: [addr(1), addr(2)], [addr(2) + ".parentMarket"]: zeroAddress, [addr(2) + ".parentOutcome"]: 0n });
  assert.equal((await originOf(chain.client, 10, addr(2))).may, "trade");
  assert.equal(lists(), 2);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await originOf(chain.client, 10, addr(3))).may, "never");
  assert.equal(lists(), 3);
});

test("what a market depends on is asked once, and a walk up that broke off is finished the next time", async () => {
  const chain = world(10, { 1: [/ordinary/], 2: [/ordinary/, 1, 3], 3: [/ordinary/, 2, 66] }), asked = () => chain.reads.filter((r) => /\.parent(Market|Outcome)\(/i.test(r)).length;
  // the third level is known, and then nobody answers for the second: that must not look like a market with one above it and nothing over that
  chain.down = (_, reads) => reads.some((r) => r.startsWith(addr(2).toLowerCase()));
  await assert.rejects(withoutPauses(() => originOf(chain.client, 10, addr(3))), /RPC failed after/);
  chain.down = false;
  const above = [[addr(2), 66], [addr(1), 3]];
  assert.deepEqual((await originOf(chain.client, 10, addr(3))).parents.map((p) => [p.market, p.slot]), above);
  const before = asked();
  assert.equal(before, 6, "two questions for each level: the lowest was not asked again after the outage");
  assert.deepEqual((await originsOf(chain.client, 10, [addr(3), addr(2)])).map((o) => o.parents.length), [2, 1]);
  assert.equal(asked(), before, "nobody is asked again");
});

test("the same address on another chain is another question", async () => {
  const optimism = world(10, { 1: [/ordinary/] });
  assert.equal((await originOf(optimism.client, 10, addr(1))).may, "trade");
  const base = fakeChain(Object.fromEntries(FACTORIES[8453].map((f) => [f.address + ".allMarkets", []])));
  assert.match((await originOf(base.client, 8453, addr(1))).why!, /None of Seer's factories on Base/);
});

test("a contest of 98 markets under three bundles under one root is one short look", async () => {
  const chain = world(10, { 1: [/ordinary/], ...Object.fromEntries([2, 3, 4].map((n) => [n, [/ordinary/, 1, n - 2]])), ...Object.fromEntries(Array.from({ length: 98 }, (_, i) => [100 + i, [/ordinary/, 2 + (i % 3), i]])) } as Parameters<typeof world>[1]);
  const all = Array.from({ length: 98 }, (_, i) => addr(100 + i));
  const got = await originsOf(chain.client, 10, all);
  assert.deepEqual(got.map((o) => o.market), all);
  assert.ok(got.every((o, i) => o.may === "trade" && o.parents.length === 2 && o.parents[0].market === addr(2 + (i % 3)) && o.parents[0].slot === i && o.parents[1].slot === i % 3));
  // the list, 98 markets, three bundles, the root
  assert.ok(chain.requests.length <= 9, chain.requests.join(", "));
  assert.deepEqual(await originsOf(chain.client, 10, []), []);
});

test("a market that hangs on more others than any real one does is refused", async () => {
  const chain = world(10, Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 1, [/ordinary/, i, 0]])) as Parameters<typeof world>[1]);
  assert.equal((await originOf(chain.client, 10, addr(13))).parents.length, 12);
  await assert.rejects(requireSeer(chain.client, 10, addr(14), "leave"), /depends on more than 12 others/);
  // it says nothing about the others that were asked for with it, and nobody follows it to its end
  const deep = world(10, Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i + 1, [/ordinary/, i, 0]])) as Parameters<typeof world>[1]);
  assert.deepEqual((await originsOf(deep.client, 10, [addr(200), addr(1), addr(13)])).map((o) => o.may), ["never", "trade", "trade"]);
  assert.ok(deep.requests.length < 40, deep.requests.length + " requests");
});

/** Seer's contracts as config.ts and the table say they are. */
function contracts(chain: ChainId): FakeChain {
  forgetFactoryLists();
  const s = SEER_ADDRESSES[chain];
  const table: Table = { [s.MarketFactory + ".realityProxy"]: s.RealityProxy, [s.MarketFactory + ".wrapped1155Factory"]: WRAPPED_1155_FACTORY, [s.MarketFactory + ".collateralToken"]: s.Collateral, [s.MarketFactory + ".market"]: s.MarketImplementation, [s.Router + ".conditionalTokens"]: s.ConditionalTokens };
  for (const f of FACTORIES[chain]) Object.assign(table, { [f.address + ".allMarkets"]: [], [f.address + ".conditionalTokens"]: s.ConditionalTokens, [f.address + ".realitio"]: s.Reality, [f.address + ".questionTimeout"]: f.may === "trade" ? 302_400 : 60 });
  for (const d of Object.values(FUTARCHY[chain] ?? {})) Object.assign(table, { [d.factory + ".proposal"]: d.implementation, [d.router + ".conditionalTokens"]: s.ConditionalTokens });
  const it = fakeChain(table);
  it.code[s.Router.toLowerCase()] = ("0x60" + ["splitPosition(address,address,uint256)", "mergePositions(address,address,uint256)", "redeemPositions(address,address,uint256[],uint256[])"].map((f) => toFunctionSelector("function " + f).slice(2)).join("63")) as Hex;
  return it;
}

test("the check of Seer's contracts says nothing when all is well, and one line for each thing that is not", async () => {
  for (const chain of [100, 10, 8453, 1] as ChainId[]) assert.deepEqual(await checkSeerContracts(contracts(chain).client, chain), []);
  const bad = contracts(100);
  bad.table[SEER_ADDRESSES[100].MarketFactory + ".collateralToken"] = addr(5);
  delete bad.table[SEER_ADDRESSES[100].Router + ".conditionalTokens"];
  bad.table[factory(100, /Circles/).address + ".questionTimeout"] = 60;
  bad.code[SEER_ADDRESSES[100].Router.toLowerCase()] = "0x6001";
  delete bad.table[factory(100, /^test$/).address + ".allMarkets"];
  const said = await checkSeerContracts(bad.client, 100);
  for (const line of [/collateralToken\(\) is 0x0+5, and .* is configured/, /router's conditionalTokens\(\) did not answer/, /Circles factory's markets are final after 60 seconds/, /no splitPosition\(\)/, /no mergePositions\(\)/, /no redeemPositions\(\)/, /test factory on Gnosis .* gave no list/]) assert.ok(said.some((s) => line.test(s)), line + " is not in\n" + said.join("\n"));
  assert.equal(said.length, 7);
});

test("a check that could not be made is an error, not a clean bill", async () => {
  for (const down of [true, (r: string) => r.startsWith("code"), (r: string) => r.endsWith("allMarkets")]) {
    const chain = contracts(10);
    chain.down = down;
    await assert.rejects(withoutPauses(() => checkSeerContracts(chain.client, 10)), /RPC failed after/);
  }
});
