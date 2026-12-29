/**
 * What `npm start` runs first. It is the first thing typed on a new PC, and without this an old Node, or an `npm install` that was
 * forgotten or broken off, ends in a page of errors that tell a person nothing. The work itself is done by src/start.ts.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (name) => new URL("../node_modules/" + name, import.meta.url);
const tsx = at("tsx/dist/cli.mjs");
// npm writes the first of these when all the rest is there, and so do yarn and pnpm with theirs
const installed = [".package-lock.json", ".yarn-integrity", ".modules.yaml"].some((name) => existsSync(at(name)));
const node = process.versions.node;
// What was typed is not repeated: a key may have been pasted there by mistake. Without the two dashes in the middle an option
// reaches this program only as a variable that npm sets (src/options.ts).
const more = process.argv.length > 2 || ["market", "markets", "mode", "wallet", "agents", "bankroll", "max_trade", "max_daily", "times", "chain"].some((name) => process.env["npm_config_" + name]);
const again = more ? "type the same line again as now, with all that stands in it" : "type again: npm start";
const missing =
  Number(node.split(".")[0]) < 20 ? "This bot needs Node.js 20 or newer, and this PC has " + node + ". Get the newest one at https://nodejs.org, then " + again
  // where npm is told to leave out what is only for programmers (NODE_ENV=production), it leaves out what starts the bot, too
  : !installed || !existsSync(tsx) ? "One step comes before this one. Type: npm install" + (installed ? " --include=dev" : "") + "\nWhen it is done, " + again
  : undefined;
if (missing) {
  console.error(missing);
  process.exit(1);
}
process.argv.splice(1, 1, fileURLToPath(tsx), fileURLToPath(new URL("../src/start.ts", import.meta.url)));
await import(tsx.href);
