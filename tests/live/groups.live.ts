/**
 * Links that stand for several markets, against Seer's sites and the chains, reading only. Only the table of contests names
 * markets; the questions that are spread over several markets and the sessions are whatever Seer's list holds when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isAddressEqual, parseAbi, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, type ChainId } from "../../src/config.js";
import { CONTESTS } from "../../src/contests.js";
import { MarketRefError, resolveMarket, resolveMarkets, type ResolvedMarket } from "../../src/market-ref.js";
import { readMany } from "../../src/many.js";
import { searchSeerMarkets, type SeerMarket } from "../../src/seer-api.js";
import { readSnapshots } from "../../src/snapshot.js";

const abi = parseAbi(["function parentMarket() view returns (address)", "struct Session { address deployer; address parentMarket; address[] childMarkets; uint64 openedAt; uint64 completedAt; uint256 expectedChildCount; string metadataUri; }", "function sessionCount() view returns (uint256)", "function getSession(uint256) view returns (Session)"]);
const FORESIGHT = "0xa5CC8a7372a771d24B1Bd55a160E20D94Cba0140";
const none = "0x0000000000000000000000000000000000000000";
const timed = async (ref: string) => {
  const t = Date.now();
  const all = await resolveMarkets(ref).catch((e: unknown) => e as MarketRefError);
  if (all instanceof Error) assert.ok(all instanceof MarketRefError && !all.later, String(all) + " " + String(all.cause));
  console.log("  " + ref + "  " + (Date.now() - t) + " ms: " + (all instanceof Error ? "refused: " + all.message : all.length + (all.length === 1 ? " market" : " markets") + (all[0].group ? " [" + all[0].group.id + "]" : "") + (all[0].note ? "\n      note: " + all[0].note : "")));
  return all;
};
/** Nothing that cannot be traded is in a group. */
async function open(all: ResolvedMarket[]) {
  const read = await readSnapshots(getPublicClient(all[0].chainId), all[0].chainId, all.map((m) => m.address));
  assert.deepEqual(read.flatMap((s) => (s instanceof Error ? s.message : s.state.stop ? s.market : [])), []);
}

for (const c of CONTESTS)
  test("the contest " + c.id, { timeout: 180_000 }, async () => {
    const all = await timed("https://deep.seer.pm/contests/" + c.id);
    if (all instanceof Error) return assert.notEqual(c.state, "open", "nothing in an open contest can be traded");
    assert.equal(c.state, "open");
    await open(all);
    // the page the contest's own site makes of it; what is not in the group has to have been left out aloud
    const url = c.list ?? "https://deep.seer.pm/.netlify/functions/get-originality-r3-v3-markets-data";
    const site = (await (await fetch(url, { signal: AbortSignal.timeout(60_000) })).json()) as { markets: Array<{ id: Address }> };
    const left = site.markets.filter((m) => !all.some((x) => isAddressEqual(x.address, m.id)));
    assert.deepEqual(all.filter((x) => !site.markets.some((m) => isAddressEqual(x.address, m.id))), [], "markets the site does not have");
    assert.equal(left.length, Number(/(\d+) of its \d+ markets/.exec(all[0].note ?? "")?.[1] ?? 0), "left out without a word");
    // the root of a contest, by its own link, means the contest too; for a command it is that market
    if (!c.root) return;
    const root = "https://app.seer.pm/markets/10/" + c.root;
    assert.deepEqual(((await timed(root)) as ResolvedMarket[]).map((m) => m.address), all.map((m) => m.address));
    assert.ok(isAddressEqual((await resolveMarket(root)).address, c.root));
  });

const gnosis = await searchSeerMarkets(/^/, { chainId: 100 });
const byId = new Map(gnosis.map((m) => [m.id.toLowerCase(), m]));
const above = (m: SeerMarket) => byId.get(m.parentMarket?.id.toLowerCase() ?? none);

test("every part of a question that is spread over several markets means the whole question", { timeout: 400_000 }, async () => {
  const deepest = gnosis.filter((m) => above(m)?.marketName === m.marketName && !gnosis.some((x) => above(x) === m) && !m.payoutReported);
  assert.ok(deepest.length, "Seer has no such question now");
  for (const m of deepest) {
    const parts: SeerMarket[] = [m];
    while (above(parts[0])?.marketName === m.marketName) parts.unshift(above(parts[0])!);
    const got = await Promise.all(parts.map((p, i) => timed((i % 2 ? "https://app.seer.pm/markets/100/" : "https://opportunity.seer.pm/markets/100/") + p.id + "?outcome=" + (60 + i))));
    const first = got[0];
    if (first instanceof Error || !first[0].group) continue; // nobody trades it any more; the text says so
    await open(first);
    assert.match(first[0].note!, new RegExp("spread over " + parts.length + " markets"));
    assert.deepEqual(first.map((x) => x.address.toLowerCase()), parts.map((p) => p.id.toLowerCase()).filter((id) => first.some((x) => x.address.toLowerCase() === id)), "the first part first");
    for (const other of got.slice(1)) assert.deepEqual((other as ResolvedMarket[]).map((x) => [x.address, x.group]), first.map((x) => [x.address, x.group]));
    if (first.length > 1) await assert.rejects(resolveMarket("https://opportunity.seer.pm/markets/100/" + m.id), /stands for \d+ markets/);
  }
});

test("the newest sessions of Foresight, and other markets that carry the ones people trade", { timeout: 500_000 }, async () => {
  const count = await getPublicClient(100).readContract({ address: FORESIGHT, abi, functionName: "sessionCount" });
  const made = (await readMany<{ parentMarket: Address; childMarkets: readonly Address[] }>(getPublicClient(100), Array.from({ length: Number(count) }, (_, i) => ({ address: FORESIGHT, abi, functionName: "getSession", args: [BigInt(i)] })), "Foresight's sessions")).map((s) => s!);
  const sessions = [...new Set(gnosis.filter((m) => above(m) && !above(m)!.payoutReported && above(m)!.marketName !== m.marketName).sort((a, b) => Number(b.blockTimestamp) - Number(a.blockTimestamp)).map((m) => above(m)!))].slice(0, 14);
  assert.ok(sessions.length, "Seer has none now");
  let groups = 0, real = 0;
  for (const s of sessions) {
    const session = made.find((x) => isAddressEqual(x.parentMarket, s.id));
    const all = await timed("https://foresight.kleros.io/market/" + s.id);
    if (all instanceof Error) continue;
    groups++;
    await open(all);
    assert.equal(all[0].group?.id.toLowerCase(), (session ? "foresight:" : "children:100:") + s.id.toLowerCase());
    if (session) {
      // the name is the one its own page has, and a market is in it only by the contract's word
      const page = await (await fetch("https://foresight.kleros.io/market/" + s.id, { signal: AbortSignal.timeout(60_000) })).text();
      const title = /<title>([^<]*) \| Foresight<\/title>/.exec(page)?.[1].replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
      assert.equal(all[0].group?.name, title, s.id);
      assert.deepEqual(all.filter((m) => !session.childMarkets.some((c) => isAddressEqual(c, m.address))), []);
      real++;
    }
    const on = await readMany<Address>(getPublicClient(100), all.map((m) => ({ address: m.address, abi, functionName: "parentMarket" })), "what they hang on");
    for (const [i, m] of all.entries()) {
      // directly, or one level further down when nobody trades what hangs on it directly
      assert.ok(isAddressEqual(on[i]!, s.id) || isAddressEqual(above(byId.get(on[i]!.toLowerCase())!)!.id, s.id), m.address + " hangs on something else");
      assert.equal(byId.get(m.address.toLowerCase())?.creator, s.creator);
    }
    const app = await timed("https://app.seer.pm/markets/100/" + s.id);
    assert.ok(!(app instanceof Error));
    if (app[0].group) assert.deepEqual(app.map((m) => [m.address, m.group]), all.map((m) => [m.address, m.group]), "both links are the same group");
    else assert.ok(isAddressEqual(app[0].address, s.id), "a market that is traded itself stands for itself");
  }
  assert.ok(groups && real, "nobody trades any of them on " + CHAIN_SHORT[100 as ChainId]);
});
