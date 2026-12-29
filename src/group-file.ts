/**
 * The file with somebody's numbers for a group: `{ "<name or number>": 0.62, "<another one>": { "own": { "0": 0.4 }, "weight": 0.5 } }`.
 *
 * One number is enough where a market has room for only one: the chance of Yes, or what UP pays. Everything else is said with the keys
 * that a market has in the file of `fleet`, which are the options of `plan`, so the same words mean the same in all three. A key that
 * could mean two markets is refused, because the trade would be made in the wrong one.
 */
import type { Address } from "viem";
import { isAddressEqual } from "viem";
import { keyOf, type Typed } from "./estimate.js";
import { keysOf, NUMBERS, typedOf } from "./fleet-file.js";
import { mainSlot } from "./group-text.js";
import { refParts } from "./market-ref.js";
import { isRecord, namedTwice } from "./multi-select.js";
import { quoted } from "./names.js";
import type { MarketSnapshot } from "./snapshot.js";
import { countedBy, readPart, short } from "./view.js";

/** What a file looks like, for a usage line. */
export const GROUP_LOOKS = '{ "<name or number>": 0.62, "<another one>": { "own": 0.7, "weight": 0.5 } }';

/** What a key of the file can mean: a market of the group, or an option of a question that is spread over several markets. */
export interface Thing {
  /** as the table numbers it; undefined for a market that is not on the bot's list */
  n?: number;
  /** what the table calls it, and its whole name */
  names: readonly string[];
  address?: Address;
}

/** The file as pairs. Throws one sentence that shows the right form. */
export function readGroupFile(text: string): Array<[key: string, value: unknown]> {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error("The file is not valid JSON (" + (e as Error).message.replace(/\.$/, "") + "): it has to look like " + GROUP_LOOKS);
  }
  if (!isRecord(file) || !Object.keys(file).length) throw new Error("The file has no numbers in it: it has to look like " + GROUP_LOOKS);
  if (namedTwice(text, file)) throw new Error("A name is in the file twice at the same place: give it one value.");
  return Object.entries(file);
}

/** A name as somebody copies it out of the table. */
const bare = (name: string): string => quoted(name, Infinity).slice(1, -1).trim().toLowerCase();

/** Which one a key of the file means, by its place in `things`. Everything that could mean two is refused. */
export function thingOf(key: string, things: readonly Thing[], what: "market" | "option"): number {
  const it = bare(key.replace(/^"(.*)"$/, "$1")), here = " in this group", numbers = things.flatMap((t) => (t.n === undefined ? [] : [t.n])), known = "the numbers here go from " + Math.min(...numbers) + " to " + Math.max(...numbers);
  // it stands there to be copied, so it is never cut
  const call = (i: number) => (things[i].n === undefined ? quoted(things[i].address ?? things[i].names[0], Infinity) : '"#' + things[i].n + '"');
  const { address } = refParts(key);
  if (address && what === "market") {
    const at = things.findIndex((t) => t.address && isAddressEqual(t.address, address));
    if (at < 0) throw new Error("There is no market " + address + here + ".");
    return at;
  }
  const byNumber = (n: number): number => {
    if (!numbers.length) throw new Error("This group is not on the bot's list, so its markets have no numbers: write the name of the one you mean, or its address.");
    const at = things.findIndex((t) => t.n === n);
    if (at < 0) throw new Error("There is no " + what + " number " + n + ": " + known + ".");
    return at;
  };
  const named = things.flatMap((t, i) => (t.names.some((n) => bare(n) === it) ? [i] : [])), hash = /^#\s*(\d+)$/.exec(it);
  if (hash && !named.length) return byNumber(Number(hash[1]));
  if (hash && things.some((t, i) => t.n === Number(hash[1]) && i !== named[0])) throw new Error("It is not clear what " + short(key) + " means, because one " + what + " is called that itself: write " + (things[named[0]].n ?? things[named[0]].address) + " for it, or the name of the one with that number.");
  if (/^\d+$/.test(it)) {
    const n = Number(it), at = things.findIndex((t) => t.n === n), counted = things.findIndex((t, i) => i !== at && t.names.some((x) => countedBy(x, n)));
    if (named.length === 1 && (at < 0 || at === named[0])) return named[0];
    if (named.length) throw new Error("It is not clear what " + short(key) + " means, because " + (named.length > 1 ? named.length + " " + what + "s are" : "one " + what + " is") + " called that: write " + [...named.map(call), ...(at < 0 || named.includes(at) ? [] : [call(at) + " for number " + n])].join(" or ") + ".");
    if (counted >= 0 && at >= 0) throw new Error("It is not clear what " + short(key) + " means, because " + quoted(things[counted].names[0]) + " has that number in its name: write " + call(counted) + " for that one, or " + call(at) + " for number " + n + ".");
    return byNumber(n);
  }
  if (named.length > 1) throw new Error("More than one " + what + here + " is called " + short(key) + ": write " + named.slice(0, 5).map(call).join(" or ") + ".");
  if (named.length) return named[0];
  const option = NUMBERS.find((k) => k === key.trim().replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()));
  const like = things.filter((t) => it.length > 2 && t.names.some((n) => bare(n).includes(it)));
  throw new Error("There is no " + what + " called " + short(key) + here + ": write its name as it stands in the table" + (numbers.length ? ", or its number" : ", or its address") + "." + (option ? " What holds for all of them goes on the command line, such as --weight 0.4." : like.length && like.length < 4 ? " Did you mean " + like.map((t) => (t.n === undefined ? "" : t.n + " ") + quoted(t.names[0], 60)).join(" or ") + "?" : ""));
}

/** One number by itself, as JSON has it or in quotes. */
const isLone = (x: unknown): x is number | string => typeof x === "number" || (typeof x === "string" && /^\s*[\d.,]+(e-?\d+)?\s*%?\s*$/i.test(x) && !/\d,\s*\d+[.,]/.test(x));

/** What stands behind a market's name in the file, as `plan` would have been given it. `common`: what was said for all of them, for what this one leaves open. */
export function saidOf(value: unknown, s: Pick<MarketSnapshot, "type" | "outcomes" | "above">, common: Pick<Typed, "weight" | "parentValue" | "unitValue"> = {}): Typed {
  const { note: _, ...said } = isRecord(value) ? keysOf(value, [...NUMBERS, "note"], "these numbers") : { own: value } as Record<string, unknown>;
  if (said.absolute !== undefined && typeof said.absolute !== "boolean") throw new Error('"absolute" is true or false, without quotes.');
  for (const key of ["own", "pd"]) {
    if (!isLone(said[key])) continue;
    const slot = mainSlot(s);
    if (slot === undefined) throw new Error("one number does not say which outcome is meant: " + (s.type === "multi-select" ? 'several can win here, so write the chance that each is among the winners, { "pd": { "0": 0.55 } }.' : 'write { "own": { "0": 0.4 } }, with the number of the outcome in front.'));
    said[key] = { [keyOf(slot, s.outcomes)]: said[key] };
  }
  const typed = typedOf({ said }, s.outcomes), hangs = s.above.length > 0;
  return { ...typed, weight: typed.weight ?? common.weight, ...(hangs && !typed.absolute ? { parentValue: typed.parentValue ?? common.parentValue, unitValue: typed.unitValue ?? common.unitValue } : {}) };
}

/** The chance of an option, which is a number alone. */
export function chanceOf(value: unknown): number {
  if (!isLone(value)) throw new Error("an option has one number, the chance that it wins in the end, such as 0.12.");
  return readPart(String(value));
}
