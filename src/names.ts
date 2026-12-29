/**
 * The names of markets and outcomes come from whoever made the market. They are shown to people and to an AI that trades, so
 * nothing in them may hide, turn the text around or begin a new line.
 */

// Nobody sees these: marks that turn the direction of the text, fillers of no width, and two whole alphabets of invisible letters
// (variation selectors and tags), which an AI reads and a person does not. Half of a pair of surrogates is no letter either.
const INVISIBLE = /[\p{Cf}\p{Cs}\p{Co}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2065\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

/** The text without what nobody can see in it. */
export const visible = (raw: string): string => raw.replace(INVISIBLE, "");

/** A market's name, or any text from a site or a contract, made safe to print: one line, no control characters. Anyone can create a market with any name. */
export function cleanName(raw: string, max = 200): string {
  const t = visible(raw).replace(/\p{Cc}/gu, " ").replace(/\\"/g, '"').replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "..." : t;
}

// capital and small letters of the Cyrillic and Greek alphabets, and below them the ones of ours that they look like
const THEIRS = "\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0406\u0408\u0405\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u04bb\u0501\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7\u03bf\u03bd\u03b1\u03c1\u03ba";
const OURS = "ABEKMHOPCTYXIJSaeopcyxijshdABEZHIKMNOPTYXovapk";
/** A name as it looks: two names with the same looks cannot be told apart by a person. For comparing only, never to be shown. */
export const looksLike = (raw: string): string => [...cleanName(raw, Infinity).normalize("NFKC")].map((c) => OURS[THEIRS.indexOf(c)] ?? c).join("").toLowerCase();

/** The same inside a sentence of ours: in quotes that the name cannot close, so that nobody takes its words for ours. */
export const quoted = (raw: string, max = 80): string => '"' + cleanName(raw, max).replace(/["\u201C-\u201F\u00AB\u00BB\u2033\u2036\u275D\u275E\u301D-\u301F\uFF02]/g, "'") + '"';

/** The same for a list from which somebody picks one: the names that would read alike when they are cut are written in full. */
export function quotedApart(names: readonly string[], max: number): string[] {
  const short = names.map((n) => quoted(n, max));
  return short.map((s, i) => (short.filter((x) => x === s).length > 1 ? quoted(names[i], 300) : s));
}
