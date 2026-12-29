import assert from "node:assert/strict";
import test from "node:test";
import { codeCopy } from "./code-copy.js";

const copy = codeCopy();
test.after(() => copy.remove());

test("what other sites say: a price that is out of date never stands outside of what is bid and asked now, and a place kept free for an answer has none", () => {
  const r = copy.run("odds", ["who", "wins"], {}, "fake-odds.ts");
  assert.equal(r.status, 0, r.err);
  const said = Object.fromEntries([...r.out.matchAll(/^ {4} *(-|[\d.]+%) {2}(.+?) {2}\(/gm)].map(([, price, label]) => [label, price]));
  assert.deepEqual(said, { A: "60.0%", "both sides": "33.0%", "nobody bids": "2.0%", "nobody bids, never traded": "4.0%", "nobody asks": "71.0%", "no orders": "30.0%", "no orders, never traded": "-" });
});
