/** `unwind`, `redeem` and `portfolio` of ordinary markets as they are typed, sending included, each in a process of its own on a made-up chain that keeps books (fake-tree.ts). */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { codeCopy } from "./code-copy.js";
import type { End, Tree } from "./fake-tree.js";
import { inParts } from "./parts.js";

const test = inParts(2);
const copy = codeCopy();
test.after(() => copy.remove());
const KEY = generatePrivateKey(), ME = privateKeyToAddress(KEY), at = (n: number) => "0x" + n.toString(16).padStart(40, "0");

let runs = 0;
async function run(script: "unwind" | "redeem" | "portfolio", n: number, tree: Omit<Tree, "wallet">, ...args: string[]): Promise<{ status: number | null; out: string; err: string; end: End }> {
  const file = path.join(copy.root, "end-" + ++runs), own = script === "portfolio" ? [] : [...(args.includes("--dry-run") ? [] : ["--yes"]), at(n), "--expect-account", ME];
  const r = await copy.start(script, [...own, "--chain", "100", ...args], { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, BOT_MODE: "budget", PRIVATE_KEY: KEY }, "fake-tree.ts");
  return { ...r, end: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { sent: [], has: {} } };
}
/** what was sent, without the permissions, with the sums to six digits */
const moved = (end: End) => end.sent.filter((s) => !s.startsWith("approve")).map((s) => s.replace(/\d+\.\d{7,}/g, (x) => String(Number(Number(x).toFixed(6)))));
/** what the wallet has more than a speck of */
const has = (end: End) => Object.fromEntries(Object.entries(end.has).flatMap(([k, x]) => (x > 1e-6 ? [[k, Number(x.toFixed(6))]] : [])));

/** a root market, one that hangs on its first outcome, and one that hangs on the first outcome of that */
const rain = { n: 1, name: "Does it rain?", outcomes: ["Yes", "No"] }, wet = { n: 2, name: "Who gets wet?", outcomes: ["A", "B"], parent: 1, slot: 0 }, ill = { n: 3, name: "Who falls ill?", outcomes: ["C", "D"], parent: 2, slot: 0 };
const sets = { "3.0": 2, "3.1": 2, "3.2": 2, "2.1": 2, "2.2": 2, "1.1": 2, "1.2": 2 };

test("out of the lowest of three markets and into money with one command; tried first, it sends nothing", async () => {
  const world = { markets: [rain, wet, ill], pools: [], has: { money: 100, ...sets } }, signs = { FAKE_TREE: JSON.stringify({ wallet: ME, ...world }), FAKE_TREE_END: path.join(copy.root, "end-unnamed"), LIQUIDITY_WALLET: ME, BOT_MODE: "budget", PRIVATE_KEY: KEY };
  const [dry, live, kept, unnamed] = await Promise.all([run("unwind", 3, world, "--dry-run"), run("unwind", 3, world), run("unwind", 3, world, "--no-join"), copy.start("unwind", [at(3), "--chain", "100", "--dry-run"], signs, "fake-tree.ts")]);
  assert.deepEqual([dry.status, dry.end.sent, has(dry.end)], [0, [], { money: 100, ...sets }], dry.err);
  assert.match(dry.out, /\nDRY RUN {2}Nothing was sent\. With --yes instead of --dry-run it is\.\n$/);
  assert.ok(unnamed.out.endsWith("\nDRY RUN  Nothing was sent. With --yes --expect-account " + ME + " instead of --dry-run it is.\n"), "without the wallet nothing would be sent, so it is said: " + unnamed.out + unnamed.err);
  assert.equal(live.status, 0, live.err);
  assert.deepEqual([moved(live.end), has(live.end)], [["merge 2 of market 3", "merge 2 of market 2", "merge 2 of market 1"], { money: 102 }]);
  assert.match(live.out, /\nbrought back 2\.0000 sMONEY\n$/);
  assert.deepEqual([moved(kept.end), kept.end.has["2.0"]], [["merge 2 of market 3"], 2]);
  assert.match(kept.out, /^brought back 2\.0000 "A" tokens of "Who gets wet\?"$/m);
});

test("in approve mode no command sells or collects in the own wallet of an agent: nothing is sent, and it is said how it does", async () => {
  const world = { FAKE_TREE: JSON.stringify({ wallet: ME, markets: [rain], pools: [], has: { money: 100, "1.0": 2, "1.1": 2, "1.2": 2 } }), PRIVATE_KEY: KEY };
  copy.write("agents/opus/agent.json", JSON.stringify({ wallet: ME }));
  try {
    const typed = async (mode: string, ...args: string[]) => {
      const file = path.join(copy.root, "end-" + ++runs), r = await copy.start("unwind", [at(1), "--chain", "100", "--expect-account", ME, ...args], { ...world, FAKE_TREE_END: file, BOT_MODE: mode, LIQUIDITY_WALLET: at(0xc1) }, "fake-tree.ts");
      return { ...r, end: (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { sent: [], has: {} }) as End };
    };
    const [asks, unnamed, other] = await Promise.all([typed("approve", "--yes", "--agent", "opus"), typed("approve", "--yes"), typed("budget", "--yes")]), way = "That is Opus's own wallet, and in approve mode no command sells or collects there. So first: npm stop, then npm run setup -- --mode budget, and then this command again. ";
    for (const r of [asks, unnamed]) {
      assert.notEqual(r.status, 0);
      assert.match(r.err, /^WRONG FOLDER OR WALLET\. Nothing was sent\.\r?\n {2}your wallet \(LIQUIDITY_WALLET\): 0x0{38}[cC]1\r?$/m);
      assert.ok(r.err.includes("\n  " + way), r.err);
    }
    assert.match(other.err, /^ {2}the wallet of this folder \(LIQUIDITY_WALLET\): 0x\S+\r?\n.*\r?\n {2}Each agent has a wallet of its own\. To act for one of them, name it: --agent opus \(or fable, astra, sol\)\.\r?$/m);
    assert.deepEqual([asks, unnamed, other].map((r) => r.end.sent), [[], [], []]);
    // in budget mode the same line works
    const budget = await typed("budget", "--yes", "--agent", "opus");
    assert.deepEqual([budget.status, budget.end.has.money], [0, 102], budget.out + budget.err);
  } finally {
    rmSync(path.join(copy.root, "agents"), { recursive: true, force: true });
  }
});

test("the endpoint that is asked first names the token of another market: what the wallet holds there is not sold for this one", async () => {
  const snow = { n: 5, name: "Does it snow?", outcomes: ["Yes", "No"] }, held = { money: 100, "1.0": 5, "5.0": 7 }, at40 = (n: number) => ({ of: [n, 0] as [number, number], price: 0.4 });
  const world = { markets: [rain, snow], pools: [at40(1), at40(5)], has: held }, [wrong, right] = await Promise.all([run("unwind", 1, { ...world, mistakes: [[1, 0], [5, 0]] }), run("unwind", 1, world)]);
  assert.deepEqual([wrong.status, wrong.end.sent, has(wrong.end)], [3, [], held], wrong.err + wrong.out);
  assert.match(wrong.err, /^REFUSED {2}Two endpoints do not say the same about what this market is made of, so one of them is wrong\.$/m);
  assert.deepEqual([right.status, has(right.end)], [0, { money: 102, "5.0": 7 }], right.err);
});

test("--account takes an address however its letters are written, and nothing that is none", async () => {
  const world = { markets: [rain], pools: [], has: { money: 100, "1.0": 2, "1.1": 2, "1.2": 2 } }, typed = ME.replace(/(?<=^0x\d*)[a-f]/i, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  const [odd, none] = await Promise.all([run("unwind", 1, world, "--dry-run", "--account", typed), run("redeem", 1, { ...world, markets: [{ ...rain, final: 0 }] }, "--dry-run", "--account", "mine")]);
  assert.notEqual(typed, ME);
  assert.deepEqual([odd.status, odd.err], [0, ""], "one capital letter wrong is no endpoint that fails");
  assert.match(odd.out, new RegExp("^SIGNER {3}\\w+ {2}" + ME + "$[^]*^PLAN {5}put 2\\.0000 complete sets together", "m"));
  assert.deepEqual([none.status, none.end.sent, none.err.trim()], [2, [], "--account needs the address of a wallet after it, 0x and 40 characters. Nothing was sent."]);
});

test("the portfolio finds what the index knows, and says so when that is old or when there is no answer", async () => {
  const world = { markets: [rain], pools: [{ of: [1, 0] as [number, number], price: 0.5 }], has: { money: 100, "1.0": 3 } }, [fresh, old, silent] = await Promise.all([run("portfolio", 1, { ...world, indexBehind: 3 }), run("portfolio", 1, { ...world, indexBehind: 2000 }), run("portfolio", 1, world)]);
  copy.write("markets.json", JSON.stringify({ markets: [100, 10, 8453].map((chain) => ({ ref: at(9), chain, address: at(9), kind: "market", site: "address", name: "", active: chain === 100, addedAt: "2026-12-24T00:00:00.000Z" })) }));
  const two = { ...world, markets: [rain, { ...rain, n: 9 }] }, [listed, any] = await Promise.all([run("portfolio", 1, two), copy.start("portfolio", [], { FAKE_TREE: JSON.stringify({ wallet: ME, ...two }), FAKE_TREE_END: path.join(copy.root, "end-any"), LIQUIDITY_WALLET: ME, BOT_MODE: "budget", PRIVATE_KEY: KEY }, "fake-tree.ts")]).finally(() => rmSync(path.join(copy.root, "markets.json")));
  for (const r of [fresh, old]) assert.match(r.out, /^MARKET {3}Does it rain\?$[^]*^ALL OF IT CLOSED NOW {3}1\.5 sMONEY /m, r.err);
  assert.doesNotMatch(fresh.out, /NOT COUNTED/);
  assert.match(old.out, /^NOT COUNTED {2}Seer's public index is 2\.8 hours behind\. Tokens that came since then are counted only in the markets of the bot's list\.$/m);
  assert.deepEqual([silent.status, silent.out.trim().split("\n").length], [1, 1], "nothing was looked at, so nothing is said");
  assert.match(silent.err, /^It is not known what the wallet holds: Seer's public index did not answer \(.*\), and the bot's list is empty\. Try again in a few minutes\.\s$/);
  assert.match(listed.out, /^NOT COUNTED {2}Seer's public index did not answer.*, so only the markets on the bot's list were looked at\.$/m);
  for (const r of [listed, any]) assert.match(r.out, /^The wallet holds nothing on Gnosis in the markets of the bot's list\. Whether it holds something in others is not known now\.$/m, r.err);
  assert.doesNotMatch(listed.out, /OTHER NETWORKS/, "somebody has said which one is meant");
  assert.match(any.out, /^OTHER NETWORKS {9}The bot's list has markets on Optimism and Base, too\. To see what the wallet holds there, add --chain 10 or --chain 8453\.$/m);
});

test("the search tells what can be traded from what is over, and what nobody could read is neither", async () => {
  const world = { wallet: ME, listed: true, markets: [rain, { ...wet, n: 4, name: "Who got wet?", payouts: [1, 0, 0] }, { ...ill, name: "Who falls ill in the rain?", parent: 4, slot: 1 }], pools: [{ of: [1, 0], price: 0.5 }, { of: [3, 0], price: 0.4, against: [4, 1] }] };
  const scan = (words: string, w: object) => copy.start("scan", ["--all", words, "--chain", "100"], { FAKE_TREE: JSON.stringify(w) }, "fake-tree.ts");
  const [found, unread, apart] = await Promise.all([scan("rain|wet", world), scan("rain|wet", { ...world, silent: true }), scan("rain ill", world)]);
  assert.deepEqual([found.status, found.err], [0, ""]);
  assert.match(found.out, /^TRADEABLE \(1\) .*\n\n {2}Does it rain\?\n.*\n.*\n {4}prices in sMONEY: "Yes" 0\.5\b/m);
  assert.match(found.out, /^NOT TRADEABLE \(2\)\n {2}"Who got wet\?" .*This market is settled: "A" won.*\n {2}"Who falls ill in the rain\?" .*got nothing there/m);
  assert.deepEqual([unread.status, unread.err], [1, ""], unread.out);
  assert.match(unread.out, /^TRADEABLE \(0\)[^]*^NOT TRADEABLE \(0\)[^]*^COULD NOT READ \(3\) - the RPC failed on these, so they are UNKNOWN, not dead\./m);
  // both words are in a name there, but not one behind the other: that is no word about the topic
  assert.deepEqual([apart.status, apart.err], [0, ""]);
  assert.match(apart.out, /^SCAN {2}\/rain ill\/i {2}on chain 100 {2}- {2}0 markets match\r?\n\r?\nNo market on this chain has exactly that in its name\. One word finds more than several in a row, and "one\|another" finds either\.\r?\n$/);
});

test("what comes out of the pool completes sets above, and what is over there waits and is named", async () => {
  const r = await run("unwind", 2, { markets: [rain, wet], pools: [{ of: [2, 0], price: 0.3, against: [1, 0] }], has: { money: 100, "2.0": 3, "1.1": 1, "1.2": 1 } });
  assert.equal(r.status, 0, r.err);
  assert.deepEqual([moved(r.end), has(r.end)], [["swap 3 2.0 into 1.0", "merge 0.9 of market 1"], { money: 100.9, "1.1": 0.1, "1.2": 0.1 }]);
  assert.match(r.out, /^WAITS {4}0\.1000 "No" and 0\.1000 Invalid in "Does it rain\?"\n {9}That pays when its market is settled, if its outcome does\. Then: npm run redeem -- 0x0+1 --chain 100 --expect-account 0x[0-9a-fA-F]{40}$/m);
});

test("tokens of the market above are counted at their price now, and the plan says so: it does not know who takes so many", async () => {
  const world = { markets: [rain, wet], pools: [{ of: [1, 0] as [number, number], price: 0.5, takes: 0.01 }, { of: [2, 0] as [number, number], price: 0.3, against: [1, 0] as [number, number] }], has: { money: 100, "2.0": 10, "2.1": 4, "2.2": 4 } };
  const [all, some] = await Promise.all([run("unwind", 2, world, "--dry-run"), run("unwind", 2, { ...world, has: { ...world.has, "1.1": 1, "1.2": 1 } }, "--dry-run")]);
  assert.deepEqual([all.status, some.status], [0, 0], all.err + some.err);
  assert.match(all.out, /^ {9}That is worth about 2\.89\d\d sMONEY after fees, all of it in tokens of the market above at their price now\. Selling all of it would bring about 1\.49\d\d\.$/m);
  assert.match(some.out, /^ {9}That is worth about 3\.39\d\d sMONEY after fees, 2\.4000 of it in tokens of the market above at their price now\. Selling all of it would bring about \d\.\d{4}\.$/m);
});

test("nobody puts a price on the tokens of the market above: what completes sets there counts all the same, and the rest is told as unknown", async () => {
  const world = { markets: [rain, wet], pools: [{ of: [2, 0] as [number, number], price: 0.9, against: [1, 0] as [number, number] }] };
  const [some, none] = await Promise.all([run("unwind", 2, { ...world, has: { money: 100, "2.0": 4, "1.1": 3, "1.2": 3 } }), run("unwind", 2, { ...world, has: { money: 100, "2.0": 4 } })]);
  assert.deepEqual([some.status, moved(some.end), has(some.end)], [0, ["swap 4 2.0 into 1.0", "merge 3 of market 1"], { money: 103, "1.0": 0.6 }], some.err);
  assert.match(some.out, /^ {9}That is worth about 2\.99\d\d sMONEY after fees\. Not counted in that: 0\.6000 "Yes" tokens of .+, on which nobody puts a price now\.$/m);
  assert.deepEqual([none.status, moved(none.end), has(none.end)], [0, ["swap 4 2.0 into 1.0"], { money: 100, "1.0": 3.6 }], none.err);
  assert.match(none.out, /^ {9}What that is worth is not known, because nobody puts a price on "Yes" tokens of .+ now\.$/m);
});

test("the market above is settled and this one is not: sold in both its pools, put together and cashed in above, and each sum stands behind its own steps", async () => {
  // both pools take half a token, one pays in tokens of the market above and one in money
  const world: Omit<Tree, "wallet"> = { markets: [{ ...rain, payouts: [1, 0, 0] }, wet], pools: [{ of: [2, 0], price: 0.3, against: [1, 0], takes: 0.5 }, { of: [2, 0], price: 0.3, takes: 0.5 }], has: { money: 100, "2.0": 4, "2.1": 3, "2.2": 3 } }, r = await run("unwind", 2, world);
  assert.equal(r.status, 0, r.err);
  assert.ok(r.end.has.money > 103.29 && r.end.has["2.0"] < 0.001 && !r.end.has["2.1"] && !r.end.has["1.0"], JSON.stringify(r.end));
  assert.match(r.out, /^ROUND 2 {2}sell 0\.\d+ "A" for about 0\.\d+ .+ \(0\.3000 each\)\n {9}That is worth about 0\.1\d+ sMONEY after fees\.\n {9}cash in 3\.\d+ "Yes" of "Does it rain\?": 3\.\d+ sMONEY$/m);
  assert.equal((r.out.match(/cash in 3\.\d+ "Yes"/g) ?? []).length, 3, "in each of the two rounds, and when it is done");
  assert.match(r.out, /^THEN {5}cash in 3\.\d+ "Yes" of "Does it rain\?": 3\.\d+ sMONEY$/m);
  assert.match(r.out, /^brought back 3\.(2999|3000) sMONEY$/m);
});

test("a step that fails is looked at again and made; when it goes on failing, the last words say what was done", async () => {
  const world = { markets: [rain, wet, ill], pools: [], has: { money: 100, ...sets } }, [once, thrice] = await Promise.all([run("unwind", 3, { ...world, wrong: { 5: "reverts" } }), run("unwind", 3, { ...world, wrong: { 5: "reverts", 6: "reverts", 7: "reverts" } })]);
  assert.equal(once.status, 0, once.err);
  assert.deepEqual(has(once.end), { money: 102 }, once.end.sent.join("\n"));
  assert.match(once.out, /reverted\.?\n {2}Looking at the wallet and the market again\.$/m);
  assert.deepEqual([thrice.status, has(thrice.end).money], [1, 100], thrice.end.sent.join("\n"));
  assert.match(thrice.err, /reverted\.?\n\d+ transactions? .+ Run the same command again: it goes on with what the wallet holds then\.\n$/);
});

test("a wallet that cannot pay the network is told so in the plan already, and an older transaction that does not move once and not three times", async () => {
  const world = { markets: [rain], pools: [], has: { money: 100, coin: 0.00001, "1.0": 2, "1.1": 2, "1.2": 2 } }, [dry, poor, stuck] = await Promise.all([run("unwind", 1, world, "--dry-run"), run("unwind", 1, world), run("unwind", 1, { ...world, has: { ...world.has, coin: 1 }, waiting: 1 })]);
  const lack = /^FEES .+\n {9}The wallet has 0\.00001 xDAI, and these 4 transactions need 0\.\d+ in it for the network fee, although less than that is spent\. Send some xDAI to 0x\w{40}\.$/m, checks = (out: string) => out.match(/^CHECK/gm)?.length;
  assert.deepEqual([dry.status, lack.test(dry.out), poor.status, lack.test(poor.out), checks(poor.out)], [0, true, 1, true, 1], dry.out + poor.out);
  assert.match(poor.err, /^\nnot enough XDAI for the network fee of "approve Yes -> Seer Router": the wallet has .+\nNothing was sent\.\n$/);
  assert.deepEqual([stuck.status, checks(stuck.out), stuck.end.sent, /network fee/.test(stuck.out)], [1, 1, [], false], stuck.out);
  assert.match(stuck.err, /^\n1 transaction\(s\) of this wallet are still waiting, .+ npm run unstick -- .+\nNothing was sent\.\n$/);
});

test("buying back needs more money than there is: the sets of one round pay for the next, and the plan says what all of it is worth", async () => {
  const r = await run("unwind", 1, { markets: [rain], pools: [{ of: [1, 0], price: 0.3 }], has: { money: 0.5, "1.1": 10, "1.2": 10 } });
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(has(r.end), { money: 7.5 });
  assert.match(r.out, /^PLAN {5}buy back 1\.\d+ "Yes" .+\n {9}put 1\.\d+ complete sets together: .+\n {9}With what follows it, that is worth about 6\.99\d\d sMONEY after fees\.$/m);
  assert.match(r.out, /^ROUND 3 {2}buy back .+\n.+\n {9}That is worth about 2\.\d+ sMONEY after fees\.$/m);
  // with no money at all, and nothing that somebody buys, the sets that are there bring it
  const none = await run("unwind", 1, { markets: [rain], pools: [{ of: [1, 1], price: 0.02 }], has: { money: 0, "1.0": 10, "1.1": 4, "1.2": 10 } });
  assert.deepEqual([none.status, moved(none.end), has(none.end)], [0, ["merge 4 of market 1", "swap 0.12 money into 6 1.1", "merge 6 of market 1"], { money: 9.88 }], none.err);
});

test("cashed in through two markets; what lost is named and left alone; an answer that nobody has recorded is recorded first", async () => {
  const held = { money: 100, "2.0": 5, "2.1": 3, "1.0": 1, "1.1": 2 };
  const [told, final, open] = await Promise.all([run("redeem", 2, { markets: [{ ...rain, payouts: [1, 0, 0] }, { ...wet, payouts: [0, 1, 0] }], pools: [], has: held }), run("redeem", 2, { markets: [{ ...rain, final: 0 }, { ...wet, final: 1 }], pools: [], has: held }), run("redeem", 2, { markets: [rain, wet], pools: [], has: held })]);
  for (const r of [told, final]) {
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(has(r.end), { money: 104, "2.0": 5, "1.1": 2 });
    assert.match(r.out, /^LOST {5}5\.0000 "A" in "Who gets wet\?": worth nothing\n {9}2\.0000 "No" in "Does it rain\?": worth nothing$/m);
    assert.match(r.out, /\nredeemed 4\.0000 sMONEY\n$/);
  }
  assert.deepEqual(moved(told.end), ["redeem 3 2.1", "redeem 4 1.0"]);
  assert.deepEqual(moved(final.end), ["record the answer of 2", "redeem 3 2.1", "record the answer of 1", "redeem 4 1.0"]);
  assert.deepEqual([open.status, open.end.sent, /\nNothing to redeem yet\.\n$/.test(open.out)], [0, [], true]);
});

test("what the market depends on is decided for good, and nobody has recorded that yet: it counts all the same", async () => {
  // one pool pays in tokens of the market above, which are worth nothing from now on, or 1, although their own pool still says 0.6; the other one in money
  const world = (final: number): Omit<Tree, "wallet"> => ({ markets: [{ ...rain, final }, wet], pools: [{ of: [2, 0], price: 0.3, against: [1, 0] }, { of: [2, 0], price: 0.05 }, { of: [1, 0], price: 0.6 }], has: { money: 100, "2.0": 4, "2.1": 3, "2.2": 3 } });
  const [lost, won] = await Promise.all([run("unwind", 2, world(1)), run("unwind", 2, world(0))]);
  assert.deepEqual([lost.status, moved(lost.end), has(lost.end)], [0, ["swap 4 2.0 into money"], { money: 100.2, "2.1": 3, "2.2": 3 }], lost.out + lost.err);
  assert.match(lost.out, /3\.0000 "B": what this market depends on did not happen, and nobody gives money for it$/m);
  assert.deepEqual([won.status, moved(won.end), has(won.end)], [0, ["swap 1 2.0 into 1.0", "merge 3 of market 2", "record the answer of 1", "redeem 3.3 1.0"], { money: 103.3 }], won.out + won.err);
});

test("nothing of it can go: that is no success, and where it never pays any more that is said", async () => {
  const [now, person, never, nothing, blind, crumbs] = await Promise.all([
    run("unwind", 2, { markets: [rain, wet], pools: [], has: { "2.0": 3 } }),
    run("unwind", 2, { markets: [rain, wet], pools: [], has: { "2.0": 3 } }, "--signer", "metamask", "--dry-run"),
    run("unwind", 2, { markets: [{ ...rain, payouts: [0, 1, 0] }, wet], pools: [], has: { "2.0": 3 } }),
    run("unwind", 2, { markets: [rain, wet], pools: [], has: { money: 100, "1.1": 3 } }),
    run("unwind", 3, { markets: [rain, wet, ill], pools: [], has: { money: 100, ...sets }, blind: true }),
    run("unwind", 1, { markets: [rain], pools: [{ of: [1, 0], price: 0.4 }], has: { money: 100, "1.0": 0.0005, "1.2": 0.0002 } }),
  ]);
  assert.deepEqual([now.status, now.end.sent, now.err.trim()], [3, [], "NO WAY OUT now. What is held pays when the market is settled, if its outcome does. Then: npm run redeem -- " + at(2) + " --chain 100 --expect-account " + ME]);
  // somebody with a browser wallet, where the bot signs with its own keys: the next command needs that word, too
  assert.deepEqual([person.status, person.err.trim().split("Then: ")[1]], [3, "npm run redeem -- " + at(2) + " --chain 100 --signer metamask --expect-account " + ME]);
  assert.deepEqual([never.status, never.end.sent, never.err.trim()], [3, [], "NO WAY OUT. What this market depends on did not happen, so what is held pays nothing any more."]);
  assert.deepEqual([nothing.status, nothing.end.sent, nothing.out.trim().split("\n").at(-1)], [0, [], "Nothing to do: the wallet holds nothing of this market, and nothing above it that goes back into money now."]);
  // what is left after an exit is no failure of the next one
  assert.deepEqual([crumbs.status, crumbs.end.sent, crumbs.out.trim().split("\n").at(-1)], [0, [], "Nothing to do: what the wallet holds of this market would bring less than the fee for it."], crumbs.err);
  assert.match(crumbs.out, /^STAYS {4}0\.0005 "Yes": selling it would cost more than it brings\n {9}0\.0002 Invalid: it has no pool$/m);
  assert.deepEqual([blind.status, blind.end.sent, has(blind.end).money], [1, [], 100], blind.err);
  assert.match(blind.err, /could not be checked/);
});

test("the price is wrong at the endpoint that was asked: a position is not sold for the half of what the check sees for it", async () => {
  const world = { markets: [rain], pools: [{ of: [1, 0] as [number, number], price: 0.4, said: 0.2 }], has: { money: 100, "1.0": 5 } }, [wrong, right] = await Promise.all([run("unwind", 1, world), run("unwind", 1, { ...world, pools: [{ of: [1, 0], price: 0.4 }] })]);
  assert.deepEqual([wrong.end.sent, has(wrong.end)], [[], { money: 100, "1.0": 5 }], wrong.err + wrong.out);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.err, /^REFUSED {2}"sell 5\.00 Yes" is not sent: in the check it brings 100% more than its quote says, so one of the endpoints is wrong or behind\.\nNothing was sent\.$/m);
  assert.deepEqual([right.status, has(right.end)], [0, { money: 102 }], right.err);
});
