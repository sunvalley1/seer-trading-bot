import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { zeroAddress, type Address } from "viem";
import { SEER_ADDRESSES, type ChainId } from "../src/config.js";
import { CONTESTS, contestUnder, type Contest } from "../src/contests.js";
import { allOf, around, beside, contestMarkets, NoGroup, traded, type Found } from "../src/groups.js";
import { readPath, type Path } from "../src/path.js";
import { addr, withoutPauses, type FakeChain } from "./fake-chain.js";
import { fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const SWAPR = "0xA0864cCA6E114013AB0e27cbd5B6f4c8947da766", V4 = "0xc18a3169788F4F75A170290584ECA6395C75Ecdb", FORESIGHT = "0xa5CC8a7372a771d24B1Bd55a160E20D94Cba0140";
const real = globalThis.fetch;
test.afterEach(() => (globalThis.fetch = real));

interface Put extends Omit<FakeMarket, "money"> {
  /** who made it; 1 unless said otherwise */
  by?: number;
  /** what is in the pool of its first outcome; no pool without it */
  money?: number;
  /** Seer's site does not have it yet */
  unlisted?: boolean;
  /** what the site says it hangs on, when that is not true */
  said?: number;
  /** Foresight made it, and these markets on it, `of` so many. The file with the title holds this; null: it cannot be had. */
  session?: { markets: number[]; file: unknown; of?: number };
}
interface World {
  chain: FakeChain;
  /** every question to the site */
  asked: string[];
  /** the site does not answer from this question on */
  silentFrom: number;
}
/** Seer's contracts, its site and the exchange, all from one description. */
function world(id: ChainId, markets: Put[]): World {
  const chain = fakeSeer(id, markets.map(({ money: _, ...m }) => m)), it: World = { chain, asked: [], silentFrom: Infinity };
  const own = (m: Put) => (m.parent ? token(m.parent, m.slot ?? 0) : m.from && m.from.test("Circles") ? addr(777) : SEER_ADDRESSES[id].Collateral); // as in fakeSeer()
  withPools(chain, id, markets.flatMap((m) => (m.money === undefined ? [] : [{ token: token(m.n, 0), quote: own(m), price: 0.5, liquidity: BigInt(m.money) }])));
  const sessions = markets.filter((m) => m.session);
  chain.table[FORESIGHT + ".sessionCount"] = BigInt(sessions.length);
  sessions.forEach((m, i) => (chain.table[FORESIGHT + ".getSession(" + i + ")"] = { deployer: addr(9000 + (m.by ?? 1)), parentMarket: market(m.n), childMarkets: m.session!.markets.map(market), openedAt: 1n, completedAt: m.session!.of === undefined ? 1n : 0n, expectedChildCount: BigInt(m.session!.of ?? m.session!.markets.length), metadataUri: "/ipfs/Qm" + m.n }));
  const rows = markets.filter((m) => !m.unlisted).map((m) => ({ id: market(m.n).toLowerCase(), chainId: id, marketName: m.name ?? "Market " + m.n, creator: addr(9000 + (m.by ?? 1)).toLowerCase(), parentOutcome: String(m.slot ?? 0), blockTimestamp: 1_700_000_000 + m.n, parentMarket: { id: (m.said ?? m.parent) ? market((m.said ?? m.parent)!).toLowerCase() : zeroAddress } }));
  globalThis.fetch = async (url, init) => {
    const file = /^https:\/\/cdn\.kleros\.link\/ipfs\/Qm(\d+)$/.exec(String(url)), of = file && markets.find((m) => m.n === Number(file[1]))?.session;
    if (of) return of.file === null ? new Response("", { status: 504 }) : Response.json(of.file);
    const a = JSON.parse(String(init?.body)) as { parentMarket?: string; marketIds?: string[]; page: number };
    assert.match(String(url), /markets-search$/);
    it.asked.push(a.parentMarket ? "below " + BigInt(a.parentMarket) : "these " + a.marketIds?.map((x) => BigInt(x)).join(","));
    if (it.asked.length >= it.silentFrom) return new Response("", { status: 502 });
    const fit = rows.filter((r) => (!a.parentMarket || r.parentMarket.id === a.parentMarket) && (!a.marketIds || a.marketIds.includes(r.id)));
    return Response.json({ markets: fit, count: fit.length });
  };
  return it;
}
const numbers = (f: Found) => f.markets.map((p) => Number(BigInt(p.levels.at(-1)!.market)));
const see = async (w: World, n: number, how: "any" | "part" | "session" = "any", id: ChainId = 100) => {
  const f = await around(w.chain.client, id, market(n), how);
  if (f.note) assert.match(f.note, /^[A-Z0-9][^\n!]+\.$/);
  return { markets: numbers(f), group: f.group?.id, name: f.group?.name, note: f.note };
};
const no = (asked: Promise<unknown>, text: RegExp) => assert.rejects(asked, (e: Error) => e instanceof NoGroup && /^[A-Z][^\n!]+\.$/.test(e.message) && (assert.match(e.message, text), true));

const YES_NO = ["Yes", "No"], BOOKS = ["Book", "Another book", "Other"];
/** A question in three parts: 1, 2 on its "Other", 3 on that one's. */
const parts = (...more: Put[]): Put[] => [
  { n: 1, name: "Which book?", outcomes: BOOKS, money: 5 },
  { n: 2, name: "Which book?", outcomes: BOOKS, parent: 1, slot: 2, money: 5 },
  { n: 3, name: "Which book?", outcomes: ["Last book", "Others"], parent: 2, slot: 2, money: 5 },
  ...more,
];

// ---------------------------------------------------------------- one market

test("a market that is traded stands for itself, and the site is not needed for that", async () => {
  const w = world(100, [{ n: 1, outcomes: YES_NO, money: 7 }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, money: 7 }]);
  assert.deepEqual(await see(w, 1), { markets: [1], group: undefined, name: undefined, note: undefined });
  assert.deepEqual(await see(w, 2), { markets: [2], group: undefined, name: undefined, note: undefined });
  assert.deepEqual(w.asked, []);
});

test("a market in which nothing can be opened says why, as soon as its link is pasted", async () => {
  const w = world(100, [
    { n: 1, outcomes: YES_NO, money: 7, payouts: [1, 0, 0] },
    { n: 2, outcomes: YES_NO },
    { n: 3, outcomes: YES_NO, from: /^test$/, money: 7 },
  ]);
  assert.match((await see(w, 1)).note!, /settled/);
  assert.equal((await see(w, 2)).note, "There is no money in this market's pools now, so nothing can be traded.");
  w.asked.length = 0;
  assert.match((await see(w, 3)).note!, /^This market comes from Seer's test site/);
  assert.deepEqual(w.asked, [], "what belongs to a market of the test site does not matter");
});

test("a market whose money has no price in dollars says so before anybody sets a budget for it, and so does a group of them", async () => {
  const circles = /^Circles$/, said = /^This market is paid in s-gCRC \(Circles\)\..* never within a budget\.$/;
  const one = await see(world(100, [{ n: 1, outcomes: YES_NO, from: circles, money: 7 }]), 1);
  assert.deepEqual(one.markets, [1]);
  assert.match(one.note!, said);
  assert.match((await see(world(100, [{ n: 1, outcomes: YES_NO, from: circles }]), 1)).note!, /^There is no money in this market's pools now, so nothing can be traded\. This market is paid in/);
  const several = await see(world(100, [{ n: 1, outcomes: YES_NO, from: circles }, { n: 2, outcomes: YES_NO, from: circles, parent: 1, slot: 0, money: 7 }, { n: 3, outcomes: YES_NO, from: circles, parent: 1, slot: 1, money: 7 }]), 1, "session");
  assert.deepEqual(several.markets, [2, 3]);
  assert.match(several.note!, said);
});

// ---------------------------------------------------------------- one question over several markets

test("a link to any part of a question that is spread over several markets means all of them, the first part first", async () => {
  for (const how of ["any", "part"] as const) for (const n of [1, 2, 3]) {
    const w = world(100, parts({ n: 8, name: "Something else", outcomes: YES_NO, parent: 1, slot: 0, money: 5 }, { n: 9, name: "Something else", outcomes: YES_NO, parent: 1, slot: 2, money: 5 }));
    assert.deepEqual(await see(w, n, how), { markets: [1, 2, 3], group: "opportunity:" + market(1), name: "Which book?", note: "This question is spread over 3 markets, each with a part of the options. All of them are taken." }, how + " " + n);
  }
  const poor = world(100, parts().map((m) => ({ ...m, money: m.n === 2 ? 0 : 5 }))), f = await see(poor, 3, "part");
  assert.equal((await around(poor.chain.client, 100, market(3), "part")).left, 1);
  assert.deepEqual([f.markets, f.note], [[1, 3], "This question is spread over 3 markets, each with a part of the options. 1 of its 3 markets is left out: it has no money in its pools. The bot looks up the links it trades once a day, and adds those that can be traded by then."]);
});

test("a stranger's market with the same title on \"Other\" is no part of the question", async () => {
  const w = world(100, [...parts().slice(0, 2), { n: 3, name: "Which book?", outcomes: BOOKS, parent: 2, slot: 2, money: 5, by: 2 }]);
  // it can be a trap, and it can be the maker's other account: so it is said
  const said = "A market with the same title on \"Other\" was not taken, because somebody else made it: anybody can make a market that depends on another one.";
  assert.deepEqual([(await see(w, 1)).markets, (await see(w, 1)).note], [[1, 2], "This question is spread over 2 markets, each with a part of the options. All of them are taken. " + said]);
  const first = world(100, [parts()[0], ...[2, 3].map((n) => ({ ...parts()[1], n, by: n })), { ...parts()[1], n: 4, slot: 0, by: 2 }, { ...parts()[1], n: 5, name: "Which film?", by: 2 }]);
  for (const how of ["any", "part"] as const) assert.deepEqual([(await see(first, 1, how)).markets, (await see(first, 1, how)).note], [[1], said.replace("A market with the same title on \"Other\" was", "2 markets with the same title on \"Other\" were").replace("made it", "made them")]);
  assert.deepEqual((await see(w, 3)).markets, [3], "the stranger's own link means that market");
  assert.deepEqual((await see(w, 3, "part")).group, undefined);
  // nor one of the same maker that says another title, or hangs on another outcome, or on Invalid
  for (const other of [{ name: "Which film?" }, { slot: 0 }, { slot: 3 }]) {
    const odd = world(100, [...parts().slice(0, 2), { ...parts()[2], ...other }]);
    assert.deepEqual((await see(odd, 1)).markets, [1, 2], JSON.stringify(other));
    assert.deepEqual([(await see(odd, 3)).markets, (await see(odd, 3, "part")).group], [[3], undefined], "seen from below: " + JSON.stringify(other));
  }
});

test("a market that makes no sense, or is made from other money, does not hide where the question goes on", async () => {
  for (const odd of [{ slot: 7 }, { slot: 2, from: /^Circles$/ }]) for (const how of ["any", "part"] as const) assert.deepEqual((await see(world(100, parts({ n: 4, name: "Which book?", outcomes: BOOKS, parent: 1, money: 5, ...odd })), 1, how)).markets, [1, 2, 3], how + " " + JSON.stringify(odd));
});

test("two markets that could both be the next part are not chosen between", async () => {
  const w = world(100, parts({ n: 4, name: "Which book?", outcomes: BOOKS, parent: 1, slot: 2, money: 5 }));
  await no(around(w.chain.client, 100, market(1), "part"), /goes on in 2 markets at the same place, 0x0+2 and 0x0+4, and nothing says which one belongs to it/);
  const f = await see(w, 1);
  assert.deepEqual([f.markets, f.group], [[1], undefined]);
  assert.match(f.note!, /None of those was taken\.$/);
});

test("a part of the question that is not taken is never passed over in silence, whichever part the link names", async () => {
  // 2 and 4 are both by its maker, on the same "Other" of 1: a link to one of them says which one is meant
  const early = world(100, parts({ n: 4, name: "Which book?", outcomes: BOOKS, parent: 1, slot: 2, money: 5 }));
  for (const how of ["any", "part"] as const) for (const [n, all, other] of [[2, [1, 2, 3], 4], [3, [1, 2, 3], 4], [4, [1, 4], 2]] as const) {
    const f = await see(early, n, how);
    assert.deepEqual([f.markets, f.group], [all, "opportunity:" + market(1)], how + " " + n);
    assert.ok(f.note!.endsWith("The same account made another market with the same title for the same place, " + market(other) + ". The link does not mean that one, so it was not taken."), f.note!);
  }
  // 3 and 5 on the same "Other" of 2: what is above them is certain
  const late = world(100, parts({ n: 5, name: "Which book?", outcomes: BOOKS, parent: 2, slot: 2, money: 5 }));
  for (const n of [1, 2]) {
    const f = await see(late, n);
    assert.deepEqual([f.markets, f.group], [[1, 2], "opportunity:" + market(1)], "from " + n);
    assert.equal(f.note, "This question is spread over several markets, each with a part of the options. It goes on in 2 markets at the same place, " + market(3) + " and " + market(5) + ", and nothing says which one belongs to it. None of those was taken.");
    await no(see(late, n, "part"), /^This question goes on in 2 markets at the same place, .* Paste the app\.seer\.pm links of the parts you want\.$/);
  }
  assert.deepEqual((await see(late, 5)).markets, [1, 2, 5]);
});

test("whether a question goes on elsewhere is never guessed", async () => {
  const w = world(100, parts());
  w.silentFrom = 1;
  await withoutPauses(async () => {
    await assert.rejects(around(w.chain.client, 100, market(1), "part"), (e: Error) => !(e instanceof NoGroup) && /app\.seer\.pm did not answer/.test(e.message));
    const f = await see(w, 1);
    assert.deepEqual([f.markets, f.note], [[1], "It could not be found out just now whether this question goes on in other markets. Paste the link again later."]);
    const poor = world(100, parts().map((m) => ({ ...m, money: 0 })));
    poor.silentFrom = 1;
    await assert.rejects(around(poor.chain.client, 100, market(1), "any"), /app\.seer\.pm did not answer/, "with nothing to trade in it, the question is what else there is");
  });
  for (const how of ["any", "part"] as const) assert.match((await see(world(100, parts().map((m) => ({ ...m, unlisted: m.n === 2 }))), 2, how)).note!, /^Seer's site does not have this market yet, so it is not known/);
});

// ---------------------------------------------------------------- what hangs on a market

const SESSION: Put[] = [
  { n: 1, name: "Whom do we choose?", outcomes: ["A", "B", "C", "D", "E"] },
  { n: 15, outcomes: YES_NO, parent: 1, slot: 4, money: 5 },
  { n: 11, outcomes: YES_NO, parent: 1, slot: 0, money: 5 },
  { n: 12, outcomes: YES_NO, parent: 1, slot: 1 },
  { n: 13, outcomes: YES_NO, parent: 1, slot: 2, money: 5, payouts: [0, 1, 0] },
  { n: 14, outcomes: YES_NO, parent: 1, slot: 3, money: 5, by: 2 },
];

test("a market nobody trades stands for what its maker hung on it, in the order of its outcomes; the note counts the rest", async () => {
  const w = world(100, SESSION);
  assert.deepEqual(await see(w, 1), {
    markets: [11, 15],
    group: "children:100:" + market(1),
    name: "Whom do we choose?",
    note: "Nobody trades this market itself. People trade 2 markets that depend on its answer, so those are taken. 2 of its 4 markets are left out: 1 is over and 1 has no money in its pools. The bot looks up the links it trades once a day, and adds those that can be traded by then. 1 more market is left out because somebody else made it: anybody can make a market that depends on another one.",
  });
  const f = await see(w, 1, "session");
  assert.deepEqual([f.markets, f.group], [[11, 15], "children:100:" + market(1)], "what it is called goes by the market and not by the link");
  for (const how of ["any", "session"] as const) assert.equal((await around(w.chain.client, 100, market(1), how)).left, 2, "a stranger's market does not belong to it");
  // the session's own page is about what hangs on it, even when somebody puts money into the market above
  const rich = SESSION.map((m) => (m.n === 1 ? { ...m, money: 1 } : m));
  assert.deepEqual((await see(world(100, rich), 1, "session")).markets, [11, 15]);
  assert.deepEqual((await see(world(100, rich), 1)).markets, [1]);
});

test("a session is the same group by every link, has the name its own site shows, and holds what its contract says", async () => {
  // 16 was hung there later by the same account, 14 by somebody else: neither is in the session. Seer's site does not have 15 yet.
  const all = (file: unknown): Put[] => [...SESSION.map((m) => (m.n === 1 ? { ...m, session: { markets: [11, 12, 13, 15], file } } : m.n === 15 ? { ...m, unlisted: true } : m)), { n: 16, outcomes: YES_NO, parent: 1, slot: 0, money: 5 }, { n: 20, outcomes: YES_NO, session: { markets: [], file: null } }];
  const left = "2 of its 4 markets are left out: 1 is over and 1 has no money in its pools. The bot looks up the links it trades once a day, and adds those that can be traded by then.";
  const w = world(100, all({ session: { title: " Will it\nbe built? " } })), page = await see(w, 1, "session"), app = await see(w, 1);
  assert.deepEqual(page, { markets: [11, 15], group: "foresight:" + market(1), name: "Will it be built?", note: left });
  assert.deepEqual(app, { ...page, note: "Nobody trades this market itself. People trade 2 markets that depend on its answer, so those are taken. " + left });
  // without the file it is the question, and still the same group
  for (const file of [null, "", {}, { session: null }, { session: { title: 7 } }, { session: { title: " " } }]) assert.deepEqual(await see(world(100, all(file)), 1, "session"), { ...page, name: "Whom do we choose?" }, JSON.stringify(file));
  await no(see(w, 20, "session"), /^There is no market in that Foresight session\.$/);
  // on another chain nothing is a session, whatever stands at the same address on Gnosis
  assert.equal((await see(world(10, all({ session: { title: "x" } }).slice(0, 5)), 1, "any", 10)).group, "children:10:" + market(1));
});

test("a session whose markets do not all exist yet says so", async () => {
  // a session with many options is made in several steps; two of the 50 on 2026-12-23 never got further than the first
  const file = { session: { title: "Whom?" } }, begun = (...markets: number[]) => world(100, SESSION.map((m) => (m.n === 1 ? { ...m, session: { markets, file, of: 5 } } : m)));
  const f = await see(begun(11), 1, "session");
  assert.deepEqual([f.markets, f.note], [[11], "Only 1 of the 5 markets of this session exists so far. The bot looks up the links it trades once a day, and adds those that can be traded by then."]);
  assert.match((await see(begun(11, 12), 1)).note!, /^Nobody trades this market itself\. .* 1 of its 2 markets is left out: it has no money in its pools\. Only 2 of the 5 markets of this session exist so far\. The bot looks up the links it trades once a day, and adds those that can be traded by then\.$/);
  await no(see(begun(), 1, "session"), /^There is no market in that Foresight session\. None of the 5 markets of this session exist so far\. Paste the link again later\.$/);
  assert.match((await see(begun(), 1)).note!, /^None of the 5 markets of this session exist so far\. Paste the link again later\. There is no money in this market's pools now/);
  // answered before it was finished: nobody makes the rest any more
  const over = world(100, SESSION.map((m) => (m.n === 1 ? { ...m, session: { markets: [], file, of: 5 }, payouts: [1, 0, 0, 0, 0, 0] } : m)));
  assert.match((await see(over, 1)).note!, /^This market is settled: "A" won\./);
  await no(see(over, 1, "session"), /^There is no market in that Foresight session\.$/);
});

test("a group has the same id however the address is written", async () => {
  const letters = 0xabcdef, w = world(100, [{ n: letters, outcomes: ["A", "Other"], name: "Q", money: 5 }, { n: letters + 1, outcomes: YES_NO, name: "Q", parent: letters, slot: 1, money: 5 }, { n: letters + 2, outcomes: YES_NO }, { n: letters + 3, outcomes: YES_NO, parent: letters + 2, money: 5 }]);
  for (const [n, kind] of [[letters, "opportunity:"], [letters + 2, "children:100:"]] as const) for (const written of [market(n), market(n).toLowerCase() as Address]) assert.equal((await around(w.chain.client, 100, written, "any")).group?.id, kind + market(n));
});

test("an outcome that has lost takes the markets on it along", async () => {
  const w = world(100, [{ n: 1, outcomes: YES_NO, payouts: [1, 0, 0] }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, money: 5 }, { n: 3, outcomes: YES_NO, parent: 1, slot: 1, money: 5 }]);
  const f = await see(w, 1, "session");
  assert.deepEqual([f.markets, f.note], [[2], "1 of its 2 markets is left out: it can never pay anything any more."]);
});

test("where nobody trades what hangs on a market either, the next level counts", async () => {
  const deep: Put[] = [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0 }, { n: 3, outcomes: YES_NO, parent: 1, slot: 1 }, { n: 4, outcomes: YES_NO, parent: 2, slot: 0, money: 5 }, { n: 5, outcomes: YES_NO, parent: 3, slot: 1, money: 5 }];
  const f = await see(world(100, deep), 1);
  assert.deepEqual([f.markets, f.note], [[4, 5], "Nobody trades this market itself. People trade 2 markets that depend on its answer, so those are taken."], "2 and 3 only carry the others");
});

test("a session in which nothing can be traded is refused, with the reasons", async () => {
  await no(see(world(100, [{ n: 1, outcomes: YES_NO }]), 1, "session"), /^There is no market in that Foresight session\.$/);
  await no(see(world(100, SESSION.filter((m) => [1, 12].includes(m.n))), 1, "session"), /its only market has no money in its pools\. If you hold something there, give the app\.seer\.pm link of that market to sell or redeem it\.$/);
  await no(see(world(100, SESSION.map((m) => ({ ...m, money: 0 }))), 1, "session"), /of its 4 markets, 1 is over and 3 have no money in their pools\. 1 market is left out because somebody else made it/);
  await no(see(world(100, SESSION.filter((m) => [1, 14].includes(m.n))), 1, "session"), /no market in that Foresight session by the account that made it\. 1 market is left out because somebody else/);
  // a market by itself is still that market
  assert.deepEqual((await see(world(100, SESSION.map((m) => ({ ...m, money: 0 }))), 1)).markets, [1]);
  const young = world(100, SESSION.map((m) => ({ ...m, unlisted: m.n === 1 })));
  await assert.rejects(see(young, 1, "session"), (e: Error) => !(e instanceof NoGroup));
  assert.match((await see(young, 1)).note!, /^Seer's site does not have this market yet, so it is not known whether any market depends on it/);
});

test("what the site says is checked on the chain", async () => {
  // it says that 3 hangs on 1; the market itself says that it hangs on nothing. 4 was made by none of Seer's factories.
  const w = world(100, [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, money: 5 }, { n: 3, outcomes: YES_NO, said: 1, money: 5 }, { n: 4, outcomes: YES_NO, parent: 1, slot: 1, money: 5, from: false }]);
  const f = await see(w, 1, "session");
  assert.deepEqual([f.markets, f.note], [[2], "2 of its 3 markets are left out: they cannot be traded by this bot."]);
});

test("one market that makes no sense does not keep the others out of the group, and by itself it is refused for good", async () => {
  const w = world(100, [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, money: 5 }, { n: 3, outcomes: YES_NO, parent: 1, slot: 7, money: 5 }]);
  const f = await see(w, 1);
  assert.deepEqual(f.markets, [2]);
  assert.match(f.note!, / 1 of its 2 markets is left out: it cannot be traded by this bot\.$/);
  await no(see(w, 3), /^The market 0x0+3 on Gnosis is not made from the outcome it says it depends on, so this bot does not touch it\.$/);
});

test("a market with more on it than any contest has is not followed", async () => {
  const many = Array.from({ length: 501 }, (_, i): Put => ({ n: 10 + i, outcomes: YES_NO, parent: 1, slot: 0 }));
  await no(see(world(100, [{ n: 1, outcomes: YES_NO }, ...many]), 1), /stands for 501 markets, more than this bot can follow/);
});

test("a market that the chain has and Seer's site does not have yet is not left out without a word", async () => {
  const said = "One more market that depends on it is not on Seer's site yet, so nobody can say who made it, and it was not taken. Paste the link again later.";
  // a group's link is looked up again every day by itself
  const daily = said.replace("Paste the link again later.", "The bot looks up the links it trades once a day, and adds those that can be traded by then.");
  const late = (all: Put[], ...n: number[]) => world(100, all.map((m) => ({ ...m, unlisted: n.includes(m.n) })));
  // the next part of a question, after two or after the first
  const spread = "This question is spread over 2 markets, each with a part of the options. All of them are taken. " + daily;
  for (const how of ["any", "part"] as const) assert.deepEqual([(await see(late(parts(), 3), 1, how)).markets, (await see(late(parts(), 3), 1, how)).note, (await see(late(parts(), 2, 3), 1, how)).markets, (await see(late(parts(), 2, 3), 1, how)).note], [[1, 2], spread, [1], said]);
  // one that somebody named, and one on another outcome, are no next part
  assert.equal((await see(late(parts({ n: 4, name: "Which book?", outcomes: BOOKS, parent: 3, slot: 0, money: 5 }), 4), 3)).note, spread.replace("2 markets", "3 markets").replace(" " + daily, ""));
  // what hangs on a market, also when that is all there is, and on a level further down
  const some = await see(late(SESSION, 15), 1);
  assert.deepEqual(some.markets, [11]);
  assert.ok(some.note!.includes(" pools. " + daily + " 1 more market is left out because somebody else made it"), some.note!);
  assert.equal((await see(late(SESSION.slice(0, 3), 11, 15), 1)).note, said.replace("One more market that depends on it is", "2 more markets that depend on it are").replace("made it, and it was", "made them, and they were") + " There is no money in this market's pools now, so nothing can be traded.");
  await no(see(late(SESSION.slice(0, 2), 15), 1, "session"), /^There is no market in that Foresight session\. One more market that depends on it is not on Seer's site yet/);
  const deep: Put[] = [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0 }, { n: 4, outcomes: YES_NO, parent: 2, slot: 0, money: 5 }, { n: 5, outcomes: YES_NO, parent: 2, slot: 1, money: 5, unlisted: true }];
  assert.ok((await contestMarkets(world(10, deep).chain.client, contest({ root: market(1) }))).note!.endsWith(daily));
  // the site never has one from the test factory, and what hangs elsewhere is nobody's business here
  assert.equal((await see(late([...parts(), { n: 7, name: "Which book?", outcomes: BOOKS, parent: 3, slot: 1, from: /^test$/ }, { n: 8, outcomes: YES_NO, parent: 1 }], 7, 8), 1)).note, spread.replace("2 markets", "3 markets").replace(" " + daily, ""));
  // however many were made since
  assert.equal((await see(late([...parts(), ...Array.from({ length: 300 }, (_, i): Put => ({ n: 1000 + i, outcomes: YES_NO }))], 3), 1)).note, spread);
  // made after the list of all markets was read for the first time
  const w = late(parts(), 3), list = SEER_ADDRESSES[100].MarketFactory + ".allMarkets", all = w.chain.table[list] as Address[];
  w.chain.table[list] = all.slice(0, 2);
  assert.equal((await see(w, 1)).note, spread.replace(" " + daily, ""));
  w.chain.table[list] = all;
  assert.equal((await see(w, 1)).note, spread);
});

// ---------------------------------------------------------------- contests

const contest = (more: Partial<Contest>): Contest => ({ id: "x", name: "X", state: "open", ...more });

test("a contest is everything in it that can be traded, on every level", async () => {
  // money in a market in between, which anybody can put there, must not hide the rest
  const all: Put[] = [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, money: 1 }, { n: 3, outcomes: YES_NO, parent: 1, slot: 1 }, { n: 4, outcomes: YES_NO, parent: 2, slot: 0, money: 5 }, { n: 5, outcomes: YES_NO, parent: 3, slot: 1, money: 5 }, { n: 6, outcomes: YES_NO, parent: 3, slot: 0 }, { n: 7, outcomes: YES_NO, parent: 3, slot: 0, money: 5, by: 2 }];
  const f = await contestMarkets(world(10, all).chain.client, contest({ root: market(1) }));
  assert.deepEqual([numbers(f), f.group, f.left], [[2, 4, 5], { id: "deep:x", name: "X" }, 1]);
  assert.match(f.note!, /^1 of its 4 markets is left out: it has no money in its pools\. .* 1 more market is left out because somebody else made it/);
});

test("nothing is left out without a word because a level is wide or lies deep", async () => {
  // 30 bundles that nobody trades, one market on each of the last two, and under one of those four more levels before anybody trades
  const wide = Array.from({ length: 30 }, (_, i): Put => ({ n: 100 + i, outcomes: YES_NO, parent: 1, slot: i % 2 }));
  const all: Put[] = [{ n: 1, outcomes: YES_NO }, ...wide, { n: 201, outcomes: YES_NO, parent: 128, money: 5 }, { n: 202, outcomes: YES_NO, parent: 129, money: 5, by: 2 }, { n: 203, outcomes: YES_NO, parent: 129 }, { n: 204, outcomes: YES_NO, parent: 203 }, { n: 205, outcomes: YES_NO, parent: 204 }, { n: 206, outcomes: YES_NO, parent: 205, money: 5 }];
  const w = world(10, all), f = await contestMarkets(w.chain.client, contest({ root: market(1) }));
  assert.deepEqual(numbers(f), [201, 206]);
  assert.match(f.note!, /28 of its 30 markets are left out: they have no money in their pools\..* 1 more market is left out because somebody else made it/);
  assert.ok(w.asked.length < 10, w.asked.length + " questions to the site");
  assert.deepEqual((await see(world(10, all.filter((m) => m.n !== 201)), 1, "any", 10)).markets, [206], "the same where people trade only what hangs further down");
});

test("whoever only looks sees where the money is, also in a contest, and nothing more is asked than that takes", async () => {
  const look = async (w: World, n: number, live: boolean, id: ChainId = 100) => {
    const f = await beside(w.chain.client, id, await readPath(w.chain.client, id, market(n)), live);
    return [f.group?.id, numbers(f), f.left];
  };
  // a market that is traded and is no part of anything: the site is not even asked
  const alone = world(100, [{ n: 1, outcomes: YES_NO, money: 5 }]);
  assert.deepEqual([await look(alone, 1, true), alone.asked], [[undefined, [1], undefined], []]);
  // every part of a question, by a link to any of them, whether it is traded now or not
  assert.deepEqual(await look(world(100, parts()), 2, true), ["opportunity:" + market(1), [1, 2, 3], undefined]);
  // and the last part may go on, but not every market of the chain is asked where it hangs, for something that is not told here
  const busy = world(100, [...parts(), { n: 50, outcomes: YES_NO }]), strange = market(50).toLowerCase() + ".parentMarket()";
  assert.deepEqual([(await look(busy, 2, true))[1], busy.chain.reads.includes(strange)], [[1, 2, 3], false]);
  await around(busy.chain.client, 100, market(2), "any");
  assert.ok(busy.chain.reads.includes(strange), "whoever gives the bot a link is told");
  // the first level that is traded, and how many there have nothing in their pools; what hangs below that is not asked for
  const deep = world(10, [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1 }, { n: 3, outcomes: YES_NO, parent: 2, money: 5 }, { n: 4, outcomes: YES_NO, parent: 2, slot: 1 }, { n: 5, outcomes: YES_NO, parent: 3, money: 5 }]);
  assert.deepEqual(await look(deep, 1, false, 10), ["children:10:" + market(1), [3], 1]);
  assert.ok(!deep.asked.includes("below 3"), deep.asked.join("; "));
  assert.deepEqual(await look(world(100, [{ n: 1, outcomes: YES_NO }]), 1, false), [undefined, [1], undefined]);
  await assert.rejects(look(world(100, [{ n: 1, outcomes: YES_NO, unlisted: true }]), 1, false), /does not have this market yet/);
  // a session knows its own markets
  const session = await around(world(100, SESSION).chain.client, 100, market(SESSION[0].n), "any");
  assert.deepEqual(await look(world(100, SESSION), SESSION[0].n, false), ["children:100:" + market(SESSION[0].n), numbers(session), session.left]);
});

test("a contest that is over, or was made again, is refused, and what is still possible is said", async () => {
  const w = world(10, []);
  await no(contestMarkets(w.chain.client, contest({ state: "over" })), /over, so nothing is opened there any more\. What you still hold there can be redeemed if it won/);
  await no(contestMarkets(w.chain.client, contest({ state: "replaced", root: market(1) })), /made it again.*paste the link of the contest that is running now\. What you hold there can still be sold or redeemed/);
  assert.deepEqual([w.asked, w.chain.requests], [[], []]);
  await no(contestMarkets(world(10, [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0, payouts: [1, 0, 0] }]).chain.client, contest({ root: market(1) })), /Nothing in that contest can be traded now: its only market is over/);
});

test("a contest whose markets only its own site lists", async () => {
  const w = world(10, [{ n: 1, outcomes: YES_NO, money: 5 }, { n: 2, outcomes: YES_NO, money: 5 }, { n: 3, outcomes: YES_NO, money: 5, from: false }]);
  const answers = (body: unknown) => (globalThis.fetch = async (url) => (assert.equal(String(url), "https://deep.seer.pm/list"), Response.json(body)));
  const row = (n: number, of = n) => ({ id: market(n).toLowerCase(), wrappedTokens: [0, 1, 2].map((slot) => token(of, slot)) });
  answers({ markets: [row(2), row(1), row(2)] });
  const soon = contest({ list: "https://deep.seer.pm/list", until: 4_000_000_000 });
  const f = await contestMarkets(w.chain.client, soon);
  assert.deepEqual([numbers(f), f.note], [[2, 1], "The contest's own site takes trades until 2 October 2096, 07:06 UTC. The markets stay open after that."]);
  answers({ markets: [row(1), row(3)] });
  assert.match((await contestMarkets(w.chain.client, { ...soon, until: 1_600_000_000 })).note!, /^1 of its 2 markets is left out: it cannot be traded by this bot\. The contest's own site stopped taking trades on 13 September 2020/);
  // every market on Base has a namesake on Optimism, and only its tokens tell which of the two the site means
  answers({ markets: [row(1), { ...row(2), wrappedTokens: row(2).wrappedTokens.map((t) => t.toLowerCase()) }] });
  assert.deepEqual(numbers(await contestMarkets(w.chain.client, soon)), [1, 2]);
  answers({ markets: [row(1), row(2, 9)] });
  await no(contestMarkets(w.chain.client, soon), /^The contest's site lists a market at 0x0+2 with other tokens than the market there on Optimism has, so nothing was taken\. Open the ones you want on app\.seer\.pm and paste the links of their pages\.$/);
  for (const wrong of [{}, null, { markets: [] }, { markets: [{ ...row(1), id: "0x12" }] }, { markets: [row(1), { id: market(2) }] }, { markets: [null] }, { markets: "all" }]) {
    answers(wrong);
    await assert.rejects(contestMarkets(w.chain.client, soon), (e: Error) => !(e instanceof NoGroup) && /not a list of markets/.test(e.message), JSON.stringify(wrong));
  }
});

test("the link of the market a contest hangs on means the contest", async () => {
  const [old] = CONTESTS.filter((c) => c.state === "replaced");
  await no(around(world(10, []).chain.client, 10, old.root!, "any"), /made it again/);
  assert.equal(contestUnder(10, old.root!.toLowerCase() as Address)?.id, old.id);
  assert.equal(contestUnder(8453, old.root!), undefined, "the same address is another market on Base");
  assert.equal(new Set(CONTESTS.map((c) => c.id)).size, CONTESTS.length);
  for (const c of CONTESTS) assert.ok(c.state === "over" ? !c.root && !c.list : !c.root !== !c.list, c.id);
});

test("markets a site lists itself are taken together", async () => {
  const w = world(10, [{ n: 1, outcomes: YES_NO, money: 5 }, { n: 2, outcomes: YES_NO, parent: 1, slot: 0 }]);
  const f = await allOf(w.chain.client, 10, [market(1), market(2)], { id: "lab:x", name: "X" }, "that set");
  assert.deepEqual([numbers(f), f.group?.id, f.left], [[1], "lab:x", 1]);
  await no(allOf(w.chain.client, 10, [market(2)], { id: "lab:x", name: "X" }, "that set"), /^Nothing in that set can be traded now: its only market has no money in its pools\./);
});

// ---------------------------------------------------------------- whether anybody trades it

const bare = (tokens: Address[], own: Address, collateral = own) => ({ collateral, levels: [{ tokens, own }] }) as unknown as Path;

test("money in any pool Seer's markets have counts, and only money at the price", async () => {
  const [t, own, root] = [addr(1), addr(2), addr(3)], pool = (o: Partial<FakePool>): FakePool => ({ token: t, quote: own, price: 0.5, ...o });
  const has = async (...pools: FakePool[]) => await traded(withPools(world(10, []).chain, 10, pools).client, 10, [bare([addr(9)], own, root), bare([addr(8), t], own, root)]);
  for (const quote of [own, root]) {
    for (const tier of [100, 500, 3000, 10_000]) assert.deepEqual(await has(pool({ quote, tier })), [false, true], tier + " " + quote);
    assert.deepEqual(await has(pool({ quote, v4: true })), [false, true], "a hooked pool");
  }
  assert.deepEqual(await has(pool({ liquidity: 0n })), [false, false], "a pool in which nothing is left");
  assert.deepEqual(await has(pool({ holds: [0n, 5n * 10n ** 15n] })), [false, false], "nothing to buy, and half a cent of money");
  assert.deepEqual(await traded(world(10, []).chain.client, 10, []), []);
});

test("a hooked pool is found by the name the exchange gives it", async () => {
  // two pools as they stand on the chain (2026-12-23)
  for (const [id, state, t, money, pool] of [
    [10, V4, "0xB669ecd5eE8D505Bf6555e9534Efb0c88cE790ff", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0", "0x2bd471a6ad6b18f542cd06bc1d35fd700f4cba0ce6fd112fddd0a5a90ac52da5"],
    [8453, "0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71", "0x546E6Fa9f7EB37024804837D3FD88Dc4bE5b02DD", "0x5875eEE11Cf8398102FdAd704C9E96607675467a", "0x86be2172c3c2c0c7320242554bbf9055893e8a1b5b636618c89d22ae84162c5f"],
  ] as const) {
    const { client, table } = withPools(world(id, []).chain, id, []);
    table[state + ".getLiquidity"] = (asked: string) => (asked === pool ? 1n : 0n);
    table[state + ".getSlot0"] = (asked: string) => (asked === pool ? [2n ** 96n, 0, 0, 100] : [0n, 0, 0, 0]);
    assert.deepEqual(await traded(client, id, [bare([t], money), bare([money], t), bare([addr(5)], money)]), [true, true, false]);
  }
});

test("an exchange that does not answer has not said that there is no money", async () => {
  const w = world(100, [{ n: 1, outcomes: YES_NO, money: 5 }]);
  delete w.chain.table[SWAPR + ".poolByPair"];
  await assert.rejects(around(w.chain.client, 100, market(1), "any"), /did not say what is in its pools/);
  // half an answer: the pool is there, and what is in it stays unknown
  const half = world(100, [{ n: 1, outcomes: YES_NO, money: 5 }]);
  delete half.chain.table[addr(2_000_000) + ".liquidity"];
  await assert.rejects(around(half.chain.client, 100, market(1), "any"), (e: Error) => !(e instanceof NoGroup) && /did not say what is in its pools/.test(e.message));
  const v4 = world(10, [{ n: 1, outcomes: YES_NO }]);
  delete v4.chain.table[V4 + ".getLiquidity"];
  await assert.rejects(around(v4.chain.client, 10, market(1), "any"), /did not say what is in its pools/);
  // the same for the sessions of Foresight: without its list, a session would get another id
  const session = world(100, SESSION);
  delete session.chain.table[FORESIGHT + ".sessionCount"];
  await assert.rejects(around(session.chain.client, 100, market(1), "session"), (e: Error) => !(e instanceof NoGroup) && /did not say which sessions there are/.test(e.message));
  w.chain.down = (request) => !/allMarkets|parent/.test(request);
  await withoutPauses(() => assert.rejects(around(w.chain.client, 100, market(1), "any"), (e: Error) => !(e instanceof NoGroup) && /RPC failed after/.test(e.message)));
});

// ---------------------------------------------------------------- outages

test("whatever the chain or the site does not answer, the whole is taken or nothing, or it is said what is not known", async () => {
  // (tried with all kinds of links on 2026-12-24, which takes most of a minute)
  const late = parts().map((m) => ({ ...m, unlisted: m.n === 3 })), whole = (f: Found) => JSON.stringify([numbers(f), f.group, f.left, f.note]);
  const all: Array<[string, ChainId, Put[], (w: World) => Promise<Found>]> = [
    ["a question with a part that the site lacks", 100, late, (w) => around(w.chain.client, 100, market(1), "any")],
    ["a contest with a market that the site lacks", 10, [{ n: 1, outcomes: YES_NO }, { n: 2, outcomes: YES_NO, parent: 1, money: 5 }, { n: 3, outcomes: YES_NO, parent: 1, money: 5, unlisted: true }], (w) => contestMarkets(w.chain.client, contest({ root: market(1) }))],
  ];
  await withoutPauses(async () => {
    for (const [what, id, markets, read] of all) {
      const w = world(id, markets), right = whole(await read(w)), facts = new Set(w.chain.reads);
      const cut = async (where: string, spoil: (w: World) => void) => {
        const it = world(id, markets);
        spoil(it);
        const f = await read(it).catch((e: Error) => e);
        if (f instanceof Error) assert.ok(!(f instanceof NoGroup), what + ", " + where + ": " + f.message);
        else if (whole(f) !== right) assert.match(f.note ?? "", /^It could not be found out just now whether this question goes on in other markets\./, what + ", " + where + ": " + whole(f));
      };
      assert.ok(facts.size > 10, what + " rests on " + facts.size + " facts");
      for (const fact of facts) await cut("without " + fact, (it) => (it.chain.down = (_, reads) => reads.includes(fact)));
      for (let k = 1; k <= w.asked.length; k++) await cut("the site silent from question " + k + " on", (it) => (it.silentFrom = k));
    }
  });
});
