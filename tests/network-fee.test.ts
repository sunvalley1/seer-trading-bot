/** What the network takes for a transaction: money that leaves an agent's wallet, and counts for its day. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createWalletClient, http, parseAbi, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { codeCopy } from "./code-copy.js";
import { addr, hash, withoutPauses } from "./fake-chain.js";
import { node } from "./fake-node.js";

// a folder with agents of its own
const copy = codeCopy();
test.after(() => copy.remove());
process.env.SEER_BOT_HOME = path.join(copy.root, "keys");
for (const name of ["PRIVATE_KEY", "LIQUIDITY_WALLET", "SEER_AGENT", "SEER_SPEND_LEDGER", "RPC_URL"]) delete process.env[name];
Object.assign(process.env, { BOT_MODE: "budget", MAX_TRADE: "5", MAX_DAILY: "10" });
const from = <T>(file: string) => import(pathToFileURL(path.join(copy.root, "src", file)).href) as Promise<T>;
const { feeText, noteFee, paidFor } = await from<typeof import("../src/network-fee.js")>("network-fee.ts");
const { overLimit, recordSpend, spentLastDay, takeBackSpend } = await from<typeof import("../src/limits.js")>("limits.ts");
const { saveAgentSettings } = await from<typeof import("../src/agent-wallets.js")>("agent-wallets.ts");
const { sendAndWait } = await from<typeof import("../src/tx.js")>("tx.ts");
const { getPublicClient } = await from<typeof import("../src/clients.js")>("clients.ts");
const { CHAINS, PUBLIC_RPC } = await from<typeof import("../src/config.js")>("config.ts");

const [OPUS, SOL, PERSON] = [addr(0xa1), addr(0xa2), addr(0xb1)];
saveAgentSettings("opus", { wallet: OPUS });
saveAgentSettings("sol", { wallet: SOL });
const record = (agent = "") => path.join(copy.root, ...(agent ? ["agents", agent] : []), ".queue", "spend.jsonl");
const lines = (agent?: string) => (existsSync(record(agent)) ? readFileSync(record(agent), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
test.beforeEach(() => ["", "opus", "sol"].forEach((a) => rmSync(record(a), { force: true })));

const receipt = (n: number, who: Address, more: object = {}) => ({ transactionHash: hash(n), from: who, status: "success", gasUsed: 1_000_000n, effectiveGasPrice: 2_000_000_000n, logs: [], ...more }) as unknown as TransactionReceipt;
/** Chainlink's feed for the coin of a chain, at so many dollars; undefined: nobody answers. Each chain's price is asked for once in a run. */
let asked = 0;
const coinAt = (usd: number | undefined) => ({ readContract: async ({ functionName }: { functionName: string }) => {
  asked++;
  if (usd === undefined) throw new Error("the answer makes no sense");
  return functionName === "decimals" ? 8 : [1n, BigInt(usd * 1e8), 0n, BigInt(Math.floor(Date.now() / 1000)), 1n];
} }) as unknown as PublicClient; // prettier-ignore

test("it is read from the receipt and written into the record of the agent whose wallet has paid, once, whoever looks at it how often", async () => {
  for (let i = 0; i < 2; i++) await noteFee(8453, receipt(1, OPUS), { client: coinAt(3000) });
  const [line, ...more] = lines("opus");
  assert.deepEqual([{ ...line, at: 0 }, more], [{ at: 0, chain: 8453, coin: 0.002, usd: 6, fee: hash(1) }, []]);
  assert.ok(Math.abs(Date.parse(line.at) - Date.now()) < 60_000);
  assert.deepEqual([spentLastDay(Date.now(), "opus"), spentLastDay(Date.now(), "sol"), spentLastDay()], [6, 0, 0]);
  // one that failed has cost its fee all the same
  await noteFee(8453, receipt(2, SOL, { status: "reverted", gasUsed: 100_000n }), { client: coinAt(3000) });
  assert.deepEqual(lines("sol").map((l) => [l.fee, l.usd]), [[hash(2), 0.6]]);
});

test("a high fee that one endpoint alone names is asked of the others, or one wrong number would use up the limit of a day", async () => {
  // so many times what it was: what each endpoint says of it, or null while it has not seen it
  const [first, ...others] = PUBLIC_RPC[8453].read.map((u) => new URL(u).host), says = (h: Record<string, number | null>, rest: number | null) => {
    node.reset();
    node.methods.eth_chainId = () => "0x2105";
    node.methods.eth_getTransactionReceipt = ({ host }) => {
      const times = host in h ? h[host] : rest;
      return times === null ? null : { transactionHash: hash(11), from: OPUS, status: "0x1", blockNumber: "0x64", gasUsed: "0xf4240", effectiveGasPrice: "0x" + (2_000_000n * BigInt(times)).toString(16), logs: [], type: "0x2" };
    };
  };
  const wrong = receipt(11, OPUS, { effectiveGasPrice: 2_000_000_000_000n }), least = async () => (rmSync(record("opus"), { force: true }), assert.equal(await noteFee(8453, wrong, { client: coinAt(3000) }), 1_000_000n * BigInt(Math.round(lines("opus")[0].coin * 1e12))), lines("opus")[0].usd);
  says({ [first]: 1_000_000 }, 1);
  assert.equal(await least(), 0.006);
  says({ [first]: 1_000_000, [others[0]]: 1, [others[1]]: null }, null);
  assert.equal(await least(), 0.006, "the others may be a block behind, and one more that has it is enough");
  says({ [first]: 1_000_000 }, 1_000_000);
  assert.equal(await least(), 6000, "what most of them say is what it was");
  says({}, null);
  assert.equal(await withoutPauses(least), 6000, "and nobody else has it: then that word counts, too");
  node.reset();
});

test("a person reads it without an exponent, and what is less than a cent is called that", () => {
  assert.deepEqual([feeText(2.5e-7, 10, 0.0004), feeText(8.76e-10, 100, 8.8e-10), feeText(0.00213, 1, 6.3), feeText(0.0004, 100, undefined)], [
    "0.00000025 ETH (less than a cent)",
    "0.00000000088 xDAI (less than a cent)",
    "0.0021 ETH ($6.30)",
    "0.0004 xDAI",
  ]);
});

test("Optimism and Base take a second fee, for writing it down on Ethereum, and the receipt names it", () => {
  assert.equal(paidFor(receipt(1, OPUS)), 2_000_000_000_000_000n);
  assert.equal(paidFor(receipt(1, OPUS, { l1Fee: "0x5af3107a4000" })), 2_100_000_000_000_000n, "as a node says it");
  assert.equal(paidFor(receipt(1, OPUS, { l1Fee: 100_000_000_000_000n })), 2_100_000_000_000_000n);
  assert.equal(paidFor(receipt(1, OPUS, { l1Fee: null })), 2_000_000_000_000_000n);
});

test("a wallet of a person has no record here, and nobody is asked for a price", async () => {
  asked = 0;
  await noteFee(100, receipt(3, PERSON), { client: coinAt(1) });
  assert.deepEqual([asked, lines(), lines("opus"), lines("sol")], [0, [], [], []]);
  process.env.LIQUIDITY_WALLET = PERSON;
  process.env.BOT_MODE = "approve";
  try {
    await noteFee(100, receipt(3, PERSON), { client: coinAt(1) });
    assert.deepEqual([asked, lines()], [0, []], "in approve mode it is the person's");
  } finally {
    process.env.BOT_MODE = "budget";
  }
  await noteFee(100, receipt(3, PERSON), { client: coinAt(1) });
  assert.deepEqual(lines().map((l) => l.fee), [hash(3)], "and in a folder that is one bot it is the bot's");
  delete process.env.LIQUIDITY_WALLET;
});

test("where nothing says what the coin is worth, it counts for too much rather than for too little", async () => {
  await noteFee(1, receipt(4, OPUS), { client: coinAt(undefined) });
  assert.deepEqual(lines("opus").map((l) => [l.coin, l.usd]), [[0.002, 20]]);
  await noteFee(10, receipt(5, OPUS), { client: coinAt(undefined) });
  await noteFee(10, receipt(6, OPUS), { client: coinAt(2500) });
  assert.deepEqual(lines("opus").slice(1).map((l) => l.usd), [20, 5], "and it is asked for again the next time");
  // and one endpoint with a price that cannot be does not use up the limit of a day
  await noteFee(1, receipt(9, OPUS, { gasUsed: 100_000n }), { client: coinAt(3_000_000) });
  assert.deepEqual(lines("opus").slice(3).map((l) => [l.coin, l.usd]), [[0.0002, 2]]);
});

test("it counts for the day on which it was sent, whenever somebody finds out about it, and a file that was joined from two counts it once", async () => {
  await noteFee(8453, receipt(7, OPUS), { client: coinAt(3000), at: new Date(Date.now() - 25 * 3600_000).toISOString() });
  assert.deepEqual([lines("opus").length, spentLastDay(Date.now(), "opus")], [1, 0]);
  await noteFee(8453, receipt(8, OPUS), { client: coinAt(3000) });
  const { appendFileSync } = await import("node:fs");
  appendFileSync(record("opus"), JSON.stringify({ ...lines("opus")[1], at: new Date().toISOString() }) + "\n");
  assert.deepEqual([lines("opus").length, spentLastDay(Date.now(), "opus")], [3, 6]);
});

test("the fees count for the limit of a day and not for that of a trade: those that are paid, and what the next trade will cost", async () => {
  process.env.LIQUIDITY_WALLET = PERSON;
  const trade = (usd: number, fees?: number) => recordSpend({ chain: 8453, market: addr(9), route: "direct", size: usd, usd }, fees);
  assert.equal(overLimit(5, 0.4), undefined, "$5 is what a trade may put in");
  trade(3.9);
  await noteFee(8453, receipt(9, PERSON, { gasUsed: 200_000n }), { client: coinAt(3000) });
  assert.equal(spentLastDay(), 5.1);
  assert.equal(overLimit(4.8, 0.1), undefined);
  assert.equal(overLimit(4.8, 0.11), "trades in the last 24 hours spent $5.10, and $4.91 more, with the network's fees, would pass the limit of $10 a day (MAX_DAILY).");
  assert.throws(() => trade(4.8, 0.11), /with the network's fees, would pass the limit of \$10 a day/);
  assert.match(overLimit(4, NaN) ?? "", /^what the network takes for it could not be read just now, and that counts for the limit of a day\. Try again in a few minutes\.$/);
  trade(4.9);
  // the trades that live from what an earlier one has made take no new money, and their fees leave the wallet all the same
  assert.equal(overLimit(0), undefined);
  assert.match(overLimit(0, 0.01) ?? "", /spent \$10\.00, and \$0\.01 more, with the network's fees, would pass/);
  // a trade that never happened is taken back, and what the network took for the attempt is gone
  for (const { id } of lines().filter((l) => l.id)) takeBackSpend(id);
  assert.ok(Math.abs(spentLastDay() - 1.2) < 1e-9, String(spentLastDay()));
  delete process.env.LIQUIDITY_WALLET;
});

test("whatever is sent from an agent's wallet leaves its line, also a step that fails", async () => {
  const account = privateKeyToAccount(generatePrivateKey()), THING: Address = addr(0xc0de), hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
  saveAgentSettings("sol", { wallet: account.address });
  let fails = false, sent = 7;
  node.reset();
  Object.assign(node.methods, {
    eth_chainId: () => hex(100),
    eth_blockNumber: () => hex(100),
    eth_getBlockByNumber: () => ({ number: hex(100), baseFeePerGas: hex(1_000_000_000), timestamp: hex(1), transactions: [] }),
    eth_maxPriorityFeePerGas: () => hex(1_000_000),
    eth_getBalance: () => hex(10n ** 18n),
    eth_getTransactionCount: () => hex(sent),
    eth_estimateGas: () => hex(200_000),
    eth_sendRawTransaction: () => (sent++, hash(sent)),
    eth_getTransactionReceipt: ({ params: [h] }: { params: Hex[] }) => ({ transactionHash: h, from: account.address, status: fails ? "0x0" : "0x1", blockNumber: hex(100), gasUsed: hex(500_000), effectiveGasPrice: hex(1_000_000_000), logs: [], type: "0x2" }),
  });
  const abi = parseAbi(["function split(uint256 amount)"]);
  node.contract(THING, abi, { split: () => [] });
  const send = () => sendAndWait(createWalletClient({ account, chain: CHAINS[100], transport: http("https://unused.example/") }), getPublicClient(100) as PublicClient, 100, { address: THING, abi, functionName: "split", args: [5n] }, "mint 5 sets");
  const { hash: first } = await send();
  assert.deepEqual(lines("sol").map((l) => [l.chain, l.fee, l.coin, l.usd]), [[100, first, 0.0005, 0.0005]], "at the price that was read before in this run");
  fails = true;
  await assert.rejects(send(), /reverted/);
  assert.equal(lines("sol").length, 2);
});
