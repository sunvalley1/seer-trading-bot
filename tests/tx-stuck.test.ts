/** What sending does when a transaction is not mined soon: it asks the chain, helps itself, and never makes a second trade of one. */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOUR, sleeper, waiter } from "./asleep.js";
import { Down, node, NodeError, Revert } from "./fake-node.js";
import { FakeChain, type FakeTx } from "./fake-mempool.js";
import { createWalletClient, custom, encodeFunctionData, http, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getPublicClient } from "../src/clients.js";
import { CHAINS, PRIVATE_BROADCAST_RPC, PUBLIC_RPC } from "../src/config.js";
import { DEXES, univ3RouterAbi } from "../src/dex.js";
import { openSteps, readRun, Stopped } from "../src/steps.js";
import { PATIENCE, PATIENCE_IN_A_WALLET, sendAndWait, sendTogether, type ContractCall } from "../src/tx.js";

for (const name of Object.keys(process.env)) if (name.startsWith("RPC_URL")) delete process.env[name];
const abi = parseAbi(["function splitPosition(uint256 amount)", "function poke(uint256 amount)", "function approve(address, uint256) returns (bool)"]);
const THING: Address = "0x00000000000000000000000000000000000c0de5";
const TOKEN: Address = "0x00000000000000000000000000000000000c0de6";
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
const split: ContractCall = { address: THING, abi, functionName: "splitPosition", args: [5n] };

let chain: FakeChain;
let coins: bigint;
beforeEach(() => {
  node.reset();
  chain = new FakeChain().serve();
  coins = 10n ** 18n;
  Object.assign(node.methods, {
    eth_chainId: ({ host }: { host: string }) => hex([1, 10, 100, 8453].find((c) => Object.values(PUBLIC_RPC[c as 1]).flat().some((u) => u.includes(host))) ?? 10),
    eth_maxPriorityFeePerGas: () => hex(1_000_000),
    eth_gasPrice: () => hex(chain.base + 1_000_000n),
    eth_getBalance: () => hex(coins),
    eth_estimateGas: ({ params: [tx] }: { params: any[] }) => (node.call(tx), hex(1_000_000)),
  });
  node.contract(THING, abi, { splitPosition: () => [], poke: () => [] });
  node.contract(TOKEN, abi, { approve: () => true });
  // the same steps as in real life, a hundred times as fast
  for (const c of [1, 10, 100, 8453] as const) Object.assign(PATIENCE[c], { poll: 0.1, soon: 0.4, end: 4 });
  Object.assign(PATIENCE_IN_A_WALLET, { poll: 0.1, soon: 0.4, end: 4 });
});

const wallet = (c: 1 | 10 | 100 = 10) => createWalletClient({ account: privateKeyToAccount(generatePrivateKey()), chain: CHAINS[c], transport: http("https://unused.example/") });
const send = (log: string[] = [], call = split, c: 1 | 10 | 100 = 10, w = wallet(c)) => sendAndWait(w, getPublicClient(c) as PublicClient, c, call, "mint", (l) => log.push(l));
const hosts = (urls: readonly string[]) => urls.map((u) => new URL(u).host).sort();
/** A log that lets something happen as soon as it says this: how long a busy PC needs until then is nobody's guess. */
function logUntil(says: RegExp, then: () => void): string[] {
  const log: string[] = [];
  log.push = (...lines) => (lines.some((l) => says.test(l)) && then(), Array.prototype.push.apply(log, lines));
  return log;
}
/** Every test writes its steps into a file of its own, as a command that the queue has started. */
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-steps-"));
let file = "", nth = 0;
const steps = () => readRun(file)!.steps;
test.after(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  file = path.join(dir, ++nth + ".jsonl");
  writeFileSync(file, "");
  process.env.SEER_STEPS = file;
  openSteps("trade");
});
/** All versions that were signed are the same call under the same number. */
function oneTrade(txs: FakeTx[] = chain.txs): void {
  assert.equal(new Set(txs.map((t) => t.nonce)).size, 1, "one number");
  assert.equal(new Set(txs.map((t) => t.to + t.input)).size, 1, "one call");
}

test("one that the network has lost is handed to every endpoint again: the same transaction, not a new one", async () => {
  chain.fate = () => "lose";
  // the second time an endpoint is given it, it arrives
  const first = chain.send.bind(chain);
  chain.send = async (a) => {
    const had = chain.offers.filter((o) => o.host === a.host).length;
    const hash = await first(a);
    if (had && chain.txs[0].block === undefined) chain.mine(chain.txs[0]);
    return hash;
  };
  const log: string[] = [];
  const r = await send(log);
  assert.equal(chain.txs.length, 1, "signed once");
  assert.equal(r.hash, chain.txs[0].hash);
  assert.deepEqual([...new Set(chain.offers.map((o) => o.host))].sort(), hosts(PUBLIC_RPC[10].read));
  assert.match(log.join("\n"), /"mint" is not confirmed after \d+ seconds: no endpoint knows it, and it can still happen\. Handed to every endpoint again \(\d of 4 took it\)\./);
});

test("one that does not move is sent again under the same number with a higher fee, and the one that is mined is the one that counts", async () => {
  chain.fate = (_tx, nth) => (nth === 1 ? "keep" : "mine");
  const log: string[] = [];
  const r = await send(log);
  assert.equal(chain.txs.length, 2);
  oneTrade();
  const [old, higher] = chain.txs;
  assert.ok(higher.maxFeePerGas * 10n >= old.maxFeePerGas * 11n && higher.maxPriorityFeePerGas * 10n >= old.maxPriorityFeePerGas * 11n, "a tenth more in both, or the nodes refuse it");
  assert.equal(r.hash, higher.hash);
  assert.equal(r.receipt.transactionHash, higher.hash);
  assert.match(log.join("\n"), /the network has it and has not taken it yet\. Handed to every endpoint again/);
  assert.match(log.join("\n"), new RegExp("Sent again under the same number, so only one of the two can happen, with a higher network fee: at most [\\d.]+ gwei \\(\\d of 4 endpoints took it\\)\\. " + higher.hash));
  assert.match(log.at(-1)!, new RegExp("tx mint +" + higher.hash));
});

test("when the old one is mined after all, that is the one that counts, and nothing more is sent", async () => {
  chain.fate = (tx, nth) => {
    if (nth === 2) setTimeout(() => ((chain.txs[0].hosts = new Set(["a miner"])), chain.mine(chain.txs[0])), 200); // its miner had it already
    return "keep";
  };
  const r = await send();
  assert.equal(chain.txs.length, 2);
  assert.equal(r.hash, chain.txs[0].hash);
  assert.equal(chain.mined().length, 1);
});

test("a base fee above what it offers is no reason to wait: it offers more at the first look", async () => {
  chain.fate = (tx) => (tx.maxFeePerGas < chain.base + tx.maxPriorityFeePerGas ? "keep" : "mine");
  const real = node.methods.eth_sendRawTransaction;
  node.methods.eth_sendRawTransaction = (a) => ((chain.base = 4_000_000_000n), real(a)); // fourfold, between the estimate and the block
  const log: string[] = [];
  const r = await send(log, split, 100);
  assert.equal(chain.txs.length, 2);
  oneTrade();
  assert.ok(chain.txs[1].maxFeePerGas >= 2n * 4_000_000_000n, "twice the new base fee, so it is not outrun again");
  assert.equal(r.hash, chain.txs[1].hash);
  assert.doesNotMatch(log.join("\n"), /Handed to every endpoint/);
});

test("the fee has an upper limit: four times the first offer or some cents, and never more than the wallet has", async () => {
  chain.fate = () => "keep";
  chain.base = 1_000_000_000n;
  const real = node.methods.eth_sendRawTransaction;
  node.methods.eth_sendRawTransaction = (a) => ((chain.base = 900_000_000_000n), real(a));
  const log: string[] = [];
  await assert.rejects(send(log), /not confirmed after/);
  const first = chain.txs[0].maxFeePerGas;
  assert.ok(chain.txs.every((t) => t.maxFeePerGas <= first * 4n), "0.00003 ETH for 1.4M gas is less than that here");
  assert.equal(chain.txs.at(-1)!.maxFeePerGas, first * 4n);
  assert.match(log.join("\n"), /The network fee has risen to 900 gwei, and it offers [\d.]+ gwei, the most that this step may cost or that the wallet can pay\./);
  // where gas costs next to nothing, some cents' worth is allowed
  chain = new FakeChain().serve();
  chain.fate = () => "keep";
  chain.base = 1_000n;
  node.methods.eth_maxPriorityFeePerGas = () => hex(1_000);
  const cheap = node.methods.eth_sendRawTransaction;
  node.methods.eth_sendRawTransaction = (a) => ((chain.base = 1_000_000n), cheap(a)); // a thousandfold, and still a hundredth of a cent
  await assert.rejects(send(), /not confirmed after/);
  assert.ok(chain.txs[1].maxFeePerGas > chain.txs[0].maxFeePerGas * 100n);
  // and with less in the wallet, not more than it can pay
  chain = new FakeChain().serve();
  chain.fate = () => "keep";
  const poor = node.methods.eth_sendRawTransaction;
  node.methods.eth_maxPriorityFeePerGas = () => hex(1_000_000);
  coins = 2_000_000_000n * 1_400_000n; // a little more than the first offer costs at most
  node.methods.eth_sendRawTransaction = (a) => ((chain.base = 9_000_000_000n), poor(a));
  await assert.rejects(send(), /not confirmed after/);
  assert.ok(chain.txs.every((t) => t.maxFeePerGas * 1_400_000n <= coins));
});

test("the network fee rises many times over in the middle of a trade: the next step waits until it has fallen, and is not sent at any price", { timeout: 120_000 }, async (t) => {
  const pass = waiter(t), w = wallet(), log: string[] = [], tip = node.methods.eth_maxPriorityFeePerGas;
  chain.base = 1_000_000_000n;
  await send([], split, 10, w);
  const first = chain.txs[0].maxFeePerGas;
  chain.base = 50_000_000_000n;
  let asked = 0;
  node.methods.eth_maxPriorityFeePerGas = (a) => {
    if (++asked === 2) chain.base = 2_000_000_000n;
    return tip(a);
  };
  assert.equal((await send(log, split, 10, w)).receipt.status, "success");
  assert.match(log[0], /^ {2}the network fee is now 49 times what it was at the beginning, so "mint" waits until it falls, for 15 minutes at most$/);
  assert.ok(chain.txs.length === 2 && chain.txs[1].maxFeePerGas <= first * 4n, "sent once, for a price like that of the first");
  // it stays that high, for one step as for several that would go out together
  chain.base = 50_000_000_000n;
  node.methods.eth_maxPriorityFeePerGas = (a) => (pass(300_000), tip(a));
  const no = /^Error: "(mint|approve 1)" was not sent, because the network fee is now \d\d times what it was at the beginning, and it has not fallen for 15 minutes\.$/;
  await assert.rejects(send([], split, 10, w), no);
  await assert.rejects(sendTogether(w, getPublicClient(10) as PublicClient, 10, approvals(3)), no);
  assert.deepEqual([chain.txs.length, steps().length], [2, 2], "and nothing of it is written down");
  // at the beginning it is what it is: whoever begins has weighed it
  assert.equal((await send([], split, 10)).receipt.status, "success");
});

test("how far a step in the middle of a trade is raised goes by what the first one offered, not by what it had to offer itself", async () => {
  const w = wallet(), log: string[] = [];
  chain.base = 1_000_000_000n;
  await send([], split, 10, w);
  const first = chain.txs[0].maxFeePerGas;
  // it offers three and a half times as much from the beginning, and then gas gets dearer still
  chain.base = 3_500_000_000n;
  chain.fate = () => "keep";
  const real = node.methods.eth_sendRawTransaction;
  node.methods.eth_sendRawTransaction = (a) => ((chain.base = 900_000_000_000n), real(a));
  await assert.rejects(send(log, split, 10, w), /not confirmed after/);
  const offers = chain.txs.map((t) => Number(t.maxFeePerGas) / Number(first));
  assert.ok(offers[1] > 3.4 && offers[2] === 4 && offers.length === 3, offers.join(" "));
  assert.match(log.join("\n"), /The network fee has risen to 900 gwei, and it offers 4.8 gwei, the most that this step may cost/);
});

test("what an endpoint suggests as a tip is the word of a stranger: a step never pays more than some cents for it, or than goes with the base fee", async () => {
  node.contract(TOKEN, abi, { approve: () => true });
  const gwei = 1_000_000_000n;
  node.methods.eth_maxPriorityFeePerGas = () => hex(400n * gwei); // four hundred thousand times what it is
  chain.base = gwei / 1000n;
  await send();
  const gas = BigInt(1_000_000 + 300_000 + 100_000); // the fake node's estimate, and what a step gets on top of one
  assert.ok(chain.txs[0].maxPriorityFeePerGas * gas <= 30_000_000_000_000n, "of a coin of the network it is " + Number(chain.txs[0].maxPriorityFeePerGas * gas) / 1e18);
  assert.ok(chain.txs[0].maxFeePerGas > chain.base + chain.txs[0].maxPriorityFeePerGas, "and it can still pay the base fee");
  // the others of several that go out together as well
  await sendTogether(wallet(), getPublicClient(10) as PublicClient, 10, [1n, 2n, 3n].map((n) => ({ address: TOKEN, abi, functionName: "approve", args: [THING, n] as const, label: "approve " + n, gas: 50_000n })));
  assert.ok(chain.txs.slice(1).every((t) => t.maxPriorityFeePerGas * 105_000n <= 30_000_000_000_000n), chain.txs.map((t) => t.maxPriorityFeePerGas).join(" "));
  // where the base fee is high a tip of that size is nothing unusual
  chain.txs = [];
  chain.base = (15n * gwei) / 100n;
  node.methods.eth_maxPriorityFeePerGas = () => hex(gwei / 10n);
  await send();
  assert.equal(chain.txs[0].maxPriorityFeePerGas, gwei / 10n);
  // but how high that is says the same endpoint: whoever lies about both does not get what is in the wallet
  chain.txs = [];
  chain.base = 10_000n * gwei;
  coins = 20n * 10n ** 18n;
  node.methods.eth_maxPriorityFeePerGas = () => hex(8_000n * gwei);
  for (const c of [100, 10] as const) await send([], split, c);
  const tips = chain.txs.map((t) => Number(t.maxPriorityFeePerGas * gas) / 1e18);
  assert.ok(tips[0] <= 0.5 && tips[1] <= 0.0002, "of the network's coin they are " + tips.join(" and "));
});

test("after a few tries it gives up: one number, at most five versions, and a sentence that says what may still happen", async () => {
  chain.fate = () => "keep";
  PATIENCE[10].end = 15; // a busy PC looks less often than it should, and needs that long for all five
  const w = wallet();
  const e = await send([], split, 10, w).then(() => assert.fail(), (e: Error) => e);
  assert.ok(e instanceof Stopped);
  assert.match(e.message, /^"mint" was sent \(0x[0-9a-f]{64}\) and is not confirmed after \d+ seconds: the network has it and has not taken it yet\. Do not send this trade again\. To take back what waits: npm run unstick -- --chain 10 --expect-account 0x[0-9a-fA-F]{40} --dry-run$/);
  assert.equal(chain.txs.length, 5);
  oneTrade();
  assert.equal(chain.waiting(w.account.address).length, 1, "each took the place of the one before");
});

test("another transaction with its number means that it never happened, and it is not sent again", async () => {
  chain.fate = (tx, nth) => {
    if (nth === 1) setTimeout(() => chain.mine(chain.other(tx.from, tx.nonce)), 100);
    return "keep";
  };
  await assert.rejects(send(), /"mint" never happened: another transaction of this wallet has used up its number \(0x[0-9a-f]{64}\)\./);
  assert.equal(chain.txs.filter((t) => t.to === THING).length, 1);
});

test("one that is mined and not shown is waited for, without sending anything", async () => {
  chain.hidden = true;
  const log = logUntil(/is not confirmed after/, () => (chain.hidden = false));
  const r = await send(log);
  assert.equal(r.receipt.status, "success");
  assert.equal(chain.txs.length, 1);
  assert.equal(chain.offers.length, PUBLIC_RPC[10].read.length, "given to each endpoint once");
  assert.match(log.join("\n"), /"mint" is not confirmed after \d+ seconds: it is mined, but no endpoint shows yet what it did\.$/m);
  chain = new FakeChain().serve();
  chain.hidden = true;
  await assert.rejects(send(), /: it is mined, but no endpoint shows yet what it did\. Look at what the wallet holds before you go on\.$/);
});

test("a receipt that only an endpoint for old logs has is found", async () => {
  const others = hosts(PUBLIC_RPC[10].logs).filter((h) => !hosts(PUBLIC_RPC[10].read).includes(h));
  assert.ok(others.length);
  const real = node.methods.eth_getTransactionReceipt;
  node.methods.eth_getTransactionReceipt = (a) => (a.host === others[0] ? real(a) : null);
  assert.equal((await send()).receipt.status, "success");
});

test("on Ethereum it goes to the private endpoints again, a swap to nobody else", async () => {
  const secret = hosts(PRIVATE_BROADCAST_RPC[1]!);
  chain.fate = (_tx, nth) => (nth === 1 ? "keep" : "mine");
  // public endpoints do not see what the private ones have
  const real = node.methods.eth_getTransactionByHash;
  node.methods.eth_getTransactionByHash = async (a) => ((await real(a)) as { blockNumber: unknown } | null)?.blockNumber ? real(a) : null;
  const router = parseAbi(["function multicall(uint256 deadline, bytes[] data) returns (bytes[])"]);
  node.contract(DEXES[1].router, router, { multicall: () => [] });
  const w = wallet(1);
  const swap: ContractCall = { address: DEXES[1].router, abi: univ3RouterAbi, functionName: "exactInputSingle", args: [{ tokenIn: TOKEN, tokenOut: THING, fee: 100, recipient: w.account.address, amountIn: 10n, amountOutMinimum: 1n, sqrtPriceLimitX96: 5n }] };
  const log: string[] = [];
  await send(log, swap, 1, w);
  assert.equal(chain.txs.length, 2);
  oneTrade(); // the deadline too: a new one would be another trade
  assert.deepEqual([...new Set(chain.offers.map((o) => o.host))].sort(), secret, "a swap that everybody sees can be traded against");
  assert.match(log.join("\n"), /the private endpoints that have it do not say how it stands, and it can still happen/);
  // nobody can gain by an approval or a split, so after a while everybody may have it
  for (const call of [{ address: TOKEN, abi, functionName: "approve", args: [THING, 5n] }, split]) {
    chain.txs = [];
    chain.offers = [];
    await send([], call, 1, wallet(1));
    assert.ok(chain.offers.some((o) => !secret.includes(o.host)), call.functionName);
  }
  // of a call that is unknown here nobody can say that
  chain.txs = [];
  chain.offers = [];
  await send([], { ...split, functionName: "poke" }, 1, wallet(1));
  assert.deepEqual([...new Set(chain.offers.map((o) => o.host))].sort(), secret);
});

test("on Ethereum one that would fail by now is left alone: the private endpoints do not take it, and it costs nothing", async () => {
  chain.fate = () => ((node.contract(THING, abi, { splitPosition: () => { throw new Revert("price moved"); } })), "keep"); // prettier-ignore
  const log: string[] = [];
  await assert.rejects(send(log, split, 1), /is not confirmed after/);
  assert.equal(chain.txs.length, 1);
  assert.match(log.join("\n"), /It would fail now, and such a transaction is not taken there\./);
});

test("endpoints that are all too busy are asked again, with the same number; any other no is final", async () => {
  let busy = 5;
  const real = node.methods.eth_sendRawTransaction;
  node.methods.eth_sendRawTransaction = (a) => {
    if (busy-- > 0) throw new NodeError(-32005, "rate limit exceeded", 429);
    return real(a);
  };
  assert.equal((await send()).receipt.status, "success");
  oneTrade();
  let asked = 0;
  node.methods.eth_sendRawTransaction = () => { asked++; throw new NodeError(-32000, "insufficient funds"); }; // prettier-ignore
  await assert.rejects(send(), /no endpoint accepted the transaction: .*insufficient funds.* So "mint" was not sent\.$/);
  assert.equal(asked, PUBLIC_RPC[10].read.length);
});

/** What fetch() throws when no connection could be made at all. */
const unreachable = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });

test("an endpoint that is gone for good does not turn the plain no of the others into a perhaps; one that said nothing does", async () => {
  const [gone, ...others] = hosts(PUBLIC_RPC[10].read);
  const no = () => { throw new NodeError(-32000, "insufficient funds for gas * price + value"); };
  node.methods.eth_sendRawTransaction = ({ host }) => { if (host === gone) throw unreachable(); return no(); };
  await assert.rejects(send(), (e: Error) => e instanceof Stopped && e.message.startsWith("no endpoint accepted the transaction: ") && e.message.includes(gone + " (") && e.message.endsWith("So \"mint\" was not sent."));
  assert.deepEqual(steps().map((s) => s.is), ["not sent"]);
  // the connection broke while it was being asked, so it may have it
  node.methods.eth_sendRawTransaction = ({ host }) => { if (host === others[0]) throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) }); return no(); };
  await assert.rejects(send(), /not confirmed after \d+ seconds: no endpoint knows it, and it can still happen/);
  assert.deepEqual(steps().map((s) => s.is), ["not sent", undefined]);
});

test("this PC loses its connection right before a transaction: in the middle of a trade it waits and goes on, at the beginning nothing was sent", { timeout: 300_000 }, async () => {
  const w = wallet(), real = node.methods.eth_sendRawTransaction;
  let cut = 0;
  const cutFor = (offers: number) => ((cut = offers), (node.methods.eth_sendRawTransaction = (a) => { if (cut-- > 0) throw unreachable(); return real(a); }));
  await send([], split, 10, w);
  cutFor(4 * 2); // each of the four is tried twice, and then the line is back
  const log: string[] = [];
  const r = await send(log, split, 10, w);
  assert.deepEqual([chain.txs.length, r.hash], [2, chain.txs[1].hash]);
  assert.match(log[0], /no endpoint can be reached just now, so "mint" waits/);
  assert.deepEqual(steps().map((s) => s.is), ["done", "done"]);
  cutFor(1000);
  await assert.rejects(send([], split, 10), /^Error: no endpoint accepted the transaction: .+ So "mint" was not sent\.$/);
  assert.equal(steps()[2].is, "not sent");
});

test("the first endpoint says that a step has failed, and no other does: it went through, and the trade goes on", async () => {
  const ask = node.methods.eth_getTransactionReceipt, first = new URL(PUBLIC_RPC[10].read[0]).host;
  node.methods.eth_getTransactionReceipt = (a) => {
    const r = ask(a) as object | null;
    return r && a.host === first ? { ...r, status: "0x0", logs: [] } : r;
  };
  assert.equal((await send()).receipt.status, "success");
  assert.deepEqual(steps().map((s) => s.is), ["done"], "a failed one has spent nothing, and would not count for the limit of the day");
});

test("the first endpoint alone says that the last step of a trade went through: until another one shows it, too, nobody is told that it has", async () => {
  const ask = node.methods.eth_getTransactionReceipt, first = new URL(PUBLIC_RPC[10].read[0]).host;
  const end = (log: string[] = []) => sendAndWait(wallet(), getPublicClient(10) as PublicClient, 10, split, "mint", (l) => log.push(l), true), now = () => steps().at(-1)!.is;
  node.methods.eth_getTransactionReceipt = (a) => {
    const r = ask(a) as object | null;
    return a.host === first ? { ...(r ?? { transactionHash: a.params[0], blockNumber: hex(chain.block), gasUsed: hex(900_000), effectiveGasPrice: hex(1_001_000_000), type: "0x2" }), status: "0x1", logs: [] } : r;
  };
  chain.fate = () => "keep";
  await assert.rejects(end(), /^Error: "mint" was sent \(0x[0-9a-f]{64}\) and is not confirmed after \d+ seconds: the network has it and has not taken it yet\. Do not send this trade again\./);
  assert.equal(now(), undefined, "it may still happen, so it stays open");
  chain.fate = () => "revert";
  await assert.rejects(end(), /^Error: Transaction 0x[0-9a-f]{64} reverted\.$/);
  assert.equal(now(), "failed");
  // the others are only a block behind it
  const count = node.methods.eth_getTransactionCount;
  let behind = true;
  chain.fate = () => (setTimeout(() => (behind = false), 1_000), "mine");
  node.methods.eth_getTransactionReceipt = (a) => (a.host === first || !behind ? ask(a) : null);
  node.methods.eth_getTransactionCount = (a) => count(a.host === first || !behind || a.params[1] !== "latest" ? a : { ...a, params: [a.params[0], hex(chain.block - 1)] });
  assert.deepEqual([(await end()).receipt.status, now(), behind], ["success", "done", false]);
  // and when nobody else answers, its word is all there is to go by
  chain.fate = () => "mine";
  node.methods.eth_getTransactionReceipt = (a) => { if (a.host !== first) throw new Down(); return ask(a); }; // prettier-ignore
  assert.deepEqual([(await end()).receipt.status, now()], ["success", "done"]);
});

test("one that failed on the chain says so in a sentence", async () => {
  chain.fate = () => "revert";
  await assert.rejects(send(), (e: Error) => e instanceof Stopped && /^Transaction 0x[0-9a-f]{64} reverted\.$/.test(e.message));
});

test("an outage in the middle of a trade is waited out, at its beginning it is not", async () => {
  const w = wallet();
  const estimate = node.methods.eth_estimateGas;
  const down = () => { throw new Down(503); }; // prettier-ignore
  node.methods.eth_estimateGas = down;
  await assert.rejects(send([], split, 10, w), /"mint" was not sent, because no endpoint answers/);
  node.methods.eth_estimateGas = estimate;
  await send([], split, 10, w);
  node.methods.eth_estimateGas = down;
  const log = logUntil(/no endpoint answers just now/, () => setTimeout(() => (node.methods.eth_estimateGas = estimate), 6_000));
  assert.equal((await send(log, split, 10, w)).receipt.status, "success");
  assert.match(log[0], /no endpoint answers just now, so "mint" waits/);
});

test("the PC sleeps for an hour, and its network is back some seconds after it wakes: at every question of a trade the trade goes on", { timeout: 300_000 }, async (t) => {
  const sleep = sleeper(t), w = wallet();
  /** The question that is open when it falls asleep gets no answer, and neither do those of the first seconds after that. */
  const asleepAt = (method: string, how: () => never) => {
    const real = node.methods[method];
    let since: number | undefined;
    node.methods[method] = (a) => {
      if (since === undefined) (since = process.uptime()), sleep(HOUR);
      if (process.uptime() - since < 6) how();
      node.methods[method] = real;
      return real(a);
    };
  };
  const down = () => { throw new Down(503); }; // prettier-ignore
  asleepAt("eth_getTransactionCount", down);
  assert.equal((await send([], split, 10, w)).receipt.status, "success", "its first step, while it asks which number is free");
  for (const [method, how] of [["eth_estimateGas", down], ["eth_sendRawTransaction", () => { throw unreachable(); }]] as const) { // prettier-ignore
    asleepAt(method, how);
    assert.equal((await send([], split, 10, w)).receipt.status, "success", method);
  }
  // sent, and not in a block yet
  Object.assign(PATIENCE[10], { end: 12 });
  chain.fate = () => "keep";
  const receipts = node.methods.eth_getTransactionReceipt;
  node.methods.eth_getTransactionReceipt = (a) => (sleep(HOUR), (node.methods.eth_getTransactionReceipt = receipts), setTimeout(() => chain.mine(chain.txs.at(-1)!), 3_000), receipts(a));
  assert.equal((await send([], split, 10, w)).hash, chain.txs.at(-1)!.hash);
  oneTrade(chain.txs.slice(3));
  assert.deepEqual(steps().map((s) => s.is), ["done", "done", "done", "done"]);
});

test("a swap that the PC slept over gets a new time: one whose time is over would only cost its fee, and the trade would stay half done", { timeout: 300_000 }, async (t) => {
  const sleep = sleeper(t), w = wallet(), router = parseAbi(["function multicall(uint256 deadline, bytes[] data) returns (bytes[])"]);
  const until = (x: FakeTx) => Number(BigInt("0x" + x.input.slice(10, 74)));
  chain.fate = (x) => (x.to.toLowerCase() === DEXES[10].router.toLowerCase() && until(x) < Date.now() / 1000 ? "revert" : "mine");
  node.contract(DEXES[10].router, router, { multicall: () => [] });
  const swap: ContractCall = { address: DEXES[10].router, abi: univ3RouterAbi, functionName: "exactInputSingle", args: [{ tokenIn: TOKEN, tokenOut: THING, fee: 100, recipient: w.account.address, amountIn: 10n, amountOutMinimum: 1n, sqrtPriceLimitX96: 5n }] };
  await send([], split, 10, w);
  // it falls asleep over a question, and the network is not there yet when it wakes
  for (const method of ["eth_estimateGas", "eth_getTransactionCount", "eth_sendRawTransaction"]) {
    const real = node.methods[method];
    let since: number | undefined;
    node.methods[method] = (a) => {
      if (since === undefined) (since = process.uptime()), sleep(HOUR);
      if (process.uptime() - since < 4) throw unreachable();
      node.methods[method] = real;
      return real(a);
    };
    assert.equal((await send([], swap, 10, w)).receipt.status, "success", method);
  }
  assert.deepEqual([chain.mined().length, chain.txs.length], [4, 4], "each went through once, and nobody had the one whose time was over");
});

test("a no from an endpoint that was a block late is asked again, also when this PC came to a stand before it could read it", async (t) => {
  const sleep = sleeper(t), w = wallet();
  await send([], split, 10, w);
  let late = 1;
  node.contract(THING, abi, { splitPosition: () => { if (late-- > 0) { sleep(60_000); throw new Revert("not approved"); } return []; } }); // prettier-ignore
  assert.equal((await send([], split, 10, w)).receipt.status, "success");
});

// ---- a browser wallet: only the person can do something about it

function browser(sends: (tx: any) => Hex | Promise<Hex>, account = THING) {
  return createWalletClient({ account, chain: CHAINS[10], transport: custom({ request: async ({ method, params }: { method: string; params?: any }) => (method === "eth_chainId" ? hex(10) : method === "eth_sendTransaction" ? sends(params[0]) : undefined) }) });
}
const approve: ContractCall = { address: TOKEN, abi, functionName: "approve", args: [THING, 5n] };
const viaBrowser = (w: ReturnType<typeof browser>, log: string[] = []) => sendAndWait(w, getPublicClient(10) as PublicClient, 10, approve, "approve sDAI", (l) => log.push(l));
/** The wallet's own transaction, waiting. */
function byWallet(nonce: number, input = encodeFunctionData({ abi, functionName: "approve", args: [THING, 5n] })): FakeTx {
  return chain.other(THING, nonce, TOKEN, input);
}

test("sped up in the wallet it has another hash, and it is still the same step; the person is told how", async () => {
  let old: FakeTx;
  const w = browser(() => (old = byWallet(7)).hash), log = logUntil(/is not confirmed after/, () => {
    old.hosts.clear(); // the wallet has put another in its place, with a higher fee: nobody knows the first hash any more
    const faster = { ...byWallet(7), hash: ("0x" + "fa".repeat(32)) as Hex };
    chain.txs[chain.txs.length - 1] = faster;
    chain.mine(faster);
  });
  const r = await viaBrowser(w, log);
  assert.equal(r.hash, "0x" + "fa".repeat(32));
  assert.match(log.join("\n"), /"approve sDAI" is not confirmed after \d+ seconds: the network has it and has not taken it yet\. Your wallet lists it under Activity\. "Speed up" there offers a higher network fee: that is safe, because only one of the two can happen\. "Cancel" takes it back, and then the trade stops here\./);
  assert.deepEqual(chain.offers, [], "this bot sends nothing itself");
});

test("cancelled in the wallet it never happened, and the trade stops", async () => {
  const w = browser(() => {
    const old = byWallet(7);
    setTimeout(() => chain.mine(chain.other(THING, 7, THING, "0x")), 700);
    return old.hash;
  });
  await assert.rejects(viaBrowser(w), /"approve sDAI" never happened: it was cancelled in the wallet, or another transaction took its place \(0x[0-9a-f]{64}\)\./);
});

test("the number that the wallet gave it is on the disk as soon as an endpoint shows it: whoever cancels it with the program gone is understood by that", async () => {
  let known: number | undefined;
  const w = browser(() => (chain.mine(byWallet(7, "0x")), byWallet(8).hash)), log = logUntil(/is not confirmed after/, () => (known = steps()[0].nonce));
  await assert.rejects(viaBrowser(w, log), /is not confirmed after/);
  assert.deepEqual([known, steps()[0].next], [8, 7]);
});

test("a no in the wallet is a no, and a wallet that says nothing clear is not taken for one", async () => {
  assert.equal(process.env.SEER_STEPS, undefined, "it is this command's own");
  await assert.rejects(viaBrowser(browser(() => { throw Object.assign(new Error("MetaMask Tx Signature: User denied transaction signature."), { code: 4001 }); })), /^Error: You said no to "approve sDAI" in your wallet, so it was not sent\.$/); // prettier-ignore
  await assert.rejects(viaBrowser(browser(() => { throw new Error("rejected in the wallet"); })), /You said no to "approve sDAI"/); // prettier-ignore
  await assert.rejects(viaBrowser(browser(() => { throw new Error("the signer page was restarted; \"approve sDAI\" was lost."); })), /Your wallet did not say whether it has sent "approve sDAI": the signer page was restarted; "approve sDAI" was lost\. Look there under Activity before you go on\.$/); // prettier-ignore
  assert.deepEqual(steps().map((s) => s.is), ["declined", "declined", undefined], "the third may still happen");
  assert.deepEqual(steps().map((s) => s.next), [7, 7, 7]);
});

test("a wallet is not asked while nobody says which number is free: without that a transaction whose answer got lost could never be found", async () => {
  const down = () => { throw new Down(503); }, count = node.methods.eth_getTransactionCount; // prettier-ignore
  let asked = 0;
  const w = browser(() => {
    const t = byWallet(7);
    chain.mine(t);
    return asked++, t.hash;
  }, "0x00000000000000000000000000000000000c0de7");
  node.methods.eth_getTransactionCount = down;
  await assert.rejects(viaBrowser(w), /^Error: "approve sDAI" was not sent, because no endpoint answers: no endpoint says how many transactions this wallet has sent$/);
  assert.deepEqual([asked, steps()], [0, []], "nothing was asked, so nothing is open");
  // in the middle of a trade it waits for that
  node.methods.eth_getTransactionCount = count;
  await viaBrowser(w);
  node.methods.eth_getTransactionCount = down;
  setTimeout(() => (node.methods.eth_getTransactionCount = count), 3_000);
  await viaBrowser(w);
  assert.deepEqual([asked, steps().map((s) => [s.is, s.next !== undefined])], [2, [["done", true], ["done", true]]]);
});

test("every version is written down before anybody has it, and what became of it afterwards", async () => {
  chain.fate = (tx, nth) => {
    assert.ok(steps().at(-1)!.hashes.includes(tx.hash), "it is on the disk when the first endpoint gets it");
    return nth === 1 ? "keep" : "mine";
  };
  const r = await send();
  const [s] = steps();
  assert.deepEqual([s.label, s.nonce, s.is, s.hashes.length, s.hashes.at(-1)], ["mint", 7, "done", 2, r.hash]);
  // what cannot be written down is not sent
  rmSync(file);
  const before = chain.offers.length;
  await assert.rejects(send(), /^Error: Nothing more is sent, because it could not be written down first: /);
  assert.equal(chain.offers.length, before);
});

const approvals = (n: number) => Array.from({ length: n }, (_, i) => ({ address: TOKEN, abi, functionName: "approve", args: [THING, BigInt(i + 1)] as const, label: "approve " + (i + 1), gas: 50_000n }));
const together = (n: number, log: string[] = []) => sendTogether(wallet(), getPublicClient(10) as PublicClient, 10, approvals(n), (l) => log.push(l));
const amountOf = (t: FakeTx) => Number(BigInt("0x" + t.input.slice(-64)));

test("of many approvals sent together one gets stuck: that one is helped along under its own number, and each happens once", async () => {
  chain.fate = (tx, nth) => (tx.nonce === 9 && nth <= 6 ? "keep" : "mine");
  // a node does not take a number into a block while the one before it waits
  const mine = chain.mine.bind(chain);
  chain.mine = (tx, status) => {
    if (tx.nonce > 9 && !chain.mined().some((t) => t.nonce === 9)) return;
    mine(tx, status);
    if (tx.nonce === 9) for (const t of chain.txs.filter((t) => t.nonce > 9 && t.block === undefined && t.hosts.size).sort((a, b) => a.nonce - b.nonce)) mine(t);
  };
  const log: string[] = [], done = await together(6, log);
  assert.deepEqual([done.length, done.every((r) => r.receipt.status === "success")], [6, true]);
  assert.deepEqual(chain.mined().map((t) => [t.nonce, amountOf(t)]).sort((a, b) => a[0] - b[0]), [1, 2, 3, 4, 5, 6].map((n) => [6 + n, n]));
  assert.ok(chain.txs.filter((t) => t.nonce === 9).length > 1 && new Set(chain.txs.filter((t) => t.nonce === 9).map(amountOf)).size === 1, "a higher fee, and still the same call");
  assert.match(log.join("\n"), /"approve 3" is not confirmed after .* Sent again under the same number/);
});

test("an outage after the first of several approvals is waited out, too: they stand between the two halves of a trade", async () => {
  const balance = node.methods.eth_getBalance;
  chain.fate = (_, nth) => {
    if (nth === 1) {
      node.methods.eth_getBalance = () => { throw new Down(503); }; // prettier-ignore
      setTimeout(() => (node.methods.eth_getBalance = balance), 6_000);
    }
    return "mine";
  };
  const log: string[] = [];
  assert.deepEqual([(await together(4, log)).length, chain.mined().map(amountOf).sort()], [4, [1, 2, 3, 4]]);
  assert.equal(log.filter((l) => /no endpoint answers just now, so "approve 2" waits/.test(l)).length, 1, log.join("\n"));
});

test("one of several approvals whose number something else has used is sent again under another number; one that fails on the chain stops the rest", async () => {
  let theirs: FakeTx | undefined;
  chain.fate = (tx) => {
    if (tx.nonce !== 8 || theirs) return "mine";
    theirs = chain.other(tx.from, 8);
    chain.mine(theirs);
    return "lose";
  };
  const done = await together(4);
  assert.equal(done.length, 4);
  assert.deepEqual(chain.mined().filter((t) => t !== theirs).map(amountOf).sort(), [1, 2, 3, 4], "none is left out, and none twice");

  chain.fate = (tx) => (amountOf(tx) === 3 ? "revert" : "mine");
  const before = steps().length;
  await assert.rejects(together(20), /^Error: Transaction 0x\w+ reverted\./);
  const now = steps().slice(before);
  assert.equal(now.length, 17, "the first by itself and sixteen together; the last three were never begun");
  assert.ok(now.every((s) => s.is), "of each one the end is written down: " + now.map((s) => s.is));
  assert.deepEqual(now.filter((s) => s.is === "failed").map((s) => s.label), ["approve 3"]);
});
