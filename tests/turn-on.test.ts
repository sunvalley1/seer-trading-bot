import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { AGENTS } from "../src/agents.js";
import type { AgentState } from "../src/clis.js";
import { agentsSet, chosen, modeNow } from "../src/turn-on.js";

const states = (...missing: string[]): AgentState[] => AGENTS.map((agent) => ({ agent, trouble: missing.includes(agent.cli) ? { what: "it is not there", fix: "run: x" } : undefined }) as AgentState);
const ids = (agents: Array<{ id: string }>) => agents.map((a) => a.id).join(",");
function withSettings(settings: Record<string, string>, work: () => void): void {
  const names = ["BOT_MODE", "AGENTS", "LIQUIDITY_SIGNER", "PASS_COMMAND"];
  const before = names.map((n) => process.env[n]);
  names.forEach((n) => (settings[n] === undefined ? delete process.env[n] : (process.env[n] = settings[n])));
  try {
    work();
  } finally {
    names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
  }
}

test("a new bot trades by itself, with all four", () => {
  withSettings({}, () => {
    assert.equal(modeNow(), "budget");
    assert.equal(ids(chosen({ markets: [] }, "budget", states("codex"))), "opus,fable,astra,sol", "one that cannot run now comes back by itself later");
  });
});

test("a person who approves every trade gets one agent: the first that can run", () => {
  withSettings({}, () => {
    assert.equal(ids(chosen({ markets: [] }, "approve", states())), "opus");
    assert.equal(ids(chosen({ markets: [] }, "approve", states("claude"))), "astra");
    assert.equal(ids(chosen({ markets: [] }, "approve", states("claude", "codex"))), "opus", "none can: it is said what the first one needs");
  });
});

test("the agents of one mode are not taken over into the other, those that were asked for always are", () => {
  withSettings({ BOT_MODE: "budget", AGENTS: "opus,fable,astra,sol" }, () => {
    assert.deepEqual([ids(agentsSet("budget")), ids(agentsSet("approve"))], ["opus,fable,astra,sol", ""]);
    assert.equal(ids(chosen({ markets: [] }, "approve", states())), "opus");
    assert.equal(ids(chosen({ markets: [], agents: [AGENTS[1], AGENTS[2]] }, "approve", states())), "fable,astra");
  });
  withSettings({ BOT_MODE: "approve", AGENTS: "sol" }, () => {
    assert.equal(ids(chosen({ markets: [] }, "approve", states())), "sol");
    assert.equal(ids(chosen({ markets: [] }, "budget", states())), "opus,fable,astra,sol");
  });
});
