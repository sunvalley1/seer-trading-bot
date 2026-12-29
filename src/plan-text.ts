/** What `plan` and `fleet` print about the numbers and the trades they found, line by line, with the commands that make them. */
import type { PublicClient } from "viem";
import type { Args } from "./args.js";
import { setLines } from "./depth.js";
import { outcomeName } from "./describe.js";
import { addsTo, sizeText, type Looked } from "./entry.js";
import { betTitle, moneyLines, payLines, say, verdictLines } from "./entry-text.js";
import { sameNumbers, takenAs, type Side, type Typed } from "./estimate.js";
import { chancesFromPrices } from "./multi-select.js";
import { forAccount, planned } from "./next-command.js";
import { noPrice } from "./pools.js";
import { edgeFloor } from "./sizing.js";
import type { MarketSnapshot } from "./snapshot.js";
import type { Turn } from "./together.js";
import { allBets, outcomeWorth, tidy, worthOf } from "./view.js";
import { count } from "./words.js";

const more = "         ";
/** Cells as wide as the widest below each other, numbers to the right. `left`: the columns of words. */
export function table(rows: readonly (readonly string[])[], left: readonly number[], before = ""): string[] {
  const wide = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  return rows.map((r) => before + r.map((c, k) => (left.includes(k) ? c.padEnd(wide[k]) : c.padStart(wide[k]))).join("  ").trimEnd());
}

/** What was typed next to what the pools say, so that a misunderstanding shows before anything is bought. */
export function numberLines(s: MarketSnapshot, side: Side, numbers: Typed, several: boolean): string[] {
  const { board, view } = side, winners = s.type === "multi-select", chances = side.ticks && !board.wholePath ? chancesFromPrices(board.prices, side.ticks) : undefined, show = (x: number | undefined) => (x === undefined ? "" : tidy(x));
  const rows = [["#", "outcome", "price", ...(winners && !board.wholePath ? ["chance behind it"] : []), "yours", winners ? "expected to pay" : "both together"]];
  s.outcomes.forEach((_, i) => {
    if (side.typed[i] === undefined && s.outcomes.length > 12) return;
    rows.push([String(i), outcomeName(s, i, 50), show(board.prices[i]) || noPrice(board.pools[i]), ...(winners && !board.wholePath ? [show(chances?.[i])] : []), show(side.typed[i]), show(outcomeWorth(view, i))]);
  });
  return [
    "NUMBERS  Yours were taken for " + takenAs(s, side, numbers) + ". They count " + tidy(100 * view.weight) + "%, the pools' prices the rest." + (several ? " Against " + (board.wholePath ? s.root.symbol + " itself:" : "the token of the outcome above:") : ""),
    ...table(rows, [1], "  "),
    ...(winners && !board.wholePath && !chances ? ['  The prices of this market do not say how likely each outcome is, because nothing shows the price of "none of these". Give a chance for every outcome you have a view on.'] : []),
  ];
}

/** What a complete set brings now, where a bet looks good only because the prices do not add up to 1: the note about such numbers, or the reason why the bet is not taken, points to that. */
export async function instead(client: PublicClient, s: MarketSnapshot, { board, view, setIsBetter }: Side): Promise<string[]> {
  const looksGood = setIsBetter || allBets(view.prices, view).some((bet) => {
    const w = worthOf(view, bet);
    return w?.setIsBetter && w.own - w.atPrices > edgeFloor(w.atPrices);
  });
  return looksGood ? setLines(client, s, board) : [];
}

/** How near a bet that was not taken came to a trade: what it would have gained at its best size, and where none was tried what it is worth more than it costs. */
export function nearness(l: Looked): [gain: number, edge: number] {
  const w = worthOf(l.side.view, l.bet);
  return [Math.max(-1e9, ...l.sizes.map((v) => v.gainUsd).filter(Number.isFinite)), w ? (w.expected - w.atPrices) * (l.side.unit.now ?? 1) : -1];
}
/** For a list with the nearest one first. */
export const nearer = (a: readonly [number, number], b: readonly [number, number]): number => b[0] - a[0] || b[1] - a[1];

type Left = { l: Looked; why: string };
/** Whether the numbers alone would make a trade of it: it is worth enough more than it costs at the pools' prices. */
const pays = (l: Looked): boolean => { const w = worthOf(l.side.view, l.bet); return !!w && w.expected - w.atPrices >= edgeFloor(w.atPrices); }; // prettier-ignore
/**
 * The last sentence of a plan without a trade; `none` is the one about the numbers. Where they do make a bet worth it, what stands in its way is
 * the reason: an empty wallet for instance, or a limit that is used up.
 */
export function whyNoTrade(left: readonly Left[], none: string): string {
  const about = left.filter((x) => aboutIt(x.l)), good = about.filter((x) => pays(x.l)), whys = [...new Set((good.length ? good : about).map((x) => x.why))];
  return left.length === 1 ? left[0].why : whys.length === 1 ? whys[0] : none;
}
/** Why bets that the numbers speak about are not in the plan, the nearest one first; the others are only counted. */
export function leftLines(left: readonly Left[]): string[] {
  const about = left.filter((x) => aboutIt(x.l)).map((x) => ({ ...x, near: nearness(x.l) })).sort((a, b) => nearer(a.near, b.near)), shown = about.slice(0, 10), rest = about.length - shown.length, without = left.length - about.length;
  if (!shown.length) return [];
  return ["NOT TAKEN", ...shown.map(({ l, why }) => "  " + l.id + ": " + why), ...(rest ? ["  and " + count(rest, "more bet") + " that your numbers speak about"] : []), ...(without ? ["  and " + count(without, "bet") + " that your numbers say nothing about"] : [])];
}
/** Whether a number was given for something that this bet trades. */
export const aboutIt = (l: Looked): boolean => l.side.view.own.some((x, i) => x !== undefined && (l.bet.outcome === i || l.bet.sells.includes(i)));

export interface Printed {
  /** as the numbers have to be typed again */
  numbers: Typed;
  /** the options for the limits, see sameLimits() */
  limits: string;
  /** dollars for one of the root's money, on the high side */
  usd: number;
  account?: string;
  args: Args;
  /** where several markets are planned: which one it is in */
  where?: string;
  /** without the sizes that were tried */
  brief?: boolean;
}
/** One trade: what it is, what it pays, costs and can lose, what else was tried, and the commands. */
export function tradeLines({ wish: { s }, l, v, t, all, free, adds, later }: Turn, n: number, o: Printed): string[] {
  const { side, bet } = l, { args } = o, there = s.wallet ? addsTo(s, bet, s.wallet.held) : [];
  const headed = (head: string, lines: string[]) => lines.map((x, i) => (i ? "" : head).padEnd(9) + x);
  const line = [s.market, "--chain " + s.chainId, "--outcome " + bet.outcome, "--route " + bet.route, "--size " + sizeText(v.size, s.root.decimals), sameNumbers(s, o.numbers, side), o.limits,
    ...(args.usd === undefined ? [] : ["--usd " + String(args.usd)]), ...(args["use-held"] ? ["--use-held"] : []), ...(there.length || adds ? ["--allow-add"] : []), ...(typeof args.agent === "string" ? ["--agent " + args.agent] : [])].join(" "); // prettier-ignore
  const sizes = [...l.sizes].sort((a, b) => a.size - b.size).map((x) => [tidy(x.size), tidy(x.net), tidy(x.average), "$" + tidy(x.gainUsd), tidy(x.risk), x.size === v.size ? "<- this one" : x.ok ? "ok" : "no"]);
  return [
    n + ". " + betTitle(s, side.board, bet) + (o.where ? ", in " + o.where : ""),
    ...headed("PAYS", payLines(s, side.board, bet)),
    ...verdictLines(s, side, bet, v, worthOf(side.view, bet)!, o.usd),
    ...headed("MONEY", moneyLines(s, side.board, bet, t, o.usd, all, free, later)),
    ...(there.length || adds ? [more + (there.length ? "The wallet holds " + there.map((x) => say(x.amount, s.root.decimals) + " tokens of outcome " + x.slot).join(", ") + " already." : "A trade above gets some of the same.") + " This adds to that, so --allow-add stands in the commands below."] : []),
    "SIZES    " + v.why,
    ...(o.brief ? [] : table([["size", "costs", "each", "gains", "can lose", ""], ...sizes], [5], more)),
    "QUEUE    npm run queue -- add " + line + planned() + ' --note "<why, in one plain sentence>"',
    "TRY      npm run trade -- " + line + planned() + forAccount(o.account) + " --dry-run",
  ];
}
