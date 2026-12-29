/**
 * Claude Code and Codex, the two programs that run the agents: where they are on this PC, whether they are signed in, and
 * what a person types when they are not.
 *
 * `npm start` asks, and so does every pass before it begins. A program that is signed out or taken off the PC later on would
 * otherwise use up the attempts of every cycle and say why only in a log.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentDef } from "./agents.js";
import { hear } from "./child.js";
import { agentSettings, holdsKey, OWN_SETTINGS, withoutKeys } from "./env.js";
import { cleanName } from "./names.js";

export type CliId = AgentDef["cli"];

export interface Cli {
  id: CliId;
  name: string;
  /** what starts it on a command line; undefined when it is not on this PC, or does not start */
  run?: string;
  /** what one that is on this PC and does not start says about it; "" when it says nothing */
  broken?: string;
  version?: string;
  /** undefined when it does not say: the pass then finds out */
  signedIn?: boolean;
  /** the Codex that comes with the Codex app: it is signed in there, and the app keeps it up to date */
  inApp?: boolean;
}

const NAME: Record<CliId, string> = { claude: "Claude Code", codex: "Codex" };
const PACKAGE: Record<CliId, string> = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };
const SIGN_IN: Record<CliId, string> = { claude: "auth login", codex: "login" };
/** npm 12 leaves out the step that puts Claude Code's program in place, unless it is told not to. */
const npm12 = Number(/\bnpm\/(\d+)/.exec(process.env.npm_config_user_agent ?? "")?.[1]) >= 12;
export const install = (id: CliId): string => "npm install -g " + PACKAGE[id] + "@latest" + (id === "claude" && npm12 ? " --allow-scripts=" + PACKAGE[id] : "");
/** How it is started by hand: by its name, or by its whole path where that name is not known. */
const typed = (cli: Pick<Cli, "id" | "run">) => (!cli.run || cli.run === cli.id ? cli.id : /\s/.test(cli.run) ? "& " + cli.run : cli.run.replaceAll('"', ""));

const win = process.platform === "win32";
/** Windows does not care how the name of a variable is spelled; a copy of the environment does. */
const get = (env: NodeJS.ProcessEnv, name: string) => env[name] ?? Object.entries(env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1];
const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

let lasting: string[] | undefined;
/** The variables Windows gives every new program of this user, a scheduled one too. */
function lastingNames(): string[] {
  if (!win) return [];
  return (lasting ??= ["HKCU\\Environment", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"].flatMap((key) => {
    const r = spawnSync("reg", ["query", key], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
    return [...String(r.stdout ?? "").matchAll(/^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s/gm)].map((m) => m[1].toUpperCase());
  }));
}

/**
 * The environment an AI is started with, and asked about its sign-in with: no wallet key, and nothing that belongs to the AI
 * this was started from. An assistant that types `npm start` or `npm run pass` hands down its own sign-in, server and session
 * (CLAUDECODE, ANTHROPIC_BASE_URL and more). The scheduled runs have none of that, so an answer that rests on it would be
 * wrong for them, and one Claude Code does not start inside another.
 */
export function aiEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = withoutKeys(env);
  if (!["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_CI"].some((k) => get(env, k))) return out;
  const kept = lastingNames();
  for (const name of Object.keys(out)) {
    if (!/^(CLAUDE|ANTHROPIC|CODEX|OPENAI)/i.test(name)) continue;
    const own = OWN_SETTINGS.get(name);
    if (own !== undefined) out[name] = own;
    else if (!kept.includes(name.toUpperCase())) delete out[name];
  }
  return out;
}

/** The program's file in one of the folders that are searched when its name is typed. */
function onPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const endings = win ? (get(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of (get(env, "PATH") ?? "").split(path.delimiter).map((d) => d.replace(/^"|"$/g, "")).filter(Boolean))
    for (const ending of endings) if (isFile(path.join(dir, name + ending))) return path.join(dir, name + ending);
  return undefined;
}

/**
 * The Codex inside the Codex app. The app is a Windows package whose folder changes with every update, so it is looked up each
 * time. Before it was a package it kept Codex under %LOCALAPPDATA%\OpenAI\Codex\bin. That copy stays behind and is not updated:
 * on 12 December 2026 OpenAI refused it the newest model, so it only counts when there is no other.
 */
async function inCodexApp(env: NodeJS.ProcessEnv): Promise<string[]> {
  if (!win) return [];
  const found: string[] = [];
  const said = await hear('powershell.exe -NoProfile -NonInteractive -Command "Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | ForEach-Object { $_.InstallLocation }"', { env });
  for (const dir of said.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) found.push(path.join(dir, "app", "resources", "codex.exe"));
  const old = path.join(get(env, "LOCALAPPDATA") ?? "", "OpenAI", "Codex", "bin");
  try {
    found.push(...readdirSync(old).map((d) => path.join(old, d, "codex.exe")).filter(isFile).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs));
  } catch {
    /* there is none */
  }
  return found.filter(isFile);
}

/** 2.1.346 out of "2.1.346 (Claude Code)", 0.180.0 out of "codex-cli 0.180.0-alpha.5"; the ending is kept apart. */
const parts = (version: string) => {
  const m = /(\d+)\.(\d+)\.(\d+)(-\S+)?/.exec(version);
  return m ? { numbers: [Number(m[1]), Number(m[2]), Number(m[3])], text: m[0] } : undefined;
};
/** Whether version `a` came before `b`. A test version counts as the version it leads to. */
export function older(a: string | undefined, b: string | undefined): boolean {
  const x = parts(a ?? "")?.numbers, y = parts(b ?? "")?.numbers;
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

const quoted = (file: string) => (win ? '"' + file + '"' : "'" + file.replaceAll("'", "'\\''") + "'");

type Found = Omit<Cli, "signedIn">;

/** Why a program did not start, out of all that it printed: the line that names the fault, else the last one. */
function fault(printed: string): string {
  const lines = printed.split(/\r?\n/).filter((l) => l.trim() && !holdsKey(l));
  return cleanName(lines.find((l) => /error|cannot|could not|not recognized|not found|denied|failed/i.test(l)) ?? lines.at(-1) ?? "", 200);
}

/** Where the program is and which version. Of the Codex a person installed and the one in the app it is the newer one, because the newest models need it. */
async function find(id: CliId, env: NodeJS.ProcessEnv, app: typeof inCodexApp): Promise<Found> {
  const home = get(env, "USERPROFILE") ?? get(env, "HOME") ?? os.homedir();
  const known = onPath(id, env);
  // where their installers put them; that folder is not always among those that are searched, least of all by a scheduled task
  const usual = [path.join(home, ".local", "bin", id + (win ? ".exe" : "")), ...(win && get(env, "APPDATA") ? [path.join(get(env, "APPDATA")!, "npm", id + ".cmd")] : [])];
  const here = [...(known ? [id as string] : []), ...usual.filter((f) => isFile(f) && f.toLowerCase() !== known?.toLowerCase()).map(quoted)];
  const inApp = id === "codex" ? (await app(env)).map(quoted) : [];
  let broken: string | undefined;
  /** It answers. npm can leave the command there without the program behind it, and an app's old copy can be damaged. */
  const works = async (run: string | undefined): Promise<Found | undefined> => {
    if (!run) return undefined;
    const said = await hear(run + " --version", { env });
    const version = parts(said.out)?.text;
    if (version || said.code === null) return { id, name: NAME[id], run, version, inApp: inApp.includes(run) };
    broken ??= fault(said.err.trim() || said.out);
    return undefined;
  };
  const [mine, theirs] = await Promise.all([works(here[0]), works(inApp[0])]);
  if (mine && theirs) return older(mine.version, theirs.version) ? theirs : mine;
  if (mine ?? theirs) return (mine ?? theirs)!;
  for (const run of [...here.slice(1), ...inApp.slice(1)]) {
    const other = await works(run);
    if (other) return other;
  }
  return { id, name: NAME[id], ...(broken === undefined ? {} : { broken }) };
}

async function signedIn(cli: Found, env: NodeJS.ProcessEnv): Promise<boolean | undefined> {
  if (cli.id === "codex") {
    if (get(env, "CODEX_API_KEY")?.trim()) return true; // `codex exec` takes it without a sign-in, and `login status` does not know
    // what it prints is never repeated: it can show a part of a key
    const { code, out, err } = await hear(cli.run + " login status", { env });
    if (code === 0) return true;
    return /not logged in/i.test(out + err) ? false : undefined;
  }
  const { out } = await hear(cli.run + " auth status --json", { env });
  try {
    const said = JSON.parse(out.slice(out.indexOf("{"))) as { loggedIn?: unknown };
    return typeof said.loggedIn === "boolean" ? said.loggedIn : undefined;
  } catch {
    return undefined; // a version from before that question existed, or no answer in time
  }
}

/** The program as it is on this PC now. `codexHome`: the folder of this agent's own Codex sign-in, when it has one. */
export async function findCli(id: CliId, codexHome?: string, env: NodeJS.ProcessEnv = aiEnv(), app = inCodexApp): Promise<Cli> {
  const own = codexHome ? { ...env, CODEX_HOME: codexHome } : env;
  const cli = await find(id, own, app);
  return cli.run ? { ...cli, signedIn: await signedIn(cli, own) } : cli;
}

/**
 * What keeps this program from running an agent, and what a person does about it; undefined when nothing does. Where it was never
 * installed there may be nothing to do: many people have only one of the two plans.
 */
export function trouble(cli: Cli, codexHome?: string): { what: string; fix: string } | undefined {
  const signIn = typed(cli) + " " + SIGN_IN[cli.id], anew = install(cli.id) + "   and then: " + signIn;
  if (cli.broken !== undefined) return { what: cli.name + " is on this PC and does not start" + (cli.broken ? ": " + cli.broken : ""), fix: "To fix it, install it again: " + anew };
  if (!cli.run) return { what: cli.name + " is not on this PC" + (cli.id === "claude" ? " (the Claude app alone is not enough)" : ""), fix: "If you have a " + (cli.id === "claude" ? "Claude" : "ChatGPT") + " plan, run: " + anew };
  if (cli.signedIn !== false) return undefined;
  if (codexHome) return { what: cli.name + " is signed out in the folder " + codexHome, fix: "To fix it, sign in with CODEX_HOME set to that folder: " + signIn };
  return { what: cli.name + " is signed out", fix: "To fix it, " + (cli.inApp ? "open the Codex app and sign in there" : "run: " + signIn) };
}

/** The newest version anybody can install; undefined when npm does not say so within a few seconds. */
export async function newestOnNpm(id: CliId): Promise<string | undefined> {
  try {
    const r = await fetch("https://registry.npmjs.org/" + PACKAGE[id] + "/latest", { signal: AbortSignal.timeout(6000) });
    return r.ok ? parts(String(((await r.json()) as { version?: unknown }).version))?.text : undefined;
  } catch {
    return undefined;
  }
}

/** One sentence when a newer version is out, because the newest models need it. The Codex app updates itself. */
export async function outdated(cli: Cli, newest = newestOnNpm): Promise<string | undefined> {
  if (!cli.run || cli.inApp) return undefined;
  const latest = await newest(cli.id);
  return older(cli.version, latest) ? cli.name + " " + parts(cli.version!)!.text + " is not the newest (" + latest + "). The newest models need it. Run: " + (cli.id === "claude" ? typed(cli) + " update" : install(cli.id)) : undefined;
}

export interface AgentState {
  agent: AgentDef;
  /** undefined for an agent with a command of its own that is neither Claude Code nor Codex */
  cli?: Cli;
  trouble?: { what: string; fix: string };
}

/** The program a command starts: the first word of it, when that is Claude Code or Codex. */
export function cliOf(command: string): CliId | undefined {
  const m = /^\s*(claude|codex)(?=\s|$)/.exec(command);
  return m ? (m[1] as CliId) : undefined;
}

/** The command with the program spelled so that it starts here: Codex may only be inside the Codex app. */
export const commandWith = (command: string, cli: Cli | undefined) => (cli?.run ? command.replace(/^\s*(claude|codex)(?=\s|$)/, () => cli.run!) : command);

/** Which of these agents can run on this PC. A program two agents share is asked once. */
export async function agentStates(agents: readonly AgentDef[], look: typeof findCli = findCli): Promise<AgentState[]> {
  const asked = new Map<string, Promise<Cli>>();
  const env = aiEnv();
  return Promise.all(
    agents.map(async (agent) => {
      const own = agentSettings(agent.id);
      const id = cliOf(own.command ?? agent.command);
      if (!id) return { agent };
      const home = id === "codex" ? own.codexHome : undefined;
      const key = id + "|" + (home ?? "");
      if (!asked.has(key)) asked.set(key, look(id, home, env));
      const cli = await asked.get(key)!;
      return { agent, cli, trouble: trouble(cli, home) };
    }),
  );
}
