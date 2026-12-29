/**
 * The web page (site/index.html) has no server, so it reads the pasted link by itself, and it says what README.md and CLOUD.md say.
 * Both would drift apart from the bot without anybody noticing. Here its script runs without a page and is compared with
 * src/market-ref.ts, with the guides, with the amounts of src/fund.ts and with the workflow on GitHub.
 */
import "./no-network.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { CHAINS, type ChainId } from "../src/config.js";
import { CONTEST_CHAIN } from "../src/contests.js";
import { pastedSecret } from "../src/env.js";
import { COIN, feesFor, toSend } from "../src/fund.js";
import { groupIn, MarketRefError, refParts, resolveMarkets, splitRefs, type Sources } from "../src/market-ref.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = (name: string) => readFileSync(path.join(root, name), "utf8").replace(/\r\n/g, "\n");
const [html, readme, cloudMd, example] = ["site/index.html", "README.md", "CLOUD.md", ".env.example"].map(file);

interface Ref {
  site: string;
  chain?: number;
  address?: string;
  slug?: string;
  contest?: string;
  session?: string;
  set?: string;
}
interface State {
  text: string;
  where: "windows" | "cloud";
  mode: "budget" | "approve";
  how: "ai" | "self";
  trade: string;
  daily: string;
  bank: string;
}
interface Step {
  say: string;
  run?: string[];
}
interface Page {
  CHAINS: Map<number, string>;
  pastedSecret(text: string): string | undefined;
  split(text: string): string[];
  read(ref: string): Ref;
  link(r: Ref): string;
  look(text: string): { links: string[]; networks: number[]; say: string; sure?: boolean; secret?: boolean; key?: boolean };
  state(kept: string | null): State;
  start(s: State, links: string[]): string;
  prompt(s: State, links: string[]): string;
  typed(s: State, links: string[]): Step[];
  cloud(s: State, links: string[]): Array<{ title: string; before?: string; steps: Step[]; then?: string; values?: Array<{ name: string; value?: string }>; after?: string[] }>;
  money(s: State, networks: number[]): { rows?: Array<{ network: string; send: string }> };
  after(s: State): { rows?: Array<[string, string]>; list?: string[] };
}
const script = /\/\* ---- the part without a page ----[\s\S]*?\/\* ---- the end of the part without a page ---- \*\//.exec(html)?.[0] ?? assert.fail("the part without a page is not there");
const world = vm.createContext({ URL });
const page = vm.runInContext(script + "\nBot", world) as Page;
/** Without the prototypes of the other world, which deepEqual minds. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fresh = page.state(null);

// ---------------------------------------------------------------- links

/** What the bot makes of a reference before anybody has answered: the sentence that refuses it, or whom it would ask about what. */
async function bot(ref: string): Promise<object> {
  const parts = refParts(ref), asked = new Set<string>();
  const note = (what: string) => async (...about: unknown[]): Promise<never> => {
    asked.add([what, ...about].join(" ").toLowerCase());
    throw new Error("nobody answers");
  };
  const sources: Sources = { look: note("look"), origin: note("origin"), lookUp: note("look up"), around: note("around"), contest: note("contest"), lab: note("lab"), allOf: note("all of"), riskline: note("riskline"), listed: () => [], chainOf: note("chain of") };
  const said = await resolveMarkets(ref, { sources }).then(() => assert.fail(ref), (e: unknown) => (e instanceof MarketRefError ? e.message : assert.fail(String(e))));
  if (!("link" in parts)) return { no: said };
  const group = groupIn(ref)?.toLowerCase();
  return { group, chain: group?.startsWith("deep:") ? CONTEST_CHAIN : parts.chain, address: parts.address?.toLowerCase(), asked: group?.startsWith("deep:") ? [] : [...asked].sort() };
}
/** The same of the page, in the same words. */
function onPage(ref: string): object {
  let r: Ref;
  try {
    r = page.read(ref);
  } catch (e) {
    return { no: (e as Error).message };
  }
  const chains = (all: readonly number[]) => (r.chain === undefined ? all : [r.chain]);
  const every = Object.keys(CHAINS).map(Number);
  const asked =
    r.site === "deep" ? []
    : r.site === "riskline" ? ["riskline"]
    : r.site === "lab" ? ["lab " + r.set!.toLowerCase()]
    : r.site === "futarchy" ? [1, 100, 8453].map((c) => "look " + c + " " + r.address)
    : r.slug !== undefined ? chains(every).map((c) => "look up " + c + " " + r.slug)
    : chains(every).map((c) => "look " + c + " " + (r.address ?? r.session));
  const group = r.contest !== undefined ? "deep:" + r.contest : r.session !== undefined ? "foresight:" + r.session : r.set !== undefined ? "lab:" + r.set.toLowerCase() : undefined;
  return { group, chain: r.chain, address: r.address, asked: asked.sort() };
}
async function same(ref: string): Promise<boolean> {
  const theirs = await bot(ref), ours = onPage(ref);
  assert.deepEqual(plain(ours), plain(theirs), JSON.stringify(ref));
  if ("no" in theirs) return false;
  // what the page writes into a command is the same market, and nothing in it means anything to a command line
  const link = page.link(page.read(ref));
  assert.deepEqual(await bot(link), theirs, JSON.stringify(ref) + " became " + link);
  assert.match(link, /^[\p{L}\p{N}:/.?=_-]+$/u);
  return true;
}

test("the page reads every example of tests/market-ref.test.ts as the bot does", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "seer-site-"));
  try {
    const seen = path.join(dir, "seen.txt");
    const at = (f: string) => pathToFileURL(path.join(root, f)).href;
    const r = spawnSync(process.execPath, ["--import", at("node_modules/tsx/dist/loader.mjs"), "--import", at("tests/seen-refs.mjs"), path.join(root, "tests", "market-ref.test.ts")], { cwd: root, encoding: "utf8", env: { ...process.env, SEEN_REFS: seen, NODE_TEST_CONTEXT: "" }, windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const all = readFileSync(seen, "utf8").split("\n").map((l) => JSON.parse(l) as [string, string]);
    const read = all.filter(([how]) => how === "readRef").map(([, text]) => text), texts = all.filter(([how]) => how !== "readRef").map(([, text]) => text);
    assert.ok(read.length > 200 && texts.length > 20, read.length + " references and " + texts.length + " texts were seen");
    let good = 0;
    for (const ref of read) if (await same(ref)) good++;
    assert.ok(good > 60 && read.length - good > 100, good + " of " + read.length + " can be read");
    for (const text of [...texts, ...read]) assert.deepEqual(plain(page.split(text)), splitRefs(text), JSON.stringify(text.slice(0, 200)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("and thousands of others, put together at random", { timeout: 300_000 }, async () => {
  const A = "0x" + "a1".repeat(20), B = "0x" + "B2".repeat(20);
  const hosts = ["app.seer.pm", "seer.pm", "seer-pm.netlify.app", "circles-markets.netlify.app", "futarchy.seer.pm", "futarchy.fi", "app.futarchy.fi", "risk.seer.pm", "risk-pricing-ui.netlify.app", "deep.seer.pm", "deep-pm.netlify.app", "opportunity.seer.pm", "opportunity-markets.netlify.app", "foresight.kleros.io", "kleros-foresight.netlify.app", "seer-lab.netlify.app", "testnet.seer.pm", "docs.seer.pm", "api.futarchy.seer.pm", "impact-futures.netlify.app", "new.seer.pm", "example.com", "app.seer.pm.example.com", "constructor", "app.s\u0435er.pm", "x".repeat(90) + ".example"];
  const pages = ["", "/", "/markets", "/markets/", ...["100", "10", "8453", "1", "137", "10200", "0100", "x"].flatMap((c) => [A, B, "some-name", "ÉLAN-2", "%C3%A9lan", "a%20b", "0x12", "%E0%A4%A"].map((m) => "/markets/" + c + "/" + m)), "/verification-check/100/" + A, "/markets/100/" + A + "/verify", "/markets/100/" + A + "/x", "/#/markets/100/" + A + "?a=1", "/collections/some", "/markets/" + A, "/market?proposalId=" + B, "/market?x=1&address=" + A, "/market?proposalId=" + A + "&market=" + B, "/market/" + A, "/market/" + B + "/x", "/predict", "/asset/some", "/history/", "/quarters", "/quarters/1", "/other", "/predict?m=" + A, "/contests/some-contest", "/contests/A1/", "/contests/a_b", "/run?id=Some-1", "/run", "/s/Abcd1234", "/s/ab", "/f/abcd1234", "/forecast"];
  // half of them are pages that there are
  const right = ["app.seer.pm/markets/10/" + A, "seer.pm/#/markets/8453/" + B, "app.seer.pm/markets/1/some-name", "app.seer.pm/verification-check/100/" + A, "opportunity.seer.pm/markets/100/" + B, "futarchy.seer.pm/market?proposalId=" + B, "futarchy.fi/markets/" + A, "risk.seer.pm", "risk.seer.pm/asset/some", "deep.seer.pm/contests/some-contest", "deep-pm.netlify.app/run?id=Some-1", "foresight.kleros.io/market/" + B, "seer-lab.netlify.app/s/Abcd1234"];
  const before = ["https://", "https://", "https://", "http://", "HTTPS://", "", "//", "https://www.", "https://me@", "ftp://", "https:\\\\", "(https://", "<https://", "**https://", "\u200bhttps://"];
  const behind = ["", "", "", "", "/", "?outcome=1", "#x", ".", ").", "**", ">", "…", "...", ":8443", "?", "\u200b", "&x=\"1\"", "`; rm -rf x", " and more"];
  // the same ones every time
  let seed = 20261227;
  const one = <T>(of: readonly T[]): T => of[(seed = (seed * 48271) % 2147483647) % of.length];
  let good = 0;
  for (let i = 0; i < 6_000; i++) {
    const ref = one(before) + (i % 2 ? one(right) : one(hosts) + one(pages)) + one(behind);
    if (await same(ref)) good++;
    const text = one(["", "please trade ", "[a well-known one](", "some-name ", A + ","]) + ref + one(["", "\n", ", "]) + one(["", ref, "100/" + B, "other-name", "https://example.com/x", "--chain 100"]);
    assert.deepEqual(plain(page.split(text)), splitRefs(text), JSON.stringify(text));
  }
  assert.ok(good > 1_000 && good < 5_000, good + " can be read");
  for (const ref of [A, B, "100/" + A, "10:" + B, "137/" + A, "some-name", "hello", "%C3%A9lan", "c4".repeat(32), "0x" + "c4".repeat(32), "", " ", "...", "a b", "constructor", "__proto__", "-x", "100"]) await same(ref);
});

test("a pasted text becomes one command, or one sentence that says what is wrong", () => {
  const A = "0x" + "a1".repeat(20), app = "https://app.seer.pm/markets/10/some-name";
  const look = (text: string) => plain(page.look(text));
  assert.deepEqual(look(" "), { links: [], networks: [], say: "" });
  assert.deepEqual(look("Please use this: <" + app + "?outcome=2>. Thanks!"), { links: [app], sure: true, networks: [10], say: "A market on Optimism. Whether it can be traded now, the bot says when it starts." });
  assert.deepEqual(look(app + " " + app + "/ https://risk.seer.pm/predict").links, [app, "https://risk.seer.pm"]);
  assert.deepEqual(look(app + " https://risk.seer.pm").networks, [], "the network of one of them is not known, so all four are shown");
  assert.equal(look(A).sure, false);
  const bad = look(app + " https://example.com/x https://docs.seer.pm/y");
  assert.deepEqual([bad.links, bad.say], [[], "example.com is not one of Seer's sites. Paste the link of a market's page on app.seer.pm or another of Seer's sites. (and 1 more)"]);
  assert.match(look("I have no link").say, /^That does not look like the link of a Seer market\./);
  const words = "abandon ability able about above absent absorb abstract absurd abuse access accident";
  const claude = "sk-ant-oat01-" + "A1b2_C3-".repeat(9), chatgpt = JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzb21lYm9keSJ9.c2lnbmF0dXJl" } });
  const secrets = ["c4".repeat(32), "0x" + "c4".repeat(32), words, claude, chatgpt, "sk-proj-" + "a1B2".repeat(12)];
  for (const text of [...secrets, app, "https://app.seer.pm/markets/100/0x" + "c4".repeat(32), "hello", "will-sk-hynix-be-worth-more-than-samsung-in-2030", "sk-hynix-is-worth-more-than-samsung"]) assert.deepEqual([page.pastedSecret(text), !!pastedSecret(text)], [pastedSecret(text), secrets.includes(text)], text);
  for (const text of secrets) {
    const { links, say, secret } = look(text);
    assert.deepEqual([links, secret], [[], true]);
    assert.ok(say.startsWith(pastedSecret(text)!) && say.endsWith("This needs the link of a Seer market. Open the market's page and copy the address of that page.") && !/c4c4|abandon|A1b2|a1B2|eyJ/.test(say), say);
  }
  assert.equal(page.start(fresh, [app, "https://risk.seer.pm"]), 'npm start -- --market "' + app + '" "https://risk.seer.pm"');
  assert.equal(page.start({ ...fresh, mode: "approve", trade: "2.5", daily: "50", bank: "100" }, [app]), 'npm start -- --market "' + app + '" --mode approve --max-trade 2.5 --bankroll 100');
});

test("what the browser has kept from an earlier visit is used only where it fits", () => {
  for (const old of [null, "", "x", "null", "[]", "7", '"a"', "{}", '{"text":7,"where":"moon","mode":null,"how":{},"trade":5,"daily":"-1","bank":"1e9"}', '{"text":"' + "x".repeat(3_000) + '"}', '{"text":"https://example.com/x"}', '{"links":"https://app.seer.pm/markets/100/a-name","ai":"claude","where":7,"bank":20,"mt":5,"md":10}', '{"__proto__":{"where":"cloud"}}'])
    assert.deepEqual(plain(page.state(old)), plain(fresh), String(old).slice(0, 80));
  const good: State = { text: "https://risk.seer.pm", where: "cloud", mode: "approve", how: "self", trade: "2.5", daily: "50", bank: "100" };
  assert.deepEqual(plain(page.state(JSON.stringify(good))), good);
  assert.equal(fresh.text, "", "no market is there before the person has given one");
});

// ---------------------------------------------------------------- words, amounts and names

/** Without what Markdown adds, and with one kind of space. */
const bare = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const guides = bare(readme) + " " + bare(cloudMd);
const all: State[] = (["windows", "cloud"] as const).flatMap((where) => (["budget", "approve"] as const).map((mode) => ({ ...fresh, where, mode })));
/** What a person reads of it: not the names of secrets, and not the names that the page has for its own parts. */
const strings = (x: unknown): string[] => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.entries(x).flatMap(([k, v]) => (k === "id" || k === "name" ? [] : strings(v))) : []);

test("the text for Claude Code or Codex is the one in README.md, word for word", () => {
  const blocks = [...readme.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  assert.ok(blocks.includes(page.prompt(fresh, [])), page.prompt(fresh, []));
  const link = "https://risk.seer.pm";
  assert.equal(page.prompt(fresh, [link]), page.prompt(fresh, []).replace("<link>", link), "with the link in it nothing else changes");
  assert.match(page.prompt({ ...fresh, mode: "approve" }, [link]), /run: npm start -- --market "https:\/\/risk\.seer\.pm" --mode approve --wallet <address>\n {3}The address is that of my own wallet\. Ask me for it first\.\n/);
});

test("every sentence of the steps stands in README.md or CLOUD.md, too, and so does every line to type", () => {
  // what only the page says, because its order is another one or because the link is in the command already
  const own = [
    'npm start -- --market "<link>" --mode approve', "it asks for the address of your wallet.", "do that for one or both of these:", "do that for each of these:",
    "the page of the run shows you the address of each agent's wallet, and what to send there, under money is needed.", "paste the address of the wallet, and compare its first and last characters with those on the page of the run.",
    "answer the trades that wait for you", "begin with one agent", "add a market:", "paste its link when it asks", "get your money back, after you have stopped the bot", "get your money back:",
    "then go into the folder of your copy and type git pull and npm run wallet -- withdraw --from-words.", "the guide to the cloud says more.", "give it the sign-in of your ai", "say that you want to be asked", "have the money in your own wallet",
    "when trades wait for you, and when a run has failed, which is shown by a red cross.",
  ];
  const said = all.flatMap((s) => strings([page.typed(s, []), page.cloud(s, []), page.money(s, []), page.after(s)])).flatMap((t) => bare(t).split(/(?<=[.:?]) (?=[a-z])/));
  const alone = [...new Set(said.filter((sentence) => !guides.includes(sentence)))];
  assert.deepEqual(alone.filter((sentence) => !own.includes(sentence)), [], "neither README.md nor CLOUD.md says this");
  assert.deepEqual(own.filter((sentence) => !alone.includes(sentence)), [], "this is not said any more, or the guides say it now");
});

test("the amounts are those that the bot asks for", () => {
  assert.deepEqual(plain([...page.CHAINS]), [100, 10, 8453, 1].map((c) => [c, { 100: "Gnosis", 10: "Optimism", 8453: "Base", 1: "Ethereum" }[c]]));
  const about = (chain: ChainId, dollars: number) => toSend(chain, dollars, [{ symbol: COIN[chain].symbol, usd: 1 }], feesFor(chain));
  for (const bank of ["20", "50"])
    for (const [i, row] of page.money({ ...fresh, bank }, []).rows!.entries()) {
      const [chain, name] = [...page.CHAINS][i];
      assert.equal(row.network, name);
      assert.equal(row.send, about(chain as ChainId, Number(bank)).replaceAll(" on " + name, ""));
      if (bank === "20") assert.ok(readme.includes("| " + name + " | " + row.send + " |"), "README.md has another amount than " + row.send);
    }
  assert.deepEqual(plain(page.money(fresh, [10]).rows!.map((r) => r.network)), ["Optimism"], "only the network of the link");
  for (const [name, value] of [["MAX_TRADE", fresh.trade], ["MAX_DAILY", fresh.daily], ["BANKROLL_MAX", fresh.bank]]) {
    assert.match(example, new RegExp("^" + name + "=" + value + "$", "m"));
    assert.ok(cloudMd.includes("| `" + name + "` | " + value + " |"));
  }
  assert.match(example, /^CYCLE_STARTS=11:00,21:00$/m, "the times that the page and README.md name");
});

test("the names of the secrets and variables, the times and the buttons are those of the workflow", () => {
  const flow = file(".github/workflows/seer-bot.yml");
  for (const s of all.map((s) => ({ ...s, trade: "6", daily: "11", bank: "21" })))
    for (const v of page.cloud(s, []).flatMap((g) => g.values ?? [])) {
      assert.match(flow, new RegExp("\\b(secrets|vars)\\." + v.name + "\\b"));
      assert.ok(cloudMd.includes("`" + v.name + "`"), v.name + " is not in CLOUD.md");
    }
  assert.match(flow, /^name: Seer bot$/m);
  const [, minute, hours] = /cron: "(\d+) ([\d,]+) \* \* \*"/.exec(flow)!;
  const times = hours.split(",").map((h) => h.padStart(2, "0") + ":" + minute.padStart(2, "0"));
  for (const text of [html, cloudMd]) assert.ok(text.includes("at " + times.join(" and ") + " UTC"), "the workflow runs at " + times);
});

test("somebody who gives the bot an address of their own for a network reads who will see it: it can have a key in it that costs money", () => {
  // cloud-research.ts hands it on to the agents, and GitHub writes the variables of a workflow into the log of every step
  assert.match(file("src/cloud-research.ts"), /const SETTINGS = .*\bRPC_URL\(_\\d\+\)\?/);
  assert.match(cloudMd, /^\| `RPC_URL_100` \|.* The agents can read it, and it stands in the log of every run\. So use one that cannot cost you money\./m);
});

test("no market is named in what a person reads first, and the page brings nothing along from elsewhere", () => {
  for (const [name, text] of [["site/index.html", html], ["README.md", readme], ["CLOUD.md", cloudMd], [".env.example", example]]) {
    assert.doesNotMatch(text, /0x[0-9a-f]{40}|\/markets\/\d+\/|\/contests\/[a-z0-9]|proposalId=0x|\/market\/0x|netlify\.app\/s\/[a-z0-9]/i, name);
    assert.ok(!text.includes("\u2014") && !/[\u{1F300}-\u{1FAFF}]/u.test(text), name);
  }
  assert.doesNotMatch(html, /<(script|img|iframe)[^>]+src=|\bfetch\(|XMLHttpRequest|sendBeacon/);
  assert.deepEqual([...html.matchAll(/<link [^>]*href="(https:\/\/[^/"]+)/g)].map((m) => m[1]), ["https://fonts.googleapis.com", "https://fonts.gstatic.com", "https://fonts.googleapis.com"]);
});
