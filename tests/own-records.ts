/**
 * The first import of a test that changes or sends money inside its own program: what that spends is written into a file of the test. Without
 * this it goes into the record of the bot in this very folder, and counts for the day of whoever runs the tests. Nothing of the bot may be
 * loaded before it, because the place is asked for only once.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(os.tmpdir(), "seer-records-"));
process.env.SEER_SPEND_LEDGER = path.join(folder, "spend.jsonl");
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
