/**
 * The state check against what Seer's website says of the same markets, reading only. No market is named: they are the newest
 * ones of every chain, those that hang on another one, and those with a live answer when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "../../src/config.js";
import type { StateCode } from "../../src/market-state.js";
import { searchSeerMarkets, type SeerMarket } from "../../src/seer-api.js";
import { readSnapshots } from "../../src/snapshot.js";

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[])
  test("states on " + CHAIN_SHORT[chain] + " agree with Seer's site", { timeout: 240_000 }, async () => {
    const client = getPublicClient(chain);
    const all = (await searchSeerMarkets(/^/, { chainId: chain })).sort((a, b) => Number(b.blockTimestamp) - Number(a.blockTimestamp));
    const hangs = (m: SeerMarket) => !/^0x0*$/.test(m.parentMarket?.id ?? "0x");
    const now = Date.now() / 1000, answered = (m: SeerMarket) => !m.payoutReported && m.questions.some((q) => Number(q.finalize_ts) > 0 && (q.is_pending_arbitration || Number(q.finalize_ts) > now - 86_400));
    const some = [...new Map([...all.slice(0, 98), ...all.filter(answered).slice(0, 30), ...all.filter(hangs).slice(0, 40), ...all.filter(hangs).slice(-40)].map((m) => [m.id, m])).values()];
    const first = await (async () => {
      const t = Date.now();
      await readSnapshots(client, chain, [some[0].id]);
      return Date.now() - t;
    })();
    let t = Date.now();
    await readSnapshots(client, chain, [some[1].id]);
    const again = Date.now() - t;
    t = Date.now();
    await readSnapshots(client, chain, some.slice(0, 98).map((m) => m.id));
    const many = Date.now() - t;
    const got = await readSnapshots(client, chain, some.map((m) => m.id)), answers: string[] = [];
    const count = new Map<StateCode, number>();
    const differ: string[] = [];
    some.forEach((m, i) => {
      const read = got[i];
      if (read instanceof Error) return void (m.payoutReported || differ.push(m.id + " cannot be judged? " + read.message));
      const s = read.state, has = (c: StateCode) => s.notes.some((n) => n.code === c);
      for (const n of s.notes) count.set(n.code, (count.get(n.code) ?? 0) + 1);
      if (has("answered")) answers.push(s.oracle);
      if (has("settled") !== m.payoutReported) differ.push(m.id + " settled: " + has("settled") + ", the site says " + m.payoutReported);
      const parent = m.parentMarket as unknown as { payoutReported?: boolean; payoutNumerators?: string[] } | undefined;
      const lost = hangs(m) && Boolean(parent?.payoutReported) && parent!.payoutNumerators?.[Number(m.parentOutcome)] === "0";
      if (!m.payoutReported && lost && !has("dead")) differ.push(m.id + " hangs on an outcome that lost, and is not called dead");
      if (!m.payoutReported && has("disputed") !== m.questions.some((q) => q.is_pending_arbitration)) differ.push(m.id + " in dispute: " + has("disputed"));
    });
    console.log("  " + CHAIN_SHORT[chain] + ": one market " + first + " ms the first time, " + again + " ms after that; " + Math.min(98, some.length) + " markets " + many + " ms; " + some.length + " compared: " + [...count].map(([c, n]) => c + " " + n).join(", "));
    console.log("    e.g. " + (answers[0] ?? "no answer stands anywhere"));
    // the site can be a minute behind the chain
    assert.ok(differ.length <= 1, differ.join("\n"));
    assert.ok(many < 20_000);
  });

test("a contract that is no market gets its reason in place of a state", { timeout: 60_000 }, async () => {
  const [s] = await readSnapshots(getPublicClient(100), 100, ["0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d" as Address]);
  assert.match(s instanceof Error ? s.message : "a snapshot", /^None of Seer's factories on Gnosis made /);
});
