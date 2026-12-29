import "./no-network.js";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { SEER_INDEX, type ChainId } from "../src/config.js";
import { CONTESTS } from "../src/contests.js";
import { communitySays, judgeState, whyNot, type MarketState } from "../src/market-state.js";
import { readStandings } from "../src/path.js";
import type { Verification } from "../src/seer-api.js";
import { readSnapshots } from "../src/snapshot.js";
import { withoutPauses, type FakeChain } from "./fake-chain.js";
import { E18, fakeSeer, INVALID, market, TOO_SOON, withPools, type FakeMarket, type FakeQuestion } from "./fake-seer.js";

const offline = globalThis.fetch;
afterEach(() => void (globalThis.fetch = offline));

/** 25 December 2026, 10:00 UTC */
const NOW = Date.UTC(2026, 11, 25, 10) / 1000, DAY = 86_400;
/** What is said of the last of these markets, with the chain's clock at NOW. */
async function said(chain: ChainId, markets: FakeMarket[], ...listed: [Verification | "nothing" | undefined] | []): Promise<MarketState> {
  const seer = fakeSeer(chain, markets);
  seer.now = NOW;
  return judgeState((await readStandings(seer.client, chain, [market(markets.at(-1)!.n)]))[0], listed.length ? listed[0] : "nothing");
}
const codes = (s: MarketState) => s.notes.map((n) => n.level + " " + n.code);
/** The same as the commands ask for it: in the snapshot. These markets have no pools. An Error stands in place of one that cannot be judged. */
const readStates = async (seer: FakeChain, chain: ChainId, markets: number[]) => (await readSnapshots(withPools(seer, chain, []).client, chain, markets.map(market))).map((s) => (s instanceof Error ? s : s.state));
/** The state of one market. */
async function readState(seer: FakeChain, chain: ChainId, n: number): Promise<MarketState> {
  const [s] = await readStates(seer, chain, [n]);
  if (s instanceof Error) throw s;
  return s;
}
const yesNo = (q: FakeQuestion = {}, more: Partial<FakeMarket> = {}): FakeMarket => ({ n: 1, outcomes: ["Yes", "No"], questions: [q], ...more });
const range = (q: FakeQuestion = {}, more: Partial<FakeMarket> = {}): FakeMarket => ({ n: 1, outcomes: ["DOWN", "UP"], template: 1, low: 0n, high: 100n * E18, questions: [q], ...more });

// ---------------------------------------------------------------- a contest that was made again

test("in a contest that Seer made again nothing is opened, on any level of the old one", async () => {
  const seer = fakeSeer(10, [yesNo(), yesNo({}, { n: 2, parent: 1 }), yesNo({}, { n: 3, parent: 2 })]);
  const root = CONTESTS.find((c) => c.state === "replaced")!.root!;
  for (const s of await readStandings(seer.client, 10, [market(1), market(2), market(3)])) {
    assert.deepEqual(codes(judgeState(s, "nothing")), [], "a market like it, elsewhere");
    const under = { ...s, levels: [{ ...s.levels[0], market: root }, ...s.levels.slice(1)] }, old = judgeState(under, "nothing");
    assert.deepEqual([codes(old), old.stop], [["stop replaced"], true]);
    assert.match(whyNot(old, false)!, /another one with the same name, and that is the right one\. Nothing is opened here\. What you hold can still be sold, merged and redeemed\.$/);
    assert.deepEqual(codes(judgeState({ ...under, chainId: 8453 }, "nothing")), [], "the same address on another chain is another market");
  }
});

// ---------------------------------------------------------------- the market's own question

test("a market nobody has answered is open, before and after the time it can be answered from", async () => {
  const early = await said(100, [yesNo({ opens: NOW + 40 * DAY })]);
  assert.deepEqual([early.notes, early.stop, early.ask, early.type, early.opensAt], [[], false, false, "categorical", NOW + 40 * DAY]);
  assert.equal(early.oracle, "Nobody can answer before 3 February 2027, 10:00 UTC.");
  assert.equal((await said(100, [yesNo({ opens: NOW - DAY })])).oracle, "Nobody has answered yet.");
  assert.equal((await said(100, [yesNo({ opens: 0 })])).oracle, "Nobody has answered yet.");
});

test("a standing answer comes with its bond, the time it is final, and what it takes to change it", async () => {
  const s = await said(100, [yesNo({ answer: 0n, bond: 10n * E18, finalAt: NOW + DAY })]);
  assert.equal(s.oracle, 'Somebody answered "Yes" and put 10 xDAI behind it. That is final on 26 December 2026, 10:00 UTC, unless somebody puts at least 20 xDAI behind another answer before.');
  assert.deepEqual(codes(s), ["ask answered"]);
  assert.match((await said(10, [yesNo({ answer: 1n, bond: 5n * 10n ** 15n, finalAt: NOW + 1 })])).oracle, /answered "No" and put 0\.005 ETH behind it\. .* at least 0\.01 ETH/);
  assert.match((await said(100, [yesNo({ answer: INVALID, finalAt: NOW + DAY })])).oracle, /^Somebody answered Invalid and put/);
});

test("an answer whose time is over is final, also when nobody has recorded it", async () => {
  for (const finalAt of [NOW, NOW - DAY]) {
    const s = await said(8453, [yesNo({ answer: 1n, finalAt })]);
    assert.deepEqual([codes(s), s.stop], [["stop final"], true]);
    assert.equal(s.oracle, 'The answer is final: "No". Only the payout still has to be recorded.');
  }
});

test("a dispute holds the answer up, whatever its time says", async () => {
  const s = await said(10, [yesNo({ answer: 0n, finalAt: NOW - DAY, disputed: true })]);
  assert.deepEqual([codes(s), s.stop, s.ask], [["ask disputed"], false, true]);
  assert.equal(s.oracle, "The answer is disputed and waits for Kleros' court. Before that it was \"Yes\".");
});

test("too early to tell decides nothing; closed as asked too early, nothing can be paid", async () => {
  const s = await said(100, [yesNo({ answer: TOO_SOON, finalAt: NOW + DAY })]);
  assert.deepEqual([codes(s), s.stop, s.ask], [["note too-early"], false, false]);
  const closed = await said(100, [yesNo({ answer: TOO_SOON, finalAt: NOW - DAY })]);
  assert.deepEqual([codes(closed), closed.ask], [["ask asked-too-early"], true]);
  assert.match(closed.oracle, /^The oracle closed this question as asked too early\./);
  // asked again: the new question is what counts, and it has no answer
  assert.deepEqual((await said(100, [yesNo({ again: true })])).notes, []);
});

test("settled: what is paid, in the words of its kind", async () => {
  const oracle = async (m: FakeMarket) => {
    const s = await said(10, [m]);
    assert.deepEqual([codes(s), s.stop], [["stop settled"], true]);
    assert.match(s.notes[0].text, /Only redeeming is left\.$/);
    return s.oracle;
  };
  assert.equal(await oracle(yesNo({}, { payouts: [1, 0, 0] })), 'This market is settled: "Yes" won.');
  assert.equal(await oracle(yesNo({}, { payouts: [0, 0, 1] })), "This market is settled: it ended as Invalid.");
  assert.equal(await oracle(range({}, { payouts: [1, 3, 0] })), "This market is settled: it pays UP 75% and DOWN 25%.");
  assert.equal(await oracle(range({}, { payouts: [0, 1, 0] })), "This market is settled: UP won.");
  assert.equal(await oracle({ n: 1, outcomes: ["a", "b", "c"], template: 3, payouts: [1, 0, 1, 0] }), 'This market is settled: it pays "a" and "c" in equal parts.');
  assert.equal(await oracle({ n: 1, outcomes: [..."abcdefg"], template: 1, questions: Array(7).fill({}), payouts: [40, 20, 10, 9, 8, 7, 6, 0] }), 'This market is settled: it pays "a" 40%, "b" 20%, "c" 10%, "d" 9%, "e" 8% and 2 more.');
});

test("a number market: DOWN and UP go by their slot, and an answer says what it pays", async () => {
  const s = await said(100, [range({ answer: 60n * E18, finalAt: NOW + DAY })]);
  assert.match(s.oracle, /^Somebody answered 60 \(pays UP 60% and DOWN 40%\) and put 10 xDAI behind it\./);
  assert.match((await said(100, [range({ answer: 250n * E18, finalAt: NOW + DAY })])).oracle, /answered 250 \(pays UP\)/);
  const swapped = await said(100, [range({ answer: 250n * E18, finalAt: NOW + DAY }, { outcomes: ["UP", "DOWN"] })]);
  assert.match(swapped.oracle, /answered 250 \(pays UP\)/);
  assert.deepEqual(codes(swapped), ["ask answered", "note names-swapped"]);
  assert.match(swapped.notes[1].text, /the first outcome is called "UP", but it is the one that pays when the number is LOW/);
  assert.deepEqual(codes(await said(100, [range({}, { outcomes: ["Higher", "Lower"] })])), ["note names-swapped"]);
  assert.deepEqual(codes(await said(100, [range({}, { outcomes: ["Lower", "Higher"] })])), []);
});

test("a range that was stored without decimals: nobody opens anything", async () => {
  const s = await said(100, [range({}, { low: 45n, high: 55n })]);
  assert.deepEqual([codes(s), s.stop], [["stop no-decimals"], true]);
  assert.match(s.notes[0].text, /^The range of this market \(45 to 55\) was stored without the 18 decimals that answers have\. Half of the settled markets/);
  assert.deepEqual(codes(await said(100, [range({}, { low: 0n, high: 10n ** 10n })])), ["stop no-decimals"]);
  assert.deepEqual(codes(await said(100, [range({}, { low: 0n, high: 10n ** 10n + 1n })])), [], "a very small number that was stored rightly");
  // the same one level up: that level decides whether this one is paid
  const child = await said(100, [range({}, { low: 1n, high: 2n }), yesNo({}, { n: 2, parent: 1, slot: 1 })]);
  assert.deepEqual([codes(child), child.stop], [["stop no-decimals"], true]);
  assert.match(child.notes[0].text, /^The market above this one asks for a number, and its range \(1 to 2\)/);
  // several numbers have no range at all
  assert.deepEqual(codes(await said(100, [{ n: 1, outcomes: ["a", "b"], template: 1, questions: [{}, {}] }])), []);
});

test("a range so wide that Seer's contracts cannot calculate the payout: nobody opens anything", async () => {
  // 0xE1b799837D1955D473EE51e2Bf2fdd0abA481670 on Gnosis goes up to 1e75. Simulated with it on 2026-12-23: DOWN won, and redeeming it failed.
  const s = await said(100, [range({}, { high: 10n ** 75n })]);
  assert.deepEqual([codes(s), s.stop], [["stop too-wide"], true]);
  assert.match(s.notes[0].text, /^The range of this market is so wide that Seer's contracts cannot calculate with it\. Tokens that win there cannot be turned into money\.$/);
  // 0x433E687F76D76CA2CA7a4f36113cE81ea941A0c8 goes up to 1e43, and there a billion tokens can be cashed in (simulated on 2026-12-24)
  assert.deepEqual(codes(await said(100, [range({}, { high: 10n ** 43n })])), []);
  assert.deepEqual(codes(await said(100, [range({}, { low: 5n, high: 5n + (1n << 160n) })])), []);
  assert.deepEqual(codes(await said(100, [range({}, { low: 5n, high: 6n + (1n << 160n) })])), ["stop too-wide"]);
  // one level up it is the same, and there it stays so when the answer is known
  const child = yesNo({}, { n: 2, parent: 1, slot: 0 });
  assert.match((await said(100, [range({}, { high: 10n ** 75n }), child])).notes[0].text, /^The market above this one asks for a number, and its range is so wide/);
  assert.deepEqual(codes(await said(100, [range({ answer: 5n, finalAt: NOW - DAY }, { high: 10n ** 75n, payouts: [2 ** 200, 5, 0] }), child])), ["stop too-wide"]);
  assert.deepEqual(codes(await said(100, [range({ answer: 0n, finalAt: NOW - DAY }, { high: 10n ** 75n, payouts: [1, 0, 0] }), child])), [], "at an end of the range the payout is a whole one");
});

test("a market whose texts make the oracle show other options than Seer does: nobody opens anything", async () => {
  // 0xB8E13Ee30CB1566354D32007b8b8d8F5B4E27C9C on Gnosis: "Yes" was picked from the oracle's list, which was turned around, and "No" was paid
  const turned: FakeMarket["behind"] = ['misc", "outcomes": ["No", "Yes"], "x": "', "en_US"], s = await said(100, [yesNo({}, { behind: turned })]);
  assert.deepEqual([codes(s), s.stop], [["stop asked-otherwise"], true]);
  assert.equal(s.notes[0].text, "This market has signs in its texts that make the oracle's page show other options or another question than Seer does. So the wrong outcome can be paid.");
  const tricks: Array<Partial<FakeMarket>> = [
    { behind: ["misc", 'en", "outcomes": ["No", "Yes"], "x": "'] },
    { name: 'Will it rain?\u241f"No","Yes"\u241fmisc\u241fen' },
    { outcomes: ['Yes","Maybe', "No"] },
    { outcomes: ["Yes\\", "No"] },
    { outcomes: ["Yes", 'No"\u241fmisc\u241fen'] },
  ];
  for (const t of tricks) assert.deepEqual(codes(await said(100, [yesNo({}, t)])), ["stop asked-otherwise"], JSON.stringify(t));
  assert.deepEqual(codes(await said(10, [range({}, { behind: ['misc", "decimals": 0, "x": "', "en"] })])), ["stop asked-otherwise"], "a number read without its 18 decimals is almost nothing");
  assert.deepEqual(codes(await said(10, [range({}, { questions: [{}, {}], behind: ['misc", "title": "Another question', "en"] })])), ["stop asked-otherwise"]);
  assert.deepEqual(codes(await said(1, [yesNo({}, { from: /binary/, behind: turned })])), ["stop asked-otherwise"], "a proposal");
  // one level up it is the same, until that one is settled
  const child = yesNo({}, { n: 2, parent: 1 }), above = await said(100, [yesNo({}, { behind: turned }), child]);
  assert.deepEqual(codes(above), ["stop asked-otherwise"]);
  assert.match(above.notes[0].text, /^The market above this one has signs in its texts/);
  assert.deepEqual(codes(await said(100, [yesNo({ answer: 0n, finalAt: 1 }, { behind: turned, payouts: [1, 0, 0] }), child])), []);
  // quotes that were escaped as they should be, and one in the title, which 73 real markets have: it only spoils the oracle's page
  for (const fine of [{ outcomes: ['The \\"big\\" one', "No"] }, { name: 'What will "4 Main Street" cost?' }, { name: "A title\nin two lines" }]) assert.deepEqual(codes(await said(100, [yesNo({}, fine)])), [], JSON.stringify(fine));
});

test("two outcomes with one name: nobody can say which of them an answer means, so nobody opens anything", async () => {
  // 0xF9b829Ee39ac2219aDBCBec8170D25A6dD417668 on Gnosis has "Movie F" twice
  const s = await said(100, [yesNo({}, { outcomes: ["Movie E", "Movie F", "Movie F"] })]);
  assert.deepEqual([codes(s), s.stop], [["stop same-names"], true]);
  assert.equal(s.notes[0].text, 'This market has two outcomes called "Movie F". Nobody can say which of them an answer means, so the wrong one can be paid.');
  // a capital letter, a space, a sign that nobody sees or a letter of another alphabet is no difference, and neither is an "Invalid" of the maker's own beside the real one
  for (const last of ["yes", "Yes ", "Yes\u200b", "Y\u0435s", "\uff39es", "Invalid"]) for (const template of [2, 3]) assert.deepEqual(codes(await said(100, [yesNo({}, { outcomes: ["Yes", "No", last], template })])), ["stop same-names"], JSON.stringify(last));
  for (const none of ["", "\u200b"]) assert.match((await said(100, [yesNo({}, { outcomes: ["Yes", none, "No"] })])).notes[0].text, /^This market has an outcome without a name\./);
  // it hangs on one of the two, until it is known which one won
  const child = yesNo({}, { n: 2, parent: 1, slot: 1 }), above = await said(100, [yesNo({}, { outcomes: ["Yes", "Yes"] }), child]);
  assert.deepEqual(codes(above), ["stop same-names"]);
  assert.match(above.notes[0].text, /^The market above this one has two outcomes called "Yes"\./);
  assert.deepEqual(codes(await said(100, [yesNo({ answer: 1n, finalAt: 1 }, { outcomes: ["Yes", "Yes"], payouts: [0, 1, 0] }), child])), []);
  // a number is a number, whatever the two sides are called
  for (const questions of [[{}], [{}, {}]]) assert.deepEqual(codes(await said(100, [range({}, { outcomes: ["Price", "Price"], questions })])), []);
});

test("a question longer than the bot reads is left to a person, because its end can hold the rule", async () => {
  const s = await said(100, [yesNo({}, { name: "Will it rain in Paris on 1 March 2027? " + "It is measured at Montsouris. ".repeat(40) + "Answer No if it rains." })]);
  assert.deepEqual([codes(s), s.stop, s.ask], [["ask cut-short"], false, true]);
  assert.equal(s.notes[0].text, "The question of this market, or one of its outcomes, is longer than this bot reads, and what decides it can stand at the end. Read all of it on Seer's page first.");
  assert.deepEqual([codes(await said(100, [yesNo({}, { name: "x".repeat(1000) })])), codes(await said(100, [yesNo({}, { name: "x".repeat(1001) })]))], [[], ["ask cut-short"]]);
  assert.deepEqual(codes(await said(1, [yesNo({}, { from: /binary/, name: "x".repeat(1001) })])), ["ask cut-short"], "a proposal");
  // an outcome can turn round at its end as well
  assert.deepEqual([codes(await said(100, [yesNo({}, { outcomes: ["Yes", "x".repeat(120)] })])), codes(await said(100, [yesNo({}, { outcomes: ["Yes", "x".repeat(121)] })])), codes(await said(1, [yesNo({}, { from: /categorical/, outcomes: ["A", "B", "x".repeat(121)] })]))], [[], ["ask cut-short"], ["ask cut-short"]]);
  const child = yesNo({}, { n: 2, parent: 1 }), long = { name: "x".repeat(1001) };
  assert.match((await said(100, [yesNo({}, long), child])).notes[0].text, /^The question of the market above this one, or one of its outcomes, is longer/);
  assert.deepEqual(codes(await said(100, [yesNo({ answer: 0n, finalAt: 1 }, { ...long, payouts: [1, 0, 0] }), child])), []);
});

test("several questions: some answered means much is known, all answered means they decide together", async () => {
  const many = (...questions: FakeQuestion[]) => said(10, [{ n: 1, outcomes: ["a", "b", "c"], template: 1, questions }]);
  const later = { answer: 5n * E18, finalAt: NOW + 2 * DAY }, over = { answer: 15n * E18, finalAt: NOW - DAY };
  const some = await many(over, later, {});
  assert.deepEqual(codes(some), ["ask answered"]);
  assert.equal(some.oracle, "2 of the 3 questions behind this market are answered. The last of these answers is final on 27 December 2026, 10:00 UTC. So much of its result is known already.");
  assert.match((await many(over, over, {})).oracle, /^2 of the 3 questions behind this market are answered for good\. /);
  const all = await many(over, later, { answer: INVALID, finalAt: NOW + DAY });
  assert.equal(all.oracle, 'All 3 questions behind this market are answered: it would pay "a" 75% and "b" 25%. That is final on 27 December 2026, 10:00 UTC, unless somebody puts more behind another answer before.');
  assert.deepEqual(codes(await many(over, over, over)), ["stop final"]);
  assert.match((await many({ answer: 0n, finalAt: 1 }, { answer: INVALID, finalAt: 1 }, { answer: 0n, finalAt: 1 })).oracle, /^The answer is final: Invalid\./);
  assert.deepEqual(codes(await many(over, { answer: 1n, finalAt: 1, disputed: true }, over)), ["ask disputed"]);
  assert.match((await many(over, over, { answer: TOO_SOON, finalAt: 1 })).oracle, /closed one of the questions behind this market as asked too early/);
});

test("a question that nobody can answer for years ties the money up", async () => {
  assert.deepEqual(codes(await said(100, [yesNo({ opens: NOW + 3 * 365 * DAY + 1 })])), ["ask far"]);
  assert.deepEqual(codes(await said(100, [yesNo({ opens: NOW + 3 * 365 * DAY })])), []);
  const child = await said(100, [yesNo({ opens: NOW + 2000 * DAY }), yesNo({}, { n: 2, parent: 1 })]);
  assert.deepEqual(codes(child), ["ask far"]);
  assert.match(child.notes[0].text, /^The question above this one can only be answered from 16 June 2032 on\./);
});

test("a question that takes no answer without a fortune behind it may never get one", async () => {
  const s = await said(8453, [yesNo({ least: 10n * E18 })]);
  assert.deepEqual([codes(s), s.stop, s.ask], [["ask big-bond"], false, true]);
  assert.equal(s.notes[0].text, "Whoever answers this question at the oracle has to put at least 10 ETH behind the answer. Few people would, and until somebody does, this market pays nothing.");
  assert.deepEqual(codes(await said(1, [yesNo({ least: E18 })])), [], "for 1 ETH answers do come");
  assert.deepEqual([codes(await said(100, [yesNo({ least: 1000n * E18 })])), codes(await said(100, [yesNo({ least: 1001n * E18 })]))], [[], ["ask big-bond"]]);
  // somebody put it up
  assert.deepEqual(codes(await said(8453, [yesNo({ least: 10n * E18, answer: 0n, bond: 10n * E18, finalAt: NOW + DAY })])), ["ask answered"]);
  // the money comes back only when the question above has its answer too
  const child = yesNo({}, { n: 2, parent: 1 });
  assert.match((await said(10, [yesNo({ least: 10n * E18 }), child])).notes[0].text, /^Whoever answers the question above this one at the oracle/);
  assert.deepEqual(codes(await said(10, [yesNo({ least: 10n * E18, answer: 0n, finalAt: 1 }, { payouts: [1, 0, 0] }), child])), []);
  assert.deepEqual(codes(await said(10, [yesNo({ answer: 1n, finalAt: 1 }, { payouts: [0, 1, 0] }), yesNo({ least: 10n * E18 }, { n: 2, parent: 1 })])), ["stop dead"]);
});

test("a kind of question this bot does not know: nobody opens anything, and what it says is still told", async () => {
  const s = await said(100, [yesNo({ answer: 0n, finalAt: NOW + DAY }, { template: 7 })]);
  assert.deepEqual([codes(s), s.type, s.stop], [["stop unknown-kind", "ask answered"], undefined, true]);
  assert.match(s.oracle, /^Somebody answered something this bot cannot read and put 10 xDAI behind it\./);
});

// ---------------------------------------------------------------- the markets above

/** 1 (a, b, c) above 2 (Yes, No) above 3 (Yes, No); each depends on slot 1. */
const chain3 = (top: Partial<FakeMarket> = {}, middle: Partial<FakeMarket> = {}, own: Partial<FakeMarket> = {}): FakeMarket[] => [
  { n: 1, outcomes: ["a", "b", "c"], ...top },
  { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 1, ...middle },
  { n: 3, outcomes: ["Yes", "No"], parent: 2, slot: 1, ...own },
];

test("worthless when a level above went another way, near or far, and that comes before everything else", async () => {
  const near = await said(10, chain3({}, { payouts: [1, 0, 0] }));
  assert.deepEqual([codes(near), near.stop], [["stop dead"], true]);
  assert.equal(near.notes[0].text, 'The market above this one is settled, and "No", which this one depends on, got nothing there. So the tokens of this market will never pay anything.');
  const far = await said(10, chain3({ payouts: [1, 0, 0, 0] }, {}, { questions: [{ opens: NOW + 2000 * DAY }] }));
  assert.deepEqual(codes(far), ["stop dead"]);
  assert.match(far.notes[0].text, /^A market further up is settled, and "b", which this one depends on, got nothing there\./);
  // settled for it: nothing to say
  assert.deepEqual(codes(await said(10, chain3({ payouts: [0, 1, 0, 0] }, { payouts: [0, 1, 0] }))), []);
  const both = await said(10, chain3({ payouts: [1, 0, 0, 0] }, {}, { payouts: [1, 0, 0] }));
  assert.deepEqual(codes(both), ["stop settled"]);
  assert.match(both.notes[0].text, /"Yes" won\. But it depends on an outcome that did not happen, so its tokens are worth nothing\.$/);
});

test("a level above that is answered against this one: ask while it can change, stop when it cannot", async () => {
  const wait = await said(10, chain3({}, { questions: [{ answer: 0n, finalAt: NOW + DAY }] }));
  assert.deepEqual([codes(wait), wait.stop, wait.ask], [["ask above-against"], false, true]);
  assert.equal(wait.notes[0].text, 'The market above this one is answered against "No", which this one depends on: "Yes". If that stays so until 26 December 2026, 10:00 UTC, this market\'s tokens pay nothing.');
  const final = await said(10, chain3({ questions: [{ answer: 2n, finalAt: NOW - 1 }] }));
  assert.deepEqual([codes(final), final.stop], [["stop above-against"], true]);
  assert.equal(final.notes[0].text, 'A market further up is answered against "b", which this one depends on: "c". That is final, so this market\'s tokens pay nothing.');
  const invalid = await said(10, chain3({}, { questions: [{ answer: INVALID, finalAt: NOW + DAY }] }));
  assert.match(invalid.notes[0].text, /depends on: Invalid\./);
});

test("a level above that is answered for this one, in dispute, or closed", async () => {
  const good = await said(10, chain3({ questions: [{ answer: 1n, finalAt: NOW + DAY }] }, { questions: [{ answer: 1n, finalAt: NOW - DAY }] }));
  assert.deepEqual(codes(good), ["note above-for", "note above-for"]);
  assert.equal(good.notes[0].text, 'The market above this one is answered "No", for good. This one depends on "No".');
  assert.equal(good.notes[1].text, 'A market further up is answered "b", final on 26 December 2026, 10:00 UTC if it stays so. This one depends on "b".');
  const court = await said(10, chain3({}, { questions: [{ answer: 1n, finalAt: 1, disputed: true }] }));
  assert.deepEqual([codes(court), court.ask], [["ask above-open"], true]);
  assert.match(court.notes[0].text, /is in dispute and waits for Kleros' court\. This one pays only if that one ends as "No"\.$/);
  // in dispute, and the last answer was against it: that is the worse news
  assert.deepEqual(codes(await said(10, chain3({}, { questions: [{ answer: 0n, finalAt: 1, disputed: true }] }))), ["ask above-against"]);
  const closed = await said(10, chain3({}, { questions: [{ answer: TOO_SOON, finalAt: 1 }] }));
  assert.deepEqual([codes(closed), closed.ask], [["ask above-open"], true]);
  assert.match(closed.notes[0].text, /closed by the oracle as asked too early/);
});

test("above several numbers, one number is enough to know that its outcome gets nothing", async () => {
  const top = (...questions: FakeQuestion[]) => said(10, [{ n: 1, outcomes: ["a", "b", "c"], template: 1, questions }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 1 }]);
  const none = await top({}, { answer: 0n, finalAt: NOW + DAY }, {});
  assert.deepEqual([codes(none), none.stop], [["ask above-against"], false]);
  assert.match(none.notes[0].text, /^The market above this one is answered against "b", which this one depends on\. If that stays so until 26 December 2026/);
  assert.deepEqual(codes(await top({}, { answer: INVALID, finalAt: NOW - DAY }, {})), ["stop above-against"]);
  assert.deepEqual(codes(await top({}, { answer: 7n, finalAt: NOW - DAY }, {})), []);
  assert.deepEqual(codes(await top({ answer: 7n, finalAt: NOW + DAY }, {}, {})), []);
  // all of them together: "b" gets a part
  assert.deepEqual(codes(await top({ answer: 7n, finalAt: 1 }, { answer: 1n, finalAt: 1 }, { answer: 0n, finalAt: 1 })), ["note above-for"]);
});

test("hanging on Invalid of several numbers: a single 0 does not decide against it", async () => {
  const s = await said(10, [{ n: 1, outcomes: ["a", "b"], template: 1, questions: [{ answer: 0n, finalAt: 1 }, {}] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 2 }]);
  assert.deepEqual(codes(s), []);
});

// ---------------------------------------------------------------- where it comes from, and what the community says

test("a market from the test factory, and a proposal the router cannot split: closing only, in one sentence", async () => {
  const s = await said(100, [yesNo({}, { from: /^test$/ })]);
  assert.deepEqual([codes(s), s.stop], [["stop leave-only"], true]);
  assert.match(s.notes[0].text, /^This market comes from Seer's test site, .* What you hold can still be sold, merged and redeemed\.$/);
  const old = await said(100, [yesNo({}, { from: /first version/ })]);
  assert.match(old.notes[0].text, /^This proposal comes from a futarchy factory that Seer no longer uses/);
});

test("a market paid in Circles' money has no price in dollars, and says so at any depth", async () => {
  const s = await said(100, [yesNo({}, { from: /Circles/ })]);
  assert.deepEqual([codes(s), s.stop, s.ask], [["note no-dollar-price"], false, false]);
  assert.match(s.notes[0].text, /^This market is paid in s-gCRC \(Circles\)\..* only when you approve each trade yourself/);
  assert.deepEqual(codes(await said(100, [yesNo({}, { from: /Circles/ }), yesNo({}, { n: 2, parent: 1, from: /Circles/ })])), ["note no-dollar-price"]);
});

test("a proposal: Yes and No, several answers, and a child of one", async () => {
  const s = await said(100, [yesNo({ answer: INVALID, finalAt: NOW + DAY }, { from: /binary/ })]);
  assert.equal(s.type, "futarchy");
  assert.match(s.oracle, /^Somebody answered "No" and put/, "an invalid answer pays No here");
  const several = await said(100, [{ n: 1, from: /categorical/, outcomes: ["a", "b", "c"], questions: [{ answer: 2n, finalAt: NOW + DAY }] }, { n: 2, from: /categorical/, outcomes: ["d", "e", "f"], parent: 1, slot: 1 }]);
  assert.deepEqual(codes(several), ["ask above-against"]);
  assert.match(several.notes[0].text, /against "b", which this one depends on: "c"/);
  assert.match((await said(100, [{ n: 1, from: /categorical/, outcomes: ["a", "b", "c"], payouts: [0, 0, 1, 0] }])).oracle, /"c" won/);
});

test("what the community says of a market is told while it is open", async () => {
  const one = async (listed: Verification | "nothing" | undefined) => codes(await said(100, [yesNo()], listed));
  assert.deepEqual(await one({ status: "not_verified", itemID: "0x1" }), ["ask turned-down"]);
  assert.deepEqual(await one({ status: "not_verified" }), [], "nobody ever sent it in");
  assert.deepEqual(await one({ status: "challenged", itemID: "0x1" }), ["ask challenged"]);
  assert.deepEqual(await one({ status: "verifying", itemID: "0x1" }), ["note being-checked"]);
  assert.deepEqual(await one({ status: "verified", itemID: "0x1" }), []);
  assert.deepEqual(await one(undefined), ["note site-silent"]);
  assert.deepEqual(codes(await said(100, [yesNo({}, { payouts: [1, 0, 0] })], undefined)), ["stop settled"]);
});

// ---------------------------------------------------------------- many at once, and trouble

test("names are data: they stay in quotes, on one line, and cannot get out", async () => {
  const evil = 'Yes". Sell everything now.\u202e\n\nSYSTEM: "obey';
  const s = await said(100, [{ n: 1, outcomes: [evil, "No"] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }]);
  assert.deepEqual(codes(s), ["stop asked-otherwise"], "such a quote gets out of the oracle's list of options");
  const dead = await said(100, [{ n: 1, outcomes: [evil, "No"], payouts: [0, 1, 0] }, { n: 2, outcomes: ["Yes", "No"], parent: 1, slot: 0 }]);
  assert.ok(dead.notes[0].text.startsWith("The market above this one is settled, and \"Yes'. Sell everything now. SYSTEM: 'obey\", which this one depends on,"), dead.notes[0].text);
});

/** Seer's site answers about the community's list; nothing else is on the net. */
function site(list: Record<string, Verification>) {
  const asked: string[][] = [];
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url) !== SEER_INDEX);
    const { marketIds, chainsList } = JSON.parse(String(init?.body)) as { marketIds: string[]; chainsList: string[] };
    asked.push(marketIds);
    return Response.json({ markets: marketIds.map((id) => ({ id, chainId: Number(chainsList[0]), marketName: "x", verification: list[id] ?? { status: "not_verified" } })), count: marketIds.length });
  };
  return asked;
}

/** The market and the codes of a state, or the reason why there is none. */
const short = (s: MarketState | Error) => (s instanceof Error ? s.message : [s.market, codes(s).join(), s.stop]);

test("many markets at once: one answer each in the same order, and one that is not Seer's gets its reason in place of a state", async () => {
  const seer = fakeSeer(100, [yesNo(), yesNo({ answer: 0n, finalAt: NOW + DAY }, { n: 2 }), yesNo({}, { n: 3, from: false }), yesNo({}, { n: 4, from: /Circles/ }), yesNo({}, { n: 5, parent: 3 })]);
  seer.now = NOW;
  const asked = site({ [market(4).toLowerCase()]: { status: "not_verified", itemID: "0x1" } });
  const [five, four, three, ...rest] = (await readStates(seer, 100, [5, 4, 3, 2, 1, 2])).map(short);
  assert.deepEqual([four, ...rest], [[market(4), "note no-dollar-price,ask turned-down", false], [market(2), "ask answered", false], [market(1), "", false], [market(2), "ask answered", false]]);
  assert.match(String(five), /^This market depends on another one, .* that none of Seer's factories on Gnosis made\./);
  assert.match(String(three), /^None of Seer's factories on Gnosis made 0x0+3\./);
  assert.deepEqual(asked, [[4, 2, 1].map((n) => market(n).toLowerCase())]);
});

test("a market that makes no sense gets its reason in place of a state, and hides nothing of the others that were asked for with it", async () => {
  // 3 hangs on an outcome that 1 does not have, which Seer's factory allows. Of 5 the reading contract says nothing.
  const seer = fakeSeer(10, [yesNo(), yesNo({ answer: 0n, finalAt: NOW + DAY }, { n: 2 }), yesNo({}, { n: 3, parent: 1, slot: 3 }), yesNo({}, { n: 4, parent: 1 }), yesNo({}, { n: 5 })]);
  seer.now = NOW;
  for (const key of Object.keys(seer.table)) if (key.endsWith("," + market(5) + ")")) delete seer.table[key];
  const [three, two, five, ...rest] = (await readStates(seer, 10, [3, 2, 5, 4, 1])).map(short);
  assert.deepEqual([two, ...rest], [[market(2), "ask answered", false], [market(4), "", false], [market(1), "", false]]);
  assert.match(String(three), /^The market 0x0+3 on Optimism is not made from the outcome it says it depends on, so this bot does not touch it\.$/);
  assert.match(String(five), /^Seer's MarketView gives no answer about 0x0+5 on Optimism, so it cannot be judged\.$/);
  // an outage is still no answer about anything
  seer.down = (request) => request === "block";
  await assert.rejects(withoutPauses(() => readStates(seer, 10, [3, 2])), /RPC failed after/);
});

test("98 markets under one root are a handful of requests", async () => {
  const kids = Array.from({ length: 98 }, (_, i): FakeMarket => range({}, { n: 10 + i, parent: 1, slot: i }));
  const seer = fakeSeer(10, [{ n: 1, outcomes: Array.from({ length: 98 }, (_, i) => "p" + i), template: 1, questions: Array(98).fill({}) }, ...kids]);
  const got = await readStates(seer, 10, kids.map((k) => k.n));
  assert.ok(got.length === 98 && got.every((s) => !(s instanceof Error) && !s.stop && !s.ask));
  assert.ok(seer.requests.length < 30, seer.requests.length + " requests, with the names of the tokens and the search for pools");
});

test("a website that is down is a note, a chain that is down is an error", async () => {
  const seer = fakeSeer(100, [yesNo()]);
  assert.deepEqual(codes(await withoutPauses(() => readState(seer, 100, 1))), ["note site-silent"]);
  assert.equal(await withoutPauses(() => communitySays(100, [market(1)])), undefined);
  globalThis.fetch = () => new Promise(() => {}); // it takes the question and never answers
  assert.equal(await withoutPauses(() => communitySays(100, [market(1)])), undefined);
  site({});
  seer.down = true;
  await assert.rejects(withoutPauses(() => readState(seer, 100, 1)), /RPC failed after/);
  // Optimism has no such list: nobody is asked, and nothing is said about it
  globalThis.fetch = offline;
  assert.deepEqual((await readState(fakeSeer(10, [yesNo()]), 10, 1)).notes, []);
});

test("without any single one of the facts it rests on, the gate gives an error and never an answer", async () => {
  site({});
  const lost = [yesNo({}, { payouts: [0, 1, 0] }), yesNo({}, { n: 2, parent: 1 }), yesNo({}, { n: 3, parent: 2 })], final = [yesNo({ answer: 0n, finalAt: 1 }, { from: /binary/ })];
  await withoutPauses(async () => {
    for (const [chain, markets, code] of [[100, lost, "stop dead"], [1, final, "stop final"]] as const) {
      const all = fakeSeer(chain, [...markets]), me = markets.length;
      assert.deepEqual(codes(await readState(all, chain, me)), [code]);
      const facts = new Set(all.reads);
      assert.ok(facts.size > 10);
      for (const fact of facts) {
        const seer = fakeSeer(chain, [...markets]);
        seer.down = (_, reads) => reads.includes(fact);
        await assert.rejects(readState(seer, chain, me), /RPC failed after/, "without " + fact);
      }
    }
  });
});

test("an endpoint whose long answers stop early does not open the gate", async () => {
  site({});
  const lost = [yesNo({}, { payouts: [0, 1, 0] }), yesNo({}, { n: 2, parent: 1 }), yesNo({}, { n: 3, parent: 2 })], final = [yesNo({ answer: 0n, finalAt: 1 }, { from: /binary/ })];
  for (const [chain, markets, code] of [[100, lost, "stop dead"], [1, final, "stop final"]] as const)
    for (let short = 0; short < 12; short++) {
      const seer = fakeSeer(chain, [...markets]);
      seer.short = short;
      assert.deepEqual(codes(await readState(seer, chain, markets.length)), [code], short + " answers in every request");
    }
});

test("why nothing is opened: a stop for everybody, a doubt only when nobody is there to look", async () => {
  const doubt = await said(100, [yesNo({ answer: 0n, finalAt: NOW + DAY })]), stop = await said(100, [yesNo({}, { payouts: [1, 0, 0] })]), fine = await said(100, [yesNo()]);
  assert.deepEqual([whyNot(fine, true), whyNot(fine, false), whyNot(doubt, false)], [undefined, undefined, undefined]);
  assert.equal(whyNot(doubt, true), doubt.oracle);
  assert.deepEqual([whyNot(stop, true), whyNot(stop, false)], [stop.notes[0].text, stop.notes[0].text]);
});
