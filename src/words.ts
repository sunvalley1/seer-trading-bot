/** Small pieces of the sentences and tables a person reads. */

/** "a", "a and b", "a, b and c" */
export const list = (words: readonly string[], last = "and") => (words.length < 2 ? (words[0] ?? "") : words.slice(0, -1).join(", ") + " " + last + " " + words[words.length - 1]);
/** "1 trade", "2 trades" */
export const count = (n: number, what: string) => n + " " + what + (n === 1 ? "" : "s");
/** A number as a person reads it, never like 2.1e-8. */
export const written = (n: number): string => (n && Math.abs(n) < 1e-6 ? n.toFixed(20).replace(/0+$/, "") : String(n));
/** What a command needs in order to act for one wallet: "--chain 100 --expect-account 0x... --agent opus" */
export const forWallet = (chain: number, wallet: string, agentId?: string) => "--chain " + chain + " --expect-account " + wallet + (agentId ? " --agent " + agentId : "");
/** When not one of several networks answers. What each of them "said" instead helps nobody then. */
export const OFFLINE = "None of the networks answered, so this PC is most likely offline.";
/** A line of a summary: what it is about on the left, the rest of it below each other on the right. */
export const row = (about: string, ...text: string[]) => text.map((t, i) => (i ? "" : about).padEnd(9) + t).join("\n");

/** "today at 21:00", "tomorrow at 11:00", "Friday 25 December at 11:00" */
export function when(at: Date, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  return (days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })) + " at " + at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}
