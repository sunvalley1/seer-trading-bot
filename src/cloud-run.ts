/** What the jobs of one run on GitHub tell each other, and what they tell the person: on the page of the run, and in its log. */
import type { ChildProcess } from "node:child_process";
import { appendFileSync } from "node:fs";
import { inspect } from "node:util";
import { agentDef, type AgentDef } from "./agents.js";
import { hear } from "./child.js";
import { aiEnv, install, type CliId } from "./clis.js";
import { CHAINS, type ChainId } from "./config.js";
import { cleanName } from "./market-ref.js";

/** An agent on a chain. */
export interface Place {
  agent: AgentDef;
  chain: ChainId;
}
/** "opus:100 fable:100", as one job hands it to the next. */
export const placesText = (all: readonly Place[]): string => all.map((p) => p.agent.id + ":" + p.chain).join(" ");
export function placesIn(text: string | undefined): Place[] {
  return (text ?? "").split(/\s+/).filter(Boolean).map((one) => {
    const m = /^([a-z]+):(\d+)$/.exec(one);
    if (!m || !(Number(m[2]) in CHAINS)) throw new Error("This is not an agent and a chain, like opus:100: " + one.slice(0, 40));
    return { agent: agentDef(m[1]), chain: Number(m[2]) as ChainId };
  });
}
/** The chains of each agent, in the order in which the agents came. */
export function byAgent(all: readonly Place[]): Array<{ agent: AgentDef; chains: ChainId[] }> {
  const out = new Map<AgentDef, ChainId[]>();
  for (const { agent, chain } of all) out.set(agent, [...(out.get(agent) ?? []), chain]);
  return [...out].map(([agent, chains]) => ({ agent, chains }));
}

/** Hands a value to the later steps and jobs. */
export function give(name: string, value: string): void {
  if (/[\r\n]/.test(value)) throw new Error("The value of " + name + " has to be one line.");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, name + "=" + value + "\n");
  console.log("  " + name + ": " + (value || "(nothing)"));
}

/** A line of the log that may have somebody else's text in it. GitHub finds its older kind of command anywhere in a line; the newer one only counts where a line begins, and there is always a word of ours. */
export const inLog = (line: string): string => line.replaceAll("##[", "# #[").replace(/[^\P{C}\t]/gu, "");

/** Adds to the text on the page of the run, which is Markdown. */
export function tell(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown.trim() + "\n\n");
  console.log(["", ...markdown.trim().split("\n").map(inLog), ""].join("\n"));
}
/** An error with all that belongs to it, for whoever looks after the bot. */
export const trace = (e: unknown): void => console.error(inspect(e).split("\n").map((l) => "| " + inLog(l)).join("\n"));
const oneLine = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
/** A line at the top of that page, with a red, yellow or blue sign. GitHub reads it from the log, where each command is a line. */
export const flag = (kind: "error" | "warning" | "notice", text: string): void => console.log("::" + kind + "::" + oneLine(text));
/** GitHub leaves this text out of the log from now on. */
export const hide = (secret: string): void => void (process.env.GITHUB_ACTIONS && console.log("::add-mask::" + oneLine(secret)));

/** Asks GitHub's API about this copy, or has it do something there. `path`: the address after that of the copy. `why`: it did not work, and this is the reason. */
export async function github<T>(path: string, send?: { method: "POST" | "PATCH"; body: object }): Promise<{ told?: T; why?: string }> {
  const { GITHUB_API_URL = "https://api.github.com", GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  try {
    const r = await fetch(GITHUB_API_URL + "/repos/" + GITHUB_REPOSITORY + path, {
      method: send?.method,
      headers: { accept: "application/vnd.github+json", authorization: "Bearer " + GH_TOKEN },
      body: send && JSON.stringify(send.body),
      signal: AbortSignal.timeout(20_000),
    });
    const told = (await r.json()) as T & { message?: string };
    return r.ok ? { told } : { why: r.status + " " + told.message };
  } catch (e) {
    return { why: (e as Error).message };
  }
}

/** Text of somebody else in the middle of ours. It stays text, whatever is in it: no link, no picture, and no name that gets a message. */
export const code = (text: string, max = 120): string => "`" + (cleanName(text, max).replaceAll("`", "'") || " ") + "`";

/** The branch that this run works on, and keeps its state in. */
export const branch = () => process.env.GITHUB_REF_NAME ?? "main";
const home = () => (process.env.GITHUB_SERVER_URL ?? "https://github.com") + "/" + (process.env.GITHUB_REPOSITORY ?? "");
/** The pages of this copy that a person is sent to. */
export const page = {
  newSecret: () => home() + "/settings/secrets/actions/new",
  secrets: () => home() + "/settings/secrets/actions",
  newVariable: () => home() + "/settings/variables/actions/new",
  variables: () => home() + "/settings/variables/actions",
  settings: () => home() + "/settings",
  run: () => home() + "/actions/workflows/seer-bot.yml",
  /** a file of the copy, by its path in it */
  file: (path: string) => home() + "/blob/" + branch() + "/" + path.split("/").map(encodeURIComponent).join("/"),
};

/** Puts the newest Claude Code or Codex on GitHub's computer. npm's site does not always answer the first time, and `say` hears of it. */
export async function getProgram(id: CliId, env: NodeJS.ProcessEnv = aiEnv(), say: (line: string) => void = console.log): Promise<boolean> {
  // The "npm run -s" around this tells every npm in it to say nothing, not even why it failed. And Codex needs no step of its own to
  // get into its place (Claude Code does), so nothing of it is to run for the user who may do everything here.
  const line = install(id) + " --loglevel=error" + (id === "codex" ? " --ignore-scripts" : "");
  for (const wait of [0, 10, 30]) {
    await new Promise((r) => setTimeout(r, wait * 1000));
    const { code, out, err } = await hear(line, { env, ms: 5 * 60_000 });
    if (code === 0) return true;
    say(line + " did not work: " + inLog((err.trim() || out.trim()).split("\n").slice(-6).join(" ")).slice(0, 600));
  }
  return false;
}

/** An AI can print without end. This much of it goes into the log. */
const MOST_SAID = 2_000_000;
/**
 * What a program prints goes into the log line by line, behind the name of whom it is for: without a secret in it, and never at the
 * start of a line, where GitHub would take some of it for a command. Returns the end of what it said, for whoever wants to look.
 */
export function listen(child: Pick<ChildProcess, "stdout" | "stderr">, who: string, secrets: readonly string[] = []): { end(): string } {
  let room = MOST_SAID;
  let tail = "";
  // setup-node has GitHub look for the errors of these two programs in the log, and show their text at the top of the page. Nobody
  // runs them here: a line that looks like one would be an AI's, telling the person something in the name of GitHub.
  for (const owner of ["tsc", "eslint-stylish", "eslint-compact"]) console.log("::remove-matcher owner=" + owner + "::");
  const print = (text: string) => {
    if (room <= 0) return;
    let l = text;
    for (const s of secrets) l = l.replaceAll(s, "***");
    l = who + " | " + inLog(l).slice(0, 2000);
    room -= l.length;
    console.log(room > 0 ? l : who + " | (it said a great deal more, which is left out here)");
  };
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream
      ?.setEncoding("utf8")
      .on("data", (piece: string) => {
        tail = (tail + piece).slice(-20_000);
        const lines = piece.split("\n");
        lines[0] = rest + lines[0];
        rest = lines.pop()!.slice(0, 65_536); // the end of a line without end is left out
        lines.forEach(print);
      })
      .on("close", () => rest && print(rest));
  }
  return { end: () => tail };
}
