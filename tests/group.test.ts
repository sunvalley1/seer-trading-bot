/** `group` as it is typed, on a made-up chain that keeps books (fake-tree.ts), and the trades it finds made one after the other. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getAddress } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { codeCopy } from "./code-copy.js";
import { fakeLinks } from "./fake-links.js";
import type { End, Tree } from "./fake-tree.js";
import { inParts } from "./parts.js";

const test = inParts(2), copy = codeCopy(), links = fakeLinks(copy.root);
test.after(() => copy.remove());
const KEY = generatePrivateKey(), ME = privateKeyToAddress(KEY), at = (n: number) => getAddress("0x" + n.toString(16).padStart(40, "0"));
const budget = { BOT_MODE: "budget", PRIVATE_KEY: KEY, MAX_TRADE: "150", MAX_DAILY: "500", BANKROLL_MAX: "500" };

type Ran = { status: number | null; out: string; err: string; end: End };
type World = Omit<Tree, "wallet">;
let runs = 0;
async function run(script: "group" | "trade-run", args: string[], tree: World, env: Record<string, string> = budget): Promise<Ran> {
  const file = path.join(copy.root, "end-" + ++runs);
  const r = await copy.start(script, args, { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, SEER_SPEND_LEDGER: file + ".spend", SEER_BOT_HOME: file + ".keys", ...env }, "fake-tree.ts");
  return { ...r, end: existsSync(file) ? JSON.parse(readFileSync(file, "utf8").trim().split("\n")[0]) : { sent: [], has: {} } };
}
/** What the trades need of the tokens that each market is paid with: one of the root's money makes one token of every kind there is, so the most of any says what all of them take. */
const most = (lines: string[][]) => Math.max(...[...new Set(lines.map((l) => l[0]))].map((m) => lines.filter((l) => l[0] === m).reduce((a, l) => a + Number(option(l, "size")), 0)));
/** the command with a file of these numbers next to the code */
function planned(ref: string, numbers: object | string, tree: World, args: string[] = [], env?: Record<string, string>): Promise<Ran> {
  const name = "numbers-" + ++runs + ".json";
  copy.write(name, "\uFEFF" + (typeof numbers === "string" ? numbers : JSON.stringify(numbers)));
  return run("group", [ref, "--numbers", path.join(copy.root, name), "--bankroll", "100", ...args], tree, env);
}
const tries = (out: string) => [...out.matchAll(/^TRY {6}npm run trade -- (.*) --dry-run$/gm)].map((m) => m[1].match(/"[^"]*"|\S+/g)!.map((a) => a.replaceAll('"', "")));
const option = (line: string[], name: string) => line[line.indexOf("--" + name) + 1];
const money = (out: string) => [...out.matchAll(/^MONEY {4}(.*(?:\n {9}.*)*)/gm)].map((m) => m[1]);
const lost = (out: string) => Number(out.match(/^PLAN .* can lose (\d+(?:\.\d+)?)/m)?.[1] ?? 0), needs = (out: string) => Number(out.match(/^PLAN .* at most ([\d.]+) sMONEY out of the wallet/m)?.[1] ?? 0);

// ---- a contest whose markets hang two levels deep: bundles, what is in them, and a number for each of those
const CONTEST = "https://deep.seer.pm/contests/round9", score = (name: string) => "What will be the score of " + name + " in Round 9?";
const leaves = [[4, "a/one", 2, 0], [5, "a/two", 2, 1], [6, "b/three", 3, 0], [7, "b/four", 3, 1]] as const;
const contest: World = {
  markets: [
    { n: 1, name: "How many of [bundle] are judged?", outcomes: ["Bundle A", "Bundle B"], template: 1, numbers: 2, top: 100 },
    { n: 2, name: "Which of Bundle A are judged?", outcomes: ["a/one", "a/two"], template: 3, parent: 1, slot: 0 },
    { n: 3, name: "Which of Bundle B are judged?", outcomes: ["b/three", "b/four"], template: 3, parent: 1, slot: 1 },
    ...leaves.map(([n, name, parent, slot]) => ({ n, name: score(name), outcomes: ["DOWN", "UP"], template: 1, top: 100, parent, slot })),
  ],
  pools: leaves.flatMap(([n, , parent, slot]) => [{ of: [n, 0] as [number, number], price: 0.3, against: [parent, slot] as [number, number] }, { of: [n, 1] as [number, number], price: 0.7, against: [parent, slot] as [number, number] }]),
  has: { money: 100 },
};
const entry = (n: number, ref: string, group: { id: string; name: string }, more: object = {}) => ({ ref, chain: 100, address: at(n), kind: "market", site: "address", name: "", active: true, addedAt: "", group, ...more });
// ---- one question in three parts, each on what the one before it leaves open
const BOOK = "https://opportunity.seer.pm/markets/100/" + at(11), book = { name: "Which book wins?", template: 2 };
const parts: World = {
  markets: [{ ...book, n: 11, outcomes: ["Ash", "Birch", "Other"] }, { ...book, n: 12, outcomes: ["Cedar", "Dogwood", "Other"], parent: 11, slot: 2 }, { ...book, n: 13, outcomes: ["Elm", "Fir", "Other"], parent: 12, slot: 2 }],
  pools: ([[11, 0, 0.2], [11, 1, 0.15], [12, 0, 0.1], [12, 1, 0.1], [13, 0, 0.05], [13, 1, 0.12]] as const).map(([n, slot, price]) => ({ of: [n, slot] as [number, number], price })),
  has: { money: 100 },
};
// ---- a session: the same question for each of two people who may be chosen
const SESSION = "https://foresight.kleros.io/market/" + at(21), choice = (who: string) => "How many will come if " + who + " is chosen?";
const session: World = {
  markets: [{ n: 21, name: "Who is chosen?", outcomes: ["Ann", "Bob"] }, { n: 22, name: choice("Ann"), outcomes: ["DOWN", "UP"], template: 1, top: 1000, parent: 21, slot: 0 }, { n: 23, name: choice("Bob"), outcomes: ["DOWN", "UP"], template: 1, top: 1000, parent: 21, slot: 1 }],
  pools: ([[22, 0, 0.5, 0], [22, 1, 0.5, 0], [23, 0, 0.6, 1], [23, 1, 0.4, 1]] as const).map(([n, slot, price, on]) => ({ of: [n, slot] as [number, number], price, against: [21, on] as [number, number] })),
  has: { money: 100 },
};
const round = { id: "deep:round9", name: "Round 9 of all" }, whole = { id: "opportunity:" + at(11), name: "Which book wins?" }, who = { id: "foresight:" + at(21), name: "The visitors" };
copy.write("markets.json", JSON.stringify({ markets: [...leaves.map(([n]) => entry(n, CONTEST, round)), ...[11, 12, 13].map((n) => entry(n, BOOK, whole)), ...[22, 23].map((n) => entry(n, SESSION, who))] }));

test("a contest is one table: a number, what is different in the name, the prices and what they stand for, what the wallet holds, and what is said once", async () => {
  const r = await run("group", [CONTEST, "--chain", "100"], { ...contest, has: { money: 100, "5.1": 3, "3.0": 2 } });
  assert.equal(r.status, 0, r.err + r.out);
  assert.match(r.out, /^GROUP {4}"Round 9 of all": 4 markets on Gnosis, in sMONEY\.\n {9}Each of them asks: "What will be the score of <name> in Round 9\?"\n\nALIKE {4}All of them are of one kind\. This is what holds for "a\/one", /);
  assert.match(r.out, /^PAYS {5}a number from 0 to 100: "UP" \(outcome 1\) pays .* Paid in "a\/one" tokens of the market above\.$/m);
  assert.match(r.out, /^ONLY IF {2}"a\/one" is one of the right answers in the multi-select market "Which of Bundle A are judged\?" .*\n {9}and only if "Bundle A" gets a share of the total in "How many of \[bundle\] are judged\?"/m);
  assert.match(r.out, /^WORTH {4}No pool says what one of the tokens is worth that these markets are paid with\. .*\n {9}One sMONEY makes one of each of the 4 tokens of this kind, and all 4 together pay 1 sMONEY\. .* takes 1\/4 = 0\.25 for each\.\n {9}What one of them pays once everything above has come true is not known either, /m);
  assert.match(r.out, /^ {2}# {2}name +DOWN +UP {2}stands for {2}holds +has to pay with {2}state {2}address$/m);
  assert.match(r.out, new RegExp("^ {2}1 {2}\"a/one\" +0\\.3000 {2}0\\.7000 +70 {2,}open {3}" + at(4) + "$", "m"));
  assert.match(r.out, new RegExp("^ {2}2 {2}\"a/two\" +0\\.3000 {2}0\\.7000 +70 {2}3 UP {2,}open {3}" + at(5) + "$", "m"));
  assert.match(r.out, new RegExp("^ {2}3 {2}\"b/three\" +0\\.3000 {2}0\\.7000 +70 {2,}2 {2}open {3}" + at(6) + "$", "m"));
  assert.match(r.out, /^STATE {4}All: Nobody has answered yet\.$/m);
  assert.match(r.out, /^WALLET {3}100 sMONEY, 1 xDAI for fees\. It has tokens of the markets above them: npm run portfolio shows those\.$/m);
  assert.match(r.out, /^READ {5}What to estimate here, and what goes wrong most: skills\/seer-trade-market\/kinds\/groups\.md, skills\/seer-trade-market\/kinds\/number\.md and skills\/seer-trade-market\/kinds\/conditional\.md\nNEXT {5}npm run market -- <address> --chain 100 shows one of them with its rules and its pools\.\n {9}To find trades, .*\n {9}A number alone is what UP is expected to pay: .*\n(?: {9}.*\n)* {9}npm run group -- https:\/\/deep\.seer\.pm\/contests\/round9 --chain 100 --numbers <file> --bankroll <how much sMONEY>$/m);
  assert.deepEqual(r.end.sent, []);
  // its name is enough, also one of several words, and so is the address of one of its markets
  for (const ref of [["round", "9", "of", "ALL"], [at(6)], ["deep:round9"]]) assert.equal((await run("group", [...ref, "--chain", "100"], { ...contest, has: { money: 100, "5.1": 3, "3.0": 2 } })).out.replace(/npm run group -- .* --numbers/, ""), r.out.replace(/npm run group -- .* --numbers/, ""), ref.join(" "));
  // the markets below one of its bundles are a part of it, and keep the numbers of the whole
  links.means(at(3), [6, 7].map((n) => ({ chainId: 100, address: at(n), kind: "market", site: "address", name: "", link: "", group: { id: "children:100:" + at(3), name: "Which of Bundle B are judged?" } }) as never));
  const part = await run("group", [at(3), "--chain", "100"], contest);
  assert.match(part.out, /^GROUP {4}"Which of Bundle B are judged\?": 2 markets on Gnosis, in sMONEY\.$/m, part.err);
  assert.match(part.out, /^MARKETS {2}with their numbers on the bot's list\n.*\n {2}3 {2}"b\/three" .*\n {2}4 {2}"b\/four" /m);
  assert.doesNotMatch(part.out, /not on the bot's list/);
});

test("the trades of a contest come out of one mint, and each one does what the plan said when its turn comes", async () => {
  // the third market gets what the first two leave of their root's limit, and that is less than a trade of 50 cents
  const env = { ...budget, MAX_TRADE: "50", MIN_TRADE: "0.1" }, f = await planned(CONTEST, { "a/one": 0.95, "2": 0.4, "b/three": { own: 0.95, weight: 0.8 } }, contest, ["--weight", "0.7", "--parent-value", "0.25", "--unit-value", "0.25"], env), lines = tries(f.out);
  assert.equal(f.status, 0, f.err + f.out);
  assert.deepEqual(new Set(lines.map((l) => l[0])), new Set([at(4), at(5), at(6)]), f.out);
  assert.match(f.out, /^NUMBERS {2}1 and 2: Yours were taken for the part of the range .* They count 70%, the prices the rest\.\n {9}3: Yours were .* They count 80%, /m);
  for (const [n, name, yours] of [[1, "a/one", "0.95"], [2, "a/two", "0.4"], [3, "b/three", "0.95"]] as const) assert.match(f.out, new RegExp("^ {2}" + n + ' {2}"' + name + '" +UP +0\\.7 +' + yours + " +[\\d.]+ {2}trade \\d(, \\d)?$", "m"));
  assert.doesNotMatch(f.out, /not on the bot's list/);
  assert.ok(Math.abs(needs(f.out) - most(lines)) < 0.01, needs(f.out) + " " + most(lines));
  let tree = contest, spent = 0;
  const plan = money(f.out);
  for (const [i, line] of lines.entries()) {
    const t = await run("trade-run", [...line, "--yes"], tree, env);
    assert.equal(t.status, 0, t.err + t.out);
    assert.equal(money(t.out)[0], plan[i].replace("After the trades above, ", "").replace(/^no /, "No ").replaceAll(" by then ", " already ").replace(/\n +A trade above gets some of the same\. .*/, ""), "trade " + (i + 1));
    spent += Number(/^([\d.]+) sMONEY of new money/.exec(money(t.out)[0])?.[1] ?? 0);
    tree = { ...tree, has: t.end.has };
  }
  assert.ok(Math.abs(spent - needs(f.out)) < 0.01, "in all " + needs(f.out) + ", one by one " + spent);
  assert.ok(100 - tree.has!.money <= needs(f.out) + 0.01);
  // two bundles of three complete sets in all: one of the root, one of each bundle
  assert.deepEqual([1, 2, 3].map((n) => [0, 1, 2].filter((slot) => (tree.has![n + "." + slot] ?? 0) > 0).length > 0), [true, true, true]);
});

test("one question in several parts is one bet: its page's numbers, chances of the whole path, and one limit over all parts", async () => {
  const r = await run("group", [BOOK], parts);
  assert.equal(r.status, 0, r.err + r.out);
  assert.match(r.out, /^GROUP {4}"Which book wins\?": one question, spread over 3 markets on Gnosis, in sMONEY\.$/m);
  assert.match(r.out, new RegExp("^PARTS {4}1 {2}" + at(11) + " {2}options 0 and 1\\n {9}2 {2}" + at(12) + ' {2}options 2 and 3, if "Other" wins in part 1\\n {9}3 {2}' + at(13) + ' {2}options 4 and 5, if "Other" wins in part 2$', "m"));
  assert.deepEqual([...r.out.matchAll(/^ +(\d) {2}"(\w+)"(?:, none of these)? +(\S+) +(\d)$/gm)].map((m) => m.slice(1, 5).join(" ")), ["0 Ash 0.2000 1", "1 Birch 0.1500 1", "2 Cedar 0.1000 2", "3 Dogwood 0.1000 2", "4 Elm 0.0500 3", "5 Fir 0.1200 3", "6 Other - 3"]);

  const numbers = { Ash: 0.4, "3": 0.25, fir: 0.3 }, f = await planned(BOOK, numbers, parts, ["--weight", "0.8"]), lines = tries(f.out);
  assert.equal(f.status, 0, f.err + f.out);
  assert.match(f.out, /^ +Everything here together may lose at most 50 sMONEY \(50%\)\.\n(?: {9}.*\n)* {9}All parts of this question count as one bet there\.$/m);
  assert.ok(lines.length > 1 && new Set(lines.map((l) => l[0])).size > 1, "trades in more than one part: " + f.out);
  // each of them could take more than this one limit by itself
  const tight = await planned(BOOK, numbers, parts, ["--weight", "0.8", "--max-per-root", "0.05"]);
  assert.ok(lost(f.out) > 10 && lost(f.out) <= 20.001 && lost(tight.out) > 4 && lost(tight.out) <= 5.001, "one limit for all of them, 20 and then 5: " + lost(f.out) + ", " + lost(tight.out) + tight.err);
  for (const l of lines) assert.equal(l.includes("--absolute"), l[0] !== at(11), "in a part below the first the numbers have the whole path in them");
  for (const l of lines) {
    const t = await run("trade-run", [...l, "--dry-run"], parts);
    assert.equal(t.status, 0, t.err + t.out);
  }
  // where nothing new can be bought, nobody is told to write a file
  const over = await run("group", [BOOK], { ...parts, markets: parts.markets.map((m) => ({ ...m, final: 0 })) });
  assert.equal(over.status, 0, over.err + over.out);
  assert.match(over.out, /^NEXT {5}Nothing new can be bought in any of them now, for the reasons above\.\n {9}npm run market -- <address> --chain 100 shows /m);
  assert.doesNotMatch(over.out, /--numbers/);
  // what the wallet has in one part leaves less for the others
  const holding = await planned(BOOK, numbers, { ...parts, has: { money: 100, "12.0": 80 } }, ["--weight", "0.8"]);
  assert.match(holding.out, /, and 8 of that can be lost already with what the wallet holds\.$/m);
  assert.ok(lost(holding.out) > 0 && lost(holding.out) <= 12.001, holding.out);

  const wrong = await planned(BOOK, { Ash: 0.7, Fir: 0.5, Cedar: { own: 0.1 }, Oak: 0.1, "9": 0.1 }, parts, ["--parent-value", "0.5"]);
  assert.equal(wrong.status, 2);
  assert.equal(wrong.err.trim(), ["Nothing was planned. This has to be changed:",
    "Every number here is the chance that the option wins in the end, with everything above it: leave --parent-value and --unit-value out.",
    "There is no option number 9: the numbers here go from 0 to 6.", // JSON.parse puts numbers first
    'Option 2 "Cedar": an option has one number, the chance that it wins in the end, such as 0.12.',
    'There is no option called "Oak" in this group: write its name as it stands in the table, or its number.',
    "Your chances add up to 1.2, and only one of all options can win: they have to add up to 1 at most."].join("\n  "));
  // 198 options with four digits each are easily that much over
  assert.match((await planned(BOOK, { Ash: 0.4001, "3": 0.25, Fir: 0.35 }, parts)).err, /^ {2}Your chances add up to 1\.0001, and only one of all options can win: /m);
});

test("a pool without money is not said to be missing, in the table of the markets and beside the numbers", async () => {
  const words = [["few", "many"], ["none", "some"]], two: World = { ...session, markets: [session.markets[0], ...session.markets.slice(1).map(({ n, name, parent, slot }, i) => ({ n, name, outcomes: words[i], parent, slot }))], pools: session.pools.map((p) => (p.of[0] === 23 ? { ...p, dry: true } : p)) };
  const [table, bare, f] = await Promise.all([run("group", [SESSION], two), run("group", [SESSION], { ...two, pools: session.pools.slice(0, 2) }), planned(BOOK, { Ash: 0.4, "3": 0.25 }, { ...parts, pools: parts.pools.map((p) => (String(p.of) === "12,1" ? { ...p, dry: true } : p)) }, ["--weight", "0.8"])]);
  assert.match(table.out, /^ +2 {2}"Bob" +no money +no money +0x/m, table.out + table.err);
  assert.match(bare.out, /^ +2 {2}"Bob" +no pool +no money +0x/m, bare.out + bare.err);
  assert.match(f.out, /^NUMBERS[^]*\n +3 {2}"Dogwood" +no money +0\.25 /m, f.out + f.err);
});

test("in a session every market needs the chance of its own condition, and together they are 1 at most", async () => {
  const table = await run("group", [SESSION], session);
  assert.match(table.out, /^WORTH {4}No pool says how likely it is that what these markets depend on comes true\. .*\n {9}One sMONEY makes one of each of the 2 tokens of this kind, .* takes 1\/2 = 0\.5 for each\.$/m, table.err + table.out);
  assert.doesNotMatch(table.out, /unit-value/i, "a condition that comes true pays everything");
  const none = await planned(SESSION, { Ann: 0.8, Bob: 0.2 }, session);
  assert.equal(none.status, 2);
  assert.match(none.err, /^Nothing was planned\. This has to be changed:\n {2}All: No pool says how likely it is that what these markets depend on comes true\. .* "parentValue" for a market in the file, or --parent-value for all of them, from 0 to 1\.\n/);
  const much = await planned(SESSION, { Ann: { own: 0.8, parentValue: 0.7 }, Bob: { own: 0.2, parentValue: 0.6 } }, session);
  assert.deepEqual([much.status, much.err.trim()], [2, 'Nothing was planned. This has to be changed:\n  The 2 different tokens that these markets are paid with are worth 1.3 together by your word ("parentValue"). One complete set makes one of each, so together they pay 1 at most.']);
  // 60% is 0.6: that is said of the market it was typed for, before anything is added up
  const percent = await planned(SESSION, { Ann: { own: 0.8, parentValue: 60 }, Bob: { own: 0.2, parentValue: "35%" } }, session);
  assert.deepEqual([percent.status, percent.err.trim()], [2, ["Nothing was planned. This has to be changed:", '1 "Ann": "parentValue": 60 is more than 1: write a part of 1, so 60% is 0.6.', '2 "Bob": "parentValue": "35%" is a percentage: write it as a part of 1, 0.35.'].join("\n  ")]);
  const f = await planned(SESSION, { Ann: { own: 0.8, parentValue: 0.6 }, Bob: { own: 0.1, "parent-value": 0.35 } }, session, ["--weight", "0.8"]), lines = tries(f.out);
  assert.equal(f.status, 0, f.err + f.out);
  assert.deepEqual(lines.map((l) => [l[0], option(l, "parent-value")]).sort(), [[at(22), "0.6"], [at(23), "0.35"]]);
  assert.ok(Math.abs(needs(f.out) - most(lines)) < 0.01, f.out);
});

test("everything that is wrong is said at once, and nothing is planned", async () => {
  const f = await planned(CONTEST, { nobody: 0.5, "1": 1.5, "a/two": { own: 0.5, wieght: 1 }, "b/three": 0.4, "3": 0.5 }, contest, ["--parent-value", "0.25"]);
  assert.equal(f.status, 2, f.out);
  assert.match(f.err, /^Nothing was planned\. This has to be changed:\n {2}There is no market called "nobody" in this group: .*\n {2}2 "a\/two": Nobody knows what "wieght" means in these numbers: .*\n {2}3 "b\/three": it is in the file twice, as "(b\/three|3)" and as "(3|b\/three)": give it once\.\s*$/);
  const range = await planned(CONTEST, { "1": 1.5 }, contest, ["--parent-value", "0.25"]);
  assert.equal(range.status, 2);
  assert.match(range.err, /^Nothing was planned\. This has to be changed:\n {2}1 "a\/one": .*1\.5/);
  const cases: Array<[string[], RegExp]> = [
    [[], /^usage: npm run group -- <link> \[--numbers <file> --bankroll 20\]\n[^]*On the bot's list:\n {2}npm run group -- https:\/\/deep\.seer\.pm\/contests\/round9 --chain 100 {3}"Round 9 of all", 4 markets\n/],
    [[CONTEST, "0.5"], /^Nobody knows what "0\.5" is for: /],
    [[CONTEST, "--weight", "0.5"], /^--weight, --parent-value and --unit-value are about your numbers, and there are none: give them too, --numbers <file>\.\s*$/],
    [[CONTEST, "--numbers", "nowhere.json"], /^The file nowhere\.json could not be read \(ENOENT: no such file or directory\): give its whole path\.\s*$/],
    [[CONTEST, "--nubmers", "x"], /^There is no option --nubmers here\. /],
    [[CONTEST, "--kelly", "0.9"], /^--kelly can only be made smaller than 0\.25 in a bot that trades by itself, not 0\.9: leave it out\.\s*$/],
  ];
  for (const [args, says] of cases) {
    const r = await run("group", args, contest);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.err, says);
    assert.equal(r.out, "");
  }
});

test("a market that a person took off the list keeps its number, is only shown while something is held there, and gets no trade", async () => {
  const before = readFileSync(path.join(copy.root, "markets.json"), "utf8");
  copy.write("markets.json", JSON.stringify({ markets: leaves.map(([n], i) => entry(n, CONTEST, round, i === 1 ? { active: false } : {})) }));
  try {
    const [without, holding] = await Promise.all([run("group", [CONTEST], contest), run("group", [CONTEST], { ...contest, has: { money: 100, "5.1": 3 } })]);
    assert.doesNotMatch(without.out, /"a\/two" +0/);
    assert.match(without.out, /^ {9}1 more market is not traded any more, and the wallet holds nothing there: 2\.$/m);
    assert.match(without.out, /^ {2}3 {2}"b\/three" /m);
    assert.match(holding.out, /^ {2}2 {2}"a\/two" .* 3 UP {2,}off the list {2}0x/m);
    assert.match(holding.out, /^ +2: It is not traded any more\. What the wallet holds there can still be sold, /m);
    const f = await planned(CONTEST, { "2": 0.2 }, contest, ["--parent-value", "0.25", "--unit-value", "0.25"]);
    assert.deepEqual([f.status, tries(f.out)], [0, []]);
    assert.match(f.out, /^LEFT OUT 2: It is not traded any more\. [^]*\nPLAN: no trade\. Nothing new can be bought in any of the markets that you have numbers for\.\s*$/m);
  } finally {
    copy.write("markets.json", before);
  }
});

test("a link that is not on the list is looked up: its markets have no numbers, and it says that nothing there can be queued", async () => {
  const before = readFileSync(path.join(copy.root, "markets.json"), "utf8"), link = "https://deep.seer.pm/contests/another", other = { id: "deep:another", name: "Another one" };
  links.means(link, leaves.map(([n]) => ({ chainId: 100, address: at(n), kind: "market", site: "deep", name: "", link: "", group: other, note: "One of its markets is left out." }) as never));
  links.means("https://app.seer.pm/markets/100/alone", [{ chainId: 100, address: at(6), kind: "market", site: "app", name: "", link: "" } as never]);
  links.fails("https://deep.seer.pm/contests/silent", "Seer's website did not answer. Try again in a few minutes.", true);
  copy.write("markets.json", JSON.stringify({ markets: [] }));
  try {
    const r = await run("group", [link], contest);
    assert.equal(r.status, 0, r.err + r.out);
    assert.match(r.out, /^GROUP {4}"Another one": 4 markets on Gnosis, in sMONEY\.\n {9}Each of them asks: .*\n {9}One of its markets is left out\.\n {9}It is not on the bot's list as a group, and only a market on that list can be queued\. A person puts all of it there with: npm start$/m);
    assert.match(r.out, /^ {2}name +DOWN +UP {2}stands for {2}state {2}address$/m);
    const byName = await planned(link, { "b/three": 0.95 }, contest, ["--weight", "0.8", "--parent-value", "0.25", "--unit-value", "0.25"]), byNumber = await planned(link, { "3": 0.95 }, contest);
    assert.equal(tries(byName.out).length, 1, byName.err + byName.out);
    assert.deepEqual([byNumber.status, byNumber.err.trim()], [2, "Nothing was planned. This has to be changed:\n  This group is not on the bot's list, so its markets have no numbers: write the name of the one you mean, or its address."]);
    const alone = await run("group", ["https://app.seer.pm/markets/100/alone"], contest), silent = await run("group", ["https://deep.seer.pm/contests/silent"], contest);
    assert.deepEqual([alone.status, alone.err.trim()], [2, "That is one market by itself and no group. Look at it with: npm run market -- " + at(6) + " --chain 100"]);
    assert.deepEqual([silent.status, silent.err.trim()], [1, "Seer's website did not answer. Try again in a few minutes."]);
  } finally {
    copy.write("markets.json", before);
  }
});
