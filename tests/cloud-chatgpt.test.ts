/**
 * The ChatGPT sign-in of the bot on GitHub, which each run renews: how each way ends. Only that step of the workflow is run. Everything is
 * made up as in tests/cloud.test.ts. A sign-in that was renewed is in the copy from then on, so that case comes last.
 */
import assert from "node:assert/strict";
import baseTest from "node:test";
import { unlocked } from "../src/codex-sign-in.js";
import { signIn as chatgpt } from "./fake-ai.js";
import { fakeGitHub } from "./fake-github.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(3), HOUR = 3600_000;
const LINK = "https://app.seer.pm/markets/100/rain";
const rpc = await fakeRpc({ 100: { address: "0xaf204776c7245bF4147c2612BF6e5972Ee483701", symbol: "sDAI" } });
const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, openai: { refresh: "refresh-1" } }, rpc.env);
baseTest.after(async () => {
  await gh.close();
  await rpc.close();
});

const NAME = "The ChatGPT sign-in";
const FILE = "codex-sign-in.json";
/** Runs this step alone. Returns what it hands on, and what it says. */
const step = async (secret: string, openai: { refresh: string; down?: boolean } = { refresh: "refresh-1" }, more: Record<string, string> = {}) => {
  gh.ais.set({ openai });
  const r = await gh.run({ event: "schedule", just: NAME, secrets: { CODEX_AUTH_JSON: secret }, vars: { BOT_MODE: "approve", LIQUIDITY_WALLET: addr(0xc1), PASS_MARKET_LIST: LINK, ...more } });
  const { outputs, outcome, log } = r.jobs.prepare.steps.find((s) => s.name === NAME)!;
  const { chatgpt, trouble } = outputs;
  assert.equal(outcome, "success", log);
  for (const s of ["refresh-1", "refresh-2", ...(secret.startsWith("{") ? Object.values(JSON.parse(secret).tokens as Record<string, string>).filter((v) => v.length > 20) : [])]) assert.ok(!(log + r.page + JSON.stringify(outputs) + gh.everything()).includes(s), "a part of the sign-in can be read");
  return { chatgpt, trouble, log, page: r.page };
};
const [soon, late, long] = [20, 1, 240].map((h, i) => chatgpt(i + 1, Date.now() + h * HOUR));
const again = /On your computer, in \[the folder of your copy\]\(\S+\), type `npm run cloud -- chatgpt` and sign in\. .* `CODEX_AUTH_JSON`: \[change it here\]/;

test("not due yet: nothing is done", { timeout: 1_800_000 }, async () => {
  const before = gh.commits().length;
  const r = await step(long);
  assert.deepEqual([r.chatgpt, r.trouble, r.page, gh.commits().length], ["on", undefined, "", before]);
});

test("the variable AGENTS names nobody who works with it: it is left alone, and nobody hears of it", { timeout: 1_800_000 }, async () => {
  const r = await step(late, { refresh: "refresh-5" }, { AGENTS: "opus,fable" });
  assert.deepEqual([r.chatgpt, r.trouble, r.page], [undefined, undefined, ""], r.log);
});

test("another branch: it is left alone, because the new one would be kept there, and the main branch would have one that is used up", { timeout: 1_800_000 }, async () => {
  gh.ais.fresh();
  const before = gh.commits().length;
  gh.is({ default_branch: "trunk" });
  const r = await step(soon);
  gh.is({});
  assert.deepEqual([r.chatgpt, r.trouble, r.page, gh.commits().length, gh.ais.calls().length], [undefined, undefined, "", before, 0], r.log);
});

test("OpenAI does not answer: the old one is kept, and nobody is bothered as long as it is good", { timeout: 1_800_000 }, async () => {
  const quiet = await step(soon, { refresh: "refresh-1", down: true });
  assert.deepEqual([quiet.chatgpt, quiet.trouble, quiet.page], ["on", undefined, ""], quiet.log);
  const over = await step(late, { refresh: "refresh-2", down: true });
  assert.deepEqual([over.chatgpt, over.trouble], ["off", "The ChatGPT sign-in has run out."]);
});

test("refused, and still good for a day: they work on, and the person learns until when", { timeout: 1_800_000 }, async () => {
  const r = await step(soon, { refresh: "refresh-5" });
  assert.deepEqual([r.chatgpt, r.trouble], ["on", "ChatGPT asks for a new sign-in."]);
  assert.match(r.page, /\*\*Astra and Sol\*\* can work until \w+ \d+ \w+ at \d\d:\d\d UTC\./);
  assert.match(r.page, again);
});

test("Codex cannot be kept apart from the job that knows the words of the wallets: it is not started, and the old one works on", { timeout: 1_800_000 }, async () => {
  gh.ais.fresh();
  gh.walls(["look into /home/runner"]);
  const before = gh.commits().length;
  const r = await step(soon);
  gh.walls([]);
  assert.deepEqual([r.chatgpt, r.trouble, r.page, gh.commits().length, gh.ais.calls().length, gh.installed()], ["on", undefined, "", before, 0, []], r.log);
  assert.match(r.log, /is not renewed now: GitHub's computer could not keep Codex apart from this job \(from inside a room one can look into \/home\/runner\)/);
});

test("everybody can read the copy: it is not used at all", { timeout: 1_800_000 }, async () => {
  gh.is({ private: false });
  const r = await step(soon);
  gh.is({ private: false, fork: true });
  const fork = await step(soon);
  gh.is({});
  assert.deepEqual([r.chatgpt, r.trouble], ["off", "A ChatGPT sign-in must not be in a public copy."]);
  assert.match(r.page, /Make the copy private: \[Settings\]\(\S+\/settings\), at the bottom, under Danger Zone\./);
  assert.deepEqual([fork.chatgpt, fork.trouble], [r.chatgpt, r.trouble]);
  assert.match(fork.page, /It is a fork, and GitHub does not let anybody make a fork private\. Make a copy with \*\*Use this template\*\* instead/);
  assert.doesNotMatch(fork.page, /Danger Zone/);
});

test("GitHub takes nothing: it is not renewed, because the new one would be lost", { timeout: 1_800_000 }, async () => {
  gh.refuses("GH013: no", "sign-in");
  const r = await step(soon);
  gh.refuses();
  assert.deepEqual([r.chatgpt, r.trouble], ["on", undefined]);
  assert.match(r.log, /The ChatGPT sign-in is not renewed now: GH013: no/);
  gh.is(undefined);
  const unknown = await step(soon);
  gh.is({});
  assert.match(unknown.log, /is not renewed now: GitHub did not say whether this copy is private/);
  assert.equal(unknown.chatgpt, "on");
});

test("the secret is something else: that is said, and nothing of it", { timeout: 1_800_000 }, async () => {
  const r = await step("hunter2");
  assert.deepEqual([r.chatgpt, r.trouble], ["off", "The secret CODEX_AUTH_JSON cannot be used."]);
  assert.ok(!r.page.includes("hunter2"));
});

test("refused, and run out: they rest", { timeout: 1_800_000 }, async () => {
  const r = await step(late, { refresh: "refresh-5" });
  assert.deepEqual([r.chatgpt, r.trouble], ["off", "The ChatGPT sign-in has run out."]);
  assert.match(r.page, again);
});

test("renewed, and GitHub does not take the new one: the person has until the old one ends", { timeout: 1_800_000 }, async () => {
  gh.refuses("GH013: no", "sign-in", 1);
  const r = await step(soon);
  gh.refuses();
  assert.deepEqual([r.chatgpt, r.trouble], ["on", "The new ChatGPT sign-in could not be saved."], r.log);
  assert.match(r.page, again);
});

test("renewed: the new one is in the copy, locked with the secret, and the next run goes on with it", { timeout: 1_800_000 }, async () => {
  gh.ais.fresh();
  const r = await step(soon);
  assert.deepEqual([r.chatgpt, r.trouble, r.page], ["on", undefined, ""], r.log);
  // the newest Codex, which nobody has looked at, is only there in its room, and knows of nothing but the sign-in
  assert.deepEqual([gh.installed(), gh.ais.calls().map((c) => c.args.join(" "))], [[], ["debug models"]]);
  assert.deepEqual(gh.ais.calls()[0].sees.filter((n) => /GITHUB|RUNNER|TOKEN|AUTH|WALLET|KEY|BOT|RPC|SECRET/i.test(n)), []);
  assert.match(r.log, /The ChatGPT sign-in was renewed, and is good until/);
  assert.equal(unlocked(gh.read(FILE)!, soon)!.tokens.refresh_token, "refresh-2");
  const before = gh.commits().length;
  const next = await step(soon, { refresh: "refresh-2" });
  assert.deepEqual([next.chatgpt, gh.commits().length], ["on", before], "it is good for days now");
  // the person signs in again: the new secret does not open the old file, and counts
  const other = await step(chatgpt(7, Date.now() + 240 * HOUR), { refresh: "refresh-7" });
  assert.equal(other.chatgpt, "on");
});
