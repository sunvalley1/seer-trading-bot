/**
 * Trades of which only a part went through, told to whoever can do something about it: the person at the keyboard, `npm run status`,
 * and the next pass of the agent. A split that ends after its first step leaves a full set of tokens in the wallet, which is no
 * position that anybody decided on. The bot does not repair that by a trade of its own: an agent or a person decides, and is given the
 * one command that ends it.
 */
import path from "node:path";
import { getAddress, isAddress, parseUnits, type Address, type PublicClient } from "viem";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, CHAINS, type ChainId } from "./config.js";
import { AGENT } from "./env.js";
import { cleanName, quoted } from "./names.js";
import { queueOf, type Executed, type Holding } from "./queue-file.js";
import { passesOf, type PassRecord } from "./records.js";
import { readWallet } from "./snapshot.js";
import { askedAgain, doneSteps, heldNow, holdingWords, inTheWay, notDone, onItsWay, some } from "./unfinished.js";
import { forWallet, when } from "./words.js";

export interface HalfDone {
  e: Executed;
  /** what the wallet still holds of it; missing when that cannot be read */
  has?: Holding[];
}

/** Nobody is told about it for longer: by then somebody has decided to leave it as it is. */
const TOLD_FOR_MS = 14 * 24 * 3600_000;
const same = (a: Executed, b: Executed) => Number(a.chain) === Number(b.chain) && String(a.market).toLowerCase() === String(b.market).toLowerCase();
const known = (e: Executed) => Date.parse(e.askedAt ?? e.executedAt);
/** Whether a pass has decided about it: its report stands, and what it wanted in that market, if anything, was not left undone. */
const settles = (p: PassRecord, e: Executed, all: readonly Executed[]) =>
  p.report && !p.setAside && p.chain === Number(e.chain) && !all.some((x) => x.pass === path.basename(p.dir) && same(x, e) && ["stale", "repriced", "failed"].includes(x.status));

/** The record of an agent as the chain knows it now. Nothing is written. */
const asItIs = (wallet: Address, agentId: string | undefined): Promise<Executed[]> => Promise.all(queueOf(agentId).executed().map(async (e) => (await askedAgain(e, wallet).catch(() => undefined))?.now ?? e));

/**
 * What an agent has left half done and nobody has decided about since: no trade in that market that was decided later got through, no later
 * pass has settled it, and the tokens are still in the wallet. A redemption is not told: the next run collects the rest by itself. What was
 * still on its way when it was written down may be through by now: then a whole trade must not be told as half of one.
 */
export async function halfDone(wallet: Address, agentId = AGENT, chain?: number, record?: readonly Executed[]): Promise<HalfDone[]> {
  const all = record ?? (await asItIs(wallet, agentId));
  const open = all.filter(
    (e, i) =>
      (e.status === "partial" || e.status === "unverified") &&
      // when the end of a position stopped, it may have been impossible to read what is left of it: that is looked up below
      (e.left?.length || (!e.left && e.kind === "unwind" && e.status === "partial")) &&
      e.kind !== "redeem" &&
      // it goes into a command that somebody will copy
      /^(0x[0-9a-f]{40}|https:\/\/[\w.\/-]+(\?[\w=&-]*)?|[\w-]+)$/i.test(String(e.market)) &&
      (chain === undefined ? Number(e.chain) in CHAINS : Number(e.chain) === chain) &&
      Date.now() - known(e) < TOLD_FOR_MS &&
      // a pass often wants several trades in one market, and those that it wanted together with this one say nothing about how it ended
      !all.slice(i + 1).some((later) => later.status === "done" && same(later, e) && Date.parse(later.createdAt) > known(e)) &&
      !passesOf(agentId, known(e)).some((p) => settles(p, e, all)),
  );
  const chains = [...new Set(open.map((e) => Number(e.chain) as ChainId))];
  const wallets = new Map(
    await Promise.all(
      chains.map(async (c) => {
        const tokens = open.filter((e) => Number(e.chain) === c).flatMap((e) => (e.left ?? []).map((h) => h.token as Address)).filter((t) => isAddress(t, { strict: false }));
        // what cannot be read is told as it was written down: better once too often than not at all
        return [c, await readWallet(getPublicClient(c) as PublicClient, c, getAddress(wallet), tokens).catch(() => undefined)] as const;
      }),
    ),
  );
  const still = (c: ChainId, h: Holding): boolean => {
    try {
      return wallets.get(c)!.held(h.token as Address) >= parseUnits(h.amount, h.decimals) / 100n;
    } catch {
      return true;
    }
  };
  const told = await Promise.all(
    open.map(async (e) => {
      const has = e.left ? e.left.filter((h) => still(Number(e.chain) as ChainId, h)) : await heldNow(e, getAddress(wallet));
      return has && !has.length ? [] : [{ e, has }];
    }),
  );
  return told.flat();
}

const began = (e: Executed) => new Date(e.startedAt ?? e.executedAt);
const why = (e: Executed, toAnAI = false) => notDone(e, toAnAI).map((m) => m.label + (m.why ? " (" + m.why + ")" : ""));
/** What ends it: everything the wallet holds in that market becomes money again. */
export const endIt = (e: Executed, wallet: string, agentId = AGENT): string => "npm run unwind -- " + e.market + " " + forWallet(Number(e.chain), wallet, agentId) + " --yes";

/** For a person at a terminal. */
export function forPerson({ e, has }: HalfDone, wallet: string, agentId = AGENT): string[] {
  const line = (about: string, text: string) => "         " + about.padEnd(12) + text;
  const done = doneSteps(e), not = why(e);
  return [
    "HALF     " + (e.kind === "unwind" ? "Closing your position in " : "A trade in ") + quoted(e.about ?? e.market, 120) + " on " + CHAIN_SHORT[Number(e.chain) as ChainId] + " stopped in the middle (" + when(began(e)) + ").",
    ...(done.length ? [line("done", some(done))] : []),
    ...(not.length ? [line("not done", some(not))] : []),
    ...(e.stopped ? [line("why", cleanName(e.stopped, 400))] : []),
    line(e.kind === "unwind" ? "still there" : "you have", has ? holdingWords(has) + (e.kind === "unwind" ? "" : " from it") : "that could not be read just now"),
    line("to end it", endIt(e, wallet, agentId)),
    line("", "That turns all that the wallet holds in this market back into money, also from earlier trades. What nobody buys stays until it is settled."),
    line("", "You can also leave it as it is: what these tokens pay in the end is collected like everything else."),
  ];
}

/** What was said to the person at the wallet, for somebody else. */
const retold = (said: string) => said.replace(/\bYou said\b/g, "The person said").replace(/\bYour wallet\b/g, "The person's wallet").replace(/\byour wallet\b/g, "the wallet");
/** The beginning of a point for an AI: which trade it is about. */
const sentBefore = (e: Executed) => "A trade that was sent for you before (" + (e.kind === "unwind" ? "closing the position" : e.route + " outcome " + e.outcome + ", size " + e.size) + ") in " + quoted(e.about ?? "a market", 160) + " (`" + e.market + "`)";
const stepsSoFar = (e: Executed) => {
  const done = doneSteps(e), not = why(e, true);
  return (done.length ? " Done: " + some(done, 8) + "." : "") + (not.length ? " Not done: " + some(not, 8) + "." : "");
};

/** For the AI of the next pass, as one point of its facts. */
export function forPass({ e, has }: HalfDone): string {
  return (
    "- **HALF DONE: decide about this first.** " + sentBefore(e) + " stopped in the middle at " + began(e).toISOString() + "." + stepsSoFar(e) +
    (e.stopped ? " Why it stopped: " + retold(cleanName(e.stopped, 400)).replace(/\.$/, "") + "." : "") +
    (!has ? " What the wallet still holds of it could not be read just now." : " Because of it the wallet " + (e.kind === "unwind" ? "still holds " : "holds ") + holdingWords(has, 12) + (e.kind === "unwind" ? "." : ", which is not the position that was decided.")) +
    " Nothing repairs this by itself. Look at the market, then do one of these: `npm run queue -- add-unwind " + e.market + " --chain " + e.chain + "` turns all that the wallet holds in it back into money, also from earlier trades, except for what nobody buys; a new trade of your own can finish it; or leave it as it is. Say in the report which one, and why."
  );
}

/**
 * The first facts of an agent's next pass on a chain: what was sent and still waits, and what stopped in the middle. The wallet does not
 * show the first kind yet: an AI that was not told would decide the same trade once more, or one that no longer fits.
 */
export async function forNextPass(wallet: Address, agentId = AGENT, chain: ChainId): Promise<string[]> {
  const all = await asItIs(wallet, agentId);
  const open = all.filter((e) => Number(e.chain) === Number(chain) && e.kind !== "redeem" && e.steps?.some((s) => !s.is) && Date.now() - Date.parse(e.executedAt) < TOLD_FOR_MS);
  // one that nobody knows any more keeps nothing waiting: the next trade takes its number, and then it can never happen
  const waiting = open.length && (await inTheWay(chain, getAddress(wallet), { patienceMs: 0, own: onItsWay(chain, wallet, agentId), agentId })) ? open : [];
  const half = (await halfDone(wallet, agentId, chain, all)).filter((h) => !waiting.includes(h.e));
  const waits = (e: Executed) =>
    "- **NOT OVER YET: queue nothing in this market in this pass.** " + sentBefore(e) + " at " + began(e).toISOString() + " has not come to its end." + stepsSoFar(e) +
    " So what the wallet holds now is not what it will hold. Nothing new can be sent from it on " + CHAIN_SHORT[chain] + " before this is over: what you queue for other markets waits until then. A later pass is told what became of it.";
  return [...waiting.map(waits), ...half.map(forPass)];
}
