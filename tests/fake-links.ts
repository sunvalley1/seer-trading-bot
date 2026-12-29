/**
 * Seer's sites for a copy of the code: a link that a test names here stands for the markets the test says, and nobody is asked.
 * All others go the usual way.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ResolvedMarket } from "../src/market-ref.js";

const STAND_IN = `import { appendFileSync, readFileSync } from "node:fs";
import { MarketRefError, resolveMarkets as others, type ResolveOptions } from "./market-ref-sites.js";
export * from "./market-ref-sites.js";
export async function resolveMarkets(ref: string, opts?: ResolveOptions) {
  const is = JSON.parse(readFileSync(new URL("../links.json", import.meta.url), "utf8"))[ref];
  if (!is) return others(ref, opts);
  appendFileSync(new URL("../links-asked.txt", import.meta.url), ref + "\\n");
  if (is.no) throw new MarketRefError(is.no, is.later);
  return is.markets;
}
`;

export function fakeLinks(root: string) {
  const src = (name: string) => path.join(root, "src", name);
  const [links, asked] = [path.join(root, "links.json"), path.join(root, "links-asked.txt")];
  renameSync(src("market-ref.ts"), src("market-ref-sites.ts"));
  writeFileSync(src("market-ref.ts"), STAND_IN);
  writeFileSync(links, "{}");
  const say = (link: string, is: object) => writeFileSync(links, JSON.stringify({ ...JSON.parse(readFileSync(links, "utf8")), [link]: is }));
  return {
    means: (link: string, markets: ResolvedMarket[]): void => say(link, { markets }),
    /** it cannot be traded, or (`later`) something does not answer: the sentence for the person */
    fails: (link: string, no: string, later = false): void => say(link, { no, later }),
    /** the links that were looked up so far */
    asked: (): string[] => (existsSync(asked) ? readFileSync(asked, "utf8").split("\n").filter(Boolean) : []),
  };
}
