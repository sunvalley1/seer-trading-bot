/** What a program leaves behind that something ended in the middle, as it is after a power cut. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { alive } from "../src/lock.js";

/**
 * A lock and a record of steps name a program by its number (PID), and after a power cut nobody has that number. In a test one program in
 * Node follows the other: on a busy PC the next one can have it a second later, and then somebody seems to be at work still. So a number
 * whose program is gone becomes one that no program ever has.
 */
export function nobodyHas(files: string[]): void {
  for (const f of files.filter((f) => existsSync(f))) {
    const text = readFileSync(f, "utf8"), now = text.replace(/^\d+(?= )|(?<="pid":)\d+/gm, (pid) => (alive(Number(pid)) ? pid : "4194304"));
    if (now !== text) writeFileSync(f, now);
  }
}
