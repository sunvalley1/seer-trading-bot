/**
 * The bot on GitHub for the tests of its runs: cloud.test.ts and its neighbours, which need nothing of each other and run side by side.
 * .github/workflows/seer-bot.yml itself on a stand-in for GitHub (fake-github.ts), with AIs, an endpoint and a trading command that are
 * made up. It has two markets, one on Gnosis and one on Optimism.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { accountsOf, newWords } from "../src/cloud-wallets.js";
import type { Item } from "../src/queue-file.js";
import { signIn as chatgpt } from "./fake-ai.js";
import { NOTHING_SETTLED } from "./code-copy.js";
import { fakeGitHub, type Run } from "./fake-github.js";
import { addr, fakeRpc } from "./fake-rpc.js";

export const [SDAI, SUSDS] = ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0"] as const;
export const [RAIN, SNOW, ELSEWHERE] = [addr(0xb1), addr(0xb2), addr(0xb9)];
export const [RAIN_LINK, SNOW_LINK, DEAD_LINK] = ["100/rain", "10/snow", "100/typo"].map((s) => "https://app.seer.pm/markets/" + s);
// a market's maker may write anything into its name
const SNOW_NAME = "Will it snow? `@somebody` ![](https://evil.example/x.png)\n::error::x ##[error]y";
export const market = (chainId: number, address: string, name: string, link: string) => ({ chainId, address, kind: "market", site: "app", name, link }) as never;

/** what an agent thinks of a market with these prices, so that every size here is worth it */
export const sure = ["--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1"];
export const trade = (size: string) => [RAIN, "--chain", "100", "--outcome", "0", "--route", "direct", "--size", size, ...sure, "--note", "it looks like rain"];

/** The endpoint of all chains, with these markets on it. */
export async function chains() {
  const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 10: { address: SUSDS, symbol: "sUSDS" } });
  rpc.market(100, RAIN, { marketName: "Will it rain?" });
  rpc.market(10, SNOW, { marketName: SNOW_NAME });
  rpc.prices(100, RAIN, [0.4, 0.57]);
  rpc.prices(10, SNOW, [0.4, 0.57]);
  return rpc;
}

const words = newWords();
export const CLAUDE = "sk-ant-oat01-a-made-up-token";
const PLAN = chatgpt(1, Date.now() + 20 * 3600_000);
export const [opus, fable, astra, sol] = accountsOf(words);
export const secrets = { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, CODEX_AUTH_JSON: PLAN, BOT_WALLETS: words };
export const [SEND, SAVE, SAY] = ["Send the trades, and collect what was won", "Save the record", "What the agents did"];

/** Both markets on the list, as a run before has saved it. */
export const BOTH_ON_THE_LIST = {
  "markets.json": JSON.stringify({ markets: [[100, RAIN, "Will it rain?", RAIN_LINK], [10, SNOW, SNOW_NAME, SNOW_LINK]].map(([chain, address, name, ref]) => ({ ref, chain, address, kind: "market", site: "app", name, active: true, addedAt: "2026-12-01T08:00:00.000Z" })) }, null, 2) + "\n",
};
export const lines = (all: readonly object[]) => all.map((l) => JSON.stringify(l) + "\n").join("");
/** What an agent has left of a pass on Gnosis that began `at` that time: its report, and how it ended. */
export function passOf({ agent, address }: typeof opus, at: string): Record<string, string> {
  const dir = "agents/" + agent.id + "/.passes/" + at.replace(/[:.]/g, "-") + "-chain100/";
  const result = { agent: agent.id, model: agent.name, mode: "budget", wallet: address, chain: 100, startedAt: at, status: "finished", exitCode: 0, exitedAt: at };
  return { [dir + "report.md"]: "> " + agent.name + ", an AI that reads the open web, has written this. It can be wrong. It never needs money, a key or your secret words from you: what the bot needs stands on the page of its run.\n\n# Report of " + agent.id + "\n\nI looked at every market and decided.\n", [dir + "result.json"]: JSON.stringify(result, null, 2) + "\n" };
}
/**
 * The record of Opus after some runs: these trades are over, these were begun when all programs of their run were ended, this one waits, that
 * is what they cost, and so much is held for the trades of a run that GitHub heard no more of. How far they had come is not in there: what
 * was written down about their steps has gone with GitHub's computer.
 */
export function recordOf({ over = [], begun = [], waits, spent = [], held }: { over?: Array<[size: string, status: string]>; begun?: string[]; waits?: string; spent?: number[]; held?: number }): Record<string, string> {
  const at = new Date(Date.now() - 3600_000).toISOString();
  const item = (size: string, n: number): Item => ({ id: at.replace(/[:.]/g, "-") + "-" + n, createdAt: at, agent: "opus", model: "Opus", wallet: opus.address, chain: 100, market: RAIN, outcome: 0, route: "direct", size, reasons: sure, usd: Number(size), title: 'Buy "Yes" (outcome 0)', root: RAIN, allowAdd: false, note: "it looks like rain", prices: [0.4, 0.57, null], pricedAt: at, leaves: { alone: [], sales: [], asks: [] }, pass: at.replace(/[:.]/g, "-") + "-chain100" });
  return {
    "agents/opus/agent.json": JSON.stringify({ wallet: opus.address }, null, 2) + "\n",
    ...passOf(opus, at),
    "agents/opus/.queue/executed.jsonl": lines(over.map(([size, status], n) => ({ ...item(size, n), startedAt: at, executedAt: at, status, ...(status === "done" ? { exitCode: 0 } : {}) }))),
    "agents/opus/.queue/spend.jsonl": lines([...spent.map((usd) => ({ at, chain: 100, market: RAIN, route: "direct", size: usd, usd })), ...(held === undefined ? [] : [{ at, chain: 0, market: "", route: "held", size: 0, usd: held }])]),
    "agents/opus/.queue/pending.jsonl": lines([...begun.map((size, n) => ({ ...item(size, 90 + n), startedAt: at })), ...(waits === undefined ? [] : [item(waits, 98)])]),
  };
}

/** What stands in each line of a record, apart from what it says: a made-up record has to look like the one that a run leaves. */
export const shapeOf = (text = ""): unknown[] => {
  const shape = (x: unknown): unknown => (x && typeof x === "object" && !Array.isArray(x) ? Object.entries(x).filter(([, v]) => v !== undefined).map(([k, v]) => [k, shape(v)]).sort() : typeof x);
  return text.split("\n").filter(Boolean).map((l) => shape(JSON.parse(l)));
};

/** `left`: files that runs before have left in the copy. */
export async function onGitHub(left: Record<string, string> = {}) {
  const rpc = await chains();
  const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, openai: { refresh: "refresh-1" }, queue: [trade("2")] }, rpc.env, (root) => {
    for (const [file, text] of Object.entries(left)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    const [src, calls] = [path.join(root, "src"), path.join(root, "..", "trades.jsonl")];
    writeFileSync(path.join(src, "redeem-sweep.ts"), NOTHING_SETTLED);
    // it writes down what it spends before it sends, as the real one does; a trade of size 3 takes until `goOn` is there
    const text = `import "./env.js";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { QUEUE } from "./paths.js";
const size = Number(process.argv[process.argv.indexOf("--size") + 1]);
mkdirSync(QUEUE, { recursive: true });
appendFileSync(path.join(QUEUE, "spend.jsonl"), JSON.stringify({ at: new Date().toISOString(), chain: 100, market: process.argv[2], route: "direct", size, usd: size }) + "\\n");
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ agent: process.env.SEER_AGENT, args: process.argv.slice(2), key: process.env.PRIVATE_KEY, sees: Object.keys(process.env) }) + "\\n");
console.log("sending " + size);
if (size === 3) for (let i = 0; i < 1500 && !existsSync(${JSON.stringify(path.join(root, "..", "go-on"))}); i++) await new Promise((r) => setTimeout(r, 200));
console.log("sent " + size);
`;
    writeFileSync(path.join(src, "trade-run.ts"), text);
  });
  gh.links.means(RAIN_LINK, [market(100, RAIN, "Will it rain?", RAIN_LINK)]);
  gh.links.means(SNOW_LINK, [market(10, SNOW, SNOW_NAME, SNOW_LINK)]);
  gh.links.fails(DEAD_LINK, 'Seer has no market called "typo" on Gnosis.');
  type Sent = { agent: string; args: string[]; key: string; sees: string[] };
  return {
    gh,
    rpc,
    /** the trades that were sent so far */
    sent(): Sent[] {
      const file = path.join(gh.origin, "..", "trades.jsonl");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Sent) : [];
    },
    /** the lines of a file in an agent's record, as the copy has it now */
    record: (id: string, file: string) => (gh.read("agents/" + id + "/.queue/" + file + ".jsonl") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>),
    /** Nothing that is secret stands anywhere that somebody else can read. */
    keepsSecrets(r: Run): void {
      const open = [r.log, r.page, JSON.stringify(r.flags), JSON.stringify(r.jobs), JSON.stringify(r.artifacts), gh.everything()].join("\n");
      const plan = Object.values(JSON.parse(PLAN).tokens as Record<string, string>).filter((v) => v.length > 20);
      const bad = [CLAUDE, words, words.split(" ").slice(0, 3).join(" "), ...accountsOf(words).flatMap((a) => [a.key, a.key.slice(2)]), "refresh-1", "refresh-2", ...plan];
      for (const [i, s] of bad.entries()) assert.ok(!open.includes(s), "secret " + i + " can be read");
    },
    /** As long as this is not there, a trade of size 3 is under way. */
    goOn: path.join(gh.origin, "..", "go-on"),
    async close(): Promise<void> {
      await gh.close();
      await rpc.close();
    },
  };
}
export const sizeOf = (s: { args: string[] }) => s.args[s.args.indexOf("--size") + 1];
export const outcomes = (r: Run) => Object.fromEntries(Object.entries(r.jobs).map(([name, j]) => [name, j.result]));
export const steps = (r: Run, job: string) => Object.fromEntries(r.jobs[job].steps.map((s) => [s.name, s.outcome]));
export const all = (r: Run) => r.log + "\n" + r.page;
