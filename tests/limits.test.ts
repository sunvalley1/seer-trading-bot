import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// a ledger of its own, and limits of its own, before the module reads them
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-limits-"));
process.env.SEER_SPEND_LEDGER = path.join(dir, "spend.jsonl");
process.env.MAX_TRADE = "5";
process.env.MAX_DAILY = "12";
const { overLimit, recordSpend, spentLastDay } = await import("../src/limits.js");

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("a trade above MAX_TRADE is refused", () => {
  assert.match(overLimit(5.01) ?? "", /MAX_TRADE 5/);
  assert.equal(overLimit(5), undefined);
});

test("MAX_DAILY counts what was spent in the last 24 hours", () => {
  assert.equal(spentLastDay(), 0);
  recordSpend({ chain: 100, market: "0x1", route: "direct", size: 5 });
  recordSpend({ chain: 100, market: "0x2", route: "split", size: 4 });
  assert.equal(spentLastDay(), 9);
  assert.equal(overLimit(3), undefined, "9 + 3 = 12 is still within 12");
  assert.match(overLimit(3.5) ?? "", /MAX_DAILY 12/);
  // a day later the same spending no longer counts
  assert.equal(spentLastDay(Date.now() + 24 * 3600_000 + 1000), 0);
});

test("no limits set means no refusal", () => {
  delete process.env.MAX_TRADE;
  delete process.env.MAX_DAILY;
  assert.equal(overLimit(1_000_000), undefined);
});
