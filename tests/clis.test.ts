import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentDef, AGENTS } from "../src/agents.js";
import { aiEnv, agentStates, cliOf, commandWith, findCli, older, outdated, trouble, type Cli } from "../src/clis.js";
import { OWN_SETTINGS } from "../src/env.js";
import { fakeAis } from "./fake-ai.js";

const root = mkdtempSync(path.join(os.tmpdir(), "seer clis "));
test.after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fakes = (does: Parameters<typeof fakeAis>[1]) => fakeAis(path.join(root, String(n++)), does);
const noApp = async () => [];

test("a program that is on this PC and signed in can run", async () => {
  const f = fakes({ claude: { version: "2.1.357" }, codex: { version: "0.180.0" } });
  assert.deepEqual(await findCli("claude", undefined, f.env), { id: "claude", name: "Claude Code", run: "claude", version: "2.1.357", inApp: false, signedIn: true });
  const codex = await findCli("codex", undefined, f.env, noApp);
  assert.deepEqual([codex.run, codex.version, codex.signedIn, trouble(codex)], ["codex", "0.180.0", true, undefined]);
});

test("signed out, or not there: what it is and what to do, in one line", async () => {
  const f = fakes({ claude: { version: "2.1.357", signedIn: false }, codex: { version: "0.180.0", signedIn: false } });
  assert.deepEqual(trouble(await findCli("claude", undefined, f.env)), { what: "Claude Code is signed out", fix: "To fix it, run: claude auth login" });
  assert.deepEqual(trouble(await findCli("codex", undefined, f.env, noApp)), { what: "Codex is signed out", fix: "To fix it, run: codex login" });
  const none = fakes({});
  assert.deepEqual(trouble(await findCli("claude", undefined, none.env)), { what: "Claude Code is not on this PC (the Claude app alone is not enough)", fix: "If you have a Claude plan, run: npm install -g @anthropic-ai/claude-code@latest   and then: claude auth login" });
  assert.deepEqual(trouble(await findCli("codex", undefined, none.env, noApp)), { what: "Codex is not on this PC", fix: "If you have a ChatGPT plan, run: npm install -g @openai/codex@latest   and then: codex login" });
  // npm has left the command without the program behind it, or the PC has no memory for it: not the same as never installed
  const broken = fakes({ claude: {}, codex: {} });
  assert.deepEqual(trouble(await findCli("claude", undefined, broken.env)), { what: "Claude Code is on this PC and does not start: Error: Cannot find module", fix: "To fix it, install it again: npm install -g @anthropic-ai/claude-code@latest   and then: claude auth login" });
  assert.deepEqual(trouble(await findCli("codex", undefined, broken.env, noApp)), { what: "Codex is on this PC and does not start: Error: Cannot find module", fix: "To fix it, install it again: npm install -g @openai/codex@latest   and then: codex login" });
  assert.equal(trouble({ id: "codex", name: "Codex", broken: "" })?.what, "Codex is on this PC and does not start");
  // its own installer does not always tell Windows where it put the program: then the name alone starts nothing
  const at = (run: string) => trouble({ id: "claude", name: "Claude Code", run, signedIn: false })?.fix;
  assert.equal(at('"C:\\Users\\Jo\\.local\\bin\\claude.exe"'), "To fix it, run: C:\\Users\\Jo\\.local\\bin\\claude.exe auth login");
  assert.equal(at('"C:\\Users\\Jo Doe\\.local\\bin\\claude.exe"'), 'To fix it, run: & "C:\\Users\\Jo Doe\\.local\\bin\\claude.exe" auth login');
});

test("the Codex in the Codex app is found, wherever it is, and taken when it is the newer one", async () => {
  const f = fakes({ codex: { version: "0.170.0" } });
  const app = fakes({ codex: { version: "0.180.0-alpha.5", signedIn: false } });
  const file = path.join(root, String(n - 1), process.platform === "win32" ? "codex.cmd" : "codex");
  const inApp = async () => [file];
  const newer = await findCli("codex", undefined, f.env, inApp);
  assert.deepEqual([newer.version, newer.inApp, trouble(newer)], ["0.180.0-alpha.5", true, { what: "Codex is signed out", fix: "To fix it, open the Codex app and sign in there" }]);
  assert.match(newer.run!, /^["'].*[\\/]codex(\.cmd)?["']$/, "a path with a space in it, so in quotes");
  assert.equal(commandWith(agentDef("sol").command, newer), newer.run + agentDef("sol").command.slice("codex".length));
  app.set({ codex: { version: "0.169.9" } });
  assert.equal((await findCli("codex", undefined, f.env, inApp)).run, "codex");
  f.set({ codex: {} });
  assert.equal((await findCli("codex", undefined, f.env, inApp)).version, "0.169.9", "npm left the command without the program behind it");
  assert.equal((await findCli("codex", undefined, fakes({}).env, inApp)).version, "0.169.9");
});

test("an agent with a Codex folder of its own is asked about that sign-in, and a key for one run counts as one", async () => {
  const f = fakes({ codex: { version: "0.180.0", home: "D:/codex-two" } });
  assert.equal((await findCli("codex", "D:/codex-two", f.env, noApp)).signedIn, true);
  const other = await findCli("codex", "D:/codex-three", f.env, noApp);
  assert.deepEqual(trouble(other, "D:/codex-three"), { what: "Codex is signed out in the folder D:/codex-three", fix: "To fix it, sign in with CODEX_HOME set to that folder: codex login" });
  assert.equal((await findCli("codex", undefined, { ...f.env, CODEX_API_KEY: "made up" }, noApp)).signedIn, true);
});

test("each program is asked once, and an agent with another command of its own is not judged", async () => {
  const asked: string[] = [];
  const look = async (id: "claude" | "codex"): Promise<Cli> => (asked.push(id), { id, name: id, run: id, signedIn: id === "claude" });
  const states = await agentStates(AGENTS, look);
  assert.deepEqual(asked, ["claude", "codex"]);
  assert.deepEqual(states.map((s) => [s.agent.id, !!s.trouble]), [["opus", false], ["fable", false], ["astra", true], ["sol", true]]);
  assert.deepEqual(["claude -p", " codex exec", "codex", "scripts\\codex-app.cmd exec", "claudette -p", "node ai.mjs"].map(cliOf), ["claude", "codex", "codex", undefined, undefined, undefined]);
  assert.equal(commandWith("node ai.mjs", undefined), "node ai.mjs");
});

test("a newer version is worth one sentence, but not for the app, and not when npm does not answer", async () => {
  assert.deepEqual([older("2.1.9", "2.1.10"), older("2.1.10 (Claude Code)", "2.1.10"), older("codex-cli 0.180.0-alpha.5", "0.180.0"), older(undefined, "1.0.0"), older("3.0.0", "2.9.9")], [true, false, false, false, false]);
  const claude: Cli = { id: "claude", name: "Claude Code", run: "claude", version: "2.1.346", signedIn: true };
  assert.equal(await outdated(claude, async () => "2.1.357"), "Claude Code 2.1.346 is not the newest (2.1.357). The newest models need it. Run: claude update");
  assert.equal(await outdated(claude, async () => undefined), undefined);
  assert.equal(await outdated({ ...claude, id: "codex", inApp: true }, async () => "9.0.0"), undefined);
});

test("an AI is started without any wallet key, and without what belongs to the AI that started the bot", () => {
  const mine = { PATH: "x", PRIVATE_KEY: "0x1", BOT_PRIVATE_KEY: "0x2", BOT_WALLETS: "twelve words", MAX_TRADE: "5" };
  assert.deepEqual(aiEnv(mine), { PATH: "x", MAX_TRADE: "5" });
  const words = "abandon ability able about above absent absorb abstract absurd abuse access accident";
  const key = "1f".repeat(32);
  const harmless = { PATH: "C:\\cache\\" + key + "\\bin;C:\\cache\\" + key + ";x", SEEN: "https://gnosisscan.io/tx/0x" + key, ADDRESS: "0x" + "1f".repeat(20), LONGER: key + "0f", NOTE: words + " and more words than any wallet has, with a comma" };
  assert.deepEqual(aiEnv({ ...harmless, OPUS: "0x" + key, MY_WALLET: " " + key.toUpperCase() + "\n", ALL_OF_THEM: '["0x' + key + '"]', IN_A_URL: "wss://node.example?signer=" + key, BACKUP: words }), harmless, "a key is one under any name");
  assert.deepEqual(aiEnv({ ...mine, CLAUDE_CODE_OAUTH_TOKEN: "t" }), { PATH: "x", MAX_TRADE: "5", CLAUDE_CODE_OAUTH_TOKEN: "t" }, "in the cloud the sign-in comes this way");
  OWN_SETTINGS.set("ANTHROPIC_API_KEY", "from .env");
  const seen = aiEnv({ ...mine, CLAUDECODE: "1", CLAUDE_CODE_SEER_TEST: "x", ANTHROPIC_BASE_URL_SEER_TEST: "http://127.0.0.1", CODEX_SEER_TEST: "x", ANTHROPIC_API_KEY: "of the assistant" });
  OWN_SETTINGS.delete("ANTHROPIC_API_KEY");
  assert.deepEqual(seen, { PATH: "x", MAX_TRADE: "5", ANTHROPIC_API_KEY: "from .env" });
});
