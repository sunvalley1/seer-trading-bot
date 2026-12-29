import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { codeCopy } from "./code-copy.js";

// the modules of a copy, so that agents/ and the keys are in a temporary folder
const copy = codeCopy();
test.after(() => copy.remove());
process.env.SEER_BOT_HOME = path.join(copy.root, "keys");
for (const name of ["PRIVATE_KEY", "LIQUIDITY_WALLET", "SEER_AGENT"]) delete process.env[name];
const from = <T>(file: string) => import(pathToFileURL(path.join(copy.root, "src", file)).href) as Promise<T>;
const { makeMissingWallets, requireOwnWallets, saveAgentSettings, sharedWallet, takeRecords, takeWaiting, walletAddress, walletOf } = await from<typeof import("../src/agent-wallets.js")>("agent-wallets.ts");
const { agentSettings } = await from<typeof import("../src/env.js")>("env.ts");
const { AGENTS } = await from<typeof import("../src/agents.js")>("agents.ts");
const { canSignFor, loadBotKey, newBotKeys } = await from<typeof import("../src/botkey.js")>("botkey.ts");
const { recordSpend, spentLastDay } = await from<typeof import("../src/limits.js")>("limits.ts");
const { queueOf } = await from<typeof import("../src/queue-file.js")>("queue-file.ts");
const { roundIsOver } = await from<typeof import("../src/records.js")>("records.ts");
const { beginRun, openRuns } = await from<typeof import("../src/steps.js")>("steps.ts");

const A = "0x" + "11".repeat(20);

test("a wallet address that cannot be right is refused, with what is wrong", () => {
  assert.equal(walletAddress(' "0xd8da6bf26964af9d7eed9e03e53415d37aa96045" '), "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
  assert.throws(() => walletAddress("0x1234"), /^Error: That is not a wallet address/);
  // the capital letters are a checksum: this one has one letter in the wrong case, as a slip of the pen would
  assert.throws(() => walletAddress("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046"), /typing mistake in the wallet address 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046\. Copy it again/);
});

test("an agent's file keeps what else is in it, and two agents with one wallet are refused by name", () => {
  saveAgentSettings("sol", { codexHome: "D:/codex-two" });
  saveAgentSettings("sol", { wallet: A });
  assert.deepEqual(agentSettings("sol"), { codexHome: "D:/codex-two", wallet: A });
  assert.equal(walletOf("sol"), A);
  assert.equal(walletOf("opus"), undefined);
  requireOwnWallets();
  saveAgentSettings("astra", { wallet: A });
  assert.throws(() => requireOwnWallets(), /^Error: Astra and Sol have the same wallet, 0x1{40}\. Each agent needs one of its own: take it out of agents\/sol\/agent\.json, then run npm start\.$/);
  assert.throws(() => makeMissingWallets(AGENTS), /have the same wallet/, "and none is made before that is settled");
  // each spends within limits of its own, so where the money leaves it is asked once more
  assert.match(sharedWallet("sol", A.toUpperCase().replace("X", "x")) ?? "", /^Astra and Sol have the same wallet/);
  assert.equal(sharedWallet("opus", "0x" + "22".repeat(20)), undefined);
  Object.assign(process.env, { BOT_MODE: "budget", MAX_TRADE: "5", MAX_DAILY: "10", LIQUIDITY_WALLET: A });
  try {
    assert.throws(() => recordSpend({ chain: 100, market: A, route: "direct", size: 1, usd: 1 }), /^Error: The wallet 0x1{40} is Astra's, and only that agent sends from it, within its own limits\. Add this: --agent astra$/, "a command without --agent has a third ledger");
    assert.equal(spentLastDay(), 0);
  } finally {
    for (const name of ["BOT_MODE", "MAX_TRADE", "MAX_DAILY", "LIQUIDITY_WALLET"]) delete process.env[name];
  }
  // nobody can run as an agent whose file is damaged, so it keeps no other from working
  writeFileSync(path.join(copy.root, "agents", "astra", "agent.json"), "{");
  assert.equal(sharedWallet("sol", A), undefined);
  for (const id of ["astra", "sol"]) writeFileSync(path.join(copy.root, "agents", id, "agent.json"), "{}");
});

test("every agent gets a wallet with a key of its own, once; the wallet of an old one-bot folder goes to the first", { skip: process.platform !== "win32" && "Windows data protection only" }, () => {
  const [{ address: old }] = newBotKeys(1);
  copy.write(".queue/spend.jsonl", '{"at":"2026-12-23T00:00:00.000Z","size":1,"usd":3}\n');
  copy.write(".queue/pending.jsonl", '{"id":"waits"}\n');
  const made = makeMissingWallets(AGENTS.filter((a) => a.id !== "sol"), old.toLowerCase());
  assert.deepEqual(made.map((m) => [m.agent.id, m.tookOver]), [["opus", true], ["fable", false], ["astra", false]]);
  assert.equal(made[0].wallet, old);
  assert.equal(new Set(made.map((m) => m.wallet)).size, 3);
  for (const m of made) {
    assert.equal(walletOf(m.agent.id), m.wallet);
    assert.equal(privateKeyToAccount(loadBotKey(m.wallet)).address, m.wallet);
    const file = readFileSync(path.join(copy.root, "agents", m.agent.id, "agent.json"), "utf8");
    assert.ok(!/[0-9a-f]{64}/i.test(file), "never a key");
  }
  assert.match(readFileSync(path.join(copy.root, "agents/opus/.queue/spend.jsonl"), "utf8"), /"usd":3/, "what was spent today still counts");
  assert.deepEqual([queueOf("opus").pending(), queueOf(undefined).pending()], [[{ id: "waits" }], []], "and what waited still waits");
  assert.equal(existsSync(path.join(copy.root, "agents/fable/.queue")), false);
  // again, with the fourth agent: only that one gets a new wallet, and the old one is taken
  const more = makeMissingWallets(AGENTS, old);
  assert.deepEqual(more.map((m) => [m.agent.id, m.tookOver]), [["sol", false]]);
  assert.notEqual(more[0].wallet, old);
  assert.deepEqual(makeMissingWallets(AGENTS, old), []);
});

test("what waited since the folder was one bot, and a trade that was cut off then, go to an agent once, and not while somebody is still at it", () => {
  const item = (id: string, more: object = {}) => ({ id, createdAt: "2026-12-27T08:00:00.000Z", chain: 100 as const, market: A, outcome: 0, route: "direct" as const, size: "1", allowAdd: false, wallet: A, ...more });
  const all = [item("one"), item("two", { startedAt: "2026-12-27T08:01:00.000Z" })], ids = (id: string | undefined) => queueOf(id).pending().map((i) => i.id);
  for (const i of all) queueOf(undefined).add(i);
  const run = beginRun(all[1]), lock = path.join(copy.root, ".queue", "execute.lock");
  const records = () => [readFileSync(path.join(copy.root, "agents/fable/.queue/spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).usd), queueOf("fable").executed().map((e) => [e.id, e.status])];
  writeFileSync(lock, process.pid + " " + new Date().toISOString());
  takeRecords("fable");
  // what the one at work still pays, and what becomes of the trade that it is at
  appendFileSync(path.join(copy.root, ".queue/spend.jsonl"), '{"at":"2026-12-27T08:02:00.000Z","chain":100,"coin":2,"usd":2,"fee":"0x1"}\n');
  queueOf(undefined).file({ ...item("three"), executedAt: "2026-12-27T08:03:00.000Z", status: "partial" });
  takeWaiting("fable");
  assert.deepEqual([ids(undefined), ids("fable"), existsSync(run), records()], [["one", "two"], [], true, [[3], []]], "a window with npm run approve is open");
  rmSync(lock);
  takeWaiting("fable");
  assert.deepEqual([ids(undefined), ids("fable"), openRuns().length, openRuns("fable").map((r) => r.item?.id)], [[], ["one", "two"], 0, ["two"]]);
  assert.deepEqual(records(), [[3, 2], [["three", "partial"]]], "it counts for the day, and half a trade is not forgotten");
  // the PC went off between the two files: what is in both is there once
  queueOf(undefined).add(all[0]);
  takeWaiting("fable");
  assert.deepEqual([ids(undefined), ids("fable"), records()], [[], ["one", "two"], [[3, 2], [["three", "partial"]]]]);
  // an agent that has records of its own, and none of those, keeps them as they are
  queueOf("sol").file({ ...item("four"), executedAt: "2026-12-27T08:04:00.000Z", status: "done" });
  takeRecords("sol");
  assert.deepEqual(queueOf("sol").executed().map((e) => e.id), ["four"]);
});

test("a trade of a pass goes to an agent when the pass has decided, and the pass with it: without its report the trade would wait for ever", () => {
  const at = new Date(Date.now() - 60_000), pass = at.toISOString().replace(/[:.]/g, "-") + "-chain100", folder = ".passes/" + pass + "/", result = (more: object) => copy.write(folder + "result.json", JSON.stringify({ status: "running", pid: process.pid, ...more }));
  const ids = (id: string | undefined) => queueOf(id).pending().map((i) => i.id), over = () => roundIsOver("sol", 100, new Date(at.getTime() - 1));
  queueOf(undefined).add({ id: "of a pass", createdAt: at.toISOString(), chain: 100, market: A, outcome: 0, route: "direct", size: "1", allowAdd: false, wallet: A, pass });
  result({});
  takeWaiting("sol");
  assert.deepEqual([ids(undefined), ids("sol"), over()], [["of a pass"], [], false], "it has not decided");
  copy.write(folder + "report.md", "# I think so");
  takeWaiting("sol");
  assert.deepEqual([ids(undefined), ids("sol")], [["of a pass"], []], "it has, and its own program is still there and sends it");
  result({ status: "finished", exitedAt: new Date().toISOString() });
  takeWaiting("sol");
  assert.deepEqual([ids(undefined), ids("sol"), over()], [[], ["of a pass"], true], "it counts as the agent's look at that chain");
  assert.equal(readFileSync(path.join(copy.root, "agents/sol", folder, "report.md"), "utf8"), "# I think so");
});

test("a person's own wallet, for which there is no key here, is never given to an agent", () => {
  writeFileSync(path.join(copy.root, "agents", "opus", "agent.json"), "{}");
  assert.equal(canSignFor(A), false);
  if (process.platform !== "win32") return;
  const [made] = makeMissingWallets(AGENTS.slice(0, 1), A);
  assert.equal(made.tookOver, false);
  assert.notEqual(made.wallet, A);
});
