import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setEnvValues } from "../src/envfile.js";
import { limitsText } from "../src/limits.js";
import { count, list, row, when } from "../src/words.js";

test("days are said as a person says them, by the calendar and not by the hours between", () => {
  const now = new Date(2026, 11, 23, 23, 50);
  const at = (day: number, hour: number) => when(new Date(2026, 11, day, hour, 5), now);
  assert.deepEqual([at(23, 11), at(24, 0), at(22, 21), at(25, 11)], ["today at 11:05", "tomorrow at 00:05", "yesterday at 21:05", "Friday 25 December at 11:05"]);
});

test("lists, counts and the lines of a summary", () => {
  assert.deepEqual([list([]), list(["a"]), list(["a", "b"]), list(["a", "b", "c"])], ["", "a", "a and b", "a, b and c"]);
  assert.deepEqual([count(1, "market"), count(0, "market"), count(55, "market")], ["1 market", "0 markets", "55 markets"]);
  assert.equal(row("Wallets", "one", "two"), "Wallets  one\n         two");
});

test("the limits in one sentence: a limit that is not set is said, never shown as a sum", () => {
  const before = { ...process.env };
  try {
    Object.assign(process.env, { BOT_MODE: "budget", BANKROLL_MAX: "20", MAX_TRADE: "5", MAX_DAILY: "10" });
    assert.equal(limitsText(), "$5 a trade, $10 a day with network fees, and it plans with at most $20");
    delete process.env.MAX_TRADE;
    delete process.env.MAX_DAILY;
    delete process.env.BANKROLL_MAX;
    assert.equal(limitsText(), "$0 a trade, $0 a day, and it plans with all the wallet holds", "an agent that trades by itself needs them");
    process.env.BOT_MODE = "approve";
    assert.equal(limitsText(), "no limit for a trade, and it plans with all the wallet holds");
  } finally {
    for (const k of ["BOT_MODE", "BANKROLL_MAX", "MAX_TRADE", "MAX_DAILY"]) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
  }
});

test("a setting is changed in its place, and everything else in the file stays as the person wrote it", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seer-env-"));
  const file = path.join(dir, ".env");
  const before = { ...process.env };
  try {
    writeFileSync(file, "\uFEFF# mine\r\nTEST_ONE=1   # why\r\n\r\n#TEST_TWO=2\r\nOTHER=x y\r\n");
    setEnvValues({ TEST_ONE: "5", TEST_TWO: "7" }, file);
    assert.equal(readFileSync(file, "utf8"), "# mine\nTEST_ONE=5\n\n#TEST_TWO=2\nOTHER=x y\nTEST_TWO=7\n");
    assert.deepEqual([process.env.TEST_ONE, process.env.TEST_TWO], ["5", "7"], "the program that wrote it goes on with it");
  } finally {
    for (const k of ["TEST_ONE", "TEST_TWO"]) if (before[k] === undefined) delete process.env[k];
    rmSync(dir, { recursive: true, force: true });
  }
});
