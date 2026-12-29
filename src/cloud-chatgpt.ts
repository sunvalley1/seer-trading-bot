/**
 * `npm run cloud -- chatgpt`: a ChatGPT sign-in for Astra and Sol on GitHub.
 *
 * It is one of its own, made in a folder that is deleted afterwards. The sign-in that Codex uses on this PC must not be copied
 * there: each of the two would renew it, and the one that comes second is signed out.
 *
 * Whoever has it can use the ChatGPT account, so it is never shown. It goes into the clipboard, and that is emptied afterwards.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ask, KEYBOARD } from "./ask.js";
import { aiEnv, findCli, install } from "./clis.js";
import { codexHome, readSignIn, type SignIn } from "./codex-sign-in.js";

/** The programs that put text into the clipboard, on Windows, a Mac and Linux. */
const COPY = process.platform === "win32" ? ["clip"] : process.platform === "darwin" ? ["pbcopy"] : ["wl-copy", "xclip -selection clipboard"];
const copied = (text: string): boolean => COPY.some((line) => spawnSync(line, { shell: true, input: text, stdio: ["pipe", "ignore", "ignore"], windowsHide: true, timeout: 20_000 }).status === 0);

export async function chatgpt(): Promise<number> {
  if (!KEYBOARD) throw new Error("This signs in to ChatGPT, so it needs you at the keyboard. Type it yourself in a terminal: npm run cloud -- chatgpt");
  const cli = await findCli("codex");
  if (!cli.run) throw new Error("Codex is " + (cli.broken === undefined ? "not on this computer" : "on this computer and does not start") + ", and the sign-in is made with it. Type: " + install("codex") + "      Then type again: npm run cloud -- chatgpt");
  console.log("This makes a ChatGPT sign-in for the bot on GitHub. Your browser opens: sign in there with the account whose plan the bot may use.\n");
  const home = mkdtempSync(path.join(os.tmpdir(), "codex-"));
  let made: SignIn;
  try {
    codexHome(home, undefined);
    const r = spawnSync(cli.run + " login", { shell: true, stdio: "inherit", env: { ...aiEnv(), CODEX_HOME: home } });
    if (r.status !== 0) throw new Error("The sign-in was not finished. To try again: npm run cloud -- chatgpt");
    try {
      made = readSignIn(readFileSync(path.join(home, "auth.json"), "utf8"));
    } catch {
      throw new Error("That was not a sign-in with a ChatGPT plan. To try again: npm run cloud -- chatgpt");
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (!copied(JSON.stringify(made))) throw new Error("The sign-in could not be put into the clipboard of this computer, so nothing was kept of it. Try it on another computer.");
  console.log("\nSigned in. The sign-in is in your clipboard now, as a long text. Whoever has it can use your ChatGPT account, so paste it only here:");
  console.log("  1. Open your copy of the bot on github.com, and there Settings > Secrets and variables > Actions.");
  console.log("  2. Is CODEX_AUTH_JSON in the list? Then click the pencil next to it. If not, click New repository secret and give it the name CODEX_AUTH_JSON.");
  console.log("  3. Click into the big box, press Ctrl+V, and save it with the green button.\n");
  await ask("When that is done, press Enter: ");
  copied(" ");
  console.log("The clipboard is empty again. If you use the clipboard history of Windows (Windows key + V), delete it there too.");
  console.log("The bot takes the new sign-in with its next run.");
  return 0;
}
