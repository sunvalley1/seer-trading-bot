import "./no-network.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getAddress, type Address } from "viem";
import type { ChainId } from "../src/config.js";
import { MarketRefError, type ResolvedMarket } from "../src/market-ref.js";
import { activeChains, addToScope, comesBack, freshenScope, groupsDue, importOldLists, inScope, readScope, refreshFollowed, refreshGroups, retireFromScope, scopeFor, scopeLines } from "../src/scope.js";
import { atOnce } from "./at-once.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "seer-scope-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** a list of its own for each test */
const list = () => path.join(dir, "markets" + ++n + ".json");

const at = (byte: string) => getAddress("0x" + byte.repeat(20));
const [A, B, C] = [at("a1"), at("b2"), at("c3")];
const found = (address: Address, chainId: ChainId = 100, more: Partial<ResolvedMarket> = {}): ResolvedMarket => ({ chainId, address, kind: "market", site: "app", name: "Market " + address.slice(2, 4).toLowerCase() + " on " + chainId, link: "<link>", ...more });
const link = (address: Address, chain = 100) => "https://app.seer.pm/markets/" + chain + "/" + address;

test("the list starts empty, and an added market is in it, complete and active", () => {
  const file = list();
  assert.deepEqual(readScope(file), []);
  assert.equal(existsSync(file), false, "reading makes no file");
  const before = Date.now();
  const [e] = addToScope([found(A)], link(A), file);
  assert.deepEqual({ ...e, addedAt: "" }, { ref: link(A), chain: 100, address: A, kind: "market", site: "app", name: "Market a1 on 100", active: true, addedAt: "" });
  assert.ok(Date.parse(e.addedAt) >= before - 1000);
  assert.deepEqual(readScope(file), [e]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8"))), ["markets"]);
  assert.deepEqual(readdirSync(dir).filter((f) => !/^markets\d+\.json$/.test(f)), [], "no half-written copy and no lock is left");
});

test("programs that change the list at the same moment lose none of each other's changes", async () => {
  const file = list();
  const market = (i: number) => found(getAddress("0x" + String(i).padStart(40, "0")));
  addToScope(Array.from({ length: 20 }, (_, i) => market(i)), "<link>", file);
  // two add markets while two take out some that were there
  await atOnce(4, "scope", `
    for (let i = 0; i < 10; i++) {
      const address = "0x" + String(n < 2 ? 1000 * (n + 1) + i : 10 * (n - 2) + i).padStart(40, "0");
      if (n < 2) it.addToScope([{ chainId: 100, address, kind: "market", site: "address", name: "", link: "" }], address, ${JSON.stringify(file)});
      else it.retireFromScope((e) => e.address === address, ${JSON.stringify(file)});
    }`);
  const all = readScope(file);
  assert.deepEqual([all.length, all.filter((e) => !e.active).length], [40, 20]);
  assert.deepEqual(readdirSync(dir).filter((f) => !/^markets\d+\.json$/.test(f)), []);
});

test("the same address on two chains is two markets", () => {
  const file = list();
  addToScope([found(A, 10), found(A, 8453)], "<link>", file);
  addToScope([found(B, 10)], B, file);
  assert.deepEqual(scopeFor(10, file).map((e) => e.address), [A, B]);
  assert.equal(inScope(8453, A.toLowerCase(), file)?.name, "Market a1 on 8453");
  assert.equal(inScope(10, A, file)?.name, "Market a1 on 10");
  assert.equal(inScope(100, A, file), undefined);
  assert.equal(inScope(8453, B, file), undefined);
  assert.equal(inScope(10, "nonsense", file), undefined);
});

test("an address without a chain is the one the bot trades now, not one that was removed", () => {
  const file = list();
  assert.deepEqual(activeChains(A, file), []);
  addToScope([found(A, 8453), found(B, 10), found(A, 10)], "<link>", file);
  assert.deepEqual(activeChains(A.toLowerCase() as Address, file), [8453, 10]);
  retireFromScope((e) => e.chain === 8453, file);
  assert.deepEqual(activeChains(A, file), [10]);
  // pasted again by its address alone, a removed market must not come back in the place of its namesake
  retireFromScope(() => true, file);
  assert.deepEqual(activeChains(A, file), []);
});

test("a market that is removed stays in the list, not active; adding it again makes it active", () => {
  const file = list();
  addToScope([found(A), found(B)], "<link>", file);
  const was = readScope(file)[0];
  assert.deepEqual(retireFromScope((e) => e.address === A, file).map((e) => [e.address, e.active]), [[A, false]]);
  assert.deepEqual(readScope(file).map((e) => e.active), [false, true]);
  assert.equal(inScope(100, A, file)?.active, false, "still known: what the bot holds there has to be closed");
  assert.equal(scopeFor(100, file).length, 2);
  assert.deepEqual(retireFromScope((e) => e.address === A, file), [], "only once");
  const [again] = addToScope([found(A)], link(A), file);
  assert.deepEqual([again.active, again.ref, again.addedAt], [true, link(A), was.addedAt]);
  assert.equal(readScope(file).length, 2, "and it is not in it twice");
});

test("adding a market that is there changes nothing but its name", () => {
  const file = list();
  addToScope([found(A)], link(A), file);
  addToScope([found(A, 100, { name: "New name", site: "address" })], A, file);
  assert.deepEqual(readScope(file).map((e) => [e.ref, e.site, e.name, e.active]), [[link(A), "app", "New name", true]]);
});

test("the markets of one link stay together as a group, until one of them is taken out and pasted by itself", () => {
  const file = list();
  const group = { id: "deep:round", name: "A contest" };
  addToScope([found(A, 10, { group }), found(B, 10, { group })], "<contest link>", file);
  const groups = () => readScope(file).map((e) => [e.ref, e.group && { id: e.group.id, name: e.group.name }]);
  addToScope([found(A, 10)], link(A, 10), file); // still there: pasting it alone changes nothing
  assert.deepEqual(groups(), [["<contest link>", group], ["<contest link>", group]]);
  retireFromScope((e) => e.address === A, file);
  addToScope([found(A, 10)], link(A, 10), file);
  assert.deepEqual(groups(), [[link(A, 10), undefined], ["<contest link>", group]]);
  writeFileSync(file, JSON.stringify({ markets: [{ ...readScope(file)[1], group: { id: 7 } }] }));
  assert.equal(readScope(file)[0].group, undefined, "a group without a name of its own is no group");
});

test("a damaged list is an error that says so, never an empty list, and nothing overwrites it", () => {
  const file = list();
  const good = { ref: A, chain: 100, address: A, kind: "market", site: "app", name: "", active: true, addedAt: "" };
  const cases: Array<[string, RegExp]> = [
    ["", /not complete JSON/],
    ['{ "markets": [ { "ref": "x", ', /not complete JSON/],
    ["{}", /no list of markets/],
    ["null", /no list of markets/],
    ["[]", /no list of markets/],
    [JSON.stringify({ markets: [good, { ...good, address: "0x12" }] }), /market 2 in it has no valid address/],
    [JSON.stringify({ markets: [{ ...good, chain: 137 }] }), /market 1 in it has no valid chain/],
    [JSON.stringify({ markets: [{ ...good, chain: "100" }] }), /no valid chain/],
    [JSON.stringify({ markets: [{ ...good, kind: "deep" }] }), /neither "market" nor "futarchy"/],
    [JSON.stringify({ markets: [{ ...good, active: "yes" }] }), /whether it is active/],
    [JSON.stringify({ markets: [null] }), /market 1 in it has no valid address/],
    [JSON.stringify({ markets: [good, { ...good, address: A.toLowerCase(), active: false }] }), /on Gnosis is in it twice/],
  ];
  for (const [text, why] of cases) {
    writeFileSync(file, text);
    for (const act of [() => readScope(file), () => scopeFor(100, file), () => inScope(100, A, file), () => addToScope([found(B)], B, file), () => retireFromScope(() => true, file)])
      assert.throws(act, (e: Error) => /^markets\d+\.json is damaged: .*Correct it, or delete it and paste your markets again\.$/.test(e.message) && why.test(e.message), text);
    assert.equal(readFileSync(file, "utf8"), text);
  }
  writeFileSync(file, "\uFEFF" + JSON.stringify({ markets: [{ chain: 100, address: A, kind: "market", active: true }] }));
  assert.deepEqual(readScope(file), [{ ...good, site: "address" }], "what only describes the market may be missing, and Notepad may have saved it");
});

test("a list that cannot be opened is not called damaged: nobody is told to delete it", () => {
  const file = list();
  mkdirSync(file);
  for (const act of [() => readScope(file), () => addToScope([found(A)], link(A), file)]) assert.throws(act, /^Error: markets\d+\.json cannot be read or written\. Check that the disk is not full and that no other program has the file open, then try again\.$/);
  assert.deepEqual(readdirSync(dir).filter((f) => !/^markets\d+\.json$/.test(f)), []);
  rmSync(file, { recursive: true });
});

test("the lists of an older version are taken over once, each address on the chain of its list", async () => {
  const file = list();
  const asked: string[] = [];
  const resolve = async (ref: string, opts?: { chain?: ChainId }): Promise<ResolvedMarket[]> => {
    asked.push((opts?.chain ?? "-") + " " + ref);
    if (ref === "gone") throw new MarketRefError('Seer has no market called "gone".');
    const address = ref.includes(B) ? B : ref.includes(C) ? C : A;
    return [found(address, opts?.chain ?? 1)];
  };
  // a link says itself where its market is; a futarchy link names no chain, and the list's would be a guess
  const futarchy = "https://futarchy.seer.pm/markets/" + C;
  const env = { CHAIN_ID: "10", PASS_MARKET_LIST: A + ", " + link(B, 8453) + "\n" + futarchy, PASS_MARKET_LIST_100: A + " gone", PASS_MARKET_LIST_1: "" };
  const first = await importOldLists({ file, env, resolve });
  assert.deepEqual(asked, ["10 " + A, "8453 " + link(B, 8453), "- " + futarchy, "100 " + A, "100 gone"]);
  assert.deepEqual(first.problems, ['PASS_MARKET_LIST_100: gone: Seer has no market called "gone".']);
  assert.deepEqual(first.added.map((e) => [e.chain, e.address, e.ref]), [[10, A, A], [8453, B, link(B, 8453)], [1, C, futarchy], [100, A, A]]);
  assert.deepEqual(readScope(file), first.added);

  // a market the person has removed since stays removed, and what is known costs no question
  retireFromScope((e) => e.address === B, file);
  asked.length = 0;
  const second = await importOldLists({ file, env, resolve });
  assert.deepEqual([second.added, asked], [[], ["100 gone"]]);
  assert.equal(inScope(8453, B, file)?.active, false);
});

test("an address in an old list that only carries other markets is asked about once, not before every pass", async () => {
  const file = list();
  const group = { id: "children:100:" + C, name: "What hangs on it" };
  let asked = 0;
  const opts = { file, env: { PASS_MARKET_LIST_100: C }, resolve: async () => (asked++, [found(A, 100, { group }), found(B, 100, { group })]) };
  assert.deepEqual((await importOldLists(opts)).added.map((e) => [e.address, e.ref]), [[A, C], [B, C]]);
  assert.deepEqual([(await importOldLists(opts)).added, asked], [[], 1]);
});

test("a market removed while a site or the chain is being asked about it stays removed", async () => {
  const page = "https://risk.seer.pm";
  const file = list();
  addToScope([found(A, 100, { site: "riskline", follow: true })], page, file);
  const whileAsked = (now: ResolvedMarket) => async () => {
    addToScope([found(A)], link(A), file);
    retireFromScope(() => true, file); // the person removes it in another window
    return [now];
  };
  assert.deepEqual(await refreshFollowed({ file, resolve: whileAsked(found(B, 100, { site: "riskline", follow: true })) }), { moved: [], problems: [] });
  assert.deepEqual(readScope(file).map((e) => [e.address, e.active]), [[A, false]], "and its next one is not begun");
  rmSync(file);
  assert.deepEqual((await importOldLists({ file, env: { PASS_MARKET_LIST: A }, resolve: whileAsked(found(A)) })).added, []);
  assert.deepEqual(readScope(file).map((e) => [e.address, e.active]), [[A, false]]);
});

test("a folder with no old list is left as it is, and a damaged list stops the takeover", async () => {
  const file = list();
  const never = async () => assert.fail("nobody has to be asked");
  assert.deepEqual(await importOldLists({ file, env: { PASS_MARKET_LIST: " " }, resolve: never }), { added: [], problems: [] });
  assert.equal(existsSync(file), false);
  writeFileSync(file, "{");
  await assert.rejects(importOldLists({ file, env: { PASS_MARKET_LIST: A }, resolve: never }), /is damaged/);
});

test("a link that means the current market moves on with its site; the old market is left to be closed", async () => {
  const file = list();
  const page = "https://risk.seer.pm";
  let now = found(A, 100, { site: "riskline", follow: true });
  const resolve = async () => [now];
  addToScope([now], page, file);
  addToScope([found(C)], C, file);
  assert.deepEqual(await refreshFollowed({ file, resolve }), { moved: [], problems: [] });
  now = found(B, 100, { site: "riskline", follow: true });
  const { moved } = await refreshFollowed({ file, resolve });
  assert.deepEqual(moved.map((m) => [m.from.address, m.from.active, m.to.address, m.to.active, m.to.ref, m.to.follow]), [[A, false, B, true, page, true]]);
  assert.deepEqual(readScope(file).map((e) => [e.address, e.active]), [[A, false], [C, true], [B, true]]);
  assert.deepEqual((await refreshFollowed({ file, resolve })).moved, [], "and the old one is not followed any more");
  const down = await refreshFollowed({ file, resolve: async () => { throw new MarketRefError("Riskline's website did not say which market is the current one.", true); } });
  assert.deepEqual(down, { moved: [], problems: [page + ": Riskline's website did not say which market is the current one."] });
  assert.equal(inScope(100, B, file)?.active, true, "a site that is down changes nothing");
});

test("what changed before a run, and what could not be asked, is said in sentences", async () => {
  const file = list();
  const page = "https://risk.seer.pm";
  addToScope([found(A, 100, { site: "riskline", follow: true, name: "Risk in the third quarter" })], page, file);
  const said: string[] = [];
  const resolve = async (ref: string) => {
    if (ref === C) throw new MarketRefError("Nothing answers.");
    return ref === B ? [found(B)] : [found(at("d4"), 100, { site: "riskline", follow: true, name: "Risk in the fourth quarter" })];
  };
  process.env.BOT_MODE = "budget";
  await freshenScope({ file, env: { PASS_MARKET_LIST_100: B + " " + C }, resolve, say: (l) => void said.push(l) });
  assert.deepEqual(said, [
    'MARKETS  "Market b2 on 100" was in .env and is now in the list of markets',
    'MARKETS  "Risk in the fourth quarter" has taken the place of "Risk in the third quarter": from now on the bot trades the new one. What the agents hold in the old one stays theirs.',
    "MARKETS  PASS_MARKET_LIST_100: " + C + ": Nothing answers.",
  ]);
  assert.deepEqual(scopeFor(100, file).filter((e) => e.active).map((e) => e.address), [B, at("d4")]);
  // where the person signs, no agent holds anything
  process.env.BOT_MODE = "approve";
  const other = list(), heard: string[] = [];
  addToScope([found(A, 100, { site: "riskline", follow: true, name: "Risk in the third quarter" })], page, other);
  await freshenScope({ file: other, env: {}, resolve, say: (l) => void heard.push(l) });
  assert.deepEqual(heard, ['MARKETS  "Risk in the fourth quarter" has taken the place of "Risk in the third quarter": from now on the bot trades the new one. What you hold in the old one stays yours: the agents may still offer to sell it, and what wins you collect with npm run approve.']);
});

test("pasting a followed market by its own link does not stop it being followed; pasting the page again starts it", () => {
  const file = list();
  const page = "https://risk.seer.pm";
  addToScope([found(A, 100, { site: "riskline", follow: true })], page, file);
  addToScope([found(A)], link(A), file);
  assert.deepEqual(readScope(file).map((e) => [e.ref, e.follow]), [[page, true]]);
  retireFromScope(() => true, file);
  addToScope([found(A)], link(A), file);
  assert.deepEqual(readScope(file).map((e) => [e.ref, e.follow, e.active]), [[link(A), undefined, true]], "removed, then pasted as this one market");
  addToScope([found(A, 100, { site: "riskline", follow: true })], page, file);
  assert.deepEqual(readScope(file).map((e) => [e.ref, e.follow, e.site]), [[page, true, "riskline"]]);
});

// ---------------------------------------------------------------- the daily look at the link of a contest and the like
const CONTEST = "https://deep.seer.pm/contests/first";
const contest = { id: "deep:first", name: "A contest" };
const D = at("d4");
const inContest = (...addresses: Address[]) => addresses.map((a) => found(a, 10, { group: contest, site: "deep" }));
const awake = async () => {};
/** The list a day later: every link was last looked up 21 hours ago. */
const nextDay = (file: string) => writeFileSync(file, readFileSync(file, "utf8").replace(/"lookedAt": "[^"]+"/g, '"lookedAt": "' + new Date(Date.now() - 21 * 3600_000).toISOString() + '"'));
const state = (file: string) => Object.fromEntries(readScope(file).map((e) => [e.address.slice(2, 4).toLowerCase(), e.active ? "traded" : e.leftOutAt ? "left out" : "removed"]));

test("once a day a contest's link is looked up: what is new is traded, what cannot be traded any more is not, until it can be again", async () => {
  const file = list();
  addToScope(inContest(A, B), CONTEST, file);
  process.env.BOT_MODE = "budget";
  let now = inContest(B, C, D), asked = 0;
  const look = () => refreshGroups({ file, awake, resolve: async (ref, opts) => (assert.deepEqual([ref, opts], [CONTEST, { chain: undefined }]), asked++, now) });
  assert.deepEqual([await look(), asked, groupsDue(file)], [[], 0, false], "not on the day it was pasted");
  nextDay(file);
  assert.equal(groupsDue(file), true);
  assert.deepEqual(await look(), [
    '"A contest" has 2 new markets, and the bot trades them too.',
    '1 market of "A contest" cannot be traded any more: no new trades there. What the agents hold in it stays theirs.',
  ]);
  assert.deepEqual(state(file), { a1: "left out", b2: "traded", c3: "traded", d4: "traded" });
  assert.deepEqual(readScope(file).filter((e) => e.group?.id !== contest.id || e.ref !== CONTEST || e.chain !== 10), []);
  assert.equal(scopeLines(readScope(file)).length, 1, "people still see one line");
  assert.deepEqual([await look(), asked], [[], 1], "the next run of the same day asks nobody");
  nextDay(file);
  now = inContest(A, B, C, D);
  assert.deepEqual(await look(), ['1 market of "A contest" can be traded again, and the bot does.']);
  assert.deepEqual(state(file), { a1: "traded", b2: "traded", c3: "traded", d4: "traded" });
  nextDay(file);
  assert.deepEqual(await look(), [], "nothing is said when nothing has changed");
});

test("what a person took off the list stays off, whatever the link says", async () => {
  const file = list();
  const look = (now = inContest(A, B, C)) => refreshGroups({ file, awake, resolve: async () => now });
  addToScope(inContest(A, B), CONTEST, file);
  retireFromScope((e) => e.address === A, file);
  nextDay(file);
  assert.deepEqual(await look(), ['"A contest" has 1 new market, and the bot trades it too.']);
  assert.deepEqual(state(file), { a1: "removed", b2: "traded", c3: "traded" });
  nextDay(file);
  await look(inContest(A, C));
  assert.deepEqual(state(file), { a1: "removed", b2: "left out", c3: "traded" });
  // all of it, the one that was only left out included
  assert.equal(retireFromScope((e) => e.group?.id === contest.id, file).length, 2);
  nextDay(file);
  assert.deepEqual([groupsDue(file), await look()], [false, []]);
  assert.deepEqual(state(file), { a1: "removed", b2: "removed", c3: "removed" });
  // removed while its link is being looked up
  addToScope(inContest(A, B, C), CONTEST, file);
  nextDay(file);
  assert.deepEqual(await refreshGroups({ file, awake, resolve: async () => (retireFromScope(() => true, file), inContest(A, B, C, D)) }), []);
  assert.deepEqual(state(file), { a1: "removed", b2: "removed", c3: "removed" }, "and its new market is not begun");
});

test("a link that is not answered changes nothing, and is not asked about again on the same day", async () => {
  const file = list();
  addToScope(inContest(A, B), CONTEST, file);
  const before = state(file);
  const silent = async (): Promise<ResolvedMarket[]> => { throw new MarketRefError("Not everything could be read. Try again in a few minutes.", true, new Error("deep.seer.pm answered HTTP 503")); };
  const broken = async (): Promise<ResolvedMarket[]> => { throw new TypeError("fetch failed"); };
  const never = () => new Promise<ResolvedMarket[]>(() => {});
  for (const [resolve, why] of [[silent, "deep.seer.pm answered HTTP 503"], [broken, "fetch failed"], [never, "no answer within 0 seconds"], [async () => [], "the link stands for nothing."]] as const) {
    nextDay(file);
    assert.deepEqual(await refreshGroups({ file, awake, resolve, limitMs: 100 }), ['The link of "A contest" could not be looked up again (' + why + "). The bot goes on with the markets it knows, and looks again tomorrow."]);
    assert.deepEqual([state(file), groupsDue(file)], [before, false], why);
  }
});

test("a PC without a network has not looked: the next run does, and the chain is known to be silent", async () => {
  const file = list();
  addToScope(inContest(A), CONTEST, file);
  addToScope([found(B, 10, { group: { id: "deep:second", name: "Another" } })], "https://deep.seer.pm/contests/second", file);
  nextDay(file);
  let tried = 0;
  const silent = new Set<number>();
  const never = async () => assert.fail("no link is looked up");
  assert.deepEqual(await refreshGroups({ file, silent, resolve: never, awake: async () => { tried++; throw new Error("no network"); } }), []);
  assert.deepEqual([tried, [...silent], groupsDue(file)], [1, [10], true], "one minute of patience for a chain, not one for each of its links");
  assert.deepEqual(await refreshGroups({ file, silent, awake: never, resolve: never }), []);
});

test("a contest in which nothing can be traded gets no new trades, and is looked up for another month", async () => {
  const file = list();
  addToScope(inContest(A, B), CONTEST, file);
  nextDay(file);
  const nothing = async (): Promise<ResolvedMarket[]> => { throw new MarketRefError("Nothing in that contest can be traded now: all of its 2 markets have no money in their pools."); };
  assert.deepEqual(await refreshGroups({ file, awake, resolve: nothing }), ['There are no new trades in "A contest" for now. Nothing in that contest can be traded now: all of its 2 markets have no money in their pools. The bot looks again once a day.']);
  assert.deepEqual([state(file), comesBack(scopeLines(readScope(file))[0])], [{ a1: "left out", b2: "left out" }, true]);
  nextDay(file);
  assert.deepEqual(await refreshGroups({ file, awake, resolve: nothing }), [], "said once");
  nextDay(file);
  assert.deepEqual(await refreshGroups({ file, awake, resolve: async () => inContest(A, B) }), ['2 markets of "A contest" can be traded again, and the bot does.']);
  nextDay(file);
  await refreshGroups({ file, awake, resolve: nothing });
  nextDay(file);
  writeFileSync(file, readFileSync(file, "utf8").replace(/"leftOutAt": "[^"]+"/g, '"leftOutAt": "' + new Date(Date.now() - 31 * 24 * 3600_000).toISOString() + '"'));
  assert.deepEqual([groupsDue(file), comesBack(scopeLines(readScope(file))[0])], [false, false]);
});

test("when a link comes to mean something else, that is traded as well, and nothing is taken away", async () => {
  // a market that had only carried others gets money of its own. It was given by its address, which says no chain by itself.
  const file = list();
  const group = { id: "children:10:" + C, name: "What hangs on it" };
  addToScope([found(A, 10, { group }), found(B, 10, { group })], C, file);
  nextDay(file);
  assert.deepEqual(await refreshGroups({ file, awake, resolve: async (ref, opts) => (assert.deepEqual([ref, opts], [C, { chain: 10 }]), [found(C, 10)]) }), ['"What hangs on it" has 1 new market, and the bot trades it too.']);
  assert.deepEqual(state(file), { a1: "traded", b2: "traded", c3: "traded" });
  assert.equal(inScope(10, C, file)?.group, undefined);
});
