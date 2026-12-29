/**
 * The way out, really done: the bot's own commands with --yes on the test chain (tests/live/chain), with real markets, a wallet
 * made for the test, and what is in it before and after. What a command says it brought is compared with what the chain says.
 *
 *   node node_modules/tsx/dist/cli.mjs --test tests/live/leaving.live.ts
 *   node node_modules/tsx/dist/cli.mjs --test --test-name-pattern "settled" tests/live/leaving.live.ts     only some of them
 *
 * Each test has a chain of its own and takes one to ten minutes, so the whole file takes an hour or more: run parts of it at the
 * same time. SHOW=1 prints everything the commands say.
 *
 * The markets were open on 25 December 2026. When one of them is settled, its test is skipped and says so: put another market of
 * the same kind in its place.
 */
import "../../src/env.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { formatUnits, isAddressEqual, parseUnits, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { say } from "../../src/exits.js";
import { finalAnswers } from "../../src/market-state.js";
import { DUST, readPath, wouldPay, type Level, type Path } from "../../src/path.js";
import { seerRouter } from "../../src/trade.js";
import { startTestNet } from "./chain/server.js";

/** A market with two outcomes and a pool for each. */
const YES_NO: Address = "0x0b5f90febc2fC44C43985B2a712f159cA059D93A";
/** One that depends on the first outcome of another market with two. */
const CHILD: Address = "0x6904ae0a4333be3882fb189e2c37d7943155e3c4";
/** Three markets on the three outcomes of one market. That one has a twin, a second market with the same tokens. */
const FAMILY: Address[] = ["0x4e6611CE908Ed77BDC3305d3ebF288B22ef4dF8c", "0x2F77fF677152f50f025efca30b781743Fa3E053F", "0x5112420C1f41AB2A8895805a0A672dFAeB76b05E"], TWIN: Address = "0x0e00c905b00dd2eda932593b9be60cf3e809fbbd";
/** Three markets one below the other, all without a pool. */
const NO_POOLS: Address = "0xBbC8b4841E9dA349E7F8d0730679465C04B64000";
/** A range from 2025 to 2050. */
const RANGE: Address = "0x8b68097B58Fa95a1EB083f7D5B1e856Ef2e8A7c8";
/** From Seer's test site: nobody may open a position there, but whoever has one gets out. */
const TEST_SITE: Address = "0xE8F4df5199F0b14EFD3E5fB5C741E0F8Ff9EB4e0";
/** On Optimism: several right answers; three numbers that share the money; below two others, with pools in the tokens of the one above; with pools in both kinds of money. */
const SEVERAL: Address = "0xCe79f7ecfDC5ac831859B011cDf78Ea082e9c7d8", NUMBERS: Address = "0x37ab5CbEee3A32289430e5D38B914Ec7F580FD87", DEEP: Address = "0xc53217f3Ca3371921076c4e7Ea9457Ea3b758317", TWO_BOARDS: Address = "0x86Be76D97F25992Fa01F3559Cf77aDCDa3D54513";

/** On Optimism: more than thirty outcomes, of which several can be right, below another market. */
const MANY: Address = "0xC217920a91F1B3D56276393AA5345f01a848eCF0";

/** With two outcomes, on Ethereum and on Base, and a range on Base whose pools are Uniswap v4. */
const ELSEWHERE: Array<[string, ChainId, Address]> = [["Ethereum", 1, "0xcE3672bF760a59Aa7c41E2dF386b51EF41F09cc7"], ["Base", 8453, "0x522208f398Ce55eB3Dabe3643afcFEC008945944"], ["Base, with pools of Uniswap v4", 8453, "0xd3A23E8B6a1E8D12a3E7e844823E6Cf5ed1B3449"]];

type Net = Awaited<ReturnType<typeof startTestNet>>;
/** A wallet on a chain of its own, and what a test asks about it. */
class Scene {
  constructor(
    readonly net: Net,
    readonly bot: Awaited<ReturnType<Net["bot"]>>,
    readonly chain: ChainId,
    readonly paths: Path[],
    readonly person: { batches?: boolean } = {},
  ) {}
  /** what the wallet has of a token */
  async has(token: Address): Promise<bigint> {
    return (await this.net.holdings(this.chain, this.bot.address)).find((h) => isAddressEqual(h.token, token))?.amount ?? 0n;
  }
  /** the money the first market is paid in: that of the chain, or Circles */
  cash = () => this.has(this.paths[0].collateral);
  /** Every outcome token that is more than a speck, as [level, slot, amount], the lowest market first; -1: of a market that is not asked about here. */
  async left(path = this.paths[0]): Promise<Array<[number, number, string]>> {
    const money = [path.collateral, SEER_ADDRESSES[this.chain].Collateral].map((t) => t.toLowerCase());
    const all = (await this.net.holdings(this.chain, this.bot.address)).filter((h) => h.amount > DUST && !money.includes(h.token.toLowerCase()));
    const where = (t: Address): [number, number] => {
      const level = path.levels.findIndex((l) => l.tokens.some((x) => isAddressEqual(x, t)));
      return [level, level < 0 ? -1 : path.levels[level].tokens.findIndex((x) => isAddressEqual(x, t))];
    };
    return all.map((h) => [...where(h.token), say(h.amount)] as [number, number, string]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  }
  give = (market: Address, outcomes: number[] | "all", amount: string) => this.net.give(this.chain, this.bot.address, market, outcomes, amount, this.paths[0].collateral);
  /** Runs a command that sends. `status`: what it has to end with. Cashing in 67 outcomes two markets deep are 140 transactions: 27 minutes on the test chain, and twice as long on a busy PC. */
  async run(name: string, args: string[], status = 0, more: Parameters<Awaited<ReturnType<Net["bot"]>>["run"]>[2] = {}) {
    const r = await this.bot.run(name, [...args, "--chain", String(this.chain), "--expect-account", "me", "--yes"], { minutes: 75, ...this.person, ...more });
    if (process.env.SHOW) console.log("\n$ npm run " + name + " -- " + args.join(" ") + "   (exit " + r.status + ", " + r.seconds.toFixed(0) + " s)\n" + r.out);
    assert.equal(r.status, status, name + " " + args.join(" ") + "\n" + r.out);
    assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m, "no stack trace");
    return r;
  }
  /** Leaves a market, and compares what the command says it brought with what the wallet has more. */
  async leave(name: "unwind" | "redeem", market: Address, ...args: string[]): Promise<{ out: string; got: number }> {
    const before = await this.cash(), { out } = await this.run(name, [market, ...args]), got = (await this.cash()) - before;
    const [, said, symbol] = /^(?:brought back|redeemed) ([\d.]+) (sDAI|sUSDS|s-gCRC)/m.exec(out) ?? [];
    assert.equal(said ?? "0.0000", say(got), out);
    console.log("# " + name + " brought " + say(got) + (symbol ? " " + symbol : "") + "; the wallet had " + say(before) + " and has " + say(before + got));
    return { out, got: Number(formatUnits(got, 18)) };
  }
}

/**
 * The test chain sends its whole history with every question, and three times or more to estimate the gas of one transaction. Behind a
 * hundred transactions that takes longer than the 12 seconds that the bot gives an endpoint, where a real one needs a moment. So the
 * copy of the code that is tested here waits longer. Nothing else in it is changed.
 */
function patient(bot: Scene["bot"]): void {
  const file = "src/clients.ts", code = readFileSync(join(bot.folder, file), "utf8"), longer = code.replace("12_000", "90_000");
  assert.notEqual(longer, code, "the time limit is not in clients.ts any more");
  bot.write(file, longer);
}

/** One test on a chain of its own. `needs`: the markets it is about, of which the first one is what `left()` looks at. `settled`: it does not matter when they are settled. */
function scene(name: string, chain: ChainId, needs: Address[], work: (s: Scene, t: TestContext) => Promise<void>, o: { cash?: string; env?: Record<string, string>; batches?: boolean; settled?: boolean } = {}): void {
  test(name, { timeout: 120 * 60_000 }, async (t) => {
    const paths = await Promise.all(needs.map((m) => readPath(getPublicClient(chain), chain, m))), over = paths.flatMap((p) => p.levels).find((l) => l.payouts);
    if (over && !o.settled) return t.skip("settled by now: " + over.market + " on " + CHAIN_SHORT[chain]);
    const net = await startTestNet();
    try {
      const bot = await net.bot({ chain, cash: o.cash ?? "100", gas: "1", env: o.env });
      if (paths.flatMap((p) => p.levels).reduce((n, l) => n + l.tokens.length, 0) > 100) patient(bot);
      await work(new Scene(net, bot, chain, paths, { batches: o.batches }), t);
      if (process.env.SHOW) console.log(await net.show());
    } finally {
      await net.stop();
    }
  });
}
/** What a budget bot may spend, for the scenes that buy something. The others set no limit, because no way out may depend on one. */
const LIMITS = { env: { MAX_TRADE: "50", MAX_DAILY: "1000" } };
const near = (a: number, b: number, within = 0.0001) => assert.ok(Math.abs(a - b) <= within, a + " is not " + b);

// ---------------------------------------------------------------- before the market is settled

scene("bought by both routes and sold again: only what nobody buys stays", 100, [YES_NO], async (s) => {
  await s.run("trade", [YES_NO, "--outcome", "1", "--route", "direct", "--size", "5"]);
  const direct = await s.leave("unwind", YES_NO);
  assert.ok(direct.got > 4.5, "back came " + direct.got);
  assert.deepEqual(await s.left(), []);
  const before = await s.cash();
  await s.run("trade", [YES_NO, "--outcome", "0", "--route", "split", "--size", "5"]);
  const book = await s.bot.run("portfolio", ["--chain", "100"]), says = Number(/^ALL OF IT CLOSED NOW +([\d.]+) sDAI/m.exec(book.out)?.[1]);
  const paid = Number(formatUnits(before - (await s.cash()), 18)), split = await s.leave("unwind", YES_NO);
  assert.ok(Math.abs(split.got / says - 1) < 0.02, "the portfolio said " + says + ", and it brought " + split.got + "\n" + book.out);
  assert.ok(split.got > paid * 0.8, "it cost " + paid + " and brought " + split.got);
  const left = await s.left();
  assert.ok(left.every(([, slot]) => slot === 2), "only Invalid is left, if anything: " + JSON.stringify(left));
}, LIMITS);

scene("made two markets deep out of money, and all the way back to money with one command", 10, [DEEP], async (s) => {
  const before = await s.cash();
  await s.run("trade", [DEEP, "--outcome", "0", "--route", "split", "--size", "5"]);
  const paid = Number(formatUnits(before - (await s.cash()), 18));
  near(paid, 5);
  assert.ok((await s.left()).length > 30, "the other outcomes of the two markets above");
  const { got, out } = await s.leave("unwind", DEEP);
  assert.ok(got > 4.7, "of 5 came back " + got + "\n" + out);
  // less came out of the pool than went in, and that much of every other outcome above stays
  for (const [level, , amount] of await s.left()) assert.ok(level === 2 || Number(amount) < 0.3, level + ": " + amount);
}, LIMITS);

scene("three markets without a pool: complete sets go up through both, also when somebody has put a part together by hand", 100, [NO_POOLS], async (s) => {
  const [top, middle, low] = s.paths[0].levels, others = (slot: number) => [0, 1, 2].filter((i) => i !== slot);
  await s.give(low.market, "all", "3");
  await s.give(middle.market, others(low.parentSlot!), "3");
  await s.give(top.market, others(middle.parentSlot!), "3");
  near((await s.leave("unwind", low.market)).got, 3);
  assert.deepEqual(await s.left(), []);
  // now the lowest two are already put together, as on Seer's website: only the last step is left
  await s.give(low.market, "all", "2");
  await s.give(middle.market, others(low.parentSlot!), "2");
  await s.give(top.market, others(middle.parentSlot!), "2");
  const { Collateral } = SEER_ADDRESSES[100], router = seerRouter(100), amount = String(parseUnits("2", 18));
  for (const l of [low, middle]) {
    for (const token of l.tokens) await s.net.as(100, s.bot.address, token, "approve(address,uint256)", [router, amount]);
    await s.net.as(100, s.bot.address, router, "mergePositions(address,address,uint256)", [Collateral, l.market, amount]);
  }
  const { out, got } = await s.leave("unwind", low.market);
  near(got, 2);
  assert.match(out, /HELD +nothing of this market itself/);
  assert.deepEqual(await s.left(), []);
});

scene("a leftover of one wei, nothing at all, and half a set", 100, [YES_NO], async (s) => {
  assert.match((await s.leave("unwind", YES_NO)).out, /HELD +nothing of this market itself/);
  await s.give(YES_NO, "all", "0.000000000000000001");
  assert.match((await s.leave("unwind", YES_NO)).out, /HELD +nothing of this market itself/);
  // of Invalid nothing: it cannot be put together, and is sold
  await s.give(YES_NO, [0, 1], "2");
  const { got } = await s.leave("unwind", YES_NO);
  assert.ok(got > 1.5 && got < 2.1, "both outcomes sell for " + got);
  // one wei more of an outcome than of the others is no reason to fail
  await s.give(YES_NO, "all", "1");
  near((await s.leave("unwind", YES_NO, "--merge-only")).got, 1);
});

scene("a smaller step with --sets, and then only sold with --sell-only", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, "all", "3");
  const step = await s.leave("unwind", YES_NO, "--sets", "1");
  near(step.got, 1, 0.01);
  assert.match(step.out, /over what --sets allows this time/);
  assert.deepEqual((await s.left()).slice(0, 2), [[0, 0, "2.0000"], [0, 1, "2.0000"]]);
  const rest = await s.leave("unwind", YES_NO, "--sell-only");
  assert.ok(rest.got > 1.95 && rest.got < 2.01, "2 of both outcomes brought " + rest.got);
  assert.deepEqual((await s.left()).map(([, slot]) => slot), [2]);
});

for (const [where, chain, market] of ELSEWHERE)
  scene("on " + where + ": sold or put together, and cashed in", chain, [market], async (s) => {
    await s.give(market, "all", "20");
    await s.give(market, [0], "1");
    const { got } = await s.leave("unwind", market);
    assert.ok(got >= 19.9 && got < 21, "back came " + got);
    await s.give(market, "all", "20");
    const pays = await s.net.settle(chain, market, "1"), before = await s.left();
    near((await s.leave("redeem", market)).got, before.reduce((sum, [, slot, amount]) => sum + pays[slot] * Number(amount), 0), 0.001);
  });

scene("two markets on one parent: its sets stay until the second one is left, also when that hangs on a twin", 100, [...FAMILY, TWIN], async (s) => {
  const [first, second] = s.paths, [top] = first.levels;
  await s.give(FAMILY[0], "all", "2");
  await s.give(FAMILY[1], "all", "1");
  await s.give(top.market, [1, 2, 3], "2");
  const one = await s.leave("unwind", FAMILY[0]);
  assert.match(one.out, /stay as they are: the wallet holds another market that depends on it/);
  near(one.got, 0);
  near((await s.leave("unwind", FAMILY[1])).got, 2);
  assert.deepEqual(await s.left(second), [[0, 1, "1.0000"]], "one token more than there are sets");
  // whoever names the twin means the same tokens
  assert.ok(isAddressEqual(s.paths[3].levels[0].tokens[1], top.tokens[1]), "the same tokens");
  await s.give(top.market, [0, 2, 3], "1");
  near((await s.leave("unwind", TWIN)).got, 1);
});

scene("from Seer's test site: nobody gets in, everybody gets out", 100, [TEST_SITE], async (s) => {
  await s.run("trade", [TEST_SITE, "--outcome", "0", "--route", "split", "--size", "1"], 3);
  await s.give(TEST_SITE, "all", "2");
  near((await s.leave("unwind", TEST_SITE)).got, 2);
  await s.give(TEST_SITE, "all", "2");
  assert.deepEqual(await s.net.settle(100, TEST_SITE, "1"), [0, 1, 0]);
  near((await s.leave("redeem", TEST_SITE)).got, 2);
  assert.deepEqual((await s.left()).map(([, slot]) => slot), [0, 2], "what lost is not touched");
});

scene("an answer stands, and then it is in dispute: the bot opens nothing there, and what is held gets out", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, [0], "3");
  await s.net.settle(100, YES_NO, "1", { answerOnly: true });
  const stands = await s.leave("unwind", YES_NO, "--sets", "1"); // the answer is against what is held, and somebody buys it all the same
  assert.match(stands.out, /^STATE +.*"No"/m);
  assert.ok(stands.got > 0);
  // what the arbitrator does once somebody has paid him for looking at it
  const oracle = SEER_ADDRESSES[100].Reality, [question] = (await s.net.read(100, YES_NO, "questionsIds() returns (bytes32[])")) as string[];
  const court = (await s.net.read(100, oracle, "getArbitrator(bytes32) returns (address)", [question])) as Address;
  await s.net.as(100, court, oracle, "notifyOfArbitrationRequest(bytes32,address,uint256)", [question, s.bot.address, "0"]);
  assert.match((await s.run("trade", [YES_NO, "--outcome", "1", "--route", "direct", "--size", "1"], 3)).out, /disputed and waits for Kleros' court|in dispute/);
  const disputed = await s.leave("unwind", YES_NO);
  assert.match(disputed.out, /^STATE +The answer is disputed and waits for Kleros' court\. Before that it was "No"\.$/m);
  assert.ok(disputed.got > stands.got * 1.5, "one went before, and two now");
  assert.deepEqual(await s.left(), []);
});

for (const recorded of [true, false]) scene("what the market depends on did not happen" + (recorded ? "" : ", and nobody has recorded that yet") + ": any price that somebody still pays is better than none", 10, [TWO_BOARDS], async (s) => {
  const [top, low] = s.paths[0].levels, wins = low.parentSlot === 0 ? "1" : "0";
  await s.give(TWO_BOARDS, "all", "3");
  assert.equal((await s.net.settle(10, top.market, wins, { leaveOpen: !recorded }))[low.parentSlot!], recorded ? 0 : undefined);
  const { got, out } = await s.leave("unwind", TWO_BOARDS);
  assert.ok(got > 0.01, "sold for " + got + "\n" + out);
  assert.match(out, /Invalid: what this market depends on did not happen, and nobody gives money for it/);
  assert.match((await s.leave("redeem", TWO_BOARDS)).out, /Nothing to redeem: the wallet holds nothing here that pays now\./);
  assert.match((await s.run("unwind", [TWO_BOARDS], 3)).out, /^NO WAY OUT\. What this market depends on did not happen, so what is held pays nothing any more\.$/m);
});

scene("what the market depends on has happened, and it is still open itself: sold, put together and cashed in above with one command", 10, [TWO_BOARDS], async (s) => {
  const [top, low] = s.paths[0].levels;
  await s.give(TWO_BOARDS, "all", "3");
  await s.give(TWO_BOARDS, [0], "1");
  assert.equal((await s.net.settle(10, top.market, String(low.parentSlot)))[low.parentSlot!], 1);
  const { got, out } = await s.leave("unwind", TWO_BOARDS);
  assert.ok(got > 3 && got < 4, "three sets, and what one more is sold for: " + got + "\n" + out);
  assert.match(out, /^ {2}tx redeem 3\.\d+ /m);
  // its pools are nearly empty: what nobody buys any more stays
  assert.ok((await s.left()).every(([level, slot, amount]) => level === 1 && slot === 0 && Number(amount) < 1), out);
});

scene("the power goes in the middle of a way out: typed again, it goes on with what is there", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, "all", "2");
  await s.give(YES_NO, [0], "1");
  const before = await s.cash();
  for (const tx of [2, 3]) {
    s.net.fault({ kind: "kill", tx });
    const { status, out } = await s.bot.run("unwind", [YES_NO, "--chain", "100", "--expect-account", "me", "--yes"], { minutes: 10 });
    if (process.env.SHOW) console.log("\n(cut off at transaction " + tx + ", exit " + status + ")\n" + out);
    assert.notEqual(status, 0);
    await s.net.calm();
  }
  await s.leave("unwind", YES_NO);
  const got = Number(formatUnits((await s.cash()) - before, 18));
  assert.ok(got > 2 && got < 3, "two sets, and what one more is sold for: " + got);
  assert.deepEqual(await s.left(), []);
});

scene("a person with a browser wallet: a question for each transaction, but not 35 for sets that can wait, and a no is a no", 10, [DEEP], async (s) => {
  const [top, middle, low] = s.paths[0].levels, others = (n: number, slot: number) => Array.from({ length: n }, (_, i) => i).filter((i) => i !== slot);
  await s.give(DEEP, "all", "2");
  await s.give(middle.market, others(middle.tokens.length, low.parentSlot!), "2");
  await s.give(top.market, others(top.tokens.length, middle.parentSlot!), "2");
  const no = await s.run("unwind", [DEEP], 1, { refuses: 1 });
  assert.match(no.out, /You said no.*\s+Nothing was sent\./);
  assert.equal((await s.net.chain(10)).txs.filter((t) => isAddressEqual(t.from as Address, s.bot.address)).length, 0);
  const later = await s.run("unwind", [DEEP], 1, { refuses: 3 });
  assert.match(later.out, /You said no.*\s+2 transactions were sent, but nothing has moved: only the network fees are gone\. Run the same command again/);
  const { out } = await s.leave("unwind", DEEP);
  assert.match(out, /stay as they are: your wallet would ask you 35 times\. To put them together all the same: --join/);
  assert.match(out, /and your wallet asks you \d times?$/m);
  assert.equal((await s.left()).filter(([level]) => level === 1).length, middle.tokens.length, "a complete set of the market above");
}, { env: { BOT_MODE: "approve", PRIVATE_KEY: "" } });

scene("a browser wallet that takes several calls at once: one question for all of them, and when it stops half-way the rest is asked for again", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, "all", "2");
  await s.give(YES_NO, [0], "1");
  const { out, got } = await s.leave("unwind", YES_NO);
  assert.ok(got > 2, "two sets, and what one more is sold for");
  assert.ok((out.match(/^ {2}submitted /gm) ?? []).length > 4 && !/your wallet asks you/.test(out), out);
  await s.give(YES_NO, "all", "2");
  s.net.fault({ kind: "revert", tx: 3 } as never);
  const second = await s.leave("unwind", YES_NO);
  assert.match(second.out, /^ {2}Your wallet has sent 2 of the \d transactions(?: of ".+")?, up to "approve .+", and not the others\.\n {2}Looking at the wallet and the market again\.$/m);
  near(second.got, 2);
  // with a sale among what went through: its money is counted, too
  await s.give(YES_NO, "all", "2");
  await s.give(YES_NO, [0], "1");
  s.net.fault({ kind: "revert", tx: 6 });
  const third = await s.leave("unwind", YES_NO);
  assert.match(third.out, /^ {2}Your wallet has sent 5 of the 6 transactions(?: of ".+")?, up to "sell .+", and not the others\.$/m);
  assert.ok(third.got > 2 && third.got < 3, "two sets, and what one more was sold for: " + third.got);
  assert.deepEqual(await s.left(), []);
}, { env: { BOT_MODE: "approve", PRIVATE_KEY: "" }, batches: true });

// ---------------------------------------------------------------- after it is settled, in every way there is

/** [name, chain, market, answer, what each outcome pays] */
const ANSWERS: Array<[string, ChainId, Address, string, number[]]> = [
  ["the first of two outcomes", 100, YES_NO, "0", [1, 0, 0]],
  ["the second of two outcomes", 100, YES_NO, "1", [0, 1, 0]],
  ["Invalid", 100, YES_NO, "invalid", [0, 0, 1]],
  ["two right answers of several", 10, SEVERAL, "0,3", [0.5, 0, 0, 0.5, 0]],
  ["several right answers, but Invalid", 10, SEVERAL, "invalid", [0, 0, 0, 0, 1]],
  ["a number in the middle of a range", 100, RANGE, "2031.25", [0.75, 0.25, 0]],
  ["a number below the range", 100, RANGE, "2024", [1, 0, 0]],
  ["a number above the range", 100, RANGE, "2077", [0, 1, 0]],
  ["several numbers", 10, NUMBERS, "10,0,30", [0.25, 0, 0.75, 0]],
];
for (const [name, chain, market, answer, pays] of ANSWERS)
  scene("settled: " + name, chain, [market], async (s) => {
    // of each outcome another amount, so that no two answers bring the same
    for (const slot of pays.keys()) await s.give(market, [slot], String(slot + 1));
    (await s.net.settle(chain, market, answer)).forEach((x, i) => near(x, pays[i], 1e-9));
    const { got } = await s.leave("redeem", market);
    near(got, pays.reduce((sum, x, i) => sum + x * (i + 1), 0));
    assert.deepEqual(await s.left(), pays.flatMap((x, i) => (x ? [] : [[0, i, say(parseUnits(String(i + 1), 18))]])), "exactly what lost is still there");
    assert.match((await s.leave("redeem", market)).out, /Nothing to redeem: the wallet holds nothing here that pays now\./);
  });

scene("settled together with the market above: one command brings both", 100, [CHILD], async (s) => {
  const [top, low] = s.paths[0].levels;
  for (const slot of [0, 1, 2]) await s.give(CHILD, [slot], String(slot + 1));
  await s.give(top.market, [low.parentSlot!], "4");
  assert.deepEqual(await s.net.settle(100, CHILD, "1", { parents: true }), [0, 1, 0]);
  near((await s.leave("redeem", CHILD)).got, 6);
  assert.deepEqual(await s.left(), [[1, 0, "1.0000"], [1, 2, "3.0000"]]);
});

scene("settled before the market above: its tokens come, and later the money", 100, [CHILD], async (s) => {
  const [top, low] = s.paths[0].levels;
  await s.give(CHILD, [0, 1], "2");
  await s.net.settle(100, CHILD, "0");
  const first = await s.leave("redeem", CHILD);
  near(first.got, 0);
  assert.match(first.out, /^redeemed 2\.0000 ".+" tokens of /m);
  assert.match(first.out, /^WAITS +2\.0000 /m);
  assert.deepEqual(await s.left(), [[1, 1, "2.0000"], [0, low.parentSlot!, "2.0000"]]);
  assert.match((await s.leave("redeem", CHILD)).out, /Nothing to redeem: the wallet holds nothing here that pays now\./);
  await s.net.settle(100, top.market, String(low.parentSlot));
  near((await s.leave("redeem", CHILD)).got, 2);
});

scene("settled, but what it depends on went the other way: nothing is touched", 100, [CHILD], async (s) => {
  const [top, low] = s.paths[0].levels, wins = 1 - low.parentSlot!;
  await s.give(CHILD, "all", "2");
  await s.give(top.market, [wins], "3");
  await s.net.settle(100, CHILD, "0");
  await s.net.settle(100, top.market, String(wins));
  const { got, out } = await s.leave("redeem", CHILD);
  near(got, 3); // what is held in the market above is cashed in on the way
  assert.match(out, /^STATE +This market is settled: .* But it depends on an outcome that did not happen, so its tokens are worth nothing\.$/m);
  assert.match(out, /^LOST +/m);
  assert.deepEqual((await s.left()).filter(([level]) => level === 1).length, 3);
  assert.match((await s.leave("unwind", CHILD)).out, /nothing/i);
});

scene("settled in fact, but nobody has told the market: the command does that first", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, "all", "2");
  assert.deepEqual(await s.net.settle(100, YES_NO, "1", { leaveOpen: true }), []);
  const { got, out } = await s.leave("redeem", YES_NO);
  near(got, 2);
  assert.match(out, /Its answer is final and nobody has recorded it yet, so that is done first/);
});

scene("the queue's own round finds everything that pays, and leaves the rest", 100, [CHILD, YES_NO, FAMILY[2], TEST_SITE], async (s) => {
  const [top, low] = s.paths[0].levels, collect = () => s.bot.run("queue", ["redeem", "--yes", "--chain", "100"], { minutes: 25 });
  for (const m of [CHILD, YES_NO, FAMILY[2], TEST_SITE]) await s.give(m, [0, 1], "2");
  await s.give(top.market, [low.parentSlot!], "3");
  await s.net.settle(100, CHILD, "1", { parents: true }); // brings 2 and the 3 above
  await s.net.settle(100, YES_NO, "invalid"); // lost
  await s.net.settle(100, FAMILY[2], "25"); // a number: its two outcomes share 2 tokens of a market that is open
  await s.net.settle(100, TEST_SITE, "0", { leaveOpen: true }); // 2, once somebody has recorded it
  const before = await s.cash(), first = await collect();
  if (process.env.SHOW) console.log(first.out);
  assert.equal(first.status, 0, first.out);
  near(Number(formatUnits((await s.cash()) - before, 18)), 7);
  near(Number(formatUnits(await s.has(s.paths[2].levels[0].tokens[s.paths[2].levels[1].parentSlot!]), 18)), 2);
  assert.match((await collect()).out, /REDEEM +chain 100: 0 resolved market/);
  near(Number(formatUnits((await s.cash()) - before, 18)), 7);
});

scene("more right answers than go into one transaction, two markets deep: everything arrives", 10, [MANY], async (s) => {
  const [, many] = s.paths[0].levels, slots = many.tokens.map((_, i) => i).slice(0, -1);
  assert.ok(slots.length > 30, slots.length + " outcomes");
  await s.give(MANY, slots, "1");
  const pays = await s.net.settle(10, MANY, slots.join(","), { parents: true }), { got, out } = await s.leave("redeem", MANY);
  assert.match(out, /redeem 30 outcomes for/);
  near(got, slots.reduce((sum, i) => sum + pays[i], 0), 0.001);
  assert.deepEqual(await s.left(), []);
});

scene("what the wallet holds is never told as nothing when nobody answers, and the bot's own list is enough to see it", 100, [YES_NO], async (s) => {
  const look = async (status: number, ...args: string[]) => {
    const r = await s.bot.run("portfolio", ["--chain", "100", ...args]);
    if (process.env.SHOW) console.log("\n$ npm run portfolio -- " + args.join(" ") + "   (exit " + r.status + ")\n" + r.out);
    assert.equal(r.status, status, r.out);
    assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m);
    return r.out;
  };
  await s.give(YES_NO, [0], "3");
  assert.match(await look(2, "--scope"), /--scope: the bot has no market on chain 100/);
  s.bot.write("markets.json", JSON.stringify({ version: 1, markets: [{ ref: YES_NO, chain: 100, address: YES_NO, kind: "market", site: "seer", name: "a market", active: false, addedAt: new Date().toISOString() }] }));
  assert.match(await look(0, "--scope"), /^ +3 +0 .+: 3 sell for /m, "also when it is closed for new trades");
  s.bot.write("markets.json", "{ half of it");
  const index = await look(0);
  assert.match(index, /^NOT COUNTED +markets\.json is damaged: it is not complete JSON\./m);
  assert.match(index, /^ +3 +0 .+: 3 sell for /m, "the index knows it too");
  s.net.fault({ kind: "refuse", method: "eth_call" } as never);
  const silent = await look(1);
  assert.match(silent, /^It is not known what the wallet holds: .+\. Try again in a few minutes\.$/m);
  assert.doesNotMatch(silent, /holds nothing|CLOSED NOW/);
});

// ---------------------------------------------------------------- every kind of market there is

/** One market of each kind, by chain, exchange, type and depth, as they were counted in December 2026: 23 with a pool, and 7 without one, of which the bot opens nothing. [what it is, chain, market] */
const KINDS: Array<[string, ChainId, Address]> = [
  ["Ethereum, one of two", 1, "0xcE3672bF760a59Aa7c41E2dF386b51EF41F09cc7"],
  ["Optimism, one of two", 10, "0x42D90D831665fefa5d46179C825AD0923db65430"],
  ["Optimism, one of two, pools that take 0.3%", 10, "0xD5BCB8130233762Fe9e17aA2232184A44c58c661"],
  ["Optimism, a number", 10, "0xEcF4Ec85e832fdE21Bdc23945AFBcd32F032fE89"],
  ["Optimism, several right answers", 10, SEVERAL],
  ["Optimism, a number, below a market", 10, "0xB547C18FdaeB6145783EE580c9d2808E0c75A4F0"],
  ["Optimism, a number, below a market, pools in both kinds of money", 10, TWO_BOARDS],
  ["Optimism, a number, two markets deep", 10, DEEP],
  ["Optimism, one of eight, pools of Uniswap v4", 10, "0x99300070b48fa4Fcad5E5fD0F8b99D618E96ebD7"],
  ["Optimism, several numbers, no pool", 10, "0x52f80FC4fa783AB5850d1658589284c47a21B3b7"],
  ["Optimism, 31 numbers below 68, no pool, some answered for good", 10, "0x0Bc0A6C2C7BEB22303259aC75701Ec4461F8B321"],
  ["Optimism, 8 numbers below several right answers, no pool", 10, "0x5C351B7Cd4c4b92C783cf79f117258E63c781124"],
  ["Optimism, several right answers, below a market, no pool", 10, "0x99A941135226813037E15e34956FdD79761307d3"],
  ["Base, one of two, pools that take 0.3%", 8453, "0xD5BCB8130233762Fe9e17aA2232184A44c58c661"],
  ["Base, a number", 8453, "0x60A002f728ad76A5Aaa3e5934C904De7a556343D"],
  ["Base, one of two", 8453, "0x522208f398Ce55eB3Dabe3643afcFEC008945944"],
  ["Base, one of two, pools of Uniswap v4", 8453, "0x9BffC2BBC5eB21cabf357E7E571e8B27948c4893"],
  ["Base, a number, pools of Uniswap v4", 8453, "0xd3A23E8B6a1E8D12a3E7e844823E6Cf5ed1B3449"],
  ["Base, one of two, below a market, no pool", 8453, "0xC122fdF9111A2CBa1E351d2323A1921d6Bf1535F"],
  ["Gnosis, one of two", 100, YES_NO],
  ["Gnosis, one of two, below a market", 100, "0xFe414db77dA686f2050877565b7223b7dA4b7c36"],
  ["Gnosis, several numbers", 100, "0xAbE35cF0953169D9384F5953633f02996B4802f9"],
  ["Gnosis, a number", 100, "0x736feAf877De6523cA001Ab3e3a229e80D7Af00B"],
  ["Gnosis, several right answers", 100, "0xB4EAa4854109fF91A677553BC0769Fdb7BC268A3"],
  ["Gnosis, a number, below a market", 100, FAMILY[2]],
  ["Gnosis, one of 67, below a market", 100, "0x42E05A352BA4f0A9C1a28d449E17844c97257B23"],
  ["Gnosis, one of 67, two markets deep", 100, "0x3b31FD716d7149E3D2040E920836EC08Aa8cC719"],
  ["Gnosis, one of two, in Circles", 100, "0x64619526Ca4aC214491DBb2EF45bA7276E9Ff671"],
  ["Gnosis, several right answers, below a market, no pool", 100, "0x07CA3348342bb234aEcc1bBc7578D34814Dc83C4"],
  ["Gnosis, a number, two markets deep, no pool", 100, NO_POOLS],
];
/** what one token of each outcome pays */
const shares = (paid: readonly bigint[]): number[] => { const all = Number(paid.reduce((a, b) => a + b)); return paid.map((p) => Number(p) / all); }; // prettier-ignore
/** An answer that pays more than one outcome where the kind of market can do that. */
const answerTo = ({ type, low, high, tokens }: Level): string => (type === "scalar" ? formatUnits((low * 3n + high) / 4n, 18) : type === "multi-select" ? "0,1" : type === "multi-scalar" ? tokens.slice(1).map((_, i) => i + 1).join(",") : "1");
/** All outcomes of the markets above but the one that the next market hangs on. */
const others = async (s: Scene, amount: string) => {
  const { levels } = s.paths[0];
  for (const [i, l] of levels.slice(0, -1).entries()) await s.give(l.market, [...l.tokens.keys()].filter((slot) => slot !== levels[i + 1].parentSlot), amount);
};
// Two scenes for each: the test chain goes through everything that happened with every question, and for a hundred outcomes that is a lot.
for (const [name, chain, market] of KINDS) {
  scene("kind: " + name, chain, [market], async (s) => {
    const { levels } = s.paths[0], above = levels.slice(0, -1);
    // what is in a wallet after its tokens were made out of money, and a bit more of two of them
    await others(s, "2");
    await s.give(market, "all", "2");
    await s.give(market, [0, 1], "1");
    const book = await s.bot.run("portfolio", ["--chain", String(chain)], { minutes: 10 }), says = Number(/^ALL OF IT CLOSED NOW +([\d.]+) /m.exec(book.out)?.[1]);
    if (process.env.SHOW) console.log(book.out);
    const { got, out } = await s.leave("unwind", market);
    console.log("# the portfolio said " + says);
    assert.ok(got > 1.999 && got < says * 1.02 && (/^STAYS/m.test(out) || got > says * 0.98), "the portfolio said " + says + ", and it brought " + got + "\n" + book.out);
    assert.ok((await s.left()).every(([level, slot]) => level === above.length || slot === levels[level + 1].parentSlot || levels[level].payouts?.[slot] === 0n), "of the markets above nothing is left but what came out of this one, and what lost: " + JSON.stringify(await s.left()));
  }, { settled: true });
  scene("kind: " + name + ": what it pays", chain, [market], async (s, t) => {
    const { levels } = s.paths[0], low = levels[levels.length - 1], above = levels.slice(0, -1), slots = [...low.tokens.keys()], now = Date.now() / 1000;
    // one that the oracle closed as asked too early, or that has a part of its answers, cannot be settled here
    const stuck = (l: Level) => !l.payouts && !finalAnswers(l, now) && l.questions.some((q) => q.answer !== undefined && !q.disputed && q.finalAt! <= now);
    if (stuck(low)) return t.skip("its answer cannot be given now");
    for (const more of [0, 1, 2]) await s.give(market, slots.filter((slot) => slot % 3 >= more), "1");
    const open = above.some(stuck), final = low.payouts ?? (finalAnswers(low, now) && wouldPay(low, finalAnswers(low, now)!));
    if (open) await others(s, "10"); // the markets above stay open: what comes out of this one is put together with the others there
    const pays = final ? shares(final) : await s.net.settle(chain, market, answerTo(low), { parents: !open });
    const has = await s.net.holdings(chain, s.bot.address), of = (t: Address) => Number(formatUnits(has.find((h) => isAddressEqual(h.token, t))?.amount ?? 0n, 18));
    // what a level is made from is worth 1 in the end, unless the market above has its real answer, with several winners
    const worth = (i: number): number => (i ? worth(i - 1) * (levels[i - 1].payouts ? shares(levels[i - 1].payouts!)[levels[i].parentSlot!] : 1) : 1);
    const due = low.tokens.reduce((sum, t, i) => sum + pays[i] * of(t), 0) * worth(above.length) + levels.slice(1).reduce((sum, l, i) => sum + of(l.own) * worth(i + 1), 0);
    near((await s.leave("redeem", market)).got, due, 0.001);
    assert.deepEqual((await s.left()).filter(([level]) => level === above.length).map(([, slot]) => slot), slots.filter((i) => !pays[i]), "exactly what lost is still there");
  }, { settled: true });
}

// ---------------------------------------------------------------- when the network or a transaction fails

scene("an endpoint that is behind, one that refuses, and a transaction that fails", 100, [YES_NO], async (s) => {
  for (const [name, fault] of [["behind", { kind: "lag", seconds: 12 }], ["refuses", { kind: "refuse", host: "drpc" }], ["fails", { kind: "revert", tx: 2 }], ["late", { kind: "late", tx: 1, seconds: 20 }], ["lost", { kind: "lost", tx: 2, times: 2 }]] as const) {
    await s.give(YES_NO, "all", "2");
    await s.give(YES_NO, [1], "1");
    s.net.fault(fault as never);
    const { got } = await s.leave("unwind", YES_NO);
    assert.ok(got > 2.9 && got < 3.01, name + ": back came " + got);
    await s.net.calm();
    assert.deepEqual(await s.left(), [], name);
  }
});

scene("every transaction fails: it stops with a sentence that says what is done and what to do", 100, [YES_NO], async (s) => {
  await s.give(YES_NO, [1], "3");
  for (const tx of [1, 2, 3, 4]) s.net.fault({ kind: "revert", tx } as never);
  const { out } = await s.run("unwind", [YES_NO], 1);
  assert.match(out, /3 transactions were sent, but nothing has moved: only the network fees are gone\. Run the same command again/);
  assert.doesNotMatch(out, /nothing sent yet:[^]*nothing sent yet:|Nothing was sent/);
  await s.net.calm();
  assert.ok((await s.leave("unwind", YES_NO)).got > 2.8);
});
