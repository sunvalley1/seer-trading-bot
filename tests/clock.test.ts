import { node } from "./fake-node.js"; // before anything that opens a client
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { sleeper } from "./asleep.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "seer-clock-"));
Object.assign(process.env, { SEER_BOT_HOME: dir, SEER_SPEND_LEDGER: path.join(dir, "spend.jsonl"), MAX_TRADE: "5", MAX_DAILY: "12" });
test.after(() => rmSync(dir, { recursive: true, force: true }));
const { getPublicClient } = await import("../src/clients.js");
const { swapDeadline } = await import("../src/dex.js");
const { overLimit, recordSpend } = await import("../src/limits.js");
const { chainTime, clockAhead } = await import("../src/clock.js");
const { usdPerToken } = await import("../src/money.js");
const { PUBLIC_RPC, USD_FEEDS } = await import("../src/config.js");

const HOUR = 3600;
/** The clock of the chains minus that of this PC, by chain. */
const chains: Record<number, number> = {};
node.methods.eth_blockNumber = () => "0x1";
const says = (by: number) => ({ number: "0x1", timestamp: "0x" + Math.floor(Date.now() / 1000 + by).toString(16), transactions: [] });
/** A program asks a chain for something, a minute or more after the last time. */
async function ask(chain: 10 | 100, pass: (ms: number) => void): Promise<void> {
  node.methods.eth_getBlockByNumber = () => says(chains[chain]);
  pass(61_000);
  await getPublicClient(chain).getBlockNumber({ cacheTime: 0 });
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 30, a + " is not " + b);
const spend = () => recordSpend({ chain: 100, market: "0x1", route: "split", size: 2, usd: 2 });
/** What a dollar is worth by a price feed whose last answer is `hours` old by the clock of the chain, or why there is no price. */
const price = (hours: number) => {
  const reads = async ({ functionName }: { functionName: string }) => (functionName === "decimals" ? 8 : [1n, 10n ** 8n, 0n, BigInt(Math.floor(Date.now() / 1000 + chains[100] - hours * HOUR)), 1n]);
  return usdPerToken({ readContract: reads } as never, 100, Object.keys(USD_FEEDS[100]!)[0] as `0x${string}`).then((p) => p.usd, (e: Error) => e.message);
};

test("the clock of this PC is behind: a swap gets its time and a dollar price its age by the clock of the chain, and no money of a day is spent until the clock is right. The same when it is ahead, or a chain stands still, unless another chain agrees with it", async (t: TestContext) => {
  const pass = sleeper(t);
  chains[100] = 2 * HOUR;
  await ask(100, pass);
  near(clockAhead(), -2 * HOUR);
  near(chainTime(), Date.now() / 1000 + 2 * HOUR);
  near(Number(swapDeadline()), Date.now() / 1000 + 2 * HOUR + 1800);
  assert.match(String(await price(49)), /is stale/);
  assert.equal(await price(47), 1);
  const no = "the limit for a day goes by the clock of this PC, and the clock of this PC is 2 hours behind. Set it right: in Windows that is Settings, Time & language, Date & time, Sync now. Then try again.";
  assert.equal(overLimit(2), no);
  assert.throws(spend, { message: no });
  assert.equal(overLimit(0), undefined, "a trade that takes no new money is not in any day");
  // it was set right
  chains[100] = 0;
  await ask(100, pass);
  near(Number(swapDeadline()), Date.now() / 1000 + 1800);
  assert.equal(overLimit(2), undefined);
  spend();

  chains[100] = -26 * HOUR;
  await ask(100, pass);
  assert.equal(await price(25), 1);
  assert.match(overLimit(2) ?? "", /, and the clock of this PC is 26 hours ahead of the chain\. Set it right: .+ If it is right, the chain stands still, and it goes on by itself later\. Then try again\.$/);
  near(Number(swapDeadline()), Date.now() / 1000 + 1800);
  chains[10] = 1;
  await ask(10, pass);
  assert.equal(overLimit(2), undefined);
  // some minutes are nothing that a day would notice
  for (const chain of [10, 100] as const) (chains[chain] = 5 * 60), await ask(chain, pass);
  assert.equal(overLimit(2), undefined);
  near(Number(swapDeadline()), Date.now() / 1000 + 300 + 1800);
});

test("one endpoint that names another time than all others does not say what is wrong with the clock of this PC", async (t) => {
  const pass = sleeper(t), first = new URL(PUBLIC_RPC[100].read[0]).host;
  pass(61_000);
  node.methods.eth_getBlockByNumber = ({ host }) => says(host === first ? HOUR : 0);
  await getPublicClient(100).getBlockNumber({ cacheTime: 0 });
  near(clockAhead(), 0);
  assert.equal(overLimit(2), undefined);
});
