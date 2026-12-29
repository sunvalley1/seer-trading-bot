/** `plan` and `trade` as they are typed, sending included, each in a process of its own on a made-up chain that keeps books (fake-tree.ts). */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { codeCopy } from "./code-copy.js";
import type { End, Tree } from "./fake-tree.js";
import { inParts } from "./parts.js";

const test = inParts(3);
const copy = codeCopy();
test.after(() => copy.remove());
const KEY = generatePrivateKey(), ME = privateKeyToAddress(KEY), at = (n: number) => "0x" + n.toString(16).padStart(40, "0");

type Ran = { status: number | null; out: string; err: string; end: End; spent: Array<{ id?: string; undoes?: string; usd: number; size: number }>; stands: string[] };
let runs = 0;
/** `mode` budget: the agent's own key signs, and it has limits. approve: a person looks, and nothing is ever sent here. */
async function run(script: "trade-plan" | "trade-run" | "market-report", n: number, tree: Omit<Tree, "wallet">, args: string[], env: Record<string, string> = {}): Promise<Ran> {
  const file = path.join(copy.root, "end-" + ++runs), ledger = env.SEER_SPEND_LEDGER ?? file + ".spend";
  const r = await copy.start(script, [at(n), "--chain", "100", ...args], { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, SEER_SPEND_LEDGER: ledger, SEER_BOT_HOME: ledger + ".keys", SEER_CONVERSIONS: file + ".changes", BOT_MODE: "approve", ...env }, "fake-tree.ts");
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { ...r, end: lines(file)[0] ?? { sent: [], has: {} }, spent: lines(ledger).filter((l) => !l.stands), stands: lines(ledger).flatMap((l) => l.stands ?? []) };
}
const budget = { BOT_MODE: "budget", PRIVATE_KEY: KEY, MAX_TRADE: "5", MAX_DAILY: "10", BANKROLL_MAX: "50" };
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, a + " is not " + b);
const lineOf = (text: string, head: string) => text.split("\n").find((l) => l.startsWith(head))?.trim();

/** a root market, one that hangs on its first outcome, and one that hangs on the first outcome of that */
const rain = { n: 1, name: "Does it rain?", outcomes: ["Yes", "No"] }, wet = { n: 2, name: "Who gets wet?", outcomes: ["A", "B"], parent: 1, slot: 0 }, ill = { n: 3, name: "Who falls ill?", outcomes: ["C", "D"], parent: 2, slot: 0 };
const pools: Tree["pools"] = [{ of: [1, 0], price: 0.4 }, { of: [1, 1], price: 0.57 }, { of: [2, 0], price: 0.3, against: [1, 0] }, { of: [2, 1], price: 0.65, against: [1, 0] }];
const under: Omit<Tree, "wallet"> = { markets: [rain, wet], pools, has: { money: 100 } };

test("plan: what was not said, or could mean two things, ends with the right form, and nothing is planned", async () => {
  const [none, wrong, proposal, loose] = await Promise.all([
    run("trade-plan", 1, under, []),
    run("trade-plan", 2, under, ["--own", "0=0.7", "--absolute"]),
    run("trade-plan", 1, under, ["--own", "0=0.7", "--vol", "3"]),
    run("trade-plan", 1, under, ["--own", "0=0.7", "--kelly", "0.5"], budget),
  ]);
  assert.equal(none.status, 2);
  assert.match(none.out, /^MARKET {3}Does it rain\?/m);
  assert.match(none.err, /^No numbers were given, so nothing was planned\. Give the chance of each outcome, --own "0=0\.62,invalid=0\.02"\./);
  assert.deepEqual([wrong.status, wrong.out.trim()], [2, ""]);
  assert.match(wrong.err, /so a price holds for the case that what it depends on comes true: leave --absolute out, and give your numbers for that case\.$/m);
  assert.deepEqual([proposal.status, proposal.err.trim()], [2, "--vol is for futarchy proposals, and this market is none: leave it out."]);
  assert.deepEqual([loose.status, loose.err.trim()], [2, "--kelly can only be made smaller than 0.25 in a bot that trades by itself, not 0.5: leave it out."]);
});

test("plan: a market without a pool, and numbers that say what the prices say, end with one line that says why", async () => {
  const [bare, same] = await Promise.all([run("trade-plan", 2, { ...under, pools: pools.slice(0, 2) }, ["--own", "0=0.7"]), run("trade-plan", 1, under, ["--own", "0=0.4"])]);
  assert.equal(bare.status, 0, bare.err);
  assert.match(bare.out, /\nPLAN: no trade\. Nobody has made a pool for this market, so nothing can be traded there\.\n$/);
  assert.equal(same.status, 0, same.err);
  assert.match(same.out, /\nPLAN: no trade\. [^\n]+\n$/);
});

test("the page of a market says when no trade fits into its pools, so that nobody looks for an opinion in vain", async () => {
  // each pool takes less than half a dollar of tokens, and one of the money is $1.25
  const tiny: Omit<Tree, "wallet"> = { ...under, pools: [{ of: [1, 0], price: 0.4, takes: 0.3 }, { of: [1, 1], price: 0.57, takes: 0.2 }] };
  const [small, plan, large] = await Promise.all([run("market-report", 1, tiny, []), run("trade-plan", 1, tiny, ["--own", "0=0.7", "--weight", "1", "--bankroll", "20"], budget), run("market-report", 1, under, [])]);
  assert.equal(small.status, 0, small.err);
  assert.match(small.out, /^NEW {6}No new position can be opened here\. Its pools are too small now: at most \$0\.37 can go into one trade, and \$0\.50 is the least for a trade \(MIN_TRADE\)\.$/m);
  assert.match(small.out, /^NEXT {5}Whoever holds tokens of it looks for the way out with: npm run unwind /m);
  assert.doesNotMatch(small.out, /^READ|npm run plan/m);
  assert.match(plan.out, /^ {2}buying outcome 0: At most \$0\.\d+ can go in here, and \$0\.50 is the least for a trade[^]*\nPLAN: no trade\. /m);
  assert.equal(large.status, 0, large.err);
  assert.match(large.out, /^NEW {6}A position can be opened here\.$/m);
  assert.match(large.out, /^NEXT {5}npm run plan -- /m);
});

test("plan: beside the numbers a pool without money is not said to be missing", async () => {
  const dry = await run("trade-plan", 1, { ...under, pools: [pools[0], { ...pools[1], dry: true }] }, ["--own", "0=0.7", "--weight", "0.5", "--bankroll", "20"]);
  assert.equal(dry.status, 0, dry.err);
  assert.match(dry.out, /^ +1 {2}"No" +- +no money at its price any more \(the last one was 0\.5700\)$/m);
  assert.match(dry.out, /^ +1 {2}"No" +no money$/m);
  assert.match(dry.out, /^NUMBERS[^]*\n +2 {2}Invalid +no pool$/m);
});

test("prices that do not add up to 1 are no reason for a bet: what the complete set brings instead is said with it", async () => {
  const cheap: Omit<Tree, "wallet"> = { markets: [rain], pools: [{ of: [1, 0], price: 0.4 }, { of: [1, 1], price: 0.4 }], has: { money: 100 } }, view = ["--weight", "0.5", "--bankroll", "20"];
  const [scaled, partly, meant] = await Promise.all(["0=0.49,1=0.49,invalid=0.02", "0=0.5,1=0.48,invalid=0.02", "0=0.8,1=0.18,invalid=0.02"].map((own) => run("trade-plan", 1, cheap, ["--own", own, ...view])));
  for (const r of [scaled, partly]) {
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /^SETS {5}One token of every outcome together is made from exactly 1 and pays back exactly 1, in sMONEY\. .*\n {9}make them and sell each outcome that has a pool, 2 sales: -2[\d.]* sMONEY\n {9}buy every outcome and put them together, 3 purchases: not possible, 1 outcome cannot be bought$/m);
    assert.match(r.out, /\nPLAN: no trade\. /);
  }
  // nobody is sent to a set that the same page says cannot be bought
  assert.match(scaled.out, /^NOTE {5}For outcomes 0, 1 you gave the pool's price, scaled to add up to 1\. That was read as no view\. If you do mean it, every outcome looks too cheap here, which is no view on the answer, and a complete set \(one token of every outcome\) cannot be bought for less than the 1 that it pays\.$/m);
  assert.match(partly.out, /but only because the prices do not add up to 1: every outcome looks too cheap here, which is no view on the answer, and a complete set \(one token of every outcome\) cannot be bought for less than the 1 that it pays\./);
  for (const r of [scaled, partly]) assert.doesNotMatch(r.out, /for sure/);
  // a view of its own is one, whatever the prices add up to
  assert.match(meant.out, /^PLAN {5}/m, meant.out + meant.err);
  assert.doesNotMatch(meant.out, /^SETS/m);
});

test("a person with a browser wallet, where the bot signs with its own keys: every line to go on with says who signs", async () => {
  const theirs = { ...budget, LIQUIDITY_WALLET: "" }, view = ["--own", "0=0.7", "--weight", "0.5", "--bankroll", "20", "--account", ME], end = (signer: string) => new RegExp(signer + " --expect-account " + ME + " --dry-run$");
  const [plan, own, sol, inPass] = await Promise.all([theirs, budget, { ...budget, SEER_AGENT: "sol" }, { ...budget, SEER_AGENT: "sol", PASS_DIR: copy.root }].map((env) => run("trade-plan", 1, under, view, env))), tried = lineOf(plan.out, "TRY")!;
  assert.match(tried, end(" --signer metamask"), plan.out + plan.err);
  assert.match(lineOf(own.out, "TRY")!, end(" --bankroll 20"), "the bot's own wallet signs with its key, as always here");
  // of several agents the one that was named goes with both lines; in a pass no command has to be told who it is
  assert.match(lineOf(sol.out, "QUEUE")!, / --bankroll 20 --agent sol --note "/, sol.out + sol.err);
  assert.match(lineOf(sol.out, "TRY")!, / --bankroll 20 --agent sol /);
  assert.doesNotMatch(inPass.out, /--agent/, inPass.err);
  const typed = tried.split(" --chain 100 ")[1].split(" ").map((w) => w.replaceAll('"', "")), [dry, more] = await Promise.all([run("trade-run", 1, under, typed, theirs), run("trade-run", 1, { ...under, has: { money: 100, "1.0": 5, "1.1": 5, "1.2": 5 } }, typed, theirs)]);
  assert.equal(dry.status, 0, dry.out + dry.err);
  assert.match(dry.out, new RegExp("^SIGNER {3}metamask {2}" + ME + "$", "m"));
  assert.equal(more.status, 3, more.out + more.err);
  assert.ok(more.err.includes("npm run unwind -- " + at(1) + " --chain 100 --signer metamask --expect-account " + ME + " --"), more.err);
});

test("a wallet without the market's money: the plan ends with that, and not with a word about the numbers", async () => {
  // the numbers make buying "Yes" worth it, and the bet against it not
  const [bare, some] = await Promise.all(([{}, { money: 0.1 }] as Array<Record<string, number>>).map((has) => run("trade-plan", 1, { ...under, has }, ["--own", "0=0.7", "--weight", "0.5", "--bankroll", "20", "--account", ME])));
  assert.equal(bare.status, 0, bare.err);
  assert.match(bare.out, /\nPLAN: no trade\. The wallet has nothing to trade with\.\n$/);
  assert.match(some.out, /\nPLAN: no trade\. At most \$0\.\d+ can go in here, and \$0\.50 is the least for a trade[^\n]*\n$/);
});

test("the line that plan prints is judged by trade with the same numbers, before and after it is sent", async () => {
  const plan = await run("trade-plan", 2, under, ["--own", "0=0.7", "--weight", "0.5", "--bankroll", "20"], budget);
  assert.equal(plan.status, 0, plan.err);
  assert.match(plan.out, /^PLAN {5}one trade, expected to gain/m);
  const line = plan.out.match(/^TRY {6}npm run trade -- (\S+) --chain 100 (.*) --dry-run$/m)!;
  assert.equal(line[1], at(2));
  assert.match(line[2], / --own "0=0\.7" --pools parent --weight 0\.5 --bankroll 20 --expect-account 0x/);
  const typed = line[2].split(" ").map((w) => w.replaceAll('"', "")), [dry, live] = await Promise.all([run("trade-run", 2, under, [...typed, "--dry-run"], budget), run("trade-run", 2, under, [...typed, "--yes"], budget)]);
  for (const r of [dry, live]) {
    assert.equal(r.status, 0, r.err);
    for (const head of ["COSTS", "GAINS", "LOSES", "MONEY"]) assert.equal(lineOf(r.out, head), lineOf(plan.out, head));
  }
  assert.deepEqual([dry.end.sent, dry.spent], [[], []]);
  const size = Number(typed[typed.indexOf("--size") + 1]);
  assert.deepEqual(live.end.sent, ["approve money", "approve 1.0", "split " + size + " of market 1", "swap " + size + " 1.0 into 2.0"]);
  // what the limits count is exactly what has left the wallet
  near(live.end.has.money, 100 - size);
  assert.deepEqual(live.spent.map((x) => x.size), [size]);
  near(live.spent[0].usd, 1.25 * size);
  near(live.end.has["1.1"], size);
  assert.match(live.out, /^DONE {5}[\d.]+ "A" \(outcome 0\) came in, and [\d.]+ sMONEY went out\.$/m);
});

test("one outcome in two ways, in its own pool and by selling the others: the second line is made to be sent after the first", async () => {
  // neither pool takes much, so both ways together bring more than one of them
  const tree: Omit<Tree, "wallet"> = { markets: [rain], pools: [{ of: [1, 0], price: 0.4, takes: 1 }, { of: [1, 1], price: 0.57, takes: 4 }], has: { money: 100 } };
  const small = { ...budget, MIN_TRADE: "0.2" }, plan = await run("trade-plan", 1, tree, ["--own", "0=0.9", "--weight", "0.8", "--bankroll", "20"], small), [, most, lose] = plan.out.match(/Together they take at most ([\d.]+) sMONEY out of the wallet and can lose ([\d.]+)\./)?.map(Number) ?? [];
  const lines = [...plan.out.matchAll(/^TRY {6}npm run trade -- \S+ --chain 100 (.*) --dry-run$/gm)].map((m) => m[1].split(" ").map((w) => w.replaceAll('"', "")));
  assert.equal(lines.length, 2, plan.out + plan.err);
  assert.deepEqual(lines.map((l) => [l[l.indexOf("--outcome") + 1], l.includes("--allow-add")]), [["0", false], ["0", true]]);
  assert.equal(plan.out.match(/^ +A trade above gets some of the same\. This adds to that, so --allow-add stands in the commands below\.$/gm)?.length, 1, plan.out);
  const one = await run("trade-run", 1, tree, [...lines[0], "--yes"], small);
  assert.equal(one.status, 0, one.err + one.out);
  const two = await run("trade-run", 1, { ...tree, has: one.end.has }, [...lines[1], "--yes"], small);
  assert.equal(two.status, 0, two.err + two.out);
  // a sale gives back a part of what the sets took
  const gone = 100 - two.end.has.money;
  assert.ok(two.end.has["1.0"] > one.end.has["1.0"] && gone < most && Math.abs(gone - lose) < 0.01, gone + " is gone. The plan said that " + most + " goes out at the most, and that " + lose + " can be lost");
});

test("shares, several right answers and a range: the line that plan prints is bought, and the wallet gets what was said", async () => {
  // a range starts at an amount of its own, and without an upper end nothing is one
  const kinds: Array<[Tree["markets"][number], number[], string[]]> = [
    [{ n: 10, name: "How is it shared out?", outcomes: ["A", "B", "C"], template: 1, top: 100, numbers: 3 }, [0.2, 0.3, 0.45], ["--own", "0=0.45"]],
    [{ n: 11, name: "Who is in?", outcomes: ["A", "B", "C"], template: 3 }, [0.3, 0.25, 0.35], ["--pd", "0=0.9,1=0.3,2=0.3", "--none", "invalid"]],
    [{ n: 12, name: "How much rain?", outcomes: ["DOWN", "UP"], template: 1, top: 100 }, [0.4, 0.58], ["--own", "1=0.8"]],
  ];
  await Promise.all(kinds.map(async ([m, prices, numbers]) => {
    const tree: Omit<Tree, "wallet"> = { markets: [m], pools: prices.map((price, i) => ({ of: [m.n, i], price })), has: { money: 100 } }, plan = await run("trade-plan", m.n, tree, [...numbers, "--weight", "0.8", "--bankroll", "20"], budget), first = plan.out.slice(plan.out.indexOf("\n1. "));
    const line = first.match(/^TRY {6}npm run trade -- \S+ --chain 100 (.*) --dry-run$/m);
    assert.ok(line, plan.out + plan.err);
    const typed = line[1].split(" ").map((w) => w.replaceAll('"', "")), [dry, live] = await Promise.all([run("trade-run", m.n, tree, [...typed, "--dry-run"], budget), run("trade-run", m.n, tree, [...typed, "--yes"], budget)]);
    for (const r of [dry, live]) {
      assert.equal(r.status, 0, r.out + r.err);
      for (const head of ["PAYS", "COSTS", "WORTH", "GAINS", "LOSES", "MONEY"]) assert.equal(lineOf(r.out, head), lineOf(first, head));
    }
    const [, came, slot, went] = live.out.match(/^DONE {5}([\d.]+) "[^"]*" \(outcome (\d)\).* came in, and ([\d.]+) sMONEY went out\.$/m) ?? [];
    assert.ok(Math.abs(live.end.has[m.n + "." + slot] - Number(came)) < 1e-3 * Number(came), live.out);
    assert.ok(Math.abs(100 - live.end.has.money - Number(went)) < 1e-3 * Number(went), live.out);
  }));
}); // prettier-ignore

test("two parents deep, sets are made on every level, and pools against the root's money need none", async () => {
  const deep = { markets: [rain, wet, ill], pools: [...pools, { of: [3, 0], price: 0.5, against: [2, 0] }] as Tree["pools"], has: { money: 100 } };
  const root = { markets: [rain, wet], pools: [...pools.slice(0, 2), { of: [2, 0], price: 0.12 }] as Tree["pools"], has: { money: 100 } };
  const both = { ...under, pools: [...pools, { of: [2, 0], price: 0.12 }] as Tree["pools"] };
  const [three, direct, split, which, there] = await Promise.all([
    run("trade-run", 3, deep, ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
    run("trade-run", 2, root, ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
    run("trade-run", 2, root, ["--outcome", "0", "--route", "fade", "--size", "2", "--yes"], budget),
    run("trade-run", 2, both, ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
    run("trade-run", 2, { ...under, has: { money: 100, "1.0": 2, "1.1": 2, "1.2": 2 } }, ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
  ]);
  assert.equal(three.status, 0, three.err);
  assert.deepEqual(three.end.sent, ["approve money", "approve 1.0", "approve 2.0", "split 2 of market 1", "split 2 of market 2", "swap 2 2.0 into 3.0"]);
  near(three.end.has.money, 98);
  assert.match(three.out, /^MONEY {4}2 sMONEY of new money leaves the wallet \(\$2\.50\), on this way:$/m);
  assert.equal(direct.status, 0, direct.err);
  assert.deepEqual(direct.end.sent, ["approve money", "swap 2 money into 2.0"]);
  assert.match(direct.out, /If that does not happen, the tokens pay nothing and all that was spent is lost\./);
  assert.equal(split.status, 0, split.err);
  assert.deepEqual(split.end.sent, ["approve money", "approve 1.0", "approve 2.0", "split 2 of market 1", "split 2 of market 2", "swap 2 2.0 into money"]);
  near(split.spent[0].usd, 2.5); // all of the sets, although a part comes back at once
  assert.deepEqual([which.status, which.end.sent], [2, []]);
  assert.match(which.err, /say which ones, --pools parent or --pools root\./);
  // sets that an earlier trade has left above are used first, and that is said
  assert.equal(there.status, 0, there.err);
  assert.deepEqual(there.end.sent, ["approve 1.0", "swap 2 1.0 into 2.0"]);
  assert.match(there.out, /^DONE {5}[\d.]+ "[^"]*" \(outcome 0\) came in, and 2 "Yes" tokens of the market above went out\.$/m);
});

test("a second trade on top of a first one has to be meant, and what is left of a closed position stops nothing", async () => {
  const buy = ["--outcome", "0", "--route", "direct", "--size", "2", "--dry-run"], sets = ["--outcome", "0", "--route", "split", "--size", "2", "--dry-run"];
  // three outcomes, and the wallet of a split that broke off before its second sale
  const three: Omit<Tree, "wallet"> = { markets: [{ n: 1, outcomes: ["A", "B", "C"] }], pools: [0.2, 0.3, 0.48].map((price, i) => ({ of: [1, i], price })), has: { money: 97, "1.1": 3, "1.2": 3, "1.3": 3 } };
  const [again, meant, left, half] = await Promise.all([
    run("trade-run", 1, { ...under, has: { money: 100, "1.0": 5 } }, buy),
    run("trade-run", 1, { ...under, has: { money: 100, "1.0": 5 } }, [...buy, "--allow-add"]),
    run("trade-run", 1, { ...under, has: { money: 100, "1.2": 7 } }, sets),
    // as the queue starts it for one of several agents
    run("trade-run", 1, three, ["--outcome", "2", "--route", "split", "--size", "3", "--dry-run"], { SEER_AGENT: "sol" }),
  ]);
  assert.equal(half.status, 3);
  assert.match(half.err, /^REFUSED {2}ALREADY HOLDING 3 tokens of outcome 2 in this market\. This would add to that\. There are also 3 tokens of outcome 1, which this trade sells: if it was this command that broke off, it is not done\.\n {9}Nothing was sent\. To turn what is there into money again: npm run unwind -- 0x0{39}1 --chain 100 --agent sol --expect-account 0x[0-9a-fA-F]{40} --dry-run\. To add on purpose: --allow-add$/m);
  assert.equal(again.status, 3);
  assert.match(again.err, /^REFUSED {2}ALREADY HOLDING 5 tokens of outcome 0 in this market\. [^\n]+\n {9}Nothing was sent\. To add on purpose: --allow-add$/m);
  assert.equal(meant.status, 0, meant.err);
  assert.equal(left.status, 0, left.err);
});

test("what a bet above this market is made of is left alone, unless a person says otherwise", async () => {
  const tree = { ...under, has: { money: 100, "1.0": 3 } }, buy = ["--outcome", "0", "--route", "direct", "--size", "2", "--dry-run"];
  const [left, used, alone] = await Promise.all([run("trade-run", 2, tree, buy), run("trade-run", 2, tree, [...buy, "--use-held"]), run("trade-run", 2, tree, [...buy, "--use-held"], budget)]);
  assert.equal(left.status, 0, left.err);
  assert.match(left.out, /^MONEY {4}2 sMONEY of new money leaves the wallet/m);
  assert.match(left.out, /The wallet also holds 3 "Yes" tokens of "Does it rain\?" as a bet of its own\. It is left as it is\./);
  assert.equal(used.status, 0, used.err);
  assert.match(used.out, /^MONEY {4}No new money leaves the wallet\.$/m);
  assert.match(used.out, /ATTENTION: 2 of those "Yes" tokens of "Does it rain\?" are a bet of their own\. With this they only pay if this trade is right as well\./);
  assert.equal(alone.status, 2);
  assert.match(alone.err, /^--use-held is for a person who looks at every trade/m);
});

test("a person is not asked more than twelve times for one trade, and a bot that signs by itself asks nobody", async () => {
  const seven = { n: 9, name: "Who is first?", outcomes: ["A", "B", "C", "D", "E", "F", "G"] }, tree: Omit<Tree, "wallet"> = { markets: [seven], pools: seven.outcomes.map((_, i) => ({ of: [9, i], price: i ? 0.1 : 0.4 })), has: { money: 100 } };
  const [asked, alone] = await Promise.all([run("trade-plan", 9, tree, ["--own", "0=0.8", "--bankroll", "100"]), run("trade-plan", 9, tree, ["--own", "0=0.8", "--bankroll", "100"], budget)]);
  // one permission for the money, the sets, and for each of the six others a permission and a sale
  assert.match(asked.out, /^ {2}making sets and selling outcomes 1, 2, 3, 4, 5, 6: It would ask for up to 14 confirmations in the wallet, and 12 is the most for one trade\.$/m, asked.out + asked.err);
  assert.doesNotMatch(asked.out, /--route split/);
  assert.doesNotMatch(alone.out + alone.err, /confirmations/);
});

test("the limits in dollars hold in the dry run as they do when it is sent", async () => {
  const buy = (size: string) => ["--outcome", "0", "--route", "direct", "--size", size], ledger = path.join(copy.root, "day.spend");
  copy.write("day.spend", JSON.stringify({ at: new Date().toISOString(), chain: 100, market: at(1), route: "direct", size: 6, usd: 7.5 }) + "\n");
  const full = { ...budget, SEER_SPEND_LEDGER: ledger };
  const [dry, live, day, person] = await Promise.all([run("trade-run", 1, under, [...buy("4.5"), "--dry-run"], budget), run("trade-run", 1, under, [...buy("4.5"), "--yes"], budget), run("trade-run", 1, under, [...buy("3"), "--dry-run"], full), run("trade-run", 1, under, [...buy("4.5"), "--dry-run"], { MAX_TRADE: "5" })]);
  for (const r of [dry, live]) {
    assert.deepEqual([r.status, r.end.sent, r.spent], [3, [], []]);
    assert.match(r.err, /^REFUSED {2}budget limit: this trade spends \$5\.63, over the limit of \$5 a trade \(MAX_TRADE\)\.$/m);
  }
  assert.equal(day.status, 3);
  assert.match(day.err, /budget limit: trades in the last 24 hours spent \$7\.50, and \$3\.75 more would pass the limit of \$10 a day \(MAX_DAILY\)\./);
  assert.equal(person.status, 3);
  assert.match(person.err, /^REFUSED {2}this trade spends \$5\.63, over the limit of \$5 a trade \(MAX_TRADE\)\.$/m);
});

test("a wallet that looks as if it had just enough: how much is missing is said, and not the same figure twice", async () => {
  const r = await run("trade-run", 1, { ...under, has: { money: 1.99996 } }, ["--outcome", "0", "--route", "split", "--size", "2", "--dry-run"]);
  assert.match(r.out, /^WALLET {3}2 sMONEY, /m);
  assert.equal(r.status, 3);
  assert.match(r.err, /^REFUSED {2}This takes 2 sMONEY, and the wallet is 0\.00004 short of that\.\n {9}Nothing was sent\. Send it more, or take a smaller --size\.$/m);
});

test("while the bot is stopped nothing is bought, and a dry run says so", async () => {
  const buy = ["--outcome", "0", "--route", "direct", "--size", "2"], file = path.join(copy.root, ".stopped");
  copy.write(".stopped", "now\n");
  try {
    const [live, dry] = await Promise.all([run("trade-run", 1, under, [...buy, "--yes"], budget), run("trade-run", 1, under, [...buy, "--dry-run"], budget)]);
    assert.deepEqual([live.status, live.end.sent, live.spent], [3, [], []]);
    assert.match(live.err, /^REFUSED {2}The bot is stopped \(npm stop\), so nothing new is bought\. To start it again: npm start\n {9}Nothing was sent\.$/m);
    assert.equal(dry.status, 0, dry.err);
    assert.match(dry.out, /But not now: The bot is stopped/);
    copy.write(".stopped", "2026-12-28T08:00:00.000Z\nWhile Opus was at work this has changed: markets.json. So the bot is stopped\n");
    const itself = await run("trade-run", 1, under, [...buy, "--yes"], budget);
    assert.deepEqual([itself.status, itself.end.sent], [3, []]);
    assert.match(itself.err, /^REFUSED {2}While Opus was at work this has changed: markets\.json\. So the bot is stopped\n {9}Nothing was sent\.$/m, "nobody has typed npm stop");
  } finally {
    rmSync(file);
  }
});

test("a trade that cannot be checked, or paid for on the network, is refused, tried or sent", async () => {
  const sets = ["--outcome", "0", "--route", "split", "--size", "2"];
  const [dry, live, poor, tiny] = await Promise.all([
    run("trade-run", 1, { ...under, blind: true }, [...sets, "--dry-run"], budget),
    run("trade-run", 1, { ...under, blind: true }, [...sets, "--yes"], budget),
    run("trade-run", 1, { ...under, has: { money: 100, coin: 0.001 } }, [...sets, "--yes"], budget),
    run("trade-run", 1, under, ["--outcome", "0", "--route", "direct", "--size", "0.0085", "--dry-run"], { ...budget, MIN_TRADE: "0.001" }),
  ]);
  for (const r of [dry, live]) {
    assert.deepEqual([r.status, r.end.sent, r.spent], [3, [], []]);
    assert.match(r.err, /^REFUSED {2}The whole trade could not be checked before sending\. Try again in a few minutes\./m);
  }
  assert.deepEqual([poor.status, poor.end.sent, poor.spent], [3, [], []]);
  assert.match(poor.err, /^REFUSED {2}The wallet has 0\.001 xDAI, and these 4 transactions need [\d.]+ in it for the network fee, although less than that is spent\. Send some xDAI to 0x/m);
  assert.equal(tiny.status, 3);
  assert.match(tiny.err, /^REFUSED {2}The gas of \$[\d.]+ is [\d.]+% of what is spent, over the limit of 10%\.$/m);
});

test("an agent's wallet that has only what a person sent: the trade makes its money first, in the same check, and only the trade counts", async () => {
  const sets = ["--outcome", "0", "--route", "split", "--size", "2"], tree = { ...under, has: { coin: 21 } }, two = { ...tree, has: { coin: 1.5 } };
  const [dry, live, person, fails, poor] = await Promise.all([
    run("trade-run", 1, tree, [...sets, "--dry-run"], budget),
    run("trade-run", 1, tree, [...sets, "--yes"], budget),
    run("trade-run", 1, tree, [...sets, "--dry-run"]),
    run("trade-run", 1, { ...tree, wrong: { 1: "reverts" } }, [...sets, "--yes"], budget),
    run("trade-run", 1, two, [...sets, "--yes"], budget),
  ]);
  for (const r of [dry, live]) {
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.out, /^FIRST {4}20 xDAI is changed into 16 sDAI by the savings vault\. Nothing is lost\.$/m);
  }
  assert.deepEqual([dry.end.sent, dry.spent], [[], []]);
  assert.deepEqual(live.end.sent, ["make 16 money of 20 coin", "approve money", "approve 1.1", "split 2 of market 1", "swap 2 1.1 into money"]);
  assert.equal(live.spent.length, 1, "changing the money is no trade");
  near(live.spent[0].usd, 2.5);
  // in approve mode it is the person's own wallet, and nothing in it is changed
  assert.equal(person.status, 3);
  assert.doesNotMatch(person.out + person.err, /FIRST|changed into/);
  // nothing of the trade was begun, so nothing is counted, and the queue keeps it for the next run (NOT_NOW in unfinished.ts)
  assert.deepEqual([fails.status, fails.end.sent, fails.spent], [3, ["make 16 money of 20 coin: reverts"], []]);
  assert.match(fails.err, /^REFUSED {2}"change 20 xDAI into sDAI" failed on the network, and nothing but its fee is gone: 0x[0-9a-f]{64}\n {9}Nothing of the trade was sent\. Try again in a few minutes\.$/m);
  assert.deepEqual([poor.status, poor.end.sent, poor.spent], [3, [], []]);
});

test("a step that fails: what went through before it, what is there now, and the command to go on with", async () => {
  const buy = ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], sets = ["--outcome", "0", "--route", "split", "--size", "2", "--yes"], fails = (n: number) => ({ ...under, wrong: { [n]: "reverts" as const } });
  // as the queue starts it for one of several agents
  copy.write("agents/sol/agent.json", JSON.stringify({ wallet: ME }));
  const sol = { ...budget, SEER_AGENT: "sol" }, [first, above, here] = await Promise.all([run("trade-run", 2, fails(3), buy, sol), run("trade-run", 2, fails(4), buy, sol), run("trade-run", 2, fails(6), sets, sol)]);
  rmSync(path.join(copy.root, "agents"), { recursive: true });
  for (const r of [above, here]) assert.deepEqual([r.status, r.spent.length, r.stands], [7, 1, [r.spent[0].id]], "money has left, so nothing takes it back any more");
  // only permissions went through in the first: what was written down before it began is taken back by a line of its own
  assert.deepEqual([first.status, first.spent.map((s) => s.usd), first.spent[1].undoes, first.stands], [7, [first.spent[0].usd, 0], first.spent[0].id, []]);
  assert.match(first.err, /STOPPED {2}This step did not go through: split 2 sMONEY into complete sets of "Does it rain\?"\n {9}Transaction 0x[0-9a-f]{64} reverted\.\n {9}Before it only permissions were given, and no money has moved\.\nHOLDS {4}100 sMONEY\nNEXT {5}Nothing was bought\. The same command tries it again, at the prices of then\./);
  assert.match(above.err, /This step did not go through: buy "A"\n.*reverted\.\n {9}Before it this went through:\n {11}split 2 sMONEY into complete sets of "Does it rain\?"\nHOLDS {4}98 sMONEY\n {9}in the market above: 2 "Yes" \(outcome 0\), 2 "No" \(outcome 1\), 2 Invalid \(outcome 2\)\nNEXT {5}The same command goes on with the complete sets that were made, if that is still worth it at the prices of then, and takes no new money for them\. [^\n]*npm run unwind -- 0x0{39}1 --chain 100 --agent sol --expect-account 0x[0-9a-fA-F]{40} --merge-only --dry-run/);
  assert.match(here.err, /This step did not go through: sell 2 "B"\n/);
  assert.match(here.err, /NEXT {5}To turn what is there into money again: npm run unwind -- 0x0{39}2 --chain 100 --agent sol --expect-account 0x[0-9a-fA-F]{40} --dry-run/);
  // and it does go on: the same command, with what the wallet holds after the second of these
  const on = await run("trade-run", 2, { ...under, has: above.end.has }, buy, budget);
  assert.equal(on.status, 0, on.err);
  assert.deepEqual([on.end.sent.at(-1), on.spent[0].usd], ["swap 2 1.0 into 2.0", 0]);
  near(on.end.has.money, 98);
  // of a trade that sells, the sets are there and none is sold: typed again it does not make them a second time, and says what they are
  const twice = await run("trade-run", 2, { ...under, has: here.end.has }, sets, budget);
  assert.deepEqual([twice.status, twice.spent.length, twice.end.has.money], [3, 0, here.end.has.money]);
  assert.match(twice.err, /^REFUSED {2}ALREADY HOLDING 2 tokens of outcome 0 in this market\. This would add to that\. Of every outcome 2 are there, and together those are nothing but money: a trade that did not get to its end leaves them\.\n {9}Nothing was sent\. To make money of the complete sets again: npm run unwind -- 0x0{39}2 --chain 100 --expect-account 0x[0-9a-fA-F]{40} --merge-only --dry-run\. To add on purpose: --allow-add$/m);
});

test("somebody has answered already: whoever approves a trade is told so by trade itself, and a bot that trades by itself leaves it", async () => {
  const no = { ...under, markets: [{ ...rain, answered: 1 }, wet] }, proposal: Omit<Tree, "wallet"> = { markets: [{ n: 1, name: "Is it built?", outcomes: ["Yes", "No"], prices: "gold in money", answered: 1 }], pools: [{ of: "gold", price: 2 }, { of: [1, 0], price: 2.2 }], has: { money: 100 } };
  for (const [n, tree, args, says] of [
    [1, no, ["--outcome", "0", "--route", "direct", "--size", "2"], /^STATE {4}Somebody answered "No"/m],
    // this one hangs on Yes
    [2, no, ["--outcome", "0", "--route", "direct", "--size", "2"], /^STATE {4}[^\n]+\n {9}The market above this one is answered against "Yes", which this one depends on: "No"\./m],
    [1, proposal, ["--outcome", "0", "--route", "buy", "--size", "2"], /^STATE {4}Somebody answered "No[^\n]*"/m],
  ] as Array<[number, Omit<Tree, "wallet">, string[], RegExp]>) {
    const [asked, alone] = await Promise.all([run("trade-run", n, tree, [...args, "--dry-run"]), run("trade-run", n, tree, [...args, "--yes"], budget)]);
    assert.equal(asked.status, 0, asked.out + asked.err);
    assert.match(asked.out, says);
    assert.deepEqual([alone.status, alone.end.sent], [3, []], alone.out);
    assert.match(alone.err, /^REFUSED {2}(?:Somebody answered "No|The market above this one is answered against "Yes")/m);
  }
});

test("trade: a slip in what was typed is answered with the right form, and nothing is sent", async () => {
  const buy = ["--outcome", "0", "--route", "direct", "--size", "2", "--dry-run"];
  const cases: Array<[string[], RegExp]> = [
    [["--outcome", "0", "--size", "2", "--dry-run"], /^Still missing: --route\.\nusage: npm run trade -- <link>/m],
    [["--route", "sideways", "--dry-run"], /^Still missing: --outcome, a --route from the list below instead of "sideways" and --size\.\nusage: /m],
    [["--outcome", "0", "--route", "direct", "--size", "2,5", "--dry-run"], /^--size has to be a number above 0, with a dot and without a unit, such as --size 10, not "2,5"\.$/m],
    [[...buy, "--weigth", "0.5"], /^There is no option --weigth here\./m],
    [[...buy, "--weight", "0.5"], /^--weight is about your numbers for the outcomes, and there are none/m],
    [buy.slice(0, -1), /^Nothing was sent\. Try it with --dry-run first/m],
    [["--outcome", "7", "--route", "direct", "--size", "2", "--dry-run"], /./],
  ];
  const got = await Promise.all(cases.slice(0, 6).map(([args]) => run("trade-run", 1, under, args)));
  got.forEach((r, i) => {
    assert.deepEqual([r.status, r.end.sent], [2, []], cases[i][0].join(" ") + "\n" + r.err);
    assert.match(r.err, cases[i][1]);
  });
  const wide = [...buy, "--slippage", "0.5"], [nobody, loose, person, worthless, many] = await Promise.all([
    run("trade-run", 1, under, cases[6][0]),
    run("trade-run", 1, under, wide, budget),
    run("trade-run", 1, under, wide),
    run("trade-run", 1, under, [...buy, "--own", "0=0.3"]),
    run("trade-run", 4, { markets: [{ n: 4, outcomes: [..."ABCDEFGHI"] }], pools: [..."ABCDEFGHI"].map((_, i) => ({ of: [4, i] as [number, number], price: 0.1 })), has: { money: 100 } }, ["--outcome", "0", "--route", "split", "--size", "2", "--dry-run"]),
  ]);
  assert.equal(nobody.status, 2, nobody.err);
  // how far a swap may fall behind its quote is a limit like the others: a person may set it, a bot that trades by itself may not
  assert.deepEqual([loose.status, loose.err.trim()], [2, "--slippage can only be made smaller than 0.02 in a bot that trades by itself, not 0.5: leave it out.\nNothing was sent."]);
  assert.equal(person.status, 0, person.err);
  assert.match(person.out, /^ {9}Each swap fails when it would bring over 50% less than its quote \(--slippage 0\.5\)\.$/m);
  assert.equal(worthless.status, 3);
  assert.match(worthless.err, /^REFUSED {2}One token costs [\d.]+ and is expected to pay [\d.]+: no gain\.$/m);
  assert.equal(many.status, 3);
  assert.match(many.err, /^REFUSED {2}This would sell 8 outcomes one after the other, and 7 are the most in one trade/m);
});

test("the endpoint that is asked first names the token of another market: it is not bought", async () => {
  const snow = { n: 5, name: "Does it snow?", outcomes: ["Yes", "No"] }, two: Omit<Tree, "wallet"> = { markets: [rain, snow], pools: [...pools.slice(0, 2), { of: [5, 0], price: 0.2 }], has: { money: 100 } };
  const buy = ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], [wrong, right] = await Promise.all([run("trade-run", 1, { ...two, mistakes: [[1, 0], [5, 0]] }, buy, budget), run("trade-run", 1, two, buy, budget)]);
  assert.deepEqual([wrong.status, wrong.end.sent, wrong.spent], [3, [], []], wrong.err + wrong.out);
  assert.match(wrong.err, /^REFUSED {2}Two endpoints do not say the same about what this market is made of, so one of them is wrong\.$/m);
  assert.deepEqual([right.status, right.end.has["1.0"]], [0, 5], right.err);
  // or it says that the money has one decimal more than it has: ten times what the limits allow would be paid
  const ten = await run("trade-run", 1, { ...two, counts: 19 }, buy, budget);
  assert.deepEqual([ten.status, ten.end.sent, ten.spent], [3, [], []], ten.err + ten.out);
  assert.match(ten.err, /^REFUSED {2}Two endpoints do not say the same about what this market is made of/m);
});

test("the price is wrong at the endpoint that was asked, in the pool and in its quotes: the check sees more than the swap would insist on, and nothing is sent", async () => {
  const wrong = (said: number): Omit<Tree, "wallet"> => ({ ...under, pools: [{ ...pools[0], said }, ...pools.slice(1)] });
  const [direct, sets, near] = await Promise.all([
    run("trade-run", 1, wrong(0.6), ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
    run("trade-run", 1, wrong(0.25), ["--outcome", "1", "--route", "split", "--size", "2", "--yes"], budget),
    run("trade-run", 1, wrong(0.41), ["--outcome", "0", "--route", "direct", "--size", "2", "--yes"], budget),
  ]);
  for (const [r, step, more] of [[direct, 'buy "Yes"', 50], [sets, 'sell 2 "Yes"', 60]] as Array<[Ran, string, number]>) {
    assert.deepEqual([r.status, r.end.sent, r.spent], [3, [], []], r.err + r.out);
    assert.ok(r.err.includes('REFUSED  "' + step + '" is not sent: in the check it brings ' + more + "% more than its quote says, so one of the endpoints is wrong or behind.\n         Nothing was sent."), r.err);
  }
  assert.equal(near.status, 0, near.err);
  assert.equal(near.end.has["1.0"], 5);
});
