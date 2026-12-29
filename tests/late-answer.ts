/**
 * keyboard.ts, for a person who comes back to the first question after LATE_MS: by then both clocks have gone on. What has happened in the
 * world meanwhile is up to the test: it finds the file AT_QUESTION, and the answer comes when it has taken that away.
 */
import { existsSync, writeFileSync } from "node:fs";
import { pause } from "../src/lock.js";
import "./keyboard.js";

const write = process.stdout.write.bind(process.stdout), now = performance.now.bind(performance), date = Date.now.bind(Date);
let late = 0;
performance.now = () => now() + late;
Date.now = () => date() + late;
process.stdout.write = ((text: string | Uint8Array, ...rest: never[]) => {
  if (!late && /\] $/.test(String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""))) {
    const file = process.env.AT_QUESTION!;
    writeFileSync(file, "");
    for (let i = 0; existsSync(file) && i < 1200; i++) pause(50);
    late = Number(process.env.LATE_MS);
  }
  return write(text, ...rest);
}) as typeof process.stdout.write;
