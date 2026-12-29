/** The file of `fleet`: what it may say, and how what would decide all markets at once gets into the numbers of each. */
import assert from "node:assert/strict";
import "./no-network.js";
import test from "node:test";
import type { Typed } from "../src/estimate.js";
import { endsOn, readFleet, typedOf, withCommon, type Common } from "../src/fleet-file.js";
import { readNumbers } from "../src/view.js";

const NAMES = ["Yes", "No", "Invalid result"], THREE = ["A", "B, or both", "C", "Invalid result"], common: Common = { label: "the vote is not held", chance: 0.1 };
const file = (x: object) => JSON.stringify(x), market = { ref: "<link>", own: { "0": 0.7 } };

test("a file is read, with the keys of a market written like options or like names", () => {
  const f = readFleet(file({ commonFactor: { label: "the vote is not held", probability: 0.1, resolvesTo: 1 }, markets: [{ ...market, chain: 10, weight: 0.4, note: "why" }, { ref: " x ", pd: "0=0.5", "parent-value": 0.4, unitValue: 0.5, resolvesTo: "invalid", included: true }] }));
  assert.deepEqual(f.common, { label: "the vote is not held", chance: 0.1, ends: "1" });
  assert.deepEqual(f.markets[0], { ref: "<link>", chain: "10", note: "why", said: { own: { "0": 0.7 }, weight: 0.4 }, ends: undefined, included: false });
  assert.deepEqual([f.markets[1].ref, f.markets[1].ends, f.markets[1].included], ["x", "invalid", true]);
  const t = typedOf(f.markets[1], NAMES);
  assert.deepEqual([t.pd, t.parentValue, t.unitValue, t.own, t.absolute], ["0=0.5", "0.4", "0.5", undefined, false]);
});

test("whatever is missing in the file, or could mean something else, is refused with the right form", () => {
  const no = (x: object | string, why: RegExp) => assert.throws(() => readFleet(typeof x === "string" ? x : file(x)), (e: Error) => why.test(e.message) || assert.fail(e.message));
  no("{ markets: [] }", /^The file is not valid JSON \(.*\): it has to look like \{ "commonFactor"/);
  no([], /^The file has no list of markets: it has to look like/);
  no({ markets: [] }, /^The file has no list of markets/);
  no({ market: [market], markets: [market] }, /^Nobody knows what "market" means in the file: it can have commonFactor, markets\.$/);
  no({ markets: [{ ...market, numbers: [1] }] }, /^Nobody knows what "numbers" means in market 1: it can have ref, chain, note, own, pd, pdFile,/);
  no({ markets: [market, { own: [1, 0, 0] }] }, /^There is no "ref" in market 2: write the market's link or address, "ref": "<link>"\.$/);
  no('{ "markets": [{ "ref": "x", "own": { "0": 0.7, "0": 0.3 } }] }', /^A name is in the file twice at the same place/);
  no({ markets: [{ ...market, "parent-value": 0.4, parentValue: 0.5 }] }, /^"parentValue" is there twice in market 1: give it once\.$/);
  no({ markets: [{ ...market, absolute: "true" }] }, /^"absolute" in market 1 is true or false, without quotes\.$/);
  no({ markets: [{ ...market, resolvesTo: 1 }] }, /^"resolvesTo" in market 1 is about a common factor, and the file has none/);
  no({ commonFactor: { label: "x", probability: 4 }, markets: [market] }, /^commonFactor\.probability: 4 is more than 1: write a part of 1, so 4% is 0\.04\.$/);
  no({ commonFactor: { label: "x", probability: 0 }, markets: [market] }, /has to be more than 0 and less than 1/);
  no({ commonFactor: { probability: 0.1 }, markets: [market] }, /needs a "label"/);
});

test("numbers in every form that JSON has, the names of strangers turned into places", () => {
  const own = (x: unknown) => typedOf({ said: { own: x } }, THREE).own;
  assert.equal(own([0.5, 0.2, 0.3, 0]), "0.5,0.2,0.3,0");
  assert.equal(own([null, 0.2, null, null]), "1=0.2");
  assert.equal(own({ "b, or both": 0.2, invalid: 0.01, rest: 0.1 }), "1=0.2,invalid=0.01,rest=0.1");
  assert.equal(own("0=0.5"), "0=0.5");
  assert.throws(() => own([0.5, null]), /^Error: "own" has 2 places, and this market has 4 outcomes with Invalid as the last: write only those you have a view on, such as \{ "2": 0\.12 \}\.$/);
  assert.throws(() => own({ D: 0.2 }), /This market has no outcome called "D"/);
});

test("which outcome wins when the common factor happens has to be said, for each market where it differs", () => {
  assert.equal(endsOn({ ends: undefined }, { ...common, ends: "invalid" }, NAMES), 2);
  assert.equal(endsOn({ ends: "no" }, { ...common, ends: "invalid" }, NAMES), 1);
  assert.equal(endsOn({ ends: "0" }, common, NAMES), 0);
  assert.throws(() => endsOn({ ends: undefined }, common, NAMES), /^Error: The file does not say what wins here when "the vote is not held" happens\. Look it up in the rules of the market and write "resolvesTo": "invalid", or the number of an outcome\.$/);
});

/** the numbers after mixing, by place */
const mixed = (t: Typed, slot: number, names = NAMES, c = 0.1) => {
  const m = withCommon(t, names, false, { ...common, chance: c }, slot);
  assert.equal(m.invalid, undefined);
  return readNumbers(m.own!, names).numbers;
};

test("the common factor takes its part of every number and gives it to the outcome that wins then", () => {
  assert.deepEqual(mixed({ own: "0.7,0.28,0.02" }, 2), [0.63, 0.252, 0.118]);
  assert.deepEqual(mixed({ own: "0.7,0.28,0.02" }, 1), [0.63, 0.352, 0.018]);
  assert.deepEqual(mixed({ own: "0=0.7", invalid: "0.02" }, 2), [0.63, undefined, 0.118], "what was left out stays without a view");
  assert.deepEqual(mixed({ own: "0=0.7" }, 2), [0.63, undefined, 0.1]);
  // with a number for every other outcome, what is missing to 1 was said about Invalid
  assert.deepEqual(mixed({ own: "0=0.7,1=0.28" }, 2), [0.63, 0.252, 0.118]);
  assert.deepEqual(mixed({ own: "0=0.7,1=0.28" }, 0), [0.73, 0.252, undefined]);
  assert.deepEqual(mixed({ own: "2=0.4,rest=0.3" }, 3, THREE), [0.27, 0.27, 0.36, 0.1]);
  assert.throws(() => mixed({ own: "0=0.7" }, 1), /^Error: When "the vote is not held" happens outcome 1 wins here, and it has no number: give it one too, for the case that this does not happen\.$/);
});

test("a complete list adds up to exactly 1 again, however it was rounded, and nothing gets less than nothing", () => {
  for (const c of [0.001, 0.0333, 0.1, 0.37, 0.999])
    for (const own of ["0.333,0.333,0.334,0", "0.34,0.33,0.34,0.005", "0.2,0.3,0.489,0.0001", "0.9999,0,0,0"])
      for (const slot of [0, 1, 3]) {
        const xs = mixed({ own }, slot, THREE, c), total = xs.reduce<number>((a, x) => a + x!, 0);
        assert.ok(Math.abs(total - 1) < 1e-9 && xs.every((x) => x! >= 0) && xs[slot]! >= c - 1e-6, own + " " + slot + " " + c + ": " + xs.join());
      }
});

test("chances of several winners are chances for the case that somebody wins, so only Invalid changes", () => {
  const several = (t: Typed, slot = 3) => withCommon(t, THREE, true, common, slot);
  assert.deepEqual([several({ pd: "0=0.5,1=0.4" }).pd, several({ pd: "0=0.5,1=0.4" }).invalid], ["0=0.5,1=0.4", "0.1"]);
  assert.deepEqual([several({ pd: "0=0.5,invalid=0.02,rest=0.1" }).pd, several({ pd: "0=0.5,invalid=0.02,rest=0.1" }).invalid], ["0=0.5,rest=0.1", "0.118"]);
  assert.equal(several({ pd: "0.5,0.4,0.1", invalid: "0.5" }).invalid, "0.55");
  assert.throws(() => several({ pd: "0=0.5" }, 1), /only a scenario can say that one of them wins alone: give a "pdFile" with the common factor as one of its scenarios, and write "included": true\.$/);
  assert.throws(() => several({ pdFile: "x.json" }), /make it one of them, with the weight 0\.1, and write "included": true\.$/);
  assert.throws(() => withCommon({ own: "0=0.2", absolute: true }, NAMES, false, common, 2), /With absolute numbers nobody can tell .* and write "included": true\.$/);
});
