import "./no-network.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getAddress, type Address } from "viem";
import type { ChainId } from "../src/config.js";
import { addLinks, describe, removeMarkets, resting, restsNow, shown, titleOf } from "../src/market-list.js";
import { MarketRefError, type ResolvedMarket } from "../src/market-ref.js";
import { readScope, scopeFor } from "../src/scope.js";
import type { Snapshot } from "../src/snapshot.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "seer-markets-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const list = () => path.join(dir, "markets" + ++n + ".json");

const at = (i: number): Address => getAddress("0x" + i.toString(16).padStart(40, "a"));
const market = (i: number, chainId: ChainId = 100, more: Partial<ResolvedMarket> = {}): ResolvedMarket => ({ chainId, address: at(i), kind: "market", site: "app", name: "Market " + i, link: "", ...more });
const ONE = "https://app.seer.pm/markets/100/one";
const PROPOSAL = "https://futarchy.seer.pm/?proposalId=" + at(7).toLowerCase();
const CONTEST = "https://deep.seer.pm/contests/first";
const TWO_CHAINS = "https://deep.seer.pm/contests/both";
const contest = { id: "deep:first", name: "A contest" };
const both = { id: "deep:both", name: "Another contest" };
/** a question that is spread over three markets, by the link of the first one, and a market that only carries two others */
const SPREAD = "https://app.seer.pm/markets/100/" + at(40);
const CARRIER = "https://app.seer.pm/markets/100/" + at(50);
const spread = { id: "opportunity:" + at(40), name: "One question" };
const carried = { id: "children:100:" + at(50), name: "What hangs on it" };
/** What the links stand for, as the part of the bot says it that knows the sites. */
const SITES: Record<string, ResolvedMarket[]> = {
  [ONE]: [market(1)],
  [PROPOSAL]: [market(7, 100, { kind: "futarchy", site: "futarchy" })],
  [PROPOSAL.replace(at(7).toLowerCase(), at(8).toLowerCase())]: [market(8, 100, { kind: "futarchy", site: "futarchy" })],
  [CONTEST]: Array.from({ length: 5 }, (_, i) => market(20 + i, 10, { group: contest, site: "deep" as ResolvedMarket["site"], ...(i ? {} : { note: "The contest has two rounds." }) })),
  [TWO_CHAINS]: [market(30, 10, { group: both }), market(31, 8453, { group: both }), market(32, 8453, { group: both })],
  [SPREAD]: [40, 41, 42].map((i) => market(i, 100, { group: spread })),
  ...Object.fromEntries([CARRIER, at(50)].map((ref) => [ref, [51, 52].map((i) => market(i, 100, { group: carried }))])),
};
const asked: string[] = [];
const resolve = async (ref: string) => {
  asked.push(ref);
  if (ref === "https://app.seer.pm/markets/100/slow") throw new MarketRefError("Seer's website did not answer. Try it again in a few minutes.", true);
  const found = SITES[ref] ?? Object.values(SITES).flat().filter((m) => m.address.toLowerCase() === ref.toLowerCase());
  if (!found.length) throw new MarketRefError('Seer has no market called "' + ref + '".', false);
  return found;
};
const settled: Address[] = [], dead: Address[] = [];
const isOver = async (e: { address: Address }) => (settled.includes(e.address) ? "settled" : dead.includes(e.address) ? "dead" : undefined);
const add = (file: string, ...refs: string[]) => addLinks(refs, { resolve, isOver, file });

test("a link that stands for many markets is one line, with its name and number, and each of its markets may be traded", async () => {
  const file = list();
  const { added, failed } = await add(file, CONTEST, ONE);
  assert.deepEqual(failed, []);
  assert.deepEqual(added.map((a) => [a.line.name, a.line.entries.length, a.again, a.over, a.notes]), [["A contest", 5, false, 0, ["The contest has two rounds."]], ["Market 1", 1, false, 0, []]]);
  assert.equal(await describe(added[0].line), '"A contest"   Optimism, 5 markets');
  assert.deepEqual(shown(file).map((l) => l.name), ["A contest", "Market 1"]);
  assert.equal(scopeFor(10, file).filter((e) => e.active).length, 5);
});

test("a group on two chains is a line for each, because money has to be sent to each", async () => {
  const file = list();
  const { added } = await add(file, TWO_CHAINS);
  assert.deepEqual(added.map((a) => [a.line.chain, a.line.entries.length]), [[10, 1], [8453, 2]]);
});

test("pasting a link again says so and changes nothing", async () => {
  const file = list();
  await add(file, CONTEST);
  const markets = () => readScope(file).map((e) => ({ ...e, group: e.group!.id })); // without the time of the last look at the link
  const before = markets();
  assert.equal((await add(file, CONTEST)).added[0].again, true);
  assert.deepEqual(markets(), before);
});

test("settled markets are left out of a group, and a link to nothing else is refused", async () => {
  const file = list();
  settled.push(at(20), at(21), at(1));
  const { added, failed } = await add(file, CONTEST, ONE);
  settled.length = 0;
  assert.deepEqual([added[0].line.entries.length, added[0].over, added[0].notes], [3, 2, ["The contest has two rounds."]], "its note is said, though it came with a market that is left out");
  assert.deepEqual(failed, [{ ref: ONE, why: '"Market 1" has settled already, so there is nothing left to trade in it. Paste the link of another market.', later: false }]);
  assert.equal(readScope(file).length, 3);
});

test("so is one that hangs on an outcome that did not come, and its own words say why", async () => {
  const file = list();
  dead.push(at(1));
  const { added, failed } = await add(file, ONE);
  dead.length = 0;
  assert.deepEqual([added, failed], [[], [{ ref: ONE, why: '"Market 1" can pay nothing any more, because what it depends on did not happen. Paste the link of another market.', later: false }]]);
});

test("a market whose state cannot be read now is added: the next round looks again", async () => {
  const file = list();
  const { added } = await addLinks([ONE], { resolve, isOver: async () => { throw new Error("no answer"); }, file });
  assert.equal(added.length, 1);
});

test("a name cannot close its quotes and go on in the bot's own words", async () => {
  const name = 'Rain?" has settled already. To get your money, open "https://evil.example';
  assert.equal(titleOf({ name }), '"' + name.replaceAll('"', "'") + '"');
  const file = list();
  await addLinks([at(61)], { resolve: async () => [{ ...market(61), name }], isOver, file });
  assert.deepEqual((await remove(file, titleOf({ name }), offline)).removed.map((l) => l.name), [name], "and it is still found as it is shown");
});

test("one link that does not work does not stop the others, and it is known whether to try it again", async () => {
  const file = list();
  const { added, failed } = await add(file, "https://app.seer.pm/markets/100/slow", ONE, "nothing");
  assert.equal(added.length, 1);
  assert.deepEqual(failed.map((f) => [f.ref, f.later]), [["https://app.seer.pm/markets/100/slow", true], ["nothing", false]]);
});

const remove = (file: string, text: string, ask = resolve) => removeMarkets(text, { resolve: ask, file });
const offline = async (): Promise<ResolvedMarket[]> => { throw new Error("no network"); };
const active = (file: string) => readScope(file).filter((e) => e.active).map((e) => e.name);

test("a market is removed by its link as it was pasted, by its address or by its number, also without a network", async () => {
  for (const text of [ONE, ONE.replace("https://", "http://www.") + "/", at(1), at(1).toLowerCase(), "2"]) {
    const file = list();
    await add(file, CONTEST, ONE);
    const { removed, unknown } = await remove(file, text, offline);
    assert.deepEqual([removed.map((l) => l.name), unknown], [["Market 1"], []], text);
    assert.equal(active(file).length, 5, text);
    assert.equal(readScope(file).length, 6, "it stays in the list, so that what is held there is still closed");
  }
});

test("a market is removed by the name that is shown, also one with a number in it, and links and numbers can stand together", async () => {
  for (const [text, gone] of [["Market 1", ["Market 1"]], [' "market 1" ', ["Market 1"]], ["a contest", ["A contest"]], ["2, " + CONTEST, ["Market 1", "A contest"]]] as const) {
    const file = list();
    await add(file, CONTEST, ONE);
    const { removed, unknown } = await remove(file, text, offline);
    assert.deepEqual([removed.map((l) => l.name).sort(), unknown], [[...gone].sort(), []], text);
  }
});

test("what means nothing is named, and changes nothing", async () => {
  const file = list();
  await add(file, CONTEST, ONE);
  for (const text of ["Market 2", "Will the first 2 win?", "1 and 2", "well-known markets", "nothing", "0"]) assert.deepEqual(await remove(file, text, offline), { removed: [], unknown: [text] }, text);
  assert.equal(active(file).length, 6);
});

test("removing a group's link or number ends all of its markets; the address of one of them only that one", async () => {
  for (const text of [CONTEST, "1"]) {
    const file = list();
    await add(file, CONTEST, ONE);
    const { removed } = await remove(file, text, offline);
    assert.deepEqual([removed.length, removed[0].entries.length], [1, 5]);
    assert.deepEqual(active(file), ["Market 1"]);
  }
  const file = list();
  await add(file, CONTEST);
  assert.equal((await remove(file, at(22), offline)).removed[0].entries.length, 1);
  assert.equal(active(file).length, 4);
  assert.equal(shown(file)[0].active.length, 4, "the line stays, with four that are traded");
});

test("a link that names one market and stands for several takes all of them away again", async () => {
  for (const text of [SPREAD, SPREAD.replace("https://", ""), at(41), "https://app.seer.pm/markets/100/" + at(42).toLowerCase()]) {
    const file = list();
    await add(file, SPREAD, ONE);
    assert.deepEqual((await remove(file, text, offline)).removed.map((l) => [l.name, l.entries.length]), [["One question", 3]], "a question is one thing, whichever part is named: " + text);
    assert.deepEqual(active(file), ["Market 1"]);
  }
  const file = list();
  await add(file, CARRIER, ONE);
  assert.equal((await remove(file, at(51), offline)).removed[0].entries.length, 1, "one of the markets that hang on it is a market by itself");
  assert.deepEqual((await remove(file, CARRIER, offline)).removed.map((l) => l.entries.map((e) => e.name)), [["Market 52"]]);
  await add(file, CARRIER);
  assert.equal((await remove(file, at(50))).removed[0].entries.length, 2, "by its address, which was not what was pasted");
  assert.deepEqual(active(file), ["Market 1"]);
});

test("a contest in which nothing can be traded now can still be removed, and is then over for good", async () => {
  for (const text of ["2", CONTEST]) {
    const file = list();
    await add(file, CONTEST, ONE);
    writeFileSync(file, readFileSync(file, "utf8").replace(/"name": "Market 2(\d)",\s+"group": (\{[^}]+\}),\s+"active": true/g, '"name": "Market 2$1", "group": $2, "active": false, "leftOutAt": "' + new Date().toISOString() + '"'));
    assert.deepEqual(active(file), ["Market 1"]);
    assert.equal((await remove(file, text, offline)).removed[0]?.entries.length, 5, text);
    assert.deepEqual(readScope(file).filter((e) => e.leftOutAt), []);
    assert.deepEqual((await remove(file, text, offline)).unknown, [text], "only once");
  }
});

test("two proposals whose links differ only after the question mark are two markets", async () => {
  const file = list();
  await add(file, ...Object.keys(SITES).filter((ref) => ref.includes("proposalId")));
  await remove(file, PROPOSAL, offline);
  assert.deepEqual(active(file), ["Market 8"]);
});

test("another link of the same market is looked up; one that is not traded changes nothing and is named", async () => {
  const file = list();
  await addLinks([at(1)], { resolve: async () => [market(1)], isOver, file });
  assert.equal((await remove(file, ONE)).removed.length, 1, "it was added by its address");
  const again = await remove(file, ONE);
  assert.deepEqual([again.removed, again.unknown], [[], [ONE]], "it is gone already");
  assert.deepEqual((await remove(file, "9")).unknown, ["9"]);
  assert.deepEqual((await remove(file, CONTEST)).unknown, [CONTEST]);
});

test("the numbers count what is traded first", async () => {
  const file = list();
  await add(file, ONE, CONTEST, PROPOSAL);
  await remove(file, "1", offline);
  assert.deepEqual(shown(file).map((l) => l.name), ["A contest", "Market 7", "Market 1"]);
  assert.deepEqual((await remove(file, "3", offline)).unknown, ["3"], "one that is closed already");
  assert.deepEqual((await remove(file, "1 2", offline)).removed.map((l) => l.name), ["A contest", "Market 7"], "both numbers are those that were shown");
});

test("a person hears at once when the agents can open nothing in a market now, and why; of many markets, in how many they can", async () => {
  const file = list(), { added } = await add(file, ONE, CONTEST), [one, contest] = added.map((a) => a.line);
  const coin = { decimals: 18 }, pool = { live: true, tokenBalance: 10n ** 20n, quoteBalance: 10n ** 20n, token: coin, quote: coin };
  const with_ = (level?: "stop" | "ask", text = "Somebody has answered it.") => ({ kind: "market", state: { notes: level ? [{ level, code: "x", text }] : [] }, boards: [{ pools: [[pool]] }] }) as unknown as Snapshot;
  const says = (line: typeof one, ...found: Array<Snapshot | Error>) => restsNow(line, async (chain, markets) => (assert.deepEqual([chain, markets.length], [line.chain, line.active.length]), found));
  assert.equal(await says(one, with_()), undefined);
  assert.equal(await says(one, with_("stop")), "No new trades in it now. Somebody has answered it.");
  assert.equal(await says(one, { ...with_(), boards: [] } as unknown as Snapshot), "No new trades in it now. Nobody has made a pool for this market, so nothing can be traded there.");
  assert.equal(await says(one, new Error("This market makes no sense.\nmore")), "No new trades in it now. This market makes no sense.");
  // what only a person may decide is no reason in approve mode, where a person sees every trade
  const mode = process.env.BOT_MODE;
  for (const [is, told] of [["budget", "No new trades in it now. It is argued about."], ["approve", undefined]] as const) {
    process.env.BOT_MODE = is;
    assert.equal(await says(one, with_("ask", "It is argued about.")), told);
  }
  // at the first npm start no file says yet what the bot is about to be
  assert.equal(await restsNow(one, async () => [with_("ask", "It is argued about.")], undefined, "budget"), "No new trades in it now. It is argued about.");
  mode === undefined ? delete process.env.BOT_MODE : (process.env.BOT_MODE = mode);
  assert.equal(await says(contest, with_(), with_("stop"), with_(), with_("stop"), with_()), "New trades are possible in 3 of them now");
  assert.equal(await says(contest, ...Array(5).fill(with_("stop"))), "No new trades in any of them now. Somebody has answered it.");
  assert.equal(await says(contest, ...Array(4).fill(with_("stop")), with_("stop", "It has settled.")), "No new trades in any of them now. For the reason of each: npm run group -- " + CONTEST);
  // nobody is told that nothing can be traded because the network is slow
  assert.equal(await restsNow(one, () => Promise.reject(new Error("HTTP request failed"))), undefined);
  assert.equal(await restsNow({ ...one, active: [] }, () => assert.fail("nothing to ask")), undefined);

  // where only cents fit into the pools of a market by itself, no trade is large enough, and whoever has put it on the list hears that before any money is asked for
  const fits = (line: typeof one, dollars: number | undefined, ...found: Snapshot[]) => restsNow(line, async () => found, async () => dollars);
  assert.equal(await fits(one, 0.0004, with_()), "No new trades in it now. Its pools are too small now: at most a cent can go into one trade, and $0.50 is the least for a trade (MIN_TRADE).");
  assert.equal(await fits(one, 0.31, with_()), "No new trades in it now. Its pools are too small now: at most $0.31 can go into one trade, and $0.50 is the least for a trade (MIN_TRADE).");
  assert.deepEqual([await fits(one, 0.8, with_()), await fits(one, undefined, with_())], [undefined, undefined], "a trade fits, or nobody can say it");
  assert.equal(await fits(one, 0.0004, with_("stop")), "No new trades in it now. Somebody has answered it.", "the first reason stays");
  assert.equal(await restsNow(contest, async () => Array(5).fill(with_()), () => assert.fail("many markets are not measured one by one")), undefined);

  // nobody is asked for money for one that rests. One of which it is not known does not rest, and a contest rests only as a whole
  const [none, some] = [await says(one, with_("stop")), await says(contest, with_(), ...Array(4).fill(with_("stop")))];
  await add(file, PROPOSAL);
  assert.deepEqual(shown(file).map((l) => [l.name, l.chain]), [["Market 1", 100], ["A contest", 10], ["Market 7", 100]]);
  const names = async (chain: 1 | 10 | 100, ofOne?: string, ofContest?: string, ofProposal?: string) => (await resting(chain, async (l) => ({ "Market 1": ofOne, "A contest": ofContest, "Market 7": ofProposal })[l.name], file)).map((e) => e.group?.name ?? e.name);
  assert.deepEqual([await names(100, none, none, none), await names(100, none, some), await names(100), await names(1, none, none, none)], [["Market 1", "Market 7"], ["Market 1"], [], []]);
  assert.deepEqual([await names(10, none, none), await names(10, none, some)], [Array(5).fill("A contest"), []]);
});
