/**
 * A clock for waiting. While the PC sleeps, or is so busy that this program does not get its turn, nobody can answer, and the first question
 * after that often fails, because the network is back only some seconds later. By any other clock all patience is used up by then, and
 * a trade stops half done for one question that went wrong.
 */

/** The clock moves every second, so more than this at once was sleep. */
const MOST_MS = 2_000;
let ms = 0;
let last = performance.now();
let moves: NodeJS.Timeout | undefined;

/** Milliseconds that this program was awake for. Only the difference between two of them means something. */
export function awake(): number {
  const now = performance.now();
  ms += Math.min(now - last, MOST_MS);
  last = now;
  moves ??= setInterval(awake, 1_000).unref();
  return ms;
}
