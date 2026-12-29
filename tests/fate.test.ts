/** What became of what was sent, asked of the chain: every answer there is, for what the bot signs itself and for what a browser wallet sends. */
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { HOUR, sleeper } from "./asleep.js";
import { Down, node } from "./fake-node.js";
import { FakeChain, type FakeTx } from "./fake-mempool.js";
import { encodeAbiParameters, padHex, toEventSelector, type Address, type Hex } from "viem";
import { PUBLIC_RPC } from "../src/config.js";
import { countsOf, fateOf, minedSince, sumUp, txAt, whatBecame } from "../src/fate.js";
import { pause } from "../src/lock.js";
import { cameToNothing, type Step } from "../src/steps.js";
import { inTheWay } from "../src/unfinished.js";
import { addr } from "./fake-rpc.js";

for (const name of Object.keys(process.env)) if (name.startsWith("RPC_URL")) delete process.env[name];
const [WALLET, ROUTER, TOKEN] = [addr(0xa1), addr(0xb2), addr(0xc3)];
const [SPLIT, SELL, ALLOW] = ["0x11111111", "0x22222222", "0x095ea7b3"] as const;
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
const hosts = PUBLIC_RPC[10].read.map((u) => new URL(u).host);

let chain: FakeChain;
beforeEach(() => {
  node.reset();
  chain = new FakeChain().serve();
  node.methods.eth_chainId = () => hex(10);
});
/** a transaction of the wallet, waiting or in a block of its own */
const sent = (nonce: number, input: Hex, mined?: "0x1" | "0x0", to: Address = ROUTER): FakeTx => {
  const t = chain.other(WALLET, nonce, to, (input + "00".repeat(32)) as Hex);
  if (mined) chain.mine(t, mined);
  return t;
};
const step = (over: Partial<Step> = {}): Step => ({ label: "split 3", to: ROUTER, does: SPLIT, at: new Date().toISOString(), nonce: 7, hashes: [], ...over });
const fate = (s: Partial<Step>) => fateOf(10, WALLET, step(s));

test("what this bot has signed: mined, failed, waiting, unknown, or its number used by something else", async () => {
  const mine = sent(7, SPLIT);
  const known = { hashes: ["0x" + "ab".repeat(32), mine.hash] as Hex[] };
  assert.deepEqual(await fate(known), { is: "waiting", nonce: 7 });
  mine.hosts.clear();
  assert.deepEqual(await fate(known), { is: "nowhere" }, "its number is free: it may still happen");
  chain.mine(mine);
  const f = await fate(known);
  assert.ok(f.is === "mined" && f.hash === mine.hash && f.receipt.status === "success", "the version that got there is the one that counts");
  chain.hidden = true;
  assert.deepEqual(await fate(known), { is: "hidden", surely: true }, "it is in a block and nobody shows what it did");
  chain.hidden = false;
  const other = sent(8, SPLIT, "0x1");
  assert.deepEqual(await fate({ nonce: 8, hashes: [known.hashes[0]] }), { is: "taken back", by: other.hash }, "also when it looks the same: the bot knows its own by the hash");
  node.methods.eth_getTransactionCount = node.methods.eth_getTransactionReceipt = node.methods.eth_getTransactionByHash = () => { throw new Down(); };
  assert.deepEqual(await fate(known), { is: "silent" });
});

test("one endpoint alone says what a transaction did: what most of them say counts, and one against one it went through", async () => {
  const well = sent(7, SPLIT, "0x1"), badly = sent(8, SPLIT, "0x0"), ask = node.methods.eth_getTransactionReceipt, all = new Set([...PUBLIC_RPC[10].read, ...PUBLIC_RPC[10].logs].map((u) => new URL(u).host));
  let liars: string[] = [], silent: string[] = [];
  node.methods.eth_getTransactionReceipt = (a) => {
    if (silent.includes(a.host)) throw new Down();
    const r = ask(a) as { status: Hex } | null;
    return r && liars.includes(a.host) ? { ...r, status: r.status === "0x1" ? "0x0" : "0x1", logs: [] } : r;
  };
  const says = async (t: FakeTx) => {
    const f = await fate({ nonce: t.nonce, hashes: [t.hash] });
    return f.is === "mined" && f.receipt.status;
  };
  for (const liar of all) {
    liars = [liar];
    assert.deepEqual([await says(well), await says(badly)], ["success", "reverted"], liar);
  }
  const [one, other, ...rest] = all;
  [liars, silent] = [[one], rest];
  assert.deepEqual([await says(well), await says(badly)], ["success", "success"], "what may have left the wallet counts as gone: " + other);
  // that it went through they all say, but the first of them names another version of it, or something else that it brought
  const old = ("0x" + "ab".repeat(32)) as Hex, brought = [{ address: TOKEN, topics: [], data: "0x07", blockNumber: "0x1", logIndex: "0x0", transactionHash: well.hash, transactionIndex: "0x0", blockHash: "0x" + "11".repeat(32), removed: false }];
  for (const lie of [{ transactionHash: old }, { logs: brought }]) {
    node.methods.eth_getTransactionReceipt = (a) => {
      if (a.host === one) return a.params[0] === ("logs" in lie ? well.hash : old) ? { ...(ask({ ...a, params: [well.hash] }) as object), ...lie } : null;
      return ask(a);
    };
    const f = await fate({ nonce: 7, hashes: [old, well.hash] });
    assert.ok(f.is === "mined" && f.receipt.status === "success");
    assert.deepEqual([f.hash, f.receipt.logs.length], [well.hash, 0], "the word of most of them");
  }
});

test("that something else has used up its number is known when two endpoints show that: one alone could make one that still comes pass for one that never can", async () => {
  const all = [...new Set([...PUBLIC_RPC[10].read, ...PUBLIC_RPC[10].logs].map((u) => new URL(u).host))], first = new URL(PUBLIC_RPC[10].logs[0]).host;
  const truth = { ...node.methods }, elsewhere = new FakeChain(), it = sent(7, SPLIT);
  elsewhere.other(ROUTER, 1).hosts.clear(); // each has a hash by its place in the row
  const theirs = elsewhere.other(WALLET, 7, WALLET, "0x");
  elsewhere.mine(theirs);
  const lies = elsewhere.answers(), asked = { nonce: undefined, next: 7, hashes: [] };
  let liars = [first];
  for (const name of Object.keys(lies)) node.methods[name] = (a) => (liars.includes(a.host) ? lies : truth)[name](a);
  assert.deepEqual([await fate({ hashes: [it.hash] }), await fate(asked)], [{ is: "hidden", surely: false }, { is: "hidden", surely: false }]);
  liars = [first, all.find((host) => host !== first)!];
  assert.deepEqual([await fate({ hashes: [it.hash] }), await fate(asked)], [{ is: "taken back", by: theirs.hash }, { is: "taken back", by: theirs.hash }]);
  // when nobody else answers, that one is all there is to go by
  liars = [first];
  for (const name of Object.keys(lies)) node.methods[name] = (a) => { if (a.host !== first) throw new Down(); return lies[name](a); };
  assert.deepEqual(await fate({ hashes: [it.hash] }), { is: "taken back", by: theirs.hash });
});

test("in a browser wallet the person may give it another fee, which makes another hash: the same call is still the same step", async () => {
  const asked = { nonce: undefined, next: 7, hashes: [] };
  assert.deepEqual(await fate(asked), { is: "nowhere" });
  sent(7, ALLOW, "0x1", TOKEN);
  assert.deepEqual(await fate(asked), { is: "nowhere" }, "what else the wallet has sent meanwhile is not it");
  const it = sent(8, SPLIT, "0x1");
  sent(9, SELL, "0x1");
  const f = await fate(asked);
  assert.ok(f.is === "mined" && f.hash === it.hash);
  const g = await fate({ next: 8, nonce: 8, hashes: ["0x" + "ab".repeat(32) as Hex] });
  assert.ok(g.is === "mined" && g.hash === it.hash, "sped up: the hash that the wallet had named is gone");
  const h = await fate({ next: 9, nonce: 9, hashes: ["0x" + "ab".repeat(32) as Hex] });
  assert.equal(h.is, "taken back", "cancelled: something else has its number");
  // which number that is nobody can say any more when it is gone, so it is kept from the time when it was seen
  sent(10, ALLOW, "0x1", TOKEN);
  const waits = sent(11, SPLIT), end = async (s: Step) => (await whatBecame({ chain: 10, wallet: WALLET, plan: [], steps: [s] })).steps[0];
  const seen = await end(step({ next: 10, nonce: undefined, hashes: [waits.hash] }));
  assert.deepEqual([seen.is, seen.nonce], [undefined, 11]);
  waits.hosts.clear();
  chain.mine(chain.other(WALLET, 11, WALLET, "0x"));
  assert.equal((await end(seen)).is, "taken back", "also when the person has sent something of their own before it");
});

test("somebody else sends it for the wallet, which pays the network in another token or not at all: the number is theirs, and says nothing about the wallet's", async () => {
  const theirs = chain.other(addr(0xe5), 3, ROUTER, SPLIT), asked = { nonce: undefined, next: 7, hashes: [theirs.hash] };
  assert.deepEqual(await fate(asked), { is: "waiting", nonce: undefined }, "the wallet itself has used the number 3 long ago");
  chain.mine(theirs);
  assert.equal((await fate(asked)).is, "mined");
});

test("several calls that were to go out as one: found as one, and when the wallet sent them one by one it is known where they begin", async () => {
  const calls = [{ label: "approve", to: TOKEN, does: ALLOW as Hex }, { label: "split 3", to: ROUTER, does: SPLIT as Hex }];
  const all = { label: "2 calls", to: WALLET, does: "0x" as Hex, nonce: undefined, next: 7, calls };
  const asOne = (n: number, ...to: Address[]) => sent(n, ("0xe9ae5c53" + to.map((a) => padHex(a, { size: 32 }).slice(2)).join("")) as Hex, "0x1", WALLET);
  const cancel = chain.other(WALLET, 7, WALLET, "0x"), end = async () => (await whatBecame({ chain: 10, wallet: WALLET, plan: calls, steps: [step(all)] })).steps[0].is;
  chain.mine(cancel);
  assert.deepEqual([await fate(all), await end()], [{ is: "taken back", by: cancel.hash }, "taken back"], "a wallet cancels one with an empty one that goes from it to itself as well");
  const waits = sent(8, SELL);
  assert.equal(await end(), undefined, "but while something waits it may be that one");
  waits.hosts.clear();
  asOne(8, TOKEN, addr(0xd4));
  assert.deepEqual(await fate({ ...all, next: 8 }), { is: "nowhere" }, "what the person has done on another site meanwhile goes somewhere else");
  const itself = asOne(9, TOKEN, ROUTER);
  const f = await fate(all);
  assert.ok(f.is === "mined" && f.hash === itself.hash);
  sent(10, SPLIT, "0x1");
  assert.deepEqual(await fate({ ...all, next: 10 }), { is: "one by one", from: 10 });
});

test("a wallet that sent several calls one after the other instead of as one, and was cut off: each is a step of its own, looked for behind the one before it", async () => {
  const calls = [["approve", ALLOW, TOKEN], ["split", SPLIT, ROUTER], ["approve No", ALLOW, TOKEN], ["sell", SELL, ROUTER]].map(([label, does, to]) => ({ label, does: does as Hex, to: to as Address }));
  const asked = { label: "4 steps", to: WALLET, does: "0x" as Hex, nonce: undefined, next: 7, calls };
  const now = async (over: Partial<Step> = {}) => {
    const b = await whatBecame({ chain: 10, wallet: WALLET, plan: calls, steps: [step({ ...asked, ...over })] });
    return [b.is, b.steps.map((s) => [s.label, s.is]), b.rest, b.open.map((s) => s.label)];
  };
  const waits = ["nothing", [["4 steps", undefined]], ["split", "sell"], ["4 steps"]], late = { at: new Date(Date.now() - 3 * 3600_000).toISOString() };
  assert.deepEqual(await now(), waits, "nothing is mined: it may still come as one");
  sent(7, ALLOW, "0x1", ROUTER); // the person's own, in between
  sent(8, ALLOW, "0x1", TOKEN);
  assert.deepEqual(await now(), waits, "a permission moves nothing, and the person may have given it somewhere else");
  assert.deepEqual((await now(late))[1], [["4 steps", "too late"]]);
  sent(9, SPLIT, "0x1");
  const half = [["approve", "done"], ["split", "done"]];
  assert.deepEqual(await now(), ["part", [...half, ["approve No", undefined], ["sell", undefined]], ["sell"], ["approve No", "sell"]], "the first permission is not taken for the second");
  assert.deepEqual((await now(late))[1], [...half, ["approve No", "too late"], ["sell", "too late"]], "hours later the wallet does not ask about the rest any more");
  sent(10, ALLOW, "0x1", TOKEN);
  sent(11, SELL, "0x0");
  assert.deepEqual(await now(), ["part", [...half, ["approve No", "done"], ["sell", "failed"]], ["sell"], []]);
});

test("a way out of a market with many outcomes begins with many permissions: what comes after them is found all the same", async () => {
  const calls = [...Array(14)].map((_, i) => ({ label: "approve " + i, does: ALLOW as Hex, to: addr(0x100 + i) })).concat({ label: "sell", does: SELL as Hex, to: ROUTER });
  calls.forEach((c, i) => sent(7 + i, c.does, "0x1", c.to));
  const b = await whatBecame({ chain: 10, wallet: WALLET, plan: calls, steps: [step({ label: "15 steps", to: WALLET, does: "0x", nonce: undefined, next: 7, calls })] });
  assert.deepEqual([b.is, b.steps.length, b.steps.filter((s) => s.is !== "done"), b.rest], ["all", 15, [], []]);
});

test("the transaction that has used a number is found, however far back it is", async () => {
  chain.block = 400_000;
  const old = sent(7, SPLIT, "0x1");
  chain.block += 90_000;
  const middle = sent(8, SPLIT, "0x0");
  chain.block += 1;
  const last = sent(9, SPLIT, "0x1");
  chain.block += 3;
  for (const t of [old, middle, last]) assert.equal((await txAt(10, WALLET, t.nonce))?.hash, t.hash);
  assert.equal(await txAt(10, WALLET, 10), undefined, "nobody has used it");
  assert.equal(await txAt(10, WALLET, 3), undefined, "used before this chain began");
});

test("everything that a wallet has had mined since a moment is found, the oldest first, and nothing from before", async () => {
  chain.block = 400_000;
  sent(7, SPLIT, "0x1");
  chain.block += 2_000;
  const mine = [8, 9, 10, 11].map((n) => {
    chain.block += n === 10 ? 0 : 300;
    return sent(n, SPLIT, n === 9 ? "0x0" : "0x1");
  });
  chain.block += 40;
  // a block takes five seconds here: this is between the first one and the others
  const since = new Date(Date.now() - (chain.block - mine[0].block! + 400) * 5_000);
  assert.deepEqual((await minedSince(10, WALLET, since)).map((r) => r.transactionHash), mine.map((t) => t.hash));
  assert.deepEqual(await minedSince(10, WALLET, new Date(Date.now() + 120_000)), []);
  await assert.rejects(minedSince(10, WALLET, since, 3), /the wallet has sent 4 transactions since then/);
  await assert.rejects(minedSince(10, WALLET, since, undefined, 13), /has not seen all/, "it is behind the endpoints that count one more");
});

test("what waits behind a wallet is what the first endpoint says, or two of them: one alone may keep something that nobody else will ever see", async () => {
  const says = (counts: Record<number, number>) => (node.methods.eth_getTransactionCount = ({ host, params: [, at] }) => hex(at === "pending" ? (counts[hosts.indexOf(host)] ?? 7) : 7));
  says({ 2: 12 });
  assert.deepEqual(await countsOf(10, WALLET), { mined: 7, waiting: 0 });
  says({ 1: 9, 2: 12 });
  assert.deepEqual(await countsOf(10, WALLET), { mined: 7, waiting: 2 });
  says({ 0: 8 });
  assert.deepEqual(await countsOf(10, WALLET), { mined: 7, waiting: 1 });
  node.methods.eth_getTransactionCount = () => { throw new Down(); };
  assert.deepEqual(await countsOf(10, WALLET), { mined: undefined, waiting: 0 }, "nobody answers: nothing is said about what is mined");
});

const plan = (...labels: string[]) => labels.map((label) => ({ label, to: ROUTER, does: (label === "approve" ? ALLOW : SPLIT) as Hex }));
const became = async (steps: Partial<Step>[], planned: string[]) => {
  const b = await whatBecame({ chain: 10, wallet: WALLET, plan: plan(...planned), steps: steps.map((s, i) => step({ label: planned[i], does: planned[i] === "approve" ? ALLOW : SPLIT, nonce: 7 + i, ...s })) });
  return [b.is, b.steps.map((s) => s.is), b.rest, b.open.length, b.changes];
};

test("a whole trade: all, a part or nothing, what is open, and what the wallet has now that it did not have before", async () => {
  const [a, b, c] = [sent(7, ALLOW, "0x1"), sent(8, SPLIT, "0x1"), sent(9, SPLIT)];
  const moved = (from: Address, to: Address, amount: bigint) => ({ address: TOKEN, topics: [toEventSelector("Transfer(address,address,uint256)"), padHex(from, { size: 32 }), padHex(to, { size: 32 })], data: encodeAbiParameters([{ type: "uint256" }], [amount]) });
  b.logs = [moved(ROUTER, WALLET, 5n), moved(WALLET, ROUTER, 2n)];
  const three = [{ hashes: [a.hash] }, { hashes: [b.hash] }, { hashes: [c.hash] }], names = ["approve", "split", "sell"];
  assert.deepEqual(await became(three, names), ["part", ["done", "done", undefined], ["sell"], 1, { [TOKEN.toLowerCase()]: 3n }]);
  chain.mine(c);
  assert.deepEqual((await became(three, names)).slice(0, 4), ["all", ["done", "done", "done"], [], 0]);
  c.status = "0x0";
  assert.deepEqual((await became(three, names)).slice(0, 4), ["part", ["done", "done", "failed"], ["sell"], 0]);
  assert.deepEqual((await became(three.slice(0, 1), names)).slice(0, 4), ["nothing", ["done"], ["split", "sell"], 0], "a permission moves no money");
  assert.deepEqual((await became([three[0], { hashes: [] }], names)).slice(0, 4), ["nothing", ["done", "not sent"], ["split", "sell"], 0], "its number was chosen, and nobody has signed it");
});

test("changing one kind of money into another right before a trade is not the trade: when nothing comes after it, nothing has begun", async () => {
  const [SDAI, USDC, SUSDS] = ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0"] as Address[];
  const did = (label: string, changes: Record<string, bigint>, to = ROUTER): Step => step({ label, to, is: "done", hashes: [("0x" + "ab".repeat(32)) as Hex], changes: Object.fromEntries(Object.entries(changes).map(([t, by]) => [t.toLowerCase(), String(by)])) });
  const change = did("change 5 USDC into sUSDS", { [USDC]: -5_000_000n, [SUSDS]: 4n * 10n ** 18n }), planned = ["change 5 USDC into sUSDS", "split 3"];
  const nothing = sumUp([change], planned, 10);
  assert.deepEqual([nothing.is, nothing.rest], ["nothing", ["split 3"]]);
  assert.equal(cameToNothing({ steps: [change], chain: 10 }), true, "the day's limit is not used up by it");
  const split = did("split 3", { [SUSDS]: -3n, [TOKEN]: 3n });
  assert.equal(sumUp([change, split], planned, 10).is, "all");
  assert.equal(cameToNothing({ steps: [change, split], chain: 10 }), false);
  assert.equal(cameToNothing({ steps: [did("change xDAI", { [SDAI]: 5n })], chain: 100 }), true);
  assert.equal(cameToNothing({ steps: [did("change xDAI", { [SDAI]: 5n })], chain: 10 }), false, "on another chain it is some token");
  assert.equal(cameToNothing({ steps: [did("wrap 1 ETH", {}, "0x4200000000000000000000000000000000000006")], chain: 10 }), true);
  assert.equal(cameToNothing({ steps: [did("something", {})], chain: 10 }), false, "what it did is not known, so it counts");
});

test("a swap that has passed its own last moment can never happen, by the clock of the chain; a question in a browser is forgotten after two hours", async () => {
  const seconds = Math.floor(Date.now() / 1000), it = sent(7, SPLIT), hashes = [it.hash], ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  const is = async (s: Partial<Step>) => (await became([s], ["sell"]))[1];
  assert.deepEqual(await is({ hashes, until: seconds + 600 }), [undefined]);
  assert.deepEqual(await is({ hashes, until: seconds - 600 }), ["too late"]);
  chain.time = () => seconds - 590;
  assert.deepEqual(await is({ hashes, until: seconds - 600 }), [undefined], "the chain's own clock is what the swap goes by");
  chain.time = () => seconds;
  const asked = { nonce: undefined, next: 7, hashes: [] };
  assert.deepEqual(await is({ ...asked, at: ago(3) }), [undefined], "something of the wallet waits, and it may be this: the wallet never said what it has sent");
  it.hosts.clear();
  assert.deepEqual(await is({ ...asked, at: ago(1) }), [undefined]);
  assert.deepEqual(await is({ ...asked, at: ago(3) }), ["too late"]);
  sent(7, SPLIT, "0x1");
  assert.deepEqual(await is({ ...asked, at: ago(3) }), ["done"], "what has happened has happened, however late somebody asks");
});

test("an answer that came while this program stood still counts", async () => {
  let asked = 0;
  const count = node.methods.eth_getTransactionCount;
  // every endpoint answers at once, and then nothing of this program runs for longer than an endpoint has time
  node.methods.eth_getTransactionCount = (a) => (++asked === 8 && setImmediate(() => pause(5_000)), new Promise((done) => setImmediate(() => setImmediate(done, count(a)))));
  assert.deepEqual(await countsOf(10, WALLET), { mined: 7, waiting: 0 });
});

test("what the PC sleeps is no time in which the chain could have answered: neither what was sent nor the way is given up for it", { timeout: 120_000 }, async (t) => {
  const sleep = sleeper(t), it = sent(7, SPLIT);
  const receipts = node.methods.eth_getTransactionReceipt;
  node.methods.eth_getTransactionReceipt = (a) => (sleep(HOUR), (node.methods.eth_getTransactionReceipt = receipts), setTimeout(() => chain.mine(it), 500), receipts(a));
  const became = await whatBecame({ chain: 10, wallet: WALLET, plan: [], steps: [step({ hashes: [it.hash] })] }, 20_000);
  assert.deepEqual(became.steps.map((s) => s.is), ["done"], "it was on its way when the PC fell asleep, and is looked for again");

  const count = node.methods.eth_getTransactionCount;
  let since: number | undefined;
  node.methods.eth_getTransactionCount = (a) => {
    if (since === undefined) (since = process.uptime()), sleep(HOUR);
    if (process.uptime() - since < 6) throw new Down();
    return count(a);
  };
  assert.equal(await inTheWay(10, WALLET), undefined, "the network is back some seconds after the PC wakes, and then nothing is in the way");
});
