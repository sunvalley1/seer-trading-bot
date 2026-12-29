import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { agentDef } from "../src/agents.js";
import { expandModelPlaceholders, hasPlaceholders } from "../src/latest-model.js";

// a Codex folder of its own: the real one holds the owner's sign-in
const home = mkdtempSync(path.join(os.tmpdir(), "seer-codex-"));
const env = { CODEX_HOME: home };
const offer = (models: unknown) => writeFileSync(path.join(home, "models_cache.json"), typeof models === "string" ? models : JSON.stringify({ models }));
const levels = (...names: string[]) => names.map((effort) => ({ effort }));

test.after(() => rmSync(home, { recursive: true, force: true }));

test("the newest listed model of the family runs at its deepest reasoning", () => {
  offer([
    { slug: "gpt-6.9-astra", supported_reasoning_levels: levels("low", "high") },
    { slug: "gpt-6.10-astra", supported_reasoning_levels: levels("ultra", "low", "max", "xhigh", "persistent") },
    { slug: "gpt-7-astra", visibility: "hide", supported_reasoning_levels: levels("ultra") },
    { slug: "gpt-9-sol", supported_reasoning_levels: levels("high", "xhigh") },
  ]);
  assert.match(expandModelPlaceholders(agentDef("astra").command, env), /^codex exec -m gpt-6\.10-astra -c model_reasoning_effort=max -c agents\.enabled=false --dangerously/);
  assert.match(expandModelPlaceholders(agentDef("sol").command, env), /^codex exec -m gpt-9-sol -c model_reasoning_effort=xhigh /);
});

test("what Codex says when it is asked comes before what it kept", () => {
  offer([{ slug: "gpt-6-sol", supported_reasoning_levels: levels("high") }]);
  const asked = JSON.stringify({ models: [{ slug: "gpt-7-sol", visibility: "list", supported_reasoning_levels: levels("high", "max") }] });
  assert.match(expandModelPlaceholders(agentDef("sol").command, env, asked), /-m gpt-7-sol -c model_reasoning_effort=max /);
  assert.match(expandModelPlaceholders(agentDef("sol").command, { CODEX_HOME: path.join(home, "missing") }, asked), /-m gpt-7-sol /);
  for (const nothing of ["", "error: unrecognized subcommand", "{}", '{"models":[]}']) assert.match(expandModelPlaceholders(agentDef("sol").command, env, nothing), /-m gpt-6-sol /);
  assert.deepEqual(["codex -m {latest:sol}", "codex -c e={max_effort}", agentDef("fable").command].map(hasPlaceholders), [true, true, false]);
});

test("a way of working is never taken for a depth of reasoning", () => {
  offer([{ slug: "gpt-7-sol", supported_reasoning_levels: levels("high", "xhigh", "ultra", "persistent") }]);
  assert.match(expandModelPlaceholders(agentDef("sol").command, env), /model_reasoning_effort=xhigh /);
  offer([{ slug: "gpt-7-sol", supported_reasoning_levels: levels("ultra", "persistent") }]);
  assert.throws(() => expandModelPlaceholders(agentDef("sol").command, env), /no reasoning depth.*ultra, persistent/);
});

test("a command without placeholders is left alone, with no Codex folder needed", () => {
  const { command } = agentDef("opus");
  assert.equal(expandModelPlaceholders(command, { CODEX_HOME: path.join(home, "missing") }), command);
});

test("a name that could do harm on a command line is never put on one", () => {
  offer([{ slug: "gpt-99&calc-astra", supported_reasoning_levels: levels("max") }, { slug: "gpt-5.6-astra", supported_reasoning_levels: ["max"] }]);
  assert.equal(expandModelPlaceholders("codex -m {latest:astra}", env), "codex -m gpt-5.6-astra");
});

test("what is missing is said plainly", () => {
  assert.throws(() => expandModelPlaceholders("codex -m {latest:astra}", { CODEX_HOME: path.join(home, "missing") }), /codex login/);
  offer("{ half");
  assert.throws(() => expandModelPlaceholders("codex -m {latest:astra}", env), /could not be read/);
  offer([{ slug: "gpt-5.6-sol" }]);
  assert.throws(() => expandModelPlaceholders("codex -m {latest:astra}", env), /offered no model called astra/);
  assert.throws(() => expandModelPlaceholders("codex -m {latest:sol} -c e={max_effort}", env), /no reasoning depth/);
  assert.throws(() => expandModelPlaceholders("codex -c e={max_effort}", env), /without \{latest/);
  assert.throws(() => expandModelPlaceholders("codex -m {latest:sol} {latest:astra}", env), /keep one/);
});
