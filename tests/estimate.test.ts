import assert from "node:assert/strict";
import "./no-network.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SEER_ADDRESSES } from "../src/config.js";
import { amountArg, estimate, keyOf, outcomeArg, readCommand, sameNumbers, TYPED, typedIn, whatToGive, type Typed } from "../src/estimate.js";
import { oddReasons, REASONS, reasonsIn, TRADE } from "../src/reasons.js";
import { readMarketSnapshot, type MarketSnapshot } from "../src/snapshot.js";
import { worthOf } from "../src/view.js";
import { fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ROOT = SEER_ADDRESSES[100].Collateral;
const known = { flags: [...TYPED.flags, "yes", "dry-run"], values: [...TYPED.values, "size"], lists: TYPED.lists };
const read = (...argv: string[]) => readCommand(argv, known);

/** market 1 with Yes and No, and one that hangs on its Yes: `own` and `root` are the prices of its pools against either money */
async function child(o: { own?: (number | undefined)[]; root?: (number | undefined)[]; yes?: number; market?: Partial<FakeMarket>; above?: Partial<FakeMarket> } = {}): Promise<MarketSnapshot> {
  const pools: FakePool[] = [
    ...(o.yes === undefined ? [] : [{ token: token(1, 0), quote: ROOT, price: o.yes }]),
    ...(o.own ?? []).flatMap((price, i) => (price === undefined ? [] : [{ token: token(2, i), quote: token(1, 0), price }])),
    ...(o.root ?? []).flatMap((price, i) => (price === undefined ? [] : [{ token: token(2, i), quote: ROOT, price }])),
  ];
  const seer = withPools(fakeSeer(100, [{ n: 1, outcomes: ["Yes", "No"], ...o.above }, { n: 2, parent: 1, slot: 0, outcomes: ["A", "B"], ...o.market }]), 100, pools);
  return readMarketSnapshot(seer.client, 100, market(2), { leaving: true });
}
async function plainOne(m: Partial<FakeMarket>, prices: (number | undefined)[]): Promise<MarketSnapshot> {
  const seer = withPools(fakeSeer(100, [{ n: 1, outcomes: ["Yes", "No"], ...m }]), 100, prices.flatMap((price, i) => (price === undefined ? [] : [{ token: token(1, i), quote: ROOT, price }])));
  return readMarketSnapshot(seer.client, 100, market(1), { leaving: true });
}
const refused = (s: MarketSnapshot, t: Typed, say: RegExp) => assert.throws(() => estimate(s, t), (e: Error) => (assert.match(e.message, say), assert.doesNotMatch(e.message, /undefined|NaN|!/), true));

test("a command line: lists survive PowerShell, which cuts them into words, and names with spaces", () => {
  assert.equal(read("0xabc", "--own", "0.7,0.2,0.1").own, "0.7,0.2,0.1");
  assert.equal(read("0xabc", "--own", "0.7", "0.2", "0.1", "--weight", "0.4").own, "0.7,0.2,0.1");
  assert.equal(read("--own", "0.7,", "0.2,", "0.1", "0xabc").own, "0.7,0.2,0.1");
  assert.deepEqual(read("--own", "0.7,0.2,0.1", "a-market-2")._, ["a-market-2"]);
  assert.deepEqual(read("--own", "0=0.7", "1=0.2", "https://app.seer.pm/markets/100/x?outcome=1")._, ["https://app.seer.pm/markets/100/x?outcome=1"]);
  assert.equal(read("--own", "0=0.7", "1=0.2", "https://app.seer.pm/markets/100/x?outcome=1").own, "0=0.7,1=0.2");
  assert.equal(read("--own", "Alice", "B.", "Smith=0.3,Bob", "Jones=0.2", "--weight", "0.4").own, "Alice B. Smith=0.3,Bob Jones=0.2");
  assert.equal(read("--own=0.7", "0.3").own, "0.7,0.3");
  assert.equal(read("--own").own, "");
  assert.deepEqual(read("--dry-run", "0xabc"), { _: ["0xabc"], "dry-run": true });
});

test("a trade that is kept for later keeps every word that it is judged by, and none of the others", () => {
  const all = { lists: REASONS.lists, values: [...REASONS.values, "outcome", "size"], flags: [...REASONS.flags, "yes", "allow-add"] }, line = ["0xabc", "--outcome", "0", "--size", "2", "--own", "#0=0.5,Bob Jones=0.2,invalid=0.02", "--parent-value", "0.4", "--bankroll", "20", "--max-per-market", "0.1", "--absolute", "--chain", "100", "--allow-add", "--yes"];
  const words = reasonsIn(readCommand(line, all));
  assert.deepEqual(words, ["--own", "#0=0.5,Bob Jones=0.2,invalid=0.02", "--parent-value", "0.4", "--bankroll", "20", "--max-per-market", "0.1", "--absolute"]);
  assert.deepEqual(reasonsIn(readCommand(words, all)), words);
  assert.deepEqual(reasonsIn(readCommand(["0xabc", "--price", "0=0.004,1=0.006", "--asset-bankroll", "3", "--use-held"], all)), ["--price", "0=0.004,1=0.006", "--asset-bankroll", "3", "--use-held"]);
  assert.deepEqual(reasonsIn({ _: ["0xabc"], size: "2" }), []);
  for (const fine of [words, []]) assert.equal(oddReasons(fine), undefined);
  // whoever can write where they are kept could add an endpoint that says what he likes, or lift a check
  assert.equal(oddReasons([...words, "--rpc", "http://localhost:1"]), 'among its reasons is "--rpc", which is none');
  assert.equal(oddReasons(["0xabc", ...words]), 'among its reasons is "0xabc", which is none');
  for (const more of ["--yes", "--allow-add", "--slippage"]) assert.match(oddReasons([...words, more])!, /^its reasons cannot be read: There is no option --/);
  for (const none of ["--own 0=0.5", [1], undefined]) assert.equal(oddReasons(none), "its reasons are no list of words");
  // what stands behind a flag is not its value: the link can come last
  const { _: links, ...rest } = readCommand(["--outcome", "0", "--route", "direct", "--size", "2", "--absolute", "--yes", "0xabc", "--chain", "100"], TRADE);
  assert.deepEqual([links, rest], [["0xabc"], { outcome: "0", route: "direct", size: "2", absolute: true, yes: true, chain: "100" }]);
});

test("a command line: what nobody knows, what was given twice and what has no value is refused", () => {
  assert.throws(() => read("--parentvalue", "0.4"), /There is no option --parentvalue here\. There are --own, --pd, /);
  assert.throws(() => read("--size", "4", "--size", "5"), /--size was given twice: give it once/);
  assert.throws(() => read("--size", "--yes"), /--size needs a value after it/);
  assert.throws(() => read("--yes=no"), /--yes stands alone/);
  for (const bad of ["5%", "1,5", "-3", "0", "ten", "0x10", ""]) assert.throws(() => amountArg({ _: [], size: bad }, "size", "5"), /--size has to be a number above 0, with a dot and without a unit, such as --size 5, not/);
  assert.equal(amountArg({ _: [], size: "2.50" }, "size", "5"), 2.5);
  assert.equal(amountArg({ _: [] }, "size", "5"), undefined);
  // a wallet that has only the asset of a proposal, or only its money: there 0 is an answer
  assert.equal(amountArg({ _: [], bankroll: "0" }, "bankroll", "20", true), 0);
  assert.throws(() => amountArg({ _: [], bankroll: "-1" }, "bankroll", "20", true), /--bankroll has to be a number from 0 on, with a dot and without a unit, such as --bankroll 20, not "-1"/);
  assert.equal(outcomeArg("no", ["Yes", "No", "Invalid result"]), 1);
  assert.throws(() => outcomeArg("7", ["Yes", "No", "Invalid result"]), /This market has no outcome number 7/);
});

test("one winner: what was typed becomes a view, with its weight and its notes", async () => {
  const s = await plainOne({}, [0.4, 0.55]);
  const { sides, weight, notes } = estimate(s, { own: "0.6,0.38,0.02", weight: "0.5" });
  assert.equal(sides.length, 1);
  assert.equal(weight, 0.5);
  assert.deepEqual(sides[0].view.own, [0.6, 0.38, 0.02]);
  assert.deepEqual(notes, []);
  assert.deepEqual(estimate(s, { own: "0=0.6", invalid: "0.02" }).sides[0].view.own, [0.6, undefined, 0.02]);
  assert.deepEqual(estimate(s, { own: "0.6,0.38", invalid: "0.02" }).sides[0].view.own, [0.6, 0.38, 0.02]);
  assert.equal(estimate(s, { own: "0=0.6" }).weight, 0.25);
  // prices typed back are no view, and it says so
  assert.match(estimate(s, { own: "0.4,0.55,0.05" }).notes.join(), /For outcomes 0, 1 you gave the pool's price\. That was read as no view/);
  assert.match(estimate(s, { own: "0=0.6", absolute: true }).notes.join(), /does not hang on another one, so --absolute changes nothing/);
  refused(s, { own: "0.6,0.38,0.02", invalid: "0.02" }, /Invalid was given twice/);
  refused(s, { own: "0.6,0.4" }, /This market has 3 outcomes with Invalid as the last, and you gave 2 numbers/);
  refused(s, { own: "0=60%" }, /"60%" is a percentage: write it as a part of 1, 0\.6/);
  refused(s, { own: "0=0.6", weight: "40%" }, /^--weight: "40%" is a percentage: write it as a part of 1, 0\.4/);
  refused(s, { own: "0=0.6", parentValue: "0.4" }, /does not hang on another one, so there is nothing above it: leave --parent-value out/);
  refused(s, { own: "0=0.6", pools: "parent" }, /leave --pools parent out/);
  refused(s, { pd: "0=0.6" }, /One outcome wins here, so its price is a chance and --pd does not fit: Give the chance of each outcome, --own/);
  refused(s, { own: "0=0.6", count: "2" }, /--count is for markets where several outcomes can win/);
  refused(s, {}, /^No numbers were given\. Give the chance of each outcome, --own "0=0\.62,invalid=0\.02"\. Write pairs/);
});

test("several winners: only chances, and which outcome means none of these", async () => {
  const s = await plainOne({ template: 3, outcomes: ["A", "B", "C", "None"] }, [0.3, 0.2, 0.1, 0.35]);
  const { sides } = estimate(s, { pd: "0=0.5" });
  assert.deepEqual(sides[0].ticks, { none: 3, count: undefined });
  assert.equal(sides[0].typed[0], 0.5);
  assert.ok(sides[0].view.own[0]! > 0.3 && sides[0].view.own[0]! < 0.5, "a chance of 0.5 is worth less than 0.5, because winners share");
  refused(s, { own: "0=0.5" }, /Several outcomes can win here, so a price is not a chance and --own does not fit: give each outcome the chance that it is among the winners, --pd/);
  refused(s, { pd: "0=0.5", count: "two" }, /--count is how many outcomes will win, a whole number/);
  refused(s, { pd: "0=0.5", pdFile: "x.json" }, /Give --pd or --pd-file, not both/);
  refused(s, { pdFile: "no-such-file.json" }, /The file for --pd-file could not be read .*: give its whole path/);
  assert.equal(estimate(s, { pd: "0=0.5,1=0.3,2=0.2,3=0.1", none: "invalid" }).sides[0].ticks?.none, 4);
  const folder = mkdtempSync(path.join(tmpdir(), "seer-estimate-"));
  try {
    const file = path.join(folder, "pd.json");
    writeFileSync(file, JSON.stringify({ scenarios: [{ weight: 0.5, rest: 0.2, pd: { A: 0.8 } }, { weight: 0.5, rest: 0.1, pd: { A: 0.4 } }] }));
    assert.equal(estimate(s, { pdFile: file }).sides[0].typed[0]!.toFixed(4), "0.6000");
    assert.equal(sameNumbers(s, { pdFile: file }, estimate(s, { pdFile: file }).sides[0]), '--pd-file "' + file + '" --weight 0.25');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a market that hangs on another one: pools against the parent's token take the chance given the condition", async () => {
  const s = await child({ yes: 0.4, own: [0.3, 0.6] }), { sides, notes } = estimate(s, { own: "0=0.5,1=0.48" });
  assert.equal(sides.length, 1);
  assert.equal(sides[0].board, s.boards[0]);
  assert.equal(sides[0].view.wholePath, undefined);
  assert.deepEqual(sides[0].unit, { ifTrue: 1, now: s.unit.now, most: 1 });
  assert.equal(sides[0].unit.now!.toFixed(4), "0.4000");
  assert.deepEqual(notes, []);
  // his own word for the outcome above counts instead of its price
  assert.equal(estimate(s, { own: "0=0.5", parentValue: "0.7" }).sides[0].unit.now, 0.7);
  refused(s, { own: "0=0.5", absolute: true }, /The pools of this market are against "Yes" tokens of the market above, so a price holds for the case that what it depends on comes true: leave --absolute out/);
  refused(s, { own: "0=0.5", pools: "root" }, /No pool of this market against sMONEY has money at its price now: leave --pools root out/);
  refused(s, { own: "0=0.5", pools: "both" }, /--pools is parent or root/);
  refused(s, { own: "0=0.5", parentValue: "0" }, /--parent-value has to be more than 0/);
});

test("where no pool says what the outcome above is worth, that is asked for at once, with the other numbers and before anything is quoted", async () => {
  const s = await child({ own: [0.3, 0.6] }), ask = /^No pool says what one of the "Yes" tokens of the market above is worth, and a gain has to be compared with the gas\. So give --parent-value <x> with your numbers: x is the chance that what this market depends on comes true, from 0 to 1\.$/;
  refused(s, { own: "0=0.5,1=0.48" }, ask);
  assert.match(whatToGive(s).split("without a view. ")[1], ask);
  assert.equal(estimate(s, { own: "0=0.5,1=0.48", parentValue: "0.2" }).sides[0].unit.now, 0.2);
  // under a number the token above pays a share, so its worth is no chance
  refused(await child({ own: [0.3, 0.6], above: { template: 1, high: 10n ** 19n } }), { own: "0=0.5" }, /: x is what one of them is expected to pay all in all, from 0 to 1\.$/);
  // by themselves the pools say it, and then nobody is asked
  assert.doesNotMatch(whatToGive(await child({ yes: 0.4, own: [0.3, 0.6] })), /parent-value/);
  // where only this market's own pools against the root's money say it, together, that is told and not denied
  refused(await child({ own: [0.3, 0.6], root: [0.12, 0.24] }), { own: "0=0.5" }, /^No pool of the market above says what one of the "Yes" tokens of the market above is worth, .* from 0 to 1 \(the pools of this market against sMONEY itself say about 0\.36 together\)\.$/);
});

test("the chance of the whole path, typed where a price holds for the case that the path has come true: a note says what it would be then", async () => {
  // Yes at 0.20, and this market's own pools say 0.70 for the first outcome. 0.14 is 0.20 x 0.70: somebody who agrees with the pools, and not a reason to buy the second.
  const s = await child({ yes: 0.2, own: [0.7, 0.28] }), notes = (own: string, more: Partial<Typed> = {}) => estimate(s, { own, ...more }).notes;
  assert.deepEqual(notes("0=0.14"), ["For outcome 0 you gave 0.14, and its price is 0.7. That price holds for the case that everything above this market has come true, and your number has to as well. If it has the chance of that in it already, the right one is 0.14 / 0.2 = 0.7."]);
  const three = await child({ yes: 0.2, own: [0.5, 0.3, 0.18], market: { outcomes: ["A", "B", "C"] } });
  assert.match(estimate(three, { own: "1=0.062,0=0.11" }).notes.join(), /^For outcome 0 you gave 0\.11, .* 0\.11 \/ 0\.2 = 0\.55\.$/, "once is enough");
  // with a number for each outcome they do not add up, and that is refused
  refused(s, { own: "0=0.13,1=0.062" }, /^Your numbers add up to 0\.192, so Invalid would get the other 0\.808/);
  // with his own word for the path it is divided by that
  assert.match(notes("0=0.14", { parentValue: "0.18" }).join(), /0\.14 \/ 0\.18 = 0\.7778\.$/);
  // near the price, higher than the path itself, or far from the price either way: that is a view like any other
  for (const own of ["0=0.55", "0=0.8", "0=0.45", "0=0.3", "0=0.03", "1=0.2", "0=0.62,1=0.36,invalid=0.02"]) assert.deepEqual(notes(own), [], own);
  // against the root's money the number has to have it in it, and a path that has come true changes nothing
  assert.deepEqual(estimate(await child({ yes: 0.2, root: [0.14, 0.05] }), { own: "0=0.1", absolute: true }).notes, []);
  assert.deepEqual(estimate(await plainOne({}, [0.7, 0.28]), { own: "0=0.14" }).notes, []);
  // under a number the token above is worth a share, and the same holds
  assert.match(estimate(await child({ yes: 0.3, own: [0.6, 0.38], above: { template: 1, high: 10n ** 19n } }), { own: "0=0.18" }).notes.join(), /0\.18 \/ 0\.3 = 0\.6\.$/);
});

test("what a token above is expected to pay all in all is never more than what it pays if everything comes true", async () => {
  const s = await child({ yes: 0.3, own: [0.3, 0.6], above: { template: 3, outcomes: ["X", "Y", "Z"] } });
  refused(s, { own: "0=0.5", parentValue: "0.9", unitValue: "0.33" }, /^--parent-value 0\.9 is more than --unit-value 0\.33, and that cannot be: .* If 0\.9 is the chance of that, --parent-value is 0\.9 x 0\.33 = 0\.297\.$/);
  for (const parentValue of ["0.33", "0.297"]) assert.equal(estimate(s, { own: "0=0.5", parentValue, unitValue: "0.33" }).sides[0].unit.now, Number(parentValue));
});

test("a number itself where a part of 1 is meant: it says which part that would be", async () => {
  const E = 10n ** 18n, range = await plainOne({ template: 1, low: 10n * E, high: 50n * E, outcomes: ["DOWN", "UP"] }, [0.4, 0.6]), shares = await plainOne({ template: 1, high: 1000n * E, questions: [{}, {}], outcomes: ["A, 5", "B"] }, [0.4, 0.6]);
  refused(range, { own: "1=30" }, /^30 is more than 1\. Give the part of the range that is expected: for outcome 1 it is \(your number - 10\) \/ \(50 - 10\), so 30 is 0\.5, and for outcome 0 the rest\.$/);
  refused(range, { own: "0.5,30,0" }, /so 30 is 0\.5/);
  // outside of the range there is no part to name
  refused(range, { own: "UP=80" }, /\(your number - 10\) \/ \(50 - 10\), and for outcome 0 the rest\.$/);
  refused(shares, { own: "0=0.5,1=230" }, /^230 is more than 1\. Give the share of the total that an outcome is expected to get, which is its number divided by the sum of all numbers\.$/);
  assert.equal(estimate(shares, { own: "A, 5=0.55" }).sides[0].view.own[0], 0.55, "a number in a name is none of his");
  // a chance keeps its own words
  refused(await plainOne({}, [0.4, 0.55]), { own: "0=60" }, /60 is more than 1: write a part of 1, so 60% is 0\.6/);
});

test("pools against the root's money: numbers that do not say which chance they are get refused, and both ways to say it are explained", async () => {
  const s = await child({ yes: 0.4, root: [0.12, 0.26] });
  refused(s, { own: "0=0.5,1=0.48" }, /^The pools of this market are against sMONEY itself, so a price there has the chance of everything above in it\. Give --absolute if each of your numbers is the chance that what this market depends on comes true AND the outcome wins\. Give --parent-value <x> if your numbers hold for the case that it has come true: x is what one of the "Yes" tokens of the market above is expected to pay, from 0 to 1 \(the pools say about 0\.4\)\.$/);
  const absolute = estimate(s, { own: "0=0.2", absolute: true }).sides[0];
  assert.equal(absolute.board, s.boards[1]);
  assert.equal(absolute.view.wholePath, true);
  assert.deepEqual(absolute.unit, { ifTrue: 1, now: 1, most: 1 });
  const given = estimate(s, { own: "0=0.5,1=0.48", parentValue: "0.4" }).sides[0];
  assert.equal(given.view.own[0]!.toFixed(4), "0.2000");
  assert.equal(given.view.own[1]!.toFixed(4), "0.1920");
  refused(s, { own: "0=0.5", absolute: true, parentValue: "0.4" }, /Give --absolute or --parent-value, not both/);
  // both say the same about the same outcome
  const a = worthOf(absolute.view, { route: "direct", outcome: 0, sells: [], keeps: [0] }), b = worthOf(given.view, { route: "direct", outcome: 0, sells: [], keeps: [0] });
  assert.equal(a!.expected.toFixed(6), b!.expected.toFixed(6));
  // a number market says it in its own words, and so does one with several winners
  refused(await child({ root: [0.1, 0.2], market: { template: 1, high: 10n ** 19n } }), { own: "1=0.6" }, /Give --absolute if each of your numbers is what a token is expected to pay all in all, counting 0 for the case that what this market depends on does not come true\./);
  const several = await child({ root: [0.1, 0.2, 0.05], market: { template: 3, outcomes: ["A", "B", "None"] } });
  refused(several, { pd: "0=0.5,1=0.4" }, /^The pools of this market .*Give the chances for the case that what this market depends on has come true, and --parent-value <x> with them: x is what one of the "Yes" tokens of the market above is expected to pay, from 0 to 1/);
  refused(several, { pd: "0=0.5", absolute: true }, /^--absolute does not fit where several outcomes win, because they share what is paid\. Give the chances/);
});

test("both kinds of pools: the parent's alone without a word about the path, both with it, or the kind that was named", async () => {
  const s = await child({ yes: 0.4, own: [0.3, 0.6], root: [0.12, 0.26] });
  const one = estimate(s, { own: "0=0.5" });
  assert.deepEqual(one.sides.map((x) => x.board.wholePath), [false]);
  assert.match(one.notes.join(), /also has pools against sMONEY itself\. They were left out: with --parent-value <what one of the "Yes" tokens of the market above is expected to pay; the pools say about 0\.4> they are looked at, too/);
  assert.deepEqual(estimate(s, { own: "0=0.5", parentValue: "0.4" }).sides.map((x) => x.board.wholePath), [false, true]);
  assert.deepEqual(estimate(s, { own: "0=0.5", parentValue: "0.4", pools: "root" }).sides.map((x) => x.board.wholePath), [true]);
  assert.deepEqual(estimate(s, { own: "0=0.2", absolute: true }).sides.map((x) => x.board.wholePath), [true]);
  refused(s, { own: "0=0.2", pools: "root" }, /Give --absolute if .* Give --parent-value/);
});

test("under a number the parent's token pays a share: --unit-value says how much, and the most stays the whole", async () => {
  const s = await child({ yes: 0.3, own: [0.3, 0.6], above: { template: 1, high: 10n ** 19n } });
  assert.deepEqual(estimate(s, { own: "0=0.5" }).sides[0].unit, { ifTrue: s.unit.now, now: s.unit.now, most: 1 });
  assert.deepEqual(estimate(s, { own: "0=0.5", parentValue: "0.5" }).sides[0].unit, { ifTrue: 0.5, now: 0.5, most: 1 });
  assert.deepEqual(estimate(s, { own: "0=0.5", parentValue: "0.5", unitValue: "0.6" }).sides[0].unit, { ifTrue: 0.6, now: 0.5, most: 1 });
});

test("where several can win above, no pool says what one token pays then: --unit-value is asked for, and without it a note says what that does to a stake", async () => {
  const several = { template: 3, outcomes: ["X", "Y", "Z"] }, ask = /It is not known what one token of the outcome above pays once everything above has come true, .* Say it with --unit-value <x> \("unitValue" in a file\), from what one is worth now up to 1, such as 0\.2 where 5 outcomes win\.$/;
  const s = await child({ yes: 0.3, own: [0.3, 0.6], above: several }), without = estimate(s, { own: "0=0.5" }), said = estimate(s, { own: "0=0.5", unitValue: "0.5" });
  assert.deepEqual([without.sides[0].unit.ifTrue, without.sides[0].unit.now, without.notes.length], [undefined, s.unit.now, 1]);
  assert.match(without.notes[0], ask);
  assert.deepEqual([said.sides[0].unit.ifTrue, said.notes], [0.5, []]);
  assert.match(whatToGive(s, true), ask);
  assert.doesNotMatch(whatToGive(s, true), /parent-value/, "the pools say that one");
  // with no price above both are asked for at once
  assert.match(whatToGive(await child({ own: [0.3, 0.6], above: several })), /So give --parent-value <x> with your numbers: .* Say it with --unit-value/);
  // against the root's money, below one winner and below one number it is known
  for (const other of [await child({ root: [0.1, 0.2], above: several }), await child({ own: [0.3, 0.6] }), await child({ own: [0.3, 0.6], above: { template: 1, high: 10n ** 19n } })]) {
    assert.doesNotMatch(whatToGive(other), /unit-value/);
    assert.deepEqual(estimate(other, { own: "0=0.5", parentValue: "0.3" }).notes.filter((n) => /unit-value/.test(n)), []);
  }
});

test("where several share what is paid above and nobody says what one token gets of it, it says that each counts as a whole one, and how to say more", async () => {
  const several = { template: 3, outcomes: ["Yes", "No", "Maybe"] }, s = await child({ yes: 0.3, own: [0.3, 0.6], above: several }), says = (t: Typed, of = s) => estimate(of, t).notes.join("\n");
  assert.equal(says({ own: "0=0.5" }), "It is not known what one token of the outcome above pays once everything above has come true, so it counts as a whole one that can be lost, and every stake becomes far too small. Say it with --unit-value <x> (\"unitValue\" in a file), from what one is worth now up to 1, such as 0.2 where 5 outcomes win.");
  assert.match(says({ own: "0=0.5", parentValue: "0.4" }, await child({ own: [0.3, 0.6], above: several })), /^It is not known what one token of the outcome above pays .* --unit-value <x>/);
  assert.equal(says({ own: "0=0.5", unitValue: "0.5" }), "");
  // one winner above gets all of it, and one of several numbers what its pool or the agent says
  assert.equal(says({ own: "0=0.5" }, await child({ yes: 0.3, own: [0.3, 0.6] })), "");
  assert.equal(says({ own: "0=0.5", parentValue: "0.4" }, await child({ own: [0.3, 0.6], above: { template: 1, high: 10n ** 19n } })), "");
  // bought with the money itself, every one of them costs what it costs
  assert.doesNotMatch(says({ own: "0=0.2", parentValue: "0.3", pools: "root" }, await child({ yes: 0.3, root: [0.1, 0.2], above: several })), /unit-value/);
});

test("the same numbers for another command: by number, never by a name that strangers wrote, and they are read back alike", async () => {
  const names = ["$(calc)", "1", "Project 2"], s = await plainOne({ outcomes: names }, [0.3, 0.3, 0.3]);
  const typed: Typed = { own: "$(calc)=0.5,#2=0.2,rest=0.28,invalid=0.02", weight: "0.4" }, text = sameNumbers(s, typed, estimate(s, typed).sides[0]);
  assert.equal(text, '--own "#0=0.5,#2=0.2,invalid=0.02,rest=0.28" --weight 0.4');
  const again = typedIn(readCommand(["--own", "#0=0.5,#2=0.2,invalid=0.02,rest=0.28", "--weight", "0.4"], known));
  assert.deepEqual(estimate(s, again).sides[0].view, estimate(s, typed).sides[0].view);
  assert.equal(keyOf(1, ["#1", "#2", "Invalid result"]), "1");
  const deep = await child({ yes: 0.4, root: [0.12, 0.26] }), said: Typed = { own: "0.5, 0.48, 0.02", parentValue: "0.4" };
  assert.equal(sameNumbers(deep, said, estimate(deep, said).sides[0]), '--own "0.5,0.48,0.02" --parent-value 0.4 --pools root --weight 0.25');
});

test("what to give is said for every kind of market", async () => {
  assert.match(whatToGive(await plainOne({ template: 1, high: 10n ** 19n, outcomes: ["DOWN", "UP"] }, [0.4, 0.6])), /the part of the range you expect: for outcome 1 \(UP\) it is \(your number - lowest\) \/ \(highest - lowest\), for outcome 0 \(DOWN\) the rest, --own "1=0\.62"/);
  assert.match(whatToGive(await plainOne({ template: 1, high: 10n ** 19n, questions: [{}, {}], outcomes: ["A", "B"] }, [0.4, 0.6])), /the share of the total that you expect each outcome to get/);
  assert.match(whatToGive(await child({ yes: 0.4, own: [0.3, 0.6] })), /the chance of each outcome, for the case that what this market depends on has come true/);
  assert.match(whatToGive(await child({ yes: 0.4, root: [0.1, 0.2] })), /Give the chance of each outcome, --own .* Give --absolute if/);
});
