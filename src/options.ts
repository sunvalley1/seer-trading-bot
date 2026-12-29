/**
 * What a person, or an AI assistant for them, can write after `npm start` and `npm run setup`. Each mistake ends in one
 * sentence that says what to write instead.
 *
 *   --market <link>             one or more, or simply the links by themselves
 *   --mode budget|approve       budget: each agent trades from a small wallet of its own. approve: every trade waits for your yes
 *   --wallet 0x...              approve mode: your own wallet
 *   --agents opus,fable,...     who trades
 *   --bankroll 20 --max-trade 5 --max-daily 10      the limits, in dollars, for each agent
 *   --times 11:00,21:00         when a round begins
 *   --chain gnosis              for a market given as a bare address
 */
import { AGENTS, agentDef, type AgentDef } from "./agents.js";
import { walletAddress } from "./agent-wallets.js";
import { parseChainId, type ChainId } from "./config.js";
import { pastedSecret } from "./env.js";
import { splitRefs } from "./market-ref.js";
import type { BotMode } from "./settings.js";

export interface Options {
  /** links, slugs or addresses, as given */
  markets: string[];
  mode?: BotMode;
  wallet?: string;
  agents?: AgentDef[];
  /** dollars, as written into .env */
  bankroll?: string;
  maxTrade?: string;
  maxDaily?: string;
  times?: string;
  chain?: ChainId;
}

/** every spelling of an option, the first of them being the one that is shown */
const NAMES = {
  market: ["market", "markets"],
  mode: ["mode"],
  wallet: ["wallet"],
  agents: ["agents"],
  bankroll: ["bankroll"],
  maxTrade: ["max-trade"],
  maxDaily: ["max-daily"],
  times: ["times"],
  chain: ["chain"],
} as const;
type Name = keyof typeof NAMES;
const flag = (name: Name) => "--" + NAMES[name][0];
/** An option takes one word; these also take the next ones that look like more of the same, for whoever writes a list with spaces. */
const MORE: Record<string, RegExp> = { market: /./, markets: /./, agents: new RegExp("^(all|" + AGENTS.map((a) => a.id).join("|") + "),?$", "i"), times: /^\d{1,2}(:\d{2})?,?$/ };

export function modeFrom(text: string): BotMode {
  const m = text.trim().toLowerCase();
  if (m === "budget" || m === "approve") return m;
  throw new Error('The mode is budget (each agent trades by itself from a small wallet of its own) or approve (every trade waits for your yes), not "' + text.trim().slice(0, 40) + '".');
}

/** "5", "$5", "2.50"; above 0. */
export function dollarsFrom(text: string, what: string): string {
  const m = /^\$?\s*(\d+(?:\.\d+)?)\s*(?:\$|usd|dollars?)?$/i.exec(text.trim());
  if (!m || !(Number(m[1]) > 0)) throw new Error(what + ' is a number of dollars above 0, like 5 or 2.50, not "' + text.trim().slice(0, 40) + '".');
  return String(Number(m[1]));
}

export function timesFrom(text: string): string {
  const times = text.split(/[\s,;]+/).filter(Boolean).map((t) => {
    const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(t); // "21" is 21:00
    if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) throw new Error('"' + t.slice(0, 20) + '" is not a time of day. Write them like 11:00,21:00.');
    return m[1].padStart(2, "0") + ":" + (m[2] ?? "00");
  });
  if (!times.length) throw new Error("Write at least one time of day, like 11:00,21:00.");
  return [...new Set(times)].sort().join(",");
}

export function agentsFrom(text: string): AgentDef[] {
  const named = text.split(/[\s,;]+/).filter(Boolean);
  if (!named.length || (named.length === 1 && /^all$/i.test(named[0]))) return [...AGENTS];
  return [...new Set(named.map((n) => agentDef(n)))];
}

/** Without the two dashes in the middle, as in `npm start --market=<link>`, an option reaches this program only as a variable that npm sets. */
function given(argv: readonly string[], env: NodeJS.ProcessEnv): { of: (name: Name) => string | undefined; markets: string[] } {
  const known = Object.values(NAMES).flat() as string[];
  const values = new Map<string, string[]>();
  const loose: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/is.exec(argv[i]);
    if (!m) {
      loose.push(argv[i]);
      continue;
    }
    const name = m[1].toLowerCase();
    if (!known.includes(name)) throw new Error("There is no option --" + name + ". The options are " + (Object.keys(NAMES) as Name[]).map(flag).join(", ") + ".");
    const parts = m[2] !== undefined ? [m[2]] : [];
    while (m[2] === undefined && i + 1 < argv.length && !argv[i + 1].startsWith("--") && (!parts.length || MORE[name]?.test(argv[i + 1]))) parts.push(argv[++i]);
    if (!parts.join("").trim()) throw new Error("--" + name + " needs something after it.");
    values.set(name, [...(values.get(name) ?? []), parts.join(" ")]);
  }
  for (const name of known) {
    const v = env["npm_config_" + name.replaceAll("-", "_")];
    if (v === undefined || v === "" || values.has(name)) continue;
    // `npm start --mode approve`: npm keeps the option for itself, and its value arrives without a name
    if (v === "true" && !NAMES.market.includes(name as "market")) throw new Error("npm keeps --" + name + " for itself unless two dashes come first. Write it like this: npm start -- --" + name + " " + (loose[0] ?? "..."));
    if (v !== "true") values.set(name, [v]);
  }
  const of = (name: Name) => NAMES[name].flatMap((n) => values.get(n) ?? []).pop();
  return { of, markets: [...NAMES.market.flatMap((n) => values.get(n) ?? []), ...loose] };
}

export function readOptions(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Options {
  const { of, markets } = given(argv, env);
  const on = <T>(name: Name, read: (text: string) => T): T | undefined => {
    const v = of(name);
    return v === undefined ? undefined : read(v);
  };
  const chain = on("chain", (v) => parseChainId({ gnosis: "100", optimism: "10", base: "8453", ethereum: "1" }[v.trim().toLowerCase()] ?? v));
  const refs = splitRefs(markets.join(" "));
  if (markets.length && !refs.length) {
    const text = markets.join(" "), secret = pastedSecret(text);
    throw new Error((secret ? secret + " This needs the link of a Seer market" : "That does not look like the link of a Seer market: " + text.slice(0, 80)) + ". Open the market's page and copy the address of that page.");
  }
  return {
    markets: refs,
    mode: on("mode", modeFrom),
    wallet: on("wallet", walletAddress),
    agents: on("agents", agentsFrom),
    bankroll: on("bankroll", (v) => dollarsFrom(v, flag("bankroll"))),
    maxTrade: on("maxTrade", (v) => dollarsFrom(v, flag("maxTrade"))),
    maxDaily: on("maxDaily", (v) => dollarsFrom(v, flag("maxDaily"))),
    times: on("times", timesFrom),
    chain,
  };
}
