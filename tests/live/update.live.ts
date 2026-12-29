/**
 * A folder of an older version that its owner updates with `git pull`, on the test chain (tests/live/chain): what it has in its .env, its
 * queue and its records, its wallet, its scheduled task and its shortcut go on working, and `npm start` makes the four agents of it. The old
 * version is taken out of the history of this repository, and what it does here is done by its own code. No money moves.
 *
 * SEER_TEST_UPDATE has the link of a market, and after a space the old commit where that is not the public one. SHOW=1 prints everything.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isAddressEqual, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { resolveMarkets } from "../../src/market-ref.js";
import type { Executed, Item } from "../../src/queue-file.js";
import { removeFolder } from "../code-copy.js";
import { fakeAis } from "../fake-ai.js";
import type { Person } from "./chain/person.js";
import { startTestNet, type TestNet } from "./chain/server.js";
import { say, words } from "./scene.js";

const [LINK, OLD = "b72993e"] = (process.env.SEER_TEST_UPDATE ?? "").split(/\s+/).filter(Boolean), HERE = fileURLToPath(new URL("../..", import.meta.url));
const git = (folder: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd: folder, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, "git " + args.join(" ") + "\n" + r.stdout + r.stderr);
  return r.stdout.trim();
};

/** The old version in a folder of its own, as somebody has it who got it with git. */
function oldFolder() {
  const root = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), "seer-update-")), branch = git(HERE, "rev-parse", "HEAD");
  git(HERE, "clone", "-q", "--no-checkout", HERE, root);
  git(root, "checkout", "-q", "-B", "main", OLD);
  symlinkSync(path.join(HERE, "node_modules"), path.join(root, "node_modules"), "junction");
  const write = (file: string, text: string) => (mkdirSync(path.dirname(path.join(root, file)), { recursive: true }), writeFileSync(path.join(root, file), text));
  // no window opens here, and what one would say is written down; this file is the same in both versions
  write("scripts/notify.ps1", "param([string]$Title, [string]$Message)\nAdd-Content -LiteralPath (Join-Path $PSScriptRoot 'shown.txt') -Encoding UTF8 -Value ($Title + ': ' + $Message)\n");
  return { root, write, remove: () => removeFolder(root), /** what a person does to get the new version */ update: () => git(root, "pull", "-q", "--ff-only", "origin", branch) };
}

/** What nothing here may touch: the desktop and the scheduled tasks of this PC. */
function keepOff({ root, write }: ReturnType<typeof oldFolder>): void {
  write("scripts/approve-shortcut.ps1", "exit 0\n");
  const task = JSON.stringify(path.join(root, "the-task"));
  write("src/schedule.ts", `import { existsSync, rmSync, writeFileSync } from "node:fs";
export const ON_WINDOWS = true;
export const turnScheduleOn = (): { trouble?: string; plain?: boolean } => (writeFileSync(${task}, ""), {});
export const turnScheduleOff = (): string | undefined => void rmSync(${task}, { force: true });
export const scheduleNow = (): { on: boolean; next?: Date; last?: Date } | undefined => ({ on: existsSync(${task}) });
`);
}

async function begin(net: TestNet, chain: 1 | 10 | 100 | 8453) {
  const old = oldFolder(), bot = await net.bot({ chain, folder: old }), at = (...p: string[]) => path.join(old.root, ...p);
  for (const k of ["PRIVATE_KEY", "LIQUIDITY_WALLET", "BOT_MODE", "CHAIN_ID", "SIGNER_PORT"]) delete bot.env[k];
  const ai = fakeAis(at("ai"), { claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, work: "report" }), { HOME: _h, USERPROFILE: _u, ...theirs } = ai.env;
  for (const k of Object.keys(bot.env)) if (/^path$/i.test(k)) delete bot.env[k];
  Object.assign(bot.env, theirs);
  const told = (line: string, status: number | null, out: string) => {
    if (process.env.SHOW) console.log("\n$ " + line + "   (exit " + status + ")\n" + out);
    console.log("@ " + line + "   exit " + status);
    assert.doesNotMatch(out, /^ +at .+:\d+:\d+\)?$/m, "no stack trace");
    return out.replaceAll("\r", "");
  };
  const run = async (line: string, status: number | number[] = 0, o: Person = {}): Promise<string> => {
    const [name, ...args] = words(line), r = await bot.run(name === "start" ? "src/start.ts" : name, args, { minutes: 60, ...o }), out = told("npm run " + line, r.status, r.out);
    assert.ok([status].flat().includes(r.status!), line + " ended with " + r.status + "\n" + r.out);
    return out;
  };
  /** The scheduled task of the old version: this file, without a word more. What it did stands in the log. */
  const task = async (): Promise<string> => {
    const log = at(".passes", "scheduler.log"), was = existsSync(log) ? readFileSync(log, "utf8").length : 0, { spawn } = await import("node:child_process");
    const child = spawn("cmd.exe", ["/d", "/c", "scripts\\run-cycle.cmd"], { cwd: old.root, env: bot.env, stdio: "ignore", windowsHide: true }), status = await new Promise<number | null>((done) => child.on("close", done));
    return told("scripts\\run-cycle.cmd", status, existsSync(log) ? readFileSync(log, "utf8").slice(was) : "");
  };
  const lines = <T>(...p: string[]): T[] => (existsSync(at(...p)) ? readFileSync(at(...p), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
  const holds = async (wallet: Address, token: Address) => Number((await net.holdings(chain, wallet)).find((h) => isAddressEqual(h.token, token))?.amount ?? 0n) / 1e18;
  return { old, bot, at, ai, run, task, lines, holds, setting: (name: string) => new RegExp("^" + name + "=(.*)$", "m").exec(readFileSync(at(".env"), "utf8"))?.[1].trim() };
}
/** In seconds: whatever the time is now, another round is due then, because they begin at 11:00 and 21:00. With 12 hours that was not so late in the evening. */
const NEXT_ROUND = 14 * 3600;
const skip = LINK ? false : "name a market in SEER_TEST_UPDATE", slow = { timeout: 3 * 3600_000, skip };

test("a bot of the old version with a small wallet of its own: git pull, its scheduled task, and then four agents", slow, async () => {
  const [m] = await resolveMarkets(LINK), { chainId: chain, address: market } = m, net = await startTestNet();
  try {
    const b = await begin(net, chain), numbers = ["--own", "0=0.96", "--weight", "1", "--bankroll", "20"];
    const add = (outcome: number, size: string, ...more: string[]) => [market, "--chain", String(chain), "--outcome", String(outcome), "--route", "direct", "--size", size, "--note", "I think so", ...more];
    // ---- the old version, by its own code
    await b.run("setup --mode budget --markets " + market + " --chain " + chain + " --bankroll 20 --max-trade 5 --max-daily 10 --ai claude --schedule no");
    const wallet = b.setting("LIQUIDITY_WALLET") as Address, [yes, no] = (await net.read(chain, market, "wrappedOutcome(uint256) returns (address wrapped1155, bytes data)", ["0"]).then(async (x) => [x, await net.read(chain, market, "wrappedOutcome(uint256) returns (address wrapped1155, bytes data)", ["1"])])).map((x) => (x as unknown as [Address])[0]);
    await net.fund(chain, wallet, { cash: "20", gas: chain === 100 ? "0.2" : "0.01" });
    b.ai.set({ work: "trade", queue: [add(0, "0.5")] });
    await b.run("pass --execute");
    const first = await b.holds(wallet, yes);
    assert.ok(first > 0, "the old version has bought outcome 0");
    await b.run("queue " + ["add", ...add(1, "1")].map((w) => (/\s/.test(w) ? '"' + w + '"' : w)).join(" "));
    assert.equal(b.lines<Item>(".queue", "pending.jsonl").length, 1);
    console.log("@ the old version: " + say(first) + " tokens of outcome 0, one trade waits, and its settings are " + ["BOT_MODE", "PASS_MARKET_LIST", "PASS_COMMAND", "CYCLE_STARTS"].map((n) => n + "=" + b.setting(n)).join("  "));

    // ---- git pull, and the scheduled task goes on as it was
    b.old.update();
    keepOff(b.old);
    net.jump(NEXT_ROUND);
    b.ai.set({ work: "trade", queue: [add(0, "0.5", ...numbers, "--allow-add")] });
    const did = await b.task(), done = b.lines<Executed>(".queue", "executed.jsonl");
    assert.deepEqual(done.map((x) => x.outcome + " " + x.status), ["0 done", "1 stale", "0 done"], did);
    const more = await b.holds(wallet, yes);
    assert.ok(more > first, "it has bought more");
    assert.equal(await b.holds(wallet, no), 0, "and not what waited since hours without a word about why");
    assert.equal(await b.task(), "", "half an hour later there is nothing to do");
    const list = JSON.parse(readFileSync(b.at("markets.json"), "utf8")) as { markets: Array<{ address: string; active: boolean }> };
    assert.deepEqual(list.markets.map((x) => [x.address, x.active]), [[market, true]], "the market is on the list now");
    for (const line of ["status", "whoami", "queue list", "wallet", "portfolio --chain " + chain, "markets"]) await b.run(line);

    // ---- npm start, as the guide says it: four agents, and the wallet that is there is that of the first
    const began = await b.run("start");
    assert.equal(b.setting("AGENTS"), "opus,fable,astra,sol", began);
    const wallets = ["opus", "fable", "astra", "sol"].map((id) => JSON.parse(readFileSync(b.at("agents", id, "agent.json"), "utf8")).wallet as Address);
    assert.ok(isAddressEqual(wallets[0], wallet) && new Set(wallets).size === 4, began);
    b.ai.set({ work: "report" });
    await b.run("cycle --execute --scheduled");
    const status = await b.run("status");
    assert.match(status, /Opus/);
    await b.run("cycle --execute --scheduled");
    await b.run("stop");
    // the position that the old version bought is Opus's now, and the way out of it is found
    const out = await b.run("wallet withdraw --to " + privateKeyToAccount(generatePrivateKey()).address, [0, 1], { answers: ["SEND"] }), exit = /npm run (unwind) -- (.*)$/m.exec(out)?.slice(1).join(" ");
    assert.ok(exit, out);
    await b.run(exit);
    assert.equal(await b.holds(wallet, yes), 0, "it is sold");
  } finally {
    await net.stop();
  }
});

test("a bot of the old version that asks a person each time: what waited before git pull can be approved after it", slow, async () => {
  const [m] = await resolveMarkets(LINK), { chainId: chain, address: market } = m, net = await startTestNet();
  try {
    const b = await begin(net, chain), me = b.bot.address, numbers = ["--own", "0=0.96", "--weight", "1", "--bankroll", "20"];
    const add = (outcome: number, size: string, ...more: string[]) => [market, "--chain", String(chain), "--outcome", String(outcome), "--route", "direct", "--size", size, "--note", "I think so", ...more];
    await net.fund(chain, me, { cash: "20", gas: chain === 100 ? "0.2" : "0.01" });
    await b.run("setup --mode approve --wallet " + me + " --markets " + market + " --chain " + chain + " --bankroll 20 --max-trade 5 --ai claude --schedule no --shortcut no");
    b.ai.set({ work: "trade", queue: [add(0, "0.5")] });
    await b.run("pass --execute");
    assert.equal(b.lines<Item>(".queue", "pending.jsonl").length, 1, "it waits for the person");

    b.old.update();
    keepOff(b.old);
    const [yes] = (await net.read(chain, market, "wrappedOutcome(uint256) returns (address wrapped1155, bytes data)", ["0"])) as unknown as [Address];
    const asked = await b.run("approve", 0, { answers: ["y"] });
    assert.deepEqual(b.lines<Executed>(".queue", "executed.jsonl").map((x) => x.status), ["done"], asked);
    const first = await b.holds(me, yes);
    assert.ok(first > 0, "what the person said yes to is bought");

    net.jump(NEXT_ROUND);
    b.ai.set({ work: "trade", queue: [add(0, "0.5", ...numbers, "--allow-add")] });
    const did = await b.task();
    assert.equal(b.lines<Item>(".queue", "pending.jsonl").length, 1, did);
    assert.match(readFileSync(b.at("scripts", "shown.txt"), "utf8").trim().split("\n").at(-1)!, /1 trade/, "a notification says that one waits");
    // before it is approved, npm start is typed: the program that ran it stays, and what waits is not lost
    const began = await b.run("start");
    assert.deepEqual([b.setting("AGENTS"), b.setting("BOT_MODE"), b.setting("LIQUIDITY_WALLET")], ["opus", "approve", me], began);
    await b.run("status");
    const again = await b.run("approve", 0, { answers: ["y"] });
    assert.ok((await b.holds(me, yes)) > first, again);
  } finally {
    await net.stop();
  }
});
