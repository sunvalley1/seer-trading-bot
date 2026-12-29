/** Questions to a person at the keyboard. An unattended run, or an AI assistant's shell, has none, and is never asked anything. */
import readline from "node:readline";
import { Writable } from "node:stream";

export const KEYBOARD = !!process.stdin.isTTY && !!process.stdout.isTTY;

/** Asks one thing. Several lines that are pasted together are one answer. `hidden`: nothing of what is typed is shown. Undefined when the person has gone (Ctrl+C). */
export function ask(question: string, hidden = false): Promise<string | undefined> {
  return new Promise((resolve) => {
    const nowhere = new Writable({ write: (_text, _how, next) => next() });
    const rl = readline.createInterface({ input: process.stdin, output: hidden ? nowhere : process.stdout, terminal: hidden || undefined });
    const lines: string[] = [];
    let timer: NodeJS.Timeout | undefined;
    let answered = false;
    const done = (answer: string | undefined) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      rl.close(); // comes back here by "close". That event must reach readline too, or the next question shows every letter twice
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    };
    rl.on("line", (l) => {
      lines.push(l);
      clearTimeout(timer);
      timer = setTimeout(() => done(lines.join(" ").trim()), 200);
    });
    rl.on("close", () => done(lines.length ? lines.join(" ").trim() : undefined));
    if (hidden) process.stdout.write(question);
    rl.setPrompt(question);
    rl.prompt();
  });
}

/** Asks until `read` takes the answer; what it throws is said. Enter alone gives `fallback`. Undefined when the person has gone. */
export async function askFor<T>(question: string, fallback: string, read: (text: string) => T, hidden = false): Promise<T | undefined> {
  for (;;) {
    const answer = await ask(question + (fallback ? " [" + fallback + "]" : "") + ": ", hidden);
    if (answer === undefined) return undefined;
    try {
      return read(answer || fallback);
    } catch (e) {
      console.log((e as Error).message);
    }
  }
}

/**
 * Has a person type a word before something that cannot be undone. Only somebody at a keyboard can: the scheduler or an AI's
 * shell has none, so neither can empty a wallet or read a key through a program that asks this first.
 */
export async function typed(word: string, what: string): Promise<boolean> {
  if (!KEYBOARD) {
    console.error(what + " needs a person at the keyboard: type this command yourself in a terminal. A program or an AI cannot do it, on purpose.");
    return false;
  }
  if ((await ask("Type " + word + " to go ahead (anything else stops): "))?.toUpperCase() === word) return true;
  console.log("Stopped. Nothing was done.");
  return false;
}

/** Runs a program's work, and says what went wrong in one line. */
export function finish(work: Promise<number>): void {
  work
    .catch((e: Error) => {
      console.error(e.message);
      return 2;
    })
    .then((code) => process.exit(code));
}
