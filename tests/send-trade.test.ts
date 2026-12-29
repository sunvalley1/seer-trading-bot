/** The last part of every purchase: the limits, what still waits, what the fees need, and what a person is told when it stops half-way. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseEther, type PublicClient } from "viem";
import type { Work } from "../src/exits.js";
import type { PlannedCall, SequenceResult } from "../src/simulate.js";
import { addr } from "./fake-chain.js";

const folder = mkdtempSync(path.join(tmpdir(), "seer-send-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
Object.assign(process.env, { SEER_SPEND_LEDGER: path.join(folder, "spend.jsonl"), SEER_BOT_HOME: folder, MAX_TRADE: "5", MAX_DAILY: "8", BANKROLL_MAX: "50" });
for (const name of ["RPC_100", "RPC_URL_100", "RPC_URL"]) delete process.env[name];
const { feesMissing, gasAlone, halfDone, stillWaiting, tooMuch } = await import("../src/send-trade.js"), { getPublicClient } = await import("../src/clients.js"), { recordSpend } = await import("../src/limits.js");
const ME = addr(0xa11ce);

test("the size of one trade is limited for everybody, the day for a bot that trades by itself, and a trade without a price for nobody lets it through", () => {
  assert.equal(tooMuch(5, false, "sDAI"), undefined);
  assert.equal(tooMuch(5.001, false, "sDAI"), "this trade spends $5.01, over the limit of $5 a trade (MAX_TRADE).");
  assert.equal(tooMuch(NaN, false, "sX", "X"), "nothing says what one sX is worth in dollars, and MAX_TRADE is in dollars. Say it yourself: --usd <dollars for one X>.");
  assert.match(tooMuch(NaN, true, "sX")!, /^budget limit: it is not known what this trade is worth in dollars/);
  assert.equal(tooMuch(0, true, "sDAI"), undefined, "what takes no new money is not limited");
  recordSpend({ chain: 100, market: addr(1), route: "direct", size: 4, usd: 4.5 });
  assert.equal(tooMuch(4, false, "sDAI"), undefined, "a person looks at every trade");
  assert.equal(tooMuch(4, true, "sDAI"), "budget limit: trades in the last 24 hours spent $4.50, and $4.00 more would pass the limit of $8 a day (MAX_DAILY).");
  assert.equal(tooMuch(3.5, true, "sDAI"), undefined);
});

test("gas without numbers: a tenth of what goes into the trade, a cent where that is less than one, and what is not known is a no only where nobody looks", () => {
  assert.equal(gasAlone(0.1, 1, 0.1, true), undefined);
  assert.equal(gasAlone(0.11, 1, 0.1, false), "The gas of $0.11 is 11% of what is spent, over the limit of 10%.");
  for (const putsIn of [0.005, 0]) {
    assert.equal(gasAlone(2.5, putsIn, 0.1, true), "The gas of $2.5 is more than this trade is worth: less than a cent goes into it.");
    assert.equal(gasAlone(0.002, putsIn, 0.1, true), undefined);
  }
  for (const [gas, spent] of [[undefined, 1], [0.1, undefined]]) {
    assert.match(gasAlone(gas, spent, 0.1, true)!, /^What the gas and this trade cost in dollars could not be read just now, .* Try again in a few minutes\.$/);
    assert.equal(gasAlone(gas, spent, 0.1, false), undefined);
  }
});

/** What each endpoint says, by its place: [mined, with what waits]; undefined: it does not answer. `coins`: what the wallet has for fees. */
function endpoints(say: (n: number) => [number, number] | undefined, coins?: (n: number) => string): () => void {
  const real = globalThis.fetch, seen: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).host, body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : "")));
    if (!seen.includes(host)) seen.push(host);
    // the order in which they are first asked is the order of the list
    const answer = say(seen.indexOf(host)), one = (q: { id: number; method: string; params: string[] }) => {
      if (q.method === "eth_chainId") return { jsonrpc: "2.0", id: q.id, result: "0x64" };
      if (q.method === "eth_getBalance" && coins) return { jsonrpc: "2.0", id: q.id, result: "0x" + parseEther(coins(seen.indexOf(host))).toString(16) };
      assert.equal(q.method, "eth_getTransactionCount");
      return { jsonrpc: "2.0", id: q.id, result: "0x" + answer![q.params[1] === "pending" ? 1 : 0].toString(16) };
    };
    if (!answer) return new Response("no", { status: 503 });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return () => void (globalThis.fetch = real);
}
const waits = async (say: Parameters<typeof endpoints>[0]) => {
  const back = endpoints(say);
  try {
    return await stillWaiting(getPublicClient(100) as unknown as PublicClient, 100, ME, 0);
  } finally {
    back();
  }
};

test("a transaction that still waits is one that the first endpoint knows of, or two others; what one of them alone keeps stops nothing", async () => {
  assert.equal(await waits(() => [7, 7]), undefined);
  assert.match((await waits((n) => (n ? [7, 7] : [7, 9])))!, /^2 transactions of this wallet are still waiting, and this trade would wait behind them\. Try again in a few minutes\. If nothing moves, clear them: npm run unstick -- --chain 100 --expect-account 0x/);
  assert.equal(await waits((n) => (n === 1 ? [7, 8] : [7, 7])), undefined, "one that nobody else has seen");
  assert.match((await waits((n) => (n === 1 || n === 2 ? [7, 8] : [7, 7])))!, /^1 transaction of this wallet is still waiting, and this trade would wait behind it\./);
  assert.equal(await waits((n) => (n ? [8, 8] : [7, 8])), undefined, "the first one is only a block behind");
  assert.equal(await waits((n) => (n ? [7, 7] : undefined)), undefined);
  assert.match((await waits(() => undefined))!, /^No endpoint says how many transactions this wallet has sent/);
});

test("the wallet needs the coin for the most that a node wants to see for the dearest moment of the sequence, and for what the trade takes of it", async () => {
  const sim = (...gas: number[]) => ({ results: gas.map((g) => ({ gasUsed: BigInt(g) })) }) as unknown as SequenceResult;
  const wallet = (coins: string) => ({ estimateFeesPerGas: async () => ({ maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n }), getBalance: async () => parseEther(coins), getBlock: async () => ({ baseFeePerGas: 0n }) }) as unknown as PublicClient;
  const asks = async (coins: string, others: (n: number) => string, gas: number[], paid?: bigint) => {
    const back = endpoints(() => [7, 7], others);
    try {
      return await feesMissing(wallet(coins), 100, ME, sim(...gas), paid);
    } finally {
      back();
    }
  };
  // two steps of 1,000,000: the second wants 1,400,000 when the first has used its million
  assert.equal(await asks("0.0048", () => "0", [1e6, 1e6]), undefined);
  assert.match((await asks("0.0047", () => "0.0047", [1e6, 1e6]))!, /^The wallet has 0\.0047 xDAI, and these 2 transactions need 0\.0048 in it for the network fee, although less /);
  assert.match((await asks("1.0047", () => "1.0047", [1e6, 1e6], parseEther("1")))!, /need 1\.005 in it: 1 for the trade, and the rest for the network fee/);
  assert.equal(await asks("0.0028", () => "0", [1e6]), undefined);
  // the one that was asked is behind, or wrong: what two others say counts, and what one of them alone says does not
  assert.equal(await asks("0", (n) => (n ? "0.0048" : "0"), [1e6, 1e6]), undefined);
  assert.match((await asks("0", (n) => (n === 1 ? "5" : "0"), [1e6, 1e6]))!, /^The wallet has 0 xDAI, /);
});

const HASH = "0x" + "ab".repeat(32), step = (label: string) => ({ label }) as PlannedCall, calls = [step("approve sDAI -> Seer Router"), step("split 5 sDAI into complete sets"), step('sell 5 "Yes"')];
const work = (sent: number, { batch = false, offered = sent } = {}) => ({ sent, offered, chainId: 100, signer: { mode: "key", address: ME, ...(batch ? { batch: {} } : {}) } }) as unknown as Work;
const holds = ["195 sDAI", '5 "Yes" (outcome 0)'], next = "To turn what is there into money again: npm run unwind";

test("when a step fails: what failed, what went through, what the wallet holds, what to do, and an exit code of its own", () => {
  const half = halfDone(new Error("Transaction reverted (" + HASH + ").\n  at line 5"), work(2, { offered: 3 }), calls, { holds, next });
  assert.deepEqual([half.code, half.message.split("\n")], [7, [
    'STOPPED  This step did not go through: sell 5 "Yes"',
    "         Transaction reverted (" + HASH + "). at line 5.",
    "         Before it this went through:",
    "           split 5 sDAI into complete sets",
    "HOLDS    195 sDAI",
    '         5 "Yes" (outcome 0)',
    "NEXT     " + next,
  ]]); // prettier-ignore
  const allowed = halfDone(new Error("Transaction reverted (" + HASH + ")."), work(1, { offered: 2 }), calls, { holds, next });
  assert.match(allowed.message, /^STOPPED {2}This step did not go through: split 5 sDAI into complete sets\n.*\n {9}Before it only permissions were given, and no money has moved\.\nHOLDS/);
  assert.equal(allowed.code, 7);
  const first = halfDone(new Error("Transaction reverted (" + HASH + ")."), work(0, { offered: 1 }), calls, { holds, next });
  assert.match(first.message, /^STOPPED {2}This step did not go through: approve sDAI -> Seer Router\n.*\n {9}No money has moved, only the network's fee for it is gone\.\nHOLDS/);
  assert.equal(first.code, 7);
  // several permissions at once: it is not known which of them it was, so none is named
  assert.match(halfDone(new Error("Transaction reverted (" + HASH + ")."), work(0, { offered: 5 }), calls, { holds, next }).message, /^STOPPED {2}Transaction reverted \(0x\w+\)\.\n {9}No money has moved/);
});

test("a person who says no, or a step that never left, has sent nothing", () => {
  const no = halfDone(Object.assign(new Error("User rejected the request.\n\nRequest Arguments:\n  from: 0x1"), { shortMessage: "User rejected the request." }), work(0), calls, { holds, next });
  assert.deepEqual([no.code, no.message], [3, "STOPPED  This step did not go through: approve sDAI -> Seer Router\n         You said no in your wallet.\n         Nothing was sent."]);
  // the signing page says it in its own words
  assert.match(halfDone(new Error('You said no to "approve" in your wallet, so it was not sent.'), work(0), calls, { holds, next }).message, /\n {9}You said no to "approve" in your wallet, so it was not sent\.\n {9}Nothing was sent\.$/);
  // after a permission it has sent something, and the money is where it was
  const later = halfDone(Object.assign(new Error("User rejected the request.\n\nRequest Arguments:\n  from: 0x1"), { shortMessage: "User rejected the request." }), work(1), calls, { holds, next });
  assert.match(later.message, /^STOPPED {2}This step did not go through: split 5 sDAI into complete sets\n {9}You said no in your wallet\.\n {9}Before it only permissions were given, and no money has moved\.\nHOLDS/);
});

test("where nobody can say how a transaction ended, looking comes first, and the command is not to be repeated", () => {
  for (const said of ["Transaction " + HASH + " was submitted, but its receipt could not be verified.", "sell was sent (" + HASH + ") and is not confirmed after 30 minutes.", 'Your wallet did not say whether it has sent "sell": the page was closed.']) {
    const open = halfDone(new Error(said), work(2), calls, { holds, next });
    assert.match(open.message, /\nNEXT {5}Whether it happened is not known\. Look at what the wallet holds before you do anything else, and do not send this again until then: npm run portfolio -- --chain 100 --account 0x/);
    assert.equal(open.code, 7);
  }
  // the very first step, and a wallet or its page that was closed while it asked; viem puts that behind a sentence of its own
  const lost = 'the signer page was restarted; "approve" was lost', page = Object.assign(new Error("An unknown RPC error occurred.\n\nDetails: " + lost), { shortMessage: "An unknown RPC error occurred.", details: lost });
  for (const e of [new Error('Your wallet did not say whether it has sent "approve": the page was closed.'), new Error('the signer page stopped while waiting for "approve" (fetch failed); start it again with npm run signer'), page])
    for (const batch of [false, true]) {
      const first = halfDone(e, work(0, { batch }), calls, { holds, next });
      assert.equal(first.code, 7);
      assert.doesNotMatch(first.message, /Nothing was sent|RPC error/);
      assert.match(first.message, /\nNEXT {5}Whether it happened is not known\. Look at what the wallet holds before you do anything else/);
    }
  // these say themselves that this trade sent nothing more
  const other = halfDone(new Error("Another command has sent from this wallet meanwhile. So this one stops here and sends nothing more."), work(2), calls, { holds, next });
  assert.match(other.message, /\nNEXT {5}Look at what the wallet holds before you do anything else/);
  assert.equal(halfDone(new Error("Nothing more is sent, because it could not be written down first: full."), work(0), calls, { holds, next }).code, 3);
  // several steps in one: a browser wallet does all or nothing, or says that it did a part
  assert.match(halfDone(new Error("It stopped (" + HASH + ")."), work(1, { batch: true }), calls, { holds, next }).message, /^STOPPED {2}It stopped \(0x\w+\)\.\n {9}A part of it went through before\.\nHOLDS/);
});
