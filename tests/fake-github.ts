/**
 * GitHub for a test. It reads .github/workflows/seer-bot.yml, works out what runs the way GitHub's documentation has it, and runs
 * the scripts of the steps in Bash: every job in an empty folder, with a clone of a repository that takes in what is pushed. npm,
 * the AIs, the actions, GitHub's API and the Linux computer with its walls (fake-building.ts) are stand-ins.
 *
 * What the file does not use of YAML and of GitHub's expressions is an error here, so nobody has to wonder whether it was read
 * right. A step that is cancelled is ended as soon as its programs are found: Windows has no signals to send it first. What becomes of
 * the programs that it has started is not clear. GitHub's page on cancelling says that they are ended too. By the source of its runner
 * (ProcessInvoker.cs) only the step's own program is, on Linux, and they go on until the job is over. So a test can have it both ways.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ended } from "../src/child.js";
import { packages, removeFolder } from "./code-copy.js";
import { openAnywhere } from "./any-port.js";
import { fakeAis, type Does } from "./fake-ai.js";
import { linkFiles } from "./fake-building.js";
import { fakeLinks } from "./fake-links.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WORKFLOW = path.join(REPO, ".github", "workflows", "seer-bot.yml");

// ---------------------------------------------------------------- the file
export type Yaml = string | Yaml[] | { [key: string]: Yaml };
export type Fields = { [key: string]: Yaml };

/** Reads the plain part of YAML that the workflow is written in. All values are texts. */
export function readYaml(text: string): Yaml {
  const lines = text.split(/\r?\n/).flatMap((raw, i) => {
    // a comment begins at a # after a space, outside of quotes
    let quote = "", end = raw.length;
    for (let c = 0; c < raw.length; c++) {
      if (quote) quote = raw[c] === quote ? "" : quote;
      else if (`"'`.includes(raw[c]) && /(^|[\s[(,!=])$/.test(raw.slice(0, c))) quote = raw[c];
      else if (raw[c] === "#" && (c === 0 || raw[c - 1] === " ")) {
        end = c;
        break;
      }
    }
    if (quote || raw.includes("\t")) throw new Error("line " + (i + 1) + " cannot be read: " + raw);
    const line = raw.slice(0, end).trimEnd();
    return line.trim() ? [{ at: line.search(/\S/), text: line.trim(), n: i + 1 }] : [];
  });
  let next = 0;
  const scalar = (t: string, n: number): Yaml => {
    if (t === "{}") return {};
    if (/^\[.*\]$/.test(t)) return t.slice(1, -1).split(",").map((x) => scalar(x.trim(), n));
    const quoted = /^"([^"\\]*)"$/.exec(t) ?? /^'([^']*)'$/.exec(t);
    if (quoted) return quoted[1];
    if (/^[&*|>%@`"'{[\]},?!-]/.test(t) || /:(\s|$)/.test(t)) throw new Error("line " + n + " has YAML that this does not know: " + t);
    return t;
  };
  const block = (at: number): Yaml => {
    if (/^- /.test(lines[next].text)) {
      const list: Yaml[] = [];
      while (next < lines.length && lines[next].at === at && /^- /.test(lines[next].text)) {
        const line = lines[next];
        const rest = line.text.slice(2).trim();
        if (/^[\w.-]+:(\s|$)/.test(rest)) {
          // the first field of a mapping stands behind the dash
          lines[next] = { at: at + line.text.length - line.text.slice(2).trimStart().length, text: rest, n: line.n };
          list.push(block(lines[next].at));
        } else {
          list.push(scalar(rest, line.n));
          next++;
        }
      }
      return list;
    }
    const map: Fields = {};
    while (next < lines.length && lines[next].at === at) {
      const { text: t, n } = lines[next];
      const m = /^([\w.-]+):(?:\s+(.*))?$/.exec(t);
      if (!m || m[1] in map) throw new Error("line " + n + " is not a new field: " + t);
      next++;
      if (m[2]) map[m[1]] = scalar(m[2], n);
      else if (next < lines.length && lines[next].at > at) map[m[1]] = block(lines[next].at);
      else map[m[1]] = "";
    }
    if (next < lines.length && lines[next].at > at) throw new Error("line " + lines[next].n + " stands too far right");
    return map;
  };
  const all = block(0);
  if (next < lines.length) throw new Error("line " + lines[next].n + " belongs to nothing");
  return all;
}

// ---------------------------------------------------------------- its expressions
type Value = string | number | boolean | null;
type Known = { [name: string]: Known | Value | undefined };
export interface Around {
  contexts: Known;
  /** of the steps before this one, or of the jobs that this one needs */
  failed: boolean;
  skipped?: boolean;
  cancelled: boolean;
}
const STATUS = /\b(always|cancelled|success|failure)\(\)/;

/** What an expression is worth (docs.github.com, "Evaluate expressions in workflows and actions"). */
export function evaluate(expression: string, { contexts, failed, skipped, cancelled }: Around): Value {
  const tokens = expression.match(/'(?:[^']|'')*'|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*(?:\(\))?|\d+|&&|\|\||==|!=|[!()]|\S/g) ?? [];
  let i = 0;
  const truth = (v: Value) => !(v === false || v === 0 || v === "" || v === null);
  const number = (v: Value) => (typeof v === "string" ? (v.trim() === "" ? 0 : Number(v)) : Number(v ?? 0));
  const same = (a: Value, b: Value) => (typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b || number(a) === number(b));
  const primary = (): Value => {
    const t = tokens[i++];
    if (t === undefined) throw new Error("this ends too early: " + expression);
    if (t === "!") return !truth(primary());
    if (t === "(") {
      const v = or();
      if (tokens[i++] !== ")") throw new Error("a bracket is missing: " + expression);
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1).replaceAll("''", "'");
    if (/^\d+$/.test(t)) return Number(t);
    if (t === "true" || t === "false") return t === "true";
    if (t === "always()") return true;
    if (t === "cancelled()") return cancelled;
    if (t === "failure()") return failed && !cancelled;
    if (t === "success()") return !failed && !skipped && !cancelled;
    if (!/^[A-Za-z_][\w.-]*$/.test(t)) throw new Error("this does not know " + t + " in " + expression);
    let v: Known | Value | undefined = contexts;
    for (const [n, name] of t.split(".").entries()) {
      if (n === 0 && !(name in contexts)) throw new Error("there is no " + name + " here: " + expression);
      v = v && typeof v === "object" ? v[name] : null;
    }
    return v && typeof v === "object" ? "Object" : (v ?? null);
  };
  const equal = (): Value => {
    let v = primary();
    while (tokens[i] === "==" || tokens[i] === "!=") {
      const wanted = tokens[i++] === "==";
      v = same(v, primary()) === wanted;
    }
    return v;
  };
  const and = (): Value => {
    let v = equal();
    while (tokens[i] === "&&") {
      i++;
      const w = equal();
      v = truth(v) ? w : v;
    }
    return v;
  };
  const or = (): Value => {
    let v = and();
    while (tokens[i] === "||") {
      i++;
      const w = and();
      v = truth(v) ? v : w;
    }
    return v;
  };
  const v = or();
  if (i < tokens.length) throw new Error("this goes on where it should end: " + expression);
  return v;
}
/** A text with expressions in it. */
export const fill = (text: string, around: Around): string => text.replace(/\$\{\{(.*?)\}\}/g, (_, e: string) => String(evaluate(e.trim(), around) ?? ""));
/** Whether a job or a step runs. Without a word about how things went, everything before it has to have gone well. */
export function runs(condition: Yaml | undefined, around: Around): boolean {
  const e = String(condition ?? "success()").replace(/^\$\{\{(.*)\}\}$/, "$1").trim();
  const truth = (v: Value) => !(v === false || v === 0 || v === "" || v === null);
  return (STATUS.test(e) || truth(evaluate("success()", around))) && truth(evaluate(e, around));
}

// ---------------------------------------------------------------- what GitHub finds in a log (github.com/actions/runner, ActionCommand.cs)
/** The errors of a TypeScript compiler, for which actions/setup-node has it look (.github/tsc.json there). */
const TSC = /^([^\s].*)[(:](\d+)[,:](\d+)(?:\):\s+|\s+-\s+)(error|warning|info)\s+TS(\d+)\s*:\s*(.*)$/;
const COMMAND = /^\s*::(\S+?)(?: ([^:]*))?::(.*)$/;
/** in the old form, anywhere in a line */
const OLD_COMMAND = /##\[([\w-]+)(?: ([^\]]*))?\](.*)$/;

// ---------------------------------------------------------------- the stand-ins
/** npm: `run` starts the script of the bot itself, and what is installed are this repository's packages, or a made-up AI. */
const RUN = `#!/bin/sh
if [ "$1 $2 $4" = "run -s --" ]; then
  line=$(sed -n 's/^ *"'"$3"'": "\\(node [^"]*\\)",*$/\\1/p' package.json)
  if [ -n "$line" ]; then shift 4; export npm_config_user_agent="npm/11.13.0 node/v24.17.0 linux x64"; exec $line "$@"; fi
fi
exec node "$(dirname "$0")/npm.mjs" "$@"
`;
const NPM = `
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
const [packages, ai] = JSON.parse(readFileSync(new URL("npm.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
if (args[0] === "ci") symlinkSync(packages, "node_modules", "junction");
else if (args[0] === "install" && args[1] === "-g") {
  const cli = /claude-code/.test(args[2]) ? "claude" : "codex";
  const to = process.env.npm_config_prefix ? path.join(process.env.npm_config_prefix, "bin") : process.env.TOOLS;
  mkdirSync(to, { recursive: true });
  for (const name of [cli, cli + ".cmd"]) if (existsSync(path.join(ai, name))) copyFileSync(path.join(ai, name), path.join(to, name));
} else throw new Error("npm " + args.join(" ") + ": the workflow does not do that");
`;
/** What the workflow asks npm for at every step, for the shell that it asks from: on a busy PC each program more takes a second or two to start. */
const BASH_ENV = `
npm() {
  if [ "$1 $2 $4" = "run -s --" ]; then
    local line="" l
    while IFS= read -r l; do case $l in *"\\"$3\\": \\"node "*) line=\${l#*\\": \\"} line=\${line%\\"*}; break ;; esac; done < package.json
    if [ -n "$line" ]; then shift 4; npm_config_user_agent="npm/11.13.0 node/v24.17.0 linux x64" $line "$@"; return; fi
  elif [ "$1$windows" = ci1 ]; then cmd //d //c mklink //J node_modules "$packages" > /dev/null; return
  fi
  command npm "$@"
}
`;
/** Git's own Bash: Windows may have another one, which is Linux. */
function bash(): string {
  if (process.platform !== "win32") return "/bin/bash";
  const inside = spawnSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  return path.join(inside, "..", "..", "..", "usr", "bin", "bash.exe");
}

export interface Issue {
  number: number;
  state: "open" | "closed";
  title: string;
  body: string;
  labels: string[];
  assignees?: string[];
}
export interface Step {
  name: string;
  outcome: "success" | "failure" | "cancelled" | "skipped";
  outputs: Record<string, string>;
  log: string;
  /** how long it took, in milliseconds */
  took: number;
}
export interface Job {
  result: Step["outcome"];
  outputs: Record<string, string>;
  steps: Step[];
}
export interface Run {
  conclusion: "success" | "failure" | "cancelled";
  jobs: Record<string, Job>;
  /** the text on the page of the run */
  page: string;
  /** the lines at the top of it */
  flags: Array<{ kind: string; text: string }>;
  /** all that the steps printed */
  log: string;
  /** what the log leaves out from the moment it was told to */
  masked: string[];
  /** what one job handed to the next: the files by their path */
  artifacts: Record<string, string>;
}
export interface Start {
  event: "workflow_dispatch" | "schedule";
  market?: string;
  branch?: string;
  secrets?: Record<string, string>;
  vars?: Record<string, string>;
  /** 2 when somebody has pressed "Re-run all jobs" on a run: it has what was typed into the box then. */
  attempt?: number;
  /** Cancels the run when this step has printed this. `all`: what the step has started is ended with it. */
  cancel?: { step: string; at: RegExp; all?: boolean };
  /** Of the steps that run a command of the bot only this one, for a test that looks at nothing else. */
  just?: string;
  /** What happens in the world before a job begins. */
  before?: (job: string) => void;
  /** Gets to know what the steps have printed so far, each time when one prints more. */
  hears?: (log: string) => void;
}

/** A program of this PC. Its number alone is not enough to know it by: that of one that has ended is given to another. */
interface Program {
  pid: number;
  parent: number;
  began: number;
  name: string;
}
function programsNow(): Program[] {
  const each = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.Ticks, $_.Name }";
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", each], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  return r.stdout.split(/\r?\n/).flatMap((l) => {
    const m = /^(\d+) (\d+) (\d+) (.+)$/.exec(l);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), began: Number(m[3]), name: m[4] }] : [];
  });
}
const end = (pid: number): void => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* it has ended by itself */
  }
};
const same = (a: Program, b: Program) => a.pid === b.pid && a.began === b.began;
/** These programs and all that they have started, by the list `all`, in which they are. */
function withTheirs(some: readonly Program[], all: readonly Program[]): Program[] {
  const tree = [...some];
  for (const p of tree) tree.push(...all.filter((c) => c.parent === p.pid && c.began >= p.began && !tree.some((t) => same(t, c))));
  return tree;
}
/** Ends the program of a step, and returns those that it has started, which go on. */
function endStep(pid: number): Program[] {
  if (process.platform !== "win32") return end(pid), [];
  const all = programsNow();
  // conhost.exe is the window of a program, which nobody sees here, and goes with it
  const tree = withTheirs(all.filter((p) => p.pid === pid), all).filter((p) => p.name !== "conhost.exe");
  if (!tree.length) throw new Error("Windows does not say which programs run in the step that is to be cancelled");
  // the shell of a script that says "exec" stays here, above the program that would have taken its place
  const own = tree.findIndex((p) => !/^(ba)?sh\.exe$/i.test(p.name));
  for (const p of tree.splice(0, own < 0 ? tree.length : own + 1)) end(p.pid);
  return tree;
}
/** Ends what is left of them, and what they have started since then. One that is gone leads nowhere: its number can be that of somebody else's program by now. */
function endRest(left: readonly Program[]): void {
  if (!left.length) return;
  const all = programsNow();
  for (const p of withTheirs(all.filter((a) => left.some((l) => same(a, l))), all)) end(p.pid);
}

/** For every git here: no file is changed on its way, and nothing is tidied up on the side, which takes programs of its own. */
const GIT = { "core.autocrlf": "false", "maintenance.auto": "false", "gc.auto": "0" };
const git = (cwd: string, ...args: string[]): string => {
  const how = { ...GIT, "user.name": "somebody", "user.email": "somebody@example.com" };
  const r = spawnSync("git", [...Object.entries(how).flatMap(([k, v]) => ["-c", k + "=" + v]), ...args], { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
  return r.stdout;
};

/**
 * Makes the copy of a person on GitHub. `rpc`: what fakeRpc() says a program needs, so that it reaches this endpoint and nothing
 * else in the world. `change` gets the folder with the files of the copy before they are committed. `tsx`: the programs of the bot are
 * started by tsx itself, as on GitHub, and not by its stand-in for tests (code-copy.ts), which takes a quarter of the time.
 */
export async function fakeGitHub(does: Does, rpc: Record<string, string>, change: (root: string) => void = () => {}, { tsx: real = false } = {}) {
  const top = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "seer-github-")));
  const at = (...p: string[]) => path.join(top, ...p);
  const [origin, first, empty, shims, ai, openings] = [at("origin.git"), at("first"), at("empty"), at("shims"), at("ai"), at("openings.json")];
  for (const dir of [first, shims]) mkdirSync(dir, { recursive: true });
  const ais = fakeAis(ai, does);

  // ---------------------------------------------------------------- the copy
  for (const f of ["src", "package.json", "package-lock.json", "PASS.md", "CLOUD.md", ".gitignore", ".github"]) cpSync(path.join(REPO, f), path.join(first, f), { recursive: true });
  const links = fakeLinks(first);
  // the walls are asked for as on Linux, and nobody is asked to act as the owner of this computer
  copyFileSync(path.join(REPO, "tests", "fake-building.ts"), path.join(first, "src", "fake-building.ts"));
  const swap = (name: string, from: string, to: string) => {
    const file = path.join(first, "src", name);
    const text = readFileSync(file, "utf8");
    if (!text.includes(from)) throw new Error("src/" + name + " does not have " + from + " any more");
    writeFileSync(file, text.replace(from, () => to));
  };
  for (const starts of [".signIn(temp())", ".research(decided(), temp())"]) swap("cloud.ts", starts, starts.slice(0, -1) + ', (await import("./fake-building.js")).fakeBuilding(path.join(temp(), "computer"), ' + JSON.stringify(openings) + "))");
  // On Linux a program goes on when the one that has started it is ended. On Windows Node takes it along, but not what a shell in between has started.
  if (process.platform === "win32") swap("cloud-finish.ts", "spawn(node, line, {", `spawn(process.env.ComSpec!, ["/d", "/s", "/c", '"' + [node, ...line].map((a) => '"' + a + '"').join(" ") + '"'], { windowsVerbatimArguments: true,`);
  change(first);
  git(top, "init", "--quiet", "--bare", "-b", "main", origin);
  appendFileSync(path.join(origin, "config"), "[uploadpack]\n\tallowAnySHA1InWant = true\n[receive]\n\tautogc = false\n"); // the first as on GitHub
  git(first, "init", "--quiet", "-b", "main");
  cpSync(path.join(first, ".git"), empty, { recursive: true, filter: (f) => !/[\\/]hooks[\\/]./.test(f) });
  git(first, "add", "-A");
  // git is told to leave the records of a bot alone, and in the cloud the bot saves them all the same
  const records = ["markets.json", "agents"].filter((f) => existsSync(path.join(first, f)));
  if (records.length) git(first, "add", "-f", ...records);
  git(first, "commit", "--quiet", "-m", "The bot");
  git(first, "push", "--quiet", origin, "main");
  const flow = readYaml(readFileSync(path.join(first, ".github", "workflows", "seer-bot.yml"), "utf8")) as Fields;

  // ---------------------------------------------------------------- its programs
  writeFileSync(path.join(shims, "npm"), RUN, { mode: 0o755 });
  writeFileSync(path.join(shims, "npm.cmd"), '@"' + process.execPath + '" "' + path.join(shims, "npm.mjs") + '" %*\r\n');
  writeFileSync(path.join(shims, "npm.mjs"), NPM);
  writeFileSync(path.join(shims, "npm.json"), JSON.stringify([packages(real), ai]));
  writeFileSync(path.join(shims, "bash-env"), BASH_ENV + "packages='" + packages(real) + "'\nwindows=" + (process.platform === "win32" ? 1 : 0) + "\n");
  const shell = bash();
  const gitDir = process.platform === "win32" ? path.join(path.dirname(shell), "..", "..", "mingw64", "bin") : "/usr/bin";
  const programs = [shims, gitDir, path.dirname(shell), path.dirname(process.execPath), process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/bin"];

  // ---------------------------------------------------------------- its API (docs.github.com/en/rest)
  /** what it says of the copy; undefined: it does not answer */
  let about: { private: boolean; default_branch: string; fork?: boolean; company?: boolean; issues?: boolean } | undefined = { private: true, default_branch: "main" };
  const issues: Issue[] = [];
  const token = (job: string) => "ghs_the-token-of-" + job;
  function api(method: string, url: URL, who: string, sent: Partial<Issue>): [status: number, told: object] {
    const [, repo, what, number, more] = /^(\/repos\/somebody\/seer-bot)(?:\/(\w+))?(?:\/(\d+))?(\/.*)?$/.exec(url.pathname) ?? [];
    const job = Object.keys(flow.jobs as Fields).find((j) => who === "Bearer " + token(j));
    if (!about) return [503, { message: "No server is currently available to service your request." }];
    if (!job || !repo || more) return [job ? 404 : 401, { message: job ? "Not Found" : "Bad credentials" }];
    if (!what) return [200, { private: about.private, default_branch: about.default_branch, fork: !!about.fork }];
    if ((((flow.jobs as Fields)[job] as Fields).permissions as Fields).issues !== "write") return [403, { message: "Resource not accessible by integration" }];
    if (what === "labels" && method === "POST") return [422, { message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] }];
    if (what !== "issues") return [404, { message: "Not Found" }];
    if (about.issues === false) return [410, { message: "Issues has been disabled in this repository." }];
    const shown = (i: Issue) => ({ ...i, labels: i.labels.map((name) => ({ name })), html_url: "https://github.com/somebody/seer-bot/issues/" + i.number });
    if (method === "GET" && !number) return [200, issues.filter((i) => i.state === url.searchParams.get("state") && i.labels.includes(url.searchParams.get("labels")!)).map(shown)];
    if (method === "POST" && !number) {
      if (about.company && sent.assignees) return [422, { message: "Validation Failed", errors: [{ value: "somebody", resource: "Issue", field: "assignees", code: "invalid" }] }];
      issues.push({ number: issues.length + 1, state: "open", title: sent.title!, body: sent.body!, labels: sent.labels ?? [], assignees: sent.assignees });
      return [201, shown(issues.at(-1)!)];
    }
    const one = issues.find((i) => i.number === Number(number));
    if (method !== "PATCH" || !one) return [404, { message: "Not Found" }];
    return [200, shown(Object.assign(one, sent))];
  }
  const server = http.createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8").on("data", (d) => (text += d)).on("end", () => {
      const [status, told] = api(req.method!, new URL(req.url!, "http://localhost"), req.headers.authorization ?? "", text ? (JSON.parse(text) as Partial<Issue>) : {});
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(told));
    });
  });
  await openAnywhere(server);

  let count = 0;

  async function run(start: Start): Promise<Run> {
    const id = "run-" + ++count;
    const out: Run = { conclusion: "success", jobs: {}, page: "", flags: [], log: "", masked: [], artifacts: {} };
    const branch = start.branch ?? "main";
    const github: Known = { ref: "refs/heads/" + branch, repository: "somebody/seer-bot", event_name: start.event };
    const urls = Object.fromEntries(Object.entries(rpc).filter(([k]) => k.startsWith("RPC_URL")));
    const shared: Known = { github, inputs: { market: start.market ?? "" }, vars: { ...urls, ...start.vars }, secrets: { ...start.secrets } };
    const store = at(id, "artifacts");
    let cancelled = false;

    for (const [name, raw] of Object.entries(flow.jobs as Fields)) {
      const job = raw as Fields;
      const needs = [job.needs ?? []].flat() as string[];
      const of = (result: string) => needs.some((n) => out.jobs[n].result === result);
      const contexts: Known = { ...shared, github: { ...github, token: token(name) }, needs: Object.fromEntries(needs.map((n) => [n, { result: out.jobs[n].result, outputs: out.jobs[n].outputs }])) };
      const done: Job = (out.jobs[name] = { result: "skipped", outputs: {}, steps: [] });
      if (!runs(job.if, { contexts, failed: of("failure"), skipped: of("skipped"), cancelled })) continue;
      done.result = "success";
      start.before?.(name);

      // every job has a new computer, on which all of this is where it was on the last
      removeFolder(at("job"));
      const [dir, temp, home, tools] = ["work", "temp", "home", "tools"].map((d) => at("job", d));
      for (const d of [dir, temp, home, tools]) mkdirSync(d, { recursive: true });
      const event = path.join(temp, "event.json");
      writeFileSync(event, JSON.stringify(start.event === "schedule" ? { schedule: "17 8,20 * * *" } : { inputs: { market: start.market ?? null }, repository: about }));
      const system = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && /^(pathext|systemroot|windir|comspec|systemdrive|temp|tmp|number_of_processors|processor_architecture|os)$/i.test(k))) as Record<string, string>;
      const machine: Record<string, string> = {
        ...system,
        ...rpc,
        PATH: [tools, ...programs].join(path.delimiter),
        TOOLS: tools,
        BASH_ENV: path.join(shims, "bash-env").replaceAll("\\", "/"),
        HOME: home,
        USERPROFILE: home,
        SEER_BOT_HOME: path.join(home, "keys"),
        CI: "true",
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: dir,
        GITHUB_REPOSITORY: "somebody/seer-bot",
        GITHUB_REPOSITORY_OWNER: "somebody",
        GITHUB_REF: "refs/heads/" + branch,
        GITHUB_REF_NAME: branch,
        GITHUB_EVENT_NAME: start.event,
        GITHUB_RUN_ATTEMPT: String(start.attempt ?? 1),
        GITHUB_EVENT_PATH: event,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_API_URL: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
        RUNNER_TEMP: temp,
        RUNNER_OS: "Linux",
        GIT_CONFIG_COUNT: String(Object.keys(GIT).length),
        ...Object.fromEntries(Object.entries(GIT).flatMap(([k, v], i) => [["GIT_CONFIG_KEY_" + i, k], ["GIT_CONFIG_VALUE_" + i, v]])),
      };
      const env: Record<string, string> = {};
      const steps: Known = {};
      let looksForTsc = false;
      const around = (): Around => ({ contexts: { ...contexts, env, steps, runner: { temp } }, failed: done.steps.some((s) => s.outcome === "failure" && !soft.has(s)), cancelled });
      const soft = new Set<Step>();
      let left: Program[] = [];
      for (const from of [flow.env, job.env]) for (const [k, v] of Object.entries((from ?? {}) as Fields)) env[k] = fill(String(v), around());

      for (const [n, one] of (job.steps as Fields[]).entries()) {
        const outputs: Record<string, string> = {};
        const step: Step = { name: String(one.name ?? one.uses ?? one.run), outcome: "skipped", outputs, log: "", took: 0 }, began = performance.now();
        done.steps.push(step);
        if ((!start.just || start.just === step.name || !/\bcloud\b/.test(String(one.run))) && runs(one.if, around())) {
          const given = Object.fromEntries(Object.entries((one.with ?? {}) as Fields).map(([k, v]) => [k, fill(String(v), around())]));
          const own = Object.fromEntries(Object.entries((one.env ?? {}) as Fields).map(([k, v]) => [k, fill(String(v), around())]));
          if (/^actions\/setup-node@/.test(String(one.uses))) looksForTsc = true;
          if (one.uses) step.outcome = action(String(one.uses).replace(/@.*/, ""), given, { dir, store, branch }) ? "success" : "failure";
          else {
            if (/\$\{\{/.test(String(one.run))) throw new Error("an expression is written into a script: " + one.run);
            const [file, output, summary] = ["step-" + n + ".sh", "output-" + n, "summary-" + n].map((f) => path.join(temp, f));
            for (const [f, t] of [[file, String(one.run) + "\n"], [output, ""], [summary, ""]]) writeFileSync(f, t);
            const child = spawn(shell, ["-e", file.replaceAll("\\", "/")], { cwd: dir, env: { ...machine, ...env, ...own, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
            for (const s of [child.stdout, child.stderr])
              s.setEncoding("utf8").on("data", (d: string) => {
                step.log += d;
                start.hears?.(step.log);
                if (!cancelled && start.cancel?.step === step.name && start.cancel.at.test(step.log)) {
                  cancelled = true;
                  left = endStep(child.pid!);
                  if (start.cancel.all) endRest(left.splice(0)); // by a new list: some may have begun while Windows made the first one
                }
              });
            const code = await Promise.race([ended(child), new Promise<never>((_, fail) => child.once("error", fail))]);
            step.outcome = cancelled && start.cancel?.step === step.name ? "cancelled" : code === 0 ? "success" : "failure";
            for (const l of readFileSync(output, "utf8").split("\n").filter(Boolean)) outputs[l.slice(0, l.indexOf("="))] = l.slice(l.indexOf("=") + 1);
            out.page += readFileSync(summary, "utf8");
          }
          if (step.outcome === "failure" && one["continue-on-error"] === "true") soft.add(step);
          step.took = Math.round(performance.now() - began);
        }
        if (one.id) steps[String(one.id)] = { outputs, outcome: step.outcome, conclusion: soft.has(step) ? "success" : step.outcome };
        const said: string[] = [];
        for (const l of step.log.split(/\r?\n/)) {
          const command = COMMAND.exec(l) ?? OLD_COMMAND.exec(l);
          const text = (command?.[3] ?? "").replaceAll("%0A", "\n").replaceAll("%0D", "\r").replaceAll("%25", "%");
          const looksLikeTsc = looksForTsc && !command && TSC.exec(l);
          if (command?.[1] === "add-mask") out.masked.push(text);
          else {
            if (command?.[1] === "remove-matcher") looksForTsc &&= command[2] !== "owner=tsc";
            else if (command) out.flags.push({ kind: command[1], text });
            else if (looksLikeTsc) out.flags.push({ kind: looksLikeTsc[4], text: looksLikeTsc[6] });
            said.push(l);
          }
        }
        step.log = said.join("\n");
        out.log += "\n=== " + name + " / " + step.name + " (" + step.outcome + ")\n" + step.log;
      }
      endRest(left);
      const bad = done.steps.filter((s) => !soft.has(s)).map((s) => s.outcome);
      done.result = bad.includes("cancelled") ? "cancelled" : bad.includes("failure") ? "failure" : "success";
      // each line of a secret is looked for by itself, and what has one in it is not passed on (JobExtension.cs)
      const hidden = [...Object.values(start.secrets ?? {}), ...out.masked].flatMap((s) => [s, ...s.split(/[\r\n]/)]).map((s) => s.trim()).filter(Boolean);
      for (const [k, v] of Object.entries((job.outputs ?? {}) as Fields)) {
        const value = fill(String(v), around());
        if (hidden.some((h) => value.includes(h))) out.flags.push({ kind: "warning", text: "Skip output '" + k + "' since it may contain secret." });
        else done.outputs[k] = value;
      }
    }
    const results = Object.values(out.jobs).map((j) => j.result);
    out.conclusion = cancelled ? "cancelled" : results.includes("failure") ? "failure" : "success";
    const walk = (dir: string): void => {
      for (const f of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
        const file = path.join(dir, f.name);
        if (f.isDirectory()) walk(file);
        else out.artifacts[path.relative(store, file).replaceAll("\\", "/")] = readFileSync(file, "utf8");
      }
    };
    walk(store);
    return out;
  }

  /** What an action does, as far as this workflow uses it. False: it failed. */
  function action(what: string, given: Record<string, string>, { dir, store, branch }: { dir: string; store: string; branch: string }): boolean {
    const known = (...names: string[]) => {
      const odd = Object.keys(given).filter((k) => !names.includes(k));
      if (odd.length) throw new Error(what + " is given " + odd.join(", "));
    };
    if (what === "actions/setup-node") known("node-version", "package-manager-cache");
    else if (what === "actions/checkout") {
      known("ref", "persist-credentials");
      // A new repository, with the files of the bot in place already, which nobody writes to in a job: git looks at them and leaves
      // them as they are. A busy PC takes a tenth of a second for each file that is made, and there are 150 of them.
      cpSync(empty, path.join(dir, ".git"), { recursive: true });
      writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/" + branch + "\n");
      copyFileSync(path.join(first, ".git", "index"), path.join(dir, ".git", "index"));
      for (const f of ["src", ".github"]) linkFiles(path.join(first, f), path.join(dir, f));
      git(dir, "fetch", "--quiet", "--depth=1", pathToFileURL(origin).href, given.ref.startsWith("refs/heads/") ? "+" + given.ref + ":refs/remotes/origin/" + branch : given.ref);
      git(dir, "checkout", "--quiet", "--force", "-B", branch, "FETCH_HEAD");
      copyFileSync(path.join(first, "links.json"), path.join(dir, "links.json")); // what the sites say now
      // whoever has no key to the copy cannot push to it
      const where = given["persist-credentials"] === "false" ? "https://127.0.0.1:1/no-key-to-the-copy.git" : pathToFileURL(origin).href;
      appendFileSync(path.join(dir, ".git", "config"), '[remote "origin"]\n\turl = ' + where + "\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n");
    } else if (what === "actions/upload-artifact") {
      known("name", "path", "if-no-files-found", "retention-days", "overwrite");
      if (existsSync(given.path)) cpSync(given.path, path.join(store, given.name), { recursive: true });
    } else if (what === "actions/download-artifact") {
      known("name", "path");
      if (!existsSync(path.join(store, given.name))) return false;
      cpSync(path.join(store, given.name), given.path, { recursive: true });
    } else throw new Error("the test does not know the action " + what);
    return true;
  }

  return {
    run,
    links,
    ais,
    origin,
    /** where a program finds git, npm and node, and no AI */
    path: programs.join(path.delimiter),
    /** a new folder of the person's own, where the copy is cloned */
    clone(): string {
      const dir = at("clone-" + ++count);
      git(top, "clone", "--quiet", pathToFileURL(origin).href, dir);
      git(dir, "config", "core.autocrlf", "false");
      symlinkSync(packages(real), path.join(dir, "node_modules"), "junction");
      return dir;
    },
    /** a file of the copy as it is now; undefined when it is not there */
    read(file: string): string | undefined {
      const r = spawnSync("git", ["show", "main:" + file], { cwd: origin, encoding: "utf8", windowsHide: true });
      return r.status === 0 ? r.stdout : undefined;
    },
    /** everything that is or was in the copy, for a look whether a secret ever got in there */
    everything: (): string => git(origin, "log", "--all", "-p", "--no-color", "--format=%an <%ae>%n%B"),
    commits: (): string[] => git(origin, "log", "main", "--format=%s").trim().split("\n"),
    files: (): string[] => git(origin, "ls-tree", "-r", "--name-only", "main").trim().split("\n"),
    /** Somebody changes the copy on GitHub's page. */
    edit(file: string, text: string): void {
      const dir = at("edit-" + ++count);
      git(top, "clone", "--quiet", pathToFileURL(origin).href, dir);
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
      git(dir, "add", "-f", file);
      git(dir, "commit", "--quiet", "-m", "Edited " + file);
      git(dir, "push", "--quiet", "origin", "main");
    },
    /** GitHub takes no push any more, and says why; without a reason it does again. `only`: those whose commit is called like this. `after`: it takes so many before. */
    refuses(why?: string, only = ".", after = 0): void {
      const hook = path.join(origin, "hooks", "pre-receive");
      rmSync(path.join(origin, "taken"), { force: true });
      if (!why) return rmSync(hook, { force: true });
      writeFileSync(hook, '#!/bin/sh\nread old new ref\ngit log -1 --format=%s "$new" | grep -q "' + only + '" || exit 0\necho x >> "$GIT_DIR/taken"\n[ $(wc -l < "$GIT_DIR/taken") -le ' + after + ' ] && exit 0\necho "' + why + '" >&2\nexit 1\n', { mode: 0o755 });
    },
    issues,
    /** What GitHub knows of the copy. `fork`: it was made with Fork, and so it is as public as the first one. `company`: it belongs to an organisation, to which no issue can be given. `issues`: false when they are turned off. */
    is: (now?: Partial<NonNullable<typeof about>>) => void (about = now && { private: true, default_branch: "main", ...now }),
    /** What a program in an agent's room can do and must not. Nothing, unless a test says so. */
    walls: (open: string[]) => writeFileSync(openings, JSON.stringify(open)),
    /** the programs that were installed for all of the last job, and not only in a room */
    installed: (): string[] => readdirSync(at("job", "tools")),
    async close(): Promise<void> {
      await new Promise((r) => server.close(r));
      removeFolder(top);
    },
  };
}
