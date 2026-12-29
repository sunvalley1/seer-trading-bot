/**
 * For tests/site.test.ts, loaded before tests/market-ref.test.ts: writes every text that the bot's reader of links is given there into
 * the file SEEN_REFS, one per line. So the web page is tried with the same examples, also with those that are added later.
 */
import { writeFileSync } from "node:fs";
import { register } from "node:module";

const seen = new Set();
globalThis.seenRef = (how, text) => void seen.add(JSON.stringify([how, text]));
process.on("exit", () => writeFileSync(process.env.SEEN_REFS, [...seen].join("\n")));
const hook = `export async function load(url, context, next) {
  const r = await next(url, context);
  if (!/\\/src\\/market-ref\\.ts(\\?|$)/.test(url)) return r;
  // TypeScript or what tsx has made of it, whichever of the two hooks comes first
  return { ...r, source: String(r.source).replace(/function (readRef|splitRefs|looksLikeMarketRef)\\(text(: string)?\\)(: [\\w\\[\\]]+)? ?\\{/g, '$& globalThis.seenRef("$1", text);') };
}`;
register("data:text/javascript," + encodeURIComponent(hook));
