/**
 * Trades in one market or in several, under one bankroll: `plan` asks for one market, `fleet` for all that hang on one event.
 *
 * Every bet of every market is looked at with real quotes. Then those are taken that bring the most together, within what the wallet has
 * and the limits allow, with every complete set above them counted once. They are taken one after the other: a trade that finds the sets
 * of an earlier one in the wallet has most of its gas saved, and can be worth it although it would not be by itself. A later one is judged
 * as `trade` will judge it when its turn comes: with the wallet and with the prices of the pools as those before it leave them.
 */
import { formatUnits, type PublicClient } from "viem";
import { meansOf, type Allowance } from "./allowance.js";
import { addsTo, freeOf, leftOf, look, poolsOf, takes, type Asks, type Left, type Looked, type Takes, type Work } from "./entry.js";
import { estimate, ownPays, type Side, type Typed } from "./estimate.js";
import { MOST_CONFIRMATIONS } from "./exits.js";
import type { Exposure } from "./exposure.js";
import type { Held } from "./path.js";
import { choose, lostTogether, sharedMint, type Choice, type SizingLimits, type Verdict } from "./sizing.js";
import { asItWillBe, type MarketSnapshot } from "./snapshot.js";

/** A market to look for trades in. All of them are paid with the same money. */
export interface Wish {
  s: MarketSnapshot;
  /** the numbers as they were typed, and what estimate() made of them */
  numbers: Typed;
  sides: readonly Side[];
  /** a trade may also use what is a bet of its own in the wallet, see freeOf() */
  useHeld?: boolean;
  /** what can be lost already; from exposures() where nobody has said which wallet it is */
  atRisk: Exposure;
  /** what the market is called in a sentence, where there are several */
  name?: string;
  /** what counts as one bet with it, where that is more than what hangs on its root market */
  root?: string;
}
/** A trade of several that are made one after the other. */
export interface Turn {
  wish: Wish;
  l: Looked;
  v: Verdict;
  /** What it takes when its turn comes. The first trade that needs a complete set above its market makes it, and those after it use the rest. */
  t: Takes;
  /** what the wallet holds by then, and freeOf() it */
  all: Held;
  free: Held;
  /** one before it leaves some of the same in the wallet, so this one adds to that */
  adds: boolean;
  /** it takes another amount of new money than it would by itself */
  later: boolean;
}
export interface Together {
  /** in the order in which they have to be made */
  taken: Turn[];
  left: Array<{ wish: Wish; l: Looked; why: string }>;
  /** what they take out of the wallet all together at the most, in the root's money */
  needs: number;
  /** What they can lose all together, in the root's money, see lostTogether(): never more than what is put in, however many of them share a mint. */
  atWorst: number;
  /** dollars, after gas */
  gainUsd: number;
}

/**
 * Why a person would be asked too often for a trade; for `leaveOut`. Whether the wallet can put several transactions into one is only
 * known once it is connected. A bot that signs by itself asks nobody.
 */
export const asksTooOften = (unattended: boolean) => ({ transactions }: Pick<Work, "transactions">): string | undefined =>
  !unattended && transactions > MOST_CONFIRMATIONS ? "It would ask for up to " + transactions + " confirmations in the wallet, and " + MOST_CONFIRMATIONS + " is the most for one trade." : undefined;

/** What a trade in this market may use of the wallet now. */
const heldNow = ({ s, useHeld, atRisk }: Wish): Held => ((all) => (useHeld ? all : freeOf(s.path, all, atRisk.below)))(s.wallet?.held ?? (() => 0n));

/** Makes a market as it will be out of one as it is, see asItWillBe(). The same market comes out of the same one, so that nobody takes it for another. */
export type Then = (s: MarketSnapshot) => MarketSnapshot;
/** The markets, and what is there of a token beyond what is there now, once trades are made that leave this behind, in their order. */
export function thenOf(leaves: readonly Left[], asks: readonly Asks[]): { then: Then; more: Held } {
  const came = new Map<string, bigint>(), price = new Map<string, number>(), seen = new Map<MarketSnapshot, MarketSnapshot>(), pair = (token: string, quote: string) => (token + " " + quote).toLowerCase();
  const more: Held = (token) => came.get(token.toLowerCase()) ?? 0n;
  for (const x of leaves) came.set(x.token.toLowerCase(), more(x.token) + x.amount);
  for (const x of asks) price.set(pair(x.token, x.quote), x.price);
  return { more, then: (s) => seen.get(s) ?? ((x) => (seen.set(s, x), x))(asItWillBe(s, more, (token, quote) => price.get(pair(token, quote)))) };
}
/**
 * What `trade` works out when the turn of a trade in this market comes: the same functions, with the market as it will be then. `all` is
 * the wallet by then, `free` the same without the bets in it, see freeOf(), and `held` what the trade may use. `no`: why the numbers mean nothing there.
 */
export function atTurn(wish: Pick<Wish, "s" | "numbers" | "sides" | "useHeld" | "atRisk">, then: Then): { s: MarketSnapshot; sides: readonly Side[]; no?: string; all: Held; free: Held; held: Held; atRisk: ReturnType<Exposure["with"]> } {
  const s = then(wish.s), all: Held = s.wallet?.held ?? (() => 0n);
  let { sides } = wish, no: string | undefined;
  // a trade that comes without numbers has no sides
  if (s.boards !== wish.s.boards && sides.length)
    try {
      ({ sides } = estimate(s, wish.numbers));
    } catch (e) {
      (sides = []), (no = (e as Error).message);
    }
  const atRisk = wish.atRisk.with(then, ownPays(sides)), free = freeOf(s.path, all, atRisk.below);
  return { s, sides, no, all, free, held: wish.useHeld ? all : free, atRisk };
}

/**
 * The trades in their order, each with the wallet as those before it leave it, and how the markets are after all of them: what has come into the wallet, and which prices the pools ask that they used. Looked at alone, every one of them would make the same sets above its market with money of its own.
 * `sales`: with the tokens of an outcome above that their sales bring in. How many that are is only known once they are made, so nobody is told to count on them.
 */
function inTurn(trades: ReadonlyArray<Pick<Turn, "wish" | "l" | "v">>, sales: boolean): { turns: Turn[]; then: Then } {
  const leaves: Left[] = [], asks: Asks[] = [], part = (x: bigint, by: number) => (x * BigInt(Math.round(1e9 * by))) / 1_000_000_000n;
  const turns = trades.map(({ wish, l, v }) => {
    const { s } = wish, { more, then } = thenOf(leaves, asks), { all, free, held } = atTurn(wish, then), adds = addsTo(s, l.bet, more).length > 0, { size } = l.took.get(v.size)!, { board } = l.side;
    const t = takes(s, board, l.bet, size, held), later = t.newMoney !== takes(s, board, l.bet, size, heldNow(wish)).newMoney;
    // `net` is what the sets cost less what the sales bring back
    const left = leftOf({ s, board, bet: l.bet, t, tokens: part(t.size, v.tokens / v.size), sold: sales ? part(t.size, 1 - v.net / v.size) : 0n, prices: l.after(v.size) });
    leaves.push(...left.leaves), asks.push(...left.asks);
    return { wish, l, v, t, all, free, adds, later };
  });
  return { turns, then: thenOf(leaves, asks).then };
}

/** So many markets are asked about at the same time: every one takes hundreds of quotes from public endpoints. */
const AT_ONCE = 4;

export async function planTogether(client: PublicClient, wishes: readonly Wish[], o: { money: Allowance; limits: SizingLimits; most?: number; total?: number; leaveOut?: (work: Work) => string | undefined }): Promise<Together> {
  const called = (wish: Wish, l: Looked): Looked => ({ ...l, id: (wish.name ? "in " + wish.name + ", " : "") + l.id, root: wish.root ?? l.root }), looked: Array<{ wish: Wish; l: Looked }> = [];
  for (let i = 0; i < wishes.length; i += AT_ONCE)
    looked.push(...(await Promise.all(wishes.slice(i, i + AT_ONCE).map(async (wish) => (await look(client, wish.s, wish.sides, o.limits, meansOf(o.money, wish.s, heldNow(wish), wish.atRisk), { leaveOut: o.leaveOut })).map((l) => ({ wish, l: called(wish, l) }))))).flat());
  const { symbol, decimals } = wishes[0].s.root, risk = new Map(looked.map(({ wish, l }) => [l.root, wish.atRisk.root]));
  // a token of a level above is free or a bet of its own as seen from the market that is made from it
  const free = new Map(wishes.flatMap((w) => w.s.above.map(({ market, slot }, i) => [market + " " + slot, Number(formatUnits(heldNow(w)(w.s.path.levels[i].tokens[slot]), decimals))])));

  type Trade = Pick<Turn, "wish" | "l" | "v">;
  // A market above comes before those that hang on it, whose sets leave tokens of its outcomes in the wallet. Of those on the same level the
  // one that needs most goes first: the sets that it makes are enough for the others. In one market the bets have to fit into what each may
  // lose with those before it, so the one that may lose least goes first.
  type By = (v: Verdict) => number;
  const first = (trades: readonly Trade[], by: By): Trade | undefined => {
    const place = ({ wish, v }: Trade) => [wish.s.path.levels.length, wish.s.above.length ? -Math.max(...trades.filter((x) => x.wish === wish).map((x) => by(x.v))) : 0, wishes.indexOf(wish), v.mayLose];
    return [...trades].sort((a, b) => ((p, q) => p.map((x, i) => x - q[i]).find((d) => d) ?? 0)(place(a), place(b)))[0];
  };
  // What is left to choose from once those are made. `trade` judges every one alone, and by then what those before it have bought can be lost already, at the price to which they have pushed it: a size that would be refused is none.
  // What they sold for tokens of an outcome above is there by then too, so it is not lost. With those a trade spends less new money or none, and then other rules say whether its gas is worth it: so it has to be worth it with them and without.
  const after = ({ wish, l: was }: (typeof looked)[number], turns: ReadonlyArray<ReturnType<typeof atTurn>>): (typeof looked)[number] => {
    const l = called(wish, was.again({ held: turns[0].held, atRisk: wish.atRisk })), { wholePath, prices } = was.side.board, { atRisk } = turns[1];
    // its quotes are from a pool that one of them has used, so choose() leaves it out
    if (turns[0].sides.some((x) => x.board.wholePath === wholePath && poolsOf(was.bet).some((slot) => x.board.prices[slot] !== prices[slot]))) return { wish, l };
    const [alone, withSales] = turns.map(({ s, sides, held, no }) => {
      const side = sides.find((x) => x.board.wholePath === wholePath);
      return side ? was.again({ held, atRisk }, { s, side }).sizes.map((v) => (v.ok ? undefined : v.why)) : l.sizes.map(() => no);
    });
    const judged = (v: Verdict, i: number): Verdict => {
      const no = v.ok ? alone[i] ?? withSales[i] : v.why, fine = v.ok || was.sizes[i].ok || was.sizes[i].crowdedOut; // before anything was made above it
      return no && fine ? { ...v, ok: false, crowdedOut: true, why: "After the trades above: " + no } : v;
    };
    return { wish, l: { ...l, sizes: l.sizes.map(judged) } };
  };
  /** All of them one after the other. `hoped`: what they would gain if none of them stood in the way of another. */
  const inOrder = (by: By): { now: typeof looked; choice: Choice; ways: Array<ReturnType<typeof inTurn>>; hoped: number } => {
    const done: Trade[] = [];
    let now = looked, ways = [false, true].map((sales) => inTurn(done, sales)), hoped: number | undefined;
    for (;;) {
      const choice = choose(now.map((x) => x.l), { limits: o.limits, cash: o.money.all, held: (market, slot) => free.get(market + " " + slot) ?? 0, atRisk: (root) => risk.get(root) ?? 0, symbol, most: o.most, total: o.total, fixed: done.map(({ l, v }) => ({ id: l.id, verdict: v })) });
      hoped ??= choice.gainUsd;
      const next = first(choice.taken.slice(done.length).map(({ id, verdict: v }) => ({ ...now.find((x) => x.l.id === id)!, v })), by);
      if (!next) return { now, choice, ways, hoped };
      done.push(next);
      ways = [false, true].map((sales) => inTurn(done, sales));
      const then = new Map(wishes.map((w) => [w, ways.map((way) => atTurn(w, way.then))]));
      now = now.map((x) => (done.some((d) => d.l === x.l) ? x : after(x, then.get(x.wish)!)));
    }
  };
  // What one market leaves of the sets is worth little to the next: a trade that is large enough with new money can gain too little with those, see
  // tooLittleForGas(). Where a gain is lost that way the trade that gains most is made first, and then the smallest, after which every other one still makes some of its sets.
  let best: ReturnType<typeof inOrder> | undefined;
  for (const by of [(v: Verdict) => v.size, (v: Verdict) => v.gainUsd, (v: Verdict) => -v.size]) {
    const one = inOrder(by);
    if (!best || one.choice.gainUsd > best.choice.gainUsd + 1e-9) best = one;
    if (best.choice.gainUsd >= one.hoped - 1e-9) break;
  }
  const { now, choice, ways } = best!;
  const by = new Map(now.map((x) => [x.l.id, x])), putIn = choice.taken.map(({ id, verdict }) => ({ above: by.get(id)!.l.above ?? [], amount: verdict.size, lose: verdict.atWorst }));
  return {
    // nobody can say before a sale how much of a later trade it pays for, so each trade comes with the way that takes more
    taken: ways[0].turns.map((turn, i) => (ways[1].turns[i].t.newMoney > turn.t.newMoney ? ways[1].turns[i] : turn)),
    left: choice.left.map(({ id, why }) => ({ ...by.get(id)!, why })),
    needs: choice.needs,
    // tokens that are there already count with what they would cost, so that using them up is a loss as well
    atWorst: Math.min(lostTogether(putIn), sharedMint(putIn).cost + putIn.reduce((a, x) => a + (x.above.length ? 0 : x.amount), 0)),
    gainUsd: choice.gainUsd,
  };
}
