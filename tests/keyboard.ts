/**
 * Load this into a command before it starts (code-copy.ts): somebody sits at its keyboard, and types what TYPED says when asked: one text each time, or the next of
 * several with a | between them. With ANSWERS_WHEN, a file, they are away meanwhile: ASKED is written when the question stands there, and they answer once that file is there.
 */
import { existsSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";

const keyboard = Object.assign(new PassThrough(), { isTTY: true });
Object.defineProperty(process, "stdin", { value: keyboard, configurable: true });
Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
const write = process.stdout.write.bind(process.stdout), texts = (process.env.TYPED ?? "").split("|");
process.stdout.write = ((text: string | Uint8Array, ...rest: never[]) => {
  if (/[:\]] $/.test(String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""))) {
    const { ASKED, ANSWERS_WHEN } = process.env;
    if (ASKED) writeFileSync(ASKED, "");
    const t = setInterval(() => (!ANSWERS_WHEN || existsSync(ANSWERS_WHEN)) && (clearInterval(t), keyboard.write((texts.length > 1 ? texts.shift() : texts[0]) + "\r")), 20);
  }
  return write(text, ...rest);
}) as typeof process.stdout.write;
