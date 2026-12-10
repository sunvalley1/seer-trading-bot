/**
 * Writes settings into this folder's .env without disturbing anything else in it (comments, other keys). Used by
 * `npm run setup` and `npm run wallet -- new`. No secret is ever written here: the bot key lives elsewhere (botkey.ts).
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ENV_FILE = path.join(ROOT, ".env");

/** Sets each key to its value: in place where the key is already there, appended where it is not. */
export function setEnvValues(values: Record<string, string>, file = ENV_FILE): void {
  if (!existsSync(file) && existsSync(path.join(ROOT, ".env.example"))) copyFileSync(path.join(ROOT, ".env.example"), file);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const done = new Set<string>();
  const lines = text.split(/\r?\n/).map((l) => {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (!m || !(m[1] in values)) return l;
    done.add(m[1]);
    return m[1] + "=" + values[m[1]];
  });
  for (const [k, v] of Object.entries(values)) if (!done.has(k)) lines.push(k + "=" + v);
  writeFileSync(file, lines.join("\n").replace(/\n*$/, "\n"));
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
}
