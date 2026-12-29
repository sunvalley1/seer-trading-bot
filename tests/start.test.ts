/**
 * The way of a person, or of the AI assistant that types for them, from an empty folder to a running bot and back, on a copy of
 * the code: the AI programs, the endpoint and the schedule are made up, the wallets and their encrypted keys are real.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeCopy } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { fakeLinks } from "./fake-links.js";
import { addr, fakeRpc, QUESTION } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(3);
const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const RAIN = addr(0xb1);
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
const FLOOD = addr(0xb5);
rpc.market(100, FLOOD, { marketName: "Will there be a flood?", questions: [{ ...QUESTION, min_bond: 5000n * 10n ** 18n }] });
const WEATHER = [addr(0xb2), addr(0xb3), addr(0xb4)];
for (const a of WEATHER) rpc.market(100, a);
const copy = codeCopy();
const links = fakeLinks(copy.root);
const [CONTEST, SLOW, LAB] = ["https://deep.seer.pm/contests/weather", "https://deep.seer.pm/contests/slow", "https://seer-lab.netlify.app/s/rain1"];
const NOTE = "2 of its 5 markets are left out: they have no money in their pools.";
links.means(CONTEST, WEATHER.map((address, i) => ({ chainId: 100, address, kind: "market", site: "deep", name: "Will it?", link: "", group: { id: "deep:weather", name: "The weather" }, ...(i ? {} : { note: NOTE }) })));
links.means(LAB, [{ chainId: 100, address: RAIN, kind: "market", site: "lab", name: "Will it rain?", link: "", note: "Nobody has made a pool for this market, so nothing can be traded." }]);
links.fails(SLOW, "Not everything this link stands for could be read just now, so nothing was taken. Try again in a few minutes.", true);
const ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } });
test.after(async () => {
  await rpc.close();
  copy.remove();
});
copy.write(".env.example", readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.example"), "utf8"));
// Task Scheduler belongs to the person: a file stands for the task
copy.write(
  "src/schedule.ts",
  `import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const task = ${JSON.stringify(path.join(copy.root, "the-task"))};
export const ON_WINDOWS = true;
export const turnScheduleOn = (): { trouble?: string; plain?: boolean } => (writeFileSync(task, ""), {});
export const turnScheduleOff = (): string | undefined => void rmSync(task, { force: true });
export const scheduleNow = (): { on: boolean; next?: Date; last?: Date } | undefined => {
  const last = existsSync(task) ? readFileSync(task, "utf8") : "";
  return { on: existsSync(task), last: last ? new Date(last) : undefined };
};
`,
);
const scheduled = () => existsSync(path.join(copy.root, "the-task"));
const env = { ...ai.env, ...rpc.env };
const run = (script: string, ...args: string[]) => copy.start(script, args, env);
const keys = () => (existsSync(path.join(copy.root, "keys")) ? readdirSync(path.join(copy.root, "keys")).filter((f) => f.endsWith(".key")) : []);
const walletOf = (id: string) => JSON.parse(readFileSync(path.join(copy.root, "agents", id, "agent.json"), "utf8")).wallet as string;

const windows = { timeout: 1_800_000, skip: process.platform !== "win32" && "the keys are encrypted by Windows" };

test("from the first npm start to a bot that runs, without a keyboard", windows, async (t) => {
  await t.test("without a link nothing is made: the assistant gets the question for the person, and the command that follows", async () => {
    const r = await run("start");
    assert.equal(r.status, 2, r.out + r.err);
    assert.equal(r.err.trim(), "Ask the person for the link of the Seer market to trade, then run: npm start -- --market <link>");
    assert.equal(r.out, "");
    assert.deepEqual([existsSync(path.join(copy.root, ".env")), keys(), scheduled()], [false, [], false]);
  });

  await t.test("somebody pastes the key or the secret words of a wallet, or the sign-in of an AI, instead of a link: they are not shown again, and not looked up", async () => {
    const key = "c4".repeat(32), words = "abandon ability able about above absent absorb abstract absurd abuse access accident", claude = "sk-ant-oat01-" + "c4c4c4-Z".repeat(9);
    for (const line of [["start", "--market", "0x" + key], ["start", key], ["start", "--market", ...words.split(" ")], ["start", "--market", claude], ["markets", "remove", "0x" + key], ["markets", "remove", claude]]) {
      const [command, ...args] = line;
      const r = await run(command, ...args);
      assert.ok(r.status === 1 || r.status === 2, r.out + r.err);
      assert.doesNotMatch(r.out + r.err, /c4c4c4|abandon/, line[0]);
      assert.match(r.out + r.err, !args.includes(claude) ? /Never paste/ : command === "start" ? /That looks like a sign-in or a key of Claude or ChatGPT/ : /The bot does not trade that, so nothing was changed/);
    }
  });

  await t.test("the link is all it needs, also when it is typed again too early: wallets, limits, schedule, and what to send where", async () => {
    // an assistant that waits no longer tries again while the first one is still at work
    const both = await Promise.all([1, 2].map(() => run("start", "--market", RAIN, FLOOD, "--chain", "gnosis", "--agents", "opus,fable")));
    const [opus, fable] = [walletOf("opus"), walletOf("fable")];
    assert.notEqual(opus, fable);
    for (const r of both) {
      assert.equal(r.status, 0, r.out + r.err);
      assert.ok(r.out.includes("Opus    " + opus) && r.out.includes("Fable   " + fable), "somebody may send money to any address that was shown: " + both.map((b) => b.out).join("\n"));
    }
    const r = both.find((b) => !b.out.includes("Another npm start or npm stop is at work"))!;
    assert.deepEqual(keys().map((f) => f.toLowerCase()).sort(), [opus, fable].map((w) => w.toLowerCase() + ".key").sort());
    for (const text of ['ok   "Will it rain?"   Gnosis, yes/no', "Opus    " + opus, "Fable   " + fable, "send each wallet 21 xDAI on Gnosis (20 to trade with and 1 for fees)", "npm stop", "npm run status"]) assert.ok(r.out.includes(text), text + "\n" + r.out);
    assert.match(r.out, /^  ok   "Will there be a flood\?"   Gnosis, yes\/no.*\r?\n +No new trades in it now\. Whoever answers this question at the oracle has to put at least 5000 xDAI behind the answer/m, "what only a person may decide is said at the very first start, too, when it stands in no file yet that the agents trade by themselves");
    assert.doesNotMatch(r.out + r.err, /(?<![0-9a-f])(0x)?[0-9a-f]{64}(?![0-9a-f])/i, "no key is ever shown");
    assert.ok(scheduled());
    const env = readFileSync(path.join(copy.root, ".env"), "utf8");
    for (const line of ["BOT_MODE=budget", "AGENTS=opus,fable", "MAX_TRADE=5", "MAX_DAILY=10", "BANKROLL_MAX=20"]) assert.match(env, new RegExp("^" + line + "$", "m"));
    assert.ok(!env.includes(opus), "a wallet belongs to its agent, not to the folder");
  });

  await t.test("nobody trades in the market now: it says so, and asks nobody for money that would lie idle", async () => {
    rpc.pools(false);
    const [r, status, wallet] = [await run("start", "--market", LAB), await run("status"), await run("wallet")];
    rpc.pools(true);
    assert.deepEqual([r.status, status.status, wallet.status], [0, 0, 0], r.err + status.err + wallet.err);
    assert.match(r.out, /^ +No new trades in it now\. Nobody has made a pool for this market, so nothing can be traded there\.\r?$/m);
    assert.equal(r.out.split("Nobody has made a pool").length, 3, "once in the list and once below the link, which says the same by itself: " + r.out);
    assert.match(r.out, /^On Gnosis nothing can be traded now, so no money is needed there yet\. To see when that changes: npm run status\r?$/m);
    assert.doesNotMatch(r.out, /To start trading|Send only/);
    for (const { out } of [status, wallet]) {
      assert.equal(out.split("Gnosis: nothing in the wallet yet. Nothing can be traded there now, so no money is needed yet").length, 3, out);
      assert.doesNotMatch(out, /To trade it needs|You have sent it/);
    }
  });

  await t.test("again, with the money there: the same wallets, nothing to send, and it says who is ready", async () => {
    const before = [walletOf("opus"), walletOf("fable")];
    for (const w of before) rpc.wallet(100, w, { coin: "1", tokens: { [SDAI]: "20" } });
    const r = await run("start");
    assert.equal(r.status, 0, r.out + r.err);
    assert.deepEqual([walletOf("opus"), walletOf("fable")], before);
    assert.match(r.out, /The bot trades:\s+"Will it rain\?" {3}Gnosis, yes\/no/);
    assert.ok(r.out.includes("Ready to trade: Opus on Gnosis ($20.00) and Fable on Gnosis ($20.00)") && !r.out.includes("To start trading, send"), r.out);
    const status = await run("status");
    assert.equal(status.status, 0, status.err);
    for (const text of ['"Will it rain?"', "every day at", "20 sDAI ($20.00) to trade with and 1 xDAI for fees", "sDAI is a savings dollar: ", "spent in the last 24 hours: nothing of $10"]) assert.ok(status.out.includes(text), text + "\n" + status.out);
    assert.equal(status.out.replaceAll("\r", "").split("\n         it has not looked at a market yet\n         it looks at Gnosis within half an hour\n").length, 3, "whoever has sent the money need not wait for the next round of the day: " + status.out);
    // its only market is one in which nothing can be traded now, a settled one for example: whoever has just read that does not read below it that all is ready
    rpc.pools(false);
    const rests = await run("start");
    rpc.pools(true);
    assert.equal(rests.status, 0, rests.out + rests.err);
    assert.match(rests.out, /^ +No new trades in it now\. Nobody has made a pool for this market/m);
    assert.match(rests.out, /^On Gnosis nothing can be traded now, so no money is needed there yet\. To see when that changes: npm run status\r?$/m);
    assert.doesNotMatch(rests.out, /Ready to trade|A round begins|To start trading/);
  });

  await t.test("the same at the keyboard: it says what that was, and asks again", async () => {
    const words = "abandon ability able about above absent absorb abstract absurd abuse access accident", claude = "sk-ant-oat01-" + "c4c4c4-Z".repeat(9);
    const r = await copy.start("start", [], { ...env, TYPED: ["0x" + "c4".repeat(32), words, claude, ""].join("|") }, "keyboard.ts"), said = r.out.replaceAll("\r", "");
    assert.equal(r.status, 0, said + r.err);
    assert.equal(said.match(/^That looks like the key or the secret words of a wallet\. Never paste those anywhere: .*Open its page in your browser and copy the address\.$/gm)?.length, 2, said);
    assert.equal(said.match(/^That looks like a sign-in or a key of Claude or ChatGPT\. .*Open its page in your browser and copy the address\.$/gm)?.length, 1, said);
    assert.doesNotMatch(said, /Looking up/);
  });

  await t.test("a private key in .env is a danger that is named, and never shown", async () => {
    const good = readFileSync(path.join(copy.root, ".env"), "utf8");
    copy.write(".env", good + "MY_WALLET=0x" + "ab".repeat(32) + "\nRPC_URL_1=https://rpc.example/?token=" + "cd".repeat(32) + "\n");
    for (const r of [await run("status"), await run("start")]) {
      assert.match(r.out, /^Danger {3}MY_WALLET in \.env looks like a private key, and the AIs that trade can read that file\. Take it out of there/m, r.out + r.err);
      assert.doesNotMatch(r.out + r.err, /abababab|cdcdcdcd/);
    }
    copy.write(".env", good);
  });

  await t.test("Windows starts the bot, but it never comes up: status does not say that it runs", async () => {
    copy.write("the-task", new Date(Date.now() - 20 * 60_000).toISOString());
    const dead = await run("status");
    assert.match(dead.out, /^Running {2}no: Windows started the bot (today|yesterday) at \d\d:\d\d, but it did not come up\. To repair that: npm start\./m);
    assert.doesNotMatch(dead.out, /within half an hour/);
    // four agents can be at work for hours: Windows passes over the starts meanwhile, and says that the last one was then
    copy.write(".passes/cycle.lock", process.pid + " " + new Date(Date.now() - 50 * 60_000).toISOString());
    const busy = (await run("status")).out;
    assert.match(busy, /^Running {2}every day at 11:00 and 21:00\. It is at work now; the next round begins (today|tomorrow) at \d\d:00\r?$/m);
    assert.equal(busy.split("its turn on Gnosis comes next; one agent works at a time").length, 3, busy);
    rmSync(path.join(copy.root, ".passes", "cycle.lock"));
    copy.write(".stopped", "");
    assert.deepEqual(await run("cycle", "--execute", "--scheduled"), { status: 0, out: "", err: "" }, "a run with nothing to do says nothing, but it was there");
    assert.equal((await run("cycle", "--execute")).out.trim(), "The bot is stopped. To start it again: npm start", "whoever types it is told");
    const why = "While Opus was at work this has changed: MAX_TRADE from 5 to 50. So nothing of what it decided is sent, and the bot is stopped. If that was you, type: npm start. If not, put it back before that. The limits: npm run setup";
    copy.write(".stopped", "2026-12-28T08:00:00.000Z\n" + why + "\n");
    assert.equal((await run("cycle", "--execute")).out.trim(), why, "and why, when it was no person who has stopped it");
    assert.equal((await run("pass", "--agent", "opus", "--chain", "100", "--execute")).out.trim().split(/\r?\n/).at(-1), "PASS     " + why);
    rmSync(path.join(copy.root, ".stopped"));
    assert.match((await run("status")).out, /^Running {2}every day at/m);
    copy.write("the-task", "");
  });

  assert.deepEqual([...new Set(rpc.refused)], []);
});

/** A bot with one market and two agents that have money. */
async function twoAgents(): Promise<void> {
  const made = await run("start", "--market", RAIN, "--chain", "gnosis", "--agents", "opus,fable");
  assert.equal(made.status, 0, made.out + made.err);
  for (const id of ["opus", "fable"]) rpc.wallet(100, walletOf(id), { coin: "1", tokens: { [SDAI]: "20" } });
}

test("a bot that runs, until npm stop: what is damaged or away", windows, async (t) => {
  await twoAgents();

  await t.test("the file of one agent is damaged: what the others have is shown all the same", async () => {
    const file = "agents/fable/agent.json";
    const good = readFileSync(path.join(copy.root, file), "utf8");
    copy.write(file, good.slice(0, 20));
    const r = await run("wallet", "--chain", "100");
    copy.write(file, good);
    assert.equal(r.status, 0, r.out + r.err);
    assert.equal(r.out.split("Fable is left out: agents/fable/agent.json is damaged and cannot be read.").length, 2, "once: " + r.out);
    assert.match(r.out, /^Opus +0x\w{40} .*\r?\n +Gnosis: 20 sDAI \(\$20\.00\) to trade with/m);
  });

  await t.test("the PC is offline: status goes on with what it knows, and says once what to do", async () => {
    const nowhere = Object.fromEntries(Object.entries(rpc.env).filter(([k]) => k.startsWith("RPC_URL")).map(([k]) => [k, "http://127.0.0.1:9"]));
    const status = await copy.start("status", [], { ...env, ...nowhere });
    assert.equal(status.status, 0, status.err);
    for (const [text, times] of [["Gnosis: did not answer, so it is not known now what the wallet holds there", 2], ["Check that this PC is online, then look again: npm run status", 1], ["it has not looked at a market yet", 2]] as const) assert.equal(status.out.split(text).length - 1, times, text + "\n" + status.out);
    assert.doesNotMatch(status.out, /it needs|nothing in the wallet/);
    // of several networks none answers: one sentence, and not what each of them "said" instead
    const list = readFileSync(path.join(copy.root, "markets.json"), "utf8"), [first] = JSON.parse(list).markets;
    copy.write("markets.json", JSON.stringify({ markets: [first, { ...first, chain: 10 }] }));
    const all = await Promise.all(["status", "start", "wallet"].map((script) => copy.start(script, [], { ...env, ...nowhere })));
    copy.write("markets.json", list);
    for (const r of all) {
      assert.equal(r.out.split("None of the networks answered, so this PC is most likely offline.").length, 2, r.out + r.err);
      assert.doesNotMatch(r.out, /RPC failed|fetch failed/);
    }
  });

  await t.test("a setting is changed during a run: all networks are asked at the same time, and the person is told what takes so long", async () => {
    const list = readFileSync(path.join(copy.root, "markets.json"), "utf8"), [first] = JSON.parse(list).markets;
    copy.write("markets.json", JSON.stringify({ markets: [first, { ...first, chain: 10 }] }));
    copy.write(".passes/cycle.lock", process.pid + " " + new Date().toISOString());
    rpc.slow.ms = 150;
    const { status, out, err } = await run("setup", "--max-daily", "12");
    rpc.slow.ms = 0;
    rmSync(path.join(copy.root, ".passes", "cycle.lock"));
    copy.write("markets.json", list);
    assert.equal(status, 0, out + err);
    assert.match(out, /^Limits .*\$12 a day.*\r?\nRunning [^]*\nMoney {4}looking at the wallets on Gnosis and Optimism, a moment \.\.\.\r?\n/m);
    assert.equal(rpc.slow.atOnce, 2);
    assert.match(out, /^Ready to trade: Opus on Gnosis .*\. The bot is at work now; the next round is (today|tomorrow) at \d\d:00\.\r?$/m);
  });

  await t.test("trades of an agent have failed: status says why, for the report was written before they were tried", async () => {
    const at = new Date(Date.now() - 60_000).toISOString(), pass = at.replace(/[:.]/g, "-") + "-chain100", dir = "agents/opus/.passes/" + pass + "/";
    copy.write(dir + "report.md", "# Decided");
    copy.write(dir + "result.json", JSON.stringify({ status: "finished", exitedAt: at }));
    const failed = (n: number) => JSON.stringify({ id: "t" + n, createdAt: at, executedAt: at, pass, chain: 100, market: RAIN, outcome: 0, route: "direct", size: "2", allowAdd: false, status: "failed", exitCode: 3, reason: n + " tokens of this outcome are held already." }) + "\n";
    copy.write("agents/opus/.queue/executed.jsonl", [1, 2, 3, 4, 5].map(failed).join(""));
    const { out } = await run("status");
    for (const d of [".passes", ".queue"]) rmSync(path.join(copy.root, "agents/opus", d), { recursive: true });
    const lines = out.split(/\r?\n/), from = lines.findIndex((l) => l.endsWith(" on Gnosis: 5 trades failed"));
    assert.deepEqual(lines.slice(from + 1, from + 5).map((l) => l.trim()), [...[1, 2, 3].map((n) => 'not made: "Will it rain?". ' + n + " tokens of this outcome are held already."), "the other 2: npm run queue -- list --agent opus"], out);
    assert.match(lines[from + 5], /^ +its report: /);
  });

  await t.test("nobody has written a dollar price for days, so no trade is made: status says so, and not only that the bot will look again", async () => {
    const settings = readFileSync(path.join(copy.root, ".env"), "utf8");
    rpc.priceAge(3 * 24 * 3600);
    const { out } = await run("status");
    // in approve mode somebody can leave out both limits, and then a trade needs no dollar price
    copy.write(".env", settings.replace(/^(BOT_MODE|LIQUIDITY_WALLET|MAX_TRADE|BANKROLL_MAX)=.*\r?\n/gm, "") + "\nBOT_MODE=approve\nLIQUIDITY_WALLET=" + addr(0x5e) + "\n");
    const free = await run("status");
    copy.write(".env", settings);
    rpc.priceAge(0);
    assert.match(free.out, /^Limits .*no limit for a trade, and it plans with all the wallet holds\r?\n[^]*^ +Gnosis: nothing in the wallet yet/m, free.err);
    assert.doesNotMatch(free.out, /no dollar price/);
    assert.match(out, /^(?:Opus +0x\w{40}\r?\n)? +Gnosis: .*\bsDAI\b.*\. There is no dollar price for sDAI now, and the limits are in dollars, so nothing is traded with it until there is one\r?$/m);
    assert.doesNotMatch((await run("status")).out, /no dollar price/);
  });

  await t.test("the power went in the middle of a trade: status says that the bot goes on by itself, and that it asks about this trade first", async () => {
    const at = new Date(Date.now() - 60_000).toISOString(), pass = at.replace(/[:.]/g, "-") + "-chain100", gone = spawnSync(process.execPath, ["-e", ""]).pid;
    copy.write("agents/opus/.passes/" + pass + "/report.md", "# Decided");
    copy.write("agents/opus/.passes/" + pass + "/result.json", JSON.stringify({ status: "finished", pid: gone }));
    copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify({ id: "t1", createdAt: at, startedAt: at, pass, chain: 100, market: RAIN, outcome: 0, route: "direct", size: "2", allowAdd: false }) + "\n");
    copy.write(".passes/cycle.lock", gone + " " + at);
    const { out } = await run("status");
    for (const d of ["agents/opus/.passes", "agents/opus/.queue", ".passes/cycle.lock"]) rmSync(path.join(copy.root, d), { recursive: true });
    assert.match(out, /^Running {2}every day at 11:00 and 21:00\. It was cut off in the middle of a round and goes on within half an hour; the next round begins (today|tomorrow) at \d\d:00\r?$/m);
    assert.match(out, / on Gnosis: 1 trade begun, of which nobody could tell yet whether it went through \(the bot asks the network about it before it trades again\)\r?$/m);
  });

  await t.test("an AI program that is not on this PC: somebody may have no plan for it, so only who has one is told what to do", async () => {
    const files = ["claude", "claude.cmd"].map((f) => path.join(copy.root, "ai", f));
    for (const f of files) renameSync(f, f + ".away");
    const said = [await run("start"), await run("status")].map((r) => ({ ...r, out: r.out.replaceAll("\r", "") }));
    for (const f of files) renameSync(f + ".away", f);
    const why = "Claude Code is not on this PC (the Claude app alone is not enough). If you have a Claude plan, run: npm install -g @anthropic-ai/claude-code@latest   and then: claude auth login";
    assert.deepEqual(said.map((r) => r.status), [1, 0], said.map((r) => r.out + r.err).join("\n"));
    assert.ok(said[0].out.includes("Agents   none can run yet.\n         Opus and Fable are off: " + why + "   and then: npm start\n"), said[0].out);
    assert.equal(said[1].out.split("\n         it waits: " + why + "\n").length, 3, "both have a wallet already: " + said[1].out);
  });

  await t.test("a contest is one line, with what there is to say about it; a site that does not answer is worth another try", async () => {
    const r = await run("start", "--market", CONTEST, SLOW);
    assert.equal(r.status, 1, "something was not added: " + r.out + r.err);
    const line = '"The weather"   Gnosis, 3 markets';
    for (const text of ["Looking up 2 links.", "  ok   " + line + ", all of them will be traded\n       " + NOTE + "\n", "  no   " + SLOW + ": Not everything", "Not added: " + SLOW + ". Try it again in a few minutes: npm start -- --market <link>", "Ready to trade: Opus on Gnosis"]) assert.ok(r.out.replaceAll("\r", "").includes(text), text + "\n" + r.out);
    assert.equal(r.out.split(NOTE).length, 2, "once for all of them");
    assert.ok((await run("status")).out.includes(line) && (await run("markets")).out.includes("2.  " + line), "one line everywhere");
  });

  await t.test("stopped, and the market taken off the list: nothing runs, and a link is asked for again", async () => {
    // it is the brake: no wrong word after it, and no file that cannot be written, may keep it from working
    mkdirSync(path.join(copy.root, ".stopped"));
    const r = await run("stop", "--agent", "nobody");
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.err, /^There is no agent called "nobody"\./);
    assert.match(r.out, /^npm stop is for all agents at once, whatever is written after it\. To go on with some of them: npm start -- --agents <their names>$/m);
    assert.deepEqual([scheduled(), existsSync(path.join(copy.root, ".stopped"))], [false, true]);
    rmSync(path.join(copy.root, ".stopped"), { recursive: true });
    // typed while a start is still at work, it is the last word all the same
    let over = false;
    const start = run("start").finally(() => (over = true));
    while (!over && !existsSync(path.join(copy.root, "agents", "switch.lock"))) await new Promise((r) => setTimeout(r, 20));
    copy.write(".stopped", ""); // the first thing it does
    const [started, stopped] = await Promise.all([start, run("stop")]);
    assert.deepEqual([started.status, stopped.status], [1, 0], started.out + started.err + stopped.out + stopped.err);
    assert.match(started.out, /Running +no: npm stop was typed while this was at work/);
    assert.deepEqual([scheduled(), existsSync(path.join(copy.root, ".stopped"))], [false, true]);
    const removed = await run("markets", "remove", RAIN, CONTEST);
    assert.equal(removed.status, 0, removed.err);
    for (const text of ['No new trades from now on in "Will it rain?" on Gnosis.', 'No new trades from now on in "The weather" on Gnosis (3 markets).', "The bot has no market left to trade."]) assert.ok(removed.out.includes(text), removed.out);
    assert.equal((await run("start")).status, 2);
    assert.ok(!scheduled(), "a bot without a market is not started again");
    // whoever says yes to every trade has the money in a wallet of their own; the agents may have some from before
    const last = async () => (await copy.start("stop", [], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: addr(0x5e) })).out.trim().split(/\r?\n/).slice(-2);
    assert.deepEqual(await last(), ["Your money, and what you hold in the markets, stays in your own wallet.", "Start again: npm start      Get the money back that is in the agents' wallets: npm run wallet -- withdraw"]);
    const agents = path.join(copy.root, "agents");
    renameSync(agents, agents + "-away");
    assert.equal((await last())[1], "Start again: npm start");
    rmSync(agents, { recursive: true, force: true });
    renameSync(agents + "-away", agents);
  });
  assert.deepEqual([...new Set(rpc.refused)], []);
});

test("a bot that runs: its folder on another PC, and one that is set up a second time", windows, async (t) => {
  await twoAgents();

  await t.test("the folder on another PC, without the keys: it says so for each agent, and asks nobody for money", async () => {
    const r = await copy.start("start", [], { ...env, SEER_BOT_HOME: path.join(copy.root, "another PC") });
    assert.equal(r.status, 1, r.out + r.err);
    for (const [name, id] of [["Opus", "opus"], ["Fable", "fable"]]) assert.ok(r.out.includes(name + " cannot trade: the key of its wallet " + walletOf(id) + " is not on this PC."), r.out);
    assert.doesNotMatch(r.out, /did not answer|\bsend\b|encrypted on this PC|Running/);
    assert.equal(keys().length, 2, "the wallets stay as they are");

    // the same with the keys copied, too: they are there, and Windows opens them for nobody but the one who made them
    const copied = path.join(copy.root, "a third PC");
    for (const k of keys()) copy.write("a third PC/" + k, Buffer.from(readFileSync(path.join(copy.root, "keys", k), "utf8"), "base64").reverse().toString("base64"));
    const there = (command: string, ...args: string[]) => copy.start(command, args, { ...env, SEER_BOT_HOME: copied });
    const again = await there("start");
    assert.equal(again.status, 1, again.out + again.err);
    for (const [name, id] of [["Opus", "opus"], ["Fable", "fable"]]) assert.ok(again.out.includes(name + " cannot trade: Windows cannot open the key of its wallet " + walletOf(id) + " here, because it was copied from another PC"), again.out);
    assert.doesNotMatch(again.out, /did not answer|\bsend\b|encrypted on this PC|Running/);
    const pass = await there("pass", "--agent", "opus", "--execute");
    assert.equal(pass.status, 75, "no AI works for a wallet that nobody can sign for: " + pass.out + pass.err);
    assert.match(pass.out, /Opus cannot trade: Windows cannot open the key/);
    const item = { id: "decided", createdAt: new Date().toISOString(), agent: "opus", chain: 100, market: RAIN, outcome: 0, route: "direct", size: "1", allowAdd: false };
    copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify(item) + "\n");
    const send = await there("queue", "execute", "--yes", "--agent", "opus", "--chain", "100");
    assert.deepEqual([send.status, /Nothing can be sent: Windows cannot open the key of its wallet/.test(send.err + send.out)], [2, true], send.out + send.err);
    assert.match(readFileSync(path.join(copy.root, "agents", "opus", ".queue", "pending.jsonl"), "utf8"), /"decided"/, "it was not tried, so it has not failed");
    rmSync(path.join(copy.root, "agents", "opus", ".queue", "pending.jsonl"));
    const back = await there("wallet", "withdraw", "--to", addr(0xc1), "--chain", "100", "--dry-run");
    assert.deepEqual([back.status, back.out.match(/^(Opus|Fable) is left out: Windows cannot open the key/gm)?.length], [2, 2], back.out + back.err);
  });

  await t.test("set up a second time: its agents get wallets of their own, and whoever has money in the old ones is told of it before they send more", async () => {
    const agents = path.join(copy.root, "agents"), old = [walletOf("opus"), walletOf("fable")];
    renameSync(agents, agents + "-before");
    const r = await run("start");
    assert.equal(r.status, 0, r.out + r.err);
    assert.ok(!old.includes(walletOf("opus")) && !r.out.includes(old[0]), r.out);
    assert.match(r.out, /^ +This PC also has the keys of 2 wallets that no agent here uses, for example from another folder of the bot\. To see what is in them: npm run wallet -- --other-folders\r?$/m);
    assert.match(r.out, /send each wallet 21 xDAI on Gnosis/);
    rmSync(agents, { recursive: true });
    renameSync(agents + "-before", agents);
  });
  assert.deepEqual([...new Set(rpc.refused)], []);
});
