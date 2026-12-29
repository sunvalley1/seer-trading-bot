import { answerWith, Ledger, NATIVE } from "./fake-ledger.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";
import { formatUnits, getAddress, numberToHex, parseEther, parseTransaction, parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PUBLIC_RPC, WRAPPED_NATIVE, type ChainId } from "../src/config.js";
import { changesOf } from "../src/convert.js";
import { COIN, SAVINGS } from "../src/fund.js";
import { endTurn, takeTurn } from "../src/sending.js";
import { bringBack, linesOf, planBack, potOf, sendCoin, type Back, type Wish } from "../src/way-back.js";
import { Down, node, NodeError } from "./fake-node.js";
import { exchange } from "./fake-pools.js";

for (const k of Object.keys(process.env)) if (k.startsWith("RPC_URL")) delete process.env[k];
const folder = mkdtempSync(path.join(os.tmpdir(), "seer-way-back-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
let n = 0;
beforeEach(() => {
  node.reset();
  process.env.SEER_CONVERSIONS = path.join(folder, ++n + ".jsonl");
});
const usdc = (x: string) => parseUnits(x, 6), eth = parseEther;
const near = (a: bigint, b: string, decimals = 18, by = 1e-3) => assert.ok(Math.abs(Number(formatUnits(a, decimals)) / Number(b) - 1) < by, formatUnits(a, decimals) + " is not about " + b);

/** A chain, a wallet of an agent on it, and a person who wants the money back. */
function on(chain: ChainId) {
  const ledger = answerWith(new Ledger(chain)), account = privateKeyToAccount(generatePrivateKey()), wallet = account.address, to = privateKeyToAccount(generatePrivateKey()).address;
  const said: string[] = [];
  const look = async (wish: Wish = {}) => planBack(await potOf(chain, wallet), wish);
  const go = (shown: Back, wish: Wish = {}) => bringBack(shown, { ...wish, to }, { account, agent: undefined, done: (verb, what) => said.push(verb + " " + what), failed: (what, why) => said.push("NOT " + what + ": " + why) });
  return { ledger, account, wallet, to, look, go, said, root: SAVINGS[chain].address, coin: COIN[chain].address ?? NATIVE, does: () => ledger.sent.map((s) => s.does || "coins") };
}

test("Gnosis: all of it comes back as xDAI, in one transfer", async () => {
  const { ledger, wallet, to, look, go, said, root, does } = on(100);
  ledger.give(wallet, eth("1")).give(wallet, eth("16"), root);
  const shown = await look();
  assert.deepEqual(linesOf(shown), ["about 20.9997 xDAI on Gnosis: 16 sDAI are changed back into xDAI first, which costs nothing"]);
  assert.deepEqual([shown.stays, ledger.sent.length], [[], 0], "looking sends nothing");
  await go(shown);
  assert.deepEqual(does(), ["approve", "redeemXDAI", "coins"]);
  near(ledger.has(to), "21");
  assert.ok(ledger.has(wallet) < eth("0.001") && ledger.has(wallet, root) === 0n, "what is left is what the last transfer might have cost");
  assert.deepEqual([said[0], said.length], ["changed 16 sDAI into 20 xDAI on Gnosis", 2]);
  assert.match(said[1], /^sent 20\.99\d* xDAI on Gnosis$/);
  assert.deepEqual(changesOf(undefined).map((c) => [c.why, c.gave, c.got, c.state]), [["to send back", "16 sDAI", "20 xDAI", "done"]]);
});

test("Optimism: the coin that was sent, by the pool, with the cost told before; the gas money last", async () => {
  const { ledger, wallet, to, look, go, coin, root, does } = on(10);
  ledger.uniswap(1.25).give(wallet, eth("0.001")).give(wallet, usdc("5"), coin).give(wallet, eth("12"), root);
  const lines = linesOf(await look());
  assert.match(lines[0], /^19\.99\d* USDC on Optimism: 12 sUSDS are changed back into USDC first, which costs less than a cent$/);
  assert.match(lines[1], /^about 0\.000\d+ ETH on Optimism$/);
  await go(await look());
  assert.deepEqual(does(), ["approve", "multicall", "transfer", "coins"]);
  near(ledger.has(to, coin), "19.99", 6);
  assert.deepEqual([ledger.has(wallet, coin), ledger.has(wallet, root)], [0n, 0n]);
  assert.ok(ledger.has(to) > eth("0.0009") && ledger.has(wallet) < eth("0.00001"));
});

test("Ethereum: DAI and ETH, and WETH as ETH", async () => {
  const { ledger, wallet, to, look, go, coin, root, does } = on(1);
  ledger.give(wallet, eth("0.01")).give(wallet, eth("16"), root).give(wallet, eth("0.02"), WRAPPED_NATIVE[1]!).give(WRAPPED_NATIVE[1]!, eth("5"));
  await go(await look());
  assert.deepEqual(does(), ["redeem", "withdraw", "transfer", "coins"]);
  assert.equal(ledger.has(to, coin), eth("20"));
  near(ledger.has(to), "0.03", 18, 0.01);
  assert.equal(ledger.has(wallet, WRAPPED_NATIVE[1]!), 0n);
});

test("another coin that somebody sent by mistake goes back as it is", async () => {
  const { ledger, wallet, to, look, go } = on(1), USDT = getAddress("0xdac17f958d2ee523a2206206994597c13d831ec7");
  ledger.tokens.set(USDT.toLowerCase(), { symbol: "USDT", decimals: 6 });
  ledger.give(wallet, eth("0.01")).give(wallet, usdc("7"), USDT);
  assert.equal(linesOf(await look())[0], "7 USDT on Ethereum");
  await go(await look());
  assert.equal(ledger.has(to, USDT), usdc("7"));
});

test("something is still in a market: what its fees may need stays, and with --all it does not", async () => {
  const { ledger, wallet, to, look, go, root } = on(100);
  ledger.give(wallet, eth("1.5")).give(wallet, eth("8"), root);
  const shown = await look({ keepFees: true });
  assert.deepEqual(linesOf(shown), ["about 10.4997 xDAI on Gnosis: 8 sDAI are changed back into xDAI first, which costs nothing, and 1 xDAI stays for fees"]);
  await go(shown, { keepFees: true });
  near(ledger.has(to), "10.5");
  near(ledger.has(wallet), "1");

  // where another coin pays for the trades nothing of the chain's own goes, and that is said, too, also when nothing else is there
  const base = on(8453), fees = { keepFees: true };
  base.ledger.give(base.wallet, eth("0.001")).give(base.wallet, usdc("5"), base.coin);
  assert.deepEqual(linesOf(await base.look(fees)), ["5 USDC on Base", "0.001 ETH on Base stays for fees"]);
  await base.go(await base.look(fees), fees);
  assert.deepEqual([base.ledger.has(base.to, base.coin), base.ledger.has(base.to)], [usdc("5"), 0n]);
  assert.match(linesOf(await base.look(fees)).join("\n"), /^0\.00099\d* ETH on Base stays for fees$/);
  assert.match(linesOf(await base.look()).join("\n"), /^about 0\.00099\d* ETH on Base$/);
});

test("a part of it: exactly so much of the coin, no more is changed than that takes, and the agent goes on with the rest", async () => {
  const base = on(8453);
  base.ledger.spark(usdc("1000"), eth("1000")).give(base.wallet, eth("0.001")).give(base.wallet, usdc("2"), base.coin).give(base.wallet, eth("16"), base.root);
  exchange(8453, { plain: [] });
  const wish = { amount: usdc("5") };
  assert.deepEqual(linesOf(await base.look(wish)).length, 1);
  await base.go(await base.look(wish), wish);
  assert.equal(base.ledger.has(base.to, base.coin), usdc("5"));
  near(base.ledger.has(base.wallet, base.root), "13.6", 18, 0.002);
  assert.ok(base.ledger.has(base.to) === 0n && base.ledger.has(base.wallet) > eth("0.0009"));

  const gnosis = on(100);
  gnosis.ledger.give(gnosis.wallet, eth("1")).give(gnosis.wallet, eth("16"), gnosis.root);
  await gnosis.go(await gnosis.look({ amount: eth("5") }), { amount: eth("5") });
  assert.equal(gnosis.ledger.has(gnosis.to), eth("5"));
  near(gnosis.ledger.has(gnosis.wallet), "1", 18, 0.03);
  await assert.rejects(gnosis.look({ amount: eth("50") }), /^Error: There are only 1[45](\.\d+)? xDAI on Gnosis to send \((1|0\.9\d+) xDAI stays for fees\), less than 50 xDAI\.$/);
});

test("so much of it as there is: that goes, too, and where less is there the number that is named can be typed instead", async () => {
  // what npm run wallet shows as "to trade with", typed as it is
  for (const [xdai, sdai, all] of [["1", "12", "15"], ["0.5", "12", "15"], ["5", "12", "19"], ["21", "0", "20"]] as const) {
    const { ledger, wallet, to, look, go, said, root } = on(100);
    ledger.give(wallet, eth(xdai)).give(wallet, eth(sdai), root);
    const wish = { amount: eth(all) }, shown = await look(wish);
    assert.ok(linesOf(shown)[0].startsWith("about " + all + " xDAI on Gnosis"), linesOf(shown).join());
    await go(shown, wish);
    near(ledger.has(to), all, 18, 1e-9);
    near(ledger.has(wallet), xdai === "0.5" ? xdai : "1", 18, 0.01);
    assert.equal(said.at(-1), "sent " + all + " xDAI on Gnosis");
  }
  const dai = on(1);
  dai.ledger.give(dai.wallet, eth("0.01")).give(dai.wallet, eth("5"), dai.coin).give(dai.wallet, eth("12"), dai.root);
  await dai.go(await dai.look({ amount: eth("20") }), { amount: eth("20") });
  near(dai.ledger.has(dai.to, dai.coin), "20", 18, 1e-9);

  // the number that is named: what a person has sent as they know it, and never rounded up
  const [more, fees] = [", less than 25 xDAI", " xDAI stays for fees)"];
  for (const [xdai, says] of [["21", "are only 20 xDAI on Gnosis to send (1" + fees + more], ["21.1234567", "are only 20.1234 xDAI on Gnosis to send (1" + fees + more], ["21.1234512", "are only 20.1234 xDAI on Gnosis to send (1" + fees + more], ["1.005", "is no xDAI on Gnosis to send (1" + fees], ["0.0000001", "is no xDAI on Gnosis to send (0.0000001" + fees]] as const) {
    const { ledger, wallet, look } = on(100);
    ledger.give(wallet, eth(xdai));
    await assert.rejects(look({ amount: eth("25") }), { message: "There " + says + "." });
  }

  // a pool takes something for it, so there is a little less than the savings are worth
  const { ledger, wallet, to, look, go, coin, root } = on(10);
  ledger.uniswap(1.25).give(wallet, eth("0.001")).give(wallet, usdc("5"), coin).give(wallet, eth("12"), root);
  for (const asked of ["1000", "20"]) {
    const no = await look({ amount: usdc(asked) }).then(() => "", (e: Error) => e.message), named = /^There are only (19\.99\d*) USDC on Optimism to send, less than (?:20|1000) USDC\.$/.exec(no)?.[1];
    assert.ok(named, no);
    assert.equal(ledger.sent.length, 0);
    if (asked === "1000") continue;
    await go(await look({ amount: usdc(named) }), { amount: usdc(named) });
    assert.equal(ledger.has(to, coin), usdc(named));
  }

  // only half a cent is missing, and less than a cent is not changed: a little more is, and all that was asked for goes
  const base = on(8453);
  base.ledger.spark(usdc("1000"), eth("1000")).give(base.wallet, eth("0.001")).give(base.wallet, usdc("4.995"), base.coin).give(base.wallet, eth("12"), base.root);
  exchange(8453, { plain: [] });
  await base.go(await base.look({ amount: usdc("5") }), { amount: usdc("5") });
  assert.equal(base.ledger.has(base.to, base.coin), usdc("5"));
  near(base.ledger.has(base.wallet, base.root), "11.984", 18, 0.001);
});

test("too little for the fees: nothing begins, and with exactly what it asks for all of it goes", async () => {
  const { ledger, wallet, to, look, go, said, coin, root } = on(8453);
  ledger.spark(usdc("1000"), eth("1000")).give(wallet, eth("0.0000001")).give(wallet, eth("16"), root);
  exchange(8453, { plain: [] });
  const poor = await look();
  assert.deepEqual(linesOf(poor).slice(1), ["not now: the wallet has 0.0000001 ETH on Base, too little for the fees. Send it 0.0001 ETH on Base for fees, then type this command again"]);
  await go(poor);
  assert.deepEqual([ledger.sent.length, said.length], [0, 1]);
  ledger.give(wallet, eth("0.0001"));
  await go(await look());
  assert.equal(ledger.has(to, coin), usdc("20"));
  assert.ok(ledger.has(wallet) < eth("0.00001"), "what was sent for the fees comes back too");
});

test("gas is dear: it asks for more, and that is enough", async () => {
  const { ledger, wallet, to, look, go, coin, root } = on(1);
  ledger.gasPrice = 20n * 10n ** 9n;
  ledger.give(wallet, eth("0.001")).give(wallet, eth("16"), root);
  const asks = Number(/Send it ([\d.]+) ETH/.exec((await look()).lacks ? linesOf(await look()).at(-1)! : "")![1]);
  assert.ok(asks > 0.01 && asks < 0.1, String(asks));
  ledger.give(wallet, eth(String(asks)));
  await go(await look());
  assert.equal(ledger.has(to, coin), eth("20"));
});

test("nobody changes it now: it stays, with the reason and the way to take it as it is; the rest goes, and the fee money stays for the next time", async () => {
  const { ledger, wallet, to, look, go, said, coin, root } = on(10);
  exchange(10, { plain: [] });
  ledger.spark(usdc("1"), 0n).give(wallet, eth("0.002")).give(wallet, usdc("5"), coin).give(wallet, eth("12"), root);
  const shown = await look();
  assert.deepEqual(shown.stays, ["On Optimism 12 sUSDS cannot be changed into USDC now: Spark has only 1 USDC left and there is no pool on Uniswap with money in it. Try again later, send back only a part of it (--amount <how much>), or take the sUSDS as it is, to a wallet of your own and not to an exchange: add --as-is"]);
  assert.match(linesOf(shown).join("\n"), /^5 USDC on Optimism\nabout 0\.000\d+ ETH on Optimism, and 0\.001 ETH stays for fees$/);
  ledger.spark(0n, 0n);
  assert.deepEqual((await look()).stays, ["On Optimism 12 sUSDS cannot be changed into USDC now: Spark has no USDC left and there is no pool on Uniswap with money in it. Try again later, or take the sUSDS as it is, to a wallet of your own and not to an exchange: add --as-is"], "where there is nothing, a part of it is no easier");
  await go(shown);
  assert.deepEqual([ledger.has(to, coin), ledger.has(wallet, root)], [usdc("5"), eth("12")]);
  assert.ok(ledger.has(wallet) >= eth("0.001"));
  assert.equal(said.filter((l) => l.startsWith("NOT")).length, 1);

  const asIs = await look({ asIs: true });
  assert.equal(linesOf(asIs)[0], "12 sUSDS on Optimism");
  await go(asIs, { asIs: true });
  assert.equal(ledger.has(to, root), eth("12"));
});

test("the price moved after the person said yes: it is not changed at a worse one, and the rest goes", async () => {
  const { ledger, wallet, to, look, go, said, coin, root } = on(10);
  ledger.uniswap(1.25).give(wallet, eth("0.001")).give(wallet, usdc("5"), coin).give(wallet, eth("12"), root);
  const shown = await look();
  ledger.uniswap(1.247);
  assert.ok((await look()).change!.loss > 0.002, "whoever looks now is shown what it costs now, and may take it");
  await go(shown);
  assert.match(said[0], /^NOT on Optimism: On Optimism 12 sUSDS cannot be changed into USDC now: .*a pool on Uniswap would take 0\.29% of it, and at most 0\.1\d% is accepted\./);
  assert.deepEqual([ledger.has(to, coin), ledger.has(wallet, root)], [usdc("5"), eth("12")]);
});

test("one transfer that fails does not stop the others, and what was changed back is sent the next time", async () => {
  const { ledger, wallet, to, look, go, said, coin, root } = on(1), USDT = getAddress("0xdac17f958d2ee523a2206206994597c13d831ec7");
  ledger.tokens.set(USDT.toLowerCase(), { symbol: "USDT", decimals: 6 });
  ledger.give(wallet, eth("0.05")).give(wallet, eth("16"), root).give(wallet, usdc("7"), USDT);
  // the DAI refuses its transfer (an endpoint that breaks down is another thing: that is waited out)
  let asked = 0;
  ledger.trouble = (method, params) => (method === "eth_estimateGas" && params[0].to.toLowerCase() === String(coin).toLowerCase() && ++asked ? new NodeError(3, "execution reverted: this coin is paused") : undefined);
  await go(await look());
  assert.ok(asked);
  // tx.ts says it by itself, or passes on what viem says (whyNot)
  assert.match(said.join("\n"), /^changed 16 sDAI into 20 DAI on Ethereum\nNOT 20 DAI on Ethereum: (?:it was refused|"send 20 DAI" would fail now, so it was not sent): this coin is paused\nsent 7 USDT on Ethereum\nsent 0\.03\d* ETH on Ethereum$/);
  assert.equal(ledger.has(wallet, coin), eth("20"));
  near(ledger.has(wallet), "0.01", 18, 0.01);
  ledger.trouble = () => undefined;
  await go(await look());
  assert.equal(ledger.has(to, coin), eth("20"));
});

test("a coin that may not go to that address stays, is not changed for it, and that is said once; the rest goes", async () => {
  const { ledger, wallet, to, look, go, said, coin, root } = on(1), USDT = getAddress("0xdac17f958d2ee523a2206206994597c13d831ec7");
  ledger.tokens.set(USDT.toLowerCase(), { symbol: "USDT", decimals: 6 });
  ledger.give(wallet, eth("0.05")).give(wallet, eth("16"), root).give(wallet, eth("5"), coin).give(wallet, usdc("7"), USDT);
  ledger.barred.add((coin + " " + to).toLowerCase());
  const shown = await look();
  assert.equal(linesOf(shown)[0], "25 DAI on Ethereum: 16 sDAI are changed back into DAI first, which costs nothing", "as long as the address is not known");
  // a cent or more for the network is said, and where nobody knows what its coin is worth, in that coin
  assert.match(linesOf(shown).at(-1)!, /^Ethereum's network fees for that are about \$0\.0\d$/);
  assert.match(linesOf({ ...shown, costs: { amount: eth("0.0012345") } }).at(-1)!, /^Ethereum's network fees for that are about 0\.00123 ETH$/);
  assert.equal(linesOf({ ...shown, costs: { amount: eth("0.0012345"), usd: 0.004 } }).some((l) => /network fees/.test(l)), false);
  await go(shown);
  assert.match(said.join("\n"), /^NOT on Ethereum: 25 DAI cannot be sent there: this address is blacklisted\.\nsent 7 USDT on Ethereum\nsent 0\.03\d* ETH on Ethereum$/);
  assert.deepEqual([ledger.has(wallet, root), ledger.has(wallet, coin)], [eth("16"), eth("5")]);
  near(ledger.has(wallet), "0.01", 18, 0.01);
});

test("nobody can look at all of it together: nothing is changed, and what is only sent is checked by itself before it goes", async () => {
  const { ledger, wallet, to, look, go, said, coin, root, does } = on(8453), OTHER = getAddress("0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca");
  ledger.tokens.set(OTHER.toLowerCase(), { symbol: "USDbC", decimals: 6 });
  ledger.spark(usdc("1000"), 0n).give(wallet, eth("0.002")).give(wallet, eth("16"), root).give(wallet, usdc("5"), coin).give(wallet, usdc("7"), OTHER);
  ledger.trouble = (method) => (method === "eth_simulateV1" ? new NodeError(-32601, "the method does not exist") : undefined);
  ledger.barred.add((OTHER + " " + to).toLowerCase());
  const shown = await look();
  assert.match(shown.stays[0], /^On Base 16 sUSDS cannot be changed into USDC now: it could not be checked before sending, so nothing was sent\. Try again in a few minutes\. Asked: .*\. Or take the sUSDS as it is, to a wallet of your own and not to an exchange: add --as-is$/);
  await go(shown);
  assert.deepEqual([said.length, said[1], said[3]?.slice(0, 5)], [4, "sent 5 USDC on Base", "sent "], said.join("\n"));
  assert.match(said[2], /^NOT 7 USDbC on Base: .*this address is blacklisted/);
  assert.deepEqual([ledger.has(wallet, root), ledger.has(to, coin), ledger.has(wallet, OTHER), does()], [eth("16"), usdc("5"), usdc("7"), ["transfer", "coins"]]);
});

test("the last transfer: an endpoint that is a block behind refuses it, and a few seconds later it goes", { timeout: 60_000 }, async () => {
  const { ledger, account, wallet, to } = on(100);
  ledger.give(wallet, eth("2"));
  const until = Date.now() + 7_000;
  ledger.trouble = (method) => (method === "eth_sendRawTransaction" && Date.now() < until ? new NodeError(-32000, "insufficient funds for gas * price + value") : undefined);
  const done = await sendCoin(100, account, to);
  assert.equal(done!.amount, ledger.has(to));
  assert.equal(ledger.sent.length, 1);
  // one that has not seen the last transaction yet does not decide what there is
  const { ledger: two, account: b, wallet: w, to: t } = on(100);
  two.give(w, eth("3"));
  await sendCoin(100, b, t, { exactly: eth("1") });
  two.late[new URL(PUBLIC_RPC[100].read[0]).host] = 1;
  await sendCoin(100, b, t, { notBefore: two.sent[0].block });
  near(two.has(t), "3");
});

test("the coin itself goes only while this command has the wallet's turn: after a night in which the PC slept a trade can be on its way from there", async () => {
  process.env.SEER_BOT_HOME = path.join(folder, "keys");
  const { ledger, wallet, look, go, said } = on(100);
  ledger.give(wallet, eth("5"));
  const shown = await look();
  assert.ok(takeTurn(wallet, 0));
  writeFileSync(path.join(folder, "keys", wallet + ".sending"), process.ppid + " " + new Date().toISOString());
  await go(shown).finally(() => endTurn(wallet)); // the tests after this one have it back
  assert.deepEqual([ledger.sent.length, said], [0, ["NOT xDAI on Gnosis: Another command has sent from this wallet meanwhile, because this PC slept in between or the time was set. So this one stops here and sends nothing more."]]);
});

test("what one endpoint asks for as a tip is the word of a stranger, and it is paid in full: the last transfer never pays more than some cents for it", async () => {
  const { ledger, account, wallet, to, look } = on(100), tips: bigint[] = [];
  ledger.give(wallet, eth("20"));
  ledger.trouble = (method, [raw]) => void (method === "eth_sendRawTransaction" && tips.push(parseTransaction(raw).maxPriorityFeePerGas! * 21_000n));
  // 200,000 gwei: a fifth of all there is would go to whoever makes the block
  node.methods.eth_maxPriorityFeePerGas = () => numberToHex(2n * 10n ** 14n);
  const shown = await look(), done = await sendCoin(100, account, to);
  assert.ok(tips.length > 0 && tips.every((tip) => tip <= eth("0.1")), "for the network: " + tips.map((tip) => formatUnits(tip, 18)).join(", ") + " xDAI of 20");
  for (const amount of [shown.native, done!.amount, ledger.has(to)]) near(amount, "20", 18, 0.02);
});

test("the line drops right after the coin was sent: it is found on the chain and told, and the same amount does not go a second time", { timeout: 90_000 }, async () => {
  for (const exactly of [eth("1"), undefined]) {
    const { ledger, account, wallet, to } = on(100), tried = new Map<string, number>();
    ledger.give(wallet, eth("5"));
    // every endpoint gets it, no answer comes back, and a few seconds later all of them say that its number is used up
    const lost: typeof ledger.trouble = (method, params, host) => {
      if (method !== "eth_sendRawTransaction" || (tried.get(host) ?? 0) > 1) return undefined;
      if (!tried.size) {
        tried.set(host, 0);
        ledger.trouble = () => undefined;
        void ledger.reply(method, params, host);
        ledger.trouble = lost;
      }
      tried.set(host, (tried.get(host) ?? 0) + 1);
      return tried.get(host) === 1 ? new Down() : new NodeError(-32000, "nonce too low");
    };
    ledger.trouble = lost;
    const done = await sendCoin(100, account, to, { exactly });
    assert.deepEqual([ledger.sent.length, done?.amount, ledger.has(to)], [1, exactly ?? ledger.has(to), exactly ?? ledger.has(to)]);
    near(ledger.has(to), exactly ? "1" : "5");
  }
});

test("one endpoint alone says that the last transfer went through: it is told as on its way until another one has it, too, because the wallet is given up for empty after it", { timeout: 90_000 }, async () => {
  const hosts = [...new Set([...PUBLIC_RPC[100].read, ...PUBLIC_RPC[100].logs].map((u) => new URL(u).host))].slice(1);
  /** the others are `behind` it from the transfer on, until they have been asked for the receipt so often, or give no answer at all */
  const sent = async (often: number, silent = false) => {
    const { ledger, account, wallet, to } = on(100);
    let asked = 0, gone = false;
    ledger.give(wallet, eth("5"));
    ledger.trouble = (method, _, host) => {
      if (method === "eth_sendRawTransaction" && !gone) (gone = true), hosts.forEach((h) => (ledger.late[h] = 1));
      if (method === "eth_getTransactionReceipt" && host === hosts[0] && ++asked > often) hosts.forEach((h) => (ledger.late[h] = 0));
      return silent && gone && hosts.includes(host) ? new Down() : undefined;
    };
    return (await sendCoin(100, account, to))!.waits;
  };
  assert.deepEqual([await sent(Infinity), await sent(2), await sent(Infinity, true)], [true, false, false], "nobody else has it, the others were a block behind, and nobody else answers");
});

test("an earlier transaction still waits: this one would wait behind it, so nothing is sent, and it says what to do", { timeout: 90_000 }, async () => {
  const { ledger, account, wallet, to } = on(100);
  ledger.give(wallet, eth("2"));
  ledger.waiting = 1;
  await assert.rejects(sendCoin(100, account, to, { agent: "opus" }), /An earlier transaction of this wallet is still waiting\. Try again in a few minutes\. If it does not move, clear it: npm run unstick -- --chain 100 --expect-account 0x\w{40} --agent opus --dry-run/);
  assert.equal(ledger.sent.length, 0);
});

test("to a wallet that is a contract, which uses more gas", async () => {
  const { ledger, account, wallet, to } = on(10);
  ledger.safes.add(to.toLowerCase());
  ledger.give(wallet, eth("0.001"));
  await sendCoin(10, account, to);
  assert.ok(ledger.has(to) > eth("0.00099"));
});

test("a contract that does not take the chain's own coin: nothing is changed for it, the rest goes, and it is said once", async () => {
  const closed = (chain: ChainId) => {
    const all = on(chain), to = all.to.toLowerCase();
    all.ledger.safes.add(to);
    all.ledger.barred.add(NATIVE + " " + to);
    return all;
  };
  const gnosis = closed(100);
  gnosis.ledger.give(gnosis.wallet, eth("3")).give(gnosis.wallet, eth("8"), gnosis.root);
  await gnosis.go(await gnosis.look());
  assert.deepEqual([gnosis.said, gnosis.ledger.sent], [["NOT on Gnosis: xDAI cannot be sent there: the contract at that address takes none. Give another address."], []]);
  const optimism = closed(10);
  optimism.ledger.give(optimism.wallet, eth("0.001")).give(optimism.wallet, usdc("5"), optimism.coin).give(optimism.wallet, eth("0.01"), WRAPPED_NATIVE[10]!).give(WRAPPED_NATIVE[10]!, eth("5"));
  await optimism.go(await optimism.look());
  assert.deepEqual([optimism.said, optimism.ledger.sent.map((s) => s.does)], [["NOT on Optimism: ETH cannot be sent there: the contract at that address takes none. Give another address.", "sent 5 USDC on Optimism"], ["transfer"]]);
  assert.equal(optimism.ledger.has(optimism.to, optimism.coin), usdc("5"));
});

test("dust stays, and an empty wallet has nothing to say", async () => {
  const { ledger, wallet, look } = on(10);
  assert.deepEqual(linesOf(await look()), []);
  ledger.uniswap(1.25).give(wallet, 5n, COIN[10].address).give(wallet, 10n ** 12n, SAVINGS[10].address).give(wallet, 10n ** 10n);
  assert.deepEqual(linesOf(await look()), []);
});
