/**
 * Getting into a position, really done: `plan` with numbers, the line that it prints tried and then sent with --yes, on the test chain
 * (tests/live/chain) with real markets and a wallet made for the test. What the commands say leaves the wallet, comes in and counts
 * for the limits is compared with the wallet and with the record of the day.
 *
 *   node node_modules/tsx/dist/cli.mjs --test tests/live/entering.live.ts
 *   node node_modules/tsx/dist/cli.mjs --test --test-name-pattern "two markets deep" tests/live/entering.live.ts     only some of them
 *
 * Each test has a chain of its own and takes two to ten minutes, so the whole file takes an hour or more: run parts of it at the same
 * time. SHOW=1 prints everything the commands say.
 *
 * The markets were open on 25 December 2026, with the prices that the numbers here are against. When one of them is settled, its test
 * is skipped and says so: put another market of the same kind in its place.
 */
import "../../src/env.js";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { formatUnits, isAddressEqual, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { TOO_SOON, readPath, type Path } from "../../src/path.js";
import { startTestNet, type TestNet } from "./chain/server.js";
import { spending } from "./scene.js";

const near = (a: number, b: number, what: string, within = 0.001) => assert.ok(Math.abs(a - b) <= within * Math.max(Math.abs(a), Math.abs(b)) + 1e-9, what + ": " + a + " is not " + b);
const words = (line: string) => (line.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replaceAll('"', ""));

/** A wallet on a chain of its own, and what a test asks about it. */
class Scene {
  constructor(
    readonly net: TestNet,
    readonly bot: Awaited<ReturnType<TestNet["bot"]>>,
    readonly chain: ChainId,
    /** a bot that trades by itself writes down what it spends; a person looks at every trade, and nothing is written down */
    readonly alone = true,
  ) {}
  async has(token: Address): Promise<number> {
    const h = (await this.net.holdings(this.chain, this.bot.address)).find((x) => isAddressEqual(x.token, token));
    return h ? Number(formatUnits(h.amount, h.decimals)) : 0;
  }
  cash = () => this.has(SEER_ADDRESSES[this.chain].Collateral);
  /** What the limits of the day have counted for its trades so far, in dollars; the network's fees have lines of their own. */
  spent = () => spending(this.bot.folder).dollars;
  /** The bot's own list, as the queue has it: these markets are one bet where they hang on the same one. */
  list(...markets: Address[]): void {
    writeFileSync(path.join(this.bot.folder, "markets.json"), JSON.stringify({ markets: markets.map((address) => ({ ref: address, chain: this.chain, address, kind: "market", site: "app", name: "", active: true, addedAt: "" })) }));
  }
  /** Runs a command; `status`: what it has to end with. `refuses`: to which question in the wallet the person says no, from 1. */
  async run(name: string, args: string[], status = 0, o: { refuses?: number } = {}) {
    const r = await this.bot.run(name, args, { minutes: 25, ...o });
    if (process.env.SHOW) console.log("\n$ npm run " + name + " -- " + args.join(" ") + "   (exit " + r.status + ", " + r.seconds.toFixed(0) + " s)\n" + r.out);
    assert.equal(r.status, status, name + " " + args.join(" ") + "\n" + r.out);
    assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m, "no stack trace");
    return r.out;
  }
  /** The trades that `plan` or `fleet` finds, as the words behind "npm run trade --". */
  async plan(name: "plan" | "fleet", args: string[]): Promise<{ out: string; lines: string[][] }> {
    const out = await this.run(name, [...args, "--chain", String(this.chain), "--bankroll", "100", "--account", "me"]);
    return { out, lines: [...out.matchAll(/^TRY {6}npm run trade -- (.*) --dry-run\s*$/gm)].map((m) => words(m[1])) };
  }
  /** Sends a trade, and compares all that it says with the wallet and the record. Gives back what went out. */
  async send(line: string[]): Promise<{ out: string; fresh: number; paid: number }> {
    const [market] = line, { levels, collateral } = await readPath(getPublicClient(this.chain), this.chain, market as Address), mine = levels[levels.length - 1].tokens;
    const own = await this.has(levels[levels.length - 1].own), before = await this.has(collateral), counted = this.spent(), had = await Promise.all(mine.map((t) => this.has(t)));
    const out = await this.run("trade", [...line, "--yes"]), paid = before - (await this.has(collateral)), now = await Promise.all(mine.map((t) => this.has(t)));
    const done = /^DONE {5}(.*) came in(.*)\.$/m.exec(out);
    assert.ok(done, out);
    const [, amount, way] = /, and ([\d.]+) [^" ]+(?=[, ]).*?(went out|came back)/.exec(done[2]) ?? [];
    near(way === "came back" ? -Number(amount) : Number(amount ?? 0), paid, "what went out");
    // of the token above, that a trade here is paid with, a sale brings some, and what was there already is used up
    const above = / ([\d.]+) "[^"]*" tokens of the market above/, up = Number(above.exec(" " + done[1])?.[1] ?? 0) - Number(above.exec(done[2])?.[1] ?? 0);
    if (levels.length > 1) near(up, (await this.has(levels[levels.length - 1].own)) - own, "of the token above");
    const came = [...done[1].matchAll(/([\d.]+) (?:"(?:[^"]*)" \(outcome (\d+)\)|(Invalid))/g)];
    assert.ok(came.length || /tokens each of/.test(done[1]), done[1]);
    for (const [, amount, slot, invalid] of came) {
      const i = invalid ? mine.length - 1 : Number(slot);
      near(Number(amount), now[i] - had[i], "outcome " + i);
    }
    const money = /^MONEY {4}([\d.]+) \S+ of new money leaves the wallet \(\$([\d.]+)\)/m.exec(out), fresh = money ? Number(money[1]) : 0;
    if (!money) assert.match(out, /^MONEY {4}No new money leaves the wallet\.$/m);
    // sales on the way bring some of it back, and nothing else does
    assert.ok(paid <= fresh * 1.001 + 1e-9, "more went out than was said: " + paid + " and " + fresh);
    // to the cent, because it is said rounded up
    assert.ok(Math.abs(this.spent() - counted - (money && this.alone ? Number(money[2]) : 0)) <= 0.0101, "the limits counted " + (this.spent() - counted) + " and it said " + money?.[2]);
    return { out, fresh, paid };
  }
  /** A trade tried, sent, and typed once more. */
  async take(line: string[]): Promise<{ out: string; fresh: number; paid: number }> {
    const before = await this.cash(), tried = await this.run("trade", [...line, "--dry-run"]), of = (out: string) => out.split("\n").filter((l) => /^(COSTS|WORTH|LOSES|MONEY) /.test(l));
    assert.match(tried, /^DRY RUN {2}Nothing was sent\./m);
    assert.equal(await this.cash(), before);
    const sent = await this.send(line);
    assert.deepEqual(of(sent.out), of(tried), "tried and sent are the same trade");
    const again = await this.run("trade", [...line, "--yes"], 3);
    assert.match(again, /^REFUSED {2}ALREADY HOLDING/m);
    return sent;
  }
}

/** Some of these pools hold less than the smallest trade that the bot makes (MIN_TRADE), and that rule is not what is looked at here. */
const LIMITS = { MAX_TRADE: "50", MAX_DAILY: "1000", BANKROLL_MAX: "250", MIN_TRADE: "0.0001" };
/** One test on a chain of its own. `needs`: the markets it is about. */
function scene(name: string, chain: ChainId, needs: Address[], work: (s: Scene, paths: Path[]) => Promise<void>, o: { cash?: string; gwei?: string; env?: Record<string, string> } = {}): void {
  test(name, { timeout: 60 * 60_000 }, async (t) => {
    const paths = await Promise.all(needs.map((m) => readPath(getPublicClient(chain), chain, m))), over = paths.flatMap((p) => p.levels).find((l) => l.payouts || l.questions.some((q) => q.answer === TOO_SOON && !q.disputed && q.finalAt! <= Date.now() / 1000));
    if (over) return t.skip("settled by now, or closed as asked too early: " + over.market + " on " + CHAIN_SHORT[chain]);
    const net = await startTestNet();
    try {
      const bot = await net.bot({ chain, cash: o.cash ?? "200", gas: "1", env: { ...LIMITS, ...o.env } });
      if (o.gwei) await net.gasPrice(chain, o.gwei);
      await work(new Scene(net, bot, chain, o.env?.BOT_MODE !== "approve"), paths);
      if (process.env.SHOW) console.log(await net.show());
    } finally {
      await net.stop();
    }
  });
}

// ---------------------------------------------------------------- every kind of market

/** [what, chain, market, the agent's numbers] */
const KINDS: Array<[string, ChainId, Address, string]> = [
  ["Yes or No", 100, "0x0b5f90febc2fC44C43985B2a712f159cA059D93A", "--own 0=0.4 --weight 0.8"],
  ["one of three, below another market", 100, "0xFe414db77dA686f2050877565b7223b7dA4b7c36", "--own 1=0.97 --weight 0.9"],
  ["a number", 100, "0x2324741962ff5b8331DBbDc88de8cF1c06fa5cA8", "--own 1=0.5 --weight 0.8"],
  ["a number, below another market", 100, "0x5112420C1f41AB2A8895805a0A672dFAeB76b05E", "--own 1=0.5 --weight 0.8 --parent-value 0.2"],
  ["several right answers", 100, "0xAE4DaD070f9c029718E8BC4Ba1E2d3eb0A0c5d6b", "--pd 0=0.9 --none invalid --weight 0.9"],
  ["Yes or No, in Uniswap v3", 8453, "0x522208f398Ce55eB3Dabe3643afcFEC008945944", "--own 1=0.95 --weight 0.8"],
  ["a number, in Uniswap v4 with a hook", 8453, "0xd3A23E8B6a1E8D12a3E7e844823E6Cf5ed1B3449", "--own 0=0.8 --weight 0.8"],
];
for (const [what, chain, market, numbers] of KINDS)
  // where a pool holds cents the network's fee is made next to nothing: the rule about fees would refuse the trade, and rightly
  scene("planned, tried, sent, and not twice: " + what, chain, [market], async (s) => {
    const { lines, out } = await s.plan("plan", [market, ...words(numbers)]);
    assert.ok(lines.length, out);
    await s.take(lines[0]);
  }, chain === 8453 ? { gwei: "0.0000001" } : {}); // prettier-ignore

const THREE: Address = "0x214E0A6500f2DeA079992fb722dA72f31e4913eD";
scene("sets made and the others sold, and a bet against one: what is kept, and what it cost in the end", 100, [THREE], async (s) => {
  const split = await s.take([THREE, "--chain", "100", "--outcome", "2", "--route", "split", "--size", "3", "--expect-account", "me"]);
  near(split.fresh, 3, "new money");
  assert.ok(split.paid < 0.2, "nearly all of it came back from the sales: " + split.paid);
  const fade = await s.send([THREE, "--chain", "100", "--outcome", "0", "--route", "fade", "--size", "4", "--expect-account", "me", "--allow-add"]);
  assert.match(fade.out, /^PAYS {5}You keep one token each of .* Together they pay 1 sDAI unless "Bola Tinubu" \(outcome 0\) is the answer\.$/m);
});

/** Below a market with several winners, with pools in the tokens of the one above and in the money itself; and one with only the second kind. */
const TWO_BOARDS: Address = "0x86Be76D97F25992Fa01F3559Cf77aDCDa3D54513", ROOT_ONLY: Address = "0xf2BfD895EA17f6A2D07b87fA8F539e3BCCB308Da";
scene("pools against the money itself: nothing is made above, and where there are two kinds it has to be said which", 10, [TWO_BOARDS, ROOT_ONLY], async (s) => {
  // The pools hold a few cents. Of a trade for less than one cent the rule about fees takes no share, and what the network asks for one is more than a tenth of a cent.
  const by = (market: Address, outcome: string, ...more: string[]) => [market, "--chain", "10", "--outcome", outcome, "--route", "direct", "--expect-account", "me", ...more];
  assert.match(await s.run("trade", [...by(TWO_BOARDS, "1", "--size", "0.008"), "--yes"], 2), /say which ones, --pools parent or --pools root\./);
  const root = await s.take(by(TWO_BOARDS, "1", "--size", "0.008", "--pools", "root"));
  assert.match(root.out, /^MONEY {4}0\.008 sUSDS of new money leaves the wallet \(\$0\.01\)\. It buys outcome 1 here\.$/m);
  await s.take(by(ROOT_ONLY, "0", "--size", "0.0002"));
  // numbers for such pools have to say what they are
  assert.match(await s.run("plan", [ROOT_ONLY, "--chain", "10", "--own", "1=0.9", "--account", "me"], 2), /Give --absolute if .* Give --parent-value <x> if /);
}, { gwei: "0.00001" }); // prettier-ignore

// ---------------------------------------------------------------- when a step fails

const DEEP: Address = "0xc53217f3Ca3371921076c4e7Ea9457Ea3b758317", SISTER: Address = "0xe263E7FEBB2ccFe1Ebb05f289CF858D3BEcEc83F";
scene("two markets deep, and a step fails: the same command goes on with what is there and takes no more money", 10, [DEEP, SISTER], async (s) => {
  s.list(DEEP, SISTER);
  const { lines, out } = await s.plan("plan", [DEEP, "--own", "1=0.995", "--parent-value", "0.1", "--weight", "0.95"]), before = await s.cash();
  assert.equal(lines.length, 1, out);
  assert.match(out, /^MONEY .*, on this way:\n.* make .* complete sets of .*\n.* make .* complete sets of .*\n.*: that buys outcome 1 here\. The other tokens of the sets stay in the wallet$/m);
  // Half of what may be lost under this root, so that the sister has its half. What is left of a trade that broke off spends nothing new, and
  // such a trade has to gain three times its gas: with a smaller worth of the path it would be refused, and rightly.
  const small = (line: string[]) => line.map((w, i) => (line[i - 1] === "--size" ? "9" : w)), first = small(lines[0]);
  // three permissions, the sets of the first market, those of the second, the purchase
  s.net.fault({ kind: "revert", tx: 5 });
  const broken = await s.run("trade", [...first, "--yes"], 7);
  await s.net.calm();
  assert.match(broken, /^STOPPED {2}This step did not go through: split .*\n.* reverted\.\n +Before it this went through:\n +split .*\nHOLDS /m);
  assert.match(broken, /^NEXT {5}The same command goes on with the complete sets that were made, if that is still worth it at the prices of then, and takes no new money for them\. To turn them into money again instead: npm run unwind -- 0x\w{40} --chain 10 --expect-account 0x\w{40} --merge-only --dry-run$/m);
  const out1 = before - (await s.cash()), on = await s.send(first);
  near(out1, 9, "what the sets took");
  assert.deepEqual([on.fresh, on.paid], [0, 0]);
  // a market under another outcome of the same one takes what the sets left over
  const second = await s.send(small(first).map((w) => (w === DEEP ? SISTER : w === "1=0.995" ? "1=0.95" : w)));
  assert.deepEqual([second.fresh, second.paid], [0, 0], second.out);
  near(before - (await s.cash()), out1, "both trades together");
});

/** A number below another market. A trade there is two permissions, the sets of the market above, and the purchase. */
const UNDER: Address = "0x5112420C1f41AB2A8895805a0A672dFAeB76b05E";
const inTheMiddle = (outcome: string, ...more: string[]) => [UNDER, "--chain", "100", "--outcome", outcome, "--route", "direct", "--size", "0.5", "--expect-account", "me", ...more];
scene("the power goes in the middle of a trade: typed again, it is finished or left alone, and never made twice", 100, [UNDER], async (s, [{ levels }]) => {
  const mine = levels[levels.length - 1].tokens, before = await s.cash();
  s.net.fault({ kind: "kill", tx: 3 });
  await s.bot.run("trade", [...inTheMiddle("1"), "--yes"], { minutes: 10 });
  await s.net.calm();
  near(before - (await s.cash()), 0.5, "the sets were made");
  assert.equal(await s.has(mine[1]), 0);
  const on = await s.send(inTheMiddle("1"));
  assert.deepEqual([on.fresh, on.paid], [0, 0], "they are used, and no new money is");
  s.net.fault({ kind: "kill", tx: 4 });
  await s.bot.run("trade", [...inTheMiddle("0"), "--yes"], { minutes: 10 });
  await s.net.calm();
  assert.ok((await s.has(mine[0])) > 0, "the purchase had left before the program ended");
  assert.match(await s.run("trade", [...inTheMiddle("0"), "--yes"], 3), /^REFUSED {2}ALREADY HOLDING/m);
  near(before - (await s.cash()), 1, "two trades");
  assert.ok(Math.abs(s.spent() / 1.3 - 1) < 0.15, "and the limits counted each of them once: $" + s.spent());
});
scene("transactions that come late, answers that get lost, endpoints that are behind or refuse: one command makes one trade", 100, [UNDER], async (s) => {
  for (const [name, fault] of [["late", { kind: "late", tx: 3, seconds: 20 }], ["lost", { kind: "lost", tx: 3, times: 2 }], ["known", { kind: "known", tx: 4 }], ["no receipt", { kind: "no-receipt", tx: 4, seconds: 30 }], ["behind", { kind: "lag", seconds: 12 }], ["refuses", { kind: "refuse", host: "drpc" }]] as const) {
    s.net.fault(fault);
    const { fresh, paid } = await s.send(inTheMiddle("1", "--allow-add"));
    await s.net.calm();
    near(fresh, 0.5, name + ": new money");
    near(paid, 0.5, name + ": what went out");
  }
});

scene("a transaction that nobody mines: whoever runs it is told to look first, and typed again nothing is sent behind it", 100, [UNDER], async (s) => {
  const before = await s.cash(), sent = async () => (await s.net.chain(100)).txs.filter((t) => isAddressEqual(t.from as Address, s.bot.address)).length;
  // it is sent again with more for the network, and nobody takes those either; the command waits for more than eight minutes
  for (let tx = 4; tx < 20; tx++) s.net.fault({ kind: "stuck", tx });
  const stuck = await s.run("trade", [...inTheMiddle("1"), "--yes"], 7), so = await sent();
  assert.match(stuck, /^NEXT {5}(Whether it happened is not known\. )?Look at what the wallet holds before you do anything else, and do not send this again until then: npm run portfolio -- --chain 100 --account 0x\w{40}$/m);
  assert.match(await s.run("trade", [...inTheMiddle("1"), "--yes"], 3), /^REFUSED .*still waiting/m);
  assert.equal(await sent(), so, "nothing new was sent");
  near(before - (await s.cash()), 0.5, "only the sets went through");
});

// ---------------------------------------------------------------- a person who looks at every trade

/** Paid in Circles, which nothing on the chain prices in dollars. */
const CIRCLES: Address = "0x64619526Ca4aC214491DBb2EF45bA7276E9Ff671";
scene("a person with a browser wallet, and money without a price: the price is said, every step is asked for, and a no is a no", 100, [CIRCLES], async (s, [{ collateral }]) => {
  await s.net.fund(100, s.bot.address, { token: collateral, cash: "100" });
  const numbers = [CIRCLES, "--own", "1=0.85", "--weight", "0.8"];
  assert.match(await s.run("plan", [...numbers, "--chain", "100", "--bankroll", "50", "--account", "me"], 2), /^Nothing was planned\. Nothing says what one s-gCRC is worth in dollars, .* Say it yourself: --usd <dollars for one s-gCRC>\.$/m);
  const { lines, out } = await s.plan("plan", [...numbers, "--usd", "0.1"]), before = await s.has(collateral);
  assert.ok(lines.length, out);
  assert.match(await s.run("trade", [...lines[0], "--yes"], 3, { refuses: 1 }), /You said no to "approve [^"]+" in your wallet, so it was not sent\.\s+Nothing was sent\./);
  const half = await s.run("trade", [...lines[0], "--yes"], 7, { refuses: 2 });
  assert.match(half, /You said no to "buy [^\n]+" in your wallet, so it was not sent\.\n {9}Before it only permissions were given, and no money has moved\.$/m);
  assert.equal(await s.has(collateral), before);
  await s.send(lines[0]);
}, { env: { BOT_MODE: "approve", PRIVATE_KEY: "" } }); // prettier-ignore

// ---------------------------------------------------------------- several markets on one event

/** Four numbers, each below another outcome of one market with several winners. */
const FOUR: Address[] = ["0x56b26F6beb4f60C3Cc45dA4695Fc208dd4f54c1F", "0xBC50d0B378b83f82eB0258cd744C966AFcf59368", "0x54BE211aA4545D947D2184819063A7551483B246", "0x0e55ff08dAb7021A1Ab286F232F2c8DCE55C4d91"];
scene("a fleet: the trades it prints, one after the other, take together what it said", 10, FOUR, async (s) => {
  const own = [{ 1: 0.8 }, { 0: 0.9 }, { 1: 0.75 }, { 1: 0.92 }], file = path.join(s.bot.folder, "fleet.json"), before = await s.cash();
  s.list(...FOUR);
  writeFileSync(file, JSON.stringify({ markets: FOUR.map((ref, i) => ({ ref, own: own[i], weight: 0.8 })) }));
  const { out, lines } = await s.plan("fleet", [file]), needs = Number(/Together they take at most ([\d.]+) sUSDS/.exec(out)?.[1]);
  assert.ok(lines.length >= 2, out);
  let fresh = 0;
  for (const line of lines) fresh += (await s.send(line)).fresh;
  const paid = before - (await s.cash());
  // the later trades quote anew, and a sale can bring a little more or less than when it was planned
  assert.ok(paid <= needs * 1.02 && fresh <= needs * 1.02, "it said " + needs + ", and " + fresh + " was new money, of which " + paid + " is gone");
});

// ---------------------------------------------------------------- a decision market

const PROPOSAL: Address = "0x36d2421f5E0BE0e46E3bb0da5CEDE7907A6f28B8", ASSET: Address = "0x37b60f4E9A31A64cCc0024dce7D0fD07eAA0F7B3";
test("a proposal: sold in one case and bought in another, unwound, a step that fails, settled and cashed in", { timeout: 60 * 60_000 }, async (t) => {
  const net = await startTestNet();
  try {
    const bot = await net.bot({ chain: 100, cash: "200", gas: "1", env: LIMITS }), s = new Scene(net, bot, 100), me = ["--chain", "100", "--expect-account", "me"];
    await net.fund(100, bot.address, { token: ASSET, cash: "500" });
    const look = await s.bot.run("plan", [PROPOSAL, "--chain", "100", "--own", "0=0.4,1=0.55", "--price", "0=0.0045,1=0.0065", "--weight", "0.8", "--bankroll", "100", "--asset-bankroll", "400", "--account", "me"], { minutes: 10 });
    if (!/^TRY /m.test(look.out)) return t.skip("nothing to do there any more: " + look.out.split("\n").filter((l) => /^(PLAN|NEW)/.test(l)).join(" "));
    const [cash, asset] = [await s.cash(), await s.has(ASSET)], buy = [PROPOSAL, ...me, "--outcome", "1", "--route", "buy", "--size", "0.05", "--yes"];
    await s.run("trade", [...words(/^TRY {6}npm run trade -- (.*) --dry-run\s*$/m.exec(look.out)![1]), "--yes"]);
    assert.ok((await s.has(ASSET)) < asset, "the asset went out");
    await s.run("trade", buy);
    assert.match(await s.run("trade", buy, 3), /^REFUSED {2}ALREADY HOLDING/m);
    await s.run("unwind", [PROPOSAL, ...me, "--max-slippage", "0.3", "--yes"]);
    near(await s.cash(), cash, "all the money is back");
    near(await s.has(ASSET), asset, "and nearly all of the asset", 0.003);
    // the swap fails after the sets were made: the money is there in its four parts, and the same command takes no more of it
    s.net.fault({ kind: "revert", tx: 4 });
    assert.match(await s.run("trade", buy, 7), /^NEXT {5}The same command goes on with what was split, if that is still worth it at the prices of then, and takes no new money for it\./m);
    await s.net.calm();
    const then = await s.cash();
    assert.match(await s.run("trade", buy), /^MONEY {4}No new money leaves the wallet\.$/m);
    assert.equal(await s.cash(), then);
    // the case that was bought comes true: the asset is there, and the money is not
    const bought = await s.has(ASSET);
    await s.net.settle(100, PROPOSAL, "1");
    await s.run("redeem", [PROPOSAL, ...me, "--yes"]);
    assert.ok((await s.has(ASSET)) > bought + 5, "what was bought is the asset now");
    assert.ok((await s.cash()) <= then + 0.0001);
  } finally {
    await net.stop();
  }
});

// ---------------------------------------------------------------- what cannot be entered

/** [market, why, the route where it is not direct] */
const CLOSED: Array<[ChainId, Array<[Address, RegExp, string?]>]> = [
  [1, [["0xcE3672bF760a59Aa7c41E2dF386b51EF41F09cc7", /has to put at least \d+ ETH behind the answer\./], ["0xaDe8019688401c2c66540fE934771863969830B0", /has to put at least \d+ ETH behind the answer\./]]],
  [10, [
    ["0xD5BCB8130233762Fe9e17aA2232184A44c58c661", /has to put at least 10 ETH behind the answer\./],
    ["0xB547C18FdaeB6145783EE580c9d2808E0c75A4F0", /a contest that Seer set up wrongly and made again/],
    ["0x52f80FC4fa783AB5850d1658589284c47a21B3b7", /a contest that Seer set up wrongly and made again/],
    ["0x0Bc0A6C2C7BEB22303259aC75701Ec4461F8B321", /questions behind this market are answered for good/],
    ["0x99A941135226813037E15e34956FdD79761307d3", /Nobody has made a pool for this market/],
    ["0xe6bd2fec439987717e5f173de6c85816710da20c", /got nothing there\. So the tokens of this market will never pay anything/],
    ["0xe38f6a12320Ce4e1a7ca682b3058C09796F31996", /Nobody has made a pool for this market/],
    ["0x89ca660d0d9a41E5b11cca5bDBCD6EE61d60BFA5", /two outcomes called "Invalid"/],
  ]],
  [100, [
    ["0x07CA3348342bb234aEcc1bBc7578D34814Dc83C4", /Nobody has made a pool for this market/],
    ["0xBbC8b4841E9dA349E7F8d0730679465C04B64000", /Nobody has made a pool for this market/],
    // the only markets with money in pools against the root's money and 68 outcomes, and the only one with several numbers
    ["0x42E05A352BA4f0A9C1a28d449E17844c97257B23", /The market above this one was closed by the oracle as asked too early/],
    ["0x3b31FD716d7149E3D2040E920836EC08Aa8cC719", /A market further up was closed by the oracle as asked too early/],
    ["0xAbE35cF0953169D9384F5953633f02996B4802f9", /closed one of the questions behind this market as asked too early/],
    ["0xB4EAa4854109fF91A677553BC0769Fdb7BC268A3", /This market is settled: it pays .* in equal parts\./],
    ["0xc0dab34c6c2008391bdc742cec0bd0afb60d4d59", /got nothing there\. So the tokens of this market will never pay anything/],
    ["0xa99c9635362EF29c8A9bc3b6Cc54DC0588329F5a", /none of Seer's factories on Gnosis made/],
    ["0x64619526Ca4aC214491DBb2EF45bA7276E9Ff671", /it trades here only when you approve each trade yourself, never within a budget/],
    // a futarchy proposal that is being decided
    ["0x3D076d5d12341226527241f8a489D4A8863B73e5", /That is final on .*, unless somebody puts at least|The answer is final|settled/, "buy"],
  ]],
  [8453, [["0xC122fdF9111A2CBa1E351d2323A1921d6Bf1535F", /Nobody has made a pool for this market/], ["0x9BffC2BBC5eB21cabf357E7E571e8B27948c4893", /./]]],
];
for (const [chain, markets] of CLOSED)
  scene("refused by plan and by trade, for the same reason, on " + CHAIN_SHORT[chain], chain, [], async (s) => {
    const before = await s.cash(), on = ["--chain", String(chain)];
    for (const [market, why, route = "direct"] of markets) {
      const [plan, trade] = await Promise.all([s.bot.run("plan", [market, ...on, "--own", "0=0.7", "--account", "me"], { minutes: 10 }), s.bot.run("trade", [market, ...on, "--outcome", "0", "--route", route, "--size", "1", "--expect-account", "me", "--yes"], { minutes: 10 })]);
      // a market that is not Seer's own is not even read: then the sentence is all there is
      const no = /^PLAN: no trade\. (.*)$/m.exec(plan.out)?.[1] ?? (plan.status ? plan.out.trim().split("\n").at(-1) : undefined);
      assert.ok(no, market + " " + plan.out);
      assert.match(no, why, market);
      assert.ok(trade.out.includes(no), market + ": trade says something else than plan (" + no + ")\n" + trade.out);
      assert.ok(trade.status !== 0, market);
    }
    assert.equal(await s.cash(), before);
  }); // prettier-ignore
