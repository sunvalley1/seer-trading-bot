/**
 * The resolver against Seer's website and the four chains, reading only. No market is named here: the ones looked at are
 * whatever Seer's list and the proposal factories hold when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isAddressEqual, parseAbi, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, FUTARCHY, type ChainId } from "../../src/config.js";
import { MarketRefError, resolveMarket, type ResolvedMarket } from "../../src/market-ref.js";

interface Listed {
  id: Address;
  chainId: number;
  url: string;
  type?: string;
}
/** Seer's whole list. Its pages lose a market or two at their borders and repeat others, so it is read again with other borders until it is complete. */
async function everyMarket(): Promise<Listed[]> {
  const got = new Map<string, Listed>();
  for (const limit of [1000, 900, 800, 700]) {
    let count = 1;
    for (let n = 0; n * limit < count; n++) {
      const r = await fetch("https://app.seer.pm/.netlify/functions/markets-search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page: n + 1, limit, orderBy: "creationDate" }), signal: AbortSignal.timeout(90_000) });
      assert.ok(r.ok, "markets-search answered HTTP " + r.status);
      const page = (await r.json()) as { markets: Listed[]; count: number };
      count = page.count;
      for (const m of page.markets) got.set(m.chainId + ":" + m.id.toLowerCase(), m);
    }
    if (got.size >= count) return [...got.values()];
  }
  assert.fail("Seer's list is not complete: " + got.size + " markets");
}
const all = await everyMarket();
const ordinary = all.filter((m) => m.type !== "Futarchy");
const chainsOf = new Map<string, Listed[]>();
for (const m of ordinary) chainsOf.set(m.id.toLowerCase(), [...(chainsOf.get(m.id.toLowerCase()) ?? []), m]);
console.log(all.length + " markets on Seer's list, " + (all.length - ordinary.length) + " of them proposals; " + [...chainsOf.values()].filter((x) => x.length > 1).length + " addresses are a market on two chains");

const show = (what: string, m: ResolvedMarket) => console.log("  " + what.padEnd(34) + " -> " + CHAIN_SHORT[m.chainId].padEnd(9) + m.address + "  " + m.kind.padEnd(9) + m.name.slice(0, 60) + (m.note ? "\n      note: " + m.note : ""));
const refused = async (ref: string, text: RegExp, chain?: ChainId) => {
  const e = await resolveMarket(ref, { chain }).then((m) => assert.fail(ref + " became a market on " + m.chainId), (e: unknown) => e as MarketRefError);
  assert.ok(e instanceof MarketRefError, String(e));
  assert.match(e.message, text);
  console.log("  refused: " + e.message);
};
/** both by name, so that a person sees which one they mean */
const TWO = /is one market on \w+ \(".+"\) and another on \w+ \(".+"\)\. Paste the link/;
const link = (m: Listed, id = m.id as string) => "https://app.seer.pm/markets/" + m.chainId + "/" + id;

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  test("the newest ordinary market on " + CHAIN_SHORT[chain] + ": by its link, by its name and by its address", { timeout: 180_000 }, async () => {
    const m = ordinary.find((x) => Number(x.chainId) === chain && x.url);
    assert.ok(m, "Seer lists none");
    const check = async (what: string, ref: string, named?: ChainId) => {
      const r = await resolveMarket(ref, { chain: named });
      show(what, r);
      assert.deepEqual([r.chainId, r.kind], [chain, "market"], ref);
      assert.ok(isAddressEqual(r.address, m.id), ref);
      assert.ok(r.name && r.name !== "(no name)", ref);
    };
    await check("link with the address", link(m));
    await check("link with the name", link(m, m.url) + "/?from=test");
    await check("name", m.url);
    // every address of a market on Base is another market on Optimism, so there the address is not enough
    if (chainsOf.get(m.id.toLowerCase())!.length === 1) return await check("address", m.id);
    await refused(m.id, TWO);
    await check("address and --chain", m.id, chain);
  });
}

test("an address that is a market on two chains", { timeout: 180_000 }, async () => {
  const pair = [...chainsOf.values()].find((x) => x.length === 2);
  assert.ok(pair, "Seer lists none");
  await refused(pair[0].id, TWO);
  const got = await Promise.all(pair.map((m) => resolveMarket(link(m))));
  got.forEach((r) => show("its link on " + CHAIN_SHORT[r.chainId], r));
  assert.deepEqual(got.map((r) => r.chainId), pair.map((m) => Number(m.chainId)));
  assert.ok(isAddressEqual(got[0].address, got[1].address));
  assert.notEqual(got[0].name, got[1].name);
  await refused(link(pair[0]), /Leave out --chain/, got[1].chainId);
  // asked for the name on the other chain, the site answers with the other market
  for (const [i, m] of pair.entries()) {
    const r = await resolveMarket(m.url);
    show("its name", r);
    assert.equal(r.chainId, Number(m.chainId));
    await refused(link(m, m.url).replace("/" + m.chainId + "/", "/" + got[1 - i].chainId + "/"), /Seer has no market called .* It has one on/);
  }
});

test("the newest proposal of every futarchy factory, which is on no other chain", { timeout: 300_000 }, async () => {
  for (const [chain, families] of Object.entries(FUTARCHY)) {
    for (const [family, { factory }] of Object.entries(families)) {
      const proposals = await getPublicClient(Number(chain) as ChainId).readContract({ address: factory, abi: parseAbi(["function allMarkets() view returns (address[])"]), functionName: "allMarkets" });
      const newest = proposals.at(-1);
      if (!newest) {
        console.log("  no " + family + " proposal on " + CHAIN_SHORT[Number(chain) as ChainId]);
        continue;
      }
      const r = await resolveMarket("https://futarchy.seer.pm/market?proposalId=" + newest).catch((e: MarketRefError) => e);
      if (r instanceof Error) {
        // Ethereum's and Base's two-outcome factories share an address, so one proposal address can be on both
        assert.match(r.message, /is one proposal on \w+ \(".+"\) and another on \w+ \(".+"\)/);
        console.log("  refused: " + r.message);
      } else {
        show(family + " proposal, by its link", r);
        assert.deepEqual([r.chainId, r.kind], [Number(chain), "futarchy"]);
      }
      const named = await resolveMarket(newest, { chain: Number(chain) as ChainId });
      assert.deepEqual([named.chainId, named.kind], [Number(chain), "futarchy"], "by its address");
    }
  }
});

test("Riskline's page", { timeout: 120_000 }, async () => {
  const r = await resolveMarket("https://risk.seer.pm");
  show("https://risk.seer.pm", r);
  assert.deepEqual([r.kind, r.site, r.follow], ["market", "riskline", true]);
  const html = await (await fetch("https://risk.seer.pm/predict", { signal: AbortSignal.timeout(30_000) })).text();
  assert.ok(html.toLowerCase().includes(r.link.toLowerCase()), "the page's own link to the market is another one");
});

test("an address with nothing at it", { timeout: 120_000 }, async () => {
  await refused("0x00000000000000000000000000000000000000aa", /There is no market at/);
});
