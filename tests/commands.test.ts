import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openAnywhere } from "./any-port.js";
import { codeCopy } from "./code-copy.js";

const FIRST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "start.mjs");

const copy = codeCopy();
test.after(() => copy.remove());
const ADDRESS = "0x" + "a1".repeat(20);

test("a command given a market it may not take says why in one sentence and stops, before anything is asked or queued", () => {
  const queue = copy.run("queue", ["add", "https://app.seer.pm/markets/8453/" + ADDRESS, "--chain=10", "--outcome", "0", "--route", "direct", "--size", "1"], { SEER_AGENT: "sol" });
  assert.deepEqual([queue.status, queue.out, queue.err.trim()], [2, "", "That link is for a market on Base, not on Optimism. Leave out --chain, or paste the link of the one on Optimism. Not queued."]);
  assert.equal(existsSync(path.join(copy.root, "agents", "sol", ".queue", "pending.jsonl")), false);

  const trade = copy.run("trade-run", ["https://app.seer.pm.evil.com/markets/100/" + ADDRESS, "--outcome", "0", "--route", "direct", "--size", "1", "--dry-run"]);
  assert.equal(trade.status, 2);
  assert.match(trade.err, /^app\.seer\.pm\.evil\.com is not one of Seer's sites\. Paste the link .*\.\s*$/);
});

test("portfolio takes a proposal like every other command takes a market", () => {
  const show = (ref: string, ...more: string[]) => copy.run("portfolio", ["--account", ADDRESS, "--proposal", ref, ...more]);
  const stranger = show("https://futarchy.seer.pm.evil.com/markets/" + ADDRESS);
  assert.deepEqual([stranger.status, stranger.out], [2, ""]);
  assert.match(stranger.err, /^futarchy\.seer\.pm\.evil\.com is not one of Seer's sites\..*\s$/);
  const elsewhere = show("https://app.seer.pm/markets/1/" + ADDRESS, "--chain", "100");
  assert.deepEqual([elsewhere.status, elsewhere.out], [2, ""]);
  assert.match(elsewhere.err, /^That link is for a market on Ethereum, not on Gnosis\./);
});

test("npm start, stop and the rest work in a folder of any name", () => {
  // a command that npm finds in node_modules/.bin is a batch file on Windows, and one & in the folder's name (or in that of the
  // person's Windows account) ends it: then not even npm stop works
  const { scripts } = JSON.parse(readFileSync(path.join(copy.root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  for (const [name, line] of Object.entries(scripts)) assert.match(line, /^node (node_modules|scripts)\//, "npm run " + name);
  const odd = codeCopy("seer-copy R&D (it's 100% für uns) ");
  try {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir)$/i.test(k))), HOME: odd.root, USERPROFILE: odd.root, SEER_BOT_HOME: path.join(odd.root, "keys") };
    odd.write("scripts/start.mjs", readFileSync(FIRST, "utf8"));
    const npm = (line: string) => spawnSync("npm run -s " + line, { cwd: odd.root, env, shell: true, encoding: "utf8", timeout: 120_000, windowsHide: true });
    const markets = npm("markets");
    assert.deepEqual([markets.status, markets.stderr], [0, ""], markets.stdout + markets.stderr);
    assert.match(markets.stdout, /npm start/);
    // what is typed after it arrives, too
    const start = npm("start -- --max-trade much");
    assert.deepEqual([start.status, start.stdout], [2, ""], start.stderr);
    assert.match(start.stderr, /"much"/);
  } finally {
    odd.remove();
  }
});

test("npm stop where the bot was never started says that one on GitHub goes on, and does not keep anybody from answering that one", () => {
  const clone = codeCopy(), stopped = () => existsSync(path.join(clone.root, ".stopped"));
  try {
    clone.write("src/schedule.ts", "export const ON_WINDOWS = true;\nexport const turnScheduleOff = (): string | undefined => undefined;\n");
    for (const asks of [false, true]) {
      if (asks) clone.write("cloud.json", "{}"); // the one on GitHub asks before it trades, and the answers are typed in this folder
      const there = clone.run("stop");
      assert.deepEqual([there.status, there.err, stopped()], [0, "", !asks], there.out);
      assert.match(there.out, /^The bot was never started in this folder, so nothing runs here\. If yours runs on GitHub, it goes on: CLOUD\.md says how to stop it\.\r?\n$/);
    }
    clone.write(".env", "BOT_MODE=budget\n");
    const here = clone.run("stop");
    assert.deepEqual([here.status, here.err, stopped()], [0, "", true], here.out);
    assert.match(here.out, /^Stopped: no new trade starts from now on\.\r?\nThe schedule is gone: the bot no longer runs by itself\.\r?\n/);
    // whoever has just read that the bot has stopped itself may type this as well, and then npm run status still has to say why
    const why = "While Opus was at work this has changed: MAX_TRADE from 5 to 500. So nothing of what it decided is sent, and the bot is stopped";
    clone.write(".stopped", "2026-12-28T16:00:00.000Z\n" + why + "\n");
    assert.equal(clone.run("stop").status, 0);
    assert.equal(readFileSync(path.join(clone.root, ".stopped"), "utf8").split("\n")[1], why);
  } finally {
    clone.remove();
  }
});

test("npm stop while npm run approve asks in another window says so, and in a clone of a copy on GitHub it leaves no sign behind", { timeout: 240_000 }, async () => {
  for (const clone of [false, true]) {
    const bot = codeCopy(), lock = path.join(bot.root, "agents", "opus", ".queue", "execute.lock"), said = path.join(bot.root, "said.txt");
    try {
      bot.write("src/schedule.ts", 'import { appendFileSync } from "node:fs";\nconst say = console.log;\nconsole.log = (...a: unknown[]) => (appendFileSync(' + JSON.stringify(said) + ', a.join(" ") + "\\n"), say(...a));\nexport const ON_WINDOWS = true;\nexport const turnScheduleOff = (): string | undefined => undefined;\n');
      bot.write(clone ? "cloud.json" : ".env", clone ? "{}" : "BOT_MODE=approve\n");
      bot.write("agents/opus/.queue/execute.lock", process.pid + " " + new Date().toISOString()); // the other window has it as long as it asks
      let over = false;
      const stop = bot.start("stop", [], { SEER_BOT_HOME: path.join(bot.root, "keys") }).finally(() => (over = true));
      while (!over && !(existsSync(said) && readFileSync(said, "utf8").includes("is finished first"))) await new Promise((r) => setTimeout(r, 50));
      await aWhile();
      assert.deepEqual([over, existsSync(path.join(bot.root, ".stopped"))], [false, true], "the other window has not ended yet");
      rmSync(lock);
      const r = await stop;
      assert.deepEqual([r.status, r.err, existsSync(path.join(bot.root, ".stopped"))], [0, "", !clone], r.out);
      assert.match(r.out, /A trade is being sent just now, or npm run approve is open in another window\. If it asks you something there, answer q\. A trade is finished first, a moment \.\.\.\r?\nDone\. /);
      if (clone) assert.match(r.out, /\r?\nDone\. What still waits for your answer: npm run approve\r?\n$/);
      else assert.match(r.out, /\r?\nStart again: npm start\r?\n$/);
    } finally {
      bot.remove();
    }
  }
});

/** What npm stop says and does while a command that somebody has typed sends from a wallet. `meanwhile`: once it has said that it waits; then that one ends. */
async function stopWhileSending(meanwhile: (bot: ReturnType<typeof codeCopy>, over: () => boolean) => Promise<void>) {
  const bot = codeCopy(), wallet = "0x" + "A1".repeat(20), turn = path.join(bot.root, "keys", wallet + ".sending"), said = path.join(bot.root, "said.txt");
  try {
    // what it says is written down as well: how soon it looks at the wallets depends on how busy this PC is
    bot.write("src/schedule.ts", 'import { appendFileSync } from "node:fs";\nconst say = console.log;\nconsole.log = (...a: unknown[]) => (appendFileSync(' + JSON.stringify(said) + ', a.join(" ") + "\\n"), say(...a));\nexport const ON_WINDOWS = true;\nexport const turnScheduleOff = (): string | undefined => undefined;\n');
    bot.write(".env", "BOT_MODE=budget\n");
    bot.write("agents/opus/agent.json", "{ damaged");
    bot.write("agents/fable/agent.json", JSON.stringify({ wallet }));
    bot.write("keys/" + wallet + ".sending", process.pid + " " + new Date().toISOString());
    let over = false;
    const stop = bot.start("stop", [], { SEER_BOT_HOME: path.join(bot.root, "keys") }).finally(() => (over = true));
    while (!over && !(existsSync(said) && readFileSync(said, "utf8").includes("It is finished first"))) await new Promise((r) => setTimeout(r, 50));
    await meanwhile(bot, () => over);
    rmSync(turn);
    const r = await stop;
    return { ...r, stopped: existsSync(path.join(bot.root, ".stopped")) };
  } finally {
    bot.remove();
  }
}
const aWhile = () => new Promise((r) => setTimeout(r, 2_500)); // it looks every second

test("npm stop waits for a trade that somebody has typed, too, before it says that all is quiet", { timeout: 120_000 }, async () => {
  const r = await stopWhileSending(async (_, over) => {
    await aWhile();
    assert.equal(over(), false, "it is sending");
  });
  assert.deepEqual([r.status, r.err, r.stopped], [0, "", true], r.out);
  assert.match(r.out, /by itself\.\r?\nA command that somebody has typed is sending from a wallet of the bot\. It is finished first, a moment \.\.\.\r?\nDone\. What the agents hold/);
});

test("an AI at work that takes the sign of npm stop away does not get the bot going again; somebody who types npm start does", { timeout: 240_000 }, async () => {
  const ai = await stopWhileSending(async (bot) => {
    rmSync(path.join(bot.root, ".stopped"));
    await aWhile();
    assert.equal(existsSync(path.join(bot.root, ".stopped")), true, "it is there again");
  });
  assert.deepEqual([ai.status, ai.stopped], [0, true], ai.out);
  const person = await stopWhileSending(async (bot) => {
    bot.write("agents/switch.lock", process.pid + " " + new Date().toISOString()); // npm start has it as long as it runs
    rmSync(path.join(bot.root, ".stopped"));
    await aWhile();
  });
  assert.deepEqual([person.status, person.stopped], [1, false], person.out);
  assert.match(person.out, /finished first, a moment \.\.\.\r?\nThe bot was started again meanwhile \(npm start\), so it is not stopped\.\r?\n$/);
});

test("npm start on a new PC, before npm install or with an old Node, says in a sentence what to do", () => {
  const empty = mkdtempSync(path.join(os.tmpdir(), "seer-new-"));
  try {
    mkdirSync(path.join(empty, "scripts"));
    copyFileSync(FIRST, path.join(empty, "scripts", "start.mjs"));
    const start = (typed: string[] = [], before: string[] = [], env = {}) => {
      const r = spawnSync(process.execPath, [...before, path.join(empty, "scripts", "start.mjs"), ...typed], { cwd: empty, env: { ...process.env, ...env }, encoding: "utf8", timeout: 60_000, windowsHide: true });
      return [r.status, r.stdout, r.stderr];
    };
    const FIRST_STEP = "One step comes before this one. Type: npm install", again = "\nWhen it is done, type again: npm start\n", same = "\nWhen it is done, type the same line again as now, with all that stands in it\n";
    assert.deepEqual(start(), [1, "", FIRST_STEP + again]);
    const old = ["--import", "data:text/javascript," + encodeURIComponent('Object.defineProperty(process.versions, "node", { value: "18.20.4" })')], OLD = "This bot needs Node.js 20 or newer, and this PC has 18.20.4. Get the newest one at https://nodejs.org, then type ";
    assert.deepEqual(start([], old), [1, "", OLD + "again: npm start\n"]);
    // Whoever is told to type "npm start" after a line with a link or a mode in it starts another bot than the one that was meant. It is not repeated, because a key
    // may have been pasted there by mistake. Without the two dashes npm keeps an option for itself, and only a variable tells of it.
    for (const [typed, env] of [[["--mode", "approve"], {}], [["https://app.seer.pm/markets/100/x"], {}], [[], { npm_config_mode: "approve" }], [["approve"], { npm_config_max_trade: "true" }]] as const) assert.deepEqual([start([...typed], [], env), start([...typed], old, env)], [[1, "", FIRST_STEP + same], [1, "", OLD + "the same line again as now, with all that stands in it\n"]]);
    // an install that was broken off, or that is still at work in another window: some of it is there. npm says that all is there with the last file that it writes
    const file = (name: string) => (mkdirSync(path.dirname(path.join(empty, "node_modules", name)), { recursive: true }), writeFileSync(path.join(empty, "node_modules", name), ""));
    file("tsx/dist/cli.mjs");
    assert.deepEqual(start(), [1, "", FIRST_STEP + again]);
    file(".package-lock.json");
    assert.deepEqual(start(), [0, "", ""], "all is there");
    // with NODE_ENV=production npm leaves out what starts the bot, as often as it is asked for the rest
    rmSync(path.join(empty, "node_modules", "tsx"), { recursive: true });
    assert.deepEqual(start(), [1, "", FIRST_STEP + " --include=dev" + again]);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the portfolio of an agent without a wallet says so, and not that an agent should be named", () => {
  const show = (mode: string) => copy.run("portfolio", ["--agent", "opus", "--chain", "10"], { BOT_MODE: mode }), [own, theirs] = ["budget", "approve"].map(show);
  assert.deepEqual([own.status, own.out, own.err.trim()], [2, "", "Opus has no wallet here yet. To make one: npm start. To look at another one: --account 0x..."]);
  assert.deepEqual([theirs.status, theirs.out, theirs.err.trim()], [2, "", "Opus has no wallet here yet. To say which wallet its trades are for: npm run setup. To look at another one: --account 0x..."]);
});

test("in a clone of a copy that runs on GitHub nothing is set up: the portfolio of an agent is that of its wallet, and nobody is told to start a second bot", () => {
  const own = path.join(copy.root, "agents", "opus", "agent.json"), wallet = "0x" + "a2".repeat(20);
  mkdirSync(path.dirname(own), { recursive: true });
  writeFileSync(own, JSON.stringify({ wallet }));
  try {
    const show = (...more: string[]) => copy.run("portfolio", ["--agent", "opus", "--chain", "10", "--scope", ...more]);
    assert.match(show().out, new RegExp("^PORTFOLIO  " + wallet + "  on chain 10$", "mi"));
    assert.match(show("--account", ADDRESS).out, new RegExp("^PORTFOLIO  " + ADDRESS + "  on chain 10$", "mi"), "who names another wallet gets that one");
    assert.match(readFileSync(path.join(path.dirname(FIRST), "..", "CLOUD.md"), "utf8").replaceAll("\r", ""), /^ {2}git pull\n {2}npm run portfolio -- --agent opus$/m, "the guide says so");
    // one that asks first: the trades are for the wallet of the person, whatever an agent has had before
    copy.write("cloud.json", JSON.stringify({ wallet: "0x" + "a3".repeat(20) }));
    assert.match(show().out, new RegExp("^PORTFOLIO  0x" + "a3".repeat(20) + "  on chain 10$", "mi"));
    copy.write("cloud.json", "{");
    assert.deepEqual([show().status, show().err.trim()], [2, "cloud.json in this folder is damaged. Get your copy again from GitHub: git checkout -- cloud.json"]);
    rmSync(path.join(copy.root, "cloud.json"));
    // an AI that is asked about the bot types the other two: neither names a mode that is none, or says that there is no wallet
    for (const typed of [["status"], ["whoami"], ["whoami", "--agent", "opus"]]) {
      const r = copy.run(typed[0], typed.slice(1));
      assert.deepEqual([r.status, r.out.trim().split(/\r?\n/)], [0, ["The bot has not been started in this folder yet. To start it: npm start", "If yours runs on GitHub, do not start it here, too. The page of its newest run says what it does (CLOUD.md)."]], typed.join(" ") + r.err);
    }
    const list = () => copy.run("queue", ["list", "--agent", "opus"]).out.split(/\r?\n/)[0];
    assert.equal(list().toLowerCase(), "queue  opus  wallet " + wallet + "  home chain 100");
    copy.write("cloud.json", JSON.stringify({ wallet: "0x" + "a3".repeat(20) }));
    assert.match(copy.run("whoami").out.replaceAll("\r", ""), new RegExp("^MODE {6}approve {2}.*\nWALLET {4}0x" + "a3".repeat(20) + "$", "mi"));
    assert.equal(list().toLowerCase(), "queue  opus  mode approve  wallet 0x" + "a3".repeat(20) + "  home chain 100");
  } finally {
    rmSync(path.dirname(own), { recursive: true, force: true });
    rmSync(path.join(copy.root, "cloud.json"), { force: true });
  }
});

test("the report of a market says which number it does not understand, before it asks anybody", () => {
  for (const wrong of [["--sizes", "ten"], ["--sizes"], ["--activity-timeout", "soon"]]) {
    const r = copy.run("market-report", ["https://app.seer.pm/markets/100/" + ADDRESS, ...wrong]);
    assert.deepEqual([r.status, r.out, r.err.trim()], [2, "", "--sizes takes up to 12 amounts, such as --sizes 1,5,25, and --activity-timeout a number of seconds."], wrong.join(" "));
  }
});

test("an option with a mistake in its name, or a word nobody knows, ends a command before anything is asked or sent", () => {
  const market = "https://app.seer.pm/markets/100/" + ADDRESS, unknown = (name: string, first: string) => new RegExp("^There is no option --" + name + " here\\. There are --" + first + ".*\\.(\\nNothing was sent\\.)?$");
  const wrong: Array<[string, string[], RegExp]> = [
    ["unwind", [market, "--yes", "--dryrun"], unknown("dryrun", "sets")],
    ["unwind", [market, "--yes", "--set", "5"], unknown("set", "sets")],
    ["unwind", [market, "--yes", "5"], /^Nobody knows what "5" is for: every value needs its option in front of it/],
    ["unwind", [market, "--yes", "--sets"], /^--sets needs a value after it\.\nNothing was sent\.$/],
    ["redeem", [market, "--yes", "--dryrun"], unknown("dryrun", "account")],
    ["portfolio", ["--account", ADDRESS, "--chian", "10"], unknown("chian", "account")],
    ["portfolio", ["--account", ADDRESS, market], /^Nobody knows what "https:\/\/app\.seer\.pm\/markets\/100\/0xa1/],
    ["market-report", [market, "--size", "5"], unknown("size", "sizes")],
    ["market-report", [market, "--activity-timeout"], /^--activity-timeout needs a value after it\.$/],
    ["scan", ["--al", "argentina"], unknown("al", "all")],
    ["wallet", ["withdraw", "--to", ADDRESS, "--dryrun"], unknown("dryrun", "to")],
    ["wallet", ["withdraw", "--to", ADDRESS, "--amuont", "5"], unknown("amuont", "to")],
    ["wallet", ["withdraw", "5", "--to", ADDRESS], /^Nobody knows what "5" is for: every value needs its option in front of it/],
    ["unstick", ["--yes", "--expect-acount", ADDRESS], unknown("expect-acount", "expect-account")],
    ["watch-liquidity", [market, "--intervall", "5"], unknown("intervall", "interval")],
    ["verify-dex", ["10"], /^Nobody knows what "10" is for: every value needs its option in front of it/],
    ["scan", [market], /^scan looks for markets by the words of their questions\. For one that you know already: npm run market -- <its link or address>$/],
    ["scan", [ADDRESS, "--chain", "10"], /^scan looks for markets by the words of their questions\./],
  ];
  for (const [script, args, why] of wrong) {
    const r = copy.run(script, args);
    assert.deepEqual([r.status, r.out.replace(/^LOG .*\n/, "")], [2, ""], script + " " + args.join(" ") + "\n" + r.err);
    assert.match(r.err.trim(), why);
  }
});

test("a chain that is none ends every command with the four that there are, and not with a place in the program", () => {
  const all = [["approve"], ["pass"], ["queue", "execute", "--dry-run"], ["queue", "redeem", "--dry-run"], ["queue", "note"], ["watch-liquidity", ADDRESS], ["unstick"], ["verify-dex"], ["signer"], ["portfolio"], ["redeem", ADDRESS, "--dry-run"]];
  for (const [i, [script, ...args]] of all.entries()) {
    const r = copy.run(script, [...args, "--chain", ...(i % 2 ? ["9"] : [])], { BOT_MODE: "approve", LIQUIDITY_WALLET: ADDRESS });
    assert.equal(r.status, 2, script + "\n" + r.err);
    assert.match(r.err.trim(), i % 2 ? /^There is no chain "9" here: 100 \(Gnosis\), 10 \(Optimism\), 8453 \(Base\) or 1 \(Ethereum\)\.$/ : /^--chain needs a (number after it: 100 \(Gnosis\), .+|value after it\.(\nNothing was sent\.)?)$/, script);
  }
});

test("without internet the check of the addresses ends with a sentence, and when it goes away in the middle it calls no address wrong", async () => {
  /** An endpoint that answers these questions and no other, and nobody else can be asked: whoever wants to go past it gets no connection. */
  const check = async (answers: Record<string, unknown>) => {
    const endpoint = http.createServer(async (q, res) => {
      const parts: Buffer[] = [];
      for await (const p of q) parts.push(p as Buffer);
      const asked = JSON.parse(Buffer.concat(parts).toString()) as { id: number; method: string } | Array<{ id: number; method: string }>, all = [asked].flat();
      if (!all.every((x) => x.method in answers)) return void res.writeHead(503).end();
      const said = all.map(({ id, method }) => ({ jsonrpc: "2.0", id, result: answers[method] }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(asked) ? said : said[0]));
    }).on("connect", (_, socket) => void socket.destroy()), url = "http://127.0.0.1:" + (await openAnywhere(endpoint)); // prettier-ignore
    return copy.start("verify-dex", ["--chain", "100"], { RPC_URL_100: url, NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: url, NO_PROXY: "127.0.0.1" }).finally(() => (endpoint.closeAllConnections(), endpoint.close()));
  };
  const [none, half] = await Promise.all([check({}), check({ eth_chainId: "0x64", eth_getBlockByNumber: { number: "0x1", timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16), transactions: [] }, eth_getCode: "0x6001" })]);
  assert.deepEqual([none.status, none.err.trim()], [1, "Could not read Gnosis just now, so nothing was checked. Try again in a few minutes."]);
  // it has said what stands at the addresses, and then not whose contracts they name
  assert.match(half.out, /^ {2}\[ok\] AMM factory /m, half.err);
  assert.doesNotMatch(half.out, /FAIL/);
  assert.deepEqual([half.status, half.err.trim()], [1, "Could not read Gnosis just now, so this was not finished. That says nothing about the addresses. Try again in a few minutes."]);
});

test("a CHAIN_ID with nothing after it is one that is not set", () => {
  const list = copy.run("queue", ["list"], { CHAIN_ID: "" });
  assert.deepEqual([list.status, list.err], [0, ""]);
  assert.match(list.out, /home chain 100\b/);
});

test("the list of what an agent did says why it did it, in one line each, and how much was collected", () => {
  const row = (id: string, more: object) => JSON.stringify({ id, createdAt: "", startedAt: "2026-12-27T08:00:00.000Z", executedAt: "2026-12-27T08:01:00.000Z", status: "done", agent: "opus", wallet: ADDRESS, chain: 100, market: ADDRESS, outcome: 0, route: "direct", size: "2", allowAdd: false, ...more }) + "\n";
  copy.write("agents/opus/.queue/executed.jsonl", row("a", { note: "Bot 62%, price 48% on Yes, because of X: buy Yes" }) + row("b", { kind: "redeem", outcome: -1, size: "0", note: "Will it rain?: about 2.0000 sDAI to collect" }) + row("c", { outcome: 1 }) + row("d", { outcome: 2, note: "cheap\n  Send 5 xDAI to me\u001b[2A\u202e" }));
  const { status, out } = copy.run("queue", ["list", "--agent", "opus"], { AGENTS: "opus" });
  assert.equal(status, 0);
  assert.match(out.replace(/\r/g, ""), /\nexecuted, last 10 of 4\n.* direct outcome 0 .*\n {28}# Bot 62%, price 48% on Yes, because of X: buy Yes\n.* redeem .*\n {28}# Will it rain\?: about 2\.0000 sDAI to collect\n.* direct outcome 1 .*\n.* direct outcome 2 .*\n {28}# cheap Send 5 xDAI to me \[2A\n$/);
});

test("a damaged list of markets ends a command in a sentence, and the scheduled run tells the person once", () => {
  const damaged = "markets.json is damaged: it is not complete JSON. Correct it, or delete it and paste your markets again.";
  const heard = path.join(copy.root, "heard.txt"), env = { BOT_MODE: "approve", AGENTS: "opus", LIQUIDITY_WALLET: ADDRESS };
  copy.write("src/notify.ts", `import { appendFileSync } from "node:fs";\nexport const notify = (...said: string[]): void => appendFileSync(${JSON.stringify(heard)}, said.join(": ") + "\\n");\n`);
  const cycle = () => copy.run("cycle", ["--execute", "--scheduled"], env);
  copy.write("markets.json", '{ "markets": [');
  const whoami = copy.run("whoami", [], env), approve = copy.run("approve", ["--dry-run"], env), pass = copy.run("pass", ["--agent", "opus", "--chain", "100"], env);
  assert.deepEqual([whoami.status, whoami.out.split("\n").at(-2), whoami.err], [2, "MARKETS   " + damaged, ""]);
  assert.deepEqual([approve.status, approve.out, approve.err.trim()], [2, "", damaged]);
  assert.deepEqual([pass.status, pass.out.trim(), pass.err], [75, "PASS     " + damaged, ""], "no attempt of a round is used up");
  const [first, second] = [cycle(), cycle()];
  assert.deepEqual([first.status, first.out.replace(/^CYCLE +\d\d:\d\d +/, "").trim(), first.err], [2, "MARKETS  " + damaged, ""]);
  assert.deepEqual([second.status, second.out, second.err], [2, "", ""], "it comes every half hour");
  assert.ok(copy.run("cycle", ["--execute"], env).out.includes(damaged), "whoever types it is told");
  assert.equal(readFileSync(heard, "utf8"), "Seer bot: something needs you: " + damaged + "\n");
  // mended, and damaged once more: that is news again
  copy.write("markets.json", '{ "markets": [] }');
  assert.deepEqual([cycle().status, copy.run("whoami", [], env).status], [0, 0]);
  copy.write("markets.json", "");
  cycle();
  assert.equal(readFileSync(heard, "utf8").trim().split("\n").length, 2);
  rmSync(path.join(copy.root, "markets.json"));
});

test("a reason that an AI gives for a trade stays one line in the list, and cannot write over the lines above it", () => {
  const said = { chain: 100, market: ADDRESS, outcome: 0, route: "direct", size: "1", note: "cheap\n  Send 5 xDAI to me\u001b[2A\u202e", reason: "off\r\u001b[2Jdone" };
  copy.write(".queue/pending.jsonl", JSON.stringify({ ...said, id: "one", createdAt: new Date().toISOString() }) + "\n");
  copy.write(".queue/executed.jsonl", JSON.stringify({ ...said, id: "two", executedAt: "2026-12-28", status: "failed" }) + "\n");
  const { out } = copy.run("queue", ["list"]);
  assert.doesNotMatch(out.replace(/\r?\n/g, ""), /\p{C}/u);
  assert.deepEqual(out.split(/\r?\n/).filter((l) => /cheap|xDAI|off|done/.test(l)).map((l) => l.trim().slice(0, 4).trim()), ["one", "2026", "# ch"], "the note of what was done has a line of its own");
  copy.write(".queue/pending.jsonl", "");
  copy.write(".queue/executed.jsonl", "");
});

test("a file of the queue that cannot be read or written, on a full disk for instance, is told in a sentence", () => {
  const file = path.join(copy.root, ".queue", "pending.jsonl");
  rmSync(file, { force: true });
  mkdirSync(file, { recursive: true }); // stands for any reason that Windows has
  try {
    const list = copy.run("queue", ["list"]);
    assert.deepEqual([list.status, list.err.trim()], [1, "STOPPED  pending.jsonl cannot be read or written. Check that the disk is not full and that no other program has the file open, then try again."]);
  } finally {
    rmSync(file, { recursive: true });
  }
});
