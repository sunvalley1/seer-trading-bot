/**
 * Markets where several outcomes can win: from the chance that a box is ticked to what its token is expected to pay.
 *
 * Every ticked box is paid the same share. With k boxes ticked each of their tokens pays 1/k; with none ticked Invalid is paid.
 * So a price is not the chance of being ticked, and the chances do not add up to 1. What adds up to 1 is
 *
 *   payout of box i = chance of i x the average of 1 / (1 + how many OTHERS are ticked)
 *
 * over all boxes, plus the chance that nothing is ticked. Many of these markets have a box for that ("No To All", "None"): it is ticked
 * only when nothing else is, so its chance follows from the others and is never asked for.
 *
 * Inside one scenario the boxes are ticked independently of each other. Things that happen together are said with two or three
 * scenarios: then each box is worth less and "none" is worth more.
 *
 * Own chances become own payouts here and then meet the prices like in every other market, bet by bet (view.ts). Mixing box by box
 * instead, each chance with the one its price implies, invents edges: an agent that says 1% for each of 33 boxes and pools that
 * say 2.9% for 11 of them and 0.06% for the others both mean 72% for "none", and the mix of the boxes says 78%. It also has no
 * answer where the pools leave no room for "nothing ticked", as in 4 of the 9 live markets of December 2026.
 */
import { NEVER_OR_ALWAYS, outcomesOf, pathNotes, plain, readNumbers, readPart, repeats, short, slotOf, tidy, type Said, type View } from "./view.js";

type Slots = (number | undefined)[];

/** What the agent expects, one place per outcome in each scenario. Undefined: nothing said; always so for the "none" box and for Invalid. */
export interface Ticks {
  /** the weights add up to 1 */
  scenarios: Array<{ weight: number; chances: Slots }>;
  /** the chance that the market ends as Invalid although something was ticked, or for whatever other reason */
  invalid?: number;
  /** The box that is ticked only when nothing else is. The number of Invalid itself says: there is no such box, and "nothing ticked" can happen. */
  none?: number;
  /** exactly so many boxes will be ticked, for sure */
  count?: number;
  notes: string[];
}

/** The chances that exactly 0, 1, 2, ... boxes are ticked, each box on its own. */
export function howMany(chances: readonly number[]): number[] {
  const d = [1];
  for (const p of chances) {
    d.push(0);
    for (let k = d.length - 1; k > 0; k--) d[k] = d[k] * (1 - p) + d[k - 1] * p;
    d[0] *= 1 - p;
  }
  return d;
}

/** What a token pays on average when its box is ticked: 1 / (1 + the number of others), for every box. */
export const shareIfTicked = (chances: readonly number[]): number[] => chances.map((_, i) => howMany(chances.filter((_, j) => j !== i)).reduce((sum, p, k) => sum + p / (1 + k), 0));

/** What each token is expected to pay with independent boxes, and the chance that nothing is ticked. Together they are exactly 1. */
export function payouts(chances: readonly number[]): { boxes: number[]; nothing: number } {
  const share = shareIfTicked(chances);
  return { boxes: chances.map((p, i) => p * share[i]), nothing: chances.reduce((rest, p) => rest * (1 - p), 1) };
}

/**
 * The way back: which chances make independent boxes worth `values`. chance = value / (what the token pays when ticked), and that
 * share falls as the other chances rise, so starting from chance = value the numbers climb to the only solution. There is none
 * when the values add up to 1 or more, and with less than a thousandth left for "nothing ticked" it hangs on the last digit of
 * the prices: then nothing is said.
 */
export function chancesFor(values: readonly number[]): number[] | undefined {
  return values.reduce((a, x) => a + x, 0) < 0.999 ? search(values, values) : undefined;
}
/** `sure`: the box that is always ticked. Then all boxes together pay exactly 1, also those that are only ticked `beside` them, and the values are scaled to that. */
function search(values: readonly number[], start: readonly number[], sure?: number, beside: readonly number[] = []): number[] {
  const total = values.reduce((a, x) => a + x, 0);
  let chances = [...start];
  for (let round = 0; round < 3000; round++) {
    const share = shareIfTicked([...chances, ...beside]), scale = sure === undefined ? 1 : (1 - beside.reduce((a, p, k) => a + p * share[values.length + k], 0)) / total;
    const next = values.map((v, i) => (i === sure ? 1 : Math.min(1, (v * scale) / share[i])));
    const moved = Math.max(...next.map((p, i) => Math.abs(p - chances[i])));
    chances = next;
    if (moved < 1e-9) break;
  }
  return chances;
}

/** `winners` shared among boxes in proportion to `weights`. No box wins twice: what one cannot take goes to the others. */
function spread(winners: number, weights: readonly number[]): number[] {
  const total = weights.reduce((a, w) => a + w, 0), parts = weights.map((w) => (total > 0 ? (winners * w) / total : winners / weights.length)), full = parts.map((x) => x >= 1);
  if (!full.includes(true)) return parts;
  const rest = spread(Math.max(0, winners - full.filter(Boolean).length), weights.filter((_, i) => !full[i]));
  return full.map((x) => (x ? 1 : rest.shift()!));
}

const boxesOf = (slots: number, none?: number): number[] => Array.from({ length: slots - 1 }, (_, i) => i).filter((i) => i !== none);

/**
 * What the pools say about each box: for a table, and for the boxes an agent said nothing about. Never to be traded on, because
 * the prices are scaled to 1 for it. For pools against the root collateral of a market that hangs on another one divide the prices by what the path is
 * worth first.
 *
 * Undefined when the prices do not say it: where "none of these" has no price of its own, or costs next to nothing. What the boxes leave to 1 can then be a
 * set that is cheap, or a box without a pool, and read as "nothing ticked" it makes the boxes look less likely than the pools think. One always ticked and two in
 * half of all cases are worth 0.5833 / 0.2083 / 0.2083. A fifth cheaper they look as if they were ticked in 0.62 / 0.27 / 0.27 of all cases, and whoever copies that sees a bet.
 */
export function chancesFromPrices(prices: View["prices"], o: { none?: number; count?: number } = {}): Slots | undefined {
  const last = prices.length - 1, none = o.none === last ? undefined : o.none, all = boxesOf(prices.length, none), boxes = all.filter((i) => prices[i]! > 0), bare = all.length - boxes.length;
  const total = prices.reduce<number>((a, p) => a + (p! > 0 ? p! : 0), 0);
  if (!o.count && !(none !== undefined && prices[none]! > 0)) return undefined;
  // so many winners there are for sure, so what the prices leave to 1 are the winners among the boxes without a pool
  const found = o.count ? spread(o.count, [...boxes.map((i) => prices[i]!), ...Array<number>(bare).fill(Math.max(0, 1 - total) / bare)]) : chancesFor(boxes.map((i) => prices[i]! / total));
  return found && prices.map((_, i) => (boxes.includes(i) ? found[boxes.indexOf(i)] : undefined));
}

/**
 * The boxes about which nothing was said although they have a number: it is the pool's price, typed back, or the chance behind it.
 *
 * A price is not a chance: ticked boxes share, so the chance behind it is higher. Taken at its word it makes "none" look cheap: on a live
 * market with boxes at 0.017, 0.061 and 0.064 it says 0.86 for a price of 0.74, and 30 boxes at 0.026 say 0.45 for 0.21.
 *
 * In whole cents 0.03 is the price 0.0262, and "rest=0.03" next to one real opinion is no opinion about the rest. A price scaled to add up to 1 is a
 * price too, and so is up to 5% less, because whoever leaves something for Invalid does not always say so: 0.441 / 0.147 at 0.45 / 0.15 says 0.48 for a "none" at 0.40.
 *
 * A real opinion can fit by accident, and then a note says how to write it. The other mistake costs money: with two boxes at 0.47 and "0.4 and 0.495" everything but
 * the second would be worth 0.60 and costs 0.53. By what the pools say about the second it is worth 0.28.
 * `path`: what he says that the path is worth. The prices were divided by it, and the ones on the screen were not, or by what the pools say: all of them together.
 */
function typedBack(ticks: Ticks, prices: View["prices"], given: number[], path?: number, behind?: Slots): { back: number[]; price: number[]; notes: string[] } {
  const total = prices.reduce<number>((a, p) => a + (p! > 0 ? p! : 0), 0), pooled = given.filter((i) => prices[i]! > 0);
  const is = (i: number, x: number | undefined, less = 0) => x !== undefined && ticks.scenarios.every(({ chances }) => repeats(chances[i]!, Math.min(x, Math.max(chances[i]!, (1 - less) * x))));
  const repeated = (factors: number[]) => pooled.filter((i) => factors.some((by) => is(i, by * prices[i]!, 0.05)));
  const plainly = repeated(path === undefined ? [1] : [1, path, 1 / total]), scaled = repeated([1 / total, (1 - (ticks.invalid ?? 0)) / total]);
  const chance = pooled.filter((i) => is(i, behind?.[i])), price = pooled.filter((i) => !chance.includes(i) && (plainly.includes(i) || scaled.includes(i)));
  const notes: string[] = [];
  if (chance.length) notes.push("For " + outcomesOf(chance) + " you gave the chance behind the pool's price. That was read as no view.");
  if (price.length) notes.push("For " + outcomesOf(price) + " you gave the pool's price" + (price.every((i) => plainly.includes(i)) ? "" : ", scaled to add up to 1,") + " as the chance, or up to 5% less. That was read as no view. A price is not the chance to win: winners share, so the chance behind it is higher. A view of your own has to differ by more than that, and a small one needs three decimals, such as 0.034.");
  return { back: [...chance, ...price], price, notes };
}

/** The highest chances that the prices of the boxes can mean. They mean them when something is ticked for sure, and then the box with the largest price always is. `chances`: what the agent says, for the boxes without a pool. */
function atMost(prices: Slots, none: number | undefined, chances: Slots): Slots {
  const all = boxesOf(prices.length, none), pooled = all.filter((i) => prices[i]! > 0), values = pooled.map((i) => prices[i]!), top = Math.max(...values);
  const found = search(values, values.map((v) => v / top), values.indexOf(top), all.filter((i) => !pooled.includes(i)).map((i) => chances[i] ?? 0));
  return prices.map((_, i) => found[pooled.indexOf(i)]);
}

/**
 * The own numbers for `worthOf` in view.ts: `{ prices, weight, ...ownPayouts(ticks, prices) }`, and `notes` to print.
 *
 * Boxes without a chance stay without a view, and so do those whose chance only repeats the pool. How often they are ticked still
 * matters for what the others pay, and that is taken from the pools; `follows` is then what they are worth if the given chances
 * are right. Where the prices do not say it (`chancesFromPrices`), such a box is taken both ways: at the highest chance its price can mean, and at the price
 * itself, the lowest (`literal`), and every bet is worth the smaller of the two. A box without a pool needs a chance: nothing else says how likely it is.
 *
 * `parentValue`: only for pools against the root collateral of a market that hangs on another one, what one token of the path is expected
 * to pay. The chances are those once the path has come true; there is no other way to say them, because boxes share.
 */
export function ownPayouts(ticks: Ticks, prices: View["prices"], parentValue?: number): Said {
  const path = parentValue ?? 1, onPath = parentValue === undefined ? [] : pathNotes(prices, parentValue), pooled = prices.map((p) => (p === undefined ? undefined : p / path));
  const none = ticks.none === prices.length - 1 ? undefined : ticks.none, given = boxesOf(prices.length, none).filter((i) => ticks.scenarios.every((s) => s.chances[i] !== undefined));
  // the pools have one number for a box; with several scenarios it stands next to the average of his
  const mean = pooled.map((_, i) => (given.includes(i) ? ticks.scenarios.reduce((a, s) => a + s.weight * s.chances[i]!, 0) : undefined));
  const behind = chancesFromPrices(pooled, { none, count: ticks.count }), { back, price, notes } = typedBack(ticks, pooled, given, parentValue, behind), said = given.filter((i) => !back.includes(i));
  // Without a price for "none of these" the prices do not say how likely the boxes are. Counted at its price, the lowest chance, a box looks unlikely, and another one with
  // a real number is worth more next to it than it should be. That goes for a box that was left out, and for one that was given its price: both say the same.
  const open = behind || ticks.count || !said.length ? [] : boxesOf(prices.length, none).filter((i) => pooled[i]! > 0 && !given.includes(i));
  // read as one more box, a "No" at 0.80 under a name nobody recognized would be ticked together with the others
  if (open.length && ticks.none === undefined) throw new Error("Say which outcome means \"none of these\" (--none <number>), or --none invalid if there is no such outcome: without it nobody can tell how likely the outcomes are that you left out (" + outcomesOf(open) + ").");
  const highest = behind ?? (said.length ? atMost(pooled, none, mean) : undefined), pools = behind ?? (price.length + open.length ? highest?.map((p, i) => (price.includes(i) || open.includes(i) ? p : undefined)) : undefined);
  // whoever takes his number for a price means the opposite of what it says
  const against = said.filter((i) => mean[i]! > prices[i]! && mean[i]! < highest![i]!), listed = against.length > 5 ? "" : against.map((i) => tidy(highest![i]!)).join(", ");
  if (against.length)
    notes.push("For " + outcomesOf(against) + " your chance is higher than the price, but winners share what is paid, so the pools " + (behind ? "think" : "may think") + " that " + (against.length > 1 ? "they win" : "it wins") + " more often than the price says" +
      (listed && ": in " + (behind ? "" : "up to ") + listed + " of all cases") + ". Yours " + (behind ? "counts" : "can count") + " as a view against " + (against.length > 1 ? "them" : "it") + ". If you mean the opposite, give a higher chance.");
  const side = (said: number[], pools?: Slots, guess = false): Pick<Said, "own" | "follows"> => {
    const { own, follows } = ticks.count ? fromCount(ticks, ticks.count, pooled, none, given, said, parentValue !== undefined) : fromChances(ticks, prices.length, none, given, said, pools, guess), times = (xs: Slots): Slots => xs.map((x) => (x === undefined ? undefined : x * path));
    return follows ? { own: times(own), follows: times(follows) } : { own: times(own) };
  };
  if (open.length) notes.push("The pools do not say how likely " + outcomesOf(open) + (open.length > 1 ? " are. They count" : " is. It counts") + " at the lowest or at the highest chance the price can mean, whichever is worse for the bet. If you have a view on " + (open.length > 1 ? "them, give each" : "it, give it") + " a chance.");
  const main = side(said, pools), left = none === undefined ? undefined : main.own[none];
  // nobody typed this number, and it is traded on
  if (left! > 1.01 * prices[none!]!) notes.push("Your chances leave " + tidy(left!) + " for outcome " + none + ", which wins only when nothing else does, and its price is " + tidy(prices[none!]!) + ". So they count as a view for it. If you do not mean that, the other chances are too low.");
  let literal = behind && said.length && back.length ? side(given, behind) : undefined;
  if (!behind && pools) {
    // A price that was typed as the chance is taken at its word here, and a box that was left out stands at its lowest chance, and once more at its highest: one of the boxes
    // without a view can be likely and another one not, so each is sold at the most that it pays in any of the three cases
    const [low, high] = [pooled, pools].map((at) => side(said, at.map((p, i) => (open.includes(i) ? p : undefined)), true));
    literal = { own: low.own, follows: low.follows?.map((x, i) => (x === undefined ? undefined : Math.max(x, high.follows?.[i] ?? 0, main.follows?.[i] ?? 0))) };
  }
  return { ...main, ...(literal ? { literal } : {}), ...(parentValue === undefined ? {} : { wholePath: true as const }), notes: [...notes, ...onPath] };
}
/**
 * The payouts when exactly `count` boxes win. Each winner pays 1/count, so no box is worth more than that, and the winners that the chances in
 * `said` leave are shared among the others as the pools have them. At 0.30 / 0.30 / 0.35 / 0.05 with two winners and "0.1 and 0.2 for the first two"
 * 1.7 winners are left: the third gets 1 and not 1.49 of them, and a set minus the others is worth 0.50 and not 0.74.
 */
function fromCount(ticks: Ticks, count: number, pooled: Slots, none: number | undefined, given: number[], said: number[], onPath: boolean): Pick<Said, "own" | "follows"> {
  const own: Slots = pooled.map(() => undefined), follows: Slots = pooled.map(() => undefined), boxes = boxesOf(pooled.length, none), others = boxes.filter((i) => !said.includes(i)), sure = 1 - (ticks.invalid ?? 0);
  if (!said.length) return { own };
  const add = (xs: Slots) => xs.reduce<number>((a, x) => a + (x ?? 0), 0), price = (i: number) => (pooled[i]! > 0 ? pooled[i]! : undefined);
  // rounded chances still have to make payouts that add up to 1
  const all = given.length === boxes.length, scenarios = ticks.scenarios.map(({ weight, chances }) => ({ weight, chances, by: all ? add(given.map((i) => chances[i])) : Math.max(count, add(given.map((i) => chances[i]))) }));
  for (const { weight, chances, by } of scenarios) for (const i of said) own[i] = (own[i] ?? 0) + (weight * sure * chances[i]!) / by;
  // what the prices leave to 1 belongs to the boxes without a pool. On a path it can also be that the path fails, and then the others are worth more.
  const bare = others.filter((i) => price(i) === undefined).length, gap = onPath ? 0 : Math.max(0, 1 - add(pooled.map((_, i) => price(i))) - add(said.map((i) => (price(i) === undefined ? own[i] : 0))));
  for (const { weight, chances, by } of scenarios) {
    const left = count * Math.max(0, 1 - add(said.map((i) => chances[i])) / by);
    spread(left, others.map((i) => price(i) ?? gap / bare)).forEach((x, k) => (follows[others[k]] = (follows[others[k]] ?? 0) + (weight * sure * x) / count));
  }
  if (ticks.invalid !== undefined) own[pooled.length - 1] = ticks.invalid;
  if (none !== undefined) own[none] = 0;
  return others.length ? { own, follows } : { own };
}
/**
 * The payouts that follow from the chances of the boxes in `said`. The other boxes in `given` have one that only repeats the pool, and the pools' own word about them comes first.
 * `guess`: the other boxes stand at the lowest chance. "Nothing ticked" is then as likely as it can be, and where Invalid is paid for it, the number for Invalid is not all that it is worth.
 */
function fromChances(ticks: Ticks, slots: number, none: number | undefined, given: number[], said: number[], pools: Slots | undefined, guess: boolean): Pick<Said, "own" | "follows"> {
  const last = slots - 1, boxes = boxesOf(slots, none), invalid = ticks.invalid ?? 0, all = given.length === boxes.length, own: Slots = Array<number | undefined>(slots).fill(undefined);
  if (!said.length) return { own };
  if (ticks.invalid !== undefined && !(guess && none === undefined)) own[last] = invalid;
  // boxes with a pool come here only with a chance, a price or what the pools say
  const unknown = boxes.filter((i) => !given.includes(i) && pools?.[i] === undefined), several = unknown.length > 1;
  if (unknown.length) throw new Error("No pool says how likely " + outcomesOf(unknown) + (several ? " are" : " is") + ", and what the others pay depends on it: give " + (several ? "each of them" : "it") + " a chance, " + unknown[0] + "=<part of 1>" + (ticks.none === undefined ? ", and say which outcome means \"none of these\" if there is one (--none <number>)" : "") + ".");
  const worth = own.map(() => 0);
  let nothing = 0;
  for (const s of ticks.scenarios) {
    const p = payouts(boxes.map((i) => (said.includes(i) ? s.chances[i]! : pools?.[i] ?? s.chances[i]!)));
    boxes.forEach((i, k) => (worth[i] += s.weight * (1 - invalid) * p.boxes[k]));
    nothing += s.weight * p.nothing;
  }
  if (none !== undefined) worth[none] = (1 - invalid) * nothing;
  // The box may be there under a name nobody recognized, such as "No". Read as one more box at 0.90 next to another at 0.05 it is worth 0.8775 instead
  // of 0.90, and a bet against it looks good at 0.93. From 2% down the mistake is smaller than the least gain of a trade.
  else if (ticks.none === undefined && nothing > 0.02)
    throw new Error("With these chances nothing at all is ticked in " + tidy(100 * nothing) + "% of all cases, and then Invalid is paid: name the outcome that means \"none of these\" (--none <number>), or say --none invalid if there is no such outcome.");
  else worth[last] = (1 - invalid) * nothing;
  worth[last] += invalid;
  for (const i of said) own[i] = worth[i];
  // What is left for "none" and for Invalid is a view only when every box has a chance that means something. Where a box has no pool the chances
  // behind the other prices are too high, by what the pools leave for that box, and "none" would get it too.
  if (all && (said.length === given.length || boxes.every((i) => pools?.[i] !== undefined))) {
    if (none !== undefined) own[none] = worth[none];
    if (none === undefined || ticks.invalid !== undefined) own[last] = worth[last];
  }
  return said.length === boxes.length ? { own } : { own, follows: worth.map((x, i) => (own[i] === undefined ? x : undefined)) };
}

// ---------------------------------------------------------------- reading what an agent types

/** The outcome that stands for "none of these", when its name says so beyond doubt. It has been the first and the last one, and "No" alone or "No changes" can be an answer like any other: then somebody has to say it. */
export function findNone(outcomes: readonly string[]): number | undefined {
  const hits = outcomes.slice(0, -1).flatMap((name, i) => (/^(none|none of (the|these|them|those)\b.*|no to all|no default to any)$/i.test(plain(name)) ? [i] : []));
  return hits.length === 1 ? hits[0] : undefined;
}

export interface TicksOptions {
  /** see `Ticks.none`; `findNone` guesses it */
  none?: number;
  count?: number;
  /** the chance of Invalid, when it was given on its own */
  invalid?: number;
}

/** The boxes that need a chance, once the options make sense. */
function boxesFor(outcomes: readonly string[], { none, count, invalid }: TicksOptions): number[] {
  const last = outcomes.length - 1;
  if (none !== undefined && !(Number.isInteger(none) && none >= 0 && none <= last)) throw new Error('The outcome that means "none of these" has to be one of number 0 to ' + last + ".");
  const boxes = boxesOf(outcomes.length, none);
  if (count !== undefined && !(Number.isInteger(count) && count >= 1 && count <= boxes.length)) throw new Error("How many outcomes win has to be a whole number from 1 to " + boxes.length + ".");
  if (invalid !== undefined && !(invalid >= 0 && invalid <= 1)) throw new Error("The chance of Invalid has to be a part of 1, such as 0.02.");
  return boxes;
}

function checked(ticks: Ticks, outcomes: readonly string[], boxes: number[]): Ticks {
  const { none, count, scenarios } = ticks, last = outcomes.length - 1;
  for (const [k, { chances }] of scenarios.entries()) {
    const where = scenarios.length > 1 ? " in scenario " + (k + 1) : "";
    if (none !== undefined && none !== last && chances[none] !== undefined) throw new Error(short(plain(outcomes[none])) + " wins only when nothing else is ticked, so its chance follows from the others: leave it out" + where + ".");
    if (count) {
      const sum = boxes.reduce((a, i) => a + (chances[i] ?? 0), 0), open = boxes.filter((i) => chances[i] === undefined).length;
      if (open && sum < count - open - 0.02) throw new Error("Exactly " + count + " outcomes win and you left out only " + open + ", so your chances have to add up to at least " + (count - open) + ", and they add up to " + tidy(sum) + where + ".");
      if (sum > count * 1.02 || (!open && sum < count * 0.98)) throw new Error("Exactly " + count + " outcome" + (count === 1 ? " wins" : "s win") + ", so all chances together have to be " + count + ", and yours add up to " + tidy(sum) + where + ".");
    }
  }
  if (scenarios.some((s) => boxes.some((i) => s.chances[i] === 0 || s.chances[i] === 1))) ticks.notes.push(NEVER_OR_ALWAYS);
  return ticks;
}

/** Chances of being ticked: pairs (`3=0.12,7=0.05,rest=0.001,invalid=0.05`), or a list with one for each outcome except "none" and Invalid. They do not have to add up to anything. */
export function readChances(typed: string, outcomes: readonly string[], o: TicksOptions = {}): Ticks {
  const last = outcomes.length - 1, none = o.none, boxes = boxesFor(outcomes, o);
  const read = readNumbers(typed, outcomes, { slots: boxes, are: "outcomes that need a chance (all but " + (none !== undefined && none !== last ? short(plain(outcomes[none])) + " and " : "") + "Invalid)" });
  if (read.numbers[last] !== undefined && o.invalid !== undefined) throw new Error("The chance of Invalid was given twice: give it once.");
  const chances = read.numbers.map((p, i) => (i === last ? undefined : p ?? (i === none ? undefined : read.rest)));
  return checked({ scenarios: [{ weight: 1, chances }], invalid: read.numbers[last] ?? o.invalid, none, count: o.count, notes: [] }, outcomes, boxes);
}

const FILE = '{ "invalid": 0.05, "scenarios": [{ "weight": 0.9, "rest": 0.001, "pd": { "3": 0.12 } }, { "weight": 0.1, "rest": 0.02, "pd": { "3": 0.6 } }] }';
export const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function part(x: unknown, what: string): number {
  if (typeof x !== "number") throw new Error(what + " is " + (x === undefined ? "missing" : short(JSON.stringify(x)) + ", not a number") + ": write a part of 1 such as 0.12, without quotes.");
  try {
    return readPart(String(x));
  } catch (e) {
    throw new Error(what + ": " + (e as Error).message);
  }
}
function only(x: Record<string, unknown>, fields: string[], where: string): void {
  const odd = Object.keys(x).find((k) => !fields.includes(k));
  if (odd !== undefined) throw new Error("Nobody knows what " + short(odd) + " means " + where + ": it can have " + fields.join(", ") + ".");
}

/** JSON keeps the last of two equal names and says nothing. Every string with a colon behind it is a name. */
export function namedTwice(text: string, read: unknown): boolean {
  const written = [...text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].filter((m) => m[1]).length;
  const kept = (x: unknown): number => (isRecord(x) || Array.isArray(x) ? Object.values(x).reduce<number>((a, v) => a + kept(v), isRecord(x) ? Object.keys(x).length : 0) : 0);
  return written > kept(read);
}

/** A file with scenarios. In each of them every box needs a chance, by name or number under "pd" or through "rest". */
export function readScenarios(json: string, outcomes: readonly string[], o: TicksOptions = {}): Ticks {
  const last = outcomes.length - 1, names = outcomes.map(plain), boxes = boxesFor(outcomes, o);
  const text = json.replace(/^\uFEFF/, "");
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error("The file with the scenarios is not valid JSON (" + (e as Error).message.replace(/\.$/, "") + "): it has to look like " + FILE + ".");
  }
  if (!isRecord(file) || !Array.isArray(file.scenarios) || !file.scenarios.length || !file.scenarios.every(isRecord)) throw new Error("The file has no list of scenarios: it has to look like " + FILE + ".");
  if (namedTwice(text, file)) throw new Error("A name is in the file twice at the same place: give it one number.");
  only(file, ["invalid", "scenarios"], "in the file");
  if (file.invalid !== undefined && o.invalid !== undefined) throw new Error("The chance of Invalid was given twice: give it once, in the file or on its own.");
  const scenarios = file.scenarios.map((s: Record<string, unknown>, k) => {
    const where = "in scenario " + (k + 1);
    only(s, ["weight", "rest", "pd"], where);
    if (s.pd !== undefined && !isRecord(s.pd)) throw new Error('"pd" ' + where + ' has to be a list of names with their chances, such as { "3": 0.12 }.');
    const rest = s.rest === undefined ? undefined : part(s.rest, '"rest" ' + where);
    const chances: Slots = names.map(() => undefined);
    for (const [name, value] of Object.entries(s.pd ?? {})) {
      const slot = slotOf(plain(name), names);
      if (slot === "rest" || slot === last) throw new Error(short(name) + " does not belong under pd " + where + ": write it " + (slot === "rest" ? "next to pd" : 'as "invalid" at the top of the file') + ".");
      if (chances[slot] !== undefined) throw new Error("Outcome " + slot + " (" + short(names[slot]).slice(1, -1) + ") was given twice " + where + ": give it one number.");
      chances[slot] = part(value, short(name) + " " + where);
    }
    for (const i of boxes) chances[i] ??= rest;
    const missing = boxes.find((i) => chances[i] === undefined);
    if (missing !== undefined) throw new Error("Outcome " + missing + " (" + short(names[missing]).slice(1, -1) + ") has no chance " + where + ': name it under pd, or add "rest" for all that you do not name.');
    return { weight: part(s.weight, '"weight" ' + where), chances };
  });
  const sum = scenarios.reduce((a, s) => a + s.weight, 0);
  if (Math.abs(sum - 1) > 0.02) throw new Error("The weights of the scenarios are their chances, so they have to add up to 1, and yours add up to " + tidy(sum) + ".");
  return checked({ scenarios: scenarios.map((s) => ({ ...s, weight: s.weight / sum })), invalid: file.invalid === undefined ? o.invalid : part(file.invalid, '"invalid"'), none: o.none, count: o.count, notes: [] }, outcomes, boxes);
}
