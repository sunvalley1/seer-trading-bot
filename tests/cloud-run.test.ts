/** What the jobs on GitHub are made of, piece by piece, and the command a person types for them. tests/cloud.test.ts runs it all. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ended } from "../src/child.js";
import { AGENTS } from "../src/agents.js";
import { endOf, report, signIns, type Ended } from "../src/cloud-research.js";
import { byAgent, code, getProgram, give, listen, page, placesIn, placesText } from "../src/cloud-run.js";
import { accountsOf, newWords } from "../src/cloud-wallets.js";
import { codeCopy, NOTHING_SETTLED, removeFolder } from "./code-copy.js";
import { fakeAis, signIn } from "./fake-ai.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(3), HOUR = 3600_000;
const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const [YOURS, RAIN] = [addr(0xc1), addr(0xb1)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.wallet(100, YOURS, { coin: "1", tokens: { [SDAI]: "15" } });
const copy = codeCopy();
/** the folder that GitHub gives a job for what it does not keep */
const runner = mkdtempSync(path.join(os.tmpdir(), "seer-runner-"));
test.after(async () => {
  await rpc.close();
  copy.remove();
  removeFolder(runner);
});
const ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" }, codex: { version: "999.0.0" } });

/** What was printed while this ran, line by line. */
async function printed(act: () => unknown): Promise<string[]> {
  const was = console.log;
  const lines: string[] = [];
  console.log = (...what: unknown[]) => void lines.push(what.join(" "));
  try {
    await act();
  } finally {
    console.log = was;
  }
  return lines;
}

test("a step of the bot on GitHub does nothing on a person's own computer, and nothing at all from inside a pass", async () => {
  const github = { GITHUB_ACTIONS: "true", RUNNER_TEMP: copy.root };
  for (const [args, env, says] of [
    [["prepare"], {}, /npm run cloud -- prepare is a step of the bot on GitHub \(CLOUD\.md\)\. It does nothing here\./],
    [["send"], { ...github, PASS_DIR: copy.root }, /is a step of the bot on GitHub/],
    [[], github, /To sign the bot on GitHub in to ChatGPT: npm run cloud -- chatgpt/],
    [["constructor"], github, /npm run cloud -- chatgpt/],
  ] as Array<[string[], Record<string, string>, RegExp]>) {
    const r = await copy.start("cloud", args, env);
    assert.equal(r.status, 2, r.out + r.err);
    assert.match(r.err, says);
  }
});

test("npm run cloud -- chatgpt: a sign-in of its own, in the clipboard and nowhere else", { timeout: 1_200_000 }, async () => {
  const made = signIn(1, Date.now() + 240 * HOUR);
  const clip = path.join(copy.root, "ai", "clipboard.txt");
  // Windows' own clip.exe comes after this one, so nothing touches the clipboard of this computer
  const program = path.join(copy.root, "ai", "clip.mjs");
  writeFileSync(program, 'import { appendFileSync, readFileSync } from "node:fs";\nappendFileSync(' + JSON.stringify(clip) + ', JSON.stringify(readFileSync(0, "utf8")) + "\\n");\n');
  writeFileSync(path.join(copy.root, "ai", "clip.cmd"), '@"' + process.execPath + '" "' + program + '"\r\n');
  for (const name of ["pbcopy", "wl-copy"]) writeFileSync(path.join(copy.root, "ai", name), '#!/bin/sh\nexec "' + process.execPath + '" "' + program + '"\n', { mode: 0o755 });
  const temp = path.join(copy.root, "temp");
  mkdirSync(temp);
  const env = { ...ai.env, TEMP: temp, TMP: temp, TMPDIR: temp, TYPED: "" };

  const nobody = await copy.start("cloud", ["chatgpt"], env);
  assert.deepEqual([nobody.status, nobody.out], [2, ""]);
  assert.match(nobody.err, /needs you at the keyboard/);
  const not = await copy.start("cloud", ["chatgpt"], env, "keyboard.ts");
  assert.equal(not.status, 2);
  assert.match(not.err, /The sign-in was not finished\. To try again: npm run cloud -- chatgpt/);
  assert.ok(!existsSync(clip));

  ai.set({ login: JSON.stringify({ OPENAI_API_KEY: "sk-abc", tokens: null }) });
  const key = await copy.start("cloud", ["chatgpt"], env, "keyboard.ts");
  assert.match(key.err, /That was not a sign-in with a ChatGPT plan/);
  assert.ok(!existsSync(clip) && !(key.out + key.err).includes("sk-abc"));

  ai.set({ login: made });
  const r = await copy.start("cloud", ["chatgpt"], env, "keyboard.ts");
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(readFileSync(clip, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string).map((t) => (t.trim() ? JSON.parse(t).tokens.refresh_token : t)), ["refresh-1", " "], "copied once, and then emptied");
  for (const secret of Object.values(JSON.parse(made).tokens as Record<string, string>)) assert.ok(!(r.out + r.err).includes(secret), "nothing of it is shown");
  assert.match(r.out, /the name CODEX_AUTH_JSON/);
  assert.deepEqual(readdirSync(temp).filter((f) => f.startsWith("codex-")), [], "and nothing of it is left in a folder");
  const logins = ai.calls().filter((c) => c.args.join(" ") === "login");
  assert.equal(logins.length, 3);
});

test("nothing of Codex runs while it is installed; Claude Code has the step that puts its program in place", async () => {
  const dir = path.join(copy.root, "npm");
  const asked = path.join(dir, "asked.txt");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "npm.cmd"), '@echo %* >> "' + asked + '"\r\n');
  writeFileSync(path.join(dir, "npm"), '#!/bin/sh\necho "$@" >> "' + asked + '"\n', { mode: 0o755 });
  for (const id of ["codex", "claude"] as const) assert.equal(await getProgram(id, { ...ai.env, PATH: dir + path.delimiter + ai.env.PATH }), true);
  const [codex, claude, ...more] = readFileSync(asked, "utf8").trim().split(/\s*\r?\n/);
  assert.deepEqual([codex, claude.replace(/ --allow-scripts=\S+/, ""), more], ["install -g @openai/codex@latest --loglevel=error --ignore-scripts", "install -g @anthropic-ai/claude-code@latest --loglevel=error", []]);
});

test("what a program prints is in the log line by line behind a name, and nothing of it is a command for GitHub", async () => {
  const text = "::error::one\n::add-mask::a\r\n##[error]two ##[group]x\n\u001b[31mred\u001b[0m and \u2028 more\n\nthe secret is hunter2, twice hunter2\n" + "x".repeat(5000) + "\n::warning::without an end";
  const child = () => spawn(process.execPath, ["-e", "process.stdout.write(process.env.TEXT); process.stderr.write('from the other side\\n')"], { env: { ...process.env, TEXT: text }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let end = "";
  const lines = await printed(async () => {
    const c = child();
    const heard = listen(c, "Opus on Gnosis", ["hunter2"]);
    await ended(c);
    end = heard.end();
  });
  assert.deepEqual(lines.splice(0, 3), ["tsc", "eslint-stylish", "eslint-compact"].map((owner) => "::remove-matcher owner=" + owner + "::"), "GitHub looks for no error of a compiler in what they say");
  assert.ok(lines.every((l) => l.startsWith("Opus on Gnosis | ")), lines.join("\n"));
  assert.ok(lines.every((l) => !l.includes("##[") && !l.includes("hunter2") && !/[^\P{C}\t]/u.test(l) && l.length < 2100));
  for (const l of ["::error::one", "from the other side", "the secret is ***, twice ***", "::warning::without an end"]) assert.ok(lines.includes("Opus on Gnosis | " + l), l + "\n" + lines.join("\n"));
  assert.ok(end.includes("hunter2"), "whoever asks for the end of it gets it as it was, and compares it only");

  // an AI that prints without end does not fill the log
  const many = await printed(async () => {
    const c = spawn(process.execPath, ["-e", "for (let i = 0; i < 4000; i++) console.log('y'.repeat(1000))"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    listen(c, "Sol", []);
    await ended(c);
  });
  assert.ok(many.length < 2100 && many.at(-1) === "Sol | (it said a great deal more, which is left out here)", String(many.length));
});

test("what the first job found out got lost: that is an error, and not a run in which nothing was to be done", async () => {
  for (const env of [{ BOT_MODE: "", PASSES: "opus:100", COLLECT: "" }, { BOT_MODE: "budget", PASSES: "", COLLECT: "" }]) {
    const r = await copy.start("cloud", ["take"], { GITHUB_ACTIONS: "true", RUNNER_TEMP: runner, ...env });
    assert.equal(r.status, 1, r.out + r.err);
    assert.match(r.out, /^::error::The step take broke off: GitHub did not pass on what the first job of this run found out, so nothing was done\./m);
    assert.ok(r.err.trim().split(/\r?\n/).every((l) => l.startsWith("| ")), "what an error says is behind a sign of ours, whoever wrote it: " + r.err);
  }
});

test("what the agents decided is taken over side by side, and the time that takes is missing for the sending", { timeout: 1_200_000 }, async () => {
  const last = codeCopy();
  try {
    // in the place of the queue: taking over waits until the other agent's has begun as well, and sending until the time is up
    last.write("src/queue.ts", `import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, STOP_FILE } from "./paths.js";
const comes = async (...files: string[]) => {
  for (let i = 0; i < 200 && !files.every((f) => existsSync(f)); i++) await new Promise((r) => setTimeout(r, 100));
  return files.every((f) => existsSync(f));
};
const here = (id: string) => path.join(ROOT, id + ".here");
if (process.argv[2] === "import") {
  writeFileSync(here(process.env.SEER_AGENT!), "");
  process.exitCode = (await comes(here("opus"), here("fable"))) ? 0 : 9;
} else if (process.argv[2] === "note") {
  console.error("##[error]the name of a market");
  process.exitCode = 1;
} else process.exitCode = (await comes(STOP_FILE)) ? 5 : 0;
`);
    const words = newWords();
    last.write("agents/opus/agent.json", JSON.stringify({ wallet: accountsOf(words)[0].address }));
    const temp = mkdtempSync(path.join(runner, "last-"));
    const env = { GITHUB_ACTIONS: "true", RUNNER_TEMP: temp, BOT_MODE: "budget", PASSES: "opus:100 fable:100", STARTED: new Date().toISOString() };
    const file = path.join(temp, "finish.json");
    const noted = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, number>;
    const took = await last.start("cloud", ["take"], env);
    assert.deepEqual([took.status, noted()["take opus"], noted()["take fable"]], [0, 0, 0], took.out + took.err);

    const send = () => last.start("cloud", ["send"], { ...env, PASSES: "opus:100", BOT_WALLETS: words });
    const inTime = await send();
    assert.equal(noted()["send opus:100"], 0, inTime.out + inTime.err);
    writeFileSync(file, JSON.stringify({ ...noted(), began: noted().began - 46 * 60_000 }));
    const late = await send();
    assert.equal(noted()["send opus:100"], 5, "no trade is begun any more: " + late.out + late.err);

    // why the trades that wait cannot be described may be in the words of somebody else
    last.write("agents/opus/.queue/pending.jsonl", JSON.stringify({ id: "a", createdAt: new Date().toISOString(), chain: 100, market: RAIN, outcome: 0, route: "direct", size: "1" }) + "\n");
    const ask = await last.start("cloud", ["ask"], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS, GITHUB_API_URL: "http://127.0.0.1:9", GITHUB_REPOSITORY: "somebody/seer-bot", GH_TOKEN: "made-up" });
    assert.match(ask.out, /^Opus: its trades could not be described: # #\[error\]the name of a market\r?$/m, "nothing in it is a command for GitHub: " + ask.out + ask.err);
  } finally {
    last.remove();
  }
});

test("on one chain the agents send one after the other, who has queued least first, so that the next sees what this one has done to the prices, and on different ones at the same time", { timeout: 1_200_000 }, async () => {
  const last = codeCopy();
  try {
    // in the place of the queue: it writes down when it begins and when it is done. Three that can work at the same time wait for each other: two on different chains, and one that has nothing to trade
    last.write("src/queue.ts", `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "./paths.js";
const log = path.join(ROOT, "sent.txt"), who = process.env.SEER_AGENT + ":" + process.argv[process.argv.indexOf("--chain") + 1];
const say = (what: string) => appendFileSync(log, what + " " + who + "\\n");
say("begins");
const began = () => (existsSync(log) ? readFileSync(log, "utf8") : ""), first = ["fable:100", "opus:10", "astra:100"];
for (let i = 0; i < 300 && first.includes(who) && !first.every((x) => began().includes("begins " + x + "\\n")); i++) await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 300));
say("done");
process.exitCode = who === "fable:10" ? 1 : 0;
`);
    const words = newWords(), temp = mkdtempSync(path.join(runner, "turns-"));
    for (const [i, id] of ["opus", "fable", "astra"].entries()) last.write("agents/" + id + "/agent.json", JSON.stringify({ wallet: accountsOf(words)[i].address }));
    // Opus has most to do on Gnosis. Astra has nothing to decide there and only collects
    for (const [id, chains] of [["opus", [100, 100, 10]], ["fable", [100, 10]]] as const) last.write("agents/" + id + "/.queue/pending.jsonl", chains.map((chain, i) => JSON.stringify({ id: id + i, chain, market: RAIN }) + "\n").join(""));
    const env = { GITHUB_ACTIONS: "true", RUNNER_TEMP: temp, BOT_MODE: "budget", PASSES: "opus:100 opus:10 fable:100 fable:10", COLLECT: "astra:100", STARTED: new Date().toISOString(), BOT_WALLETS: words };
    const r = await last.start("cloud", ["send"], env), log = readFileSync(path.join(last.root, "sent.txt"), "utf8").trim().split("\n");
    assert.equal(log.length, 10, r.out + r.err);
    const began = (who: string) => log.indexOf("begins " + who), together = (a: string, b: string) => began(a) < log.indexOf("done " + b) && began(b) < log.indexOf("done " + a), said = ": " + log.join(", ");
    assert.ok(together("fable:100", "opus:10") && together("fable:100", "astra:100"), "at the same time on two chains, and for who only collects" + said);
    const trading = ["opus:100", "opus:10", "fable:100", "fable:10"];
    for (const a of trading) for (const b of trading) if (a !== b && a.split(":").some((part) => b.split(":").includes(part))) assert.ok(!together(a, b), "never two on one chain, or two of one agent" + said);
    assert.ok(began("fable:100") < began("opus:100"), "a long queue does not keep the others waiting" + said);
    // what went wrong with one keeps no other from its turn
    assert.equal(r.status, 1, r.out + r.err);
    assert.deepEqual(JSON.parse(readFileSync(path.join(temp, "finish.json"), "utf8")), { "send fable:10": 1, "send opus:100": 0, "send fable:100": 0, "send opus:10": 0, "send astra:100": 0 });
  } finally {
    last.remove();
  }
});

test("what one job tells the next, and somebody else's text in the middle of ours", async () => {
  const all = placesIn("opus:100 fable:100  opus:10");
  assert.equal(placesText(all), "opus:100 fable:100 opus:10");
  assert.deepEqual(byAgent(all).map((a) => [a.agent.id, a.chains]), [["opus", [100, 10]], ["fable", [100]]]);
  assert.deepEqual(placesIn(undefined), []);
  for (const bad of ["opus", "opus:5", "nobody:100", "opus:100;ls", "Opus:100"]) assert.throws(() => placesIn(bad), Error, bad);
  assert.throws(() => give("passes", "a\nb=c"), /has to be one line/);
  assert.equal(code("Will it `snow`? [x](https://a.example)\n::error::\u202Eabc"), "`Will it 'snow'? [x](https://a.example) ::error:: abc`".replace(" abc", code("\u202Eabc").slice(1, -1) === "abc" ? "abc" : " abc"));
  assert.ok(!code("a`b`\n`c").slice(1, -1).includes("`") && !code("a\nb").includes("\n"));
  assert.equal(code(""), "` `");
  Object.assign(process.env, { GITHUB_REPOSITORY: "somebody/seer-bot", GITHUB_REF_NAME: "main" });
  try {
    assert.equal(page.file("agents/opus/.passes/a b/report.md"), "https://github.com/somebody/seer-bot/blob/main/agents/opus/.passes/a%20b/report.md");
  } finally {
    for (const k of ["GITHUB_REPOSITORY", "GITHUB_REF_NAME"]) delete process.env[k];
  }
});

test("of several sign-ins the plan that is paid for already comes first, and all of them stay out of the log", () => {
  const chatgpt = signIn(1, Date.now() + 240 * HOUR);
  const old = signIn(1, Date.now() + 1 * HOUR);
  const of = (env: Record<string, string>) => signIns(env);
  assert.deepEqual(of({ CLAUDE_CODE_OAUTH_TOKEN: " plan\n", ANTHROPIC_API_KEY: "key" }), { claude: { CLAUDE_CODE_OAUTH_TOKEN: "plan" }, codex: undefined, secrets: ["plan", "key"] });
  assert.deepEqual(of({ CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "key" }).claude, { ANTHROPIC_API_KEY: "key" }, "an empty one does not hide the other");
  const broken = of({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-the-first-line\r\n  and-the-second\n", CODEX_API_KEY: "sk-proj-one\ntwo" });
  assert.deepEqual([broken.claude, broken.codex!.env, broken.secrets], [{ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-the-first-lineand-the-second" }, { CODEX_API_KEY: "sk-proj-onetwo" }, ["sk-ant-oat01-the-first-lineand-the-second", "sk-proj-onetwo"]], "`claude setup-token` breaks its text over two lines, and the break is copied along with it");
  const all = of({ CODEX_AUTH_JSON: chatgpt, CODEX_ACCESS_TOKEN: "access", CODEX_API_KEY: "sk-key" });
  assert.deepEqual([all.codex!.signIn!.tokens.refresh_token, all.codex!.accessToken, all.codex!.env], ["", undefined, undefined], "an agent never gets what could renew the sign-in");
  assert.ok(["access", "sk-key", "refresh-1", JSON.parse(chatgpt).tokens.access_token].every((s) => all.secrets.includes(s)));
  assert.deepEqual(of({ CODEX_AUTH_JSON: old, CODEX_ACCESS_TOKEN: "access", CODEX_API_KEY: "sk-key" }).codex, { accessToken: "access" }, "one that has nearly run out is no longer used");
  assert.deepEqual(of({ CODEX_AUTH_JSON: "junk", CODEX_API_KEY: "sk-key" }), { codex: { env: { CODEX_API_KEY: "sk-key" } }, secrets: ["sk-key", "junk"] }, "one that cannot be read is still a second secret, which no AI may see");
  assert.deepEqual(of({}), { codex: undefined, secrets: [] });
});

test("an agent that was ended by its time: the page says how long it had, and which setting gives it more", () => {
  const dir = path.join(runner, "late"), of = (n: number) => ({ agent: AGENTS[n], chain: 100 as const });
  const ends = (status: string) => {
    mkdirSync(path.join(dir, "passes", "one-chain100"), { recursive: true });
    writeFileSync(path.join(dir, "passes", "one-chain100", "result.json"), JSON.stringify({ status }));
    return endOf(of(0), dir, 1, "");
  };
  assert.deepEqual(["out of time", "failed", "usage limit"].map(ends), ["out of time", "undecided", "usage limit"]);
  const said = (...all: Ended[]) => {
    const file = path.join(runner, "page-" + all.length + ".md"), before = { ...process.env };
    Object.assign(process.env, { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: file, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "somebody/seer-bot", GITHUB_REF_NAME: "main" });
    try {
      report(all, undefined);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    }
    return readFileSync(file, "utf8");
  };
  const more = "- To give every agent more time, put a higher number of minutes into the variable `PASS_TIMEOUT_MIN`: [the variables are here](https://github.com/somebody/seer-bot/settings/variables/actions). In a private copy that uses up more of [GitHub's free minutes](https://github.com/somebody/seer-bot/blob/main/CLOUD.md#what-it-costs).";
  assert.equal(said({ ...of(0), end: "out of time", minutes: 25 }, { ...of(1), end: "decided", minutes: 25 }).trim(), "### Not every agent could work\n\n- **Opus** was not done on Gnosis after 25 minutes, which is all that an agent may take. So nothing is traded for it there. The next run tries again.\n" + more);
  // where the job itself had no more time, that setting is no help
  assert.equal(said({ ...of(0), end: "out of time", minutes: 9, short: true }).trim(), "### Not every agent could work\n\n- **Opus** was not done on Gnosis after 9 minutes, and this run had no more time for it. So nothing is traded for it there. The next run tries again.");
});

test("where the agents cannot be kept apart, one works alone, and none when there is a second sign-in to be read", { timeout: 1_200_000 }, async () => {
  copy.write("src/try.ts", 'import "./env.js";\nimport { research } from "./cloud-research.js";\nprocess.exitCode = await research(process.argv[2], process.env.RUNNER_TEMP!, process.argv[3] ? { platform: process.argv[3] } : { platform: "linux", sudo: () => { throw new Error("useradd did not work"); } });\n');
  copy.write("src/redeem-sweep.ts", NOTHING_SETTLED);
  copy.write("markets.json", JSON.stringify({ markets: [{ ref: RAIN, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: "2026-12-01T00:00:00.000Z" }] }));
  const env = { ...ai.env, ...rpc.env, GITHUB_ACTIONS: "true", RUNNER_TEMP: runner, GITHUB_STEP_SUMMARY: path.join(runner, "page.md"), BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS, MAX_TRADE: "5", BANKROLL_MAX: "20", PASSES: "opus:100 fable:100", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-made-up" };
  const to = (n: number) => path.join(runner, "decided-" + n);
  const said = () => readFileSync(path.join(runner, "page.md"), "utf8");
  ai.set({ work: "report" });

  const one = await copy.start("try", [to(1)], env);
  assert.equal(one.status, 1, "red, because somebody has to look at it");
  assert.deepEqual(existsSync(to(1)) && readdirSync(to(1)), ["about.txt", "opus"], one.out + one.err);
  assert.match(one.out, /::error::GitHub's computer could not keep the agents apart/);
  assert.match(said(), /Only \*\*Opus\*\* worked\./);

  ai.fresh();
  const none = await copy.start("try", [to(2)], { ...env, CODEX_API_KEY: "sk-made-up" });
  assert.equal(none.status, 1);
  assert.deepEqual(existsSync(to(2)) && readdirSync(to(2)), ["about.txt"], "GitHub makes no parcel of nothing, and the next job would say in red that it is not there: " + none.out + none.err);
  assert.deepEqual(ai.calls(), [], "no AI was started");
  assert.match(said(), /\*\*No agent worked\.\*\*/);

  // whatever makes this job red stands at the top of the page, because GitHub writes to the person that the run has failed
  const errors = (r: { out: string }) => r.out.split(/\r?\n/).filter((l) => l.startsWith("::error::"));
  ai.set({ work: "refused" });
  const out = await copy.start("try", [to(3), "win32"], env);
  assert.deepEqual([out.status, errors(out)], [1, ["::error::Opus and Fable could not work, because Claude does not accept the sign-in. This page says how to give the bot a new one."]], out.out + out.err);
  assert.match(said(), /\*\*Opus and Fable\*\* could not work: Claude does not accept the sign-in\. It has run out, or not all of it is in the secret\. On a computer with /);
  // it was good enough for one of them, so nobody has to make a new one because the other says so: a web page can have turned that one
  ai.set({ work: { opus: "refused", fable: "report" } });
  const before = said().length, apart = await copy.start("try", [to(5), "win32"], env);
  assert.deepEqual([apart.status, errors(apart), said().slice(before).trim()], [0, [], "### Not every agent could work\n\n- **Opus** did not come to a decision on Gnosis, so nothing is traded for it there. The next run tries again."], apart.out + apart.err);
  ai.set({ work: "crash" });
  const nobody = await copy.start("try", [to(4), "win32"], env);
  assert.deepEqual([nobody.status, errors(nobody)], [1, ["::error::No agent came to a decision. The next run tries again. If that happens again, tell whoever looks after the bot."]], nobody.out + nobody.err);
});

test("what the agents decided does not arrive: the page says that, and not that they decided nothing, and GitHub writes to the person", { timeout: 1_200_000 }, async () => {
  const temp = mkdtempSync(path.join(runner, "lost-")), at = path.join(temp, "page.md"), last = codeCopy();
  try {
    const env = { ...rpc.env, GITHUB_ACTIONS: "true", RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: at, BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS, PASSES: "opus:100", STARTED: new Date().toISOString() };
    const page = async (arrived: boolean) => {
      if (arrived) mkdirSync(path.join(temp, "decided")), writeFileSync(path.join(temp, "decided", "about.txt"), "What the agents of this run decided.\n");
      writeFileSync(at, "");
      const took = await last.start("cloud", ["take"], env), said = await last.start("cloud", ["summary"], env);
      assert.equal(took.status, 0, took.out + took.err);
      return [said.status, said.out.split(/\r?\n/).filter((l) => l.startsWith("::")), readFileSync(at, "utf8").trim()];
    };
    const [head, error] = ["### What the agents did\n\n**Opus**\n- Gnosis: ", "::error::Nothing that the agents decided has arrived in the last job of this run, so nothing new was traded. The next run decides again. If that happens again, tell whoever looks after the bot."];
    assert.deepEqual(await page(false), [1, [error], head + "nothing that it decided has arrived here, so nothing new is traded. The next run decides again"]);
    assert.deepEqual(await page(true), [0, [], head + "did not come to a decision this time"]);
    // somebody has cancelled the run while a trade was under way, and that one is finished: it can have been the last, so the page does not say that one was left
    const file = path.join(temp, "finish.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), "send opus:100": 5 }));
    writeFileSync(at, "");
    assert.equal((await last.start("cloud", ["summary"], env)).status, 0);
    assert.equal(readFileSync(at, "utf8").trim(), head + "did not come to a decision this time. This run was stopped, or its time was up, before it was done. What it had not sent by then the next run decides again");
  } finally {
    last.remove();
  }
});
