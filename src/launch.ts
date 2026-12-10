/**
 * Starts one of this repository's commands as `npm run <name> -- <args>` would, but directly: Node running tsx on
 * the script. No shell and no npm in between, so no quoting surprises, fewer processes for Windows to start, and
 * none of the warning Node prints when a shell is given arguments.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS: Record<string, string> = { trade: "trade-run.ts", unwind: "unwind.ts", redeem: "redeem.ts", queue: "queue.ts", pass: "pass.ts" };

/** ["run", "-s", "trade", "--", ...args] -> [node, [tsx's cli, src/trade-run.ts, ...args]] */
export function direct(npmArgs: string[]): [string, string[]] {
  const dash = npmArgs.indexOf("--");
  const name = (dash < 0 ? npmArgs : npmArgs.slice(0, dash)).filter((a) => a !== "run" && !a.startsWith("-"))[0];
  const script = SCRIPTS[name];
  if (!script) throw new Error("no script for npm run " + name);
  return [process.execPath, [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), path.join(ROOT, "src", script), ...(dash < 0 ? [] : npmArgs.slice(dash + 1))]];
}
