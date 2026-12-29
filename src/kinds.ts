/**
 * What a market is, in words: a few everyday ones for a person, and exact ones for the AI that puts money on it.
 *
 * Everything goes by the slot, never by a name: slot 0 of a number market is DOWN even where the market calls it something else, and
 * the last slot is Invalid. Names were written by strangers, so they stand in quotes that they cannot close.
 */
import { formatUnits } from "viem";
import type { MarketInfo } from "./market-view.js";
import { quoted } from "./names.js";
import { typeOf, type Asked } from "./path.js";
import { count } from "./words.js";

export interface Words {
  /** "yes/no", "one of 12 answers" */
  short: string;
  /** what one token pays when the market settles */
  pays: string;
}

/** The two ends of a number market's range. */
export const rangeOf = (m: Pick<Asked, "low" | "high">): [low: string, high: string] => [formatUnits(m.low, 18), formatUnits(m.high, 18)];

/** What an ordinary market pays. */
export function wordsOf(m: Pick<Asked, "type" | "outcomes" | "low" | "high">): Words {
  const answers = m.outcomes.slice(0, -1), n = answers.length;
  const invalid = "; if the answer is Invalid only the last one, Invalid, pays 1";
  if (m.type === "multi-scalar") return { short: count(n, "number") + ", each paid by its share of the total", pays: "several numbers, not chances: a token of an outcome pays that outcome's number divided by the sum of all " + n + " numbers; only if all are 0 or Invalid does the last one, Invalid, pay 1" };
  if (m.type === "scalar") {
    const [low, high] = rangeOf(m), [down, up] = answers.map((a) => quoted(a));
    return { short: "a number from " + low + " to " + high, pays: "a number from " + low + " to " + high + ": " + up + " (outcome 1) pays (answer - " + low + ") / (" + high + " - " + low + ") and " + down + " (outcome 0) the rest; at or below " + low + " " + down + " pays 1, at or above " + high + " " + up + " pays 1" + invalid };
  }
  if (m.type === "multi-select") return { short: "any of " + count(n, "answer") + " can win", pays: "multi-select: several of the " + n + " answers can be right, and each of k right ones pays 1/k, not 1; if none is right, or the answer is Invalid, only the last one, Invalid, pays 1" };
  if (m.type !== "categorical") return { short: "a kind of market this bot does not know", pays: "this bot does not know what this kind of market pays" };
  const yesNo = n === 2 && /^yes$/i.test(answers[0].trim()) && /^no$/i.test(answers[1].trim());
  return { short: yesNo ? "yes/no" : "one of " + count(n, "answer"), pays: (yesNo ? "yes/no" : "one of " + n + " answers wins") + ": the right answer pays 1 and all others 0" + invalid };
}

/** The same from what MarketView says of a market. */
export const marketWords = (m: Pick<MarketInfo, "outcomes" | "templateId" | "questionsIds" | "lowerBound" | "upperBound">): Words =>
  wordsOf({ type: typeOf(Number(m.templateId), m.questionsIds.length), outcomes: [...m.outcomes], low: m.lowerBound, high: m.upperBound });

/**
 * The answer of a market that has settled, for whoever had a bet in it. Undefined where no single one has won: a number pays both of its ends a
 * part, a total is shared, and in a multi-select several can be right.
 */
export function winnerOf(m: Pick<MarketInfo, "outcomes" | "templateId" | "questionsIds" | "payoutNumerators">): string | undefined {
  const type = typeOf(Number(m.templateId), m.questionsIds.length), paid = m.outcomes.flatMap((_, i) => ((m.payoutNumerators[i] ?? 0n) > 0n ? [i] : []));
  if (paid.length !== 1 || (type !== "categorical" && type !== "multi-select")) return undefined;
  return paid[0] === m.outcomes.length - 1 ? "Invalid" : quoted(m.outcomes[paid[0]], 120);
}

export function proposalWords(s: { answers: readonly string[]; asset: { symbol: string }; money: { symbol: string }; hasInvalidSlot: boolean }): Words {
  return {
    short: "futarchy proposal, " + s.asset.symbol + " priced in " + s.money.symbol,
    pays: "FUTARCHY proposal: each answer's pool prices " + s.asset.symbol + " in " + s.money.symbol + " in the world where that answer wins, not the chance that it wins; answers " + s.answers.map((x, i) => i + " " + quoted(x)).join(", ") + (s.hasInvalidSlot ? "" : " (an Invalid answer pays No)"),
  };
}

/**
 * What has to happen in the market above for a market that hangs on this slot to pay anything, and how much of its result it then
 * pays: to go after "only if". Only one answer that wins leaves the whole result. A part of a prize, of a range or of a total
 * multiplies it.
 */
export function onlyIf(above: Pick<Asked, "type" | "outcomes" | "low" | "high" | "name" | "market">, slot: number): string {
  const it = quoted(above.name, 120) + " (`" + above.market + "`)", outcome = quoted(above.outcomes[slot] ?? "?");
  if (slot === above.outcomes.length - 1 && above.outcomes.length > 2) return it + " ends as Invalid";
  if (above.type === "futarchy") return outcome + " wins in the proposal " + it;
  if (above.type === "multi-select") return outcome + " is one of the right answers in the multi-select market " + it + ", and with k right answers there it pays 1/k of its own result";
  if (above.type === "multi-scalar") return outcome + " gets a share of the total in " + it + ", and then it pays that share of its own result";
  if (above.type !== "scalar") return outcome + " is the answer in " + it;
  const [low, high] = rangeOf(above), size = "(" + high + " - " + low + ")";
  return slot
    ? "the number in " + it + " is above " + low + ", and then it pays (number - " + low + ") / " + size + " of its own result, all of it from " + high + " up"
    : "the number in " + it + " is below " + high + ", and then it pays (" + high + " - number) / " + size + " of its own result, all of it from " + low + " down";
}
