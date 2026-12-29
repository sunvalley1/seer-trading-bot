import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs, wordsArg } from "../src/args.js";

test("options are read in both spellings, and what follows --key=value is not swallowed", () => {
  assert.deepEqual(parseArgs(["add", "--chain", "10", "--agent=sol", "<link>", "--yes"]), { _: ["add", "<link>"], chain: "10", agent: "sol", yes: true });
  assert.deepEqual(parseArgs(["--note=a = b", "--dry-run", "--size", "-1"]), { _: [], note: "a = b", "dry-run": true, size: "-1" });
  assert.deepEqual(parseArgs(["--wallet="]), { _: [], wallet: "" });
});

test("words to look for are an expression, or the very letters where they are none", () => {
  assert.ok(wordsArg("mars|venus").test("A trip to Venus?"));
  assert.ok(wordsArg("what (is").test("WHAT (IS it"));
  assert.ok(!wordsArg("a+b)").test("aab"));
  assert.ok(wordsArg("a+b)").test("(a+b)"));
});
