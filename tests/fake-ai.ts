/**
 * Stand-ins for Claude Code and Codex: small programs that answer what the bot asks them and, given a pass's prompt, do what
 * the test wants. A test never starts the real ones: they would cost money, and what they say depends on the PC.
 *
 * With `openai` this Codex treats its auth.json as the real one does (tried with 0.180 on 24 December 2026): it is signed in when
 * there is an access token, renews one that has run out before it does anything else, and goes on with the old one when it cannot.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Fake {
  /** undefined: it prints nothing that looks like a version, as an npm command without its program does */
  version?: string;
  signedIn?: boolean;
  /** signed in only when CODEX_HOME is this folder */
  home?: string;
}
export interface Does {
  claude?: Fake;
  codex?: Fake;
  /**
   * What a pass does, for all agents, by agent id, or for one chain of an agent ("opus:10"). "report": decides no trade. "trade": runs `queue add` with `queue`, then
   * reports. "queue only": the same without a report. "crash": exit 1. "hang": never ends. "refused": says it is signed out.
   * "leaves": decides no trade, and leaves a program running that has its output open ("left <pid>"). "script": runs `script`,
   * JavaScript that knows `folder`, `report`, `fs` and `path`, and does nothing else.
   */
  work?: Work | Record<string, Work>;
  /** the number that a "crash" ends with, when it is not 1 */
  exit?: number;
  /** the arguments of `queue add`, one list for each trade */
  queue?: string[][];
  script?: string;
  /** what `codex login` writes into its auth.json; without it nobody signs in */
  login?: string;
  /** what OpenAI knows of the ChatGPT sign-in: the one refresh token it takes, and whether it answers at all. `odd`: Codex writes down the new one as no Codex does today */
  openai?: { refresh: string; down?: boolean; odd?: boolean };
}
type Work = "report" | "trade" | "queue only" | "crash" | "hang" | "refused" | "leaves" | "script";
export interface Call {
  cli: string;
  args: string[];
  agent?: string;
  prompt?: string;
  /** the names of all it could see in its environment */
  sees: string[];
}

/** auth.json as `codex login` writes it. Number `n` has the refresh token "refresh-<n>"; `end` is when its access token runs out. */
export function signIn(n: number, end: number): string {
  const jwt = (more: object) => [{ alg: "RS256", typ: "JWT" }, { email: "nobody@example.com", ...more }].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".") + ".c2lnbmVk";
  return JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: jwt({ n }), access_token: jwt({ n, exp: Math.floor(end / 1000) }), refresh_token: "refresh-" + n, account_id: "account-1" }, last_refresh: new Date().toISOString() }, null, 2);
}

const PROGRAM = `
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [cli, ...args] = process.argv.slice(2);
const does = JSON.parse(readFileSync(new URL("fake.json", import.meta.url), "utf8"));
const me = does[cli] ?? {};
const line = args.join(" ");
const call = { cli, args, agent: process.env.SEER_AGENT, sees: Object.keys(process.env) };
const noted = () => appendFileSync(new URL("calls.jsonl", import.meta.url), JSON.stringify(call) + "\\n");
const auth = new URL("file:///" + (process.env.CODEX_HOME ?? "").replaceAll("\\\\", "/") + "/auth.json");
const read = () => { try { return JSON.parse(readFileSync(auth, "utf8")); } catch { return undefined; } };
const claims = (t) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString());
const live = () => { const a = read(); return !!a?.tokens?.access_token && !(claims(a.tokens.access_token).exp * 1000 < Date.now()); };
let trouble = "";
if (cli === "codex" && does.openai && ["debug models", "exec"].some((c) => line.startsWith(c)) && read()?.tokens && !live()) {
  const a = read();
  if (does.openai.down) trouble = "ERROR Failed to refresh token: error sending request";
  else if (a.tokens.refresh_token !== does.openai.refresh) trouble = "ERROR Failed to refresh token: Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.";
  else {
    const n = Number(/\\d+$/.exec(does.openai.refresh)[0]) + 1;
    const jwt = [{ alg: "RS256", typ: "JWT" }, { ...claims(a.tokens.access_token), n, exp: Math.floor(Date.now() / 1000) + 240 * 3600 }].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".") + ".c2lnbmVk";
    writeFileSync(auth, JSON.stringify({ ...a, tokens: { ...a.tokens, access_token: jwt, refresh_token: "refresh-" + n, ...(does.openai.odd ? { id_token: undefined } : {}) }, last_refresh: new Date().toISOString() }, null, 2));
    writeFileSync(new URL("fake.json", import.meta.url), JSON.stringify({ ...does, openai: { refresh: "refresh-" + n } }));
  }
}
const signedIn = cli === "codex" && does.openai ? !!process.env.CODEX_API_KEY || live() : me.home ? process.env.CODEX_HOME === me.home : me.signedIn !== false;
if (line === "--version") {
  noted();
  if (me.version === undefined) { console.error("Error: Cannot find module"); process.exit(1); }
  console.log(cli === "claude" ? me.version + " (Claude Code)" : "codex-cli " + me.version);
} else if (line === "auth status --json") {
  noted();
  console.log(JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? "claude.ai" : "none" }, null, 2));
  process.exit(signedIn ? 0 : 1);
} else if (line === "login") {
  noted();
  if (!does.login) { console.error("Login was canceled"); process.exit(1); }
  writeFileSync(auth, does.login);
} else if (line === "login status") {
  noted();
  console.error(signedIn ? "Logged in using ChatGPT" : "Not logged in");
  process.exit(signedIn ? 0 : 1);
} else if (line === "debug models") {
  noted();
  console.log(JSON.stringify({ models: ["astra", "sol"].map((f) => ({ slug: "gpt-9-" + f, visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "max" }, { effort: "ultra" }] })) }));
} else {
  let prompt = "";
  for await (const d of process.stdin) prompt += d;
  call.prompt = prompt;
  noted();
  if (cli === "codex" && does.openai && !signedIn) { console.error(trouble || "ERROR unexpected status 401 Unauthorized"); process.exit(1); }
  const report = /Write the report to: \`([^\`]+)\`/.exec(prompt)?.[1];
  const agent = process.env.SEER_AGENT ?? "";
  const work = typeof does.work === "object" ? does.work[agent + ":" + /-chain(\\d+)\\W/.exec(report ?? "")?.[1]] ?? does.work[agent] ?? "report" : does.work ?? "report";
  const folder = /Folder: \`([^\`]+)\`/.exec(prompt)?.[1];
  if (work === "crash") { console.error("something broke"); process.exit(does.exit ?? 1); }
  if (work === "refused") { console.log("Not logged in. Please run /login"); process.exit(1); }
  if (work === "script") {
    const Work = Object.getPrototypeOf(async function () {}).constructor;
    await new Work("folder", "report", "fs", "path", does.script)(folder, report, await import("node:fs"), await import("node:path"));
    process.exit(0);
  }
  if (work === "hang") { console.log("thinking"); setInterval(() => {}, 1000); await new Promise(() => {}); }
  if (work === "trade" || work === "queue only") for (const q of does.queue ?? []) {
    const r = spawnSync(process.execPath, [folder + "/node_modules/tsx/dist/cli.mjs", folder + "/src/queue.ts", "add", ...q], { cwd: folder, encoding: "utf8", windowsHide: true });
    console.log(r.stdout + r.stderr);
  }
  if (work !== "queue only") writeFileSync(report, "# Report of " + (process.env.SEER_AGENT ?? "the bot") + "\\n\\nI looked at every market and decided.\\n");
  if (work === "leaves") {
    const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    left.unref();
    console.log("left " + left.pid);
  }
  console.log("the pass is done");
}
`;

/** Puts the programs named in `does` into the folder `dir`. Give a command `env`: with it, these are the only ones it finds. */
export function fakeAis(dir: string, does: Does) {
  mkdirSync(dir, { recursive: true });
  const program = path.join(dir, "fake-ai.mjs");
  const calls = path.join(dir, "calls.jsonl");
  writeFileSync(program, PROGRAM);
  const set = (now: Does) => {
    does = { ...does, ...now };
    writeFileSync(path.join(dir, "fake.json"), JSON.stringify(does));
  };
  set({});
  for (const cli of ["claude", "codex"] as const) {
    if (!does[cli]) continue;
    writeFileSync(path.join(dir, cli + ".cmd"), '@"' + process.execPath + '" "' + program + '" ' + cli + " %*\r\n");
    writeFileSync(path.join(dir, cli), '#!/bin/sh\nexec "' + process.execPath + '" "' + program + '" ' + cli + ' "$@"\n');
    chmodSync(path.join(dir, cli), 0o755);
  }
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const folders = process.platform === "win32" ? [dir, path.dirname(process.execPath), path.join(system, "System32"), path.join(system, "System32", "WindowsPowerShell", "v1.0"), system] : [dir, path.dirname(process.execPath), "/usr/bin", "/bin"];
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  return {
    set,
    /** an environment in which only these programs are found, and no variable of the AI this test may be run by */
    env: Object.fromEntries([
      ...Object.entries(process.env).filter(([k, v]) => v !== undefined && /^(pathext|systemroot|windir|comspec|systemdrive|programfiles.*|temp|tmp|tmpdir|username|userdomain|computername|os|processor_.*|number_of_processors)$/i.test(k)),
      ["PATH", folders.join(path.delimiter)],
      ...["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].map((k) => [k, home]),
    ]) as Record<string, string>,
    calls: (): Call[] => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call) : []),
    /** forgets the calls so far */
    fresh: () => writeFileSync(calls, ""),
  };
}
