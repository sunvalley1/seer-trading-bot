/**
 * What an agent did and what it has, in the words every summary uses: `npm run status` on a PC, and the page of a run on GitHub.
 */
import type { Address } from "viem";
import type { ChainId } from "./config.js";
import { lastTrouble } from "./convert.js";
import { cleanName, quoted } from "./names.js";
import { contents, heldIn, lacking, moneyFor, needed, purseOf } from "./purse.js";
import { queueOf, type Executed, type Item } from "./queue-file.js";
import { capped } from "./queued.js";
import { budget, tradable, worthSending } from "./ready.js";
import { inScope, readScope, scopeFor } from "./scope.js";
import { botMode, limits } from "./settings.js";
import { count, list } from "./words.js";

/** What became of the trades that a pass wanted, like "2 trades sent"; nothing when it wanted none. `pass`: the name of its folder. */
export function tradesOf(id: string | undefined, pass: string): string[] {
  const queue = queueOf(id);
  const own = <T extends { pass?: string }>(items: T[]) => items.filter((q) => q.pass === pass);
  const done = own(queue.executed()).filter((q) => q.kind !== "redeem" && !q.idle);
  const of = (...status: string[]) => done.filter((q) => status.includes(q.status)).length;
  // one that was begun and cut off may have been sent; who is asked about each trade is asked about that one again
  const begun = own(queue.pending()).filter((q) => q.startedAt && botMode() !== "approve").length;
  const waiting = own(queue.pending()).length - begun, asks = " (the bot asks the network about it before it trades again)";
  return [
    of("done") ? count(of("done"), "trade") + " sent" : "",
    of("partial") ? count(of("partial"), "trade") + " only half done, because " + (of("partial") > 1 ? "they" : "it") + " stopped in the middle" : "",
    of("unverified") ? count(of("unverified"), "trade") + " of which nobody could tell yet whether it went through" + asks : "",
    of("failed") ? count(of("failed"), "trade") + " failed" : "",
    of("declined") ? count(of("declined"), "trade") + " you declined" : "",
    of("repriced") ? count(of("repriced"), "trade") + " not sent, because the price had moved or could not be read" : "",
    of("stale") ? count(of("stale"), "trade") + " not sent, because too much time had passed or something had changed" : "",
    begun ? count(begun, "trade") + " begun, of which nobody could tell yet whether it went through" + asks : "",
    // on GitHub nobody sends it after its run is over
    waiting ? count(waiting, "trade") + (botMode() === "approve" ? " waiting for your yes (npm run approve)" : process.env.GITHUB_ACTIONS ? " not sent (the next run decides again)" : " still to be sent") : "",
  ].filter(Boolean);
}

/** A trade by what it does and in which market: Buy "Yes" (outcome 0) in "Will it rain?". */
function named(q: Item & { about?: string }): string {
  const market = quoted(inScope(q.chain, q.market)?.name ?? q.about ?? q.market, 160);
  return q.kind === "unwind" ? "Leave " + market + capped(q) : cleanName(q.title ?? q.route + " outcome " + q.outcome + ", size " + q.size, 200) + " in " + market;
}
/**
 * Each trade of a pass that went out, by its name. On GitHub it stands on the page of the run, because the report about it is the AI's own
 * word. `usd`: the new money in it, where all of it went through.
 */
export function sentBy(id: string | undefined, pass: string): Array<{ what: string; usd?: number; half: boolean }> {
  const sent = queueOf(id).executed().filter((q) => q.pass === pass && q.kind !== "redeem" && !q.idle && ["done", "partial"].includes(q.status));
  return sent.map((q) => ({ what: named(q), usd: q.status === "done" ? q.usd || undefined : undefined, half: q.status === "partial" }));
}

/** What became of a trade, for whoever was told that nobody had seen the end of it. */
const BECAME: Partial<Record<Executed["status"], string>> = {
  done: "It went through",
  partial: "Only a part of it went through",
  unverified: "Nobody can tell whether all of it went through, and it is not sent again",
  failed: "Nothing of it went through",
};
/**
 * What a run on GitHub has found out about the trades of earlier ones that had not seen the end of them: such a run was broken off, or its
 * record could not be saved, or the network took its time. The pages of those runs stay as they are, so the page of this one says it.
 * `since`: when this run began. `begun`: whether a trade stood in the record as begun when this run looked at it first.
 */
export function foundOut(id: string | undefined, since: string, begun: (item: string) => boolean): Array<{ chain: number; what: string; usd?: number; became: string }> {
  const { pending, executed } = queueOf(id), earlier = <T extends Item>(items: T[]) => items.filter((q) => q.createdAt < since && q.kind !== "redeem");
  return [
    ...earlier(executed()).filter((q) => begun(q.id) || (q.askedAt ?? "") >= since).map((q) => ({ chain: Number(q.chain), what: named(q), usd: q.status === "done" ? q.usd || undefined : undefined, became: BECAME[q.status] ?? "Nothing of it was sent" })),
    ...earlier(pending()).filter((q) => q.startedAt && begun(q.id)).map((q) => ({ chain: Number(q.chain), what: named(q), became: "Nobody can tell yet whether it went through. The next run looks again" })),
  ];
}

/** Why trades that a pass wanted have failed, each with its market. Its report does not know of that: it was written before they were tried. */
export function whyFailed(id: string | undefined, pass: string): string[] {
  const failed = queueOf(id).executed().filter((q) => q.pass === pass && q.status === "failed"), listed = readScope();
  const name = (q: (typeof failed)[number]) => q.about ?? listed.find((e) => e.chain === Number(q.chain) && e.address.toLowerCase() === q.market.toLowerCase())?.name ?? q.market;
  const lines = failed.slice(0, 3).map((q) => "not made: " + quoted(name(q), 60) + ". " + cleanName(q.reason ?? "Nobody could say why", 220));
  return failed.length > 3 ? [...lines, "the other " + (failed.length - 3) + ": npm run queue -- list" + (id ? " --agent " + id : "")] : lines;
}

export interface Holding {
  /** like "12.4 sDAI ($15.10) to trade with"; nothing when the wallet is empty */
  has: string[];
  /** what it still needs, as a sentence without its dot: what to send it, or that nobody should send it anything yet. Undefined when it has enough */
  needs?: string;
  /** somebody is asked to send it that */
  asks: boolean;
  /** there is a market to trade here */
  open: boolean;
  /** what an AI could do here: with this money, and with what the wallet holds. Without either none is started (notNow() of ready.ts) */
  buys: boolean;
  sells: boolean;
  /** that a trade here could not be paid for in the last 24 hours, although the coin was there, and why: a sentence without its dot */
  trouble?: string;
}
/** What a wallet has on a chain, and what it needs to trade there. `id`: the agent, in whose records the last trouble is. `mode`: whose wallet it is, where that is not as the bot is set. */
export async function holdingOn(chain: ChainId, wallet: Address, id?: string, mode = botMode()): Promise<Holding> {
  const { open } = await tradable(chain);
  const purse = await purseOf(chain, wallet, await moneyFor(chain, open.length ? open : scopeFor(chain)), mode);
  const holds = purse.used ? (await heldIn(purse.wallet, scopeFor(chain))).length : 0, trouble = lastTrouble(id, chain, wallet);
  const poor = open.length > 0 && !!lacking(purse, budget()), wanted = poor ? await worthSending(chain, open) : [];
  // what it holds can only be sold or collected with money for the fees
  const asks = wanted.length > 0 || (poor && holds > 0 && !purse.enoughGas);
  // the feed of a network can fall silent, and where a limit is set every pass there then ends before it has begun (gather in pass-facts.ts)
  const { bankrollMax, maxTrade } = limits(), limited = bankrollMax !== undefined || maxTrade !== undefined;
  const unpriced = open.length && limited ? purse.money.filter((m) => !m.asset && m.usd === undefined).map((m) => m.symbol) : [];
  return {
    has: [...contents(purse), ...(holds ? ["something in " + count(holds, "market")] : [])],
    needs: !poor ? undefined : asks ? "To trade it needs " + needed(purse, budget(), wanted) : "Nothing can be traded there now, so no money is needed yet",
    asks,
    open: open.length > 0,
    buys: open.length > 0 && !poor,
    sells: open.length > 0 && holds > 0 && purse.enoughGas,
    trouble: unpriced.length ? "There is no dollar price for " + list(unpriced) + " now, and the limits are in dollars, so nothing is traded with " + (unpriced.length > 1 ? "them" : "it") + " until there is one" : trouble && "In the last 24 hours a trade here could not be paid for: " + trouble.replace(/\.$/, ""),
  };
}
