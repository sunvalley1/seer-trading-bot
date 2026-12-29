/**
 * The bot on GitHub with nothing in its wallets but the coin that a person sent: the job that sends the trades makes the savings dollar
 * out of it first, for the agent that trades and no other, what that was goes into the copy with the rest of the record, and the page of
 * the run says it in words. On the stand-in for GitHub (fake-github.ts) and a chain made for this test (fake-ledger.ts).
 */
import { Ledger, serve } from "./fake-ledger.js";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { encodeFunctionData, formatEther, parseAbi, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { SAVINGS_XDAI_ADAPTER } from "../src/config.js";
import type { Changed } from "../src/convert.js";
import { SAVINGS } from "../src/fund.js";
import { CLAUDE, fable, lines, market, opus, passOf, RAIN, RAIN_LINK, recordOf, secrets as all4, shapeOf, trade } from "./cloud-scene.js";
import { NOTHING_SETTLED } from "./code-copy.js";
import { fakeGitHub } from "./fake-github.js";
import { fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(2), secrets = { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, BOT_WALLETS: all4.BOT_WALLETS };
const rpc = await fakeRpc({ 100: SAVINGS[100] });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
const ledger = new Ledger(100);
for (const p of rpc.prices(100, RAIN, [0.4, 0.57])) for (const coin of [p.token, p.quote]) ledger.give(p.address, 10n ** 24n, coin.address);
ledger.others = (to, data) => rpc.call(100, to, data);
ledger.safes.add(RAIN.toLowerCase()); // there is a contract at that address
const net = await serve(ledger);
for (const a of [opus, fable]) ledger.give(a.address, parseEther("21"));

const QUEUE = "agents/opus/.queue/";
/** What the first of the two leaves behind, as it says itself, is what the second one begins with: Opus has changed its money by `tx`, and traded once. */
function leftBy(tx: Hex): Record<string, string> {
  const at = new Date(Date.now() - 3600_000).toISOString(), change = { id: "a-change", at, chain: 100, wallet: opus.address, why: "to trade", gave: "20 xDAI", got: "16 sDAI", cost: 0, by: "the savings vault" };
  return {
    "markets.json": JSON.stringify({ markets: [{ ref: RAIN_LINK, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: at }] }, null, 2) + "\n",
    ...recordOf({ over: [["2", "done"]] }),
    [QUEUE + "conversions.jsonl"]: lines([{ ...change, state: "begun" }, { ...change, state: "done", tx, block: String(ledger.sent[0].block) }]),
    [QUEUE + "spend.jsonl"]: lines([{ at, chain: 100, coin: 0.0001, usd: 0.0001, fee: tx }]),
    "agents/fable/agent.json": JSON.stringify({ wallet: fable.address }, null, 2) + "\n",
    ...passOf(fable, at),
  };
}
/** the same change of money, on the chain before the second one begins */
async function change(): Promise<Hex> {
  const data = encodeFunctionData({ abi: parseAbi(["function depositXDAI(address receiver) payable returns (uint256)"]), args: [opus.address] });
  const signed = await privateKeyToAccount(opus.key).signTransaction({ chainId: 100, nonce: 0, to: SAVINGS_XDAI_ADAPTER, value: parseEther("20"), data, gas: 200_000n, maxFeePerGas: 2n * ledger.gasPrice, maxPriorityFeePerGas: 1n });
  return (await ledger.reply("eth_sendRawTransaction", [signed], "/100")) as Hex;
}
const left = process.env.PART === "2" ? leftBy(await change()) : {};
const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, queue: [trade("2")] }, net.env, (root) => {
  for (const [file, text] of Object.entries(left)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const src = path.join(root, "src");
  writeFileSync(path.join(src, "redeem-sweep.ts"), NOTHING_SETTLED);
  writeFileSync(path.join(src, "trade-run.ts"), 'console.log("the trade is sent");\n');
});
gh.links.means(RAIN_LINK, [market(100, RAIN, "Will it rain?", RAIN_LINK)]);
gh.ais.set({ work: { opus: "trade", fable: "report" } });
test.after(async () => {
  await gh.close();
  await net.close();
  await rpc.close();
});

const record = (id: string, name: string) => gh.read("agents/" + id + "/.queue/" + name + ".jsonl")?.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Changed & { status?: string });
/** what the network took for it is written down once, and nothing else in the record of what was spent */
const fees = () => (record("opus", "spend") as unknown as Array<{ fee?: string; usd: number }> | undefined)?.map((l) => [l.fee, l.usd]), once = () => [[ledger.sent[0].hash, 0.0001]];

test("the coin that a person sent is changed by the job that sends the trades, only for the agent that trades, and the copy keeps the record of it", { timeout: 1_800_000 }, async () => {
  const r = await gh.run({ event: "workflow_dispatch", market: RAIN_LINK, secrets }), all = r.log + "\n" + r.page;
  assert.equal(r.conclusion, "success", all);
  assert.deepEqual(ledger.sent.map((s) => [s.from, s.does, formatEther(s.value)]), [[opus.address, "depositXDAI", "20"]], all);
  assert.deepEqual(record("opus", "conversions")?.map((c) => [c.state, c.gave, c.got, c.why]), [["begun", "20 xDAI", "16 sDAI", "to trade"], ["done", "20 xDAI", "16 sDAI", "to trade"]], all);
  assert.deepEqual([record("opus", "executed")?.map((e) => e.status), fees(), record("fable", "conversions") ?? [], record("fable", "spend") ?? []], [["done"], once(), [], []], "a change is no trade, and nobody else's money is touched");
  assert.match(r.page, /^\*\*Opus\*\*(?:\n(?:  )?- .*)*\n- has now, in `0x\w+`: `Gnosis: 16 sDAI \(\$20\.00\) to trade with and 1 xDAI for fees`$/m, r.page);
  assert.match(r.page, /^\*\*Fable\*\*(?:\n- .*)*\n- has now, in `0x\w+`: `Gnosis: 20 xDAI \(\$20\.00\) to trade with and 1 xDAI for fees`$/m, r.page);
  assert.match(r.page, /^sDAI is a savings dollar: Seer's markets are made of it\. The bot makes it out of the coin that you send, right before it trades, and changes it back when you take your money out\.$/m, r.page);

  // it is what the next one begins with
  const looks = (files: string[], read: (f: string) => string) => files.map((f) => [f.replace(/\d{4}-\d\d-\d\dT[\d-]+Z/, "<time>"), f.endsWith(".md") ? read(f) : shapeOf(f.endsWith(".json") ? JSON.stringify(JSON.parse(read(f))) : read(f))]).sort();
  const was = leftBy(ledger.sent[0].hash);
  assert.deepEqual(looks(gh.files().filter((f) => /^(markets\.json|agents\/)/.test(f)), (f) => gh.read(f)!), looks(Object.keys(was), (f) => was[f]));
});

test("a run by the clock, with what the copy knows of a change before: the money is there, and nothing is changed again", { timeout: 1_800_000 }, async () => {
  const next = await gh.run({ event: "schedule", secrets });
  assert.equal(next.conclusion, "success", next.log);
  assert.deepEqual([ledger.sent.length, record("opus", "conversions")?.length, fees(), record("opus", "executed")?.map((e) => e.status)], [1, 2, once(), ["done", "done"]], next.log + next.page);
});
