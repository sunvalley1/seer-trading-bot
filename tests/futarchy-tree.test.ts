/** plan, trade, unwind, redeem and portfolio for futarchy proposals as they are typed, sending included, on a made-up chain that keeps books (fake-tree.ts). */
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

type Ran = { status: number | null; out: string; err: string; end: End; spent: Array<{ usd: number; size: number }> };
let runs = 0;
async function run(script: "trade-plan" | "trade-run" | "unwind" | "redeem" | "portfolio" | "market-report", n: number, tree: Omit<Tree, "wallet">, args: string[], env: Record<string, string> = {}): Promise<Ran> {
  const file = path.join(copy.root, "end-" + ++runs), ledger = file + ".spend";
  const named = script === "unwind" && args.includes("--yes") && !env.NAMELESS ? ["--expect-account", ME] : [];
  const r = await copy.start(script, [...(script === "portfolio" ? [] : [at(n)]), "--chain", "100", ...args, ...named], { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, SEER_SPEND_LEDGER: ledger, SEER_BOT_HOME: ledger + ".keys", BOT_MODE: "budget", PRIVATE_KEY: KEY, MAX_TRADE: "50", MAX_DAILY: "100", BANKROLL_MAX: "500", ...env }, "fake-tree.ts");
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { ...r, end: lines(file)[0] ?? { sent: [], has: {} }, spent: lines(ledger).filter((l) => !l.stands) };
}
const near = (has: Record<string, number>, want: Record<string, number>) => {
  const seen = Object.fromEntries(Object.entries(has).filter(([, x]) => x > 1e-9).sort());
  assert.deepEqual(Object.keys(seen), Object.keys(want).sort(), JSON.stringify(seen));
  for (const [k, x] of Object.entries(want)) assert.ok(Math.abs(seen[k] - x) < 1e-6 * Math.max(1, x), k + ": " + seen[k] + " is not " + x);
};
const moved = (end: End) => end.sent.filter((s) => !s.startsWith("approve"));

/** Three ways to end and Invalid, on a coin that costs 2 of the money, and one that hangs on the first way of it. */
const vote = { n: 1, name: "Who leads it?", outcomes: ["Ann", "Bob"], prices: "gold in money" as const }, three = { ...vote, n: 2, outcomes: ["Ann", "Bob", "Cy"] }, below = { n: 3, name: "Will it be built?", outcomes: ["This year", "Later", "Never"], parent: 2, slot: 0, prices: "gold in money" as const };
const spot: Tree["pools"][number] = { of: "gold", price: 2 };
const world: Omit<Tree, "wallet"> = { markets: [three], pools: [spot, { of: [2, 0], price: 2 }, { of: [2, 1], price: 1.6 }], has: { money: 100, gold: 10 } };

test("plan and trade of a proposal: the printed line is judged by the same numbers, and buys what it says", async () => {
  const numbers = ["--own", "Ann=0.5,1=0.4", "--price", "0=2.6,1=1.6", "--weight", "0.8", "--bankroll", "100"], plan = await run("trade-plan", 2, world, numbers);
  assert.equal(plan.status, 0, plan.err + plan.out);
  assert.match(plan.out, /^PLAN {5}one trade, expected to gain \$[\d.]+ after gas$/m);
  assert.match(plan.out, /^PAYS {5}If "Ann" wins, you have the GOLD and the sMONEY is gone\. If it does not win, the sMONEY comes back in full, and there is no GOLD\.$/m);
  const line = plan.out.match(/^TRY {6}npm run trade -- (\S+) --chain 100 (.*) --dry-run$/m)![2], size = Number(line.match(/--size (\S+)/)![1]);
  assert.match(line, /^--outcome 0 --route buy --size \S+ --own "0=0\.5,1=0\.4" --price "0=2\.6,1=1\.6" --weight 0\.8 --bankroll 100 --expect-account 0x/, "the names of strangers do not stand in a command");
  const args = line.match(/"[^"]*"|\S+/g)!.map((a) => a.replaceAll('"', ""));
  const [dry, sent] = [await run("trade-run", 2, world, [...args, "--dry-run"]), await run("trade-run", 2, world, [...args, "--yes"])];
  for (const r of [dry, sent]) {
    assert.equal(r.status, 0, r.err + r.out);
    // the first PAYS of plan is about the whole proposal
    const line = (out: string, start: string) => out.split("\n").filter((l) => l.startsWith(start)).at(-1);
    for (const start of ["PAYS", "COSTS", "WORTH", "LOSES", "MONEY"]) assert.equal(line(r.out, start), line(plan.out, start), "plan and trade say the same: " + start);
  }
  assert.deepEqual([dry.end.sent, dry.spent], [[], []]);
  assert.deepEqual(moved(sent.end), ["split " + size + " paid of proposal 2", "swap " + size + " 2.0 paid into 2.0 gold"]);
  near(sent.end.has, { gold: 10, money: 100 - size, "2.0 gold": size / 2, "2.1 paid": size, "2.2 paid": size, "2.3 paid": size });
  assert.match(sent.out, new RegExp("^DONE {5}[\\d.]+ GOLD for the case that \"Ann\" wins came in, and " + size + " sMONEY went out\\. If another answer wins, that comes back\\.$", "m"));
  assert.ok(Math.abs(sent.spent[0].usd - 1.25 * size) < 0.03 * size, "the record of the day has what left the wallet: " + sent.spent[0].usd);

  // when the pool has moved, the same line is refused, tried or sent
  const moved_ = { ...world, pools: [spot, { of: [2, 0] as [number, number], price: 2.5 }] };
  for (const how of ["--dry-run", "--yes"]) {
    const late = await run("trade-run", 2, moved_, [...args, how]);
    assert.deepEqual([late.status, late.end.sent], [3, []], late.out);
    assert.match(late.err, /^REFUSED {2}One GOLD costs 2\.5 sMONEY here and is worth 2\.5\d+ by your number and the pool's together: that is [\d.]+% in your favour, and [\d.]+% is the least\.$/m);
  }
});

test("a wallet with only the asset of a proposal, or only its money: the other one is 0, and the printed line is taken as it stands", async () => {
  const typed = (line: string) => line.match(/"[^"]*"|\S+/g)!.map((a) => a.replaceAll('"', "")), numbers = ["--own", "0=0.5,1=0.4", "--price", "0=2.6,1=1.2", "--weight", "0.8"];
  const stock = { ...world, has: { gold: 10 } }, plan = await run("trade-plan", 2, stock, [...numbers, "--bankroll", "0", "--asset-bankroll", "10"]);
  assert.equal(plan.status, 0, plan.err + plan.out);
  const lines = [...plan.out.matchAll(/^TRY {6}npm run trade -- \S+ --chain 100 (.*) --dry-run$/gm)].map((m) => m[1]);
  assert.equal(lines.length, 1, "there is nothing to buy with: " + plan.out);
  assert.match(lines[0], /^--outcome 1 --route sell .* --bankroll 0 --asset-bankroll 10 /);
  for (const how of ["--dry-run", "--yes"]) {
    const done = await run("trade-run", 2, stock, [...typed(lines[0]), how]);
    assert.deepEqual([done.status, moved(done.end).length > 0], [0, how === "--yes"], done.err + done.out);
  }
  // none of the asset: that says as little as leaving it out, and only purchases are planned
  const money = { ...world, has: { money: 100 } }, [none, out] = await Promise.all([["--asset-bankroll", "0"], []].map((more) => run("trade-plan", 2, money, [...numbers, "--bankroll", "100", ...more])));
  assert.deepEqual([none.status, out.status], [0, 0], none.err + none.out);
  assert.match(none.out, /^TRY {6}npm run trade -- \S+ --chain 100 --outcome 0 --route buy /m);
  assert.equal(none.out.replaceAll(" --asset-bankroll 0", ""), out.out);
  // without the other number 0 is still a mistake
  const zero = await run("trade-plan", 2, money, [...numbers, "--bankroll", "0"]);
  assert.deepEqual([zero.status, zero.err.trim()], [2, "--bankroll has to be a number above 0, with a dot and without a unit, such as --bankroll 20, not \"0\"."]);
});

test("the report of a proposal sends nobody to plan when nothing new can be opened there", async () => {
  const over = { ...three, final: 1, payouts: [0, 1, 0, 0] }, trees = [world, { ...world, markets: [over] }, { ...world, markets: [over, below], pools: [spot, { of: [3, 0] as [number, number], price: 2 }] }];
  const [open, settled, dead] = await Promise.all(trees.map((t, i) => run("market-report", i === 2 ? 3 : 2, t, ["--sizes", "1"])));
  for (const r of [open, settled, dead]) assert.equal(r.status, 0, r.err + r.out);
  assert.match(open.out, /^DEPTH {4}"Ann"[^]*^READ {5}What to estimate here, and what goes wrong most: skills\/seer-trade-market\/kinds\/futarchy\.md\nNEXT {5}For each answer you have a view on: its chance[^]*npm run plan -- 0x\S+2 --chain 100 --own /m);
  for (const [r, says] of [[settled, "Whoever holds a token that won: npm run redeem -- " + at(2)], [dead, "Whoever holds tokens of it looks for the way out with: npm run unwind -- " + at(3)]] as const) {
    assert.match(r.out, /^NEW {6}No new position can be opened here\./m);
    assert.match(r.out, new RegExp("^NEXT {5}" + says + " --chain 100(?: --dry-run)?\\s*$", "m"));
    assert.doesNotMatch(r.out, /^DEPTH|^READ|npm run plan/m);
  }
});

test("plan of a proposal: beside the numbers a pool without money is not said to be missing", async () => {
  const dry = await run("trade-plan", 2, { ...world, pools: [spot, world.pools[1], { ...world.pools[2], dry: true }] }, ["--own", "Ann=0.5,1=0.4", "--price", "0=2.6,1=1.6", "--weight", "0.8", "--bankroll", "100"]);
  assert.equal(dry.status, 0, dry.err + dry.out);
  assert.match(dry.out, /^ +1 {2}"Bob" +0\.4 +no money +1\.6\d* /m);
  assert.match(dry.out, /^ +2 {2}"Cy" +no pool$/m);
});

test("a proposal: what was not said or means something else ends with the right form", async () => {
  const say = async (args: string[], script: "trade-plan" | "trade-run" = "trade-plan") => {
    const r = await run(script, 2, world, args);
    assert.deepEqual([r.status, r.end.sent], [2, []], args.join(" ") + "\n" + r.out + r.err);
    return r.err.trim();
  };
  assert.match(await say([]), /^No numbers were given, so nothing was planned\. Give two things for each answer you have a view on: its chance, --own "0=0\.4,1=0\.55", and what one GOLD is worth in sMONEY if that answer wins, --price "0=2\.16,1=1\.94", or how many percent that is above or below its price now, --impact "0=8,1=-3"\.$/);
  assert.match(await say(["--own", "0=0.5", "--pd", "0.1"]), /^--pd is for ordinary markets, and this is a futarchy proposal: leave it out\.$/);
  assert.match(await say(["--outcome", "0", "--route", "split", "--size", "1", "--dry-run"], "trade-run"), /This is a futarchy proposal: it takes --route buy \(--size sMONEY is paid for GOLD\) or --route sell \(--size GOLD is sold for sMONEY\)\.\nNothing was sent\.$/);
  assert.match(await say(["--outcome", "invalid", "--route", "buy", "--size", "1", "--dry-run"], "trade-run"), /Nothing trades Invalid here, because everything comes back then\. The answers are 0 "Ann", 1 "Bob" and 2 "Cy"\.\nNothing was sent\.$/);
});

test("selling and buying in a proposal, twice only on purpose, and unwind brings all of it back", async () => {
  const sold = await run("trade-run", 2, world, ["--outcome", "1", "--route", "sell", "--size", "3", "--yes"]);
  assert.equal(sold.status, 0, sold.err + sold.out);
  near(sold.end.has, { gold: 7, money: 100, "2.0 gold": 3, "2.1 paid": 4.8, "2.2 gold": 3, "2.3 gold": 3 });
  assert.match(sold.out, /^NOTE {5}No numbers came with this trade, so nobody judges whether it is worth it/m);
  const again = await run("trade-run", 2, { ...world, has: sold.end.has }, ["--outcome", "1", "--route", "sell", "--size", "3", "--yes"]);
  assert.deepEqual([again.status, again.end.sent], [3, []]);
  assert.match(again.err, /^REFUSED {2}ALREADY HOLDING 4\.8 sMONEY for the case that "Bob" wins, from such a trade\. This would add to that\./m);
  // a purchase in another case on top of it, and out of both at once
  const both = await run("trade-run", 2, { ...world, has: sold.end.has }, ["--outcome", "0", "--route", "buy", "--size", "10", "--yes"]);
  assert.equal(both.status, 0, both.err + both.out);
  near(both.end.has, { gold: 7, money: 90, "2.0 gold": 8, "2.1 paid": 14.8, "2.2 gold": 3, "2.2 paid": 10, "2.3 gold": 3, "2.3 paid": 10 });
  const dry = await run("unwind", 2, { ...world, has: both.end.has }, ["--dry-run"]), out = await run("unwind", 2, { ...world, has: both.end.has }, ["--yes"]);
  assert.deepEqual([dry.status, dry.end.sent], [0, []], dry.err);
  assert.equal(out.status, 0, out.err + out.out);
  near(out.end.has, { gold: 10, money: 100 });
  assert.match(out.out, /^DONE {5}10 sMONEY came in and 3 GOLD came in\.$/m);
  // what was sold costs less now: exactly as much is bought back, and the rest of the money stays for the case that this answer wins
  const cheaper = await run("unwind", 2, { ...world, pools: [spot, { of: [2, 1], price: 1.5 }], has: sold.end.has }, ["--yes"]);
  assert.equal(cheaper.status, 0, cheaper.err + cheaper.out);
  near(cheaper.end.has, { gold: 10, money: 100, "2.1 paid": 0.3 });
  assert.match(cheaper.out, /^STAYS {4}0\.3 sMONEY if "Bob" wins$/m);
  const nothing = await run("unwind", 2, { ...world, has: out.end.has }, ["--yes"]);
  assert.deepEqual([nothing.status, nothing.end.sent], [0, []], nothing.err + nothing.out);
  assert.match(nothing.out, /^Nothing to unwind: the wallet holds nothing of this proposal\.$/m);
});

test("a swap back that completes no set is not paid for, unless somebody wants just that", async () => {
  // there is no pool for "Cy" and no GOLD for the case that it wins, so whatever is swapped for "Ann", no set comes of it
  const tree = { ...world, has: { money: 10, "2.0 paid": 5, "2.1 gold": 3, "2.3 gold": 3 } }, [out, only] = await Promise.all([[], ["--sell-only"]].map((more) => run("unwind", 2, tree, ["--yes", ...more])));
  assert.deepEqual([out.status, out.end.sent], [3, []], out.err + out.out);
  assert.match(out.out, /^STAYS {4}"Ann": a swap back completes no set, because another case has too little for one\. It would only cost its fee, so what is there stays\. --sell-only does it all the same\.$/m);
  assert.match(out.err, /^NO WAY OUT now\. No complete set can be made of what is there\. It pays when the proposal is settled, if its answer wins\. Then: npm run redeem -- 0x\S+2 --chain 100 --expect-account 0x\S+$/m);
  assert.deepEqual([only.status, moved(only.end)], [0, ["swap 5 2.0 paid into 2.0 gold"]], only.err + only.out);
  const none = await run("unwind", 2, tree, ["--yes", "--merge-only"]);
  assert.deepEqual([none.status, none.end.sent], [3, []], none.err + none.out);
  assert.match(none.err, /^NO WAY OUT with --merge-only\. Without it what can be swapped back is, too\.$/m);
  const sets = await run("unwind", 2, { ...world, has: { "2.0 paid": 5, "2.1 paid": 5, "2.2 paid": 5, "2.3 paid": 5 } }, ["--yes", "--sell-only"]);
  assert.deepEqual([sets.status, sets.end.sent], [3, []], sets.err + sets.out);
  assert.match(sets.err, /^NO WAY OUT with --sell-only\. Without it complete sets are put together, too\.$/m);
  const little = { "2.0 paid": 1e-5, "2.1 paid": 1e-5, "2.2 paid": 1e-5, "2.3 paid": 1e-5 }, [all, some] = await Promise.all([little, { ...little, "2.2 gold": 3 }].map((has) => run("unwind", 2, { ...world, has }, ["--yes"])));
  assert.deepEqual([all.status, some.status, all.end.sent, some.end.sent], [0, 3, [], []], all.err + all.out + some.err + some.out);
  assert.match(all.out, /^Nothing to unwind: what there is would bring less than its own fee\.$/m);
  assert.match(some.err, /^NO WAY OUT now that is worth its fee\. What is there pays when the proposal is settled, if its answer wins\. Then: npm run redeem -- 0x\S+2 --chain 100 --expect-account 0x\S+$/m);
  // and one that does is, also when another case has more than it needs
  const enough = await run("unwind", 2, { ...tree, has: { ...tree.has, "2.0 paid": 7, "2.2 gold": 4 } }, ["--yes"]);
  assert.deepEqual([enough.status, moved(enough.end).at(-1)], [0, "merge 3 gold of proposal 2"], enough.err + enough.out);
});

test("Yes or No without a token for Invalid: buying at one answer and selling at the other are the same tokens, and money comes out", async () => {
  const yesNo: Omit<Tree, "wallet"> = { markets: [vote], pools: [spot, { of: [1, 0], price: 2.2 }, { of: [1, 1], price: 1.8 }], has: { money: 100 } };
  for (const outcome of [0, 1]) {
    const bought = await run("trade-run", 1, yesNo, ["--outcome", String(outcome), "--route", "buy", "--size", "9", "--yes"]);
    assert.equal(bought.status, 0, bought.err);
    near(bought.end.has, { money: 91, ["1." + outcome + " gold"]: 9 / [2.2, 1.8][outcome], ["1." + (1 - outcome) + " paid"]: 9 });
    const out = await run("unwind", 1, { ...yesNo, has: bought.end.has }, ["--yes"]);
    assert.equal(out.status, 0, out.err);
    near(out.end.has, { money: 100 });
  }
});

test("all trades of a plan for a proposal can be made one after the other, and each says what those before it leave", async () => {
  const lines = (out: string) => [...out.matchAll(/^TRY {6}npm run trade -- \S+ --chain 100 (.*) --dry-run$/gm)].map((m) => m[1].match(/"[^"]*"|\S+/g)!.map((a) => a.replaceAll('"', ""))), of = (args: string[], name: string) => args[args.indexOf("--" + name) + 1];
  const all = async (n: number, tree: Omit<Tree, "wallet">, numbers: string[]) => {
    const plan = await run("trade-plan", n, tree, [...numbers, "--weight", "0.8", "--bankroll", "20"]), trades = lines(plan.out);
    assert.equal(plan.status, 0, plan.err + plan.out);
    let has = tree.has!;
    for (const [k, args] of trades.entries()) {
      const done = await run("trade-run", n, { ...tree, has }, [...args, "--yes"]), money = (out: string) => out.split(/^(?=\d\. )/m).at(-1)!.match(/^MONEY.*\n(?: {9}.*\n)*/m)![0];
      assert.equal(done.status, 0, "trade " + (k + 1) + " of the plan:\n" + plan.out + done.out + done.err);
      if (k) assert.equal(money(plan.out).split("\n")[0].replace("After the trades above, no new", "No new").replace("After the trades above, ", ""), money(done.out).split("\n")[0], "and it takes what the plan said");
      has = done.end.has;
    }
    return { plan, trades, has };
  };
  // Yes or No: bought at Yes and sold at No, which are the same two tokens. The first trade is no reason to refuse the second one, but it counts as at stake there.
  const yesNo: Omit<Tree, "wallet"> = { markets: [vote], pools: [spot, { of: [1, 0], price: 2.1, takes: 2 }, { of: [1, 1], price: 1.9, takes: 1 }], has: { money: 100, gold: 10 } };
  const both = await all(1, yesNo, ["--own", "0=0.5,1=0.5", "--price", "0=2.5,1=1.5", "--asset-bankroll", "2"]), sold = both.trades.find((a) => of(a, "route") === "sell")!, bought = both.trades.find((a) => of(a, "route") === "buy")!;
  assert.deepEqual(both.trades.map((a) => a.includes("--allow-add")), [false, true], both.plan.out);
  assert.match(both.plan.out, /^ {9}Where only Yes and No can win, what a trade above leaves in the wallet looks like this one, so --allow-add stands in the commands below\.$/m);
  const [cash, gold] = [Number(of(bought, "size")), Number(of(sold, "size"))];
  near(both.has, { money: 100 - cash, gold: 10 - gold, "1.0 gold": cash / 2.1 + gold, "1.1 paid": cash + gold * 1.9 });
  // where the first one uses up what may be at stake, the second one is no trade of the plan, because trade would not make it
  const full = await all(1, { ...yesNo, pools: [spot, { of: [1, 0], price: 2.1 }, { of: [1, 1], price: 1.9 }] }, ["--own", "0=0.5,1=0.5", "--price", "0=2.5,1=1.5", "--asset-bankroll", "2"]);
  assert.equal(full.trades.length, 1, full.plan.out);
  assert.match(full.plan.out, /^ {2}outcome 1: It puts [\d.]+ sMONEY at stake, and 0 is the most \(20% of the bankroll for one answer, less what is at stake there already\)\. That counts what the trades above leave in the wallet\.$/m);
  // three answers: the second purchase finds the sets of the first one, and nothing looks like it
  const two = await all(2, { ...world, pools: [spot, { of: [2, 0], price: 2 }, { of: [2, 1], price: 1.9 }] }, ["--own", "0=0.5,1=0.4", "--price", "0=2.6,1=2.4"]);
  assert.deepEqual(two.trades.map((a) => [of(a, "route"), a.includes("--allow-add")]), [["buy", false], ["buy", false]], two.plan.out);
  assert.match(two.plan.out, /^MONEY {4}After the trades above, (?:no|[\d.]+ sMONEY of) new money leaves the wallet/m);
  assert.ok(Math.abs(100 - two.has.money - Math.max(...two.trades.map((a) => Number(of(a, "size"))))) < 1e-9, "one set pays for both: " + JSON.stringify(two.has));
});

test("a proposal that hangs on another one: sets on both levels, back on both, and what is there is used first", async () => {
  const deep: Omit<Tree, "wallet"> = { markets: [three, below], pools: [spot, { of: [3, 0], price: 2.5 }], has: { money: 100, "2.0 paid": 4 } };
  const bought = await run("trade-run", 3, deep, ["--outcome", "0", "--route", "buy", "--size", "10", "--yes"]);
  assert.equal(bought.status, 0, bought.err + bought.out);
  assert.match(bought.out, /^MONEY {4}6 sMONEY of new money leaves the wallet \(\$7\.\d\d\)\.$/m);
  assert.match(bought.out, /^ +6 sMONEY make one token for each of the 4 ways that the proposal above can end\.$/m);
  assert.match(bought.out, /^ +10 sMONEY tokens of the proposal above make one token for each of the 4 ways that this proposal can end\.$/m);
  near(bought.end.has, { money: 94, "2.1 paid": 6, "2.2 paid": 6, "2.3 paid": 6, "3.0 gold": 4, "3.1 paid": 10, "3.2 paid": 10, "3.3 paid": 10 });
  assert.ok(Math.abs(bought.spent[0].usd - 7.5) < 0.2, "only what is new counts: " + bought.spent[0].usd);
  assert.match(bought.out, /^DONE {5}4 GOLD for the case that "[^"]+" wins came in, and 6 sMONEY and 4 sMONEY tokens of the proposal above went out\. If another answer wins, that comes back\.$/m);
  const out = await run("unwind", 3, { ...deep, has: bought.end.has }, ["--yes"]);
  assert.equal(out.status, 0, out.err + out.out);
  near(out.end.has, { money: 100, "2.0 paid": 4 });
});

test("sets that go back into tokens of the proposal above are told as those, and --no-join leaves the sets there as they are", async () => {
  const deep: Omit<Tree, "wallet"> = { markets: [three, below], pools: [spot], has: { money: 100, "3.0 paid": 4, "3.1 paid": 4, "3.2 paid": 4, "3.3 paid": 4 } }, rest = { "2.1 paid": 6, "2.2 paid": 6, "2.3 paid": 6 };
  const [up, all, kept, none] = await Promise.all([[deep.has, []], [{ ...deep.has, ...rest }, []], [{ ...deep.has, ...rest }, ["--no-join"]], [{ money: 100, "2.0 paid": 6, ...rest }, ["--no-join"]]].map(([has, more]) => run("unwind", 3, { ...deep, has: has as Tree["has"] }, ["--yes", ...(more as string[])])));
  const below3 = "merge 4 paid of proposal 3", came = (r: typeof up) => r.out.match(/^DONE {5}(.*)\.$/m)?.[1];
  assert.deepEqual([up.status, moved(up.end), came(up)], [0, [below3], "4 sMONEY tokens of the proposal above came in"], up.err + up.out);
  assert.deepEqual([all.status, moved(all.end), came(all)], [0, [below3, "merge 4 paid of proposal 2"], "4 sMONEY came in"], all.err + all.out);
  assert.deepEqual([kept.status, moved(kept.end), came(kept)], [0, [below3], "4 sMONEY tokens of the proposal above came in"], kept.err + kept.out);
  assert.deepEqual([none.status, none.end.sent, none.err.trim()], [3, [], "NO WAY OUT with --no-join. Without it complete sets of the proposal above are put together, too."], none.out);
});

test("money that is the chain's own coin: what is missing of it is made first, and it counts as money that leaves", async () => {
  const coin: Omit<Tree, "wallet"> = { markets: [{ ...three, prices: "gold in wrapped" }], pools: [{ of: "gold", price: 2, against: "wrapped" }, { of: [2, 0], price: 2 }], has: { coin: 20, wrapped: 1 } };
  const bought = await run("trade-run", 2, coin, ["--outcome", "0", "--route", "buy", "--size", "5", "--yes"]);
  assert.equal(bought.status, 0, bought.err + bought.out);
  assert.match(bought.out, /^MONEY {4}5 WXDAI of new money leaves the wallet \(\$5\.\d\d\), 4 WXDAI of it made from the chain's own coin first\.$/m);
  assert.match(bought.out, /^DONE {5}2\.5 GOLD for the case that "Ann" wins came in, and 5 WXDAI went out\./m);
  assert.deepEqual(moved(bought.end), ["wrap 4", "split 5 paid of proposal 2", "swap 5 2.0 paid into 2.0 gold"]);
  near(bought.end.has, { coin: 16, "2.0 gold": 2.5, "2.1 paid": 5, "2.2 paid": 5, "2.3 paid": 5 });
  const poor = await run("trade-run", 2, coin, ["--outcome", "0", "--route", "buy", "--size", "30", "--yes"]);
  assert.deepEqual([poor.status, poor.end.sent], [3, []]);
  assert.match(poor.err, /^REFUSED {2}This takes 30 WXDAI, and the wallet is 9\.1 short of that\./m, "a tenth of the coin stays for fees");
});

test("a proposal's trade that stops half-way: what is there, and the same command goes on with it", async () => {
  const args = ["--outcome", "0", "--route", "buy", "--size", "10"], half = await run("trade-run", 2, { ...world, wrong: { 4: "reverts" } }, [...args, "--yes"]);
  assert.equal(half.status, 7, half.err + half.out);
  assert.match(half.err, /^STOPPED {2}This step did not go through: buy /m);
  assert.match(half.err, /^NEXT {5}The same command goes on with what was split, if that is still worth it at the prices of then, and takes no new money for it\. To turn it into sMONEY again instead: npm run unwind -- 0x\S+ --chain 100 --expect-account 0x\S+ --merge-only --dry-run$/m);
  near(half.end.has, { gold: 10, money: 90, "2.0 paid": 10, "2.1 paid": 10, "2.2 paid": 10, "2.3 paid": 10 });
  const on = await run("trade-run", 2, { ...world, has: half.end.has }, [...args, "--yes"]);
  assert.equal(on.status, 0, on.err + on.out);
  assert.match(on.out, /^MONEY {4}No new money leaves the wallet\.$/m);
  assert.deepEqual([moved(on.end), on.spent.map((x) => x.usd)], [["swap 10 2.0 paid into 2.0 gold"], [0]]);
  assert.match(on.out, /^DONE {5}5 GOLD for the case that "Ann" wins came in, and 10 sMONEY for the case that "Ann" wins went out\.$/m);
  const back = await run("unwind", 2, { ...world, has: half.end.has }, ["--merge-only", "--yes"]);
  near(back.end.has, { gold: 10, money: 100 });
});

test("what a proposal below another one pays is cashed in above right after it, and when that one ended another way it is all up there", async () => {
  const has = { money: 90, "2.1 paid": 10, "2.2 paid": 10, "2.3 paid": 10, "3.0 gold": 4, "3.1 paid": 10, "3.2 paid": 10, "3.3 paid": 10 };
  const after = (above?: number, own?: number): Omit<Tree, "wallet"> => ({ markets: [{ ...three, ...(above === undefined ? {} : { final: above }) }, { ...below, ...(own === undefined ? {} : { final: own }) }], pools: [spot, { of: [3, 0], price: 2.5 }], has });
  // both ended as it was hoped for above, and another answer won below: the money comes back through both
  const both = await run("redeem", 3, after(0, 1), ["--yes"]);
  assert.equal(both.status, 0, both.err + both.out);
  assert.deepEqual(moved(both.end), ["record the answer of 3", "redeem 10 paid of proposal 3", "record the answer of 2", "redeem 10 paid of proposal 2"]);
  assert.match(both.out, /^DONE {5}10 sMONEY tokens of the proposal above came in\.\n\nThe proposal above is settled, so this goes on there\.\n\nPROPOSAL [^]*^DONE {5}10 sMONEY came in\.$/m);
  assert.equal(both.end.has.money, 100);
  assert.doesNotMatch(both.out, /^NEXT/m);
  const dry = await run("redeem", 3, after(0, 1), ["--dry-run"]);
  assert.deepEqual([dry.status, dry.end.sent], [0, []], dry.err);
  assert.match(dry.out, /^DRY RUN {2}Nothing was sent\. With --yes instead of --dry-run it is\. The proposal above is settled as well, so what comes in is cashed in there right after that\.$/m);
  // the one above ended another way, and nobody will ever answer the one below
  const other = await run("redeem", 3, after(1), ["--yes"]), out = await run("unwind", 3, after(1), ["--yes"]);
  assert.equal(other.status, 0, other.err + other.out);
  assert.deepEqual([moved(other.end), other.end.has.money], [["record the answer of 2", "redeem 10 paid of proposal 2"], 100]);
  assert.match(other.out, /^This proposal pays nothing any more, because the one above it ended another way\. The proposal above is settled, so this goes on there\.$/m);
  assert.deepEqual([out.status, moved(out.end), out.end.has.money], [0, moved(other.end), 100], "and unwind gets out in the same way: " + out.err + out.out);
  // the one below is still open, or the one above is
  copy.write("agents/sol/agent.json", JSON.stringify({ wallet: ME })); // as the queue starts it for one of several agents
  const early = await run("redeem", 3, after(0), ["--yes"]), wait = await run("redeem", 3, after(undefined, 1), ["--yes"], { SEER_AGENT: "sol" }), none = await run("redeem", 3, after(), ["--yes"]);
  rmSync(path.join(copy.root, "agents"), { recursive: true });
  assert.deepEqual([early.status, moved(early.end)], [0, []], early.err + early.out);
  assert.match(early.out, /^Nothing to redeem yet\. The proposal above is settled, so this goes on there\.$[^]*^Nothing to redeem: "Ann" won, and the wallet holds nothing that pays then\.$/m);
  assert.deepEqual([wait.status, moved(wait.end)], [0, ["record the answer of 3", "redeem 10 paid of proposal 3"]], wait.err + wait.out);
  assert.match(wait.out, /^NEXT {5}Those pay once the proposal above is settled: npm run redeem -- 0x\S+2 --chain 100 --agent sol --expect-account 0x\S+\n {9}To get out before that: npm run unwind -- 0x\S+2 --chain 100 --agent sol --expect-account 0x\S+ --dry-run$/m);
  assert.deepEqual([none.status, none.end.sent], [0, []], none.err + none.out);
  assert.match(none.out, /^Nothing to redeem yet\.$/m);
  // all of the lower one was cashed in before: what is left lies above
  const rest = await run("redeem", 3, { ...after(undefined, 1), has: { money: 90, "2.0 paid": 5, "3.0 gold": 4 } }, ["--yes"]);
  assert.deepEqual([rest.status, rest.end.sent], [0, []], rest.err + rest.out);
  assert.match(rest.out, /^Nothing to redeem: "Later" won, and the wallet holds nothing that pays then\.\nNEXT {5}What it holds of the proposal above pays once that one is settled: npm run redeem -- 0x\S+2 --chain 100 --expect-account 0x\S+\n {9}To get out before that: npm run unwind -- 0x\S+2 --chain 100 --expect-account 0x\S+ --dry-run$/m);
});

test("the portfolio tells of an open proposal what each answer would leave, and of one that is over only what won", async () => {
  const has = { money: 5, "2.0 gold": 5, "2.1 paid": 10, "2.2 gold": 1, "2.2 paid": 10, "2.3 gold": 1, "2.3 paid": 10 }, show = async (tree: Omit<Tree, "wallet">, n = 2) => {
    const r = await run("portfolio", n, tree, ["--proposal", at(n)]);
    assert.equal(r.status, 0, r.err + r.out);
    assert.match(r.out, /^CASH {19}5 sMONEY \(\$6\.25\), 1 xDAI for fees$/m);
    return r.out;
  };
  const open = await show({ ...world, has });
  assert.match(open, /^ {4}Ann +5 +0\.000000 +10\.000000$/m, "its own pool says 2");
  assert.match(open, /^ {4}Cy +1 +10\.000000 +12\.000000 {2}\(GOLD at its plain price: there is no pool here\)$/m);
  assert.match(open, /^ {4}complete sets that merge back now: 0 GOLD, 0\.000000 sMONEY {3}\(what a swap back adds to that says `npm run unwind -- 0x\S+ --chain 100 --dry-run`\)$/m);
  assert.match(open, /^ {4}Nobody has answered yet\.$/m);
  // the answer is final: what the others would have left is gone, and what won can be had at once, recorded or not
  for (const [payouts, how] of [[undefined, ", and nobody has recorded that yet"], [[0, 1, 0, 0], ""]] as Array<[number[] | undefined, string]>) {
    const ended = (more: object) => show({ ...world, markets: [{ ...three, final: 1, ...(payouts ? { payouts } : {}) }], has: { ...has, ...more } });
    const won = await ended({}), lost = await ended({ "2.1 paid": 0 });
    assert.match(won, new RegExp('^ {4}"Bob" won' + how + "\\. 10 sMONEY can be cashed in: `npm run redeem -- 0x\\S+ --chain 100`$", "m"));
    assert.match(lost, new RegExp('^ {4}"Bob" won' + how + "\\. The wallet holds nothing that pays then\\.$", "m"));
    for (const out of [won, lost]) assert.doesNotMatch(out, /worth in that world|merge back|slot 1|\bAnn\b.*\d/);
  }
  const early = await show({ ...world, markets: [{ ...three, final: 3 }], has });
  assert.match(early, /^ {4}It ended as Invalid, and nobody has recorded that yet\. 1 GOLD and 10 sMONEY can be cashed in: /m);
  // one that hangs on another one
  const deep = { markets: [three, { ...below, final: 1 }], pools: [spot], has: { money: 5, "2.1 paid": 7, "3.1 paid": 4 } }, up = await show(deep, 3), dead = await show({ ...deep, markets: [{ ...three, final: 1 }, below] }, 3);
  assert.match(up, /^ {4}"Later" won, and nobody has recorded that yet\. 4 sMONEY tokens of the proposal above can be cashed in: /m);
  // a trade in the lower one leaves tokens in both, and these numbers are about one
  const more = new RegExp("^ {4}The wallet also holds tokens of the proposal above it: npm run portfolio -- --proposal " + at(2) + " --chain 100$", "m"), only = await show({ ...deep, has: { money: 5, "2.1 paid": 7 } }, 3);
  for (const out of [up, dead, only]) assert.match(out, more);
  assert.match(only, /^ {2}no position on this proposal$/m);
  assert.doesNotMatch(await show({ ...deep, has: { money: 5, "3.1 paid": 4 } }, 3), /also holds/);
  assert.match(dead, /^ {4}It pays nothing any more, because the one above it ended another way\. What that one pays is cashed in with `npm run redeem -- 0x\S+ --chain 100`$/m);
});

test("a question that was asked too early pays nobody, and whoever is in the proposal gets out as before", async () => {
  const stuck = { ...world, markets: [{ ...three, final: "too early" as const }], has: { money: 90, "2.0 gold": 5, "2.1 paid": 10, "2.2 paid": 10, "2.3 paid": 10 } };
  const [out, none] = [await run("unwind", 2, stuck, ["--yes"]), await run("redeem", 2, stuck, ["--yes"])];
  assert.equal(out.status, 0, out.err + out.out);
  assert.match(out.out, /^STATE {4}The oracle closed this question as asked too early\. Nothing can be paid until somebody asks it again\.$/m);
  near(out.end.has, { money: 100 });
  assert.deepEqual([none.status, none.end.sent], [0, []], none.err + none.out);
  assert.match(none.out, /^STATE {4}The oracle closed this question as asked too early\.[^]*^Nothing to redeem yet\.$/m);
});

test("the sum of the portfolio says that proposals are not in it", async () => {
  const entry = (n: number, kind: string) => ({ ref: at(n), chain: 100, address: at(n), kind, site: "address", name: "", active: true, addedAt: "" });
  copy.write("markets.json", JSON.stringify({ markets: [entry(2, "futarchy"), entry(5, "market")] }));
  const tree = { ...world, markets: [three, { n: 5, name: "Will it rain?", outcomes: ["Yes", "No"] }], has: { "5.0": 3, "5.1": 3, "5.2": 3 } };
  const both = await run("portfolio", 2, { ...tree, has: { ...tree.has, "2.1 paid": 10 } }, ["--scope"]), one = await run("portfolio", 2, tree, ["--scope"]);
  assert.match(both.out, /^FUTARCHY proposal$[^]*^MARKET {3}Will it rain\?$[^]*^ALL OF IT CLOSED NOW {3}3 sMONEY {3}\(\$3\.75\) {3}\(futarchy proposals are not in it\)$/m, both.err);
  assert.match(one.out, /^ALL OF IT CLOSED NOW {3}3 sMONEY {3}\(\$3\.75\)$/m, one.err);
  // a proposal is traded with two coins of its own. What somebody has sent of them, or what has come back, is there, too
  const coins = (...args: string[]) => run("portfolio", 2, { ...tree, markets: [{ ...three, prices: "gold in wrapped" }, tree.markets[1]], has: { money: 4, gold: 3, wrapped: 7 } }, args), cash = /^CASH {19}4 sMONEY \(\$5\.00\), 7 xDAI(?: \(\$[\d.]+\))?, 3 GOLD(?: \(\$[\d.]+\))?, 1 xDAI for fees$/m;
  for (const seen of [await coins("--scope"), await coins("--proposal", at(2))]) assert.match(seen.out, cash, seen.err);
  assert.match(one.out, /^CASH {19}0 sMONEY, 1 xDAI for fees$/m, "nothing is said of a coin that is not there");
});

test("a person hears of a proposal, too, that no trade fits into its pools, so that nobody sends money for it", async () => {
  copy.write("markets.json", JSON.stringify({ markets: [{ ref: at(2), chain: 100, address: at(2), kind: "futarchy", site: "address", name: "Who leads it?", active: true, addedAt: "" }] }));
  const says = async (...pools: Tree["pools"]) => (await copy.start("markets", [], { FAKE_TREE: JSON.stringify({ wallet: ME, ...world, pools }), BOT_MODE: "budget", MIN_TRADE: "" }, "fake-tree.ts")).out.match(/No new trades in it now\. (.*)/)?.[1];
  const answers = (price: number, takes?: number): Tree["pools"] => [0, 1].map((i) => ({ of: [2, i] as [number, number], price, ...(takes === undefined ? {} : { takes }) })), few = (most: string) => "Its pools are too small now: at most " + most + " can go into one trade, and $0.50 is the least for a trade (MIN_TRADE).";
  // one GOLD is worth $2.50, so this is as much to buy it as it is to sell it. What a pool takes is counted a little short
  assert.deepEqual([await says(spot, ...answers(2)), await says(spot, ...answers(2, 0.3)), await says(spot, ...answers(2, 0.1))], [undefined, undefined, few("$0.24")]);
  // a purchase would cost $2.50, but nobody can expect that GOLD costs ten times as much when an answer wins: what is left is to sell some
  assert.equal(await says(spot, ...answers(20, 0.1)), few("$0.24"));
  assert.equal(await says(...answers(20, 0.1)), undefined, "where nothing says what GOLD costs without any condition, that purchase may be right");
});

test("a settled proposal pays the answer that won, and records it first where nobody has", async () => {
  const has = { "2.0 gold": 5, "2.1 paid": 10, "2.2 paid": 10, "2.3 paid": 10 };
  for (const [payouts, first] of [[undefined, ["record the answer of 2"]], [[0, 1, 0, 0], []]] as Array<[number[] | undefined, string[]]>) {
    const done = await run("redeem", 2, { ...world, markets: [{ ...three, final: 1, ...(payouts ? { payouts } : {}) }], has }, ["--yes"]);
    assert.equal(done.status, 0, done.err + done.out);
    assert.deepEqual(moved(done.end), [...first, "redeem 10 paid of proposal 2"]);
    assert.match(done.out, /^DONE {5}10 sMONEY came in\.$/m);
  }
  // whoever wants to get out does not have to know that it is over: as with an ordinary market, unwind cashes in then
  const over = { ...world, markets: [{ ...three, final: 1, payouts: [0, 1, 0, 0] }] }, left = await run("unwind", 2, { ...over, has }, ["--yes"]), none = await run("unwind", 2, { ...over, has: { "2.0 gold": 5 } }, ["--yes"]);
  assert.deepEqual([left.status, moved(left.end)], [0, ["redeem 10 paid of proposal 2"]], left.err + left.out);
  const unrecorded = await run("unwind", 2, { ...world, markets: [{ ...three, final: 1 }], has }, ["--yes"]);
  assert.deepEqual([unrecorded.status, moved(unrecorded.end)], [0, ["record the answer of 2", "redeem 10 paid of proposal 2"]], unrecorded.err + unrecorded.out);
  assert.deepEqual([none.status, none.end.sent], [0, []], none.err + none.out);
  const lost = await run("redeem", 2, { ...world, markets: [{ ...three, final: 1 }], has: { "2.0 gold": 5 } }, ["--yes"]);
  assert.deepEqual([lost.status, lost.end.sent], [0, []]);
  assert.match(lost.out, /^Nothing to redeem: "Bob" won, and the wallet holds nothing that pays then\.$/m);
});

test("unwind of a proposal sends nothing without the wallet it is for, as with an ordinary market", async () => {
  const has = { "2.0 paid": 5, "2.1 paid": 5, "2.2 paid": 5, "2.3 paid": 5 }, over = { ...three, final: 1, payouts: [0, 1, 0, 0] };
  for (const r of await Promise.all([three, over].map((m) => run("unwind", 2, { ...world, markets: [m], has }, ["--yes"], { NAMELESS: "1" })))) {
    assert.deepEqual([r.status, r.end.sent], [2, []], r.err + r.out);
    assert.match(r.err, /^Say which wallet this is for: --expect-account 0x\.\.\. Without that nothing is sent\.$/m);
  }
});

test("the endpoint that is asked first names a token that has nothing to do with the proposal: it is not bought there either", async () => {
  // somebody has made a pool of theirs, against what "Ann" is paid with
  const theirs: Tree["pools"][number] = { of: [7, 0], price: 2, against: [2, 3] }, snow = { n: 7, name: "Does it snow?", outcomes: ["Yes", "No"] };
  const buy = ["--outcome", "0", "--route", "buy", "--size", "10", "--yes"], wrong = await run("trade-run", 2, { ...world, markets: [three, snow], pools: [...world.pools, theirs], mistakes: [[2, 0], [7, 0]] }, buy);
  assert.deepEqual([wrong.status, wrong.end.sent], [3, []], wrong.err + wrong.out);
  assert.match(wrong.err, /^REFUSED {2}Two endpoints do not say the same about what this market is made of, so one of them is wrong\.$/m);
});

test("the same on the way back: what the wallet holds of something else is not sold for this proposal", async () => {
  const theirs: Tree["pools"][number] = { of: [7, 0], price: 2, against: [2, 3] }, snow = { n: 7, name: "Does it snow?", outcomes: ["Yes", "No"] }, has = { money: 100, "2.0 gold": 3, "7.0": 4 };
  const own = { ...world, markets: [three, snow], pools: [...world.pools, theirs], has }, [wrong, right] = await Promise.all([run("unwind", 2, { ...own, mistakes: [[2, 0], [7, 0]] }, ["--yes", "--sell-only"]), run("unwind", 2, own, ["--yes", "--sell-only"])]);
  assert.deepEqual([wrong.status, wrong.end.sent], [3, []], wrong.err + wrong.out);
  assert.match(wrong.err, /^REFUSED {2}Two endpoints do not say the same about what this market is made of, so one of them is wrong\.$/m);
  assert.deepEqual([right.status, right.end.has["7.0"], right.end.has["2.0 gold"] ?? 0], [0, 4, 0], right.err);
});

test("a pool's price that is far under its quotes is not believed, or a limit in dollars would let more of a coin without a price through", async () => {
  // 3 GOLD are worth $7.50 by the pools of the proposal, and 5% count on top. With $5 a trade that is too much, whatever one endpoint says of the pools.
  const sale = ["--outcome", "1", "--route", "sell", "--size", "3", "--yes"], cheap = world.pools.map((p) => ({ ...p, names: p.price / 3 })), [honest, wrong, enough] = await Promise.all([run("trade-run", 2, world, sale, { MAX_TRADE: "5" }), run("trade-run", 2, { ...world, pools: cheap }, sale, { MAX_TRADE: "5" }), run("trade-run", 2, world, sale, { MAX_TRADE: "8" })]);
  assert.deepEqual([honest.status, honest.end.sent], [3, []], honest.err + honest.out);
  assert.match(honest.err, /^REFUSED {2}budget limit: this trade spends \$7\.88, over the limit of \$5 a trade \(MAX_TRADE\)\.$/m);
  assert.deepEqual([wrong.status, wrong.end.sent, wrong.spent], [3, [], []], wrong.err + wrong.out);
  assert.match(wrong.err, /^REFUSED {2}the fill is 200\.\d% better than the pool's price allows, so one of the two is wrong or old\.$/m);
  assert.equal(enough.status, 0, enough.err + enough.out);
});

test("the price is wrong at the endpoint that was asked: in a proposal nothing is bought and nothing is sold back at it either", async () => {
  const wrong = (slot: number, said: number): Tree["pools"] => world.pools.map((p) => (p.of !== "gold" && p.of[1] === slot ? { ...p, said } : p));
  const [bought, back] = await Promise.all([
    run("trade-run", 2, { ...world, pools: wrong(0, 3) }, ["--outcome", "0", "--route", "buy", "--size", "10", "--yes"]),
    run("unwind", 2, { ...world, pools: wrong(1, 2.4), has: { gold: 7, money: 100, "2.0 gold": 3, "2.1 paid": 4.8, "2.2 gold": 3, "2.3 gold": 3 } }, ["--yes"]),
  ]);
  for (const r of [bought, back]) {
    assert.deepEqual(r.end.sent, [], r.err + r.out);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /^REFUSED {2}"[^\n]+" is not sent: in the check it brings 50% more than its quote says, so one of the endpoints is wrong or behind\.( Nothing was sent\. |$)/m);
  }
  assert.deepEqual(bought.spent, []);
});
