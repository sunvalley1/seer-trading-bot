/** What `group` says of many markets at once: the names, the numbers of the options, the sentences that are said once. No network. */
import assert from "node:assert/strict";
import test from "node:test";
import { apart, calledIn, once, ranges, tokensLikeIt, type Row } from "../src/group-text.js";
import { optionsOf } from "../src/members.js";

test("a name is what is different, and the rest is the question that all of them ask", () => {
  const ask = (name: string) => "What will be the score of " + name + " in Round 3 of the contest?";
  assert.deepEqual(apart([ask("a/one"), ask("b/two words"), ask("c/three")]), { short: ["a/one", "b/two words", "c/three"], shared: ask("<name>") });
  assert.deepEqual(apart(["Will it rain in A?", "Will it rain in B?"]), { short: ["A", "B"], shared: "Will it rain in <name>?" });
  // something is left of every name, also of one that is a part of the others
  assert.deepEqual(apart(["Will A win?", "Will A or B win?"]), { short: ["A", "A or B"], shared: "Will <name> win?" });
  assert.deepEqual(apart(["Will Zebra be paid?", "Will Zebra Two be paid?"]), { short: ["Zebra", "Zebra Two"], shared: "Will <name> be paid?" });
  assert.deepEqual(apart(["one", "two"]), { short: ["one", "two"] });
  assert.deepEqual(apart(["only this one"]), { short: ["only this one"] });
  assert.deepEqual(apart(["the same", "the same"]), { short: ["the same", "the same"] });
});

test("numbers next to each other become a range", () => {
  assert.equal(ranges([3, 1, 2, 7, 9, 10]), "1 to 3, 7, 9 and 10");
  assert.equal(ranges([5]), "5");
});

const row = (n: number | undefined, name: string) => ({ n, name, s: { market: "0x" + String(n ?? 0).padStart(40, "0") }, active: true }) as unknown as Row;
test("a sentence that is true for several markets is said once, and no two markets are called the same", () => {
  const all = [row(1, "A"), row(2, "B"), row(3, "C"), row(4, "D")];
  assert.deepEqual(once(all.map((r, i) => [r, i ? ["open", "x"] : ["open"]] as const), all), ["All: open", "2 to 4: x"]);
  assert.deepEqual(once([[all[0], ["open"]]], [all[0]]), ["open"], "with one market there is nobody else to tell it from");
  assert.deepEqual(once([[row(undefined, "A"), ["x"]]], all), ['"A": x']);
  assert.equal(calledIn(all)(all[1]), '2 "B"');
  const long = "a name that is much longer than there is room for in one sentence", alike = [row(undefined, long + " one"), row(undefined, long + " two"), row(undefined, "B")], called = alike.map(calledIn(alike));
  assert.equal(new Set(called).size, 1 + 1, "both have the same address here");
  assert.match(called[0], /^"a name that .*\.\.\." \(0x0+\)$/);
  assert.equal(called[2], '"B"');
});

const level = (market: number, options: string[], parentSlot?: number) => ({ market: ("0x" + String(market).padStart(40, "0")) as `0x${string}`, outcomes: [...options, "Invalid"], parentSlot }) as never;
const first = ("0x" + "1".padStart(40, "0")) as `0x${string}`;
test("the options of a question in several parts are counted like on its page", () => {
  const one = level(1, ["A", "B", "Other"]), two = level(2, ["C", "D", "E", "Other"], 2), three = level(3, ["F", "Other"], 3), parts = [{ levels: [one] }, { levels: [one, two] }, { levels: [one, two, three] }];
  assert.deepEqual(optionsOf(parts, first).map((o) => [o.n, o.part, o.slot, !!o.other]), [[0, 0, 0, false], [1, 0, 1, false], [2, 1, 0, false], [3, 1, 1, false], [4, 1, 2, false], [5, 2, 0, false], [6, 2, 1, true]]);
  // a part that is not there does not move the numbers of the others
  assert.deepEqual(optionsOf([parts[0], parts[2]], first).map((o) => [o.n, o.part, o.slot]), [[0, 0, 0], [1, 0, 1], [5, 1, 0], [6, 1, 1]]);
  // a question in one part: the numbers are the market's own
  assert.deepEqual(optionsOf([{ levels: [level(1, ["Other", "A", "B"])] }], first).map((o) => [o.n, o.slot, !!o.other]), [[0, 1, false], [1, 2, false], [2, 0, true]]);
  assert.deepEqual(optionsOf([{ levels: [level(1, ["A", "B"])] }], first).map((o) => [o.n, o.slot]), [[0, 0], [1, 1]]);
});

test("how many tokens come out of the same sets, where all of them can be seen", () => {
  const top = level(1, ["A", "B"]), a = level(2, ["x", "y"], 0), b = level(3, ["z"], 1), leaf = (n: number, slot: number) => level(n, ["DOWN", "UP"], slot), of = (...levels: never[]) => ({ path: { levels } }) as never;
  assert.equal(tokensLikeIt([of(top, a, leaf(4, 0)), of(top, a, leaf(5, 1)), of(top, b, leaf(6, 0))]), 3);
  assert.equal(tokensLikeIt([of(top, a, leaf(4, 0))]), undefined, "nobody knows what hangs on the other outcome of the first market");
  assert.equal(tokensLikeIt([of(top, leaf(4, 0))]), 2);
  assert.equal(tokensLikeIt([of(top, leaf(4, 0)), of(top, a, leaf(5, 0))]), undefined);
  assert.equal(tokensLikeIt([of(top)]), undefined);
});
