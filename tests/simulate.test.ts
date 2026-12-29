import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test, { beforeEach } from "node:test";
import { Down, node, NodeError } from "./fake-node.js";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { getPublicClient } from "../src/clients.js";
import { PUBLIC_RPC } from "../src/config.js";
import { DEXES, univ3RouterAbi } from "../src/dex.js";
import { checkLines } from "../src/exits.js";
import { simulateSequence, stopReason, type PlannedCall } from "../src/simulate.js";

delete process.env.RPC_URL;
const ME: Address = "0x00000000000000000000000000000000000a11ce";
const TOKEN: Address = "0x00000000000000000000000000000000000c0de6";
const OTHER: Address = "0x00000000000000000000000000000000000c0de7";
const abi = parseAbi(["function approve(address, uint256) returns (bool)", "error NotToday(uint256 day)"]);
const approve = (label: string): PlannedCall => ({ label, address: TOKEN, abi, functionName: "approve", args: [OTHER, 5n] });
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
const yes = encodeFunctionResult({ abi, functionName: "approve", result: true });
const ok = (gasUsed: number, logs: object[] = []) => ({ status: "0x1", gasUsed: hex(gasUsed), returnData: yes, logs });
const moved = (token: Address, from: Address, to: Address, value: bigint) => ({ address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }), data: encodeAbiParameters([{ type: "uint256" }], [value]) });
const client = () => getPublicClient(8453) as PublicClient;
let answers: (calls: any[]) => unknown[];
beforeEach(() => {
  node.reset();
  answers = (calls) => calls.map((_, i) => ok(50_000 + i));
  node.methods.eth_simulateV1 = ({ params }) => [{ number: "0x1", calls: answers(params[0].blockStateCalls[0].calls) }];
});
const request = () => node.asked[0].params[0].blockStateCalls[0];

test("every call carries the most gas a transaction may have, and the block has room for all of them", async () => {
  const sim = await simulateSequence(client(), ME, [approve("a"), approve("b")]);
  assert.deepEqual(request().calls.map((c: any) => BigInt(c.gas)), [16_677_216n, 16_677_216n]);
  assert.equal(BigInt(request().blockOverrides.gasLimit), 2n * 16_677_216n);
  assert.deepEqual([sim.supported, sim.firstFailure, sim.gasUsed], [true, -1, 100_001n]);
  assert.deepEqual(sim.results.map((r) => [r.label, r.ok, r.gasUsed, r.result]), [["a", true, 50_000n, true], ["b", true, 50_001n, true]]);
  assert.equal(stopReason(sim), undefined);
});

test("with many calls the block stops growing at what every endpoint accepts", async () => {
  await simulateSequence(client(), ME, Array.from({ length: 140 }, (_, i) => approve("leg " + i)));
  assert.equal(request().calls.length, 140);
  assert.equal(BigInt(request().blockOverrides.gasLimit), 500_000_000n);
});

test("it says which call fails and why, in words where the exchange only gives a code", async () => {
  const data = (reason: string) => ("0x08c379a0" + encodeAbiParameters([{ type: "string" }], [reason]).slice(2)) as Hex;
  const failing = async (r: object) => {
    answers = (calls) => calls.map((_, i) => (i === 1 ? { status: "0x0", gasUsed: hex(30_000), returnData: "0x", ...r } : ok(1)));
    const sim = await simulateSequence(client(), ME, [approve("a"), approve("sell Yes"), approve("c")]);
    assert.equal(sim.firstFailure, 1);
    assert.match(stopReason(sim)!, /^"sell Yes" would fail: .*Nothing was sent\.$/);
    return sim.results[1].error;
  };
  assert.equal(await failing({ error: { code: 3, message: "execution reverted", data: data("SPL") } }), "the price is already past the limit (SPL)");
  assert.equal(await failing({ returnData: data("SUsds/insufficient-balance") }), "SUsds/insufficient-balance");
  assert.equal(await failing({ returnData: "0x" + "12345678" }), "error 0x12345678");
  assert.equal(await failing({ error: { code: 3, message: "execution reverted: Too little received" } }), "the price got worse since the quote (Too little received)");
  assert.equal(await failing({ returnData: data("Insufficient token") }), "the pool no longer has the whole amount within the limit (Insufficient token)");
  assert.equal(await failing({ gasUsed: hex(16_677_198) }), "it needs more gas than one transaction may use");
  assert.equal(await failing({}), "it reverts without a reason");
});

test("it adds up what the wallet's tokens change by, and nothing of anybody else's", async () => {
  answers = (calls) => calls.map((_, i) => (i ? ok(1, [moved(TOKEN, ME, OTHER, 4n), moved(OTHER, TOKEN, ME, 9n), moved(OTHER, TOKEN, OTHER, 100n)]) : ok(1, [moved(TOKEN, ME, OTHER, 6n)])));
  assert.deepEqual((await simulateSequence(client(), ME, [approve("a"), approve("b")])).changes, { [TOKEN]: -10n, [OTHER]: 9n });
});

test("an endpoint that cannot do it is passed over; when none can, nothing was checked and nobody may send", async () => {
  const hosts = PUBLIC_RPC[8453].simulate.map((u) => new URL(u).host);
  node.methods.eth_simulateV1 = ({ host, params }) => {
    if (host !== hosts.at(-1)) throw new NodeError(-32601, "the method eth_simulateV1 does not exist");
    return [{ calls: answers(params[0].blockStateCalls[0].calls) }];
  };
  assert.equal((await simulateSequence(client(), ME, [approve("a")])).supported, true);
  assert.deepEqual(node.asked.map((a) => a.host), hosts);
  node.methods.eth_simulateV1 = ({ host }) => {
    if (host === hosts[0]) throw new Down(503);
    throw new NodeError(-38015, "block gas limit exceeded");
  };
  const none = await simulateSequence(client(), ME, [approve("a")]);
  assert.deepEqual([none.supported, none.results, none.firstFailure], [false, [], -1]);
  for (const h of hosts) assert.ok(none.unsupportedReason!.includes(h), h);
  assert.match(stopReason(none)!, /^The whole trade could not be checked before sending, so nothing was sent\. Try again in a few minutes\./);
  node.methods.eth_simulateV1 = () => [{ calls: [] }]; // fewer answers than calls are no answer
  assert.equal((await simulateSequence(client(), ME, [approve("a")])).supported, false);
});

test("every command that simulates a trade before it sends it asks whether it may", () => {
  const src = new URL("../src/", import.meta.url);
  // by itself, or through the wallet at work of exits.ts
  const senders = readdirSync(src).map((f) => [f, readFileSync(new URL(f, src), "utf8")]).filter(([, text]) => /simulateSequence\(|\.check\(/.test(text) && /sendAndWait\(|\.send\(steps\)/.test(text));
  assert.ok(["exits.ts", "futarchy-exec.ts", "send-trade.ts"].every((f) => senders.some(([name]) => name === f)), senders.map(([f]) => f).join());
  for (const [f, text] of senders) assert.ok(text.includes("stopReason("), f + " would go on when nobody could simulate its trade");
});

test("a swap is simulated as it would be sent, and one without a limit fails before anybody is asked", async () => {
  const swap = (sqrtPriceLimitX96: bigint): PlannedCall => ({ label: "buy", address: DEXES[8453].router, abi: univ3RouterAbi, functionName: "exactInputSingle", args: [{ tokenIn: TOKEN, tokenOut: OTHER, fee: 100, recipient: ME, amountIn: 10n, amountOutMinimum: 1n, sqrtPriceLimitX96 }] });
  await simulateSequence(client(), ME, [swap(5n)]);
  assert.equal(request().calls[0].data.slice(0, 10), "0x5ae401dc", "multicall(uint256,bytes[])");
  node.asked = [];
  const sim = await simulateSequence(client(), ME, [approve("a"), swap(0n), approve("c")]);
  assert.deepEqual([sim.supported, sim.firstFailure, sim.results.length], [true, 1, 2]);
  assert.match(stopReason(sim)!, /"buy" would fail: This swap is not sent: it has no price limit/);
  assert.deepEqual(node.asked, []);
});

test("a call that sends the chain's own coin along says when the wallet has too little of it", async () => {
  node.methods.eth_simulateV1 = () => { throw new NodeError(-38014, "insufficient funds for gas * price + value: have 0 want 5"); }; // prettier-ignore
  const sim = await simulateSequence(client(), ME, [approve("a"), { ...approve("wrap"), value: 5n }]);
  assert.match(stopReason(sim)!, /"wrap" would fail: not enough of the chain's own coin/);
});

test("a swap that brings a good deal more in the check than its quote says is not sent: whoever trades around it could keep the rest", async () => {
  const swap = (pays: bigint, brings: bigint): PlannedCall => ({ ...approve("buy Yes"), quote: { pays: { token: TOKEN, amount: pays }, brings: { token: OTHER, amount: brings } } });
  const one = async (quoted: [bigint, bigint], paid: bigint, got: bigint) => {
    answers = (calls) => calls.map((_, i) => (i === 1 ? ok(1, [moved(TOKEN, ME, OTHER, paid), moved(OTHER, TOKEN, ME, got)]) : ok(1)));
    return simulateSequence(client(), ME, [approve("a"), swap(...quoted), approve("c")]);
  };
  // one endpoint said that 3 bring 57, and the one that checks sees 95
  const sim = await one([3_000_000n, 57_000_000n], 3_000_000n, 95_000_000n);
  assert.deepEqual([sim.supported, sim.firstFailure, sim.results.map((r) => r.ok)], [true, 1, [true, false, true]]);
  assert.equal(stopReason(sim), '"buy Yes" is not sent: in the check it brings 67% more than its quote says, so one of the endpoints is wrong or behind. Nothing was sent.');
  assert.deepEqual(checkLines(sim)[1], "  UNSURE   buy Yes   <- in the check it brings 67% more than its quote says, so one of the endpoints is wrong or behind");
  // for an exact amount out it is what is paid that was said to be too much
  assert.match(stopReason(await one([5_000_000n, 95_000_000n], 3_000_000n, 95_000_000n))!, /brings 67% more/);
  // a price that moves a little in between is no reason, and less than quoted is for the exchange to refuse
  for (const got of [95_000_000n, 99_000_000n, 94_000_000n, 60_000_000n]) assert.equal(stopReason(await one([3_000_000n, 95_000_000n], 3_000_000n, got)), undefined, String(got));
  // of an amount that is next to nothing one unit more is a lot, and it says nothing
  assert.equal(stopReason(await one([2n, 3n], 2n, 4n)), undefined);
  // what the quote says does not decide that: a liar would say next to nothing
  assert.match(stopReason(await one([3_000_000n, 3n], 3_000_000n, 95_000_000n))!, /is not sent/);
});

test("nothing to do is nothing to simulate", async () => {
  assert.deepEqual([(await simulateSequence(client(), ME, [])).firstFailure, node.asked.length], [-1, 0]);
});
