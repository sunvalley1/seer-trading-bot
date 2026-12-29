import { HOUR, sleeper, waiter } from "./asleep.js";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbi, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { SEER_ADDRESSES } from "../src/config.js";
import { tokenChanges, waitForReceipt } from "../src/receipt.js";

const hash: Hex = `0x${"12".repeat(32)}`;
const receipt = { transactionHash: hash, status: "success" } as TransactionReceipt;
type Reader = Pick<PublicClient, "getChainId" | "waitForTransactionReceipt">;
function reader(wait: (request: { hash: Hex }) => Promise<TransactionReceipt>, chain = 10): Reader {
  return { getChainId: async () => chain, waitForTransactionReceipt: wait } as Reader;
}
const unavailable = reader(async () => { throw new Error("Archive requests require a personal token"); });

test("a successful primary receipt does not contact the fallback", async () => {
  const fallback = reader(async () => { assert.fail("unexpected fallback"); });
  assert.equal(await waitForReceipt(reader(async () => receipt), fallback, 10, hash), receipt);
});

test("an archive restriction falls back to the same hash on the expected chain", async () => {
  const reads: Hex[] = [];
  const fallback = reader(async request => { reads.push(request.hash); return receipt; });
  assert.equal(await waitForReceipt(unavailable, fallback, 10, hash), receipt);
  assert.deepEqual(reads, [hash]);
});

test("a reverted transaction is final and does not trigger a fallback", async () => {
  const fallback = reader(async () => { assert.fail("must not retry a reverted transaction"); });
  await assert.rejects(waitForReceipt(reader(async () => ({ ...receipt, status: "reverted" })), fallback, 10, hash), /reverted/);
});

test("a fallback on another chain cannot authorize the next leg", async () => {
  const fallback = reader(async () => { assert.fail("must not read the wrong chain"); }, 100);
  await assert.rejects(waitForReceipt(unavailable, fallback, 10, hash), /Do not rerun the trade/);
});

test("if both RPCs fail, the error preserves the hash and prohibits resubmission", async () => {
  await assert.rejects(waitForReceipt(unavailable, unavailable, 10, hash), error => {
    assert.match((error as Error).message, new RegExp(hash));
    assert.match((error as Error).message, /was submitted/);
    assert.match((error as Error).message, /Do not rerun the trade/);
    return true;
  });
});

test("a PC that slept while it waited for a receipt goes on waiting", async (t) => {
  const sleep = sleeper(t), none = reader(async () => { assert.fail("unexpected fallback"); }); // prettier-ignore
  let asked = 0;
  const primary = reader(async () => {
    if (++asked > 1) return receipt;
    sleep(HOUR);
    throw Object.assign(new Error("Timed out while waiting for transaction"), { name: "WaitForTransactionReceiptTimeoutError" });
  });
  assert.equal(await waitForReceipt(primary, none, 10, hash), receipt);
  assert.equal(asked, 2);
});

test("a transaction that no block takes is called that, and not a slow endpoint, and the other endpoint is asked for a short time only", async (t) => {
  const pass = waiter(t), key = generatePrivateKey(), [ours, browser] = [privateKeyToAccount(key).address, "0x00000000000000000000000000000000000000aa"];
  process.env.SEER_BOT_HOME = "no keys here";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waited: number[] = [], said: string[] = [];
  // each question takes as long as it may, and ends like viem's own
  const waits = (tx: () => Promise<object>) => ({
    getChainId: async () => 10,
    waitForTransactionReceipt: async ({ timeout }: { timeout: number }) => {
      waited.push(timeout / 1000);
      pass(timeout);
      throw new Error("Timed out while waiting for transaction with hash \"" + hash + "\" to be confirmed.");
    },
    getTransaction: tx,
  }) as unknown as Reader;
  const run = async (first: Reader, second: Reader) => {
    waited.length = said.length = 0;
    let over = false;
    const end = waitForReceipt(first, second, 10, hash, (l) => said.push(l.trim()), "opus").then(() => "done", (e: Error) => e.message).finally(() => (over = true));
    while (!over) await new Promise(setImmediate), t.mock.timers.tick(1000);
    return end;
  };
  const of = (from: string) => waits(async () => ({ from, blockNumber: null })), silent = waits(async () => { throw new Error("fetch failed"); });
  const what = "Transaction " + hash + " was submitted, but its receipt could not be verified", still = ": no block has taken it in 4 minutes, so it still waits, and what this wallet sends after it waits behind it";
  const leave = ". Do not rerun the trade: check this hash and the wallet balances before continuing.";
  process.env.PRIVATE_KEY = key;
  try {
    assert.equal(await run(of(ours), of(ours)), what + still + leave + " If it does not move, clear it: npm run unstick -- --chain 10 --expect-account " + ours + " --agent opus --dry-run");
  } finally {
    delete process.env.PRIVATE_KEY;
  }
  assert.deepEqual([waited, said[0]], [[120, 120, 20], hash + " is sent and not in a block yet; still waiting for it. Nothing is sent again."]);
  assert.equal(await run(of(browser), of(browser)), what + still + leave + " If it does not move, open your wallet and look under Activity: \"Speed up\" sends it again with a higher fee, \"Cancel\" takes it back.");
  assert.equal(await run(of(ours), reader(async () => receipt)), "done", "the first endpoint was only behind");
  assert.equal(await run(silent, silent), what + leave);
  assert.deepEqual(waited, [120, 120, 120, 120]);
  assert.match(said[0], /^0x(12)+ is sent, and the primary endpoint does not answer just now \(Timed out while waiting for transaction with hash /);
});

test("a reverted receipt from the fallback also stops execution", async () => {
  const fallback = reader(async () => ({ ...receipt, status: "reverted" }));
  await assert.rejects(waitForReceipt(unavailable, fallback, 10, hash), /reverted/);
});

test("a transaction cancelled or exchanged in the wallet is not taken for done, a faster copy of it is", async () => {
  const other: Hex = `0x${"34".repeat(32)}`;
  const replaced = (reason: string) => ({
    getChainId: async () => 10,
    waitForTransactionReceipt: async (q: { onReplaced?: (r: object) => void }) => {
      q.onReplaced?.({ reason, transaction: { hash: other } });
      return { ...receipt, transactionHash: other };
    },
  }) as unknown as Reader;
  const none = reader(async () => { assert.fail("unexpected fallback"); });
  for (const reason of ["cancelled", "replaced"]) await assert.rejects(waitForReceipt(replaced(reason), none, 10, hash), new RegExp(hash + " never happened: it was cancelled or replaced by " + other));
  assert.equal((await waitForReceipt(replaced("repriced"), none, 10, hash)).transactionHash, other);
});

test("sDAI on Ethereum says only as a vault that it was made or taken back, and the one on Gnosis says it twice", () => {
  const vault = parseAbi(["event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)", "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)"]);
  const [me, other, none] = ["0x00000000000000000000000000000000000000a1", "0x00000000000000000000000000000000000000a2", "0x0000000000000000000000000000000000000000"] as Address[];
  const numbers = (...n: bigint[]) => encodeAbiParameters(n.map(() => ({ type: "uint256" as const })), n);
  const made = (address: Address, owner: Address) => ({ address, topics: encodeEventTopics({ abi: vault, eventName: "Deposit", args: { sender: other, owner } }) as Hex[], data: numbers(20n, 16n) });
  const taken = (address: Address, owner: Address) => ({ address, topics: encodeEventTopics({ abi: vault, eventName: "Withdraw", args: { sender: other, receiver: me, owner } }) as Hex[], data: numbers(5n, 4n) });
  const moved = (address: Address, from: Address, to: Address) => ({ address, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as Hex[], data: numbers(16n) });
  const [ethereum, gnosis] = [SEER_ADDRESSES[1].Collateral, SEER_ADDRESSES[100].Collateral];
  assert.deepEqual(tokenChanges([made(ethereum, me)], me), { [ethereum.toLowerCase()]: 16n });
  assert.deepEqual(tokenChanges([made(ethereum, me), taken(ethereum, me), made(ethereum, other)], me), { [ethereum.toLowerCase()]: 12n }, "what is somebody else's does not count");
  assert.deepEqual(tokenChanges([made(gnosis, me), moved(gnosis, none, me)], me), { [gnosis.toLowerCase()]: 16n });
  assert.deepEqual(tokenChanges([made(other, me)], me), {}, "any contract can write such a line");
});
