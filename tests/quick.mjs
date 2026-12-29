/**
 * Runs the bot's TypeScript without translating it anew at every start. tsx does that, and it starts a second Node for each program and
 * asks another thread about each of its hundred files: on a busy PC a program took 18 seconds to begin, and some tests start hundreds.
 * Here the same esbuild makes the same JavaScript once for each version of a file, and it stays in the temporary folder.
 *
 * The copies of the code that tests make get this in place of tsx (packages() in code-copy.ts), unless a test is about the real start. For
 * the tests themselves see fast.mjs. It needs Node 22.15 or later.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// esbuild comes with tsx, and is found from there
const tsx = createRequire(createRequire(import.meta.url).resolve("tsx/package.json"));
const made = path.join(os.tmpdir(), "seer-made-" + tsx("esbuild/package.json").version + "-node" + process.versions.node);
let esbuild;

/** The JavaScript of a file. Its line numbers are those of the TypeScript for whoever asks for them (--enable-source-maps). */
function translated(file) {
  const text = readFileSync(file), at = path.join(made, createHash("sha256").update(path.basename(file) + "\n").update(text).digest("hex") + ".js");
  try {
    return readFileSync(at, "utf8");
  } catch {
    // it is not there yet
  }
  esbuild ??= tsx("esbuild");
  const { code } = esbuild.transformSync(text.toString("utf8"), { loader: "ts", format: "esm", target: "node" + process.versions.node, sourcefile: path.basename(file), sourcemap: "inline", sourcesContent: false });
  const own = at + "." + process.pid;
  mkdirSync(made, { recursive: true });
  writeFileSync(own, code);
  try {
    renameSync(own, at);
  } catch {
    rmSync(own, { force: true }); // another program has made the same one at this moment
  }
  return code;
}

/** The folder of packages from which viem is taken, whoever asks for it. */
let viem;
export const viemFrom = (packages) => void (viem = pathToFileURL(path.join(packages, "whoever.js")).href);

registerHooks({
  resolve(what, about, next) {
    // "./env.js" in a TypeScript file means env.ts; a test puts "?2" behind it to have a file once more, as it is at the beginning
    if (/^\.\.?\/.*\.js(\?.*)?$/.test(what) && /\.ts(\?.*)?$/.test(about.parentURL ?? "")) return next(what.replace(/\.js(?=\?|$)/, ".ts"), about);
    return next(what, viem && /^viem(\/|$)/.test(what) ? { ...about, parentURL: viem } : about);
  },
  load(url, about, next) {
    return /^file:.*\.ts(\?.*)?$/.test(url) ? { format: "module", source: translated(fileURLToPath(url)), shortCircuit: true } : next(url, about);
  },
});
