/** Runs a piece of code in several processes at the same moment, as four agents and a person's own command may. */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOADER = pathToFileURL(path.join(REPO, "node_modules", "tsx", "dist", "loader.mjs")).href;

/**
 * `code` is JavaScript in which `it` is everything src/<file>.ts exports and `n` the number of the process, from 0. All of
 * them have loaded that file before any begins. Returns what each has printed.
 */
export async function atOnce(count: number, file: string, code: string, env: Record<string, string> = {}): Promise<string[]> {
  const kids = Array.from({ length: count }, (_, n) => {
    const src = "const it = await import(" + JSON.stringify(pathToFileURL(path.join(REPO, "src", file + ".ts")).href) + "); const n = " + n + ";" + 'console.log("ready"); await new Promise((go) => process.stdin.once("data", go)); process.stdin.destroy(); ' + code;
    const kid = spawn(process.execPath, ["--import", LOADER, "--input-type=module", "-e", src], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let out = "";
    const ready = new Promise<void>((ok) => kid.stdout.on("data", (d) => ((out += d), out.startsWith("ready") && ok())));
    const done = new Promise<string>((ok, no) => kid.on("error", no).on("close", (code) => (code === 0 ? ok(out.replace(/^ready\r?\n/, "").trim()) : no(new Error("process " + n + " ended with " + code)))));
    return { kid, ready, done };
  });
  await Promise.race([Promise.all(kids.map((k) => k.ready)), Promise.all(kids.map((k) => k.done))]); // the second only ends first when one of them failed
  for (const { kid } of kids) kid.stdin.write("go\n");
  return Promise.all(kids.map((k) => k.done));
}
