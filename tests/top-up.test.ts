import { answerWith, Ledger } from "./fake-ledger.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";
import { formatUnits, parseEther, parseUnits, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getPublicClient, getWalletClient } from "../src/clients.js";
import { PUBLIC_RPC, SPARK_PSM3, WRAPPED_NATIVE, type ChainId } from "../src/config.js";
import { changesOf, lastTrouble } from "../src/convert.js";
import { COIN, SAVINGS } from "../src/fund.js";
import type { Step, Work } from "../src/exits.js";
import type { Item } from "../src/queue-file.js";
import { takeTurn } from "../src/sending.js";
import { node, NodeError } from "./fake-node.js";
import { exchange } from "./fake-pools.js";

for (const k of Object.keys(process.env)) if (k.startsWith("RPC_URL")) delete process.env[k];
const folder = mkdtempSync(path.join(os.tmpdir(), "seer-top-up-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
process.env.SEER_BOT_HOME = path.join(folder, "keys");
/** This program is an agent with a new wallet of its own, and the last one's records are out of sight. */
let n = 0, wallet: `0x${string}`, lines: string[];
const say = { log: console.log, error: console.error };
beforeEach(() => {
  node.reset();
  const key = generatePrivateKey();
  wallet = privateKeyToAccount(key).address;
  Object.assign(process.env, { BOT_MODE: "budget", PRIVATE_KEY: key, LIQUIDITY_WALLET: wallet, BANKROLL_MAX: "20", MAX_TRADE: "5", MAX_DAILY: "10", SEER_CONVERSIONS: path.join(folder, ++n + ".jsonl") });
  lines = [];
  console.log = console.error = (x = "") => void lines.push(String(x));
});
test.afterEach(() => void Object.assign(console, say));
/** What went wrong on a chain is remembered for one run of the executor, so every test is a run of its own. */
const run = async () => (await import("../src/top-up.js?" + n)) as typeof import("../src/top-up.js");

const MARKET = "0x00000000000000000000000000000000000000b1";
const trade = (chain: ChainId, usd: number, over: Partial<Item> = {}): Item => ({ id: "t" + n, createdAt: new Date().toISOString(), chain, market: MARKET, outcome: 0, route: "split", size: String(usd / 1.25), usd, allowAdd: false, ...over });
const usdc = (x: string) => parseUnits(x, 6), eth = parseEther, yes = () => true;
const near = (a: bigint, b: string, decimals = 18) => assert.ok(Math.abs(Number(formatUnits(a, decimals)) / Number(b) - 1) < 1e-3, formatUnits(a, decimals) + " is not about " + b);
/** Optimism as it is: Spark is empty there, and one pool changes it. */
const optimism = () => answerWith(new Ledger(10)).spark(usdc("4.19"), eth("0.51")).uniswap(1.25).give(wallet, eth("0.001"));

// first, because a price is remembered for ten minutes
test("without a price for the savings dollar nobody knows how much of it the limit allows, so nothing is changed", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  ledger.dollars.set(WRAPPED_NATIVE[100]!.toLowerCase(), 0);
  assert.equal(await moneyFirst(trade(100, 4), yes), false);
  assert.match(lines[0], /Nothing says now what one sDAI is worth in dollars, so it is not known how much of it the limits allow\. The trade stays in the queue/);
  assert.equal(ledger.sent.length, 0);
});

test("before the first trade all that the agent plans with is changed, the fee money stays, and the next trade finds it there", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21")), root = SAVINGS[100].address;
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  assert.deepEqual([ledger.has(wallet, root), ledger.sent.map((s) => s.does)], [eth("16"), ["depositXDAI"]]);
  near(ledger.has(wallet), "1");
  assert.match(lines.join("\n"), /^ {2}money {4}20 xDAI is changed into 16 sDAI by the savings vault\. Nothing is lost\.\n.*\n.*\n {2}money {4}16 sDAI arrived: 0x[0-9a-f]{64}$/);
  // the trade is another program's, and takes its 3.2 sDAI
  ledger.give(wallet, -eth("3.2"), root);
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  assert.deepEqual([ledger.sent.length, changesOf(undefined).length], [1, 1]);
});

test("never more than the limit lets it plan with, whatever is in the wallet", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.01")).give(wallet, eth("5000"), COIN[1].address);
  assert.equal(await moneyFirst(trade(1, 4), yes), true);
  const has = () => [ledger.has(wallet, SAVINGS[1].address), ledger.has(wallet, COIN[1].address)];
  assert.deepEqual(has(), [eth("16"), eth("4980")]);
  // with some of it spent, no more than what is missing is made anew
  ledger.give(wallet, -eth("14"), SAVINGS[1].address);
  assert.equal(await moneyFirst(trade(1, 4), yes), true);
  assert.deepEqual(has(), [eth("16"), eth("4962.5")]);
  // what is less than a cent does not stay behind, and a trade that takes nearly all of the limit is paid for, too
  Object.assign(process.env, { MAX_TRADE: "20", MAX_DAILY: "50" });
  for (const usd of [4, 19.98]) {
    const [savings, coin] = has();
    ledger.give(wallet, -savings, SAVINGS[1].address).give(wallet, eth("20.005") - coin, COIN[1].address);
    assert.equal(await moneyFirst(trade(1, usd), yes), true);
    assert.deepEqual(has(), [eth("16.004"), 0n]);
  }
});

test("only the coin that a person was told to send, only on that chain, and only in this wallet", async () => {
  const { moneyFirst } = await run(), other = privateKeyToAccount(generatePrivateKey()).address;
  const gnosis = answerWith(new Ledger(100)).give(wallet, eth("0.9")).give(other, eth("500")).give(wallet, eth("300"), "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb").give(wallet, eth("40"), "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d");
  assert.equal(await moneyFirst(trade(100, 4), yes), true, "the trade says itself that it cannot pay");
  assert.deepEqual([gnosis.sent, changesOf(undefined), lines], [[], [], []]);
  assert.equal(gnosis.has(other), eth("500"));
});

test("in approve mode the wallet is the person's, and nothing in it is even looked at", async () => {
  const { moneyFirst, coinFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  process.env.BOT_MODE = "approve";
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  assert.deepEqual((await coinFirst(getPublicClient(100) as PublicClient, 100, wallet, SAVINGS[100].address, eth("3"))).calls, []);
  assert.deepEqual([ledger.sent, ledger.asked], [[], []]);
});

test("a way out, a sale, a trade that takes no new money and one over a limit need nothing", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  for (const item of [trade(100, 4, { kind: "unwind" }), trade(100, 4, { route: "sell", futarchy: true }), trade(100, 0), trade(100, 6)]) assert.equal(await moneyFirst(item, yes), true);
  process.env.MAX_DAILY = "3";
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  assert.deepEqual([ledger.sent, ledger.asked, lines], [[], [], []]);
});

test("a limit that is reached while the wallet is looked at: the trade will be refused, so nothing is changed for it", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  // somebody types a trade that uses up the day, or the chain shows that the clock of this PC, by which the limit for a day goes, is wrong
  ledger.trouble = () => void (process.env.MAX_DAILY = "3");
  assert.equal(await moneyFirst(trade(100, 4), yes), true, "the trade says itself why it is refused");
  assert.deepEqual([ledger.sent, changesOf(undefined), lines], [[], [], []]);
  assert.ok(ledger.asked.length, "it was looked at");
});

test("what the network takes counts for the day as well: the money is not changed for a trade that is refused because of it", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.05")).give(wallet, eth("20"), COIN[1].address);
  ledger.gasPrice = 5n * 10n ** 8n;
  process.env.MAX_DAILY = "4.2";
  assert.equal(await moneyFirst(trade(1, 4), yes), true, "the trade says itself why it is refused");
  assert.deepEqual([ledger.sent, lines], [[], []]);
  process.env.MAX_DAILY = "5";
  assert.equal(await moneyFirst(trade(1, 4), yes), true);
  assert.deepEqual(ledger.sent.map((s) => s.does), ["approve", "deposit"]);
});

test("a typed trade: what changing the money took is on the record by then, and does not count a second time", async () => {
  await run();
  const { enter } = await import("../src/send-trade.js"), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.05")).give(wallet, eth("20"), COIN[1].address), root = SAVINGS[1].address, sent: string[] = [];
  ledger.gasPrice = 10n ** 9n;
  // three transactions of $0.15: with the trade that is $4.45, and the two for the change once more would be too much
  process.env.MAX_DAILY = "4.5";
  writeFileSync(process.env.SEER_SPEND_LEDGER!, "");
  const check = async (steps: Step[]) => ({ calls: steps, sim: { supported: true, firstFailure: -1, results: steps.map((s) => ({ label: s.label, ok: true, gasUsed: 100_000n })), gasUsed: BigInt(steps.length) * 100_000n, changes: { [root.toLowerCase()]: eth("16") - eth("3.2") } } });
  const work = { client: getPublicClient(1), chainId: 1, signer: { address: wallet, mode: "key", walletClient: () => getWalletClient(1) }, check, lookAgain: async () => {}, send: async (steps: Step[]) => void sent.push(...steps.map((s) => s.label)) };
  const step = { label: "buy", address: MARKET, abi: [], functionName: "buy", args: [], takes: [] } as unknown as Step;
  await enter({
    work: work as unknown as Work, steps: [step], out: { token: root, symbol: "sDAI", decimals: 18, amount: eth("3.2"), usd: 4 }, record: { market: MARKET, route: "direct", size: 3.2 }, dryRun: false,
    tooDear: () => undefined, gate: async () => undefined, broken: (e) => e as never,
  }); // prettier-ignore
  assert.deepEqual([ledger.sent.map((s) => s.does), sent], [["approve", "deposit"], ["buy"]]);
  const spent = readFileSync(process.env.SEER_SPEND_LEDGER!, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { usd: number; fee?: string });
  assert.deepEqual(spent.map((s) => [s.usd, !!s.fee]), [[0.15, true], [0.15, true], [4, false]]);
});

test("Optimism: the pool changes it, and what that costs is said", async () => {
  const { moneyFirst } = await run(), ledger = optimism().give(wallet, usdc("20"), COIN[10].address);
  assert.equal(await moneyFirst(trade(10, 4), yes), true);
  near(ledger.has(wallet, SAVINGS[10].address), "15.99");
  assert.equal(ledger.has(wallet, COIN[10].address), 0n);
  assert.match(lines[0], /^ {2}money {4}20 USDC are changed into 15\.99\d* sUSDS by a pool on Uniswap, which costs \$0\.01 \(0\.054%\)\.$/);
});

test("a pool that has not enough for all of it changes what this trade takes", async () => {
  const { moneyFirst } = await run(), ledger = optimism().uniswap(1.25, 1_000).give(wallet, usdc("3000"), COIN[10].address);
  process.env.BANKROLL_MAX = "5000";
  assert.equal(await moneyFirst(trade(10, 4), yes), true);
  near(ledger.has(wallet, SAVINGS[10].address), "3.2");
});

test("too little for the fees: the trade waits, and it says to the cent what to send and where", async () => {
  const { moneyFirst } = await run(), ledger = optimism().give(wallet, usdc("20"), COIN[10].address);
  ledger.give(wallet, -ledger.has(wallet) + eth("0.00001"));
  assert.equal(await moneyFirst(trade(10, 4), yes), false);
  assert.equal(await moneyFirst(trade(10, 2), yes), false);
  assert.equal(lines[0], "  waiting  t" + n + "  The wallet has only 0.00001 ETH on Optimism to pay the network's fees. Send " + wallet + " 0.001 ETH on Optimism for fees. The trade stays in the queue, and the next run tries again.");
  assert.deepEqual([ledger.sent, lines[1]], [[], lines[0]]);
  ledger.give(wallet, -ledger.has(wallet));
  const next = (await import("../src/top-up.js?next" + n)) as typeof import("../src/top-up.js");
  assert.equal(await next.moneyFirst(trade(10, 4), yes), false);
  assert.match(lines[2], /The wallet has no ETH on Optimism to pay the network's fees\. Send 0x/);
  // where there is nothing to trade with either, whoever sends only what the fees need is told the rest at the next trade
  ledger.give(wallet, -usdc("18"), COIN[10].address);
  assert.equal(await next.moneyFirst(trade(10, 4), yes), false);
  assert.equal(lines[3], "  waiting  t" + n + "  The wallet has no ETH on Optimism to pay the network's fees, and too little for this trade. Send " + wallet + " 20 USDC on Optimism, and 0.001 ETH on Optimism for fees. The trade stays in the queue, and the next run tries again.");
  answerWith(new Ledger(100)).give(wallet, eth("0.002"));
  assert.equal(await next.moneyFirst(trade(100, 4), yes), false);
  assert.equal(lines[4], "  waiting  t" + n + "  The wallet has only 0.002 xDAI on Gnosis to pay the network's fees, and too little for this trade. Send " + wallet + " 21 xDAI on Gnosis (20 to trade with and 1 for fees). The trade stays in the queue, and the next run tries again.");
});

test("while the network is dear the money is not changed for a trade that would not be sent because of the same fees", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.05")).give(wallet, eth("20"), COIN[1].address), usual = ledger.gasPrice;
  ledger.gasPrice = 3n * 10n ** 9n;
  assert.equal(await moneyFirst(trade(1, 4), yes), false);
  assert.match(lines[0], /^ {2}waiting {2}t\d+ {2}Ethereum's network fees are high now: changing 20 DAI into sDAI would cost \$\d\.\d\d of them, too much for a trade of \$4\.00\. The trade stays in the queue, and the next run tries again\.$/);
  assert.match(lastTrouble(undefined, 1, wallet)!, /^Ethereum's network fees are high now: /);
  // a larger one is worth it, and it does not have to wait behind the small one
  Object.assign(process.env, { MAX_TRADE: "20", MAX_DAILY: "50" });
  assert.equal(ledger.sent.length, 0);
  assert.equal(await moneyFirst(trade(1, 19), yes), true);
  assert.deepEqual(ledger.sent.map((s) => s.does), ["approve", "deposit"]);
  // and once it is cheap again, the small one goes as well
  ledger.give(wallet, -ledger.has(wallet, SAVINGS[1].address), SAVINGS[1].address).give(wallet, eth("20"), COIN[1].address);
  ledger.gasPrice = usual;
  assert.equal(await moneyFirst(trade(1, 4), yes), true);
  assert.equal(ledger.sent.length, 4);
});

test("what cannot be changed now keeps its own chain waiting, once, and no other", async () => {
  const { moneyFirst } = await run();
  let ledger = optimism().uniswap(1.27).give(wallet, usdc("20"), COIN[10].address);
  assert.equal(await moneyFirst(trade(10, 4), yes), false);
  assert.match(lines[0], /^ {2}waiting {2}t\d+ {2}On Optimism 4\.0032 USDC cannot be changed into sUSDS now: Spark has only 0\.51 sUSDS left and a pool on Uniswap would take 1\.6\d% of it, and at most 0\.08% is accepted\. The trade stays in the queue, and the next run tries again\.$/);
  ledger.asked = [];
  assert.equal(await moneyFirst(trade(10, 4), yes), false);
  assert.ok(!ledger.asked.some((a) => /simulate|sendRaw/.test(a)), "it is not tried again for every trade");
  assert.equal(lines[1], lines[0]);
  // but one that the wallet can pay for as it is would wait for ever behind the one that it cannot
  ledger.give(wallet, eth("2"), SAVINGS[10].address);
  assert.deepEqual([await moneyFirst(trade(10, 4), yes), await moneyFirst(trade(10, 2), yes), ledger.sent.length], [false, true, 0]);
  ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  near(ledger.has(wallet, SAVINGS[100].address), "16");
});

test("nobody answers, or everybody is behind: nothing is sent, and the trade waits", { timeout: 120_000 }, async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("21"));
  ledger.trouble = () => new NodeError(-32000, "no");
  assert.equal(await moneyFirst(trade(100, 4), yes), false);
  assert.match(lines[0], /Gnosis does not answer\. The trade stays in the queue/);
  assert.equal(ledger.sent.length, 0);
});

test("an endpoint that is behind does not make it change the coin a second time", { timeout: 120_000 }, async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(100)).give(wallet, eth("41"));
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  ledger.late[new URL(PUBLIC_RPC[100].read[0]).host] = 1;
  assert.equal(await moneyFirst(trade(100, 4), yes), true);
  assert.equal(ledger.sent.length, 1);
});

test("a run that is over changes nothing more, and does not go on to the trade", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.01")).give(wallet, eth("20"), COIN[1].address);
  let left = 1;
  assert.equal(await moneyFirst(trade(1, 4), () => left-- > 0), false);
  assert.deepEqual(ledger.sent.map((s) => s.does), ["approve"], "it ended between the permission and the change");
  assert.match(lines.at(-1)!, /because this run is over\. The trade stays in the queue/);
  // and the next run finds the permission
  const next = (await import("../src/top-up.js?next" + n)) as typeof import("../src/top-up.js");
  assert.equal(await next.moneyFirst(trade(1, 4), yes), true);
  assert.deepEqual(ledger.sent.map((s) => s.does), ["approve", "deposit"]);
});

test("a change that an earlier run had on its way is waited for, and not made a second time", { timeout: 60_000 }, async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(8453)).spark(usdc("1000"), eth("1000")).give(wallet, eth("0.001")).give(wallet, usdc("100"), COIN[8453].address);
  ledger.waiting = 1;
  setTimeout(() => {
    ledger.give(wallet, -usdc("20"), COIN[8453].address).give(wallet, eth("16"), SAVINGS[8453].address);
    ledger.waiting = 0;
  }, 2_000);
  assert.equal(await moneyFirst(trade(8453, 4), yes), true);
  assert.deepEqual([ledger.sent.length, lines], [0, []]);
});

test("what a person may want to copy stands at the end of the line, without a dot behind it", async () => {
  const { moneyFirst } = await run(), ledger = optimism().give(wallet, usdc("20"), COIN[10].address);
  // somebody else's trade comes right before the change, once everything is checked. 0x095ea7b3: that is only the permission
  ledger.trouble = (method, params) => void (method === "eth_sendRawTransaction" && !String(params[0]).includes("095ea7b3") && ledger.uniswap(1.26));
  assert.equal(await moneyFirst(trade(10, 4), yes), false);
  assert.match(lines.at(-1)!, /^ {2}waiting {2}t\d+ {2}The trade stays in the queue, and the next run tries again\. "change 20 USDC into sUSDS" failed on the network, and nothing but its fee is gone: 0x[0-9a-f]{64}$/);
});

test("the wallet's turn is given back, because the trade is a program of its own", async () => {
  const { moneyFirst } = await run();
  answerWith(new Ledger(100)).give(wallet, eth("21"));
  await moneyFirst(trade(100, 4), yes);
  assert.equal(existsSync(path.join(folder, "keys", wallet + ".sending")), false);
  assert.ok(takeTurn(wallet, 0));
});

test("while a proposal cannot be read nobody knows what it is paid with, so nothing is changed for it", async () => {
  const { moneyFirst } = await run(), ledger = answerWith(new Ledger(1)).give(wallet, eth("0.01")).give(wallet, eth("20"), COIN[1].address);
  ledger.trouble = (method) => (method === "eth_call" ? new NodeError(-32000, "no") : undefined);
  assert.equal(await moneyFirst(trade(1, 4, { futarchy: true, route: "buy" }), yes), false);
  assert.equal(ledger.sent.length, 0);
});

// ---------------------------------------------------------------- for a trading command

test("a dry run knows what the wallet can pay with, and the same command with --yes changes it before its first step", async () => {
  const { coinFirst } = await run(), ledger = answerWith(new Ledger(8453)).spark(usdc("1000"), eth("1000")).give(wallet, eth("0.001")).give(wallet, usdc("20"), COIN[8453].address), client = getPublicClient(8453) as PublicClient;
  exchange(8453, { plain: [] });
  const money = SAVINGS[8453].address, first = await coinFirst(client, 8453, wallet, money, eth("3"));
  assert.deepEqual([first.calls.map((c) => c.functionName), ledger.sent.length, lines], [["approve", "swapExactIn"], 0, ["FIRST    20 USDC are changed into 16 sUSDS by Spark. Nothing is lost."]]);
  await first.send(getWalletClient(8453));
  assert.deepEqual([ledger.has(wallet, SAVINGS[8453].address), ledger.allowance(COIN[8453].address!, wallet, SPARK_PSM3[8453]!)], [eth("16"), 0n]);
  assert.deepEqual((await coinFirst(client, 8453, wallet, money, eth("3"))).calls, [], "it is there now");
  // planned, and then something arrives before it is sent: what was planned is not right any more
  ledger.give(wallet, -eth("16"), SAVINGS[8453].address).give(wallet, usdc("20"), COIN[8453].address);
  const late = await coinFirst(client, 8453, wallet, money, eth("3")), sent = ledger.sent.length;
  ledger.give(wallet, eth("16"), SAVINGS[8453].address);
  await assert.rejects(late.send(getWalletClient(8453)), /^Error: There is not the same amount of sUSDS in the wallet as a minute ago\.$/);
  assert.equal(ledger.sent.length, sent);
  // what a person's own wallet holds is not looked at, even in budget mode
  const other = privateKeyToAccount(generatePrivateKey()).address;
  ledger.give(other, usdc("20"), COIN[8453].address);
  assert.deepEqual((await coinFirst(client, 8453, other, money, eth("3"))).calls, []);
});
