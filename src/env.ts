/**
 * Import this FIRST in every entry point: it fills process.env before any other file reads it.
 *
 * Which agent: `--agent <id>` or `--agent=<id>` on the command, else SEER_AGENT in the environment. With neither there is
 * no agent and the folder itself is the bot, as it was before there were four.
 *
 * What it sets, and why in this order:
 *  1. The agent's own values: its name, the command that runs it and, when it has one, its Codex folder. They win over what
 *     the environment already holds, because `npm run cycle` starts each agent as a child that inherits all of it.
 *  2. The shared .env of this folder, which never overrides anything that is already set.
 *  3. The wallet. In budget mode an agent has the one in its own file or none at all: the limits hold for each agent on its
 *     own, so two agents spending from one wallet would each take up to the whole limit out of it. In approve mode all of them
 *     propose trades for the one wallet of the person (LIQUIDITY_WALLET), and the agents' own wallets rest.
 *
 * SEER_AGENT is then set for the programs this one starts, so they run as the same agent. A SEER_AGENT written into .env
 * is ignored: that file is shared, and it cannot name one agent for all of them. So is a PASS_DIR, which pass.ts sets for its AI: every
 * command would take the person for that AI, and turn them away from npm stop and from their own money.
 */
import { config, parse, populate } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { agentDef, type AgentDef } from "./agents.js";

// Node on Windows crashes when process.exit() comes soon after a program's first few web requests: "Assertion failed:
// !(handle->flags & UV_HANDLE_CLOSING)", exit code 3221226505. V8 has then just compiled the parser of the web client a second
// time, for speed, and starts a timer in what Node is closing (https://github.com/nodejs/node/issues/56645). The work is done
// by then, but whoever started the program sees a failure, and an AI that is told a trade could not be queued queues it again.
// So that parser is compiled once. It is set here because every program loads this file before it asks the web anything.
if (process.platform === "win32") for (const flag of ["--no-wasm-dynamic-tiering", "--no-wasm-tier-up"]) setFlagsFromString(flag);

/** The code folder. Import it from paths.ts, which has all the other folders too. */
export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** All that agents/<id>/agent.json may hold. Never a key: those live encrypted outside this folder (botkey.ts). */
export interface AgentSettings {
  wallet?: string;
  command?: string;
  codexHome?: string;
}

/**
 * Whether a text has what looks like a private key in it (64 hexadecimal digits), or is the 12 to 24 secret words of a wallet.
 * Ask before a text from outside is shown, kept or handed on: people paste the wrong thing. Between slashes the digits are the
 * name of a folder or a transaction, which PATH and a link may well have.
 */
export const holdsKey = (text: string): boolean => /(?<![0-9a-fx\\/])(0x)?[0-9a-f]{64}(?![0-9a-f\\/])/i.test(text) || /^\s*[a-z]{3,8}(\s+[a-z]{3,8}){11,23}\s*$/i.test(text);
/** Whether there is a sign-in of Claude or ChatGPT in it, or a key for one of them. Somebody who has just given it to GitHub still has it in the clipboard when the link of a market is asked for. */
export const holdsSignIn = (text: string): boolean => /(?<![\w-])sk-((ant|proj|svcacct|admin)-[\w-]{16,}|[a-z0-9]{32,})|(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}/i.test(text);
/** What is said to somebody who pastes one of these where a link belongs; undefined for anything else. It is not shown again, and nobody is asked about it. */
export const pastedSecret = (text: string): string | undefined =>
  holdsKey(text)
    ? "That looks like the key or the secret words of a wallet. Never paste those anywhere: whoever has them has the money."
    : holdsSignIn(text)
      ? "That looks like a sign-in or a key of Claude or ChatGPT. Whoever has it can use your plan, so paste it only into a secret of your copy on GitHub."
      : undefined;

/**
 * Whether the key or the secret words of a wallet were typed where a command is started, as one text or word by word. A link is none,
 * and neither is what --note says: it is a sentence, and a transaction or a question that it names looks like a key.
 */
export function typedKey(argv: readonly string[]): boolean {
  const said = argv.filter((a, i) => argv[i - 1] !== "--note" && !a.startsWith("--note=")).map((a) => a.replace(/^--[^=\s]+=/, "")).filter((a) => !/^https?:/i.test(a));
  return said.some(holdsKey) || /(^|\s)[a-z]{3,8}(\s+[a-z]{3,8}){11}(\s|$)/i.test(said.join(" "));
}

/**
 * What agents/<id>/agent.json says; nothing when the file is not there yet. A damaged one is an error, never a guess, and so
 * is one with anything else in it: that may be a key, or a wallet that is misspelt and would be missed.
 */
export function agentSettings(id: string, root = ROOT): AgentSettings {
  const file = path.join(root, "agents", agentDef(id).id, "agent.json");
  if (!existsSync(file)) return {};
  // no part of the file is ever repeated in these messages: someone may have put a key in it
  const bad = (why: string) => new Error("agents/" + agentDef(id).id + "/agent.json " + why);
  const damaged = 'is damaged and cannot be read. It has to look like { "wallet": "0x..." }, with the address of this agent\'s wallet. Correct it, and do not delete it: the address would be gone with it.';
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch {
    throw bad(damaged);
  }
  if (/[0-9a-f]{64}/i.test(text)) throw bad("has what looks like a private key in it, and a key never belongs there. Take it out, then run this again.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw bad(damaged);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad('must look like { "wallet": "0x..." }.');
  const fields = ["wallet", "command", "codexHome"] as const;
  if (Object.keys(raw).some((k) => !(fields as readonly string[]).includes(k))) throw bad("has something in it that does not belong there. It may hold wallet, command and codexHome, spelled like that.");
  const out: AgentSettings = {};
  for (const k of fields) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string") throw bad("has something other than text for " + k + ".");
    out[k] = v.trim();
  }
  if (out.wallet !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(out.wallet)) throw bad("does not hold a wallet address (0x and 40 characters).");
  return out;
}

/**
 * The environment without anything that can hold a wallet's key: BOT_PRIVATE_KEY and BOT_WALLETS are secrets of the cloud,
 * PRIVATE_KEY is what the job that sends trades gets. An AI must never have one, because whatever it can see can end up in its
 * transcript, and no other program needs it that does not sign.
 */
export function withoutKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // by its name, and by what it looks like under whatever name
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => !/PRIVATE_?KEY|BOT_WALLETS|MNEMONIC|SEED_?PHRASE/i.test(name) && !holdsKey(value ?? "")));
}

/** The agent a command is for; undefined without one. */
export function selectAgent(argv: readonly string[], env: NodeJS.ProcessEnv): AgentDef | undefined {
  const flags: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--agent") flags.push(argv[i + 1] ?? "");
    else if (argv[i].startsWith("--agent=")) flags.push(argv[i].slice("--agent=".length));
  }
  if (flags.some((f) => !f.trim() || f.startsWith("--"))) throw new Error("--agent needs a name after it: opus, fable, astra or sol.");
  const inherited = env.SEER_AGENT?.trim() ? agentDef(env.SEER_AGENT) : undefined;
  const [asked, other] = [...new Set(flags.map(agentDef))];
  if (other) throw new Error("--agent names two agents, " + asked.id + " and " + other.id + ". Give one.");
  // a pass runs with SEER_AGENT set, and what an agent starts must not be able to act as another one
  if (asked && inherited && asked.id !== inherited.id) throw new Error("This is running as " + inherited.name + " (SEER_AGENT), so --agent " + asked.id + " is refused. Leave --agent out.");
  return asked ?? inherited;
}

/** Who signs: the bot's own wallet ("budget") or a person's browser wallet ("approve"). For this process: botMode() in settings.ts. */
export function modeOf(env: NodeJS.ProcessEnv): "approve" | "budget" {
  const m = (env.BOT_MODE ?? "").trim().toLowerCase();
  if (m === "budget" || m === "auto") return "budget";
  if (m === "approve" || m === "manual") return "approve";
  return (env.LIQUIDITY_SIGNER ?? "").trim().toLowerCase() === "key" ? "budget" : "approve";
}

/** Whether an AI runs this in the middle of its pass: pass.ts names the pass's folder to it. */
export const insidePass = (): boolean => !!process.env.PASS_DIR;
/**
 * The first line of the commands that PASS.md keeps for the person who owns the bot. A pass that tries one all the same, because it is
 * confused or because a page has told it to, ends here, also when it has a terminal or has taken SEER_AGENT out of its environment.
 * `instead`: what it does then.
 */
export function ownerOnly(instead = ""): void {
  if (!insidePass()) return;
  console.error("This command is for the person who owns this bot, and not for a pass. Nothing was changed." + (instead && " " + instead));
  process.exit(2);
}

/** What this folder itself sets, in .env or an agent's own file: these hold for a scheduled run too, unlike what a terminal adds. */
export const OWN_SETTINGS = new Map<string, string>();

/** What is written as a number of dollars: 5, 2.50, $5 or 5 usd. NaN for anything else. */
export const dollarsIn = (text = ""): number => Number(/^\$?\s*(\d+\.?\d*|\.\d+)\s*(\$|usd|dollars?)?$/i.exec(text.trim())?.[1]);

/** The names that only .env has set in an environment: what the terminal, or whoever started this program, had set already is not among them. */
const fromFile = new WeakMap<NodeJS.ProcessEnv, ReadonlySet<string>>();
/**
 * The environment for a program that this one starts after a while: without what only .env has set here, so that it reads that anew. A round
 * is at work for hours, and a person who changes a limit meanwhile (npm run setup) means everything that is sent from then on.
 */
export const freshEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !fromFile.get(env)?.has(name)));
/** The same for what is sent right after an AI was at work. It can write into .env as well, so a limit that is higher there than it was does not count yet. */
export function freshEnvAfterAi(env: NodeJS.ProcessEnv = process.env, root = ROOT): NodeJS.ProcessEnv {
  const now: Record<string, string> = {};
  config({ path: path.join(root, ".env"), processEnv: now, quiet: true });
  const higher = ["BANKROLL_MAX", "MAX_TRADE", "MAX_DAILY"].filter((name) => env[name]?.trim() && !(dollarsIn(now[name]) <= dollarsIn(env[name])));
  return { ...freshEnv(env), ...Object.fromEntries(higher.map((name) => [name, env[name]])) };
}

/** What these say holds for one program and those that it starts, and never for all that read the shared .env. */
const NOT_SHARED = ["SEER_AGENT", "PASS_DIR"];
/** To Windows MAX_TRADE and max_trade are one name. Of two such lines the one counts that is written as the bot itself writes it (envfile.ts), wherever the other stands. */
const asWritten = (all: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(all).filter(([name]) => name === name.toUpperCase() || !(name.toUpperCase() in all)));
/** Takes over into `env` what .env says, and returns it. */
function takeOver(file: string, env: NodeJS.ProcessEnv, override = false): Record<string, string> {
  const before = NOT_SHARED.map((name) => env[name]), parsed = asWritten(config({ path: file, processEnv: {}, quiet: true }).parsed ?? {});
  populate(env as Record<string, string>, parsed, { override });
  for (const [i, name] of NOT_SHARED.entries()) {
    if (before[i] === undefined) delete env[name];
    else env[name] = before[i];
  }
  return parsed;
}

/** Fills `env` as described at the top of this file and returns the agent. Split from the import so tests can call it. */
export function loadEnv(argv: readonly string[], env: NodeJS.ProcessEnv, root = ROOT): AgentDef | undefined {
  const agent = selectAgent(argv, env);
  const own = agent ? agentSettings(agent.id, root) : {};
  if (agent) {
    env.SEER_AGENT = agent.id;
    env.MODEL_NAME = agent.name;
    env.PASS_COMMAND = own.command ?? agent.command;
    if (own.codexHome) env.CODEX_HOME = own.codexHome;
  }
  const had = new Set(Object.keys(env).map((name) => name.toUpperCase())); // to Windows, the same name
  const parsed = takeOver(path.join(root, ".env"), env);
  fromFile.set(env, new Set(Object.keys(parsed).filter((name) => !had.has(name.toUpperCase()))));
  for (const [name, value] of Object.entries({ ...parsed, ...(own.codexHome ? { CODEX_HOME: own.codexHome } : {}) })) OWN_SETTINGS.set(name, value);
  if (!agent) delete env.SEER_AGENT;
  else if (modeOf(env) === "budget") {
    if (own.wallet) env.LIQUIDITY_WALLET = own.wallet;
    else delete env.LIQUIDITY_WALLET;
  }
  return agent;
}

/** What stands in .env now, by its name. Throws when it is not there, or cannot be read just now. */
export const writtenInEnv = (): Record<string, string> => asWritten(parse(readFileSync(path.join(ROOT, ".env"), "utf8")));

/** Takes over what another program has written into .env since this one began. For the commands that look after all agents. */
export function rereadEnv(): void {
  for (const [name, value] of Object.entries(takeOver(path.join(ROOT, ".env"), process.env, true))) OWN_SETTINGS.set(name, value);
}

function start(): AgentDef | undefined {
  try {
    // before anything is asked, written into a log or said: what a command repeats of a slip would be the key
    if (typedKey(process.argv.slice(2))) throw new Error("That looks like the key or the secret words of a wallet. Never paste those anywhere: whoever has them has the money. Nothing was done.\nThis PC may have kept the line that you typed. If they were real, move the money to a new wallet.");
    return loadEnv(process.argv.slice(2), process.env);
  } catch (e) {
    console.error((e as Error).message);
    // npm stop has to stop the bot whatever is wrong with its settings, or with what was typed after it
    if (path.basename(process.argv[1] ?? "") === "stop.ts") return undefined;
    process.exit(2);
  }
}

/** The agent this process runs as: "opus", "fable", "astra" or "sol"; undefined for the folder itself. */
export const AGENT: string | undefined = start()?.id;
