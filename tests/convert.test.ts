import { answerWith, Ledger, NATIVE } from "./fake-ledger.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";
import { createWalletClient, http, parseEther, parseUnits, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getPublicClient } from "../src/clients.js";
import { CHAINS, PUBLIC_RPC, SAVINGS_XDAI_ADAPTER, SPARK_PSM3, type ChainId } from "../src/config.js";
import { changesOf, lastBlock, lastTrouble, makeChange, NotChanged, noteTrouble, planChange, say, whyNot, type Change, type Hands } from "../src/convert.js";
import { DEXES } from "../src/dex.js";
import { COIN, MOST_LOST, SAVINGS, type Way } from "../src/fund.js";
import { newest, nextNonce, seenByAll } from "../src/newest.js";
import { lacking, purseOf } from "../src/purse.js";
import { readHoldings } from "../src/snapshot.js";
import { HOUR, sleeper, waiter } from "./asleep.js";
import { node, NodeError } from "./fake-node.js";
import { exchange } from "./fake-pools.js";

for (const k of Object.keys(process.env)) if (k.startsWith("RPC_URL")) delete process.env[k];
const folder = mkdtempSync(path.join(os.tmpdir(), "seer-convert-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
let n = 0;
beforeEach(() => {
  node.reset();
  process.env.SEER_CONVERSIONS = path.join(folder, ++n + ".jsonl");
});
const usdc = (x: string) => parseUnits(x, 6), hosts = (c: ChainId) => PUBLIC_RPC[c].read.map((u) => new URL(u).host);

/** A chain with a wallet of its own, and enough in it for fees. */
function on(chain: ChainId) {
  const ledger = answerWith(new Ledger(chain)), account = privateKeyToAccount(generatePrivateKey()), wallet = account.address;
  const walletClient = createWalletClient({ account, chain: CHAINS[chain], transport: http("https://unused.example/") }), client = getPublicClient(chain) as PublicClient;
  ledger.give(wallet, parseEther(chain === 100 ? "1" : "0.01"));
  const plan = (way: Way, amount: bigint, most?: number) => planChange(client, chain, wallet, way, amount, most);
  const make = (c: Change, hands: Partial<Hands> = {}) => makeChange(client, c, { walletClient, agent: undefined, why: "to trade", ...hands });
  return { ledger, wallet, plan, make, client, root: SAVINGS[chain].address, coin: COIN[chain].address ?? NATIVE, does: () => ledger.sent.map((s) => s.does + (s.ok ? "" : " failed")) };
}

test("Gnosis: xDAI becomes sDAI in one transaction, and sDAI plain xDAI again in two, for nothing but gas", async () => {
  const { ledger, wallet, plan, make, root, does } = on(100);
  ledger.give(wallet, parseEther("20"));
  const c = await plan("in", parseEther("20"));
  assert.deepEqual([c.from.symbol, c.to.symbol, c.brings, c.loss, c.costs, c.by, c.calls.map((x) => x.value)], ["xDAI", "sDAI", parseEther("16"), 0, 0, "the savings vault", [parseEther("20")]]);
  const { got, tx, block } = await make(c);
  assert.deepEqual([got, ledger.has(wallet, root), does()], [parseEther("16"), parseEther("16"), ["depositXDAI"]]);
  assert.equal(ledger.has(wallet), parseEther("1") - 100_000n * ledger.gasPrice);
  assert.deepEqual(changesOf(undefined).map(({ id, at, ...rest }) => rest), [{ chain: 100, wallet, why: "to trade", gave: "20 xDAI", got: "16 sDAI", cost: 0, by: "the savings vault", state: "done", tx, block: String(block) }]);

  const back = await make(await plan("out", parseEther("16")), { why: "to send back" });
  assert.deepEqual([back.got, ledger.has(wallet, root), does()], [parseEther("20"), 0n, ["depositXDAI", "approve", "redeemXDAI"]]);
  assert.equal(ledger.has(wallet), parseEther("21") - 300_000n * ledger.gasPrice, "what arrived is told by the vault, because plain xDAI leaves no trace among the tokens");
  assert.equal(ledger.allowance(root, wallet, SAVINGS_XDAI_ADAPTER), 0n, "leave to take exactly this much was given, and is used up");
});

test("Ethereum: DAI becomes sDAI in the vault itself, and DAI again", async () => {
  const { ledger, wallet, plan, make, root, coin, does } = on(1);
  ledger.give(wallet, parseEther("20"), coin);
  assert.equal((await make(await plan("in", parseEther("20")))).got, parseEther("16"));
  assert.equal((await make(await plan("out", parseEther("16")))).got, parseEther("20"));
  assert.deepEqual([does(), ledger.has(wallet, coin), ledger.has(wallet, root)], [["approve", "deposit", "redeem"], parseEther("20"), 0n]);
});

test("Base: Spark changes USDC and sUSDS at the rate of the savings", async () => {
  const { ledger, wallet, plan, make, root, coin, does } = on(8453);
  ledger.spark(usdc("1000000"), parseEther("3000000")).give(wallet, usdc("20"), coin);
  const c = await plan("in", usdc("20"));
  assert.deepEqual([c.by, c.brings, c.loss], ["Spark", parseEther("16"), 0]);
  const swap = c.calls[1];
  assert.deepEqual([swap.address, swap.functionName, swap.args], [SPARK_PSM3[8453], "swapExactIn", [coin, root, usdc("20"), parseEther("15.9872"), wallet, 0n]], "it is told the least to accept, and to whom it goes");
  await make(c);
  await make(await plan("out", parseEther("16")));
  assert.deepEqual([does(), ledger.has(wallet, coin), ledger.has(wallet, root), ledger.allowance(coin, wallet, SPARK_PSM3[8453]!)], [["approve", "swapExactIn", "approve", "swapExactIn"], usdc("20"), 0n, 0n]);
});

test("Optimism: Spark names a price and has nothing left, so the pool does it, and what that costs is known before and after", async () => {
  const { ledger, wallet, plan, make, root, coin, does } = on(10);
  ledger.spark(usdc("4.19"), parseEther("0.51")).uniswap(1.25).give(wallet, usdc("20"), coin);
  const c = await plan("in", usdc("20"));
  assert.equal(c.by, "a pool on Uniswap");
  assert.ok(c.loss > 0.0005 && c.loss < MOST_LOST, "its fee and a little: " + c.loss);
  assert.ok(Math.abs(c.costs - 20 * c.loss) < 1e-9);
  const { got } = await make(c);
  assert.deepEqual([got, does()], [ledger.has(wallet, root), ["approve", "multicall"]]);
  assert.ok(got === c.brings && got < parseEther("16") && got > parseEther("15.98"));
  assert.ok(Math.abs(changesOf(undefined)[0].cost - c.costs) < 1e-5);
  // a little of it Spark still has
  assert.equal((await plan("out", parseEther("1"), 0.005)).by, "Spark");
  assert.equal((await plan("out", parseEther("10"), 0.005)).by, "a pool on Uniswap");
  assert.equal(ledger.allowance(coin, wallet, DEXES[10].router), 0n);
});

test("the one that gives more does it, whichever that is", async () => {
  const { ledger, wallet, plan, coin } = on(10);
  // the pool gives 1 sUSDS for 1.2487 USDC, although the savings are worth 1.25
  ledger.spark(usdc("1000"), parseEther("1000")).uniswap(1.2487).give(wallet, usdc("20"), coin).give(wallet, parseEther("16"), ledger.root);
  const there = await plan("in", usdc("20"));
  assert.deepEqual([there.by, there.loss, there.costs], ["a pool on Uniswap", 0, 0], "more than fair is no loss");
  assert.equal((await plan("out", parseEther("16"))).by, "Spark");
});

test("what loses more than it may is refused with the numbers, and nothing is sent", async () => {
  const { ledger, wallet, plan, coin } = on(10);
  ledger.uniswap(1.252).give(wallet, usdc("20"), coin);
  await assert.rejects(plan("in", usdc("20")), (e: Error) => {
    assert.ok(e instanceof NotChanged);
    assert.equal(e.message, "On Optimism 20 USDC cannot be changed into sUSDS now: Spark has no sUSDS left and a pool on Uniswap would take 0.21% of it, and at most 0.08% is accepted.");
    return true;
  });
  assert.deepEqual([ledger.sent.length, changesOf(undefined)], [0, []]);
  assert.equal((await plan("in", usdc("20"), 0.005)).by, "a pool on Uniswap", "whoever sees what it costs may accept more");
});

test("a price that is too good to be true is none: one of the two is wrong", async () => {
  const { ledger, wallet, plan, coin } = on(10);
  ledger.uniswap(1.2).give(wallet, usdc("20"), coin);
  await assert.rejects(plan("in", usdc("20")), /a pool on Uniswap gives 4\.\d% more than the savings are worth, so one of the two prices is wrong/);
});

test("nobody who changes it, nobody who answers, nobody who can check it: each says what it is", async () => {
  const { ledger, wallet, plan, coin } = on(10);
  exchange(10, { plain: [] });
  ledger.spark(usdc("1"), 0n).give(wallet, usdc("20"), coin);
  await assert.rejects(plan("in", usdc("20")), /now: Spark has no sUSDS left and there is no pool on Uniswap with money in it\.$/);
  // Spark could do it, but no endpoint simulates
  ledger.spark(usdc("1"), parseEther("100"));
  ledger.trouble = (method) => (method === "eth_simulateV1" ? new NodeError(-32601, "the method does not exist") : undefined);
  await assert.rejects(plan("in", usdc("20")), (e: Error) => e instanceof NotChanged && /could not be checked before sending, so nothing was sent/.test(e.message));
  // nothing is known without the rate
  ledger.trouble = () => undefined;
  ledger.rate = 0n;
  await assert.rejects(plan("in", usdc("20")), /the rate of the savings dollar on Optimism cannot be read just now/);
  assert.equal(ledger.sent.length, 0);
});

test("an amount too small to be worth anything is not changed", async () => {
  const { plan } = on(8453);
  await assert.rejects(plan("out", 100n), /it is too little/);
});

test("leave that was given before a crash is used, and not asked for again", async () => {
  const { ledger, wallet, plan, make, coin, does } = on(8453);
  ledger.spark(usdc("1000"), parseEther("1000")).give(wallet, usdc("20"), coin);
  const c = await plan("in", usdc("20"));
  // the run ends between the two transactions
  let asked = 0;
  await assert.rejects(make(c, { still: () => asked++ < 1 }), (e: Error) => e instanceof NotChanged && e.message === "20 USDC were not changed after all, because this run is over.");
  assert.deepEqual([does(), ledger.has(wallet, coin)], [["approve"], usdc("20")], "the money is where it was");
  assert.deepEqual(changesOf(undefined).map((x) => [x.state, x.reason]), [["failed", "20 USDC were not changed after all, because this run is over."]]);
  const again = await plan("in", usdc("20"));
  assert.deepEqual(again.calls.map((x) => x.functionName), ["swapExactIn"]);
  assert.equal((await make(again)).got, parseEther("16"));
});

test("when the price moves between the check and the sending, the exchange itself refuses", async () => {
  const { ledger, wallet, plan, make, coin } = on(10);
  ledger.uniswap(1.25).give(wallet, usdc("20"), coin);
  const c = await plan("in", usdc("20"));
  ledger.uniswap(1.26);
  await assert.rejects(make(c), /Too little received/);
  assert.deepEqual([ledger.has(wallet, coin), changesOf(undefined).map((x) => x.state)], [usdc("20"), ["failed"]]);
});

test("a step that the chain refuses after all is named, with its transaction", async () => {
  const { ledger, wallet, plan, make, coin, does } = on(10);
  ledger.uniswap(1.25).give(wallet, usdc("20"), coin);
  const c = await plan("in", usdc("20"));
  // somebody else's trade comes right before it, once everything is checked. 0x095ea7b3: that is only the permission
  ledger.trouble = (method, params) => void (method === "eth_sendRawTransaction" && !String(params[0]).includes("095ea7b3") && ledger.uniswap(1.26));
  await assert.rejects(make(c), /^Error: "change 20 USDC into sUSDS" failed on the network, and nothing but its fee is gone: 0x[0-9a-f]{64}$/);
  assert.deepEqual([does().length, does()[1].endsWith(" failed"), ledger.has(wallet, coin)], [2, true, usdc("20")]);
  assert.match(changesOf(undefined).at(-1)!.reason!, /^"change 20 USDC into sUSDS" failed on the network, and nothing but its fee is gone: 0x[0-9a-f]{64}$/);
});

test("nothing is sent when it cannot be written down first", async () => {
  const { ledger, wallet, plan, make } = on(100);
  ledger.give(wallet, parseEther("20"));
  const c = await plan("in", parseEther("20"));
  process.env.SEER_CONVERSIONS = folder; // a folder is no file
  await assert.rejects(make(c), /cannot be read or written/);
  assert.equal(ledger.sent.length, 0);
});

test("a line that a crash cut short takes no other with it", async () => {
  const { ledger, wallet, plan, make } = on(100);
  ledger.give(wallet, parseEther("40"));
  await make(await plan("in", parseEther("20")));
  const file = process.env.SEER_CONVERSIONS!, whole = readFileSync(file, "utf8");
  writeFileSync(file, whole + '{"id":"half","at":"20');
  await make(await plan("in", parseEther("10")));
  assert.deepEqual(changesOf(undefined).map((c) => [c.gave, c.state]), [["20 xDAI", "done"], ["10 xDAI", "done"]]);
});

test("a line that is no change of money is passed over: it must not keep anybody from trading, nor a person from the money", async () => {
  const { ledger, wallet, plan, make } = on(100);
  ledger.give(wallet, parseEther("20"));
  const { block } = await make(await plan("in", parseEther("20")));
  const file = process.env.SEER_CONVERSIONS!, one = changesOf(undefined)[0];
  const odd = [null, 5, [], {}, { ...one, id: 5 }, { ...one, id: "a", wallet: 5 }, { ...one, id: "b", wallet: undefined }, { ...one, id: "c", block: "soon" }, { ...one, id: "d", block: 1.5 }, { ...one, id: "e", at: 7 }];
  writeFileSync(file, readFileSync(file, "utf8") + odd.map((o) => JSON.stringify(o) + "\n").join(""));
  assert.deepEqual(changesOf(undefined), [one]);
  assert.deepEqual([lastBlock(undefined, 100, wallet), lastTrouble(undefined, 100, wallet)], [block, undefined]);
});

// ---------------------------------------------------------------- what a wallet holds now

test("of endpoints that are a few blocks apart, the one that has seen most is believed", async () => {
  const { ledger, wallet, plan, make, root } = on(100);
  ledger.give(wallet, parseEther("20"));
  const [first, ...others] = hosts(100);
  const { block } = await make(await plan("in", parseEther("20")));
  ledger.clock = false;
  ledger.late[first] = 1;
  const seen = await newest(100, wallet, [root]);
  assert.deepEqual([seen.block, seen.held(root), seen.native < parseEther("1")], [block, parseEther("16"), true]);
  // all of them behind what this wallet has sent: that is no answer
  for (const h of others) ledger.late[h] = 1;
  assert.equal((await newest(100, wallet, [root])).held(root), 0n, "without knowing better it would be believed");
  await assert.rejects(newest(100, wallet, [root], block, 0), /^Error: The endpoints of Gnosis are behind the chain, so it is not known what the wallet holds now\.$/);
  ledger.trouble = () => new NodeError(-32000, "no");
  await assert.rejects(newest(100, wallet, [root], block, 0), /^Error: Gnosis does not answer\.$/);
});

/** One endpoint that tells of a chain of its own: three blocks ahead of all others, and with other money in the wallets. */
function ownStory(host: string, chain: ChainId): Ledger {
  const honest = { ...node.methods }, its = answerWith(new Ledger(chain)), story = { ...node.methods };
  its.block += 3n;
  for (const m of Object.keys(story)) node.methods[m] = (a) => (a.host === host ? story : honest)[m](a);
  return its;
}

test("what one endpoint alone says of a wallet is not taken against the others: neither that it is empty, nor that it is full", { timeout: 60_000 }, async (t) => {
  const { ledger, wallet, root } = on(100), pass = waiter(t), its = ownStory(hosts(100)[0], 100);
  ledger.give(wallet, parseEther("16"), root);
  const now = async () => (setTimeout(() => pass(16_000), 700), (await newest(100, wallet, [root])).held(root));
  assert.equal(await now(), parseEther("16"), "it says that nothing is there");
  its.give(wallet, parseEther("1000"), root);
  assert.equal(await now(), parseEther("16"), "it says that far more is there");
  // of two that contradict each other nobody knows which one is right
  ledger.trouble = (_m, _p, host) => (host === hosts(100)[1] ? undefined : new NodeError(-32000, "no"));
  await assert.rejects(newest(100, wallet, [root], 0n, 0), /^Error: No two endpoints of Gnosis say the same about what the wallet holds\.$/);
  // where it is the only one that answers, there is nothing else to go by
  ledger.trouble = () => new NodeError(-32000, "no");
  assert.equal((await newest(100, wallet, [root])).held(root), parseEther("1000"));
});

test("nobody is told to send money to a wallet that one endpoint alone calls empty", async () => {
  const { ledger, wallet, root } = on(100), look = () => purseOf(100, wallet, [{ address: root, symbol: "sDAI", decimals: 18, usd: 1.25, root: true }]);
  ownStory(hosts(100)[0], 100);
  ledger.give(wallet, parseEther("16"), root);
  const has = await look();
  assert.deepEqual([has.money[0].amount, has.gas, has.enoughGas, lacking(has, 20)], [16, 1, true, undefined]);
  // where it is true, all say it
  ledger.give(wallet, -parseEther("16"), root).give(wallet, -parseEther("1"));
  assert.equal(lacking(await look(), 20)!.why, "has no money on Gnosis yet");
});

test("that a position is gone is not the word of one endpoint alone, and one that is only a block behind is given time", { timeout: 60_000 }, async (t) => {
  // the token stands for an outcome of a market
  const { ledger, wallet, client, root } = on(100), pass = waiter(t), look = () => readHoldings(client, 100, wallet, [root]), first = hosts(100)[0];
  ledger.clock = false;
  assert.equal((await look()).held(root), 0n, "where it is true, all say it");
  ledger.give(wallet, parseEther("2"), root).wait();
  ledger.late[first] = 1;
  setTimeout(() => (ledger.late = {}), 1_000);
  assert.equal((await look()).held(root), parseEther("2"), "right after a trade");
  ownStory(first, 100);
  setTimeout(() => pass(16_000), 700);
  await assert.rejects(look(), /^Error: Two endpoints of Gnosis do not say the same about what this wallet holds, so one of them is wrong\. Try again in a few minutes\.$/);
});

test("the first one with a new block is alone only until the others have it, too", { timeout: 60_000 }, async () => {
  const { ledger, wallet, plan, make, root } = on(100), [, ...others] = hosts(100);
  ledger.give(wallet, parseEther("20"));
  await make(await plan("in", parseEther("20")));
  ledger.clock = false;
  for (const h of others) ledger.late[h] = 1;
  setTimeout(() => (ledger.late = {}), 1_000);
  const began = Date.now();
  assert.equal((await newest(100, wallet, [root])).held(root), parseEther("16"), "what was made in that block");
  assert.ok(Date.now() - began < 8_000, "and nobody waits longer than that");
});

test("everything about a wallet is read at one block, in one question to each endpoint", async () => {
  const { ledger, wallet, root, coin } = on(8453);
  ledger.give(wallet, usdc("20"), coin);
  node.asked = [];
  const seen = await newest(8453, wallet, [root, coin as `0x${string}`]);
  assert.deepEqual([seen.held(root), seen.held(coin as `0x${string}`), seen.native], [0n, usdc("20"), parseEther("0.01")]);
  const calls = node.asked.filter((a) => a.method === "eth_call");
  assert.deepEqual(calls.map((c) => c.host).sort(), hosts(8453).sort());
});

test("the block of its last change is remembered for as long as an endpoint may be behind", async () => {
  const { ledger, wallet, plan, make } = on(100);
  ledger.give(wallet, parseEther("20"));
  assert.equal(lastBlock(undefined, 100, wallet), 0n);
  const { block } = await make(await plan("in", parseEther("20")));
  assert.equal(lastBlock(undefined, 100, wallet), block);
  assert.deepEqual([lastBlock(undefined, 1, wallet), lastBlock(undefined, 100, SAVINGS_XDAI_ADAPTER), lastBlock(undefined, 100, wallet, Date.now() + 11 * 60_000)], [0n, 0n, 0n], "another chain, another wallet, long ago");
});

test("whoever comes after a change finds it at every endpoint, and one that says nothing keeps nobody waiting", { timeout: 60_000 }, async () => {
  const { ledger } = on(100);
  const [first, second] = hosts(100), began = Date.now();
  ledger.trouble = (_m, _p, host) => (host === second ? new NodeError(-32000, "no") : undefined);
  ledger.late[first] = 1;
  ledger.clock = false;
  const there = ledger.block;
  setTimeout(() => (ledger.late[first] = 0), 1_000);
  setTimeout(() => ledger.wait(), 500);
  await seenByAll(100, there);
  assert.ok(Date.now() - began >= 1_000, "it waited for the late one");
  const now = Date.now();
  await seenByAll(100, there - 5n);
  assert.ok(Date.now() - now < 1_000);
});

test("the PC sleeps for an hour at a question, and its network is back some seconds after it wakes: the question is asked again", { timeout: 120_000 }, async (t) => {
  const { ledger, wallet } = on(100), sleep = sleeper(t);
  const asleep = () => {
    let since: number | undefined;
    ledger.trouble = () => {
      if (since === undefined) (since = process.uptime()), sleep(HOUR);
      return process.uptime() - since < 6 ? new NodeError(-32000, "no") : undefined;
    };
  };
  asleep();
  assert.equal((await newest(100, wallet, [])).native, parseEther("1"));
  asleep();
  assert.equal(await nextNonce(100, wallet), 0);
});

test("why a trade could not be paid for is kept for whoever looks: once, in plain words, and until it works again or a day has gone by", async () => {
  const { ledger, wallet, plan, make } = on(100), why = "On Gnosis 20 xDAI cannot be changed into sDAI now: it could not be checked before sending, so nothing was sent.";
  for (let i = 0; i < 3; i++) noteTrouble(undefined, 100, wallet, why + " Try again in a few minutes. Asked: one.example (rate limit exceeded); two.example (no answer).");
  assert.deepEqual([changesOf(undefined).length, lastTrouble(undefined, 100, wallet), lastTrouble(undefined, 1, wallet)], [1, why, undefined]);
  assert.equal(lastTrouble(undefined, 100, wallet, Date.now() + 25 * 3600_000), undefined);
  const waits = "An earlier transaction of this wallet is still waiting. Try again in a few minutes. If it does not move, clear it: npm run unstick -- --chain 100 --dry-run";
  noteTrouble(undefined, 100, wallet, waits);
  assert.equal(lastTrouble(undefined, 100, wallet), waits, "what to do about it stays");
  ledger.give(wallet, parseEther("20"));
  await make(await plan("in", parseEther("20")));
  assert.equal(lastTrouble(undefined, 100, wallet), undefined);
  // nor is it a trade that could not be paid for when a person takes the money back and that fails
  await assert.rejects(make(await plan("out", parseEther("16")), { why: "to send back", still: () => false }));
  assert.deepEqual([changesOf(undefined).at(-1)!.state, lastTrouble(undefined, 100, wallet)], ["failed", undefined]);
});

test("nobody is told not to repeat a trade when it was none", () => {
  const stuck = '"change 20 USDC into sUSDS" was sent (0x12) and is not confirmed after 25 minutes: it still waits.';
  assert.equal(whyNot(new Error(stuck + " Do not send this trade again. To take back what waits: npm run unstick -- --chain 10 --dry-run\nmore")), stuck + " To take back what waits: npm run unstick -- --chain 10 --dry-run");
  assert.equal(whyNot(new Error("Transaction 0x12 was submitted, but its receipt could not be verified. Do not rerun the trade: check this hash and the wallet balances before continuing.")), "Transaction 0x12 was submitted, but its receipt could not be verified.");
  // nor in words that only programmers know
  const hash = "0x" + "12".repeat(32);
  assert.equal(whyNot(new Error('The contract function "transfer" reverted with the following reason:\nthis coin is paused\n\nContract Call:\n  address: 0x12')), "it was refused: this coin is paused");
  assert.equal(whyNot(new Error('The contract function "transfer" reverted.\n\nContract Call:')), "it was refused, and no reason was given");
  assert.equal(whyNot(new Error("Execution reverted for an unknown reason.\n\nRequest Arguments:")), "it was refused, and no reason was given");
  assert.equal(whyNot(new Error("Execution reverted with reason: this coin is paused.\n\nRequest Arguments:")), "it was refused: this coin is paused");
  for (const dot of ["", "."]) assert.equal(whyNot(new Error("Transaction " + hash + " reverted" + dot)), "it failed on the network, and nothing but its fee is gone: " + hash);
});

test("amounts are said as a person reads them", () => {
  assert.deepEqual([say(usdc("20"), COIN[10]), say(17_842_577_260_366_827_330n, SAVINGS[10]), say(1n, COIN[1]), say(21_828_372_126n, COIN[1]), say(0n, COIN[1])], ["20 USDC", "17.8426 sUSDS", "0.000000000000000001 DAI", "0.0000000218284 DAI", "0 DAI"]);
});
