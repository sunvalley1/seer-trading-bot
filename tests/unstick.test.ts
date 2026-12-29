import assert from "node:assert/strict";
import path from "node:path";
import test, { after } from "node:test";
import { keccak256, parseGwei } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { codeCopy } from "./code-copy.js";

const copy = codeCopy();
after(copy.remove);

test("replacing the transactions that wait lets none of the old ones through", () => {
  const key = generatePrivateKey();
  const wallet = privateKeyToAccount(key).address;
  const args = ["--expect-account", wallet, "--chain", "10"];
  // the bot's own record knows of one more, which no endpoint has any more: it could still come back. One of another wallet is none of its business
  const step = { label: "sell No", to: wallet, does: "0x12345678", at: "2026-12-24T10:00:00.000Z", hashes: ["0x" + "ab".repeat(32)] };
  const record = (nonce: number, whose: string) => JSON.stringify({ id: "n" + nonce, chain: 10, market: wallet, wallet: whose, status: "unverified", executedAt: "2026-12-24T10:00:00.000Z", steps: [{ ...step, nonce }] }) + "\n";
  copy.write(".queue/executed.jsonl", record(7, wallet) + record(9, "0x00000000000000000000000000000000000000Aa"));
  const theirs = copy.run("unstick", ["--expect-account", wallet, "--chain", "10", "--yes"], { BOT_MODE: "approve", LIQUIDITY_WALLET: wallet, SEER_BOT_HOME: path.join(copy.root, "home") });
  assert.deepEqual([theirs.status, theirs.err.trim()], [2, 'Your wallet does this itself. Open it and look under Activity: "Cancel" takes back what waits, "Speed up" sends it again with a higher fee. Nothing sent.'], theirs.out);
  const planned = copy.run("unstick", args, { PRIVATE_KEY: key }, "fake-queue.ts");
  assert.equal(planned.out.replace(/^LOG.*\n/m, "").replace(/MINED.*\n/, "").trimEnd(), [
    "UNSTICK  " + wallet + " on Optimism",
    '         3 transactions wait (sell No), and everything new would have to wait behind them.',
    "         Each is replaced by an empty payment of the wallet to itself, for a higher network fee. That moves no money, and what waited can then never happen.",
    "         It costs at most 0.000151 ETH (2.402 gwei, tip 0.002 gwei). The wallet has 1 ETH for that.",
    "",
    "Nothing was sent, this was only a look. To do it: npm run unstick -- --chain 10 --expect-account " + wallet + " --yes",
  ].join("\n"), planned.out + planned.err);
  assert.match(planned.out, /MINED $/m);

  // what an endpoint suggests as a tip is the word of a stranger, and it would be paid in full
  const crazy = copy.run("unstick", args, { PRIVATE_KEY: key, TIP_GWEI: "400" }, "fake-queue.ts");
  assert.ok(Number(/, tip ([\d.]+) gwei\)/.exec(crazy.out)?.[1]) < 5, crazy.out + crazy.err);

  const { status, out, err } = copy.run("unstick", [...args, "--yes"], { PRIVATE_KEY: key }, "fake-queue.ts");
  assert.match(out, /MINED 5 to the wallet itself, 6 to the wallet itself, 7 to the wallet itself$/m, out + err);
  assert.match(out, /^UNSTICK {2}Done\. Nothing waits any more, and the wallet can send again\. What that means for the trade that waited is found out by the next run, or now by: npm run queue -- check$/m);
  assert.equal(status, 0);
});

test("what a waiting transaction offers is the word of an endpoint only as far as its hash proves it", async () => {
  const key = generatePrivateKey(), me = privateKeyToAccount(key), offers = "5";
  // number 5 as fake-queue.ts signs it, and so with the same hash. The bot has written it down, and one that no endpoint knows
  const hash = keccak256(await me.signTransaction({ type: "eip1559", chainId: 10, nonce: 5, to: "0x00000000000000000000000000000000000c0de5", gas: 500_000n, maxFeePerGas: parseGwei(offers), maxPriorityFeePerGas: 1_000_000n }));
  const step = (nonce: number, h: string) => ({ label: "sell No", to: me.address, does: "0x12345678", at: "2026-12-24T10:00:00.000Z", nonce, hashes: [h] });
  copy.write(".queue/executed.jsonl", JSON.stringify({ id: "n5", chain: 10, market: me.address, wallet: me.address, status: "unverified", executedAt: "2026-12-24T10:00:00.000Z", steps: [step(5, hash), step(6, "0x" + "ab".repeat(32))] }) + "\n");
  const cost = (env: Record<string, string>, how = "--dry-run") => {
    const r = copy.run("unstick", ["--expect-account", me.address, "--chain", "10", how], { PRIVATE_KEY: key, ...env }, "fake-queue.ts");
    assert.match(r.out, /^ +It costs at most .+$/m, r.out + r.err);
    return { ...r, gwei: Number(/\(([\d.]+) gwei, tip/.exec(r.out)![1]) };
  };
  assert.equal(cost({}).gwei, 2.402, "twice what one would offer now, when that is more");
  assert.equal(cost({ OLD_GWEI: offers }).gwei, 5.625, "an eighth more than what waits, or no endpoint would take it");
  assert.equal(cost({ LIE_GWEI: "40000" }).gwei, 2.402, "0.84 ETH for each would be paid in full");
  const r = cost({ OLD_GWEI: offers, LIE_GWEI: "40000" }, "--yes");
  assert.equal(r.gwei, 5.625, "every endpoint is asked, and one of them tells the truth");
  assert.match(r.out, /MINED 5 to the wallet itself, 6 to the wallet itself$/m, r.out + r.err);
});
