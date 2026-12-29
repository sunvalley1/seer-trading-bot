/**
 * What `group` prints of many markets at once: names without the words that all of them share, one row for each, and every sentence only
 * once, with the markets it is true for. A contest with 98 markets has to fit into what an AI reads in one go.
 */
import { formatUnits } from "viem";
import { fixed, numberBehind, outcomeName, paysLines, priceWords } from "./describe.js";
import { fmtAmount } from "./futarchy.js";
import { wordsOf } from "./kinds.js";
import type { StateCode } from "./market-state.js";
import type { Option } from "./members.js";
import { cleanName, quoted } from "./names.js";
import { DUST, type Level } from "./path.js";
import { table } from "./plan-text.js";
import { noPrice } from "./pools.js";
import { mainBoard, poolsIn, whyNoNew, whyNoPool, type Board, type MarketSnapshot } from "./snapshot.js";
import { tidy } from "./view.js";
import { count, list } from "./words.js";

/** So much of a name has room in a table, and in a sentence. */
export const ROOM = 60;
const SHORT = 40;
const last = <T>(all: readonly T[]): T => all[all.length - 1];
const amount = (x: bigint, s: MarketSnapshot) => fmtAmount(Number(formatUnits(x, s.root.decimals)), 4);
const block = (head: string, lines: readonly string[]) => lines.map((l, i) => (i ? "" : head).padEnd(9) + l);

/** One market as a table has it. */
export interface Row {
  /** its number, or nothing for a group that is not on the list */
  n?: number;
  /** what is its own in its name */
  name: string;
  s: MarketSnapshot;
  /** the bot's list allows new trades in it */
  active: boolean;
}

// ---------------------------------------------------------------- names

/**
 * What is different in these names, and the sentence that all of them share with <name> in its place. Whole words only, and at least one
 * is left of every name. Without anything in common the names stay as they are.
 */
export function apart(names: readonly string[]): { short: string[]; shared?: string } {
  const all = names.map((n) => n.split(" ")), room = Math.min(...all.map((w) => w.length)) - 1, same = (at: (w: string[]) => string) => all.every((w) => at(w) === at(all[0]));
  if (names.length < 2 || new Set(names).size < names.length) return { short: [...names] };
  let from = 0, to = 0;
  while (from < room && same((w) => w[from])) from++;
  while (to < room && same((w) => w[w.length - 1 - to])) to++;
  // where a name begins like all the others and has nothing else, as "A" next to "A or B", that word is its name
  from = Math.min(from, room - to);
  let short = all.map((w) => w.slice(from, w.length - to).join(" "));
  const before = all[0].slice(0, from).join(" "), after = all[0].slice(all[0].length - to).join(" ");
  // a question mark or a comma at the end belongs to the sentence, and so do quotes around the name
  const end = /[?!.,:;]$/.exec(short[0])?.[0], tail = end && short.every((s) => s.length > 1 && s.endsWith(end)) ? end : "";
  if (tail) short = short.map((s) => s.slice(0, -1));
  return from + to || tail ? { short, shared: (before ? before + " " : "") + "<name>" + tail + (after ? " " + after : "") } : { short };
}

/** "1 to 5, 8 and 12" */
export function ranges(numbers: readonly number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const run = runs[runs.length - 1];
    if (run && n === run[1] + 1) run[1] = n;
    else runs.push([n, n]);
  }
  return list(runs.flatMap(([a, b]) => (a === b ? [String(a)] : b === a + 1 ? [String(a), String(b)] : [a + " to " + b])));
}

/** What each market is called in a sentence, no two alike. */
export function calledIn(rows: readonly Row[]): (r: Row) => string {
  const plain = rows.map((r) => quoted(r.name, SHORT)), alike = (name: string) => plain.filter((x) => x === name).length > 1;
  return (r) => (r.n === undefined ? "" : r.n + " ") + quoted(r.name, SHORT) + (r.n === undefined && alike(quoted(r.name, SHORT)) ? " (" + r.s.market + ")" : "");
}
/** The markets that a sentence is about, in front of it. */
export const about = (some: readonly Row[], all: readonly Row[], noun?: string): string =>
  some.length === all.length && all.length > 1 ? "All: " : some.every((r) => r.n !== undefined) ? (noun ? noun + (some.length > 1 ? "s " : " ") : "") + ranges(some.map((r) => r.n!)) + ": " : some.length > 4 ? count(some.length, "market") + ": " : list(some.map((r) => quoted(r.name, SHORT))) + ": ";
/** Every sentence once, with the markets that it is said of. */
export function once(said: ReadonlyArray<readonly [Row, readonly string[]]>, all: readonly Row[], noun?: string): string[] {
  const by = new Map<string, Row[]>();
  for (const [r, lines] of said) for (const text of new Set(lines)) by.set(text, [...(by.get(text) ?? []), r]);
  return [...by].map(([text, some]) => (all.length > 1 ? about(some, all, noun) : "") + text);
}

// ---------------------------------------------------------------- where each one stands

/** The state in a word or two, for the table. The whole sentences stand below it. */
const STATES: Partial<Record<StateCode, string>> = {
  settled: "settled", final: "answered for good", dead: "worth nothing", disputed: "disputed", answered: "answered", "asked-too-early": "closed", "above-against": "fails above", "above-open": "open above",
  "turned-down": "turned down", challenged: "challenged", far: "far away", "big-bond": "big bond", "cut-short": "text cut",
}; // prettier-ignore
export function stateWord({ s, active }: Pick<Row, "s" | "active">): string {
  const { notes } = s.state, worst = notes.find((n) => n.level === "stop") ?? notes.find((n) => n.level === "ask");
  return worst ? STATES[worst.code] ?? "not traded" : !active ? "off the list" : whyNoPool(poolsIn(s)) ? "no money" : "open";
}

/** What the oracle says of each, what stands in the way of a new trade, and what else is worth knowing. */
export function stateLines(rows: readonly Row[], unattended: boolean, noun?: string, most = 12): string[] {
  const lines = once(rows.map((r) => {
    const { oracle, notes } = r.s.state, why = whyNoNew(r.s, unattended), says = [oracle, ...notes.map((n) => n.text)].filter((t) => t && !why?.includes(t));
    return [r, [...says, ...(why ? [why] : r.active ? [] : [OFF])]] as const;
  }), rows, noun); // prettier-ignore
  return lines.length > most ? [...lines.slice(0, most), "and " + (lines.length - most) + " more sentences about single markets: npm run market -- <address> has them."] : lines;
}
/** Why nothing new is bought in a market that a person took off the list. */
export const OFF = "It is not traded any more. What the wallet holds there can still be sold, and is collected once it is settled.";

// ---------------------------------------------------------------- the table

/** An outcome by its slot. What a number market calls its two ends does not matter. */
export const named = (s: MarketSnapshot, slot: number, max = 20): string => (s.type === "scalar" && slot < 2 ? ["DOWN", "UP"][slot] : outcomeName(s, slot, max));
/** Whether all of them have the same few outcomes, so that each outcome can have a column of its own. */
function sameOutcomes(all: readonly MarketSnapshot[]): boolean {
  const looks = (s: MarketSnapshot) => s.type + " " + s.outcomes.map((_, i) => named(s, i)).join("|");
  return all[0].outcomes.length <= 6 && all.every((s) => looks(s) === looks(all[0]));
}
const mine = (s: MarketSnapshot): Level => last(s.path.levels);
const holds = (s: MarketSnapshot, slot: number): bigint => s.wallet?.held(mine(s).tokens[slot]) ?? 0n;
export const holdsAny = (s: MarketSnapshot): boolean => s.outcomes.some((_, i) => holds(s, i) > DUST);
/** What the wallet has of the token that this market is paid with, where that is not the root's money. */
const toPay = (s: MarketSnapshot): bigint => (s.wallet && s.above.length ? s.wallet.held(s.own.address) : 0n);
const range = (l: Pick<Level, "low" | "high">) => formatUnits(l.low, 18) + " to " + formatUnits(l.high, 18);
const price = (x: number | undefined) => (x === undefined ? "-" : fixed(x));

/** One row for each market: number, name, prices, what they stand for, what the wallet holds, state and address. */
export function marketTable(rows: readonly Row[]): string[] {
  const all = rows.map((r) => r.s), boards = all.map(mainBoard), slots = all[0].outcomes.map((_, i) => i).filter((i) => i < all[0].outcomes.length - 1 || boards.some((b) => b.prices[i] !== undefined));
  const ends = new Set(all.filter((s) => s.type === "scalar").map((s) => range(mine(s))));
  const cells: Array<{ head: string; left?: boolean; cell: (r: Row, i: number) => string }> = [
    ...(rows.some((r) => r.n !== undefined) ? [{ head: "#", cell: (r: Row) => String(r.n ?? "") }] : []),
    { head: "name", left: true, cell: (r) => quoted(r.name, ROOM) },
    ...(sameOutcomes(all) ? slots.map((slot) => ({ head: named(all[0], slot), cell: (_: Row, i: number) => price(boards[i].prices[slot]) })) : [{ head: "prices", left: true, cell: ({ s }: Row, i: number) => topPrices(s, boards[i]) }]),
    ...(ends.size ? [{ head: "stands for", cell: ({ s }: Row, i: number) => standsFor(numberBehind(s, boards[i])) }] : []),
    ...(ends.size > 1 ? [{ head: "range", cell: ({ s }: Row) => (s.type === "scalar" ? range(mine(s)) : "") }] : []),
    ...(all.some(holdsAny) ? [{ head: "holds", left: true, cell: ({ s }: Row) => s.outcomes.flatMap((_, i) => (holds(s, i) > DUST ? [amount(holds(s, i), s) + " " + named(s, i)] : [])).join(", ") }] : []),
    ...(all.some((s) => toPay(s) > DUST) ? [{ head: "has to pay with", cell: ({ s }: Row) => (toPay(s) > DUST ? amount(toPay(s), s) : "") }] : []),
    { head: "state", left: true, cell: (r) => stateWord(r) },
    { head: "address", left: true, cell: ({ s }) => s.market },
  ];
  return table([cells.map((c) => c.head), ...rows.map((r, i) => cells.map((c) => c.cell(r, i)))], cells.flatMap((c, k) => (c.left ? [k] : [])), "  ");
}
/** One number, or two where the prices of UP and DOWN are far apart. */
const standsFor = ([a, b]: ReturnType<typeof numberBehind>): string => (!a ? "" : b && Math.abs(a.part - b.part) > 0.02 ? b.text + " to " + a.text : a.text);
/** The outcomes that the pools expect most of, where there are too many for columns. */
function topPrices(s: MarketSnapshot, { prices, pools }: Board, most = 3): string {
  const by = prices.flatMap((p, i) => (p === undefined ? [] : [{ p, i }])).sort((a, b) => b.p - a.p);
  return by.length ? by.slice(0, most).map(({ p, i }) => i + " " + named(s, i) + " " + fixed(p)).join(", ") + (by.length > most ? " and " + (by.length - most) + " more" : "") : noPrice(pools.flat());
}

/** The chance that an outcome wins with everything above it, by the pools. */
export function chanceAt({ boards: [own, root], unit }: Pick<MarketSnapshot, "boards" | "unit">, slot: number): number | undefined {
  const inOwn = own.prices[slot];
  return root ? root.prices[slot] ?? (inOwn !== undefined && unit.now !== undefined ? inOwn * unit.now : undefined) : inOwn;
}
/** The options of one question in all its parts, with the chance that each wins in the end. */
export function optionTable(options: readonly Option[], parts: readonly MarketSnapshot[]): string[] {
  const has = options.some((o) => holds(parts[o.part], o.slot) > DUST);
  return table([["#", "option", "price", ...(has ? ["holds"] : []), "part"], ...options.map((o) => {
    const s = parts[o.part], held = holds(s, o.slot);
    return [String(o.n), quoted(s.outcomes[o.slot], ROOM) + (o.other ? ", none of these" : ""), price(chanceAt(s, o.slot)), ...(has ? [held > DUST ? amount(held, s) : ""] : []), String(o.part + 1)];
  })], [1], "  "); // prettier-ignore
}

// ---------------------------------------------------------------- what they are

/** What makes two markets pay in the same way, so that what is said of one is true of the other. */
const kindOf = (s: MarketSnapshot): string => [s.type, ...(s.type === "scalar" || s.outcomes.length < 7 ? s.outcomes.map((_, i) => named(s, i)) : [wordsOf(mine(s)).short]), ...s.above.map((a) => a.type), mainBoard(s).wholePath, s.boards[0].pools.some((p) => p.length)].join("|");
/** What the markets of each kind pay, only if what, and what their prices mean: said of the first of them. */
export function kindLines(rows: readonly Row[], most = 3): string[] {
  const kinds = new Map<string, Row[]>();
  for (const r of rows) kinds.set(kindOf(r.s), [...(kinds.get(kindOf(r.s)) ?? []), r]);
  const out = [...kinds.values()].slice(0, most).flatMap((some) => {
    const [{ name, s }] = some, which = some.length === rows.length ? "All of them are" : some.every((r) => r.n !== undefined) ? "Numbers " + ranges(some.map((r) => r.n!)) + " are" : some.length + " of them are";
    const head = some.length > 1 ? block("ALIKE", [which + " of one kind. This is what holds for " + quoted(name, ROOM) + ", and for the others with their own names:"]) : rows.length > 1 ? block("ANOTHER", [quoted(name, ROOM) + " is of a kind of its own:"]) : [];
    return [...head, ...paysLines(s), ...block("PRICES", [priceWords(s, mainBoard(s))])];
  });
  return kinds.size > most ? [...out, ...block("", ["There are " + (kinds.size - most) + " more kinds of markets in this group: npm run market -- <address> says what one of them pays."])] : out;
}

/**
 * How many tokens there are in all like those that these markets are paid with. One of each comes out of one complete set, so together
 * they pay 1. Undefined where not all of them can be seen from here.
 */
export function tokensLikeIt(all: ReadonlyArray<Pick<MarketSnapshot, "path">>): number | undefined {
  const depth = (all[0]?.path.levels.length ?? 1) - 1, roots = new Set(all.map((s) => s.path.levels[0].market));
  if (!depth || roots.size > 1 || all.some((s) => s.path.levels.length - 1 !== depth)) return undefined;
  const known = new Map<string, { real: number; below: Map<number, string> }>();
  for (const { path } of all)
    path.levels.slice(0, -1).forEach((l, i) => {
      const node = known.get(l.market) ?? { real: l.outcomes.length - 1, below: new Map<number, string>() };
      if (i < depth - 1) node.below.set(path.levels[i + 1].parentSlot!, path.levels[i + 1].market);
      known.set(l.market, node);
    });
  const under = (market: string, i: number): number => {
    const { real, below } = known.get(market)!;
    return i === depth - 1 ? real : Array.from({ length: real }, (_, slot) => (below.has(slot) ? under(below.get(slot)!, i + 1) : NaN)).reduce((a, b) => a + b, 0);
  };
  const n = under([...roots][0], 0);
  return n > 0 ? n : undefined;
}

/** Those of these markets for which no pool says what the token is worth that they are paid with. */
export const blind = <T extends Pick<Row, "s">>(rows: readonly T[]): T[] => rows.filter(({ s }) => s.above.length > 0 && s.unit.now === undefined);
/**
 * What has to come with the numbers where no pool prices the tokens that the markets are paid with, and what is known about them. A
 * number is never filled in here: it decides how much is staked. `rows`: all markets of the group.
 */
export function worthLines(rows: readonly Row[]): string[] {
  const some = blind(rows);
  if (!some.length) return [];
  const { root } = some[0].s, n = tokensLikeIt(rows.map((r) => r.s)), chance = some.every(({ s }) => s.above.every((a) => a.type === "categorical")), x = n && tidy(1 / n);
  return [
    (chance ? "No pool says how likely it is that what " + (some.length === rows.length ? "these markets depend" : count(some.length, "of these market") + " depend") + " on comes true." : "No pool says what one of the tokens is worth that " + (some.length === rows.length ? "these markets" : count(some.length, "of these market")) + " are paid with.") +
      " A gain can only be compared with the gas when that is known, so it has to stand with your numbers: \"parentValue\" for a market in the file, or --parent-value for all of them, from 0 to 1.",
    ...(n ? ["One " + root.symbol + " makes one of each of the " + n + " tokens of this kind, and all " + n + " together pay 1 " + root.symbol + ". So their values add up to 1 at most, and somebody who knows nothing about them takes 1/" + n + " = " + x + " for each."] : []),
    ...(some.some(({ s }) => s.unit.ifTrue === undefined) ? ["What one of them pays once everything above has come true is not known either, because several can win there and then share what is paid: \"unitValue\" or --unit-value, from the same number up to 1. Without it one counts as a whole " + root.symbol + " that can be lost, and every stake becomes far too small."] : []),
  ];
}

/** How the numbers for these markets are written into the file. */
export function numbersHelp(rows: readonly Row[], options: boolean): string[] {
  if (options) return ['To find trades, write a file with your own chances for the options where you know better than the price: { "<number or name>": 0.12 }. Each is the chance that the option wins in the end, and all of them together are 1 at most.'];
  const has = (is: (s: MarketSnapshot) => boolean) => rows.some((r) => r.active && is(r.s)), yesNo = (s: MarketSnapshot) => s.type === "categorical" && mainSlot(s) !== undefined;
  return [
    'To find trades, write a file with your own numbers, only for markets where you know better than the prices: { "<number or name>": 0.62, "<another one>": { "own": 0.7, "weight": 0.5 } }.' + (has((s) => s.above.length > 0) ? " They are for the case that what the market depends on has come true." : ""),
    ...(has((s) => s.type === "scalar") ? ["A number alone is what UP is expected to pay: (the answer you expect - lowest) / (highest - lowest)."] : []),
    ...(has(yesNo) ? ["In a market with Yes and No, a number alone is the chance of Yes."] : []),
    ...(has((s) => s.type === "categorical" && !yesNo(s)) ? ['In a market with other answers: { "own": { "<number of the answer>": 0.4 } }, the chance of each.'] : []),
    ...(has((s) => s.type === "multi-scalar") ? ['In a market on several numbers: { "own": { "<number of the outcome>": 0.4 } }, the share of the total that each is expected to get.'] : []),
    ...(has((s) => s.type === "multi-select") ? ['Where several answers can win: { "pd": { "<number of the answer>": 0.55 } }, the chance of each to be among the winners.'] : []),
    '"weight" is how much your number counts against the price, 0.25 unless you say more. What is said for all of them goes on the command line: --weight 0.4.',
  ];
}
/** The one outcome that a number alone is about: UP where a number is asked for, and Yes. Undefined where it could be any. */
export function mainSlot(s: Pick<MarketSnapshot, "type" | "outcomes">): number | undefined {
  if (s.type === "scalar") return 1;
  const names = s.outcomes.slice(0, -1).map((o) => cleanName(o).toLowerCase());
  return s.type === "categorical" && names.length === 2 && names.includes("yes") && names.includes("no") ? names.indexOf("yes") : undefined;
}
