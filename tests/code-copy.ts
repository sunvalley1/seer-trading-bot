/**
 * The code in a temporary folder, with a .env, agents/, markets.json and queue of its own, so that a test can run the real
 * commands without touching this folder's. What they inherit is made for the test too: no wallet, agent, key folder or
 * Codex sign-in of this PC. Call remove() in a test.after().
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import node, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pause } from "../src/lock.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = path.join(REPO, "node_modules");

/**
 * For src/redeem-sweep.ts of a copy: nothing is settled, and no index is asked. NO_INDEX=1: nobody can say it; COLLECT=<market>: that one is
 * settled; WON=<chain><wallet>: this wallet has won something there. SPECK=1: it is less than a cent.
 */
export const NOTHING_SETTLED = `export const toCollect = async (_client: unknown, chain: number, wallet: string) => ({
  found: process.env.COLLECT || process.env.WON === chain + wallet.toLowerCase() ? [{ market: process.env.COLLECT, name: "Will it rain?", expected: "2.0000", ...(process.env.SPECK ? { speck: true } : {}) }] : [],
  worthless: [],
  missed: process.env.NO_INDEX ? [{ what: "which settled markets the wallet holds", why: "Seer's public index did not answer: HTTP 503", later: true }] : [],
});
`;

/** Deletes a folder of a test. The links in it go first, and only they: what they lead to is real, such as the node_modules of this repository. */
export function removeFolder(dir: string): void {
  const unlink = (folder: string): void => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (e.isSymbolicLink()) unlinkSync(path.join(folder, e.name));
      else if (e.isDirectory()) unlink(path.join(folder, e.name));
    }
  };
  if (existsSync(dir)) unlink(dir);
  // a program that is just ending still has a file open, and rmSync's own maxRetries does not wait for that (Node 24 on Windows)
  for (let tries = 1; ; tries++) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      if (tries === 60) throw e;
      pause(250);
    }
  }
}

/** What is started as tsx, or loaded as it, in a copy. */
function standIn(tsx: string): void {
  const quick = JSON.stringify(pathToFileURL(path.join(REPO, "tests", "quick.mjs")).href);
  mkdirSync(path.join(tsx, "dist"), { recursive: true });
  writeFileSync(path.join(tsx, "package.json"), JSON.stringify({ name: "tsx", type: "module", exports: { ".": "./dist/loader.mjs", "./*": "./*" } }));
  // what a test loads into a program before it begins is no part of the copy, and gets the same viem all the same
  writeFileSync(path.join(tsx, "dist", "loader.mjs"), 'import path from "node:path";\nimport { viemFrom } from ' + quick + ';\nviemFrom(path.join(import.meta.dirname, "..", ".."));\n');
  // the script is what was started, for itself too
  writeFileSync(path.join(tsx, "dist", "cli.mjs"), 'import "./loader.mjs";\nimport path from "node:path";\nimport { pathToFileURL } from "node:url";\nprocess.argv.splice(1, 1);\nprocess.argv[1] = path.resolve(process.argv[1]);\nawait import(pathToFileURL(process.argv[1]).href);\n');
}

/**
 * What a copy's node_modules is linked to: the packages of this repository, but viem in a few files instead of 500, and in place of tsx
 * what quick.mjs has. To open so many files and to translate a hundred is nearly all that a program does before it begins to work, and some
 * tests start a hundred programs. It is the same code, made once for each version of viem, and it stays in the temporary folder.
 * `real`: with tsx itself, for a test about how a program starts and ends, and in a Node that does not have what quick.mjs needs.
 */
export function packages(real = false): string {
  real ||= !("registerHooks" in node);
  const viem = JSON.parse(readFileSync(path.join(PACKAGES, "viem", "package.json"), "utf8")) as { version: string; exports: Record<string, { import: string }> };
  // the parts of it that the bot names
  const parts = [...new Set(readdirSync(path.join(REPO, "src")).flatMap((f) => [...readFileSync(path.join(REPO, "src", f), "utf8").matchAll(/from "viem(\/[\w-]+)?"/g)].map((m) => "." + (m[1] ?? ""))))].sort();
  const temp = realpathSync.native(os.tmpdir());
  const done = path.join(temp, "seer-packages-" + createHash("sha256").update(JSON.stringify([PACKAGES, viem.version, parts, real, readFileSync(fileURLToPath(import.meta.url), "utf8")])).digest("hex").slice(0, 16));
  if (existsSync(done)) return path.join(done, "node_modules");
  // several test files may be here at the same moment: each makes its own, and the first that is ready gives it the name
  const own = mkdtempSync(path.join(temp, "seer-packages-new-")), to = path.join(own, "node_modules");
  mkdirSync(path.join(to, "viem"), { recursive: true });
  for (const p of readdirSync(PACKAGES)) if (p !== "viem" && (real || p !== "tsx") && !p.startsWith(".")) symlinkSync(path.join(PACKAGES, p), path.join(to, p), "junction");
  writeFileSync(path.join(to, ".package-lock.json"), "{}"); // what npm writes last: all is there (scripts/start.mjs)
  if (!real) standIn(path.join(to, "tsx"));
  const file = (part: string) => part.slice(2) || "index";
  const { buildSync } = createRequire(path.join(PACKAGES, "tsx", "package.json"))("esbuild") as { buildSync(how: object): void };
  // all parts in one go, so that they share what they have in common: an error that one makes is known to the others
  buildSync({ entryPoints: Object.fromEntries(parts.map((p) => [file(p), path.join(PACKAGES, "viem", viem.exports[p].import)])), bundle: true, splitting: true, format: "esm", platform: "node", external: ["ws", "isows"], outdir: path.join(to, "viem"), outExtension: { ".js": ".mjs" }, logLevel: "error" });
  writeFileSync(path.join(to, "viem", "package.json"), JSON.stringify({ name: "viem", version: viem.version, type: "module", exports: Object.fromEntries(parts.map((p) => [p, "./" + file(p) + ".mjs"])) }));
  try {
    renameSync(own, done);
  } catch (e) {
    if (!existsSync(done)) throw e;
    removeFolder(own);
  }
  return path.join(done, "node_modules");
}

/** `name` is how the folder's name begins, for a test about names. `tsx`: its programs are started by tsx itself. */
export function codeCopy(name = "seer-copy-", { tsx = false } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), name)));
  for (const f of ["src", "package.json", "PASS.md"]) cpSync(path.join(REPO, f), path.join(root, f), { recursive: true });
  symlinkSync(packages(tsx), path.join(root, "node_modules"), "junction");
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir)$/i.test(k)));
  // from another folder on purpose: nothing may depend on where it was started
  const how = (script: string, args: string[], env: Record<string, string>, before?: string) =>
    [process.execPath, [...[path.join(root, "node_modules", "tsx", "dist", "loader.mjs"), ...(before ? [path.join(REPO, "tests", before)] : [])].flatMap((f) => ["--import", pathToFileURL(f).href]), path.join(root, "src", script + ".ts"), ...args], { cwd: os.tmpdir(), env: { ...system, HOME: root, USERPROFILE: root, SEER_BOT_HOME: path.join(root, "keys"), ...env }, windowsHide: true }] as const;
  return {
    root,
    write(file: string, text: string): void {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    },
    /** Runs src/<script>.ts of the copy. `before` is a file of tests/ that is loaded into the same process first. */
    run(script: string, args: string[] = [], env: Record<string, string> = {}, before?: string): { status: number | null; out: string; err: string } {
      const [node, line, options] = how(script, args, env, before);
      const r = spawnSync(node, line, { ...options, encoding: "utf8", timeout: 120_000 });
      return { status: r.status, out: r.stdout, err: r.stderr };
    },
    /** The same while this process goes on, which it must when it is itself the endpoint that the program asks. Nobody is at the keyboard. */
    start(script: string, args: string[] = [], env: Record<string, string> = {}, before?: string): Promise<{ status: number | null; out: string; err: string }> {
      const [node, line, options] = how(script, args, env, before);
      return new Promise((done, fail) => {
        const child = spawn(node, line, { ...options, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
        let out = "", err = "";
        child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
        child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
        child.once("error", fail).once("close", (status) => done({ status, out, err }));
      });
    },
    remove: () => removeFolder(root),
  };
}
