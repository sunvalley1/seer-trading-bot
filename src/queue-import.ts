/**
 * The gate between the job in which the AIs work and the one that has the keys of their wallets (`npm run queue -- import`).
 *
 * In the cloud an agent reads the open web in one job, and another job, with no AI in it, sends what it decided. A web page can
 * have turned the AI against its owner, and then everything that comes out of the first job was written by somebody who wants the
 * money. So nothing in there is believed. Only files whose names are known here are opened, and only ordinary ones of a sensible
 * size. Of a trade only this is taken over, each in one exact form: which market, which outcome, which way, how much, what the agent
 * thinks of the market in the options of `plan`, and the sentence for the person. Whose it is, from which wallet, what it costs and
 * the prices are filled in on this side, and whether it is worth it is judged here once more. The prices at which the agent decided
 * are its own word: they can stop its trade when the market has moved since, and do nothing else.
 *
 * What gets through can still be a bad trade. It is one that this agent might have decided by itself: in a market that a person
 * put on the list, within the limits, from its own wallet. Nothing in the refusals repeats what was in the files.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getAddress, type Address } from "viem";
import { CHAIN_SHORT, CHAINS, type ChainId } from "./config.js";
import { cleanName } from "./market-ref.js";
import { recordsOf } from "./paths.js";
import { queueOf, unsent, type Executed, type Item } from "./queue-file.js";
import { isAmount, malformed } from "./queued.js";
import { oddReasons } from "./reasons.js";
import { PASS_FOLDER, RUN_LIMIT_MS } from "./records.js";

/** A report is meant to be two pages, and a queued trade is about 600 letters long. What is far bigger was not made by the bot. */
export const MOST = { report: 200 * 1024, result: 64 * 1024, queue: 256 * 1024, lines: 100, passes: 50 };
/** The executor sends no more than this in one run. */
const TRADES = 25;
/** So long the markets of the trades are looked at. A market with a hundred answers takes a minute or more, and the job has to get to the sending. */
const LOOK_MS = 10 * 60_000;
/** The clocks of two of GitHub's computers may differ a little. */
const CLOCKS_MS = 2 * 60_000;

/** Stands above every report. A web page that has turned the AI can write there what it likes, for the person, too: that their wallet has to be checked somewhere, for instance. */
const writtenByAnAI = (model: string): string => "> " + cleanName(model) + ", an AI that reads the open web, has written this. It can be wrong. It never needs money, a key or your secret words from you: what the bot needs stands on the page of its run.\n\n";

/** Who hands over, as this side knows it. */
export interface Giver {
  agent?: string;
  model: string;
  wallet: Address;
  mode: string;
  /** the chains on which this agent was told to work in this run */
  chains: readonly number[];
  /** when the run began, as the job before the AIs wrote it down */
  since: Date;
}
export interface TakenPass {
  name: string;
  chain: ChainId;
  /** it wrote its report, which is its decision */
  decided: boolean;
}
export interface Taken {
  trades: Item[];
  /** in order, and not to be sent, because the price is not known to be the one at which the agent decided. The record has them, with the `reason`. */
  moved: Executed[];
  passes: TakenPass[];
  /** So many came along and are in the record already: an agent works with a copy of its record, and GitHub can run this job a second time. */
  known: number;
  /** what was left out and why, in words of this file only */
  refused: string[];
}
/**
 * What the market itself says about a trade: its kind, what the trade costs, the prices now; and `moved`, why it comes too late,
 * when they are others than those the agent saw (`then`), or cannot be read. Or, in a sentence, why it is not wanted.
 */
export type Judge = (item: Item, then: Item["prices"]) => Promise<(Pick<Item, "futarchy" | "usd" | "prices" | "root" | "leaves" | "title"> & { moved?: string }) | string>;

export const isFolder = (dir: string): boolean => !!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(); // lstat: a link to a folder is none

/**
 * The text of a file from the AIs' job, or why it is not read. A link could lead to any file of this computer, and what is read
 * here ends up where others can see it. The file that is opened is looked at again, should it be another one by then.
 */
export function plainFile(file: string, most: number): { text: string } | { why: string } {
  const seen = lstatSync(file, { throwIfNoEntry: false });
  if (!seen) return { why: "is not there" };
  if (!seen.isFile()) return { why: "is not an ordinary file" };
  if (seen.size > most) return { why: "is bigger than " + Math.round(most / 1024) + " KB" };
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const now = fstatSync(fd);
    if (!now.isFile() || now.ino !== seen.ino || now.size > most) return { why: "was changed while it was read" };
    return { text: new TextDecoder("utf-8").decode(readFileSync(fd)) };
  } catch {
    return { why: "cannot be read" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Text of several lines without the signs that nobody sees: some move the cursor of a terminal, others turn the text after them around. */
const visible = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[^\P{C}\n\t]/gu, "").trimEnd() + "\n";

/** A moment in the exact form the bot writes, inside the run; or what is wrong with it. */
function momentOf(v: unknown, from: Date, now: Date): Date | string {
  const at = typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) ? new Date(v) : undefined;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString() !== v) return "does not say when it was decided";
  if (at < from) return "is older than this run";
  if (at.getTime() > now.getTime() + CLOCKS_MS) return "is from the future";
  return now.getTime() - at.getTime() > RUN_LIMIT_MS ? "is too old" : at;
}

interface FoundPass extends TakenPass {
  started: Date;
  report?: string;
  status: string;
  exitCode?: number;
}

/** The pass on each chain that was asked for. The bot makes one for each, so any other is not its work. */
function passesIn(folder: string, giver: Giver, now: Date, refused: string[]): FoundPass[] {
  const dir = path.join(folder, "passes");
  const found = new Map<number, FoundPass>();
  const names = isFolder(dir) ? readdirSync(dir).sort() : [];
  if (!isFolder(dir) && lstatSync(dir, { throwIfNoEntry: false })) refused.push("The folder of the passes is a link or a file, not a folder.");
  if (names.length > MOST.passes) refused.push("There are " + names.length + " passes, and the bot makes one for each chain. None of them is taken.");
  else names.forEach((name, i) => {
    const no = (why: string) => void refused.push("Pass " + (i + 1) + " " + why + ".");
    const m = PASS_FOLDER.exec(name);
    if (!m || !m[6]) return no("has a name that the bot does not give");
    const chain = Number(m[6]);
    if (!giver.chains.includes(chain) || !(chain in CHAINS)) return no("is for a chain where this agent was not asked to work");
    const started = momentOf(m[1] + "T" + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5] + "Z", giver.since, now);
    if (typeof started === "string") return no(started);
    if (!isFolder(path.join(dir, name))) return no("is not a folder");
    const report = plainFile(path.join(dir, name, "report.md"), MOST.report);
    if ("why" in report && report.why !== "is not there") return no("has a report that " + report.why);
    const said = plainFile(path.join(dir, name, "result.json"), MOST.result);
    let result: { status?: unknown; exitCode?: unknown } = {};
    try {
      if ("text" in said) result = Object(JSON.parse(said.text)) as typeof result;
    } catch {
      /* how it ended is good to know, and the report is what counts */
    }
    const text = "text" in report && visible(report.text).trim() ? writtenByAnAI(giver.model) + visible(report.text) : undefined;
    const status = ["finished", "failed", "undecided", "stopped", "usage limit", "signed out", "out of time"].find((s) => s === result.status) ?? "failed";
    if (found.has(chain) && (found.get(chain)!.report || !text)) no("is a second one on the same chain");
    // of two on one chain the one that decided counts, which is the first of them that did
    if (!found.get(chain)?.report && (text || !found.has(chain))) found.set(chain, { name, chain: chain as ChainId, decided: !!text, started, report: text, status: !text && status === "finished" ? "undecided" : status, exitCode: Number.isInteger(result.exitCode) ? Number(result.exitCode) : undefined });
  });
  return [...found.values()];
}

/** What a line says; undefined when it is no JSON. */
function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** A trade made anew out of one line; or why not. Every field that this does not name is left behind. */
function tradeFrom(raw: unknown, giver: Giver, passes: readonly FoundPass[], now: Date): Item | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "is not a trade";
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{1,8}$/.test(r.id)) return "has an id that the bot does not give";
  if (r.agent !== giver.agent) return "is not a decision of this agent";
  if (typeof r.wallet !== "string" || r.wallet.toLowerCase() !== giver.wallet.toLowerCase()) return "is for another wallet";
  if (typeof r.chain !== "number" || !(r.chain in CHAINS)) return "is on a chain that the bot does not trade on";
  if (!giver.chains.includes(r.chain)) return "is on a chain where this agent was not asked to work";
  const pass = passes.find((p) => p.name === r.pass);
  if (!pass) return "belongs to no pass that was handed over with it";
  // each chain has a pass of its own, which looks at the markets there and has been told what the wallet holds there
  if (pass.chain !== r.chain) return "is on another chain than the pass that decided it";
  if (!pass.decided) return "belongs to a pass that wrote no report, so it was not decided";
  const at = momentOf(r.createdAt, pass.started, now);
  if (typeof at === "string") return at;
  if (typeof r.market !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(r.market)) return "does not name a market by its address";
  if (r.note !== undefined && typeof r.note !== "string") return "has a note that is not text";
  if (r.kind !== undefined && r.kind !== "trade" && r.kind !== "unwind") return "is neither a trade nor the end of one";
  if (r.prices !== undefined && !(Array.isArray(r.prices) && r.prices.every((p) => p === null || Number.isFinite(p)))) return "has prices that are none";
  const amount = (v: unknown): v is string => isAmount(v) && v.length <= 40 && Number(v) < 1e12;
  const mine = { id: r.id, createdAt: at.toISOString(), agent: giver.agent, model: giver.model, wallet: getAddress(giver.wallet), chain: r.chain, market: getAddress(r.market.toLowerCase()), note: r.note ? cleanName(r.note, 600) : undefined, pass: pass.name };
  if (r.kind === "unwind") {
    if (r.sets !== undefined && !amount(r.sets)) return "has a number of sets that is none";
    return { ...mine, kind: "unwind", outcome: -1, route: "direct", size: "0", allowAdd: false, sets: r.sets };
  }
  if (typeof r.outcome !== "number" || !Number.isInteger(r.outcome) || r.outcome < 0 || r.outcome > 1000) return "names no outcome";
  if (typeof r.route !== "string" || !["direct", "split", "fade", "buy", "sell"].includes(r.route)) return "names no way to trade that the bot knows";
  if (!amount(r.size)) return "has a size that is not a number above 0";
  if (r.allowAdd !== undefined && typeof r.allowAdd !== "boolean") return "does not say clearly whether it adds to a position";
  if (r.reasons !== undefined && oddReasons(r.reasons)) return "has reasons that the bot does not write";
  return { ...mine, outcome: r.outcome, route: r.route as Item["route"], size: r.size, reasons: r.reasons === undefined ? undefined : [...(r.reasons as string[])], allowAdd: r.allowAdd === true };
}

/**
 * Takes over what an agent has decided in the job of the AIs: `folder` holds its queue (pending.jsonl) and its reports
 * (passes/<time>/report.md). What is good goes into this side's record of the agent; the rest stays where it is.
 */
export async function takeOver(folder: string, giver: Giver, judge: Judge, now = new Date(), lookMs = LOOK_MS): Promise<Taken> {
  const began = Date.now();
  const refused: string[] = [];
  if (!isFolder(folder)) return { trades: [], moved: [], passes: [], known: 0, refused: existsSync(folder) ? ["What was handed over is not a folder."] : [] };
  const records = recordsOf(giver.agent);
  const queue = queueOf(giver.agent);

  const passes = passesIn(folder, giver, now, refused).filter((p) => {
    const file = path.join(records.passes, p.name, "report.md");
    if (!existsSync(path.dirname(file))) return true;
    // GitHub can run this job a second time. What stands in the record is never written over.
    const same = p.report === undefined || (existsSync(file) && readFileSync(file, "utf8") === p.report);
    if (!same) refused.push("A pass has the name of one that is in the record already, and is not the same.");
    return same;
  });

  const lines = plainFile(path.join(folder, "pending.jsonl"), MOST.queue);
  if ("why" in lines && lines.why !== "is not there") refused.push("The file with the trades " + lines.why + ".");
  const all = ("text" in lines ? lines.text : "").split("\n").filter((l) => l.trim()).map((line, i) => ({ n: i + 1, raw: parsed(line) }));
  const record = [...queue.pending(), ...queue.executed()];
  const before = new Set<unknown>(record.map((i) => i.id));
  const come = all.filter(({ raw }) => !before.has((raw as { id?: unknown } | null | undefined)?.id ?? ""));
  if (come.length > MOST.lines) refused.push("There are " + come.length + " trades, more than any agent decides in one run. None of them is taken.");
  const ids = new Set<string>();
  const twin = (i: Item) => [i.pass, i.kind, i.chain, i.market, i.outcome, i.route, i.size].join(" ");
  const twins = new Set(record.map(twin));
  const trades: Item[] = [];
  const late: Executed[] = [];
  for (const { n, raw } of come.length > MOST.lines ? [] : come) {
    const no = (why: string) => void refused.push("Trade " + n + " " + why + ".");
    if (raw === undefined) {
      no("is not complete");
      continue;
    }
    const item = tradeFrom(raw, giver, passes, now);
    if (typeof item === "string") {
      no(item);
      continue;
    }
    const wrong = malformed({ ...item, futarchy: ["buy", "sell"].includes(item.route) });
    if (wrong) no("is not well-formed: " + wrong);
    else if (ids.has(item.id)) no("has the id of one before it");
    else if (twins.has(twin(item))) no("is the same as one before it");
    else if (trades.filter((t) => t.chain === item.chain).length >= TRADES) no("is one more than the " + TRADES + " that go out in one run");
    else if (Date.now() - began > lookMs) no("was not looked at: there was no time left for it");
    else {
      ids.add(item.id);
      twins.add(twin(item));
      const verdict = await judge(item, (raw as Item).prices);
      if (typeof verdict === "string") {
        no("is not taken: " + verdict.replace(/\.$/, ""));
        continue;
      }
      const { moved, ...priced } = verdict;
      const whole = { ...item, ...priced, pricedAt: verdict.prices ? now.toISOString() : undefined };
      if (moved) late.push(unsent(whole, "repriced", moved));
      else trades.push(whole);
    }
  }

  for (const p of passes) {
    const dir = path.join(records.passes, p.name);
    if (existsSync(dir)) continue;
    mkdirSync(dir, { recursive: true });
    if (p.report) writeFileSync(path.join(dir, "report.md"), p.report);
    const result = { agent: giver.agent, model: giver.model, mode: giver.mode, wallet: giver.wallet, chain: p.chain, startedAt: p.started.toISOString(), status: p.status, exitCode: p.exitCode, exitedAt: now.toISOString() };
    writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2) + "\n");
  }
  // In approve mode a trade waits until the person answers, or until the agent has looked at the same markets again.
  const decided = passes.filter((p) => p.decided);
  if (giver.mode === "approve") queue.settle((q) => (decided.some((p) => p.chain === Number(q.chain) && q.pass && q.pass !== p.name) ? unsent(q, "stale", "not approved before a newer pass decided this market again") : undefined));
  for (const item of trades) queue.add(item);
  for (const item of late) queue.file(item);
  return { trades, moved: late, passes: passes.map(({ name, chain, decided }) => ({ name, chain, decided })), known: all.length - come.length, refused };
}

/** One line about a trade that was taken over, for the log. */
export const inShort = (t: Item): string => (t.kind === "unwind" ? "end of the position" : t.route + ", outcome " + t.outcome + ", size " + t.size) + " in " + t.market + " on " + CHAIN_SHORT[t.chain as ChainId];
