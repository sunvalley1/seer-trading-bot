import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { agentDef } from "../src/agents.js";
import { agentSettings, freshEnv, freshEnvAfterAi, loadEnv, selectAgent } from "../src/env.js";
import { codeCopy } from "./code-copy.js";

const SHARED = "0x" + "11".repeat(20);
const OWN = "0x" + "22".repeat(20);

const root = mkdtempSync(path.join(os.tmpdir(), "seer-env-"));
const copy = codeCopy();
test.after(() => {
  rmSync(root, { recursive: true, force: true });
  copy.remove();
});
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
/** What a command sees after loading, with this environment around it and these files in the folder. */
const loaded = (argv: string[], env: NodeJS.ProcessEnv) => {
  const agent = loadEnv(argv, env, root);
  return { agent: agent?.id, env };
};

put(".env", ["LIQUIDITY_WALLET=" + SHARED, "MODEL_NAME=The folder", "PASS_COMMAND=folder command", "MAX_TRADE=5", "MAX_DAILY=10", "SEER_AGENT=opus", "PASS_DIR=x"].join("\r\n"));
put("agents/sol/agent.json", "\uFEFF" + JSON.stringify({ wallet: OWN }));
put("agents/astra/agent.json", JSON.stringify({ wallet: OWN, command: "codex exec -m mine", codexHome: "D:/codex-two" }));

test("an agent's own values win over the ones a parent process took from the shared .env", () => {
  // what `npm run cycle` hands to the agent it starts: it has loaded .env itself
  const { agent, env } = loaded([], { SEER_AGENT: "sol", BOT_MODE: "budget", LIQUIDITY_WALLET: SHARED, MODEL_NAME: "The folder", PASS_COMMAND: "folder command", MAX_TRADE: "7" });
  assert.equal(agent, "sol");
  assert.equal(env.LIQUIDITY_WALLET, OWN);
  assert.equal(env.MODEL_NAME, "Sol");
  assert.equal(env.PASS_COMMAND, agentDef("sol").command);
  assert.equal(env.CODEX_HOME, undefined);
  assert.equal(env.MAX_TRADE, "7", ".env does not override what is set");
  assert.equal(env.MAX_DAILY, "10", "the rest comes from .env");
});

test("a program that is started later reads the settings anew; what the terminal had set goes on counting", () => {
  const { env } = loaded([], { SEER_AGENT: "sol", BOT_MODE: "budget", MAX_TRADE: "7" });
  const { MAX_TRADE, MAX_DAILY, BOT_MODE, SEER_AGENT } = freshEnv(env);
  assert.deepEqual({ MAX_TRADE, MAX_DAILY, BOT_MODE, SEER_AGENT }, { MAX_TRADE: "7", MAX_DAILY: undefined, BOT_MODE: "budget", SEER_AGENT: "sol" });
  // an AI was at work since: a limit that got lower counts at once, and one that got higher, or is gone, not yet
  const then = readFileSync(path.join(root, ".env"), "utf8"), began = loaded([], { SEER_AGENT: "sol", BANKROLL_MAX: "20" }).env;
  const limits = (now: string) => {
    put(".env", then.replace("MAX_TRADE=5", now));
    const { MAX_TRADE, MAX_DAILY, BANKROLL_MAX } = freshEnvAfterAi(began, root);
    return [MAX_TRADE, MAX_DAILY, BANKROLL_MAX];
  };
  try {
    assert.deepEqual([limits("MAX_TRADE=3"), limits("MAX_TRADE=1000"), limits(""), limits("MAX_TRADE=5")], [[undefined, undefined, "20"], ["5", undefined, "20"], ["5", undefined, "20"], [undefined, undefined, "20"]]);
    // a limit can be written as $5, too (settings.ts), and one that is no number of dollars is none that got lower
    for (const [was, now, goesOn] of [["$5", "1", undefined], ["5", "$1", undefined], ["5 usd", "$5", undefined], ["$5", "6 dollars", "$5"], ["5", "five", "5"], ["five", "5", "five"]] as const) {
      put(".env", then.replace("MAX_TRADE=5", "MAX_TRADE=" + was));
      const { env } = loaded([], { SEER_AGENT: "sol" });
      put(".env", then.replace("MAX_TRADE=5", "MAX_TRADE=" + now));
      assert.equal(freshEnvAfterAi(env, root).MAX_TRADE, goesOn, was + ", then " + now);
    }
  } finally {
    put(".env", then);
  }
});

test("agent.json may name another command and another Codex folder", () => {
  const { env } = loaded(["pass", "--agent", "astra"], { CODEX_HOME: "C:/codex-one" });
  assert.equal(env.PASS_COMMAND, "codex exec -m mine");
  assert.equal(env.CODEX_HOME, "D:/codex-two");
  assert.equal(env.SEER_AGENT, "astra", "what this command starts runs as the same agent");
});

test("in approve mode every agent works for the person's wallet, also one that has a wallet from budget mode", () => {
  assert.deepEqual(agentSettings("fable", root), {});
  for (const id of ["fable", "sol"]) {
    assert.equal(loaded(["--agent=" + id], {}).env.LIQUIDITY_WALLET, SHARED, "from .env");
    assert.equal(loaded(["--agent=" + id], { LIQUIDITY_WALLET: "0xparent" }).env.LIQUIDITY_WALLET, "0xparent", "from the parent process");
  }
});

test("in budget mode an agent with no wallet of its own has none: each agent's limits are its own, and two on one wallet would spend them twice", () => {
  for (const budget of [{ BOT_MODE: "budget" }, { BOT_MODE: " Auto " }, { LIQUIDITY_SIGNER: "key" }]) {
    assert.equal(loaded(["--agent=fable"], { ...budget }).env.LIQUIDITY_WALLET, undefined, "not the folder's");
    assert.equal(loaded([], { ...budget, SEER_AGENT: "fable", LIQUIDITY_WALLET: OWN }).env.LIQUIDITY_WALLET, undefined, "nor the one of whoever started it");
    assert.equal(loaded(["--agent=sol"], { ...budget }).env.LIQUIDITY_WALLET, OWN);
    assert.equal(loaded([], { ...budget }).env.LIQUIDITY_WALLET, SHARED, "a folder without agents is one bot, and has the wallet of its .env");
  }
});

test("max_trade and MAX_TRADE are one name to Windows: the line counts that npm run setup writes, wherever somebody has put the other", () => {
  const says = () => /a trade: (\$\d+)/.exec(copy.run("whoami", [], { SEER_BOT_HOME: path.join(copy.root, "keys") }).out)?.[1];
  copy.write(".env", "max_trade=1000\nBOT_MODE=budget\nMAX_TRADE=3\nMAX_DAILY=10\n");
  assert.equal(says(), "$3");
  assert.equal(copy.run("setup", ["--max-trade", "5"], { SEER_BOT_HOME: path.join(copy.root, "keys") }).status, 0);
  assert.equal(says(), "$5");
  rmSync(path.join(copy.root, ".env"));
});

test("without an agent the folder is the bot, and a SEER_AGENT in the shared .env is not one", () => {
  const { agent, env } = loaded(["add", "<link>"], { MAX_TRADE: "7", SEER_AGENT: "" });
  assert.equal(agent, undefined);
  assert.deepEqual([env.LIQUIDITY_WALLET, env.MODEL_NAME, env.PASS_COMMAND, env.MAX_TRADE, env.SEER_AGENT], [SHARED, "The folder", "folder command", "7", undefined]);
});

test("a PASS_DIR in the shared .env is no pass: every command would take the person for an AI, and nobody could stop the bot or get the money back", () => {
  assert.deepEqual([loaded([], {}), loaded(["--agent=sol"], {}), loaded([], { PASS_DIR: "its own" })].map((l) => l.env.PASS_DIR), [undefined, undefined, "its own"]);
  const bot = codeCopy();
  try {
    bot.write(".env", "PASS_DIR=x\nSEER_AGENT=opus\nMAX_TRADE=7\n");
    bot.write("src/again.ts", 'import { insidePass, rereadEnv } from "./env.js";\nrereadEnv(); // as npm start does when another one has written there meanwhile\nconsole.log(insidePass(), process.env.SEER_AGENT, process.env.MAX_TRADE);\n');
    assert.deepEqual(bot.run("again", [], { MAX_TRADE: "5" }), { status: 0, out: "false undefined 7\n", err: "" });
    bot.write("src/schedule.ts", "export const ON_WINDOWS = true;\nexport const turnScheduleOff = (): string | undefined => undefined;\n");
    const stop = bot.run("stop");
    assert.deepEqual([stop.status, stop.err, existsSync(path.join(bot.root, ".stopped"))], [0, "", true], stop.out);
  } finally {
    bot.remove();
  }
});

test("which agent: --agent, else SEER_AGENT, in any case; an unknown one is an error that lists the four", () => {
  assert.equal(selectAgent([], {}), undefined);
  assert.equal(selectAgent(["--agent", "OPUS"], {})?.id, "opus");
  assert.equal(selectAgent(["x", "--agent=fable", "--yes"], {})?.id, "fable");
  assert.equal(selectAgent([], { SEER_AGENT: " Astra " })?.id, "astra");
  assert.equal(selectAgent(["--agent", "sol"], { SEER_AGENT: "sol" })?.id, "sol");
  for (const [argv, env] of [[["--agent", "gpt"], {}], [[], { SEER_AGENT: "gpt" }]] as const) assert.throws(() => selectAgent(argv, env), /"gpt".*opus, fable, astra, sol/);
  for (const argv of [["--agent"], ["--agent", "--yes"], ["--agent="]]) assert.throws(() => selectAgent(argv, {}), /needs a name after it/);
  assert.equal(selectAgent(["--agent", "opus", "--agent=Opus"], {})?.id, "opus");
  assert.throws(() => selectAgent(["--agent", "opus", "--agent", "fable"], {}), /^Error: --agent names two agents, opus and fable\. Give one\.$/);
});

test("a command an agent starts cannot act as another agent", () => {
  assert.throws(() => selectAgent(["--agent", "opus"], { SEER_AGENT: "sol" }), /running as Sol.*--agent opus is refused/);
});

test("a damaged agent.json is an error, and nothing in it is repeated", () => {
  const key = "0x" + "9f".repeat(32);
  for (const text of ['{ "wallet": "' + OWN, '{ "wallet": "' + key + '" }', "[]", '{ "wallet": 5 }', '"' + key + '"', ""]) {
    put("agents/opus/agent.json", text);
    assert.throws(
      () => loadEnv([], { SEER_AGENT: "opus" }, root),
      (e: Error) => e.message.startsWith("agents/opus/agent.json ") && !e.message.includes("9f9f") && !e.message.includes("\n"),
      text,
    );
  }
  const file = path.join(root, "agents/opus/agent.json");
  rmSync(file);
  mkdirSync(file);
  assert.throws(() => agentSettings("opus", root), /^Error: agents\/opus\/agent\.json is damaged and cannot be read\./, "nor does a message from Windows come through");
  rmSync(file, { recursive: true });
});

test("an agent.json with a private key in it is refused, wherever the key is, and so is a field nobody knows", () => {
  const key = "9f".repeat(32);
  const wallet = OWN;
  for (const held of [{ wallet, privateKey: "0x" + key }, { wallet, note: key.toUpperCase() }, { wallet, command: "claude -p --key 0x" + key }, { wallet, codexHome: "D:/" + key }, { wallet, more: { keys: ["0x" + key] } }, { wallet, ["0x" + key]: "" }]) {
    put("agents/opus/agent.json", JSON.stringify(held));
    const env: NodeJS.ProcessEnv = { SEER_AGENT: "opus" };
    assert.throws(() => loadEnv([], env, root), (e: Error) => /^agents\/opus\/agent\.json has what looks like a private key in it.* Take it out/.test(e.message) && !/9f9f/i.test(e.message), JSON.stringify(held));
    assert.deepEqual(env, { SEER_AGENT: "opus" }, "and nothing of it is in the environment");
  }
  // twelve words are a key too, and a wallet that is misspelt must not be the shared one in silence
  for (const held of [{ wallet, mnemonic: "one two three" }, { Wallet: wallet }]) {
    put("agents/opus/agent.json", JSON.stringify(held));
    assert.throws(() => loadEnv([], { SEER_AGENT: "opus" }, root), (e: Error) => e.message === "agents/opus/agent.json has something in it that does not belong there. It may hold wallet, command and codexHome, spelled like that.");
  }
});

test("each agent has folders of its own; without one everything is in the folder itself, wherever a command is started", () => {
  copy.write("src/where.ts", 'import * as paths from "./paths.js";\nimport { AGENT } from "./env.js";\nconsole.log(JSON.stringify({ AGENT, ...paths, sol: paths.stateOf("SOL"), report: paths.inRepo(paths.PASSES + "/x/report.md") }));\n');
  const at = (...p: string[]) => path.join(copy.root, ...p);
  const where = (args: string[], env?: Record<string, string>) => {
    const r = copy.run("where", args, env);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.err, "");
    return JSON.parse(r.out);
  };
  const shared = { ROOT: path.join(copy.root), STOP_FILE: at(".stopped"), SWITCH_LOCK: at("agents", "switch.lock"), MARKETS_FILE: at("markets.json"), SIGN_IN_FILE: at("codex-sign-in.json"), CLOUD_FILE: at("cloud.json"), sol: at("agents", "sol") };
  assert.deepEqual(where([]), { ...shared, STATE: at(), PASSES: at(".passes"), QUEUE: at(".queue"), TRADE_LOGS: at(".trade-logs"), report: ".passes/x/report.md" });
  const own = (id: string) => ({ ...shared, AGENT: id, STATE: at("agents", id), PASSES: at("agents", id, ".passes"), QUEUE: at("agents", id, ".queue"), TRADE_LOGS: at("agents", id, ".trade-logs"), report: "agents/" + id + "/.passes/x/report.md" });
  assert.deepEqual(where(["--agent", "Astra"]), own("astra"));
  assert.deepEqual(where([], { SEER_AGENT: "opus" }), own("opus"));
  const bad = copy.run("where", ["--agent", "gpt"]);
  assert.equal(bad.status, 2);
  assert.equal(bad.err.trim(), 'There is no agent called "gpt". Use one of: opus, fable, astra, sol.');
});

test("an agent sees its own queue and its own wallet, and no other's", () => {
  const item = (id: string) => JSON.stringify({ id, createdAt: "2026-12-23T00:00:00.000Z", chain: 100, market: OWN, outcome: 0, route: "direct", size: "1", allowAdd: false }) + "\n";
  copy.write(".env", "BOT_MODE=budget\nLIQUIDITY_WALLET=" + SHARED + "\nAGENTS=opus,sol\n");
  copy.write("agents/sol/agent.json", JSON.stringify({ wallet: OWN }));
  copy.write(".queue/pending.jsonl", item("of-the-folder"));
  copy.write("agents/sol/.queue/pending.jsonl", item("of-sol"));
  copy.write("agents/opus/.queue/pending.jsonl", item("of-opus"));
  const seen = (args: string[]) => {
    const r = copy.run("queue", ["list", ...args]);
    assert.equal(r.status, 0, r.err);
    return [r.out.match(/wallet (\S+)/)?.[1], ...r.out.match(/of-[\w-]+|list --agent \w+/g)!];
  };
  assert.deepEqual(seen([]), [SHARED, "list --agent opus", "of-the-folder"], "whoever leaves out --agent hears that this is no agent's queue");
  assert.deepEqual(seen(["--agent", "sol"]), [OWN, "of-sol"]);
  assert.deepEqual(seen(["--agent=opus"]), ["(unset)", "of-opus"], "no agent.json: no wallet, its own queue");
});

test("every command loads env.ts before anything else, and nothing else reads .env or spells out the folders", () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const text = (file: string) => readFileSync(path.join(src, file), "utf8");
  const { scripts } = JSON.parse(readFileSync(path.join(src, "..", "package.json"), "utf8")) as { scripts: Record<string, string> };
  const commands = [...new Set([scripts.start === "node scripts/start.mjs" && "start.ts", ...Object.values(scripts).flatMap((s) => [...s.matchAll(/\bsrc\/([\w-]+\.ts)/g)].map((m) => m[1]))].filter((f) => !!f) as string[])];
  assert.ok(commands.length > 15);
  for (const file of commands) assert.match(text(file).match(/^import .*$/m)?.[0].trim() ?? "", /^import (\{[^}]*\} from )?"\.\/env\.js";$/, file + ": the first import");
  for (const file of readdirSync(src).filter((f) => f.endsWith(".ts") && f !== "env.ts" && f !== "paths.ts")) {
    assert.doesNotMatch(text(file), /["']dotenv/, file);
    assert.doesNotMatch(text(file), /["'](\.passes|\.queue|\.trade-logs)["'/]/, file + " names a folder that paths.ts has");
    assert.doesNotMatch(text(file), /^import (?!type ).*["'](node:)?https?["']/m, file + " brings Node's web client in before env.ts has set how it runs; use import() where it is needed");
  }
});
