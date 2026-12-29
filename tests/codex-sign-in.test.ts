/** The ChatGPT sign-in in the cloud, with a made-up Codex that renews the way the real one does, and no real sign-in anywhere. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codexHome, endOf, forAgents, isDue, isGood, locked, newest, readSignIn, renewed, secretsIn, unlocked, type SignIn } from "../src/codex-sign-in.js";
import { fakeAis, signIn } from "./fake-ai.js";

const HOUR = 3600_000;
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-sign-in-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const ai = fakeAis(path.join(dir, "ai"), { codex: { version: "0.200.0" } });
const env = { ...ai.env, RUNNER_TEMP: dir };
const secret = signIn(1, Date.now() + 240 * HOUR);
const other = signIn(7, Date.now() + 240 * HOUR);

test("what a person pastes is read, and what is not a sign-in is said without repeating any of it", () => {
  assert.equal(readSignIn("\uFEFF" + secret + "\r\n").tokens.refresh_token, "refresh-1");
  const says = (pasted: string, expected: RegExp) =>
    assert.throws(() => readSignIn(pasted), (e: Error) => {
      assert.match(e.message, expected);
      assert.doesNotMatch(e.message, /sk-|refresh-|eyJ/);
      return true;
    });
  says(secret.slice(0, -20), /is not the whole file auth\.json/);
  says("refresh-1", /is not the whole file auth\.json/);
  says("null", /holds no ChatGPT sign-in/);
  says(JSON.stringify({ OPENAI_API_KEY: "sk-abc", tokens: null }), /holds an API key.*CODEX_API_KEY/);
  says(JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "eyJ", id_token: "eyJ", refresh_token: "" } }), /holds no ChatGPT sign-in/);
});

test("only the secret that locked it opens it, however that secret was copied", () => {
  const now = readSignIn(signIn(2, Date.now() + 240 * HOUR));
  const file = locked(now, secret);
  assert.doesNotMatch(file, /refresh-|eyJ|example\.com/);
  assert.deepEqual(unlocked(file, secret), now);
  assert.deepEqual(unlocked(file, JSON.stringify(JSON.parse(secret)) + "\n"), now);
  assert.notEqual(locked(now, secret), file, "the same thing never looks the same twice");
  assert.equal(unlocked(file, other), undefined);
  const f = JSON.parse(file) as Record<string, string>;
  for (const change of [{ data: f.data.slice(4) }, { tag: f.tag.slice(0, 4) }, { tag: "" }, { iv: f.salt }, { salt: "" }, { data: 5 }]) assert.equal(unlocked(JSON.stringify({ ...f, ...change }), secret), undefined, JSON.stringify(change));
  for (const junk of ["", "{}", "null", "[1]", "{ cut"]) assert.equal(unlocked(junk, secret), undefined);

  assert.deepEqual(newest(secret, file), now, "the renewed one");
  assert.deepEqual(newest(secret, undefined), readSignIn(secret), "the first run");
  assert.deepEqual(newest(other, file), readSignIn(other), "a person has signed in again, and what the old one locked is over");
  assert.deepEqual(newest(secret, "{ cut"), readSignIn(secret));
  assert.throws(() => newest("junk", file), /auth\.json/);
});

test("the date in the access token says when it is time", () => {
  const now = Date.now();
  const at = (hours: number, last = 0): SignIn => ({ ...readSignIn(signIn(1, now + hours * HOUR)), last_refresh: new Date(now - last * HOUR).toISOString() });
  assert.deepEqual([240, 49, 47, 4, 2, -1].map((h) => [isDue(at(h), now), isGood(at(h), now)]), [[false, true], [false, true], [true, true], [true, true], [true, false], [true, false]]);
  assert.equal(isDue(at(240, 24 * 30), now), false, "an old last_refresh alone makes Codex do nothing");
  const opaque = (last?: string): SignIn => ({ ...at(1), tokens: { ...at(1).tokens, access_token: "opaque" }, last_refresh: last });
  assert.equal(endOf(opaque()), undefined);
  assert.deepEqual([isDue(opaque(new Date(now - 5 * 24 * HOUR).toISOString()), now), isDue(opaque(new Date(now - 7 * 24 * HOUR).toISOString()), now), isDue(opaque(), now), isGood(opaque(), now)], [false, true, true, true]);
});

const left = () => readdirSync(dir).filter((f) => f.startsWith("codex-"));

test("Codex renews it days before it runs out, and nothing of it stays behind", { timeout: 600_000 }, async () => {
  ai.set({ openai: { refresh: "refresh-1" } });
  const s = readSignIn(signIn(1, Date.now() + 40 * HOUR));
  const now = await renewed(s, env);
  assert.ok(typeof now === "object");
  assert.equal(now.tokens.refresh_token, "refresh-2");
  assert.ok(endOf(now)!.getTime() > Date.now() + 200 * HOUR);
  assert.equal(now.auth_mode, "chatgpt");
  assert.deepEqual(left(), []);
  assert.deepEqual(ai.calls().map((c) => c.args.join(" ")), ["debug models"], "no AI is asked anything for it");
  // the old refresh token has been used
  assert.equal(await renewed(s, env), "refused");
});

test("when nobody answers, the old one is as good as before", { timeout: 600_000 }, async () => {
  ai.set({ openai: { refresh: "refresh-1", down: true } });
  assert.equal(await renewed(readSignIn(secret), env), "no answer");
  assert.equal(await renewed(readSignIn(secret), { ...env, PATH: "" }), "no answer", "Codex is not there");
  ai.set({ openai: { refresh: "refresh-1" } });
  assert.ok(typeof (await renewed(readSignIn(secret), env)) === "object");
  ai.set({ openai: { refresh: "refresh-1", odd: true } });
  assert.equal(await renewed(readSignIn(secret), env), "no answer", "a file that this bot cannot read, and nothing breaks off");
  assert.deepEqual(left(), []);
});

test("an AI gets no refresh token, and Codex works without one", () => {
  const s = readSignIn(secret);
  const home = path.join(dir, "an agent's");
  codexHome(home, forAgents(s));
  const text = readFileSync(path.join(home, "auth.json"), "utf8");
  assert.ok(!text.includes("refresh-1"));
  assert.equal(JSON.parse(text).tokens.access_token, s.tokens.access_token);
  assert.deepEqual(secretsIn(s).length, 4);
  codexHome(path.join(dir, "with an access token"), undefined);
  assert.ok(!existsSync(path.join(dir, "with an access token", "auth.json")));
});
