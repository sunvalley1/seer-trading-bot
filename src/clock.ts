/**
 * How far the clock of this PC is from the chains'. clients.ts finds it out with everything it asks, because an endpoint that is stuck
 * looks the same at first. With a clock that is behind, the time of a swap would be over before it is sent; and what is spent would be
 * written into another day, where the limit for a day does not find it.
 */
const ages = new Map<number, number>();
/** The newest block that any endpoint of this chain has is `seconds` old by the clock of this PC; below zero it is from the future. */
export const noteAge = (chain: number, seconds: number): void => void ages.set(chain, seconds);
/** So many seconds the clock of this PC is ahead of the chains, or behind when it is below zero. A chain that stands still does not make it wrong when another one agrees with it. */
export const clockAhead = (): number => [...ages.values()].sort((a, b) => Math.abs(a) - Math.abs(b))[0] ?? 0;

/** Unix seconds as the chain will count them: never before its newest block. For everything that a contract compares with its own clock. */
export const chainTime = (): number => Date.now() / 1000 + Math.max(0, -clockAhead());

const WRONG_S = 600;
/** What is wrong with the clock of this PC, as the beginning of a sentence, or undefined while it is right. */
export function wrongClock(): string | undefined {
  const ahead = clockAhead(), by = Math.abs(ahead);
  if (by < WRONG_S) return undefined;
  const long = by < 5400 ? Math.round(by / 60) + " minutes" : by < 2 * 86_400 ? Math.round(by / 3600) + " hours" : Math.round(by / 86_400) + " days";
  return "the clock of this PC is " + long + (ahead < 0 ? " behind" : " ahead of the chain") + ". Set it right: in Windows that is Settings, Time & language, Date & time, Sync now." + (ahead < 0 ? "" : " If it is right, the chain stands still, and it goes on by itself later.");
}
