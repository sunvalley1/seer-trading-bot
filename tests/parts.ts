/**
 * For a test file whose cases would take too long one after the other. It is run in parts, side by side: `const test = inParts(3)` in
 * <name>.test.ts gives it the first third of its cases, and <name>-2.test.ts and <name>-3.test.ts, which are three lines each, run the other
 * two. Every part is a program of its own and makes everything anew that stands in the file outside of its cases, so no case may need what
 * another one has left behind. To look for a case by its name, give Node all parts: --test-name-pattern="..." tests/<name>*.test.ts
 */
import { existsSync } from "node:fs";
import test from "node:test";

export function inParts(parts: number): typeof test {
  const part = Number(process.env.PART ?? 1), first = process.argv[1].replace(/-\d+(?=\.test\.ts$)/, "");
  for (let n = 2; n <= parts; n++) if (!existsSync(first.replace(/(?=\.test\.ts$)/, "-" + n))) throw new Error(first + " says that it has " + parts + " parts, and there is no file for part " + n + ".");
  let cases = 0;
  const some = (...how: Parameters<typeof test>) => (cases++ % parts === part - 1 ? test(...how) : undefined);
  return Object.assign(some, test) as typeof test;
}
