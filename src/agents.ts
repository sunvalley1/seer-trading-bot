/**
 * The four agents that can trade from this folder, each with a wallet, a queue and reports of its own (paths.ts,
 * env.ts). They judge the same markets independently: none ever reads another's folder.
 *
 * `command` is what runs the agent, with the pass prompt on stdin; agents/<id>/agent.json may name another. "opus" and
 * "fable" are Claude Code's own names for the newest model of each family. Codex has no such names, so {latest:...} and
 * {max_effort} are filled in just before a run (latest-model.ts).
 *
 * agents.enabled=false keeps Codex to one agent per pass instead of a crowd of helpers, which cost several times as much and
 * wear Windows out. It is the only switch that does it in Codex 0.180: `--disable multi_agent` is still accepted and changes
 * nothing (measured on 23 December 2026). Codex now also has --no-subagents and --effort, but an older one stops at them.
 *
 * PowerShell is among Claude Code's tools because on Windows it is the shell Claude reaches for first, and the only one it has
 * where Git for Windows is not installed. A pass has nobody who could allow it, so without this it could run no command at all.
 *
 * This file must not import env.ts: env.ts needs the table to know which agent it is running as.
 */
export interface AgentDef {
  id: "opus" | "fable" | "astra" | "sol";
  name: string;
  cli: "claude" | "codex";
  command: string;
}

const claude = (model: string) => "claude -p --model " + model + " --effort max --allowedTools Bash,PowerShell,Read,Grep,Glob,WebFetch,WebSearch,Write";
const codex = (family: string) => "codex exec -m {latest:" + family + "} -c model_reasoning_effort={max_effort} -c agents.enabled=false --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check";

export const AGENTS: readonly AgentDef[] = [
  { id: "opus", name: "Opus", cli: "claude", command: claude("opus") },
  { id: "fable", name: "Fable", cli: "claude", command: claude("fable") },
  { id: "astra", name: "Astra", cli: "codex", command: codex("astra") },
  { id: "sol", name: "Sol", cli: "codex", command: codex("sol") },
];

/** The agent with this id, in any spelling of upper and lower case. Anything else is an error that lists the four. */
export function agentDef(id: string): AgentDef {
  const def = AGENTS.find((a) => a.id === id.trim().toLowerCase());
  if (!def) throw new Error('There is no agent called "' + id.trim().slice(0, 40) + '". Use one of: ' + AGENTS.map((a) => a.id).join(", ") + ".");
  return def;
}

/** The agents this folder runs: AGENTS in .env, for example AGENTS=opus,fable,astra,sol. None when it is not set. */
export function enabledAgents(names = process.env.AGENTS): AgentDef[] {
  const named = (names ?? "").split(/[\s,]+/).filter(Boolean).map(agentDef);
  return [...new Set(named)];
}
