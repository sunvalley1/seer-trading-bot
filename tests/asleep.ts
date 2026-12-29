/** A PC that sleeps in the middle of a test: when the program wakes, both of its clocks have gone on, and nothing of it has run meanwhile. */
import type { TestContext } from "node:test";
import { awake } from "../src/awake.js";

/** What this returns puts the PC to sleep for so many milliseconds, at once. */
export function sleeper(t: TestContext): (ms: number) => void {
  const now = performance.now.bind(performance), date = Date.now.bind(Date);
  let slept = 0;
  t.mock.method(performance, "now", () => now() + slept);
  t.mock.method(Date, "now", () => date() + slept);
  return (ms) => void (slept += ms);
}
export const HOUR = 3600_000;

/** What this returns lets so many milliseconds pass at once in a program that is awake. */
export function waiter(t: TestContext): (ms: number) => void {
  const pass = sleeper(t);
  return (ms) => {
    for (; ms > 0; ms -= 1000) pass(Math.min(ms, 1000)), awake();
  };
}
