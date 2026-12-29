/**
 * What the wallet can lose already in a market and in everything that belongs to the same bet. The sizing takes it off its limits:
 * ten trades under one question are one bet, and so are the levels of one opportunity.
 *
 * In a contest a hundred markets are each made from another token, no pool prices those, and all of them together pay 1. Counted as a
 * whole one each, the first trade would use up the limit for all others. So whoever types numbers for such a market says what its own
 * token pays, and what is held in the others counts with the same measure, see `said` at atRiskEach().
 */
import { formatUnits, type Address, type PublicClient } from "viem";
import { readBook, type Position } from "./book.js";
import type { ChainId } from "./config.js";
import type { Level } from "./path.js";
import { scopeFor } from "./scope.js";
import { outlook, unitOf, type Holding, type LevelAbove } from "./sizing.js";
import type { MarketSnapshot } from "./snapshot.js";

const key = (a: Address) => a.toLowerCase();
/** Twins have the same tokens and are one market. A plan for a contest asks for this many thousand times. */
const ids = new WeakMap<object, string>();
const idOf = ({ tokens }: Pick<Level, "tokens">): string => {
  const id = ids.get(tokens) ?? tokens.map(key).sort().join();
  ids.set(tokens, id);
  return id;
};

interface Node {
  level: Level;
  tokens: number[];
  /** what one token of each slot is expected to pay, by the pools */
  pays: (number | undefined)[];
  /** its prices in the root's money, where nobody trades the token that the market is made from */
  straight?: readonly (number | undefined)[];
  /** what one of those tokens is worth then, see priceStraight() */
  worth?: number;
  below: Array<{ slot: number; node: Node }>;
}

export interface Related {
  /** the markets that the wallet may hold something of besides this one */
  others: readonly Address[];
  /** those that count as one bet with it, itself included; empty when there are none */
  together: readonly Address[];
}
/** What the bot's list knows about a market. */
export function relatedTo(chainId: ChainId, market: Address): Related {
  const all = scopeFor(chainId).filter((e) => e.kind === "market"), mine = all.find((e) => key(e.address) === key(market));
  return {
    others: all.filter((e) => e !== mine).map((e) => e.address),
    // every level asks about the same thing in a market of its own
    together: mine?.group?.id.startsWith("opportunity:") ? all.filter((e) => e.group?.id === mine.group!.id).map((e) => e.address) : [],
  };
}

export interface Exposure {
  /** what can be lost in the market itself, and under its whole root, in the root's money */
  market: number;
  root: number;
  /** How much of a token above the market can have gone into other markets: as many complete sets were made of it there, or so much was bought with it. For freeOf(). */
  below: (token: Address) => bigint;
  /**
   * The same as `trade` sees it when the turn of a later trade of a plan comes. `then` makes the market as it will be out of every
   * snapshot, see asItWillBe(); `pays` is what `said` is for atRiskEach(). It knows the markets that were asked about together with this
   * one, and those that hold something already.
   */
  with: (then: (s: MarketSnapshot) => MarketSnapshot, pays?: number) => Omit<Exposure, "with">;
}

/** For `Trade.atRisk`, in the root's money. Throws when the chain could not be asked: unknown is not nothing. `said`: see atRiskEach(). */
export const atRiskNow = async (client: PublicClient, s: MarketSnapshot, account: Address, related: Related = { others: [], together: [] }, said?: number, read = readBook): Promise<Exposure> => (await atRiskEach(client, [s], account, [related], [said], read))[0];
/**
 * The same for several markets of one chain, with one look at the wallet.
 *
 * `said`, for each of them: what one own token of it pays if its path comes true, as the sizing takes it (`Unit.ifTrue`), with what was
 * typed in it. Where no pool and no rule says that, what is held in the other markets under the same root counts with an equal part of
 * what all tokens there get together, or with more where these own tokens are said to get more than an equal part. Without a word about
 * it every token counts as if it could pay a whole one, which errs on the safe side.
 */
export async function atRiskEach(client: PublicClient, list: readonly MarketSnapshot[], account: Address, related: readonly Related[], said: ReadonlyArray<number | undefined> = [], read = readBook): Promise<Exposure[]> {
  if (!list.length) return [];
  const asked = new Map([...list.map((s) => s.market), ...related.flatMap((r) => r.others)].map((a) => [key(a), a])), { positions } = await read(client, list[0].chainId, account, [...asked.values()]);
  const words = list.map((s, i) => ({ s, pays: said[i] }));
  return exposures(positions, words, related);
}
/** The same from what is known of the wallet already: from nothing, where nobody has said which wallet it is. */
export function exposures(positions: ReadonlyArray<Pick<Position, "s" | "twins">>, words: ReadonlyArray<{ s: MarketSnapshot; pays?: number }>, related: readonly Related[]): Exposure[] {
  // something can be bought in each of these markets, also where nothing is held now
  const all = [...positions, ...words.map(({ s }) => ({ s, twins: [] }))];
  return words.map((w, i) => ({
    ...exposureOf(positions, w.s, related[i].together, words),
    with: (then, pays) => {
      const s = then(w.s);
      // a trade knows nobody's word but that about its own market
      return exposureOf(all.map((p) => ({ ...p, s: p.s === w.s ? s : then(p.s) })), s, related[i].together, [{ s, pays }]);
    },
  }));
}

/** What a token of the outcome gets once it has won: undefined where that depends on how the others do, and no price says it. */
const partOf = (type: Level["type"], pays: number | undefined) => unitOf([{ type: type as LevelAbove["type"], pays }]).ifTrue;
/** The same when all of them get the same. The last outcome is Invalid. */
const evenPart = (l: Pick<Level, "outcomes">) => 1 / (l.outcomes.length - 1);
/** How much more than an equal part the own token of a market is said to pay, where nothing else says what it pays; 1 when it is less. */
function moreThanEven(s: MarketSnapshot, pays: number | undefined): number | undefined {
  const parts = s.above.map((a) => partOf(a.type, a.pays));
  if (pays === undefined || !parts.includes(undefined)) return undefined;
  return Math.max(1, pays / parts.reduce<number>((a, x, i) => a * (x ?? evenPart(s.path.levels[i])), 1));
}

const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);
/**
 * The levels of an opportunity are bought with the root's money, and the outcome that leads from one to the next has no pool. What was
 * bought there is worth its price all the same. The outcome above is worth what its market leaves for it, and never less than what is
 * traded below it. Where not even that is known it counts as 1: that changes nothing for a token that has a price.
 */
function priceStraight(n: Node, worth = 1): void {
  const least = (x: Node): number => sum(x.pays.slice(0, -1).map((_, slot) => x.straight?.[slot] ?? Math.max(0, ...x.below.filter((b) => b.slot === slot).map((b) => least(b.node)))));
  if (n.straight) n.pays = n.pays.map((x, slot) => x ?? (n.straight![slot] === undefined ? undefined : n.straight![slot]! / worth));
  n.worth = worth;
  for (const b of n.below) {
    const below = least(b.node);
    if (below > 0) n.pays[b.slot] ??= Math.min(1, Math.max(below / worth, 1 - sum(n.pays.map((x) => x ?? 0))));
    if (n.pays[b.slot]) priceStraight(b.node, worth * n.pays[b.slot]!);
  }
}

function exposureOf(positions: ReadonlyArray<Pick<Position, "s" | "twins">>, s: MarketSnapshot, together: readonly Address[], words: ReadonlyArray<{ s: MarketSnapshot; pays?: number }>): Omit<Exposure, "with"> {
  const amount = (x: bigint) => Number(formatUnits(x, s.root.decimals)), went = new Map<string, bigint>();
  const rootOf = (x: MarketSnapshot) => idOf(x.path.levels[0]), also = new Set(together.map(key));
  const mine = positions.filter((p) => rootOf(p.s) === rootOf(s) || p.s.path.levels.some((l) => also.has(key(l.market))) || p.twins.some((t) => also.has(key(t))));
  const nodes = new Map<string, Node>(), roots: Node[] = [];
  for (const { s: p } of mine) {
    let above: Node | undefined;
    // from a level that can pay nothing any more there is nothing left to lose
    p.path.levels.slice(0, p.path.dead).forEach((level, i) => {
      const id = idOf(level), node: Node = nodes.get(id) ?? { level, tokens: level.tokens.map((t) => amount(p.wallet!.held(t))), pays: level.tokens.map(() => undefined), below: [] };
      if (!nodes.has(id)) {
        nodes.set(id, node);
        if (i) went.set(key(level.own), (went.get(key(level.own)) ?? 0n) + level.tokens.map((t) => p.wallet!.held(t)).reduce((a, b) => (b > a ? b : a)));
        if (above) above.below.push({ slot: level.parentSlot!, node });
        else roots.push(node);
      }
      if (i === p.path.levels.length - 1) {
        const [own, root] = p.boards.map((b) => b.prices);
        node.pays = own.map((x, slot) => x ?? (p.unit.now && root?.[slot] !== undefined ? root[slot]! / p.unit.now : undefined));
        if (p.unit.now === undefined && root?.some((x) => x !== undefined)) node.straight = root;
      } else node.pays[p.above[i].slot] ??= p.above[i].pays;
      above = node;
    });
  }
  for (const n of roots) priceStraight(n);
  // somebody's word about one of these markets is a measure for all of them, and it counts exactly for the market that it is about
  const same = words.filter((w) => rootOf(w.s) === rootOf(s)), said = new Map(same.map((w) => [idOf(w.s.path.levels[w.s.path.levels.length - 1]), w.pays]));
  const mores = same.flatMap((w) => moreThanEven(w.s, w.pays) ?? []), most = mores.length ? Math.max(...mores) : undefined;
  const share = (l: Level, slot: number) => (l.payouts ? Number((l.payouts[slot] * 10n ** 15n) / l.payouts.reduce((a, b) => a + b, 0n)) / 1e15 : 0);
  /** `sofar`: what an own token of this market pays. `more`: how much more than an equal part is still to be given where nothing says the part. `apart`: takes what can be lost in markets that count by somebody's word. */
  const holding = (n: Node, sofar: number, more: number | undefined, apart: (lose: number) => void): Holding => {
    const tokens = [...n.tokens], below: Array<NonNullable<Holding["below"]>[number]> = [], byWord = new Set<number>(), pays = [...n.pays];
    const settledFor = (b: Node) => sum(b.tokens.map((x, i) => x * share(b.level, i)));
    const hang = (slot: number, b: Node, ifTrue: number | undefined): void => {
      if (!b.level.payouts) return void below.push({ slot, ifTrue, market: holding(b, sofar * (ifTrue ?? 1), more, (lose) => apart(lose * (ifTrue ?? 1))) });
      // it is settled: what it pays is sure, so it counts as so many tokens of the slot that it was made from
      tokens[slot] += settledFor(b) * (ifTrue ?? 1);
      for (const c of b.below) if (share(b.level, c.slot) > 0) hang(slot, c.node, share(b.level, c.slot) * (ifTrue ?? 1));
    };
    for (const b of n.below) {
      const known = partOf(n.level.type, n.pays[b.slot]);
      if (known !== undefined || more === undefined || b.node.straight) {
        hang(b.slot, b.node, known);
        continue;
      }
      const even = more * evenPart(n.level), word = said.get(idOf(b.node.level)), part = Math.min(1, word === undefined ? even : word / sofar);
      apart(part * risk(b.node, sofar * part, Math.max(1, even)));
      tokens[b.slot] += settledFor(b.node);
      byWord.add(b.slot);
    }
    if (byWord.size) {
      // These markets count for themselves. What the sets around them have left is no bet against their outcomes, whatever became of the tokens that went in.
      const sets = Math.min(...tokens.filter((_, slot) => !n.below.some((b) => b.slot === slot)));
      for (const slot of byWord) tokens[slot] = Math.max(tokens[slot], Math.min(sets, tokens[slot] + amount(went.get(key(n.level.tokens[slot])) ?? 0n)));
    }
    if (more !== undefined && n.level.type !== "categorical") {
      const open = pays.flatMap((p, slot) => (p === undefined && slot < pays.length - 1 ? [slot] : [])), left = Math.max(0, 1 - sum(pays.map((p) => p ?? 0)));
      for (const slot of open) pays[slot] = left / open.length;
    }
    return { tokens, pays, below };
  };
  /** What can be lost from here on in a market and everything below it, in its own tokens. */
  const risk = (n: Node, sofar = 1, more = most): number => {
    if (n.level.payouts) return sum(n.below.map((b) => risk(b.node, sofar * share(n.level, b.slot), more) * share(n.level, b.slot)));
    let lose = 0;
    const all = holding(n, sofar, more, (x) => (lose += x));
    return outlook(all).risk + lose;
  };
  const here = nodes.get(idOf(s.path.levels[s.path.levels.length - 1])), own = words.find((w) => w.s === s)?.pays ?? (here?.straight && here.worth) ?? s.unit.ifTrue ?? 1;
  return { market: here ? risk(here, own) * own : 0, root: sum(roots.map((n) => risk(n))), below: (token) => went.get(key(token)) ?? 0n };
}
