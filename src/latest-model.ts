/**
 * Fills in the model placeholders an agent's command may carry (agents.ts), so an agent always runs the newest model
 * of its family at that model's deepest reasoning, without anyone editing a file when a new version ships:
 *
 *   {latest:astra}   the newest listed Codex model whose name ends in "-astra" (gpt-6.2-astra on 11 December 2026,
 *                    gpt-6.3-astra from 12 December); {latest:sol} works the same way
 *   {max_effort}     the deepest reasoning level that model supports ("max" for Astra and Sol)
 *
 * Codex has no "latest" name of its own, so this reads the list of models the signed-in account is offered: what Codex says
 * when it is asked (`codex debug models`, which looks for new ones first), else what it kept from its last run in
 * <CODEX_HOME>/models_cache.json (default ~/.codex). Hidden models are skipped: they are the ones the account can no longer
 * run (gpt-5.6-sol on 4 November 2026).
 *
 * A level that is a way of working rather than a depth of reasoning is not taken for {max_effort}, although Codex lists it
 * after the deepest one. "ultra" means a crowd of helper agents that each think less deeply: Codex 0.180 sends the model
 * "xhigh" for it, and "max" for max (measured on 23 December 2026). "persistent" is told to keep working for up to 24 hours,
 * so a pass run in it would reach its time limit (PASS_TIMEOUT_MIN) and be ended with no report. Only the levels in DEPTH
 * count; a level this file does not know is reported, so a new deeper one can be added to DEPTH by hand.
 *
 * Claude needs no placeholder: `claude --model opus|fable --effort max` already means the newest of that family.
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

type CodexModel = { slug?: string; visibility?: string; supported_reasoning_levels?: Array<{ effort?: string } | string> };

// Reasoning depths, shallowest first: {max_effort} is the deepest of these the model lists.
const DEPTH = ["minimal", "low", "medium", "high", "xhigh", "max"];
// Levels known to be ways of working rather than depths; skipped without a warning.
const MODES = ["ultra", "persistent"];

/** The version in a model's name; none when the name is not one that may go on a command line. */
function versionOf(slug: string): number[] {
  const m = /^gpt-(\d+(?:\.\d+)*)-[a-z0-9.-]+$/i.exec(slug);
  return m ? m[1].split(".").map(Number) : [];
}

function newer(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The models in a list that Codex printed or kept; undefined when it is not one. */
function modelsIn(text: string | undefined): CodexModel[] | undefined {
  try {
    const raw = JSON.parse(text ?? "");
    const models = Array.isArray(raw) ? raw : raw?.models;
    return Array.isArray(models) && models.length ? models : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a command has to be filled in, so that Codex need not be asked for nothing. */
export const hasPlaceholders = (cmd: string) => /\{latest:[a-z0-9-]+\}|\{max_effort\}/i.test(cmd);

/** `asked`: what `codex debug models` just printed, when it was asked. */
export function expandModelPlaceholders(cmd: string, env: NodeJS.ProcessEnv = process.env, asked?: string): string {
  const families = [...new Set([...cmd.matchAll(/\{latest:([a-z0-9-]+)\}/gi)].map((m) => m[1].toLowerCase()))];
  if (!families.length) {
    if (cmd.includes("{max_effort}")) throw new Error("The agent's command uses {max_effort} without {latest:<family>}, so there is no model to read it from.");
    return cmd;
  }
  if (families.length > 1) throw new Error("The agent's command names two model families, " + families.join(" and ") + ": keep one.");
  const family = families[0];
  const cache = path.join(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "models_cache.json");
  let models = modelsIn(asked);
  if (!models) {
    if (!existsSync(cache)) throw new Error("Codex has not saved its list of models yet (" + cache + "). Sign in with `codex login` and run `codex` once, then try again.");
    models = modelsIn(readFileSync(cache, "utf8"));
    if (!models) throw new Error("Codex's list of models could not be read (" + cache + "). Run `codex` once, then try again.");
  }
  let best: CodexModel | undefined;
  for (const m of models) {
    if (!m.slug || m.visibility === "hide" || !m.slug.toLowerCase().endsWith("-" + family) || !versionOf(m.slug).length) continue;
    if (!best || newer(versionOf(m.slug), versionOf(best.slug!))) best = m;
  }
  if (!best) throw new Error("This Codex account is offered no model called " + family + " (" + cache + ").");
  const levels = (best.supported_reasoning_levels ?? []).map((l) => (typeof l === "string" ? l : l.effort)).filter(Boolean) as string[];
  const top = levels.filter((l) => DEPTH.includes(l)).sort((a, b) => DEPTH.indexOf(a) - DEPTH.indexOf(b)).at(-1) ?? "";
  if (cmd.includes("{max_effort}")) {
    if (!top) throw new Error(best.slug + " lists no reasoning depth that src/latest-model.ts knows (" + (levels.join(", ") || "none") + ").");
    const unknown = levels.filter((l) => !DEPTH.includes(l) && !MODES.includes(l));
    if (unknown.length) console.warn("{max_effort}: " + best.slug + " also lists " + unknown.join(", ") + ", which src/latest-model.ts does not know; using " + top + ". If one of them is a deeper level, add it to DEPTH there.");
  }
  return cmd.replace(/\{latest:[a-z0-9-]+\}/gi, best.slug!).replaceAll("{max_effort}", top);
}
