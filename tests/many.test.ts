import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createPublicClient, custom, http, parseAbi, type Address, type PublicClient } from "viem";
import { noAnswer, readApart, readMany, type Call } from "../src/many.js";
import { addr, fakeChain, withoutPauses } from "./fake-chain.js";

const abi = parseAbi(["function parentOutcome() view returns (uint256)", "function marketName() view returns (string)"]);
const ask = (address: Address): Call => ({ address, abi, functionName: "parentOutcome" });
const markets = Array.from({ length: 250 }, (_, i) => addr(i + 1));
const full = () => fakeChain(Object.fromEntries(markets.map((m, i) => [m + ".parentOutcome", BigInt(i)])));

test("every read gets its own answer, in the order they were asked, in few requests", async () => {
  const chain = full();
  assert.deepEqual(await readMany<bigint>(chain.client, markets.map(ask), "slots"), markets.map((_, i) => BigInt(i)));
  assert.deepEqual(chain.requests, ["100 reads", "100 reads", "50 reads"]);
  assert.deepEqual(await readMany(chain.client, [], "nothing"), []);
});

test("a contract that says no is undefined, and only after it was asked alone; its neighbours keep their answers", async () => {
  const chain = full();
  for (const i of [3, 120, 121, 249]) delete chain.table[markets[i] + ".parentOutcome"];
  const got = await readMany<bigint>(chain.client, markets.map(ask), "slots");
  got.forEach((v, i) => assert.equal(v, [3, 120, 121, 249].includes(i) ? undefined : BigInt(i)));
  for (const i of [3, 120, 121, 249]) assert.ok(chain.requests.includes(markets[i] + ".parentOutcome"), "asked alone: " + i);
});

test("an endpoint that is not there is an error, never a no", async () => {
  for (const down of [true, (r: string) => r.endsWith("reads"), (r: string) => !r.endsWith("reads")]) {
    const chain = full();
    delete chain.table[markets[7] + ".parentOutcome"];
    chain.down = down;
    const all = withoutPauses(() => readMany(chain.client, markets.map(ask), "the slots"));
    // only big requests fail: each read alone still works, slowly
    if (typeof down === "function" && down("5 reads")) assert.equal((await all)[8], 8n);
    else await assert.rejects(all, (e) => noAnswer(e) && /^the slots: RPC failed after/.test((e as Error).message));
  }
});

test("a request that is too much for the endpoint is asked again in smaller parts", async () => {
  const chain = full();
  chain.most = 12;
  assert.deepEqual(await readMany<bigint>(chain.client, markets.map(ask), "slots"), markets.map((_, i) => BigInt(i)));
});

test("a call that found no gas left inside a big request is asked again, and is not taken for a no", async () => {
  const chain = full();
  const real = chain.client.readContract.bind(chain.client);
  // whatever stands behind the tenth place fails without a word, as it does when its neighbours used the gas up
  chain.client.readContract = (async (a: { functionName: string }) => {
    const r = await real(a as never);
    return a.functionName === "aggregate3" ? (r as unknown as Array<{ success: boolean; returnData: string }>).map((x, i) => (i < 10 ? x : { success: false, returnData: "0x" })) : r;
  }) as typeof chain.client.readContract;
  assert.deepEqual(await readMany<bigint>(chain.client, markets.map(ask), "slots"), markets.map((_, i) => BigInt(i)));
});

test("what an endpoint leaves out at the end of a long answer is asked again, and is not taken for a no", async () => {
  for (const short of [0, 1, 10, 99]) {
    const chain = full();
    delete chain.table[markets[120] + ".parentOutcome"];
    chain.short = short;
    assert.deepEqual(await readMany<bigint>(chain.client, markets.map(ask), "slots"), markets.map((_, i) => (i === 120 ? undefined : BigInt(i))), short + " answers in every request");
  }
});

test("an answer of another kind than the one asked for is a no", async () => {
  const chain = fakeChain({ [addr(1) + ".marketName"]: "a name", [addr(2) + ".marketName"]: "another", [addr(3) + ".parentOutcome"]: 5n });
  const got = await readMany(chain.client, [1, 2, 3].map((n) => ({ address: addr(n), abi, functionName: "marketName" })), "names");
  assert.deepEqual(got, ["a name", "another", undefined]);
});

/** One read through viem itself, from an endpoint that answers every request like this. */
async function said(answer: () => object | Response, functionName: "parentOutcome" | "questionTimeout" = "parentOutcome", address = addr(1)): Promise<unknown> {
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const a = answer();
    return a instanceof Response ? a : Response.json({ jsonrpc: "2.0", id: (JSON.parse(String(init?.body)) as { id: number }).id, ...a });
  };
  try {
    const one = parseAbi(["function parentOutcome() view returns (uint256)", "function questionTimeout() view returns (uint32)"]);
    const client = createPublicClient({ transport: http("http://endpoint.test", { retryCount: 0 }) });
    return (await withoutPauses(() => readMany(client, [{ address, abi: one, functionName }], "the slot")))[0];
  } finally {
    globalThis.fetch = real;
  }
}

test("what real endpoints say when a contract refuses is a no, whatever its name or address", async () => {
  const no = { error: { code: 3, message: "execution reverted", data: "0x" } };
  assert.equal(await said(() => no), undefined);
  // both of these were taken for an outage: the sentence viem makes names the function and the address
  assert.equal(await said(() => no, "questionTimeout"), undefined);
  assert.equal(await said(() => no, "parentOutcome", ("0x4290" + "0".repeat(36)) as Address), undefined);
  for (const [code, message] of [[-32000, "invalid opcode: INVALID"], [-32003, "EVM error: InvalidFEOpcode"], [-32000, "execution reverted: no such index"], [-32015, "VM execution error: Reverted 0x"]] as const) assert.equal(await said(() => ({ error: { code, message } })), undefined, message);
  // nobody lives there
  assert.equal(await said(() => ({ result: "0x" })), undefined);
  assert.equal(await said(() => ({ result: "0x05" })), undefined, "too short for a number");
  assert.equal(await said(() => ({ result: "0x" + "00".repeat(31) + "05" })), 5n);
});

test("what an endpoint says when it is the one in trouble is never a no", async () => {
  for (const answer of [
    () => ({ error: { code: -32603, message: "Remote Error" } }), // 1rpc.io for a plain question; viem: "reverted with the following reason"
    () => ({ error: { code: 15, message: "You reached Public endpoint rate limit, please upgrade to paid plan" } }),
    () => ({ error: { code: -32000, message: "out of gas" } }),
    () => ({ error: { code: -32005, message: "limit exceeded" } }),
    () => new Response("too many requests", { status: 429 }),
    () => new Response("<html>", { status: 502 }),
  ]) {
    let asked = 0;
    await assert.rejects(said(() => (asked++, answer())), (e) => noAnswer(e) && /^the slot: RPC failed after/.test((e as Error).message));
    assert.equal(asked, 4, "it is asked again before giving up");
  }
});

test("an endpoint that the bot itself does not want to use has not answered either", async () => {
  // clients.ts says so in an error of its own, which viem wraps like everything else that goes wrong
  const why = "The endpoint a.example is for Base, not for Gnosis, so it is not used.", client = createPublicClient({ transport: custom({ request: () => Promise.reject(new Error(why)) }, { retryCount: 0 }) }) as PublicClient;
  for (const n of [1, 5]) await assert.rejects(withoutPauses(() => readMany(client, markets.slice(0, n).map(ask), "the slots")), (e) => noAnswer(e) && (e as Error).message.includes(why));
});

test("one that ends in a sentence does not take the others along, and an outage is one for all", async () => {
  const asked: number[] = [];
  const read = async (some: readonly number[]) => {
    asked.push(some.length);
    const bad = some.find((n) => n % 50 === 7);
    if (bad !== undefined) throw new Error(bad + " makes no sense");
    return some.map((n) => n * 2);
  };
  const all = Array.from({ length: 100 }, (_, i) => i);
  assert.deepEqual((await readApart(all, read)).map((r) => (r instanceof Error ? r.message : r)), all.map((n) => (n % 50 === 7 ? n + " makes no sense" : n * 2)));
  assert.ok(asked.length < 30, "in few questions: " + asked.length);
  assert.deepEqual(await readApart([], read), []);
  await assert.rejects(readApart(all, async (some) => (some.length < 100 ? Promise.reject(new Error("the markets: RPC failed after 4 attempts")) : read(some))), noAnswer);
});
