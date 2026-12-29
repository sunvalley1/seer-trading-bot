/**
 * Several markets planned as the one position that they are, for `fleet` and `group`: one bankroll, one limit for all of them together,
 * with what the wallet holds there already, and every complete set above them made once.
 */
import { getAddress, isAddress, isAddressEqual, type Address, type PublicClient } from "viem";
import { allowanceOf, unpriced, type Allowance } from "./allowance.js";
import { walletArg, type Args } from "./args.js";
import { purseLine, rulesLine } from "./entry-text.js";
import { limitsFrom, ownPays, part, sameLimits, type Estimate, type Typed } from "./estimate.js";
import { atRiskEach, exposures, relatedTo, type Exposure, type Related } from "./exposure.js";
import { tradeLines } from "./plan-text.js";
import type { SizingLimits } from "./sizing.js";
import type { MarketSnapshot } from "./snapshot.js";
import { asksTooOften, planTogether, type Together, type Wish } from "./together.js";
import { tidy } from "./view.js";
import { list } from "./words.js";

/** A market with somebody's numbers for it. */
export interface Planned {
  /** what it is called in a sentence, each differently */
  name: string;
  s: MarketSnapshot;
  /** the numbers as they go into a command */
  numbers: Typed;
  e: Estimate;
}
export interface Frame {
  args: Args;
  account?: Address;
  /** nobody looks at a trade before it is sent */
  unattended: boolean;
  /** the part of the bankroll that all of them may lose together: maxTotal() */
  share: number;
  /** the markets of the group that they are from, where there are more than these */
  group?: readonly Address[];
  /** they are the levels of one question, and count as one bet */
  oneBet?: boolean;
  /** the trades are printed without the sizes that were tried */
  brief?: boolean;
}

/** The part of the bankroll that everything in one plan may lose together. */
const MOST_TOTAL = 0.5;
/** --max-total. Throws a sentence. */
export function maxTotal(args: Args, unattended: boolean): number {
  const share = args["max-total"] === undefined ? MOST_TOTAL : part("max-total", String(args["max-total"]));
  if (unattended && share > MOST_TOTAL) throw new Error("--max-total can only be made smaller than " + MOST_TOTAL + " in a bot that trades by itself, not " + share + ": leave it out.");
  return share;
}
/** Whose wallet counts: --account, --expect-account or the bot's own. Throws a sentence. */
export function accountFrom(args: Args): Address | undefined {
  const whose = walletArg(args);
  if (whose && !isAddress(whose, { strict: false })) throw new Error("--account needs the address of a wallet, 0x and 40 characters, not " + JSON.stringify(whose) + ".");
  return whose ? getAddress(whose) : undefined;
}

/** How much there is for all of them, and what they can lose already. */
export interface Pot {
  money: Allowance;
  limits: SizingLimits;
  /** for each market: what the bot's list has besides it, and what can be lost there already */
  listed: Array<readonly Address[]>;
  risks: Exposure[];
  /** what counts as one bet: markets with the same name here have one limit */
  roots: string[];
  /** what can be lost already in all of it, and what all of it may lose, in the root's money */
  already: number;
  total: number;
  /** what to say of it */
  lines: string[];
  /** why nothing can be planned now, with the exit code; see unpriced() */
  lacks?: { why: string; code: 1 | 2 };
}
export async function potOf(client: PublicClient, open: readonly Planned[], { args, account, unattended, share, group = [], oneBet = false }: Frame): Promise<Pot> {
  const { chainId, root: { symbol } } = open[0].s, pct = (x: number) => tidy(100 * x) + "%"; // prettier-ignore
  const onList = open.map(({ s }) => relatedTo(chainId, s.market)), related = open.map(({ s }, i): Related => {
    const { others, together } = onList[i], known = new Set([s.market, ...others].map((a) => a.toLowerCase()));
    return { others: [...others, ...group.filter((a) => !known.has(a.toLowerCase()))], together: oneBet ? group : together };
  });
  const words = open.map(({ s, e }) => ({ s, pays: ownPays(e.sides) })), risks = account ? await atRiskEach(client, open.map((o) => o.s), account, related, words.map((w) => w.pays)) : exposures([], words, related);
  const money = await allowanceOf(client, open[0].s, args, unattended), limits = limitsFrom(args, money.bankroll, unattended);
  // every level of an opportunity asks about the same thing in a market of its own
  const roots = open.map(({ s }, i) => [...related[i].together].map((a) => a.toLowerCase()).sort()[0] ?? s.path.levels[0].market);
  const already = [...new Map(roots.map((r, i) => [r, risks[i].root])).values()].reduce((a, x) => a + x, 0), total = share * money.bankroll;
  const lines = [
    purseLine(symbol, money, unattended),
    "Everything here together may lose at most " + tidy(total) + " " + symbol + " (" + pct(share) + ")" + (already ? ", and " + tidy(already) + " of that can be lost already with what the wallet holds." : "."),
    "In one market it is " + tidy(limits.maxPerMarket * limits.bankroll) + " (" + pct(limits.maxPerMarket) + "), and " + tidy(limits.maxPerRoot * limits.bankroll) + " (" + pct(limits.maxPerRoot) + ") under one root market with everything that hangs on it.",
    rulesLine(limits),
  ];
  return { money, limits, listed: onList.map((r) => r.others), risks, roots, already, total, lines, lacks: unpriced(money, symbol) };
}
/** Why there is nothing to plan with; undefined when there is. */
export const nothingToSpend = ({ money }: Pick<Pot, "money">, symbol: string): string | undefined =>
  money.bankroll > 0 ? undefined : money.cash === undefined ? "Say with how much " + symbol + " the agent works: --bankroll 20." : "The wallet has no " + symbol + " to trade with.";

export interface ManyTrades extends Together {
  /** its place in the list that was given */
  at: (wish: Wish) => number;
  /** the line about the plan, and each trade with its commands; empty without a trade */
  lines: string[];
}
/** The trades that bring the most over all of these markets, within what the pot allows. `most`: so many at once. */
export async function tradesIn(client: PublicClient, open: readonly Planned[], pot: Pot, { args, account, unattended, brief }: Frame, most: number): Promise<ManyTrades> {
  const { money, limits, listed, risks, roots, already, total } = pot, { symbol } = open[0].s.root;
  const wishes = open.map(({ s, numbers, e, name }, i): Wish => ({ s, numbers, sides: e.sides, useHeld: args["use-held"] === true, atRisk: risks[i], name, root: roots[i] })), at = (wish: Wish) => wishes.indexOf(wish);
  const plan = await planTogether(client, wishes, { money, limits, most, total: Math.max(0, total - already), leaveOut: asksTooOften(unattended) }), { taken, needs, atWorst, gainUsd } = plan;
  if (!taken.length) return { ...plan, at, lines: [] };
  const risk = taken.reduce((a, { v }) => a + v.risk, 0), worse = atWorst > 1.02 * risk ? ", or " + tidy(atWorst) + " if the outcomes above that they are paid with get as much as they can" : "";
  const lines = ["PLAN     " + (taken.length === 1 ? "one trade" : taken.length + " trades, to be made in this order") + ", expected to gain $" + tidy(gainUsd) + " after gas. " + (taken.length === 1 ? "It takes" : "Together they take") + " at most " + tidy(needs) + " " + symbol + " out of the wallet and can lose " + tidy(worse ? risk : atWorst) + worse + "."];
  taken.forEach((turn, n) => {
    const i = at(turn.wish);
    lines.push("", ...tradeLines(turn, n + 1, { numbers: open[i].numbers, limits: sameLimits(args, money.bankroll), usd: money.limitUsd!, account, args, where: turn.wish.name, brief }));
  });
  // a trade knows the other markets that took from the same complete sets by the bot's list, and only by that
  const later = taken.filter((turn) => turn.later).map((turn) => at(turn.wish)), traded = new Set(taken.map((turn) => at(turn.wish)));
  const unknown = open.filter((o, k) => traded.has(k) && later.some((i) => i !== k && roots[i] === roots[k] && !listed[i].some((a) => isAddressEqual(a, o.s.market))));
  if (unknown.length) lines.push("", "NOTE     " + (unknown.length > 3 ? "These markets" : list(unknown.map((o) => o.name))) + (unknown.length > 1 ? " are" : " is") + " not on the bot's list, and a trade looks only there for other markets that took a part of the same complete sets. So a later trade may make sets of its own, and then more leaves the wallet than is said here, or it is refused, because what went into the others looks lost. A person puts markets on that list: npm start");
  return { ...plan, at, lines };
}
