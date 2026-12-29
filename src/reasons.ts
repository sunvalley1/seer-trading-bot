/**
 * The options that say why a trade is worth it and how much may be risked on it. `plan` takes them and prints them into every command,
 * and `trade` judges by them. Whatever keeps a trade for later has to keep them with it, or nobody judges that trade again.
 */
import type { Args } from "./args.js";
import { isText, readCommand, saysSomething, scenariosIn, SIZING, TYPED, typedIn } from "./estimate.js";
import { PROPOSAL, saysSomething as saysOfCases } from "./futarchy-bet.js";

/** For readCommand(). */
export const REASONS = {
  lists: [...TYPED.lists, ...PROPOSAL.lists],
  values: [...TYPED.values, ...PROPOSAL.values, ...SIZING, "usd"],
  flags: [...TYPED.flags, "use-held"],
};

/** All that `trade` can be told, for readCommand(): also for whoever reads its words once more, such as the record of one that broke off. */
export const TRADE = {
  lists: REASONS.lists,
  values: [...REASONS.values, "account", "expect-account", "outcome", "route", "size", "slippage", "signer"],
  flags: [...REASONS.flags, "allow-add", "dry-run", "yes", "no-batch"],
};

/** Without the spaces and the line ends that make a file easy to read. */
function short(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json));
  } catch {
    return json; // whoever reads the numbers says what is wrong with it
  }
}
/** Those that were given, as the words to start `trade` with, today or later and on this machine or another. So instead of the name of a file with scenarios it is what stands in it. */
export const reasonsIn = (args: Args): string[] => [
  ...[...REASONS.lists, ...REASONS.values].flatMap((name) => (args[name] === undefined ? [] : ["--" + name, name === "pd-file" ? short(scenariosIn(String(args[name]))) : String(args[name])])),
  ...REASONS.flags.flatMap((name) => (args[name] === true ? ["--" + name] : [])),
];

/** Whether anybody can judge by them if a trade is worth it. `futarchy`: a proposal is judged by other numbers. */
export const giveNumbers = (words: readonly string[] | undefined, futarchy = false): boolean => {
  const args = readCommand(words ?? [], REASONS);
  return futarchy ? saysOfCases(args) : saysSomething(typedIn(args));
};

/** Windows starts no program with more than 32,767 letters, and the signs that it needs around some of them count, too. */
const MOST_LETTERS = 16_000;
/**
 * What is wrong with words that were kept as reasons, undefined when nothing is. Where others can write too, more could stand there, such as
 * an endpoint of their own, and it would go into a command that sends; or the name of a file, and what is in it could be told to everybody.
 */
export function oddReasons(words: unknown): string | undefined {
  if (!Array.isArray(words) || !words.every((w) => typeof w === "string")) return "its reasons are no list of words";
  if (words.reduce((n, w) => n + w.length + 1, 0) > MOST_LETTERS) return "its reasons are longer than " + MOST_LETTERS + " letters";
  if (words.some((w) => /\p{C}/u.test(w))) return "its reasons have signs in them that nobody sees";
  try {
    const { _: loose, ...given } = readCommand(words, REASONS), all = [...REASONS.lists, ...REASONS.values, ...REASONS.flags] as string[], other = [...loose, ...Object.keys(given).filter((k) => !all.includes(k)).map((k) => "--" + k)];
    if (other.length) return "among its reasons is " + JSON.stringify(other[0].slice(0, 60)) + ", which is none";
    return given["pd-file"] === undefined || isText(String(given["pd-file"])) ? undefined : "its reasons name a file, and not what is in it";
  } catch (e) {
    return "its reasons cannot be read: " + (e as Error).message.slice(0, 200);
  }
}
