import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { ask, askFor } from "../src/ask.js";

/** Answers each question as it appears, the way a terminal does; the work sees nobody any more when the answers are used up. */
async function atTheKeyboard<T>(answers: string[], work: () => Promise<T>): Promise<{ result: T; screen: string }> {
  const real = { stdin: Object.getOwnPropertyDescriptor(process, "stdin")!, stdout: Object.getOwnPropertyDescriptor(process, "stdout")!, log: console.log };
  const keyboard = Object.assign(new PassThrough(), { isTTY: true });
  const screen = Object.assign(new PassThrough(), { isTTY: true, columns: 200, rows: 50 });
  let shown = "";
  screen.setEncoding("utf8").on("data", (d: string) => {
    shown += d;
    if (/: $/.test(d.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""))) setTimeout(() => (answers.length ? keyboard.write(answers.shift()!) : keyboard.end()), 20);
  });
  Object.defineProperty(process, "stdin", { value: keyboard, configurable: true });
  Object.defineProperty(process, "stdout", { value: screen, configurable: true });
  console.log = (line: string) => void (shown += line + "\n");
  try {
    return { result: await work(), screen: shown.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "") };
  } finally {
    Object.defineProperty(process, "stdin", real.stdin);
    Object.defineProperty(process, "stdout", real.stdout);
    console.log = real.log;
  }
}

test("one question after the other, and what is typed is shown once each time", async () => {
  const { result, screen } = await atTheKeyboard(["one\r", "two\r", "three\r"], async () => [await ask("A: "), await ask("B: "), await ask("C: ")]);
  assert.deepEqual(result, ["one", "two", "three"]);
  assert.match(screen, /A: one\s+B: two\s+C: three\s*$/);
});

test("what has to stay a secret is not shown while it is typed, and the next question is an ordinary one", async () => {
  const words = (text: string) => {
    if (text === "bad") throw new Error("Not those.");
    return text;
  };
  const { result, screen } = await atTheKeyboard(["bad\r", "tulip river\r", "yes\r"], async () => [await askFor("The words", "", words, true), await ask("Go on: ")]);
  assert.deepEqual(result, ["tulip river", "yes"]);
  assert.ok(!/bad|tulip|river/.test(screen), screen);
  assert.match(screen, /The words: \s*Not those\.\s+The words: \s+Go on: yes\s*$/);
});

test("lines that are pasted together are one answer", async () => {
  const { result } = await atTheKeyboard(["https://a.example/1\rhttps://a.example/2\r"], () => ask("Links: "));
  assert.equal(result, "https://a.example/1 https://a.example/2");
});

test("Enter alone takes what is in the brackets, a wrong answer is asked for again, and nobody there is no answer", async () => {
  const number = (text: string) => {
    if (!/^\d+$/.test(text)) throw new Error('"' + text + '" is not a number.');
    return Number(text);
  };
  const { result, screen } = await atTheKeyboard(["\r", "abc\r", "7\r"], async () => [await askFor("How many", "5", number), await askFor("And now", "", number), await askFor("Last", "1", number)]);
  assert.deepEqual(result, [5, 7, undefined]);
  assert.match(screen, /How many \[5\]: /);
  assert.match(screen, /"abc" is not a number\./);
});
