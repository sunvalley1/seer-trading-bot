import assert from "node:assert/strict";
import test from "node:test";
import { agentDef, AGENTS, enabledAgents } from "../src/agents.js";

const ids = (value: string | undefined) => {
  if (value === undefined) delete process.env.AGENTS;
  else process.env.AGENTS = value;
  return enabledAgents().map((a) => a.id);
};

test("there are four agents, two of Claude Code and two of Codex, each running the newest model of its family", () => {
  assert.deepEqual(AGENTS.map((a) => [a.id, a.name, a.cli]), [["opus", "Opus", "claude"], ["fable", "Fable", "claude"], ["astra", "Astra", "codex"], ["sol", "Sol", "codex"]]);
  for (const a of AGENTS) assert.match(a.command, a.cli === "claude" ? new RegExp("^claude -p --model " + a.id + " --effort max --allowedTools \\S+$") : new RegExp("^codex exec -m \\{latest:" + a.id + "\\} -c model_reasoning_effort=\\{max_effort\\} -c agents\\.enabled=false "));
});

test("AGENTS names the ones this folder runs, in its order; without it there are none", () => {
  assert.deepEqual(ids(undefined), []);
  assert.deepEqual(ids("  "), []);
  assert.deepEqual(ids("opus,fable,astra,sol"), ["opus", "fable", "astra", "sol"]);
  assert.deepEqual(ids(" Sol, opus sol "), ["sol", "opus"]);
  assert.throws(() => ids("opus,gemini"), /"gemini".*opus, fable, astra, sol/);
});

test("an unknown agent is an error that lists the four", () => {
  assert.equal(agentDef(" FABLE ").id, "fable");
  assert.throws(() => agentDef("gpt"), { message: 'There is no agent called "gpt". Use one of: opus, fable, astra, sol.' });
});
