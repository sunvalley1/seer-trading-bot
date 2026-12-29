/** .github/workflows/seer-bot.yml, read and thought through without running anything of it. tests/cloud.test.ts runs it. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { evaluate, fill, readYaml, runs, WORKFLOW, type Around, type Fields, type Yaml } from "./fake-github.js";

const text = readFileSync(WORKFLOW, "utf8");
const flow = readYaml(text) as Fields;
const jobs = flow.jobs as Record<string, Fields>;
const steps = (job: string) => jobs[job].steps as Fields[];
const nameOf = (s: Fields) => String(s.name ?? s.uses).replace(/@.*/, "");
/** all texts in a part of the file */
const texts = (y: Yaml | undefined): string[] => (y === undefined ? [] : typeof y === "string" ? [y] : Object.values(y).flatMap(texts));
const secretsIn = (y: Yaml | undefined) => [...new Set(texts(y).flatMap((t) => [...t.matchAll(/\bsecrets\.(\w+)/g)].map((m) => m[1])))].sort();

test("only the step that needs a secret has it, and the job of the AIs has none of a wallet", () => {
  const has = Object.fromEntries(Object.keys(jobs).flatMap((j) => steps(j).map((s) => [j + " / " + nameOf(s), secretsIn(s)] as const)).filter(([, s]) => s.length));
  assert.deepEqual(has, {
    "prepare / The wallets of the agents": ["BOT_PRIVATE_KEY", "BOT_WALLETS"],
    "prepare / The ChatGPT sign-in": ["CODEX_AUTH_JSON"],
    "research / The agents read about the markets and decide": ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_ACCESS_TOKEN", "CODEX_API_KEY", "CODEX_AUTH_JSON"],
    "finish / Send the trades, and collect what was won": ["BOT_PRIVATE_KEY", "BOT_WALLETS"],
  });
  // outside of a step only whether one is there
  assert.deepEqual([secretsIn(flow.env), secretsIn(jobs.research.env), secretsIn(jobs.finish.env), secretsIn(jobs.prepare.outputs), secretsIn(jobs.research.outputs)], [[], [], [], [], []]);
  for (const [name, value] of Object.entries(jobs.prepare.env as Fields)) if (secretsIn(value).length) assert.match(name + " " + value, /^HAS_\w+ \$\{\{ (secrets\.\w+ != ''( \|\| )?)+ \}\}$/);
  // and for each of them whether it stands among the variables, where nothing is hidden
  const open = Object.entries(jobs.prepare.env as Fields).filter(([name]) => name.startsWith("NOT_HIDDEN_"));
  assert.deepEqual(open.map(([name]) => name.slice("NOT_HIDDEN_".length)).sort(), secretsIn(flow));
  for (const [name, value] of open) assert.equal(value, "${{ vars." + name.slice("NOT_HIDDEN_".length) + " != '' }}");
});

test("what the job of the AIs may do on GitHub is read, and nothing of it reaches the next job but the folder", () => {
  assert.deepEqual(flow.permissions, {});
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([n, j]) => [n, j.permissions])), { prepare: { contents: "write" }, research: { contents: "read" }, finish: { contents: "write", issues: "write" } });
  const [checkout] = steps("research");
  assert.equal((checkout.with as Fields)["persist-credentials"], "false");
  assert.equal(jobs.research.outputs, undefined);
  assert.ok(!texts(jobs.research).some((t) => /github\.token/.test(t)), "it is not given the token either");
  assert.ok(!texts(jobs.finish).some((t) => /needs\.research/.test(t)), "and what it did is not asked");
  assert.ok(!texts(flow).some((t) => /\bcache\b/i.test(t) && t !== "package-manager-cache"), "a cache would be a way too");
});

test("nothing from outside is written into a script, and every action is one that nobody can exchange", () => {
  for (const j of Object.keys(jobs))
    for (const s of steps(j)) {
      if (s.uses) assert.match(String(s.uses), /^actions\/[a-z-]+@[0-9a-f]{40}$/);
      else {
        assert.ok(!String(s.run).includes("${{"), nameOf(s));
        assert.match(String(s.run), /^(npm ci --ignore-scripts --no-audit --no-fund|npm run -s cloud -- [a-z-]+|exec node --import tsx src\/cloud\.ts send)$/);
      }
    }
  // a comment names the version of each, and all three jobs use the same
  const pins = new Set([...text.matchAll(/uses: (\S+) # (v\d+\.\d+\.\d+)$/gm)].map((m) => m[1] + " " + m[2]));
  assert.deepEqual([pins.size, text.match(/uses: /g)!.length], [4, 8]);
});

test("a step that is not the bot's has no words of its own on the page, so the guide says what those of GitHub mean", () => {
  assert.ok(Object.keys(jobs).every((j) => steps(j).some((s) => /^npm ci /.test(String(s.run)))), "each job begins with one");
  const guide = readFileSync(path.join(path.dirname(WORKFLOW), "..", "..", "CLOUD.md"), "utf8").replace(/\s+/g, " ");
  assert.match(guide, /The page of that run says what to do\. If it has only GitHub's own words, such as `Process completed with exit code 1`, GitHub or npm had a problem, and the next run tries again\./);
});

test("every step of the workflow is one that src/cloud.ts knows, each once, and every output it reads is one that a step gives", () => {
  const folder = path.join(path.dirname(WORKFLOW), "..", "..", "src");
  const src = (file: string) => readFileSync(path.join(folder, file), "utf8");
  const known = [.../const STEPS[^{]*\{([\s\S]*?)\n\};/.exec(src("cloud.ts"))![1].matchAll(/^ {2}"?([a-z-]+)"?:/gm)].map((m) => m[1]);
  const used = Object.keys(jobs).flatMap((j) => steps(j).flatMap((s) => /(?:cloud --|cloud\.ts) ([a-z-]+)$/.exec(String(s.run))?.[1] ?? []));
  assert.deepEqual(used, known, "in this order");
  const given = new Set([...src("cloud-prepare.ts").matchAll(/\bgive\("([a-z]+)"/g)].map((m) => m[1]));
  const ids = steps("prepare").map((s) => s.id).filter(Boolean);
  const outputs = jobs.prepare.outputs as Fields;
  for (const [, id, name] of text.matchAll(/\bsteps\.(\w+)\.outputs\.(\w+)/g)) assert.ok(ids.includes(id) && given.has(name), id + "." + name);
  for (const [, name] of text.matchAll(/\bneeds\.prepare\.outputs\.(\w+)/g)) assert.ok(name in outputs, name);
  // and what a job is told by its environment is what the code asks for
  const code = readdirSync(folder).filter((f) => f.endsWith(".ts")).map(src).join("\n");
  for (const name of [flow.env, ...Object.values(jobs).map((j) => j.env)].flatMap((e) => Object.keys(e as Fields))) assert.ok(name === "FORCE_COLOR" || new RegExp("\\b" + name.replace(/_\d+$/, "_")).test(code), name + " is told and never asked for");
});

/** Which jobs and which of their steps run, when the jobs before end like this. `breaks`: the step of the last job that fails. */
function plan(prepare: { result?: string; outputs?: Record<string, string> }, research = "success", breaks = ""): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const needs: Record<string, { result: string; outputs: Record<string, string> }> = {};
  for (const [name, job] of Object.entries(jobs)) {
    const cancelled = name === "finish" && research === "cancelled";
    const before = [job.needs ?? []].flat().map((n) => needs[String(n)].result);
    const around: Around = { contexts: { needs, github: {}, vars: {}, inputs: {} }, failed: before.includes("failure"), skipped: before.includes("skipped"), cancelled };
    const goes = runs(job.if, around);
    const ends = { prepare: prepare.result ?? "success", research, finish: "success" }[name]!;
    needs[name] = { result: goes ? ends : "skipped", outputs: goes && name === "prepare" ? { ...Object.fromEntries(Object.keys(job.outputs as Fields).map((k) => [k, ""])), ...prepare.outputs } : {} };
    if (!goes) continue;
    const env = Object.fromEntries(Object.entries((job.env ?? {}) as Fields).filter(([, v]) => !/secrets/.test(String(v))).map(([k, v]) => [k, fill(String(v), { ...around, contexts: { ...around.contexts, needs } })]));
    let failed = false;
    const done: Record<string, { outcome: string }> = {};
    out[name] = [];
    for (const s of steps(name)) {
      const run = runs(s.if, { contexts: { ...around.contexts, needs, env, steps: done, runner: {} }, failed, cancelled: false });
      if (s.id) done[String(s.id)] = { outcome: !run ? "skipped" : nameOf(s) === breaks ? "failure" : "success" };
      if (run) out[name].push(nameOf(s));
      if (run && nameOf(s) === breaks) failed = true;
    }
  }
  return out;
}
const [START, INSTALL] = [["actions/checkout", "actions/setup-node", "Install the bot"], "Install the bot"];
const PREPARE = [...START, "The wallets of the agents", "The ChatGPT sign-in", "The markets, and who can trade now"];
const RESEARCH = [...START, "Install the AIs' programs", "The agents read about the markets and decide", "Hand over what they decided"];
const [GET, TAKE, HOLD, SEND, SAVE, ASK, SAY] = ["Get what they decided", "Take over what is in order", "Save the record before anything is sent", "Send the trades, and collect what was won", "Save the record", "Ask for your yes", "What the agents did"];
const budget = { go: "yes", mode: "budget", passes: "opus:100 fable:100", started: "2027-01-01T08:17:00.000Z" };

test("which jobs and steps run: no market yet, the first run, the clock, one or all agents failing, asking first, a cancelled run", () => {
  assert.deepEqual(plan({ outputs: {} }), { prepare: PREPARE }, "nothing to do, by the clock");
  assert.deepEqual(plan({ result: "failure" }), { prepare: PREPARE }, "something is missing");
  assert.deepEqual(plan({ outputs: { ...budget, go: "no", passes: "" } }), { prepare: PREPARE }, "no money yet");
  assert.deepEqual(plan({ outputs: budget }), { prepare: PREPARE, research: RESEARCH, finish: [...START, GET, TAKE, HOLD, SEND, SAVE, SAY] }, "the same by the button and by the clock, and when one agent breaks off");
  assert.deepEqual(plan({ outputs: budget }, "failure").finish, [...START, GET, TAKE, HOLD, SEND, SAVE, SAY], "all agents broke off, or one is signed out: what is there is carried out, and what was won is collected");
  assert.deepEqual(plan({ outputs: { ...budget, passes: "", collect: "opus:100" } }), { prepare: PREPARE, finish: [...START, TAKE, HOLD, SEND, SAVE, SAY] }, "nobody can trade, and something was won");
  assert.deepEqual(plan({ outputs: { ...budget, mode: "approve" } }).finish, [...START, GET, TAKE, SAVE, ASK, SAY], "without a key anywhere");
  assert.deepEqual(plan({ outputs: budget }, "cancelled"), { prepare: PREPARE, research: RESEARCH }, "cancelled while the agents read: nothing is sent");
});

test("when a step of the last job fails, nothing more is sent, and what is known is saved and said", () => {
  const finish = (breaks: string, more = {}) => plan({ outputs: { ...budget, ...more } }, "success", breaks).finish.slice(START.length);
  assert.deepEqual(finish(TAKE), [GET, TAKE, SAVE, SAY]);
  assert.deepEqual(finish(HOLD), [GET, TAKE, HOLD, SAVE, SAY], "GitHub did not take the record");
  assert.deepEqual(finish(SEND), [GET, TAKE, HOLD, SEND, SAVE, SAY]);
  assert.deepEqual(finish(SAVE, { mode: "approve" }), [GET, TAKE, SAVE, SAY], "nobody is asked about trades that the copy does not know");
  assert.deepEqual(finish(INSTALL), [], "nothing can be said without the bot");
});

test("two runs never go at the same time, and none of those that wait is dropped with the link that was pasted", () => {
  assert.deepEqual(flow.concurrency, { group: "seer-bot", "cancel-in-progress": "false", queue: "max" });
  assert.deepEqual(flow.on, { workflow_dispatch: { inputs: { market: { description: "Paste a Seer market link here. Leave it empty to go on with the markets the bot has.", type: "string", required: "false" } } }, schedule: [{ cron: "17 8,20 * * *" }] });
  for (const j of Object.values(jobs)) assert.ok(Number(j["timeout-minutes"]) <= 100, "no job can eat the free minutes of a month");
});

test("the reader of the file and of its expressions, against what GitHub's documentation says", () => {
  const around = (failed: boolean, cancelled = false): Around => ({ contexts: { vars: { A: "", N: "5" }, needs: { a: { outputs: { go: "YES" } } } }, failed, cancelled });
  assert.deepEqual(["vars.A || '20'", "vars.N || '20'", "vars.GONE || '20'", "needs.a.outputs.go == 'yes'", "needs.b.outputs.go == ''", "!cancelled() && vars.N != ''", "vars.N == 5"].map((e) => evaluate(e, around(false))), ["20", "5", "20", true, true, true, true]);
  assert.deepEqual([runs(undefined, around(true)), runs("always()", around(true, true)), runs("vars.N == '5'", around(true)), runs("!cancelled()", around(true)), runs("failure()", around(true))], [false, true, false, true, true]);
  assert.throws(() => evaluate("secrets.X", around(false)), /there is no secrets here/);
  assert.throws(() => evaluate("vars.A ||", around(false)), /ends too early/);
  assert.deepEqual(readYaml("a: 1 # one\nb:\n  - c: \"x # y\"\n    d: [e, f]\n  - g\nh: {}\n"), { a: "1", b: [{ c: "x # y", d: ["e", "f"] }, "g"], h: {} });
  for (const bad of ["a: |\n  x", "a: &b c", "a: 1\na: 2", "a: 1\n    b: 2", "a: \"x", "a: b: c", "\ta: 1"]) assert.throws(() => readYaml(bad), Error, bad);
});
