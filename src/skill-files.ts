/**
 * Which texts of the skill an AI needs for a market.
 *
 * SKILL.md is read first and holds for every market. What only one kind of market needs stands in a file beside it, and `npm run
 * market`, `npm run group` and the facts of a pass name that file together with the market: whoever does not know that there is one
 * takes the price of a number for a chance. What each kind goes wrong by most is said in the facts as well, in a sentence or two.
 */
import type { MarketType } from "./path.js";
import { list } from "./words.js";

export const SKILL_FOLDER = "skills/seer-trade-market/";

/** What a market can need besides SKILL.md: its file, and what the facts of a pass say of it in any case. */
const KINDS = {
  futarchy: {
    file: "kinds/futarchy.md",
    say: "A **futarchy proposal** is in scope. Its pools price an asset in money in the world of each answer, not the answers' chances. Its routes are `buy` and `sell` (`npm run plan` prints them), and a trade in the world of one answer is undone when another one wins.",
  },
  group: {
    file: "kinds/groups.md",
    say: "A **group** is in scope. Look at it with its own command before anything else, and plan all of it with one file of numbers. What you hold and risk in it counts together, and one good trade in it is better than ten small ones.",
  },
  "multi-select": {
    file: "kinds/several-winners.md",
    say: "A **multi-select** market is in scope: several outcomes can win, and each of k winners pays 1/k. Give each outcome the chance that it is among the winners. These chances do not add up to 1, so do not share out 1 among the outcomes. A price is lower than the chance behind it: whoever thinks that an outcome is more likely than the pools do has to give more than that chance, not only more than the price.",
  },
  number: {
    file: "kinds/number.md",
    say: "A market on a **number** is in scope. A price in it is the part of the range that UP or DOWN is expected to pay, not a chance.",
  },
  numbers: {
    file: "kinds/number.md",
    say: "A market on **several numbers** is in scope. A price in it is an expected share of the total, not a chance, and most of its outcomes can pay something.",
  },
  conditional: {
    file: "kinds/conditional.md",
    say: "A market that **counts only if** another one ends a certain way is in scope. Its prices are either for the case that this has come true, or for the whole path at once: what stands above them says which. Know which of the two your number is before you type it.",
  },
} as const;
export type Need = keyof typeof KINDS;

/** What a market needs, by what it asks and by whether it hangs on another one. A proposal's own text says what holds when it does. */
export function needsOf(type: MarketType | "futarchy" | undefined, hangs: boolean): Need[] {
  if (type === "futarchy") return ["futarchy"];
  const own: Need[] = type === "scalar" ? ["number"] : type === "multi-scalar" ? ["numbers"] : type === "multi-select" ? ["multi-select"] : [];
  return [...own, ...(hangs ? (["conditional"] as const) : [])];
}

/** The files for these needs, each once and in a fixed order. Where there are none SKILL.md has all of it. */
export function filesFor(needs: readonly Need[]): string[] {
  const files = (Object.keys(KINDS) as Need[]).filter((k) => needs.includes(k)).map((k) => SKILL_FOLDER + KINDS[k].file);
  return files.length ? [...new Set(files)] : [SKILL_FOLDER + "SKILL.md"];
}

/** The same as a line of a report. */
export const readLine = (needs: readonly Need[]): string => "READ     What to estimate here, and what goes wrong most: " + list(filesFor(needs));

/** What the facts of a pass say once for all markets with these needs. */
export const reminders = (needs: readonly Need[]): string[] => (Object.keys(KINDS) as Need[]).filter((k) => needs.includes(k)).map((k) => KINDS[k].say);
