/** The file with the numbers for a group: which market a key means, and what its number is taken for. No network. */
import assert from "node:assert/strict";
import test from "node:test";
import { chanceOf, readGroupFile, saidOf, thingOf, type Thing } from "../src/group-file.js";

const says = (work: () => unknown): string => {
  try {
    return "read as " + JSON.stringify(work());
  } catch (e) {
    return (e as Error).message;
  }
};
const address = (n: number) => ("0x" + n.toString(16).padStart(40, "a")) as `0x${string}`;
const listed: Thing[] = ["owner/one", "owner/two", "Project 7", "4", "He said \"no\"", "twin", "twin"].map((name, i) => ({ n: i + 1, names: [name, "What will " + name + " get?"], address: address(i + 1) }));
const which = (key: string, things = listed) => says(() => thingOf(key, things, "market"));

test("a key is the name as the table shows it, the whole question, the number, or the address", () => {
  for (const key of ["owner/two", " Owner/Two ", "\"owner/two\"", "What will owner/two get?", "2", "#2", "# 2", address(2), address(2).toUpperCase().replace("0X", "0x"), "https://app.seer.pm/markets/100/" + address(2)]) assert.equal(which(key), "read as 1", key);
  // the table shows our kind of quotes in place of the maker's
  assert.equal(which("He said 'no'"), "read as 4");
  assert.equal(which("project 7"), "read as 2");
});

test("a key that could mean two markets is refused, with what to write instead", () => {
  assert.equal(which("twin"), "More than one market in this group is called \"twin\": write \"#6\" or \"#7\".");
  // number 4 is itself called 4, so there is nothing to mix up; number 5 would be
  assert.equal(which("4"), "read as 3");
  const shifted = [listed[3], ...listed.slice(0, 3)].map((t, i) => ({ ...t, n: i + 1 }));
  assert.match(which("4", shifted), /^It is not clear what "4" means, because one market is called that: write "#1" or "#4" for number 4\.$/);
  assert.match(which("7"), /^It is not clear what "7" means, because "Project 7" has that number in its name: write "#3" for that one, or "#7" for number 7\.$/);
  assert.equal(which("#7"), "read as 6");
});

test("what is not there is said with the numbers that are, and with the names that are close", () => {
  assert.equal(which("9"), "There is no market number 9: the numbers here go from 1 to 7.");
  assert.equal(which(address(99)), "There is no market " + which(address(99)).match(/0x\w+/)![0] + " in this group.");
  assert.equal(which("two"), 'There is no market called "two" in this group: write its name as it stands in the table, or its number. Did you mean 2 "owner/two"?');
  assert.equal(which("weight"), 'There is no market called "weight" in this group: write its name as it stands in the table, or its number. What holds for all of them goes on the command line, such as --weight 0.4.');
});

test("markets that are not on the bot's list have no number, because the next look may find others", () => {
  const strange = listed.map(({ n: _, ...t }) => t);
  assert.equal(which("owner/two", strange), "read as 1");
  assert.equal(which("2", strange), "This group is not on the bot's list, so its markets have no numbers: write the name of the one you mean, or its address.");
  assert.equal(which("twin", strange), 'More than one market in this group is called "twin": write "' + address(6) + '" or "' + address(7) + '".');
});

const outcomes = (...names: string[]) => [...names, "Invalid result"], root = { above: [] }, below = { above: [{}] as never[] };
const scalar = { type: "scalar" as const, outcomes: outcomes("DOWN", "UP"), ...root }, yesNo = { type: "categorical" as const, outcomes: outcomes("No", "Yes"), ...root };
const three = { type: "categorical" as const, outcomes: outcomes("A", "B", "C"), ...root }, several = { type: "multi-select" as const, outcomes: outcomes("A", "B", "C"), ...root };

test("a number alone is what UP pays or the chance of Yes, and is refused where it could be any outcome", () => {
  assert.equal(saidOf(0.62, scalar).own, "1=0.62");
  assert.equal(saidOf("0.62", yesNo).own, "1=0.62", "by the name, not by the place");
  assert.equal(saidOf({ own: 0.62, weight: 0.5 }, scalar).own, "1=0.62");
  assert.match(says(() => saidOf(0.62, three)), /^one number does not say which outcome is meant: write \{ "own": \{ "0": 0\.4 \} \}/);
  assert.match(says(() => saidOf(0.62, several)), /^one number does not say which outcome is meant: several can win here, so write .* \{ "pd": \{ "0": 0\.55 \} \}\.$/);
});

test("all keys of a market in the file of fleet work here too, and what was said for all fills in what is missing", () => {
  assert.deepEqual([saidOf({ own: { A: 0.4, invalid: 0.01 } }, three).own, saidOf({ own: [0.2, 0.3, 0.5, 0] }, three).own, saidOf({ pd: { "2": 0.5 } }, several).pd], ["0=0.4,invalid=0.01", "0.2,0.3,0.5,0", "2=0.5"]);
  const common = { weight: "0.4", parentValue: "0.1", unitValue: "0.2" }, plain = saidOf(0.5, { ...scalar, ...below }, common), own = saidOf({ own: 0.5, weight: 0.9, "parent-value": 0.3, note: "why" }, { ...scalar, ...below }, common);
  assert.deepEqual([plain.weight, plain.parentValue, plain.unitValue], ["0.4", "0.1", "0.2"]);
  assert.deepEqual([own.weight, own.parentValue, own.unitValue], ["0.9", "0.3", "0.2"]);
  // a market that hangs on nothing has nothing above it, and an absolute number has it in it
  assert.deepEqual([saidOf(0.5, scalar, common).parentValue, saidOf({ own: 0.5, absolute: true }, { ...scalar, ...below }, common).parentValue], [undefined, undefined]);
  assert.match(says(() => saidOf({ own: 0.5, wieght: 0.4 }, scalar)), /^Nobody knows what "wieght" means in these numbers: it can have own, pd, /);
  assert.equal(says(() => saidOf({ own: 0.5, absolute: "yes" }, scalar)), '"absolute" is true or false, without quotes.');
});

test("a file that is no list of names with numbers is refused with the right form", () => {
  assert.deepEqual(readGroupFile('{ "a": 0.5, "b": { "own": 0.2 } }'), [["a", 0.5], ["b", { own: 0.2 }]]);
  assert.match(says(() => readGroupFile("{ a: 0.5 }")), /^The file is not valid JSON \(.*\): it has to look like \{ "<name or number>": 0\.62/);
  for (const text of ["{}", "[1]", "0.5"]) assert.match(says(() => readGroupFile(text)), /^The file has no numbers in it: it has to look like /);
  assert.equal(says(() => readGroupFile('{ "a": 0.5, "a": 0.6 }')), "A name is in the file twice at the same place: give it one value.");
  assert.equal(chanceOf(0.12), 0.12);
  assert.match(says(() => chanceOf({ own: 0.12 })), /^an option has one number, the chance that it wins in the end/);
  assert.doesNotMatch(says(() => chanceOf("12%")), /^read as/);
  assert.doesNotMatch(says(() => chanceOf(1.2)), /^read as/);
});
