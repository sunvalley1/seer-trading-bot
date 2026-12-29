/**
 * The file of `fleet`: several markets that hang on one event, what somebody expects of each, and what would decide all of them at once.
 *
 * A market takes the options of `plan` as keys, so the same numbers mean the same in both. What would decide all of them (the vote is not
 * held, the report never comes) is said once. It goes into the numbers of every market here, and the commands that `fleet` prints carry
 * it along, because `trade` looks at one market and knows nothing of the others.
 */
import { keyOf, outcomeArg, part, withInvalid, type Typed } from "./estimate.js";
import { isRecord, namedTwice } from "./multi-select.js";
import { plain, readNumbers, readPart, short, slotOf, tidy } from "./view.js";

export interface FleetMarket {
  ref: string;
  chain?: string;
  note?: string;
  /** what `plan` would be given, by the names of its options without a dash */
  said: Record<string, unknown>;
  /** the outcome that wins when the common factor happens */
  ends?: string;
  /** its numbers have the common factor in them already */
  included: boolean;
}
export interface Common {
  label: string;
  chance: number;
  ends?: string;
}
export interface FleetFile {
  common?: Common;
  markets: FleetMarket[];
}

/** what a file looks like, for a usage line */
export const FILE_LOOKS = '{ "commonFactor": { "label": "the vote is not held", "probability": 0.04, "resolvesTo": "invalid" }, "markets": [{ "ref": "<link>", "own": { "0": 0.7, "invalid": 0.01 }, "weight": 0.4 }] }';
/** The keys that say what somebody expects of a market. */
export const NUMBERS = ["own", "pd", "pdFile", "none", "count", "invalid", "weight", "absolute", "parentValue", "unitValue", "pools"];
const texts = (x: unknown): string | undefined => (typeof x === "string" || typeof x === "number" ? String(x).trim() || undefined : undefined);

/** The keys of one part of the file, `parent-value` and `parentValue` both, and none that nobody knows. */
export function keysOf(x: Record<string, unknown>, known: readonly string[], where: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) {
    const key = k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    if (!known.includes(key)) throw new Error("Nobody knows what " + short(k) + " means in " + where + ": it can have " + known.join(", ") + ".");
    if (out[key] !== undefined) throw new Error(short(k) + " is there twice in " + where + ": give it once.");
    out[key] = v;
  }
  return out;
}

function share(name: string, x: unknown): number {
  try {
    return readPart(String(x ?? ""));
  } catch (e) {
    throw new Error(name + ": " + (e as Error).message);
  }
}

/** Throws one sentence that shows the right form when something in the file is missing or could mean something else. */
export function readFleet(text: string): FleetFile {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error("The file is not valid JSON (" + (e as Error).message.replace(/\.$/, "") + "): it has to look like " + FILE_LOOKS);
  }
  if (!isRecord(file) || !Array.isArray(file.markets) || !file.markets.length || !file.markets.every(isRecord)) throw new Error("The file has no list of markets: it has to look like " + FILE_LOOKS);
  if (namedTwice(text, file)) throw new Error("A name is in the file twice at the same place: give it one value.");
  const { commonFactor: c, markets } = keysOf(file, ["commonFactor", "markets"], "the file") as { commonFactor?: unknown; markets: Record<string, unknown>[] };
  let common: Common | undefined;
  if (c !== undefined) {
    if (!isRecord(c)) throw new Error('"commonFactor" has to look like { "label": "the vote is not held", "probability": 0.04, "resolvesTo": "invalid" }.');
    const { label, probability, resolvesTo } = keysOf(c, ["label", "probability", "resolvesTo"], '"commonFactor"'), chance = share("commonFactor.probability", probability);
    if (!texts(label)) throw new Error('"commonFactor" needs a "label": what would decide all of these markets at once, in a few words.');
    if (!(chance > 0 && chance < 1)) throw new Error("commonFactor.probability has to be more than 0 and less than 1, such as 0.04: leave commonFactor out when nothing can decide all of these markets at once.");
    common = { label: texts(label)!, chance, ends: texts(resolvesTo) };
  }
  return {
    common,
    markets: markets.map((m, i) => {
      const where = "market " + (i + 1), { ref, chain, note, resolvesTo, included, ...said } = keysOf(m, ["ref", "chain", "note", ...NUMBERS, "resolvesTo", "included"], where);
      if (typeof ref !== "string" || !ref.trim()) throw new Error("There is no \"ref\" in " + where + ': write the market\'s link or address, "ref": "<link>".');
      for (const [key, x] of Object.entries({ included, absolute: said.absolute })) if (x !== undefined && typeof x !== "boolean") throw new Error('"' + key + '" in ' + where + " is true or false, without quotes.");
      if ((resolvesTo !== undefined || included !== undefined) && !common) throw new Error('"' + (included === undefined ? "resolvesTo" : "included") + '" in ' + where + " is about a common factor, and the file has none: add \"commonFactor\", or leave it out.");
      return { ref: ref.trim(), chain: texts(chain), note: texts(note), said, ends: texts(resolvesTo), included: included === true };
    }),
  };
}

/** What was said about one market, as `plan` would have been given it. */
export function typedOf({ said }: Pick<FleetMarket, "said">, outcomes: readonly string[]): Typed {
  const names = outcomes.map(plain), slots = (key: string): string | undefined => {
    const x = said[key];
    if (Array.isArray(x)) {
      if (!x.includes(null)) return x.join(",");
      if (x.length !== names.length) throw new Error('"' + key + '" has ' + x.length + " places, and this market has " + names.length + ' outcomes with Invalid as the last: write only those you have a view on, such as { "2": 0.12 }.');
      return x.flatMap((v, i) => (v === null ? [] : [keyOf(i, outcomes) + "=" + String(v)])).join(",");
    }
    if (!isRecord(x)) return x === undefined ? undefined : String(x);
    return Object.entries(x).map(([k, v]) => {
      const slot = slotOf(plain(k), names);
      return (slot === "rest" ? slot : keyOf(slot, outcomes)) + "=" + String(v);
    }).join(","); // prettier-ignore
  };
  const text = (key: string) => (said[key] === undefined ? undefined : String(said[key]));
  return { own: slots("own"), pd: slots("pd"), pdFile: text("pdFile"), none: text("none"), count: text("count"), invalid: text("invalid"), weight: text("weight"), absolute: said.absolute === true, parentValue: text("parentValue"), unitValue: text("unitValue"), pools: text("pools") };
}

/** Which outcome wins in a market when the common factor happens. It is never guessed: taken for Invalid where it is "No", a hedge becomes the same bet once more. */
export function endsOn(m: Pick<FleetMarket, "ends">, common: Common, outcomes: readonly string[]): number {
  const ends = m.ends ?? common.ends;
  if (ends === undefined) throw new Error("The file does not say what wins here when " + short(common.label) + ' happens. Look it up in the rules of the market and write "resolvesTo": "invalid", or the number of an outcome.');
  return /^invalid$/i.test(ends) ? outcomes.length - 1 : outcomeArg(ends, outcomes);
}

/** Numbers in millionths, so that a complete list adds up to exactly 1 once it is typed again. What is not impossible stays possible. */
const text = (x: number): string => String(Math.max(x > 0 ? 1 : 0, Math.floor(1e6 * x + 1e-6)) / 1e6);

/**
 * The numbers with the common factor in them. They were given for the case that it does not happen. With the chance `c` it does, and then
 * `slot` gets everything: each number counts 1 - c, and `slot` gets c on top.
 */
export function withCommon(t: Typed, outcomes: readonly string[], several: boolean, { label, chance: c }: Common, slot: number): Typed {
  const last = outcomes.length - 1, included = ' and write "included": true.';
  if (t.absolute) throw new Error("With absolute numbers nobody can tell how likely the path to this market is when " + short(label) + ' happens: give them for the case that the path comes true, with "parentValue", or count the common factor in yourself' + included);
  if (t.pdFile !== undefined) throw new Error("A file with scenarios can hold the common factor: make it one of them, with the weight " + tidy(c) + "," + included);
  if (several) {
    if (slot !== last) throw new Error("Several outcomes can win here, and only a scenario can say that one of them wins alone: give a \"pdFile\" with the common factor as one of its scenarios," + included);
    const { numbers, rest } = t.pd!.includes("=") ? readNumbers(t.pd!, outcomes) : { numbers: [], rest: undefined }, inside = numbers[last];
    // chances of being among the winners are chances for the case that somebody wins, so only the number for Invalid changes
    const invalid = text((1 - c) * (inside ?? (t.invalid === undefined ? 0 : part("invalid", t.invalid))) + c);
    const pairs = [...numbers.flatMap((x, i) => (x === undefined || i === last ? [] : [keyOf(i, outcomes) + "=" + x])), ...(rest === undefined ? [] : ["rest=" + rest])];
    return { ...t, pd: inside === undefined ? t.pd : pairs.join(","), invalid };
  }
  const { numbers, rest } = readNumbers(withInvalid(t.own!, t.invalid, outcomes), outcomes), given = numbers.map((x, i) => x ?? (i === last ? undefined : rest)), total = given.reduce<number>((a, x) => a + (x ?? 0), 0);
  const all = given.every((x, i) => x !== undefined || i === last), by = total > 1 || (all && given[last] !== undefined) ? total : 1;
  // what a list with a number for every real outcome leaves to 1 is said about Invalid, see readShares()
  if (given[last] === undefined && slot === last) given[last] = all ? Math.max(0, 1 - total) : 0;
  if (given[slot] === undefined) throw new Error("When " + short(label) + " happens outcome " + slot + " wins here, and it has no number: give it one too, for the case that this does not happen.");
  const mixed = given.map((x, i) => (x === undefined ? undefined : text(((1 - c) * x) / by + (i === slot ? c : 0))));
  // the last one takes what rounding left, so that nothing has to be scaled later
  if (all && mixed[last] !== undefined) mixed[last] = text(1 - mixed.slice(0, last).reduce((a, x) => a + Number(x), 0));
  return { ...t, own: mixed.flatMap((x, i) => (x === undefined ? [] : [keyOf(i, outcomes) + "=" + x])).join(","), invalid: undefined };
}
