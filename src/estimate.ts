/**
 * What somebody typed about a market, turned into what the sizing counts with. `plan`, `trade` and `fleet` all read it here, so the
 * same words mean the same trade everywhere.
 *
 * One number can mean two things. In a market that hangs on another one 0.30 can be the chance once the other one has gone the right
 * way, or the chance of both together, and its pools can be of either kind. Where several outcomes win, a chance is not a price. What
 * does not say which it is gets refused, in one sentence that shows the right form, because an AI typed it and will read the answer.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { shareArg, type Args } from "./args.js";
import { outcomeName } from "./describe.js";
import { rangeOf } from "./kinds.js";
import { findNone, ownPayouts, readChances, readScenarios, type Ticks } from "./multi-select.js";
import { DEFAULT_LIMITS, unitOf, type SizingLimits, type Unit } from "./sizing.js";
import { limits } from "./settings.js";
import type { Board, MarketSnapshot } from "./snapshot.js";
import { plain, readNumbers, readPart, readShares, slotOf, tidy, type Said, type View } from "./view.js";
import { list } from "./words.js";

// ---------------------------------------------------------------- a command line

export interface Known {
  /** options that stand alone */
  flags: readonly string[];
  /** options with one value after them */
  values: readonly string[];
  /** options with numbers after them, separated by commas */
  lists?: readonly string[];
}
/** env.ts has read the agent before any program looks at its options. */
const EVERYWHERE = ["chain", "rpc", "agent"];
/** ends in a number that is one of the list, not a part of a name */
const COMPLETE = /(^|[=,])\s*-?[\d.]+(e-?\d+)?%?$/i;
const PART = /^(-?[\d.,%]+|[^:/]*=[^:/]*)$/;

/**
 * The options of a command whose numbers decide about money. An option nobody knows is refused: `--parentvalue 0.4` without a word
 * about it would leave the numbers with another meaning than the one that was meant. PowerShell hands `0.7,0.2,0.1` over as three
 * words when it is not in quotes, and an outcome's name can hold spaces, so the words of a list are put together again.
 */
export function readCommand(argv: readonly string[], known: Known): Args {
  const out: Args = { _: [] }, values = [...EVERYWHERE, ...known.values], lists = known.lists ?? [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z][a-z-]*)(?:=(.*))?$/is.exec(argv[i]);
    if (!m) {
      out._.push(argv[i]);
      continue;
    }
    const name = m[1].toLowerCase(), next = () => (i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined);
    if (out[name] !== undefined) throw new Error("--" + name + " was given twice: give it once.");
    if (known.flags.includes(name)) {
      if (m[2] !== undefined) throw new Error("--" + name + " stands alone: write it without a value, or leave it out.");
      out[name] = true;
    } else if (lists.includes(name)) {
      let text = m[2] ?? (next() === undefined ? "" : argv[++i]);
      const whole = () => COMPLETE.test(text.trim());
      while (next() !== undefined && (PART.test(next()!) || (text && !whole() && !/,\s*$/.test(text) && !/:\/\/|^0x/i.test(next()!)))) text += (whole() ? "," : text && !/,\s*$/.test(text) ? " " : "") + argv[++i];
      out[name] = text;
    } else if (values.includes(name)) {
      const value = m[2] ?? (next() === undefined ? undefined : argv[++i]);
      if (!value?.trim()) throw new Error("--" + name + " needs a value after it.");
      out[name] = value.trim();
    } else throw new Error("There is no option --" + name + " here. There " + (known.flags.length + values.length + lists.length === 1 ? "is " : "are ") + list([...lists, ...known.values, ...known.flags, ...EVERYWHERE].map((x) => "--" + x)) + ".");
  }
  return out;
}

/** What stands on a command line without an option in front of it, when there should be only `wanted` such words. */
export function tooMany(args: Args, wanted = 1): string | undefined {
  const rest = args._.slice(wanted);
  if (!rest.length) return undefined;
  const options = Object.keys(args).some((k) => k !== "_");
  return "Nobody knows what " + list(rest.slice(0, 3).map((x) => '"' + x.slice(0, 60) + '"')) + (rest.length > 1 ? " are" : " is") + " for: every value needs its option in front of it" + (options ? ", and a list belongs in quotes, such as --own \"0.7,0.2,0.1\"." : ". If you wrote the options, npm kept them for itself: put -- between the name of the command and the rest, npm run plan -- <link> --own ...");
}

/** What was typed for a command that only looks, with at most `wanted` words that stand alone. A mistake in it ends the command with a sentence. */
export function readOrEnd(known: Known, wanted = 1): Args {
  try {
    const args = readCommand(process.argv.slice(2), known), odd = tooMany(args, wanted);
    if (odd) throw new Error(odd);
    return args;
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}

/** An amount or a count: above 0, with a dot. `none`: 0 is an answer here, too. */
export function amountArg(args: Args, name: string, example: string, none = false): number | undefined {
  const typed = args[name];
  if (typed === undefined) return undefined;
  const x = typeof typed === "string" && /^(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(typed) ? Number(typed) : NaN;
  if ((x > 0 && x < Infinity) || (none && x === 0)) return x;
  throw new Error("--" + name + " has to be a number " + (none ? "from 0 on" : "above 0") + ", with a dot and without a unit, such as --" + name + " " + example + ", not " + JSON.stringify(typed === true ? "" : typed) + ".");
}

/** An outcome by its number or its name. */
export function outcomeArg(typed: string, outcomes: readonly string[]): number {
  const slot = slotOf(plain(typed), outcomes.map(plain));
  if (slot === "rest") throw new Error("--outcome names one outcome: write its number, 0 to " + (outcomes.length - 1) + ".");
  return slot;
}

/** The options for how much may be risked. */
export const SIZING = ["bankroll", "kelly", "max-per-market", "max-per-root", "max-slippage", "min-edge"] as const;
/**
 * The limits as they were typed, or this bot's own. Where nobody looks at a trade before it is sent they can only be made tighter: an
 * agent that finds no trade must not get one by changing the rules.
 */
export function limitsFrom(args: Args, bankroll: number, unattended: boolean): SizingLimits {
  const l: SizingLimits = { ...DEFAULT_LIMITS, bankroll, minTradeUsd: limits().minTrade }, read = (name: (typeof SIZING)[number], of: keyof SizingLimits, looser: 1 | -1) => {
    const typed = args[name];
    if (typed === undefined) return;
    const x = part(name, String(typed)), least = DEFAULT_LIMITS[of];
    if (unattended && looser * (x - least) > 1e-12) throw new Error("--" + name + " can only be made " + (looser > 0 ? "smaller than " : "larger than ") + least + " in a bot that trades by itself, not " + x + ": leave it out.");
    l[of] = x;
  };
  read("kelly", "kellyFraction", 1);
  read("max-per-market", "maxPerMarket", 1);
  read("max-per-root", "maxPerRoot", 1);
  read("max-slippage", "maxSlippage", 1);
  read("min-edge", "minEdge", -1);
  // a market can lose no more than the root it hangs on, so who allows it more means both
  if (args["max-per-root"] === undefined) l.maxPerRoot = Math.max(l.maxPerRoot, l.maxPerMarket);
  return l;
}
/** How much less than its quote a swap may bring before it fails. The quote is held to --max-slippage, and where nobody looks this must not be the way around that: by the time a swap has its turn the pool can stand elsewhere. */
export function toleranceFrom(args: Args, unattended: boolean): number {
  const most = 0.02, x = shareArg(args, "slippage", most, 0.5);
  if (unattended && x > most) throw new Error("--slippage can only be made smaller than " + most + " in a bot that trades by itself, not " + x + ": leave it out.");
  return x;
}
/** The same limits for another command. */
export const sameLimits = (args: Args, bankroll: number): string => ["--bankroll " + bankroll, ...SIZING.slice(1).flatMap((name) => (args[name] === undefined ? [] : ["--" + name + " " + String(args[name])]))].join(" ");

// ---------------------------------------------------------------- the numbers of an agent

/** The options that say what somebody expects of a market, as they were typed. */
export interface Typed {
  /** one winner, a range, shares: what each outcome is expected to pay */
  own?: string;
  /** several winners: the chance that each outcome is among them */
  pd?: string;
  /** the same from a file with scenarios; or what stands in it, see scenariosIn() */
  pdFile?: string;
  none?: string;
  count?: string;
  invalid?: string;
  /** how much the own numbers count against the prices */
  weight?: string;
  /** the numbers have the chance of the whole path in them */
  absolute?: boolean;
  /** what one token of the outcome above is expected to pay now */
  parentValue?: string;
  /** what it pays if everything above comes true: less than 1 only under a number or under several winners */
  unitValue?: string;
  /** which pools, where a market has them against two tokens */
  pools?: string;
}
export const TYPED = { lists: ["own", "pd"], values: ["pd-file", "none", "count", "invalid", "weight", "parent-value", "unit-value", "pools"], flags: ["absolute"] } as const;

export function typedIn(args: Args): Typed {
  const text = (name: string) => (typeof args[name] === "string" ? (args[name] as string) : undefined);
  return { own: text("own"), pd: text("pd"), pdFile: text("pd-file"), none: text("none"), count: text("count"), invalid: text("invalid"), weight: text("weight"), absolute: args.absolute === true, parentValue: text("parent-value"), unitValue: text("unit-value"), pools: text("pools") };
}
/** Whether anything was said about the outcomes. Without that there is nothing to judge a price by. */
export const saysSomething = (t: Typed): boolean => t.own !== undefined || t.pd !== undefined || t.pdFile !== undefined;
/** An option about numbers that are not there: whoever typed it believes that they are. */
export function numbersMissing(t: Typed): string | undefined {
  const about: Array<[string, unknown]> = [["weight", t.weight], ["absolute", t.absolute || undefined], ["parent-value", t.parentValue], ["unit-value", t.unitValue], ["none", t.none], ["count", t.count], ["invalid", t.invalid]];
  const lone = saysSomething(t) ? undefined : about.find(([, x]) => x !== undefined);
  return lone && "--" + lone[0] + " is about your numbers for the outcomes, and there are none: give them too (--own, or --pd where several outcomes win), or leave --" + lone[0] + " out.";
}

/** One kind of pools of a market with the agent's numbers in the unit of their prices. */
export interface Side {
  board: Board;
  view: View;
  /** what one token that is paid with here is worth */
  unit: Unit;
  /** as typed, by slot, for a table: chances where several win */
  typed: (number | undefined)[];
  /** where several win: what `chancesFromPrices` needs */
  ticks?: Pick<Ticks, "none" | "count">;
  /** see Said in view.ts */
  setIsBetter?: true;
}
/** What one own token of the market pays if everything above comes true, as these numbers have it: for atRiskNow(). Undefined where nobody says it, and where only pools against the root's money are meant. */
export const ownPays = (sides: readonly Side[]): number | undefined => sides.find((x) => !x.board.wholePath)?.unit.ifTrue;
export interface Estimate {
  sides: Side[];
  weight: number;
  /** what was assumed or changed: to be printed before any number */
  notes: string[];
}

/** What the own numbers count when nothing is said: a market with people in it who may know things we do not. */
export const WEIGHT = 0.25;

const parentOf = (s: MarketSnapshot) => s.path.levels[s.path.levels.length - 2];
/** What a market that hangs on another one is made from, in words: `"Yes" tokens of the market above`. */
export const madeFrom = (s: MarketSnapshot): string => (parentOf(s) ? outcomeName(parentOf(s), s.path.levels[s.path.levels.length - 1].parentSlot!) + " tokens of the market above" : s.root.symbol);
const isLive = (b: Board | undefined): b is Board => !!b && b.best.some(Boolean);

/** An option that is a part of 1. */
export function part(option: string, typed: string): number {
  try {
    return readPart(typed);
  } catch (e) {
    throw new Error("--" + option + ": " + (e as Error).message);
  }
}

/** What the outcome above is worth by the pools: its own price, or all prices of a market with the whole path in them. */
function poolsSay(s: MarketSnapshot): number | undefined {
  const root = s.boards[1], real = root?.prices.slice(0, -1) ?? [];
  return s.unit.now || (real.length && real.every((p) => p !== undefined) ? Math.min(1, root.prices.reduce<number>((a, p) => a + (p ?? 0), 0)) : undefined);
}

/** Two ways to say it, for numbers that do not say which one they are. */
function whichChance(s: MarketSnapshot): string {
  const says = poolsSay(s), x = "x is what one of the " + madeFrom(s) + " is expected to pay, from 0 to 1" + (says ? " (the pools say about " + tidy(says) + ")" : "");
  const about = "The pools of this market are against " + s.root.symbol + " itself, so a price there has the chance of everything above in it. ";
  if (s.type === "multi-select") return about + "Give the chances for the case that what this market depends on has come true, and --parent-value <x> with them: " + x + ".";
  return (
    about + "Give --absolute if each of your numbers is " + (s.type === "categorical" ? "the chance that what this market depends on comes true AND the outcome wins" : "what a token is expected to pay all in all, counting 0 for the case that what this market depends on does not come true") +
    ". Give --parent-value <x> if your numbers hold for the case that it has come true: " + x + "."
  );
}

/** Where several can win above, or a number there has no price, nobody knows what one token pays once the path has come true: sizing.ts then counts a whole one. That errs on the small side, by a lot below a long list, and nothing else would say why. */
const STAKE_TOO_SMALL = "It is not known what one token of the outcome above pays once everything above has come true, so it counts as a whole one that can be lost, and every stake becomes far too small. Say it with --unit-value <x> (\"unitValue\" in a file), from what one is worth now up to 1, such as 0.2 where 5 outcomes win.";
/** The numbers that have to come with the others where no pool says what the token is worth that a trade here is paid with: without the first one nothing could be judged. */
function worthMissing(s: MarketSnapshot): string | undefined {
  if (!s.above.length) return undefined;
  const x = s.above.every((a) => a.type === "categorical") ? "the chance that what this market depends on comes true" : "what one of them is expected to pay all in all";
  const says = poolsSay(s), own = says === undefined ? "" : " (the pools of this market against " + s.root.symbol + " itself say about " + tidy(says) + " together)";
  const gain = s.unit.now === undefined ? "No pool " + (own && "of the market above ") + "says what one of the " + madeFrom(s) + " is worth, and a gain has to be compared with the gas. So give --parent-value <x> with your numbers: x is " + x + ", from 0 to 1" + own + "." : "";
  // under one number --parent-value says this, too
  const stake = unitFor(s, s.boards[0], 1, {}).ifTrue === undefined ? STAKE_TOO_SMALL : "";
  return [gain, stake].filter(Boolean).join(" ") || undefined;
}

const NOTHING_ABOVE = (option: string) => "This market does not hang on another one, so there is nothing above it: leave " + option + " out.";
/** The pools that --pools means. Without it all that have money at their price: two kinds of them in some markets that hang on another one. */
export function poolsMeant(s: MarketSnapshot, pools: string | undefined): Board[] {
  const [own, root] = s.boards;
  if (pools !== undefined && !["parent", "root"].includes(pools)) throw new Error("--pools is parent or root: the pools against the token of the outcome above, or those against " + s.root.symbol + " itself.");
  if (!root && pools === "parent") throw new Error(NOTHING_ABOVE("--pools parent"));
  const live = (!root || pools === "parent" ? [own] : pools === "root" ? [root] : [own, root]).filter(isLive);
  if (!live.length) throw new Error(root && pools ? "No pool of this market against " + (pools === "parent" ? madeFrom(s) : s.root.symbol) + " has money at its price now: leave --pools " + pools + " out." : "No pool of this market has money at its price now.");
  return live;
}

/** The pools somebody means, and whether the numbers are about them. */
function boardsFor(s: MarketSnapshot, t: Typed, parentValue: number | undefined, notes: string[]): Board[] {
  const [own, root] = s.boards, live = poolsMeant(s, t.pools);
  if (!root) {
    const odd = t.parentValue !== undefined ? "--parent-value" : t.unitValue !== undefined ? "--unit-value" : undefined;
    if (odd) throw new Error(NOTHING_ABOVE(odd));
    if (t.absolute) notes.push("This market does not hang on another one, so --absolute changes nothing.");
    return [own];
  }
  if (t.absolute && parentValue !== undefined) throw new Error("Give --absolute or --parent-value, not both: absolute numbers have the chance of the path in them already.");
  if (t.absolute && s.type === "multi-select") throw new Error("--absolute does not fit where several outcomes win, because they share what is paid. " + whichChance(s).split(". ").slice(1).join(". "));
  if (t.absolute) {
    if (!live.includes(root)) throw new Error("The pools of this market are against " + madeFrom(s) + ", so a price holds for the case that what it depends on comes true: leave --absolute out, and give your numbers for that case.");
    return [root];
  }
  if (parentValue !== undefined) return live;
  if (!live.includes(own)) throw new Error(whichChance(s));
  if (live.includes(root)) notes.push("This market also has pools against " + s.root.symbol + " itself. They were left out: with --parent-value <what one of the " + madeFrom(s) + " is expected to pay" + (poolsSay(s) ? "; the pools say about " + tidy(poolsSay(s)!) : "") + "> they are looked at, too.");
  return [own];
}

/** What a token is expected to pay all in all is what it pays if everything above comes true, times the chance of that. So it is never more, and whoever types more has given the chance alone: every gain would look as many times too large. */
function agreeOnWorth(t: Typed, parentValue: number | undefined): void {
  const then = t.unitValue === undefined ? undefined : above0("unit-value", t.unitValue);
  if (parentValue === undefined || then === undefined || parentValue <= then * (1 + 1e-9)) return;
  throw new Error("--parent-value " + t.parentValue + " is more than --unit-value " + t.unitValue + ", and that cannot be: the first is what one token of the outcome above is expected to pay all in all, the second what it pays if everything above comes true. If " + t.parentValue + " is the chance of that, --parent-value is " + t.parentValue + " x " + t.unitValue + " = " + tidy(parentValue * then) + ".");
}

/** What one token that a trade is paid with is worth: the pools' word for it, or the agent's. */
function unitFor(s: MarketSnapshot, b: Board, parentValue: number | undefined, t: Typed): Unit {
  if (b.wholePath || !s.above.length) return { ifTrue: 1, now: 1, most: 1 };
  const said = parentValue === undefined ? s.unit : s.above.length === 1 ? unitOf([{ ...s.above[0], pays: parentValue }]) : { ...s.unit, now: parentValue };
  return t.unitValue === undefined ? said : { ...said, ifTrue: above0("unit-value", t.unitValue) };
}
function above0(option: string, typed: string): number {
  const x = part(option, typed);
  if (!(x > 0)) throw new Error("--" + option + " has to be more than 0 and at most 1, such as 0.4: at 0 this market would be worth nothing.");
  return x;
}

/** `invalid` on its own, next to a list or to pairs. */
export function withInvalid(text: string, invalid: string | undefined, outcomes: readonly string[]): string {
  if (invalid === undefined) return text;
  part("invalid", invalid);
  if (text.includes("=")) return text + "," + keyOf(outcomes.length - 1, outcomes) + "=" + invalid;
  if (text.split(",").length === outcomes.length) throw new Error("Invalid was given twice, as the last number of --own and with --invalid: give it once.");
  return text + "," + invalid;
}

function severalWinners(s: MarketSnapshot, t: Typed): Ticks {
  if (t.own !== undefined) throw new Error("Several outcomes can win here, so a price is not a chance and --own does not fit: give each outcome the chance that it is among the winners, --pd \"0=0.55,2=0.12\".");
  if (t.pd !== undefined && t.pdFile !== undefined) throw new Error("Give --pd or --pd-file, not both.");
  if (t.count !== undefined && !/^\d+$/.test(t.count)) throw new Error("--count is how many outcomes will win, a whole number such as --count 2, and only for a market where that is certain.");
  const names = s.outcomes.map(plain), last = names.length - 1, slot = t.none === undefined ? findNone(s.outcomes) : /^invalid$/i.test(t.none) ? last : slotOf(plain(t.none), names);
  if (slot === "rest") throw new Error('--none is the number of the outcome that means "none of these", or the word invalid if there is no such outcome.');
  const o = { none: slot, count: t.count === undefined ? undefined : Number(t.count), invalid: t.invalid === undefined ? undefined : part("invalid", t.invalid) };
  return t.pdFile === undefined ? readChances(t.pd!, s.outcomes, o) : readScenarios(scenariosIn(t.pdFile), s.outcomes, o);
}
/** Whether `--pd-file` got the scenarios themselves. No file is called like that. */
export const isText = (pdFile: string): boolean => /^\s*\{/.test(pdFile);
/** The scenarios behind `--pd-file`: what stands in the file. Whoever keeps a trade for later keeps the text itself, because by then the file can be another one, or on another computer. */
export function scenariosIn(pdFile: string): string {
  if (isText(pdFile)) return pdFile;
  try {
    return readTyped(pdFile);
  } catch (e) {
    throw new Error("The file for --pd-file could not be read (" + (e as Error).message + "): give its whole path.");
  }
}
/** A text file that somebody made with whatever was at hand: PowerShell writes a mark in front, and with `>` two bytes for each letter. */
export function readTyped(file: string): string {
  const raw = readFileSync(file);
  return raw.toString(raw[0] === 0xff && raw[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

/** Where a token pays a part, whoever types the number itself is told which part it is. "30 is 0.3" holds only for a range from 0 to 100. */
function notTheNumber(s: MarketSnapshot, typed: string): void {
  if (s.type !== "scalar" && s.type !== "multi-scalar") return;
  // in pairs a piece without "=" is the first part of a name that holds a comma
  const x = typed.split(",").filter((p) => p.includes("=") || !typed.includes("=")).map((p) => p.slice(p.lastIndexOf("=") + 1).trim()).find((p) => /^\d+(\.\d+)?$/.test(p) && Number(p) > 1); // prettier-ignore
  if (x === undefined) return;
  if (s.type === "multi-scalar") throw new Error(x + " is more than 1. Give the share of the total that an outcome is expected to get, which is its number divided by the sum of all numbers.");
  const [low, high] = rangeOf(s.path.levels[s.path.levels.length - 1]), part = (Number(x) - Number(low)) / (Number(high) - Number(low));
  throw new Error(x + " is more than 1. Give the part of the range that is expected: for outcome 1 it is (your number - " + low + ") / (" + high + " - " + low + ")" + (part >= 0 && part <= 1 ? ", so " + x + " is " + tidy(part) : "") + ", and for outcome 0 the rest.");
}

const odds = (x: number): number => Math.log(x / (1 - x));
/** 25 points where a price is 0.5. */
const FAR_OFF = 1.1;
/**
 * In a pool against the token of the outcome above a number holds for the case that everything above has come true. The chance of the whole path
 * can be typed there as well, and nobody can refuse it, because it could be an honest answer. But when it is far from the price, and close to it
 * once it is divided by what one of those tokens is worth, it was probably just that.
 */
function pathInIt({ board, view, unit: { now } }: Side): string[] {
  if (board.wholePath || now === undefined || now >= 1) return [];
  const far = (x: number, i: number) => Math.abs(odds(x) - odds(board.prices[i]!));
  const i = view.own.slice(0, -1).findIndex((x, i) => x !== undefined && x > 0 && x < now && board.prices[i]! > 0 && board.prices[i]! < 1 && far(x, i) > FAR_OFF && far(x / now, i) < far(x, i) / 2), x = view.own[i];
  return x === undefined ? [] : ["For outcome " + i + " you gave " + tidy(x) + ", and its price is " + tidy(board.prices[i]!) + ". That price holds for the case that everything above this market has come true, and your number has to as well. If it has the chance of that in it already, the right one is " + tidy(x) + " / " + tidy(now) + " = " + tidy(x / now) + "."];
}

/** Reads what was typed about this market. Throws one sentence, to be shown as it is, when it could mean something else or nothing at all. */
export function estimate(s: MarketSnapshot, t: Typed): Estimate {
  const notes: string[] = [], several = s.type === "multi-select", weight = t.weight === undefined ? WEIGHT : part("weight", t.weight);
  if (!saysSomething(t)) throw new Error("No numbers were given. " + whatToGive(s));
  const parentValue = t.parentValue === undefined ? undefined : above0("parent-value", t.parentValue), boards = boardsFor(s, t, parentValue, notes);
  agreeOnWorth(t, parentValue);
  let ticks: Ticks | undefined, own = "";
  if (several) {
    ticks = severalWinners(s, t);
    notes.push(...ticks.notes);
  } else {
    if (t.pd !== undefined || t.pdFile !== undefined) throw new Error((s.type === "categorical" ? "One outcome wins here, so its price is a chance" : "Here a token pays a share, not all or nothing") + " and --pd does not fit: " + whatToGive(s));
    const odd = t.count !== undefined ? "--count" : t.none !== undefined ? "--none" : undefined;
    if (odd) throw new Error(odd + " is for markets where several outcomes can win, and here they cannot: leave it out.");
    own = withInvalid(t.own!, t.invalid, s.outcomes);
    notTheNumber(s, own);
  }
  const sides = boards.map((board): Side => {
    const { prices, wholePath } = board, pays = wholePath ? parentValue : undefined;
    const said: Said = ticks ? ownPayouts(ticks, prices, pays) : readShares(own, s.outcomes, prices, { absolute: wholePath && t.absolute, parentValue: pays }), { notes: more, setIsBetter, ...mine } = said;
    notes.push(...more);
    const typed = ticks ? s.outcomes.map((_, i) => (ticks.scenarios.every((x) => x.chances[i] !== undefined) ? ticks.scenarios.reduce((a, x) => a + x.weight * x.chances[i]!, 0) : i === s.outcomes.length - 1 ? ticks.invalid : undefined)) : typedNumbers(own, s.outcomes);
    const unit = unitFor(s, board, parentValue, t);
    if (unit.ifTrue === undefined) notes.push(STAKE_TOO_SMALL);
    return { board, view: { prices, weight, ...mine }, unit, typed, ...(ticks ? { ticks: { none: ticks.none, count: ticks.count } } : {}), ...(setIsBetter ? { setIsBetter } : {}) };
  });
  if (sides.every((x) => x.unit.now === undefined)) throw new Error(worthMissing(s));
  // where several win a price is no chance, and to divide one by the other would say nothing
  if (!several) notes.push(...sides.flatMap(pathInIt));
  return { sides, weight, notes: [...new Set(notes)] };
}
function typedNumbers(text: string, outcomes: readonly string[]): (number | undefined)[] {
  const { numbers, rest } = readNumbers(text, outcomes);
  return numbers.map((x, i) => x ?? (i === outcomes.length - 1 ? undefined : rest));
}

/** How numbers are written down, whatever the market is. */
export const WRITE_NUMBERS = "Write pairs of its number and yours, or all of them in the market's order with Invalid last. What you leave out stays without a view.";
/** Which numbers this market needs, in one or two sentences with the right form. `brief`: without WRITE_NUMBERS, for a list of markets that says it once. */
export function whatToGive(s: MarketSnapshot, brief = false): string {
  const [own, root] = s.boards, only = root && !isLive(own) && isLive(root), given = root && !only ? ", for the case that what this market depends on has come true" : "";
  const pairs = brief ? "" : " " + WRITE_NUMBERS, path = only ? whichChance(s) : worthMissing(s), more = path ? " " + path : "";
  if (s.type === "multi-select") return 'Several outcomes can win here: give each outcome the chance that it is among the winners' + given + ', --pd "0=0.55,2=0.12". These chances do not add up to 1, and a price is lower than the chance, because winners share what is paid.' + more;
  const what =
    s.type === "scalar" ? "the part of the range you expect: for outcome 1 (UP) it is (your number - lowest) / (highest - lowest), for outcome 0 (DOWN) the rest" + given + ', --own "1=0.62"'
    : s.type === "multi-scalar" ? "the share of the total that you expect each outcome to get" + given + ', --own "0=0.4,1=0.35"'
    : "the chance of each outcome" + given + ', --own "0=0.62,invalid=0.02"';
  return "Give " + what + "." + pairs + more;
}

/** What the numbers were taken for, in half a sentence, so that a misunderstanding shows before anything is bought. */
export function takenAs(s: MarketSnapshot, side: Side, t: Typed): string {
  const what = s.type === "categorical" ? "the chance of the outcome" : s.type === "multi-select" ? "the chance that the outcome is among the winners" : s.type === "scalar" ? "the part of the range that a token is expected to pay" : "the share of the total that a token is expected to pay";
  if (!s.above.length) return what;
  if (t.absolute) return what + (s.type === "categorical" ? " and of everything above it together" : ", counting 0 for the case that what this market depends on does not come true");
  return what + " for the case that what this market depends on has come true" + (side.board.wholePath ? ", times " + t.parentValue + " because these pools are against " + s.root.symbol + " itself" : "");
}

// ---------------------------------------------------------------- the same numbers in another command

/** What to write for an outcome so that slotOf() means this one: never its name, which strangers wrote and a shell would read. */
export function keyOf(slot: number, outcomes: readonly string[]): string {
  const names = outcomes.map(plain);
  for (const key of [...(slot === names.length - 1 ? ["invalid"] : []), String(slot)]) {
    try {
      if (slotOf(key, names) === slot) return key;
    } catch {
      // that form could mean another one
    }
  }
  return "#" + slot;
}
function repeated(text: string, outcomes: readonly string[]): string {
  if (!text.includes("=")) return text.replace(/\s+/g, "");
  const { numbers, rest } = readNumbers(text, outcomes);
  return [...numbers.flatMap((x, i) => (x === undefined ? [] : [keyOf(i, outcomes) + "=" + x])), ...(rest === undefined ? [] : ["rest=" + rest])].join(",");
}

/** The options that say the same to `trade`, for one kind of pools, ready to be copied: the numbers there are read and judged again like here. */
export function sameNumbers(s: MarketSnapshot, t: Typed, side: Pick<Side, "board">): string {
  const words: string[] = [], add = (name: string, value: string | undefined, quotes: boolean | "'" = false) => value !== undefined && words.push("--" + name + " " + (quotes ? (quotes === "'" ? "'" + value + "'" : '"' + value + '"') : value));
  add("own", t.own === undefined ? undefined : repeated(t.own, s.outcomes), true);
  add("pd", t.pd === undefined ? undefined : repeated(t.pd, s.outcomes), true);
  if (t.pdFile !== undefined) isText(t.pdFile) ? add("pd-file", t.pdFile, "'") : add("pd-file", path.resolve(t.pdFile), true);
  add("none", t.none === undefined ? undefined : /^invalid$/i.test(t.none) ? "invalid" : keyOf(slotOf(plain(t.none), s.outcomes.map(plain)) as number, s.outcomes), true);
  add("count", t.count);
  add("invalid", t.invalid);
  if (t.absolute && s.boards.length > 1) words.push("--absolute");
  add("parent-value", t.parentValue);
  add("unit-value", t.unitValue);
  if (s.boards.length > 1) add("pools", side.board.wholePath ? "root" : "parent");
  add("weight", t.weight ?? String(WEIGHT));
  return words.join(" ");
}
