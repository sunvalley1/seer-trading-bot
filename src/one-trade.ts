/**
 * One trade as somebody typed it, held against its market as it is now: which pools and which bet are meant, what it takes out of the
 * wallet, and whether it is worth it. `trade` makes it at once. Whoever keeps it for later asks keptTrade() when it comes in, before a
 * person is asked about it and before it is sent. Both look at it with weigh(), so a trade that is queued is one that would be made, and
 * a limit, a question and the record are all about the money that really leaves.
 */
import { formatUnits, isAddressEqual, parseUnits, type Address, type PublicClient } from "viem";
import { allowanceOf, meansOf, meansTyped, unpriced, type Allowance } from "./allowance.js";
import type { Args } from "./args.js";
import { readBook } from "./book.js";
import { signerMode } from "./clients.js";
import { outcomeName } from "./describe.js";
import { addsTo, again, fillOf, leftOf, ownWorth, pricesAfter, putsIn, sizeText, takes, tooManySales, tradeFor, type Asks, type Left, type Takes } from "./entry.js";
import { betTitle, costLine, moneyLines, payLines, say as amountOf, verdictLines } from "./entry-text.js";
import { amountArg, estimate, limitsFrom, madeFrom, numbersMissing, outcomeArg, ownPays, poolsMeant, saysSomething, takenAs, typedIn, type Side } from "./estimate.js";
import { Stop } from "./exits.js";
import { atRiskEach, exposures, relatedTo } from "./exposure.js";
import { PROPOSAL } from "./futarchy-bet.js";
import type { ResolvedMarket } from "./market-ref.js";
import { goOn } from "./next-command.js";
import { DUST, type Held } from "./path.js";
import { WHY } from "./pools.js";
import { refused } from "./send-trade.js";
import { botMode } from "./settings.js";
import { costOf, dust, judge, type Cost, type Fill, type SizingLimits, type Trade } from "./sizing.js";
import { readMarketSnapshot, whyNoNew, type Board, type MarketSnapshot } from "./snapshot.js";
import { atTurn, thenOf, type Then } from "./together.js";
import { quoteBets, type Quoted } from "./trade.js";
import { betOf, tidy, worthOf, type Bet, type Route } from "./view.js";
import { list } from "./words.js";

/** What was typed is read here: a mistake in it ends the command with a sentence that shows the right form. */
export function typed<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw new Stop((e as Error).message + "\nNothing was sent.", 2);
  }
}
/** What can be said about the words of a trade before anything is asked. */
export function checkWords(args: Args, unattended: boolean): void {
  typed(() => (amountArg(args, "size", "10"), meansTyped(args, unattended), limitsFrom(args, 1, unattended)));
  const lone = numbersMissing(typedIn(args));
  if (lone) throw new Stop(lone + "\nNothing was sent.", 2);
}
/** The size as it was typed, or without its exponent, and in the base units of what it is counted in. */
export function sizeMeant(args: Args, { symbol, decimals }: { symbol: string; decimals: number }): { plain: string; size: bigint } {
  const x = typed(() => amountArg(args, "size", "10")), plain = typeof args.size === "string" && !/e/i.test(args.size) ? args.size : sizeText(x!, decimals), size = parseUnits(plain, decimals);
  if (size <= 0n) throw refused("--size " + args.size + " is less than the smallest part that " + symbol + " has.", "");
  return { plain, size };
}

/** One trade as it was typed, in the market as it is now. */
export interface Meant {
  s: MarketSnapshot;
  board: Board;
  bet: Bet;
  /** only when numbers came with it */
  side?: Side;
  notes: string[];
  /** the market as it is now, where `s` is what the trades before this one will have made of it, see Later */
  now?: MarketSnapshot;
}
/** Throws a Stop with the reason when nobody may trade here now, or when what was typed does not fit the market. */
export function meant(s: MarketSnapshot, args: Args, unattended: boolean): Meant {
  const no = whyNoNew(s, unattended), foreign = [...PROPOSAL.lists, ...PROPOSAL.values].find((name) => args[name] !== undefined);
  if (foreign) throw new Stop("--" + foreign + " is for futarchy proposals, and this market is none: leave it out.\nNothing was sent.", 2);
  if (no) throw refused(no, "");
  if (args.route === "buy" || args.route === "sell") throw new Stop("--route " + args.route + " is for futarchy proposals. This market takes --route direct, split or fade.\nNothing was sent.", 2);
  const numbers = typedIn(args), outcome = typed(() => outcomeArg(String(args.outcome), s.outcomes)), route = args.route as Route;
  const e = saysSomething(numbers) ? typed(() => estimate(s, numbers)) : undefined, boards = e ? e.sides.map((x) => x.board) : typed(() => poolsMeant(s, numbers.pools));
  if (boards.length > 1) throw new Stop("This market has pools against " + madeFrom(s) + " and pools against " + s.root.symbol + " itself, and a size means something else in each: say which ones, --pools parent or --pools root.\nNothing was sent.", 2);
  const [board] = boards, bet = betOf(route, outcome, board.prices), it = outcomeName(s, outcome) + " (outcome " + outcome + ")";
  if (!bet) throw refused(route === "split" ? "No other outcome has a pool to be sold into, so there is no reason to make complete sets." : it + " has no pool with money at its price, so it cannot be " + (route === "fade" ? "sold." : "bought there. With --route split you get it by selling the others."), "");
  const many = tooManySales(bet);
  if (many) throw refused(many, "Take --route direct to buy this outcome, or --route fade to bet against one.");
  return { s, board, bet, side: e?.sides[0], notes: e?.notes ?? [] };
}

/** What the trades before one of a plan leave behind, while they still wait themselves: the wallet and the prices by which `trade` will judge it when its turn comes. */
export interface Later {
  /** Makes a market as it will be by then. `sales`: with what their sales bring in, which nobody can count on before they are made. */
  then: Then;
  sales: Then;
  /** so much more of a token is there by then, or less, without their sales */
  more: Held;
  /** the markets they are in, each with the one at the top of its path */
  markets: ReadonlyArray<{ market: Address; root: Address }>;
}
/** How somebody looks at a trade. */
export interface Weighing {
  /** gets what a person reads about it, line by line */
  say?: (line: string) => void;
  /** It is kept for later. Whether the money is there is a question for then, too. */
  later?: Later;
  /** see putsIn(): how old the plan can be that it comes from. Without a word about it hours. */
  moved?: number;
  /** a person makes it now and may make it as small as he likes */
  anySize?: boolean;
  /** What was read already for other trades, while nothing was sent: whoever looks at many of them gives the same map to all. */
  seen?: Map<string, Promise<unknown>>;
}
/** Reads something once for all trades that are looked at together. What could not be read is asked again. */
export function once<T>(seen: Weighing["seen"], what: string, read: () => Promise<T>): Promise<T> {
  if (!seen) return read();
  const now = (seen.get(what) as Promise<T> | undefined) ?? read();
  seen.set(what, now);
  now.catch(() => seen.delete(what));
  return now;
}
/** Marks a reason that is over as soon as the wallet gets more money. */
export const short = (e: Stop): Stop => Object.assign(e, { short: true });
export const isShort = (e: unknown): boolean => (e as { short?: unknown }).short === true;
/** The tokens that a trade uses up can have lost half of their worth since it was planned, in a pool of a few dollars. */
export const HOURS_OLD = 2;
export const MINUTES_OLD = 1.1;

export interface Taking {
  /** the size as it was typed */
  plain: string;
  /** the wallet when its turn comes; the same without the bets in it, see freeOf(); and what of it this trade may use, which is all of it with --use-held */
  all: Held;
  free: Held;
  held: Held;
  t: Takes;
  /** The same with what the sales of those before it bring in, and what can be lost here by then: that only for a trade that is judged, and for a market below another one. */
  sales: Promise<{ t: Takes; atRisk?: { market: number; root: number } }>;
}
const readOnce = (client: PublicClient, chainId: MarketSnapshot["chainId"], market: Address, account: Address | undefined, seen: Weighing["seen"]): Promise<MarketSnapshot> =>
  once(seen, "market " + chainId + " " + market + " " + account, () => readMarketSnapshot(client, chainId, market, account ? { account } : {}));
/** What it takes out of the wallet of the snapshot. Without one nothing is there, and all of it is new money. */
async function taking(client: PublicClient, { s, board, bet, side, now = s }: Meant, args: Args, { later, seen }: Weighing): Promise<Taking> {
  const { chainId } = s, account = now.wallet?.account, all: Held = s.wallet?.held ?? (() => 0n), { plain, size } = sizeMeant(args, s.root), take = (held: Held) => takes(s, board, bet, size, held);
  if (!side && !s.above.length) return { plain, all, free: all, held: all, t: take(all), sales: Promise.resolve({ t: take(later?.sales(now).wallet?.held ?? all) }) };
  // In a market that a trade before this one is in the wallet holds nothing yet, so nobody else would look at it.
  const before = (later?.markets ?? []).filter((x) => isAddressEqual(x.root, s.path.levels[0].market) && !isAddressEqual(x.market, s.market)).map((x) => readOnce(client, chainId, x.market, account, seen));
  const book: typeof readBook = (c, chain, who, markets) => once(seen, "book " + [chain, who, ...markets.map((m) => m.toLowerCase()).sort()].join(" "), () => readBook(c, chain, who, markets));
  const turns = Promise.all(before).then(async (others) => {
    const words = [{ s: now, pays: side && ownPays([side]) }, ...others.map((o) => ({ s: o, pays: undefined }))], list = words.map((w) => w.s), related = list.map((x) => relatedTo(chainId, x.market));
    const [atRisk] = account ? await atRiskEach(client, list, account, related, words.map((w) => w.pays), book) : exposures([], words, related), wish = { s: now, numbers: typedIn(args), sides: side ? [side] : [], useHeld: !!args["use-held"], atRisk };
    const first = atTurn(wish, later?.then ?? thenOf([], []).then);
    return { first, sales: later ? atTurn(wish, later.sales) : first };
  });
  const sales = turns.then((x) => ({ t: take(x.sales.held), atRisk: x.sales.atRisk }));
  sales.catch(() => {}); // whoever waits for it hears of it; a trade that is refused before that has waited for nothing
  // what lies in the markets around it says which tokens above are left of a set, so there it has to be known first
  const { free, held } = s.above.length ? (await turns).first : { free: all, held: all };
  return { plain, all, free, held, t: take(held), sales };
}

export interface Weighed extends Taking {
  money: Allowance;
  limits: SizingLimits;
  q: Quoted;
  fill: Fill;
  cost: Cost;
  /** what judge() counts with; only when numbers came with it */
  trade?: Trade;
}
/**
 * All that can be said about a trade before its transactions are tried: what it costs and takes, and by the numbers that came with it whether
 * it is worth it, with the functions of `plan` and at the prices of now. Ends in a Stop with the reason when it is not to be made.
 */
export async function weigh(client: PublicClient, m: Meant, args: Args, unattended: boolean, o: Weighing = {}): Promise<Weighed> {
  const { s, board, bet, side, now = s } = m, { root, wallet } = s, say = o.say ?? (() => {}), amount = (x: bigint) => amountOf(x, root.decimals), has: Held = wallet?.held ?? (() => 0n);
  const what = await taking(client, m, args, o), { all, free, held, t } = what, lines = (head: string, all: readonly string[]) => all.forEach((l, i) => say((i ? "" : head).padEnd(9) + l));
  // The same command typed twice makes the trade twice, and the second time at a worse price, because the first one has moved the pool. It is
  // said before the pool is asked, which may have nothing left for it.
  const adds = wallet ? addsTo(s, bet, has) : [], tokens = s.path.levels[s.path.levels.length - 1].tokens, mine = tokens.map(has), sets = mine.reduce((a, x) => (x < a ? x : a)), of = (slot: number) => amount(mine[slot]) + " tokens of outcome " + slot;
  if (adds.length && !args["allow-add"]) {
    // after a trade that broke off between two sales no complete set is left, but what it did not sell is
    const unsold = bet.sells.filter((slot) => mine[slot] > DUST), soon = adds.some((x) => x.amount > (now.wallet?.held(tokens[x.slot]) ?? 0n)), unwind = "npm run unwind -- " + s.market + goOn(s.chainId, { mode: signerMode(args.signer as string | undefined), address: now.wallet?.account });
    throw refused("ALREADY " + (soon ? "QUEUED: with the trades before this one there will be " : "HOLDING ") + list(adds.slice(0, 5).map((x) => of(x.slot))) + (adds.length > 5 ? " and more" : "") + " in this market. This would add to that. " + (sets > DUST ? "Of every outcome " + amount(sets) + " are there, and together those are nothing but money: a trade that did not get to its end leaves them." : unsold.length ? "There are also " + list(unsold.map(of)) + ", which this trade sells: if it was this command that broke off, it is not done." : "If the command was only repeated, it is done already."),
      (sets > DUST ? "To make money of the complete sets again: " + unwind + " --merge-only --dry-run. " : unsold.length ? "To turn what is there into money again: " + unwind + " --dry-run. " : "") + "To add on purpose: --allow-add"); // prettier-ignore
  }

  const [money, { atRisk }, [q]] = await Promise.all([allowanceOf(client, s, args, unattended), what.sales, quoteBets(client, s.chainId, board, [{ bet, size: t.size }])]), puts = { own: side && ownWorth(side), moved: o.moved ?? HOURS_OLD };
  const limits = { ...again(limitsFrom(args, money.bankroll, unattended)), ...(o.anySize ? { minTradeUsd: 0 } : {}) }, fill = fillOf(s, board, q, t, puts), cost = costOf({ bet, prices: board.prices, fees: board.best.map((p) => p?.fee) }, fill);

  // ---- what holds for every trade
  const silent = q.legs.flatMap((l, k) => (l.fills ? [] : [outcomeName(s, bet.route === "direct" ? bet.outcome : bet.sells[k]) + ": " + WHY[l.why ?? "size"]]));
  if (silent.length) throw refused((bet.route === "direct" ? "The pool gives no quote for this size. " : "Not every outcome can be sold at this size. ") + silent.join("; ") + ".", "Try a smaller --size.");
  say("");
  say(costLine(s, board, bet, cost));
  const paidIn = s.above.length && !board.wholePath ? madeFrom(s) : root.symbol, pct = (x: number) => (100 * x).toFixed(1) + "%", cap = "over the " + tidy(100 * limits.maxSlippage) + "% cap (--max-slippage " + limits.maxSlippage + ").";
  if (cost.average >= 1) throw refused("this costs " + cost.average.toFixed(4) + " " + paidIn + " for each token, and none of them can ever pay more than 1. So it is a sure loss.", "");
  if (cost.slippage > limits.maxSlippage) throw refused("the fill is " + pct(cost.slippage) + " worse than spot, " + cap, "Try a smaller --size, or npm run plan for one that fits.");
  const worst = cost.sales.reduce((a, x, k) => (x > cost.sales[a] ? k : a), 0);
  if (cost.sales[worst] > limits.maxSlippage) throw refused("outcome " + bet.sells[worst] + " would be sold " + pct(cost.sales[worst]) + " under its price, " + cap, "Try a smaller --size, or npm run plan for one that fits.");

  lines("MONEY", moneyLines(s, board, bet, t, money.limitUsd, all, free, t.mint.uses.some((u) => u.amount > (now.wallet?.held(u.token) ?? 0n))));
  lines("NOTE", [...m.notes, ...money.notes]);
  // what the wallet has is shown in four digits: whoever types that as the size has to be told how much is missing
  const lacking = t.newMoney - has(root.address);
  if (wallet && !o.later && lacking > 0n) throw short(refused("This takes " + amount(t.newMoney) + " " + root.symbol + ", and the wallet is " + amount(lacking) + " short of that.", "Send it more, or take a smaller --size."));

  // ---- whether it is worth it, by the numbers that came with it
  const small = side || money.usd === undefined ? undefined : dust(putsIn(s, t, puts) * money.usd, limits.minTradeUsd);
  if (small) throw refused(small, "");
  if (!side) return { ...what, money, limits, q, fill, cost };
  const lacks = unpriced(money, root.symbol);
  if (lacks) throw refused(lacks.why, "");
  if (!(money.bankroll > 0)) throw refused("It is not known with how much " + root.symbol + " the agent works.", "Say it: --bankroll 20");
  const trade = tradeFor(s, side, bet, limits, meansOf(money, s, held, atRisk), t.size), verdict = trade && judge(trade, fill);
  if (!verdict) throw refused("At the pools' prices one token of this costs nothing, or as much as it can ever pay, so there is nothing to bet on.");
  say("NUMBERS  Yours were taken for " + takenAs(s, side, typedIn(args)) + ".");
  if (!verdict.ok) throw refused(verdict.why);
  verdictLines(s, side, bet, verdict, worthOf(side.view, bet)!, money.limitUsd!).slice(1).forEach((l) => say(l));
  return { ...what, money, limits, q, fill, cost, trade };
}

/**
 * What a trade leaves for the next ones of its plan, while it waits itself. `alone` is what the wallet has more after it, or less, and `sales`
 * the same where the sales of the trades before it and its own count, too; `asks` are the prices in the pools that it has used.
 */
export interface Behind {
  alone: Left[];
  sales: Left[];
  asks: Asks[];
}

/** A trade that is kept for later, as `trade` would make it now. */
export interface Kept {
  /** the market's name; and as `trade` says it: the trade in one line, what it pays, and which way the money takes */
  name: string;
  title: string;
  pays: string[];
  money: string[];
  /** the new money that leaves the wallet; and in dollars as the limits count it: 0 for none, undefined when nothing says what it is worth */
  amount: number;
  symbol: string;
  usd?: number;
  /** dollars for one of it, never too low, and who says so */
  one?: { usd: number; source: string };
  /** the prices of now in the pools that it trades in, by outcome; in a proposal money per asset, by answer */
  prices: Array<number | undefined>;
  /** the market at the top: trades below one of these share the complete sets that are made there */
  root: Address;
  leaves: Behind;
  /** where the market stands, in sentences for a person */
  state: string[];
  /** what a person reads about its cost, and by the numbers that came with it about its worth */
  lines: string[];
}
/** Where the market stands, in sentences for whoever has to say yes to a trade: that somebody has answered already, or that the answer is disputed. */
export const stateOf = ({ oracle, notes }: MarketSnapshot["state"]): string[] => [oracle, ...notes.map((n) => n.text).filter((t) => t !== oracle)].filter(Boolean);
export const inDollars = (amount: number, usd: number | undefined, source: string | undefined): Pick<Kept, "usd" | "one"> => ({ usd: amount ? (usd === undefined ? undefined : amount * usd) : 0, ...(usd === undefined || source === undefined ? {} : { one: { usd, source } }) });
/** The lines that come under one of these heads, each with its head. */
export function under(lines: readonly string[], ...heads: string[]): string[] {
  let on = false;
  return lines.filter((l) => l.trim() && (on = /^\S/.test(l) ? heads.includes(l.split(" ")[0]) : on));
}
/**
 * `args`: what `trade` gets, read by readCommand(): outcome, route, size and the options of reasonsIn(). Whose wallet it is has to be said,
 * or all of it counts as new money. Throws a Stop with the reason when `trade` would not make it now.
 */
export async function keptTrade(client: PublicClient, { chainId, address, kind }: Pick<ResolvedMarket, "chainId" | "address" | "kind">, args: Args, account?: Address, o: Omit<Weighing, "say" | "anySize"> = {}): Promise<Kept> {
  const lines: string[] = [], how = { ...o, say: (l: string) => void lines.push(l) }, unattended = botMode() === "budget";
  checkWords(args, unattended);
  if (kind === "futarchy") return (await import("./futarchy-exec.js")).keptCase(client, chainId, address, args, account, how, lines);
  const now = await readOnce(client, chainId, address, account, o.seen), s = o.later?.then(now) ?? now, m: Meant = { ...meant(s, args, unattended), now }, { board, bet } = m;
  const { t, sales, money, q } = await weigh(client, m, args, unattended, how), amount = Number(formatUnits(t.newMoney, s.root.decimals)), bought = q.legs.map((l) => l.amountOut);
  const left = { s, board, bet, tokens: bet.route === "direct" ? bought[0] : t.size, prices: pricesAfter(board, bet, q.legs) }, alone = leftOf({ ...left, t, sold: 0n }), withSales = leftOf({ ...left, t: (await sales).t, sold: bought.reduce((a, x) => a + x, 0n) });
  return { name: s.name, title: betTitle(s, m.board, m.bet), pays: payLines(s, m.board, m.bet), money: under(lines, "MONEY").map((l) => l.slice(9)), amount, symbol: s.root.symbol, ...inDollars(amount, money.limitUsd, money.source), prices: now.boards.find((b) => b.wholePath === board.wholePath)!.prices, root: s.path.levels[0].market, leaves: { alone: alone.leaves, sales: withSales.leaves, asks: alone.asks }, state: stateOf(s.state), lines };
}
