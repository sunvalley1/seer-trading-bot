/** One pass from its beginning to its end in approve mode, on a copy of the code with an AI and an endpoint that are made up. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Item } from "../src/queue-file.js";
import { codeCopy, NOTHING_SETTLED } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const [YOURS, RAIN, TWIN, SNOW] = [addr(0xc1), addr(0xb1), addr(0xb2), addr(0xb3)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.wallet(100, YOURS, { coin: "1", tokens: { [SDAI]: "15" } });
const copy = codeCopy();
test.after(async () => {
  await rpc.close();
  copy.remove();
});
const ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } });
const env = { ...ai.env, ...rpc.env };
copy.write("src/redeem-sweep.ts", NOTHING_SETTLED);
copy.write(".env", ["BOT_MODE=approve", "LIQUIDITY_WALLET=" + YOURS, "AGENTS=opus", "BANKROLL_MAX=20", "MAX_TRADE=5", "NOTIFICATIONS=off"].join("\n") + "\n");
const onList = (address: string, name: string, active: boolean) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name, active, addedAt: "2026-12-01T00:00:00.000Z" });
copy.write("markets.json", JSON.stringify({ markets: [onList(RAIN, "Will it rain?", true)] }));
const file = (name: string) => path.join(copy.root, "agents", "opus", name);
const lines = (name: string): Array<Item & { status?: string }> => (existsSync(file(name)) ? readFileSync(file(name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const pass = async (more: Record<string, string> = {}) => {
  const r = await copy.start("pass", ["--agent", "opus", "--chain", "100", "--execute"], { ...env, ...more });
  return { ...r, all: r.out + r.err };
};

test("a new pass takes the place of what nobody has approved yet, and a trade that may have been sent is not said to be stale", { timeout: 600_000 }, async () => {
  const old: Item = { id: "old", createdAt: new Date(Date.now() - 3600_000).toISOString(), agent: "opus", chain: 100, market: RAIN, outcome: 0, route: "direct", size: "1", allowAdd: false, pass: "2026-12-24T01-00-00-000Z-chain100" };
  const sent = { ...old, id: "sent", startedAt: old.createdAt };
  // of one that was cut off before it sent anything the chain says so; what another has signed can still go through
  const items = [old, { ...old, id: "cut off", startedAt: old.createdAt }, sent, { ...old, id: "from chat", pass: undefined }, { ...old, id: "other chain", chain: 10 }];
  copy.write("agents/opus/.queue/pending.jsonl", items.map((i) => JSON.stringify(i) + "\n").join(""));
  const step = [{ run: { at: old.createdAt, kind: "trade", item: sent, chain: 100, wallet: YOURS } }, { step: 0, at: old.createdAt, label: "swap", to: RAIN, does: "0x12345678", chain: 100, wallet: YOURS, nonce: 3 }, { step: 0, hash: "0x" + "cd".repeat(32) }];
  copy.write("agents/opus/.queue/steps/sent.jsonl", step.map((l) => JSON.stringify(l) + "\n").join(""));
  ai.set({ work: "report" });
  const r = await pass();
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(lines(".queue/pending.jsonl").map((q) => q.id), ["from chat", "other chain"], r.all);
  assert.deepEqual(lines(".queue/executed.jsonl").map((q) => [q.id, q.status]), [["sent", "unverified"], ["old", "stale"], ["cut off", "stale"]], r.all);
});

test("npm run approve passes over what the queue holds on a chain that nobody knows", { timeout: 600_000 }, async () => {
  const pending = readFileSync(file(".queue/pending.jsonl"), "utf8");
  try {
    copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify({ id: "lost", createdAt: new Date().toISOString(), agent: "opus", chain: 999, market: RAIN, outcome: 0, route: "direct", size: "1", allowAdd: false }) + "\n");
    const r = await copy.start("approve", ["--dry-run"], env);
    assert.deepEqual([r.status, r.out.trim().split("\n").pop(), r.err], [0, "No trade is waiting for your approval.", ""]);
  } finally {
    copy.write("agents/opus/.queue/pending.jsonl", pending);
  }
});

test("what a power cut has left half done is found out before the pass begins, and is the first thing that its AI is told", { timeout: 600_000 }, async () => {
  const [startedAt, sets] = [new Date(Date.now() - 600_000).toISOString(), 2n * 10n ** 18n];
  const cut: Item = { id: "cut", createdAt: startedAt, startedAt, agent: "opus", wallet: YOURS, chain: 100, market: RAIN, outcome: 0, route: "split", size: "2", allowAdd: false };
  const tokens = [1, 2, 3].map((i) => addr(0xb1 * 100 + i)), split = { label: "split 2 sDAI into complete sets", to: RAIN, does: "0x12345678" };
  // as the trade wrote it down, step by step
  const journal = [
    { run: { at: startedAt, kind: "trade", item: cut, chain: 100, wallet: YOURS } },
    { plan: [split, { label: "sell No", to: RAIN, does: "0x87654321" }] },
    { step: 0, at: startedAt, ...split, chain: 100, wallet: YOURS, nonce: 3 },
    { step: 0, hash: "0x" + "ab".repeat(32) },
    { step: 0, is: "done", changes: Object.fromEntries([[SDAI.toLowerCase(), String(-sets)], ...tokens.map((t) => [t.toLowerCase(), String(sets)])]) },
  ];
  copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify(cut) + "\n");
  copy.write("agents/opus/.queue/steps/cut.jsonl", journal.map((l) => JSON.stringify(l) + "\n").join(""));
  rpc.wallet(100, YOURS, { coin: "1", tokens: { [SDAI]: "13", ...Object.fromEntries(tokens.map((t) => [t, "2"])) } });
  ai.set({ work: "report" });
  ai.fresh();
  const r = await pass();
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(lines(".queue/executed.jsonl").filter((q) => q.id === "cut").map((q) => q.status), ["partial"], r.all);
  const facts = ai.calls().find((c) => c.prompt)!.prompt!.replace(/\r/g, "").split("## The facts of this pass\n")[1];
  assert.match(facts.trimStart(), /^- \*\*HALF DONE: decide about this first\.\*\* .+ Because of it the wallet holds 2 "Yes", 2 "No" and 2 Invalid, which is not the position that was decided\./);
});

test("a position is told of once: of two markets with the same tokens the one on the list is it, and one that was taken off it stays as long as something is in it", { timeout: 600_000 }, async () => {
  const tokenOf = (market: `0x${string}`, i: number) => rpc.tokenOf(100, market, i), before = readFileSync(path.join(copy.root, "markets.json"), "utf8");
  rpc.market(100, TWIN, { marketName: "Will it rain?", wrappedTokens: [0, 1, 2].map((i) => tokenOf(RAIN, i)) });
  rpc.market(100, SNOW, { marketName: "Will it snow?" });
  rpc.wallet(100, YOURS, { coin: "1", nonce: 5, tokens: { [SDAI]: "13", [tokenOf(RAIN, 0)]: "2", [tokenOf(SNOW, 1)]: "3" } });
  try {
    copy.write("markets.json", JSON.stringify({ markets: [onList(TWIN, "Will it rain?", false), onList(RAIN, "Will it rain?", true), onList(SNOW, "Will it snow?", false)] }));
    ai.set({ work: "report" });
    ai.fresh();
    const r = await pass(), facts = ai.calls().find((c) => c.prompt)?.prompt!.replace(/\r/g, "").split("## The facts of this pass\n")[1] ?? "";
    assert.deepEqual([...facts.matchAll(/^ {4}- ("Will it .*?")\n {6}`(0x\w+)`/gm)].map((m) => [m[1], m[2]]), [['"Will it rain?"', RAIN], ['"Will it snow?"', SNOW]], r.all + facts);
    const status = await copy.start("status", [], env);
    assert.match(status.out, /^ *Gnosis: 13 sDAI [^\n]* and something in 2 markets$/m, status.out + status.err);
  } finally {
    copy.write("markets.json", before);
  }
});

test("what a person can collect is told after a pass, but not what comes to less than a cent; that it could not be read is never told as if there was nothing, there and by npm run approve", { timeout: 600_000 }, async () => {
  ai.set({ work: "report" });
  const won = await pass({ COLLECT: SNOW });
  assert.match(won.out, /^APPROVE {2}1 resolved market to collect\. Run `npm run approve` /m, won.all);
  const r = await pass({ NO_INDEX: "1", COLLECT: SNOW, SPECK: "1" });
  assert.match(r.out.replace(/\r/g, ""), /\nAPPROVE {2}nothing waits for your approval: this pass decided no trade\.\n {9}It could not be read everywhere whether you have something to collect \(Seer's public index did not answer: HTTP 503\)\. The next pass looks again\.\n/);
  const pending = readFileSync(file(".queue/pending.jsonl"), "utf8");
  try {
    copy.write("agents/opus/.queue/pending.jsonl", "");
    const asked = await copy.start("approve", ["--dry-run"], { ...env, NO_INDEX: "1" });
    assert.deepEqual([asked.status, asked.out.trim().split(/\r?\n/).slice(-2)], [8, ["No trade is waiting for your approval.", "Whether something has settled for you could not be read on Gnosis just now. Try again in a few minutes."]], asked.out + asked.err);
  } finally {
    copy.write("agents/opus/.queue/pending.jsonl", pending);
  }
});

test("an AI that is not done in time is ended, and the record says that it was the time", { timeout: 600_000 }, async () => {
  rmSync(file(".passes"), { recursive: true, force: true });
  ai.set({ work: "hang" });
  const r = await pass({ PASS_TIMEOUT_MIN: "0.1" });
  const [folder] = readdirSync(file(".passes")).filter((f) => f.endsWith("chain100"));
  const result = JSON.parse(readFileSync(file(".passes/" + folder + "/result.json"), "utf8"));
  assert.deepEqual([r.status, result.status, !!result.exitedAt], [1, "out of time", true], r.all);
  assert.match(r.err, /^PASS {5}its 0\.1 minutes are over: ending the model and everything it started\.$/m);
  assert.match(r.out, /^The model was not done in time, so it decided nothing, and the queue is NOT executed this round\./m);
});

test("an AI that leaves a program running does not keep its pass open: the turn of the next agent comes at once", { timeout: 600_000 }, async () => {
  rmSync(file(".passes"), { recursive: true });
  ai.set({ work: "leaves" });
  const r = await pass();
  const left = Number(/left (\d+)/.exec(r.out)?.[1]);
  try {
    assert.equal(r.status, 0, r.all);
    assert.doesNotThrow(() => process.kill(left, 0), "it runs for two minutes, and the pass is over: " + r.all);
    const [folder] = readdirSync(file(".passes")).filter((f) => f.endsWith("chain100"));
    const result = JSON.parse(readFileSync(file(".passes/" + folder + "/result.json"), "utf8"));
    assert.deepEqual([result.status, !!result.exitedAt], ["finished", true]);
  } finally {
    process.kill(left);
  }
});
