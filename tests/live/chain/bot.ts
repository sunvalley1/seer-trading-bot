/**
 * A bot under test: a copy of this repository's code in a temporary folder, with a wallet made for it, an empty key folder, and
 * the test chain in place of every endpoint. The code in the copy is what ships; nothing in it knows that this is a test.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keys, type ChainId } from "./endpoints.js";
import { person, type Person } from "./person.js";

export interface BotOptions {
  chain: ChainId;
  /** how much of the chain's root collateral (sDAI, sUSDS) and of its gas money it gets */
  cash?: string;
  gas?: string;
  /** settings, as in .env; an empty one is taken away */
  env?: Record<string, string>;
  /** another working copy of this repository whose code is to be tested; without it, this one */
  code?: string;
  /** a folder with code in it that the test has made itself, and how it is taken away again */
  folder?: { root: string; write: (file: string, text: string) => void; remove: () => void };
}
export interface Ran {
  /** the exit code; null when it took too long, or the test chain was stopped, and it was ended */
  status: number | null;
  /** only when Node itself aborted at the end (status 3221226505): the exit code that the program had given */
  meant?: number;
  /** everything it printed */
  out: string;
  seconds: number;
}

/**
 * With this exit code Node aborts on Windows when process.exit() comes while it still compiles the WebAssembly of its fetch for the
 * second time: soon after the first few answers. A program that starts another one gets it in place of the real exit code. It
 * happens to the bot without this tool just the same, so it is not hidden here, only said.
 */
const ABORTED = 3221226505;
/** what Node prints then, or what a program says that has started another one */
const ABORT = /UV_HANDLE_CLOSING|\b3221226505\b/;

const HERE = fileURLToPath(new URL("../../..", import.meta.url));
const PRELOAD = pathToFileURL(fileURLToPath(new URL("./preload.mjs", import.meta.url))).href;

/** The environment that puts a program on the test chain. Nothing of this PC's own goes in: no wallet, no agent, no key folder; and no page opens in its browser. */
export function onTestChain(url: string, folder: string): Record<string, string> {
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir)$/i.test(k))) as Record<string, string>;
  return { ...system, HOME: folder, USERPROFILE: folder, SEER_BOT_HOME: path.join(folder, "keys"), BRIDGE_NO_BROWSER: "1", SEER_TEST_CHAIN: url, NODE_OPTIONS: "--import=" + PRELOAD };
}

/** A new wallet in a new copy of the code. It has no money yet: `net.bot()` makes one and gives it some. */
export async function makeBot(url: string, o: Pick<BotOptions, "chain" | "env" | "code" | "folder">) {
  // that copy's own helper: it copies the code it belongs to
  const { codeCopy } = (await import(pathToFileURL(path.join(path.resolve(o.code ?? HERE), "tests", "code-copy.ts")).href)) as typeof import("../../code-copy.js");
  const { root: folder, write, remove: removeFolder } = o.folder ?? codeCopy();
  const running = new Map<Promise<Ran>, () => void>();
  let runs = 0;
  const key: Hex = generatePrivateKey();
  keys.add(key.slice(2));
  const address: Address = privateKeyToAccount(key).address;
  // the signer page gets a port of its own: at the usual one a bot that is at work on this PC may be waiting for a yes
  const page = String(20_000 + Math.floor(Math.random() * 20_000));
  const env: Record<string, string> = { ...onTestChain(url, folder), BOT_MODE: "budget", LIQUIDITY_WALLET: address, PRIVATE_KEY: key, CHAIN_ID: String(o.chain), SIGNER_PORT: page, ...o.env };
  return {
    folder,
    address,
    key,
    /** what every run gets; change it to change the settings */
    env,
    /** a file in the bot's folder, such as "markets.json" */
    write,
    /** Ends what still runs, then removes the folder: one that is in use cannot be removed. */
    async remove(): Promise<void> {
      for (const end of running.values()) end();
      await Promise.allSettled(running.keys());
      try {
        removeFolder();
      } catch (e) {
        if (existsSync(path.join(folder, "node_modules"))) throw e; // still linked to the real one: nothing here may follow that
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // Windows lets go of an ended program's folder a moment later
      }
    },
    /**
     * Runs `npm run <name> -- <args>` of the copy, or a file such as "src/trade-run.ts". The argument `me` is the wallet's address.
     * Many legs take minutes: `minutes` is the limit. `print` gets the text as it comes. `answers` and `refuses` are what the
     * person of approve mode does (person.ts); without `answers` the program finds nobody at the keyboard.
     */
    run(name: string, args: string[] = [], o: Person & { env?: Record<string, string>; minutes?: number; print?: (text: string) => void; signal?: AbortSignal } = {}): Promise<Ran> {
      const scripts = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")).scripts as Record<string, string>;
      // "tsx src/queue.ts", or in newer code "node node_modules/tsx/dist/cli.mjs src/queue.ts"
      const command = name.endsWith(".ts") ? [name] : /\btsx(?:\/dist\/cli\.mjs)? (.+)$/.exec(scripts[name] ?? "")?.[1].split(" ");
      if (!command) throw new Error('package.json has no script "' + name + '" that a test can run.');
      const began = Date.now();
      let end = () => {};
      let ended = false;
      const ran = new Promise<Ran>((done, fail) => {
        const exit = path.join(folder, ".exit-" + ++runs);
        const all: Record<string, string> = { ...env, ...(o.answers ? { SEER_TEST_KEYBOARD: "1" } : {}), ...o.env, SEER_TEST_EXIT: exit };
        // whatever settings a test gives: no program of the bot runs without the walls
        if (!all.NODE_OPTIONS?.includes(PRELOAD)) all.NODE_OPTIONS = [all.NODE_OPTIONS, "--import=" + PRELOAD].filter(Boolean).join(" ");
        // tsx inside the process: its command line would be a second one that waits for the first
        const child = spawn(process.execPath, ["--import", pathToFileURL(path.join(folder, "node_modules", "tsx", "dist", "loader.mjs")).href, ...command, ...args.map((a) => (a === "me" ? address : a))], { cwd: folder, env: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== "")), windowsHide: true, stdio: [o.answers ? "pipe" : "ignore", "pipe", "pipe"] });
        let out = "";
        const human = person(o, key, url, (line) => (line === undefined ? child.stdin?.end() : child.stdin?.write(line + "\n")));
        child.stdin?.on("error", () => {}); // it ended while something was typed
        for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding("utf8").on("data", (text: string) => {
          out += text;
          o.print?.(text);
          human.heard(text, out);
        });
        // with everything it started: a trade that goes on alone would still be talking to the chain
        end = () => {
          if (child.exitCode !== null) return void [child.stdout, child.stderr].forEach((s) => s?.destroy()); // it is over, and its number may be another program's by now
          ended = true;
          if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
          else child.kill("SIGKILL");
        };
        const limit = setTimeout(end, (o.minutes ?? 15) * 60_000);
        o.signal?.addEventListener("abort", end);
        child.on("error", fail).on("close", (status) => {
          clearTimeout(limit);
          human.gone();
          const meant = status === ABORTED && existsSync(exit) ? Number(readFileSync(exit, "utf8")) : undefined;
          rmSync(exit, { force: true });
          if (status === ABORTED || ABORT.test(out)) {
            const which = status === ABORTED ? "this program. It had given exit code " + (meant ?? "(unknown)") + "; what you see instead is " : "a program that this one had started, which then saw no exit code but ";
            const why = "\nTEST CHAIN: Node itself aborted while it ended " + which + ABORTED + ". That is a fault of Node on Windows, when process.exit() comes soon after a few answers to fetch. It happens without the test chain, too.\n";
            out += why;
            o.print?.(why);
          }
          done({ status: ended ? null : status, ...(meant === undefined ? {} : { meant }), out, seconds: (Date.now() - began) / 1000 });
        });
      });
      running.set(ran, end);
      return ran.finally(() => running.delete(ran));
    },
  };
}
export type Bot = Awaited<ReturnType<typeof makeBot>>;
