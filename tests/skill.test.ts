/**
 * The texts that a person or an AI reads and acts on with real money: the skill with its files, PASS.md, AGENTS.md, the guides and the
 * web page. What they say about the code is compared with the code: its commands and options, its limits, the files it names, and the
 * numbers of the examples. No market is named in them, because the person alone says which one is traded.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { typedOf, readFleet, withCommon } from "../src/fleet-file.js";
import { blendPrice } from "../src/futarchy.js";
import { readGroupFile, saidOf } from "../src/group-file.js";
import { chancesFromPrices, ownPayouts, payouts, readChances, readScenarios, shareIfTicked } from "../src/multi-select.js";
import { SAME_PRICE, YES_HOURS } from "../src/queue-file.js";
import { DEFAULT_LIMITS, edgeFloor, tooLittleForGas, unitOf } from "../src/sizing.js";
import { filesFor, needsOf, SKILL_FOLDER, type Need } from "../src/skill-files.js";
import { betOf, worthOf, type Route, type View } from "../src/view.js";
import { WEIGHT } from "../src/estimate.js";
import { codeCopy } from "./code-copy.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), COPY = ".claude/" + SKILL_FOLDER;
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8").replaceAll("\r\n", "\n");
/** Every file below these, with / between the folders. */
const below = (...names: string[]): string[] =>
  names.flatMap((name) => (!existsSync(path.join(ROOT, name)) ? [] : statSync(path.join(ROOT, name)).isDirectory() ? readdirSync(path.join(ROOT, name)).flatMap((f) => below(name + "/" + f)) : [name]));
const skill = (file: string): string => read(SKILL_FOLDER + file), one = (text: string): string => text.replace(/\s+/g, " ");
const says = (file: string, ...words: string[]): void => words.forEach((w) => assert.ok(one(skill(file)).includes(one(w)), file + " does not say: " + w));
/** All that an AI is told to do here. */
const TOLD = [...below(SKILL_FOLDER.slice(0, -1)), "PASS.md", "AGENTS.md"];

test("Claude Code's copy of the skill is the same as the one that everybody else reads", () => {
  const files = below(SKILL_FOLDER.slice(0, -1)).map((f) => f.slice(SKILL_FOLDER.length)).sort();
  assert.ok(files.length > 5, files.join(" "));
  assert.deepEqual(below(COPY.slice(0, -1)).map((f) => f.slice(COPY.length)).sort(), files);
  for (const f of files) assert.equal(read(COPY + f), skill(f), f + " is not the same in both folders: copy " + SKILL_FOLDER + " over " + COPY);
});

test("the skill can be loaded, and what is read first stays short", () => {
  const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(skill("SKILL.md"))!, [, name] = /^name: (.*)$/m.exec(head)!, [, about] = /^description: (.*)$/m.exec(head)!;
  assert.deepEqual([name, head.split("\n").length], [path.basename(SKILL_FOLDER), 2]);
  // a colon with a space after it begins something new there, and more than 1024 letters or a < are not taken
  assert.ok(about.length <= 1024 && !/: |[<>]/.test(about), about.length + " " + about);
  for (const f of TOLD) assert.ok(Buffer.byteLength(read(f)) <= (f.endsWith("SKILL.md") ? 30_720 : 10_240), f + " has " + Buffer.byteLength(read(f)) + " bytes");
});

test("each kind of market is sent to its own file, and every file is one that somebody is sent to", () => {
  const kind = (f: string) => SKILL_FOLDER + "kinds/" + f + ".md";
  assert.deepEqual(filesFor(needsOf("categorical", false)), [SKILL_FOLDER + "SKILL.md"]);
  assert.deepEqual(filesFor(needsOf(undefined, false)), [SKILL_FOLDER + "SKILL.md"], "what kind it is could not be read");
  assert.deepEqual(filesFor(needsOf("categorical", true)), [kind("conditional")]);
  assert.deepEqual(filesFor(needsOf("scalar", true)), [kind("number"), kind("conditional")]);
  assert.deepEqual(filesFor([...needsOf("multi-scalar", false), ...needsOf("scalar", false)]), [kind("number")], "each of them once");
  assert.deepEqual(filesFor(["group", ...needsOf("multi-select", true)]), [kind("groups"), kind("several-winners"), kind("conditional")]);
  assert.deepEqual(filesFor(needsOf("futarchy", true)), [kind("futarchy")], "a proposal's own text says what holds when it hangs on another market");
  const all = filesFor(["futarchy", "group", "multi-select", "number", "numbers", "conditional"] satisfies Need[]);
  assert.deepEqual([...all].sort(), below(SKILL_FOLDER + "kinds").sort());
  for (const f of all) says("SKILL.md", "`" + f.slice(SKILL_FOLDER.length) + "`");
  // and wherever a text names a file, it is there
  for (const f of TOLD) for (const [, named] of read(f).matchAll(/`((?:skills\/|kinds\/|\.\.\/)?[\w./-]+\.(?:md|json|yml|ts))`/g)) {
    const places = [named, SKILL_FOLDER + named, path.posix.join(path.posix.dirname(f), named), ".github/workflows/" + named];
    if (named !== "markets.json" && !named.startsWith("agents/")) assert.ok(places.some((p) => existsSync(path.join(ROOT, p))), f + " names " + named + ", and there is no such file");
  }
});

// ---------------------------------------------------------------- no market is named

const SITE = "(?:seer\\.pm|kleros\\.io|netlify\\.app)";
/** A page of one market, contest, session or proposal, on any of Seer's sites. */
const MARKET_PAGE = new RegExp(SITE + "/(?:#/)?(?:markets/\\d+/(?=[\\w-]{3})|markets/(?!\\d+/)(?=[\\w-]{3})|market/(?=[\\w-]{3})|market\\?proposalId=(?=[\\w-]{3})|(?:contests|verification-check|opportunities|sessions)/(?=[\\w-]{3})).*", "i");
const ADDRESS = /0x[0-9a-f]{40}(?![0-9a-f])/i;

test("no text names or links a market: which one is traded is said by the person alone", () => {
  const texts = below("README.md", "CLOUD.md", "AGENTS.md", "PASS.md", ".env.example", "package.json", "skills", ".claude/skills", "site", ".github", "scripts").filter((f) => !/\.(png|jpe?g|webp|ico|woff2?)$/.test(f));
  assert.ok(texts.length > 15, texts.join(" "));
  for (const f of texts) read(f).split("\n").forEach((line, i) => assert.ok(!MARKET_PAGE.test(line) && !ADDRESS.test(line), f + ":" + (i + 1) + " has a market's link or an address in it: " + line.trim().slice(0, 200)));
  // what the commands print stands in the code, next to the addresses of contracts. Those are words of their own there, never a part of a sentence.
  for (const f of below("src")) read(f).split("\n").forEach((line, i) => {
    assert.ok(!MARKET_PAGE.test(line), f + ":" + (i + 1) + " has the link of a market in it: " + line.trim().slice(0, 200));
    for (const [, , words] of line.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)) assert.ok(!ADDRESS.test(words) || /^0x[0-9a-f]{40}$/i.test(words), f + ":" + (i + 1) + " has an address in a sentence: " + words.slice(0, 200));
  });
  // the test itself knows one when it sees one
  for (const x of ["https://app.seer.pm/markets/100/will-it-rain", "app.seer.pm/markets/0x12", "https://deep.seer.pm/contests/round9", "https://futarchy.seer.pm/market?proposalId=0x1", "foresight.kleros.io/market/0x1"]) assert.match(x, MARKET_PAGE);
  for (const x of ["https://app.seer.pm", "https://app.seer.pm/markets/100/…", "https://docs.seer.pm/faq", "https://app.seer.pm/markets/${chainId}/${market}", '"https://deep.seer.pm/contests/" + id', "app.seer.pm/markets/100/0x.."]) assert.doesNotMatch(x, MARKET_PAGE);
});

// ---------------------------------------------------------------- commands and options

/** The command lines of a text: what stands between two ` and the lines of its blocks. */
const lines = (text: string): string[] => {
  const blocks = [...text.matchAll(/^ *```[^\n]*\n([\s\S]*?)^ *```/gm)].flatMap((m) => m[1].split("\n")), rest = text.replace(/^ *```[^\n]*\n[\s\S]*?^ *```/gm, "");
  return [...blocks, ...[...rest.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])].map((l) => l.replaceAll("\\|", "|").trim()).filter(Boolean);
};
const scripts = Object.keys((JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts);
const options = (line: string): string[] => [...line.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map((m) => m[1]);
/** "npm run plan -- <link> --own ..." is ["plan"], "npm run queue -- add ..." ["queue add"], and "npm start" ["start"]. */
const commandOf = (line: string): string | undefined => {
  const m = /^npm (?:run )?([\w-]+)(?: -- ([a-z][a-z-]*)(?= |$))?/.exec(line);
  return m ? (["queue", "wallet", "markets"].includes(m[1]) && m[2] ? m[1] + " " + m[2] : m[1]) : undefined;
};

test("every command and every option that an AI is told of is there, and it is told of every option that may help it", async () => {
  const copy = codeCopy(), names: Record<string, [script: string, first: string[]]> = {
    market: ["market-report", []], plan: ["trade-plan", []], trade: ["trade-run", []], group: ["group", []], fleet: ["fleet", []], unwind: ["unwind", []], redeem: ["redeem", []],
    portfolio: ["portfolio", []], scan: ["scan", []], odds: ["odds", []], "queue add": ["queue", ["add"]], "queue add-unwind": ["queue", ["add-unwind"]],
  }; // prettier-ignore
  try {
    // each of these says itself what it takes, when it is given something else
    const has: Record<string, string[]> = {};
    const ask = async (name: string): Promise<void> => {
      const [script, first] = names[name], r = await copy.start(script, [...first, "0x" + "a1".repeat(20), "--nothing-like-it", "1"], { SEER_AGENT: "sol" });
      const said = /There is no option --nothing-like-it here\. There (?:is|are) (.*)\./.exec(r.err)?.[1];
      assert.ok(said && r.status === 2, name + " did not say what it takes: " + r.status + " " + r.err + r.out);
      has[name] = options(said);
    };
    const waiting = Object.keys(names);
    await Promise.all([1, 2, 3, 4].map(async () => { for (let n = waiting.shift(); n; n = waiting.shift()) await ask(n); })); // prettier-ignore
    // the others are asked by what they look for
    const looks = (name: string, option: string): boolean => {
      const files = { start: ["options"], setup: ["options"], markets: ["markets"], watch: ["watch-liquidity"], "queue list": ["queue"], "queue check": ["queue"], "queue execute": ["queue"] }[name] ?? [name.split(" ")[0]];
      const asks = new RegExp("args\\.(?:" + option + ")\\b|\"" + option + '"' + (option === "chain" ? "|chainArg\\(args\\)" : ""));
      return option === "agent" || files.some((f) => asks.test(read("src/" + f + ".ts")));
    };
    const known = (name: string, option: string) => has[name]?.includes(option) ?? looks(name, option), told = new Map<string, Set<string>>();
    for (const f of [...TOLD, "README.md", "CLOUD.md"]) for (const line of lines(read(f))) {
      const command = commandOf(line);
      // lines that begin with these are what npm itself prints, such as "npm error" when an install fails
      if (/^npm(\.cmd)? (?!(install|error|notice|warn)\b)/.test(line)) assert.ok(command && [...scripts, "start", "stop"].includes(command.split(" ")[0]), f + " names a command that is not there: " + line);
      if (command) for (const o of options(line.replace(/^npm (run )?[\w-]+( --)?/, ""))) {
        assert.ok(known(command, o), f + ": " + command + " has no option --" + o + ": " + line);
        if (TOLD.includes(f)) told.set(command, (told.get(command) ?? new Set()).add(o));
      }
      if (line.startsWith("--")) for (const o of options(line)) assert.ok(["start", ...Object.keys(names)].some((c) => known(c, o)), f + ": no command has the option --" + o);
    }
    // An option that is new here has to be explained to the AIs, or named below with the reason why not.
    const anywhere = new Set(TOLD.flatMap((f) => lines(read(f)).flatMap(options))), NOT_TOLD = {
      outcome: "it stands in the line that plan prints, and that line is copied", route: "the same", signer: "the same, where a person has a wallet of their own and the bot signs with its keys", rpc: "an endpoint of one's own is a setting", usd: "the command asks a person for it where it matters", "use-held": "the same", "no-batch": "for a wallet that has trouble with several steps at once",
    }; // prettier-ignore
    assert.deepEqual(Object.entries(has).flatMap(([name, all]) => all.filter((o) => !anywhere.has(o) && !(o in NOT_TOLD)).map((o) => name + " --" + o)), [], "the skill does not say what these are");
    for (const o of ["sizes", "activity-timeout"]) assert.ok(told.get("market")?.has(o), "--" + o);
    for (const o of ["sets", "sell-only", "merge-only", "max-slippage", "join", "no-join", "expect-account", "dry-run"]) assert.ok(told.get("unwind")?.has(o), "unwind --" + o);
  } finally {
    copy.remove();
  }
});

test("the bot on GitHub is started as the skill says", () => {
  const flow = read(".github/workflows/seer-bot.yml");
  assert.match(flow, /^name: Seer bot$/m);
  assert.match(flow, /workflow_dispatch:\n\s+inputs:\n\s+market:/);
  for (const f of [SKILL_FOLDER + "SKILL.md", "AGENTS.md"]) assert.ok(read(f).includes("gh workflow run seer-bot.yml -f market=<link>") && read(f).includes("Actions > Seer bot > Run workflow"), f);
});

// ---------------------------------------------------------------- the numbers

test("the limits in the skill are the ones that the code has", () => {
  const l = DEFAULT_LIMITS, pct = (x: number) => Math.round(100 * x) + "%", env = Object.fromEntries([...read(".env.example").matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual([edgeFloor(0.5), edgeFloor(0.1), edgeFloor(0.06), edgeFloor(0.001)], [0.05, 0.05, 0.03, 0.005]);
  says("SKILL.md", "It has to be " + 100 * l.minEdge + " cents a token, or half the price where that is below 10 cents, and never under half a cent.");
  assert.equal(l.kellyFraction, 0.25);
  says("SKILL.md", "**A quarter of the Kelly stake.**");
  says("SKILL.md", "At most " + pct(l.maxPerMarket) + " of the bankroll can be lost in one market, and " + pct(l.maxPerRoot) + " under one root market");
  says("SKILL.md", "The fill is at most " + pct(l.maxSlippage) + " worse than the pools' prices. At least $" + l.minTradeUsd.toFixed(2) + " goes in, at least $" + l.minGainUsd.toFixed(2) + " is gained after the gas in and out, and gas is at most " + pct(l.maxGasShare) + " of what goes in.");
  assert.match(tooLittleForGas(1, 0.11, true, l.minTradeUsd)!, /10 times the gas/);
  says("kinds/conditional.md", "Such a trade may put in less than $" + l.minTradeUsd.toFixed(2) + ", and its gain has to be ten times its gas.");
  says("SKILL.md", "| " + WEIGHT + " | the default.");
  says("SKILL.md", "`--bankroll " + env.BANKROLL_MAX + " --max-trade " + env.MAX_TRADE + " --max-daily " + env.MAX_DAILY + "` (dollars, for each agent; these are the defaults)");
  says("SKILL.md", "`--times " + env.CYCLE_STARTS + "`");
  const [, minutes] = /"--max-age-min", "(\d+)"/.exec(read("src/pass.ts"))!;
  says("SKILL.md", "It waits at most " + minutes + " minutes, or " + YES_HOURS + " hours for a person's yes.", "moved by more than " + 100 * SAME_PRICE + " cents since you queued it");
  const [, share] = /const MOST_TOTAL = ([\d.]+);/.exec(read("src/many-plan.ts"))!, [, most] = /const MOST = (\d+);/.exec(read("src/group.ts"))!;
  says("SKILL.md", "[--max-total " + share + "]", "together they can lose at most half of the bankroll, and at most " + pct(l.maxPerRoot) + " of it under one root market");
  assert.deepEqual([share, most], ["0.5", "5"]);
  says("kinds/groups.md", "All trades together can lose at most half of the bankroll, and at most " + pct(l.maxPerRoot) + " of it under one root market.", "`npm run group` never finds more than five trades at once.");
});

/** A bet at these prices with these numbers, as the code weighs it. */
function weighed(prices: View["prices"], own: View["own"], weight: number, route: Route, outcome: number, more: Partial<View> = {}) {
  const w = worthOf({ prices, own, weight, ...more }, betOf(route, outcome, prices)!)!, edge = w.expected - w.atPrices;
  return { costs: w.atPrices, own: w.own, both: w.expected, edge, enough: edge >= edgeFloor(w.atPrices) };
}
const x3 = (x: number) => x.toFixed(3), x2 = (x: number) => x.toFixed(2), none = undefined;

test("the examples for one winner and for numbers are what the code makes of them", () => {
  const aspen = weighed([0.55, 0.25, 0.18, none], [0.4, none, none, none], 0.4, "fade", 0);
  assert.ok(aspen.enough);
  says("SKILL.md", "Aspen 0.55, Birch 0.25, Cedar 0.18, together " + x2(0.55 + 0.25 + 0.18), '`--own "0=0.40" --weight 0.4`', "It costs " + x2(aspen.costs) + ", and pays 1 unless Aspen wins: " + x2(aspen.own) + " by your number, " + x2(aspen.costs) + " by the price, " + x2(aspen.both) + " with both. That is " + x2(aspen.edge) + " more than it costs, which is enough.");
  const against = weighed([0.18, 0.81, none], [0.08, none, none], WEIGHT, "fade", 0);
  assert.ok(!against.enough);
  says("SKILL.md", "the bet against it costs " + x2(against.costs) + " and is worth " + x2(against.both) + " with the price at a weight of " + WEIGHT + ": " + x2(against.edge) + " more, and " + x2(edgeFloor(against.costs)) + " is the least.");
  says("SKILL.md", "When it does so in 20% of all cases, 0.55 in the first kind of pool and " + x2(0.2 * 0.55) + " in the second say the same", "sees an edge of " + Math.round(100 * (0.7 - 0.11)) + " points where there are " + Math.round(100 * (0.2 * 0.7 - 0.11)));

  const part = 0.2 * (40 / 200) + 0.6 * (120 / 200) + 0.2 * 1, up = weighed([0.53, 0.46, none], [none, 0.98 * part, none], 0.5, "direct", 1);
  assert.ok(up.enough);
  says("kinds/number.md", "0.2 x 0.20 + 0.6 x 0.60 + 0.2 x 1 = " + x2(part) + ". The average of the answers is " + (0.2 * 40 + 0.6 * 120 + 0.2 * 240) + ", and 128 / 200 = " + x2(128 / 200) + " would be wrong", "0.98 x 0.60 = " + x3(0.98 * part));
  says("kinds/number.md", 'With `--own "1=0.588" --weight 0.5` your number and the price are ' + x3(up.both) + " together. That is " + x3(up.edge) + " more than UP costs, and enough.", "(120 - 50) / 150 = " + x3((120 - 50) / 150));
  const share = (100 / 400 + 300 / 600) / 2, ash = weighed([0.24, 0.4, 0.35, none], [share, none, none, none], 0.5, "direct", 0);
  assert.ok(ash.enough);
  says("kinds/number.md", "100 / 400 = 0.25 or 300 / 600 = 0.50, so " + share + " on average. With the average number, 200 / 500 = " + x2(200 / 500) + ", it would be wrong.", "With `--weight 0.5` your " + share + " and that price are " + x3(ash.both) + " together. That is " + x3(ash.edge) + " more than it costs, and enough.");
});

test("the examples for several winners are what the code makes of them", () => {
  const f = "kinds/several-winners.md", p = payouts([0.5, 0.2, 0.1]), together = shareIfTicked([0.5, 0.2, 0.1])[1];
  says(f, "0.5 x 0.8 x 0.9 = " + x2(p.nothing), "0.45 x 1 + 0.50 x 1/2 + 0.05 x 1/3 = " + x3(together) + " then, and 0.20 x " + x3(together) + " = " + x3(p.boxes[1]), "Ash is worth " + x3(p.boxes[0]) + " and Cedar " + x3(p.boxes[2]));
  const names = ["Ash", "Birch", "Cedar", "None of these", "Invalid"], prices = [0.43, 0.14, 0.07, 0.36, none], behind = chancesFromPrices(prices, { none: 3 })!;
  says(f, "Ash 0.43, Birch 0.14, Cedar 0.07, \"none of these\" 0.36", "Birch costs 0.14 and stands for a chance of about " + x2(behind[1]!));
  const birch = (typed: string) => {
    const said = ownPayouts(readChances("1=" + typed, names, { none: 3 }), prices);
    return { said, w: weighed(prices, said.own, 0.5, "direct", 1, { follows: said.follows, literal: said.literal }) };
  };
  assert.equal(birch("0.14").said.own[1], undefined, "the price typed back is no view");
  assert.ok(birch("0.17").w.own < 0.14 && birch("0.17").said.notes.length > 0, "more than the price and still against it, with a note");
  const more = birch("0.40").w;
  assert.ok(more.enough);
  says(f, "Birch is worth " + x3(more.own) + " by your number and " + x3(more.both) + " with the price. That is " + x3(more.edge) + " more than it costs, and enough");
  const two = payouts([0.2, 0.2]), [, file] = /```\n(\{ "scenarios"[\s\S]*?)```/.exec(skill(f))!, bad = ownPayouts(readScenarios(file, ["Ash", "Birch", "None of these", "Invalid"], { none: 2 }), [0.18, 0.18, 0.64, none]);
  says(f, "independent of each other, are worth " + x2(two.boxes[0]) + ' each and "none" ' + x2(two.nothing), "both still have 20%, but they are worth " + x3(bad.own[0]!) + ' each and "none" ' + x3(bad.own[2]!));
  assert.ok(Math.abs(0.1 * 0.9 + 0.9 * 0.122 - 0.2) < 0.0005);
  says(f, "7% a year are " + (100 * (1 - (1 - 0.07) ** (30 / 365))).toFixed(1) + "% for 30 days");
});

test("the examples for markets that hang on others are what the code makes of them", () => {
  const f = "kinds/conditional.md", given = [0.55, 0.44, none], whole = [0.11, 0.088, none], w = (prices: View["prices"], yes: number, route: Route = "direct", more: Partial<View> = {}) => weighed(prices, [yes, none, none], 0.5, route, 0, more);
  const unit = unitOf([{ type: "categorical", pays: 0.4 }, { type: "categorical", pays: 0.5 }]).now!;
  says(f, "One Alder token is worth 0.40 x 0.50 = " + x2(unit), "a Yes that costs 0.55 Alder tokens is worth " + x2(0.55 * unit));
  const right = w(given, 0.7), little = w(whole, 0.7 * unit, "direct", { wholePath: true }), much = w(whole, 0.7, "direct", { wholePath: true }), other = w(given, 0.14, "fade");
  assert.deepEqual([right.enough, little.enough, much.enough, other.enough], [true, false, true, true]);
  says(f, '| `--own "0=0.70"` | ' + x3(right.both) + " | " + x3(right.edge) + ": enough |", '`--own "0=0.14" --absolute` | ' + x3(little.both) + " | " + x3(little.edge) + ": too little |");
  says(f, '| `--own "0=0.70" --absolute` | ' + x3(much.both) + " | " + x3(much.edge) + ", **and all of it is wrong** |", '| `--own "0=0.14"` | ' + x3(1 - other.both) + " | the bet on No looks good by " + x3(other.edge) + ", **and that is wrong, too** |");
  says(f, "The 5 Alder buy " + x2(5 / 0.55) + " Yes at 0.55", x2(5 / 0.55) + ", so " + x2(5 / 0.55 - 5) + " are won", "they buy " + Math.round(5 / 0.11) + " Yes at 0.11");
  says(f, "a UP that pays 0.80 under an outcome which itself pays 0.20 brings " + x2(0.8 * 0.2) + " of the root's money");
});

test("the examples for groups and for proposals are what the code makes of them", () => {
  const f = "kinds/groups.md", contest = unitOf([{ type: "multi-scalar", pays: 3 / 5 }, { type: "multi-select", pays: 0.5 / 3, winners: 3 }]), up = weighed([0.45, 0.55, none], [none, 0.8, none], WEIGHT, "direct", 1);
  assert.ok(up.enough);
  says(f, "A token of group A pays 3 / 5 = 0.60. Each of its 3 judged cakes pays a third of that, " + x2(contest.ifTrue!), "0.80 x 0.20 = " + x2(0.8 * contest.ifTrue!), "If it is judged in 50% of all cases, and pays 0.20 then: " + x2(contest.now!));
  says(f, "UP costs 0.55; with `--weight " + WEIGHT + "` both together are " + x3(up.both) + ", " + x3(up.edge) + " more than it costs, and enough");
  const chair = weighed([0.53, 0.46, none], [none, 120 / 200, none], 0.5, "direct", 1), n = 10 / 0.46;
  assert.ok(chair.enough);
  says(f, "120 visitors in Ash are 0.60. With `--weight 0.5` that and the 0.46 are " + x3(chair.both) + " together, " + x3(chair.edge) + " more than it costs, and enough", "for the 10 Ash tokens " + n.toFixed(1) + " UP", "120 visitors pay " + (n * 0.6).toFixed(1) + " and 60 visitors " + (n * 0.3).toFixed(1));
  const cedar = weighed([0.05, 0.04, none, none], [0.12, none, none, none], 0.5, "direct", 0, { wholePath: true });
  assert.ok(cedar.enough);
  says(f, "0.80 x 0.15 = " + x2(0.8 * 0.15), "At a price of 0.05 and `--weight 0.5` it is worth " + x3(cedar.both) + ": " + x3(cedar.edge) + " more than it costs, and enough");
  const bill = 20 * DEFAULT_LIMITS.maxPerRoot;
  says(f, "$" + bill + " of $20");

  const own = blendPrice(120, 100, 0.5), gain = own / 100 - 1, g = "kinds/futarchy.md";
  says(g, "With 0.30 for the condition and 0.60 for the answer after that it is " + x2(0.3 * 0.6));
  says(g, "120 then: " + (100 * (120 / 104 - 1)).toFixed(1) + "% more than its plain price", "120 and 100 are " + own.toFixed(1) + " together. Buying at 100 is " + (100 * gain).toFixed(1) + "% in your favour, and " + 100 * DEFAULT_LIMITS.minEdge + "% is the least", "0.60 x 10 x " + (100 * gain).toFixed(1) + "% = " + x2(0.6 * 10 * Number(gain.toFixed(3))));
});

test("the files with numbers that the skill shows can be read by the commands they are for", () => {
  const yes = ["Yes", "No", "Invalid"], blocks = [...skill("kinds/groups.md").matchAll(/```\n(\{[\s\S]*?)```/g)].map((m) => m[1]), [group, fleet] = blocks;
  assert.equal(blocks.length, 2);
  const entries = Object.fromEntries(readGroupFile(group)), s = (type: "scalar" | "categorical" | "multi-select", outcomes: string[]) => ({ type, outcomes, above: [{}] }) as unknown as Parameters<typeof saidOf>[1];
  assert.equal(saidOf(entries["4"], s("scalar", ["DOWN", "UP", "Invalid"])).own, "1=0.62");
  assert.equal(saidOf(entries["4"], s("categorical", yes)).own, "0=0.62");
  assert.deepEqual((({ own, weight, parentValue }) => [own, weight, parentValue])(saidOf(entries["<name>"], s("scalar", ["DOWN", "UP", "Invalid"]))), ["1=0.7", "0.5", "0.4"]);
  assert.equal(saidOf(entries["<another name>"], s("categorical", ["A", "B", "C", "Invalid"])).own, "0=0.4,2=0.25");
  assert.equal(saidOf(entries["<one with several winners>"], s("multi-select", ["A", "B", "Invalid"])).pd, "0=0.55");
  for (const [, inline] of skill("SKILL.md").matchAll(/`(\{ "4".*?\})`/g)) assert.equal(readGroupFile(inline).length, 2);
  // one scenario that names only some of the outcomes
  const [, scenario] = /`(\{ "weight": 0\.1, .*?\})`/.exec(skill("kinds/several-winners.md"))!, read_ = readScenarios('{ "scenarios": [' + scenario + ', { "weight": 0.9, "rest": 0.2 }], "invalid": 0.05 }', ["A", "B", "C", "None of these", "Invalid"], { none: 3 });
  assert.deepEqual([read_.scenarios[0].chances.slice(0, 3), read_.invalid], [[0.9, 0.01, 0.01], 0.05]);

  const { common, markets } = readFleet(fleet), [first, second] = markets.map((m) => withCommon(typedOf(m, yes), yes, false, common!, m.ends === undefined ? 2 : Number(m.ends)));
  const said = (own: string | undefined) => Object.fromEntries(own!.split(",").map((x) => x.split("=")).map(([k, v]) => [k, Number(v)]));
  assert.deepEqual(said(first.own), { 0: 0.672, invalid: 0.0496 });
  says("kinds/groups.md", "Yes at 0.70 becomes 0.96 x 0.70 = " + said(first.own)[0] + ", and Invalid 0.96 x 0.01 + 0.04 = " + said(first.own).invalid);
  assert.deepEqual(said(second.own), { 0: 0.288, 1: 0.7024 });
  says("kinds/groups.md", "the 0.69 for No becomes 0.96 x 0.69 + 0.04 = " + said(second.own)[1]);
});
