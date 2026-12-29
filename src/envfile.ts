/**
 * Writes settings into this folder's .env without disturbing anything else in it (comments, other keys). Used by
 * `npm start` and `npm run setup`. No secret is ever written here: the bot key lives elsewhere (botkey.ts).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { known } from "./changed.js";
import { holdsKey, OWN_SETTINGS, writtenInEnv } from "./env.js";
import { openable, replaceFile, withLock } from "./lock.js";
import { ROOT } from "./paths.js";
import { list } from "./words.js";

export const ENV_FILE = path.join(ROOT, ".env");
/** Whether anybody has started the bot in this folder yet. Before that there is nothing to tell about it. */
export const isSetUp = (): boolean => existsSync(ENV_FILE) || !!process.env.BOT_MODE?.trim();
/** Somebody may type this in a clone of their copy on GitHub, where the bot works without this PC. A second one that is started here would trade, too. */
export const NOT_SET_UP = "The bot has not been started in this folder yet. To start it: npm start\nIf yours runs on GitHub, do not start it here, too. The page of its newest run says what it does (CLOUD.md).";

/** For whoever has written a private key into .env, where it never belongs: the AIs work in this folder and can read all of it. */
export function keyInEnv(): string | undefined {
  // a link may well have a long number in it
  const names = [...OWN_SETTINGS].filter(([, value]) => holdsKey(value) && !/^https?:/i.test(value)).map(([name]) => name);
  return names.length ? list(names) + " in .env " + (names.length > 1 ? "look like private keys" : "looks like a private key") + ", and the AIs that trade can read that file. Take " + (names.length > 1 ? "them" : "it") + " out of there, and move what is in " + (names.length > 1 ? "their wallets" : "its wallet") + " to another one" : undefined;
}

/** Sets each key to its value: in place where the key is already there, appended where it is not. */
export function setEnvValues(values: Record<string, string>, file = ENV_FILE): void {
  withLock(file, () => {
    const example = path.join(ROOT, ".env.example");
    const from = existsSync(file) ? file : existsSync(example) ? example : undefined;
    const text = from ? openable(from, () => readFileSync(from, "utf8").replace(/^\uFEFF/, "")) : "";
    const done = new Set<string>();
    const lines = text.trimEnd().split(/\r?\n/).map((l) => {
      const m = l.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (!m || !(m[1] in values)) return l;
      done.add(m[1]);
      return m[1] + "=" + values[m[1]];
    });
    for (const [k, v] of Object.entries(values)) if (!done.has(k)) lines.push(k + "=" + v);
    const write = () => replaceFile(file, lines.join("\n") + "\n");
    if (file === ENV_FILE) known(values, existsSync(file) ? openable(file, writtenInEnv) : {}, write);
    else write();
  });
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
}
