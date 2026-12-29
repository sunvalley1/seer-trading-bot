import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { holderOf, holdLock, stillHeld, withLock } from "../src/lock.js";
import { atOnce } from "./at-once.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "seer-lock-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("a lock gives back what was done in it, may be taken again further down, and is gone afterwards, also after an error", () => {
  const file = path.join(dir, "not", "there", "yet.json");
  const inside = () => existsSync(file + ".lock");
  assert.equal(withLock(file, () => withLock(path.join(dir, "not", "..", "not", "there", "yet.json"), () => "done " + inside())), "done true");
  assert.equal(inside(), false);
  assert.throws(() => withLock(file, () => { throw new Error("no"); }), /^Error: no$/);
  assert.equal(inside(), false);
});

test("a lock from a time when the clock was wrong is not waited for", () => {
  const file = path.join(dir, "clock.json");
  writeFileSync(file + ".lock", "");
  utimesSync(file + ".lock", new Date(Date.now() + 86_400_000), new Date(Date.now() + 86_400_000));
  const began = Date.now();
  assert.equal(withLock(file, () => "in"), "in");
  assert.ok(Date.now() - began < 5_000);
});

test("a file is held by one program for as long as it runs, and of several that find a leftover at the same moment one gets it", async () => {
  const file = path.join(dir, "cycle.lock");
  const asked = path.join(dir, "asked.txt");
  const now = new Date().toISOString();
  const hour = 3600_000;
  // left behind: by a program that is gone, by one that runs longer than anything may, and something that is no lock at all
  for (const left of [undefined, "999999 " + now, process.pid + " 2026-01-01T00:00:00.000Z", "", "???"]) {
    rmSync(file, { force: true });
    if (left !== undefined) writeFileSync(file, left);
    assert.equal(holderOf(file, hour), undefined, String(left));
    rmSync(asked, { force: true });
    // each says what it got, and stays until all have asked
    const got = await atOnce(4, "lock", `
      const { appendFileSync, readFileSync } = await import("node:fs");
      const other = it.holdLock(${JSON.stringify(file)}, 3600_000);
      console.log(process.pid, other ? other.pid : "mine");
      appendFileSync(${JSON.stringify(asked)}, "x");
      for (const end = Date.now() + 60_000; readFileSync(${JSON.stringify(asked)}, "utf8").length < 4 && Date.now() < end; ) it.pause(50);`);
    const mine = got.filter((g) => g.endsWith("mine"));
    assert.equal(mine.length, 1, left + ": " + got.join(", "));
    assert.ok(got.every((g) => g.endsWith("mine") || g.split(" ")[1] === mine[0].split(" ")[0]), "the others know who has it");
    assert.equal(existsSync(file), false, "and it is gone when that program is");
  }
  assert.equal(holdLock(file, hour), undefined);
  assert.equal(holdLock(file, hour), undefined, "this program has it already");
  assert.equal(holderOf(file, hour)?.pid, process.pid);
  rmSync(file);
  rmSync(asked);
});

test("whoever holds a file for long asks before each step whether it still does, and its time begins anew; once somebody else has had it, never again", () => {
  const file = path.join(dir, "turn"), old = process.pid + " " + new Date(Date.now() - 50 * 60_000).toISOString();
  assert.equal(stillHeld(file), false, "nobody has it");
  assert.equal(holdLock(file, 3600_000), undefined);
  writeFileSync(file, old);
  assert.equal(stillHeld(file), true);
  assert.ok(Date.now() - Date.parse(holderOf(file, 3600_000)!.since) < 60_000, "a trade of a hundred steps does not lose its turn in the middle");
  // the PC slept for a night, and another came: also when that one is gone again
  writeFileSync(file, "4194304 " + new Date().toISOString());
  assert.equal(stillHeld(file), false);
  rmSync(file);
  assert.equal(stillHeld(file), false);
  assert.equal(existsSync(file), false, "and it does not take it back");
});

test("a file is not held by another program that has the number of one that is gone", { skip: process.platform !== "win32" && "it asks Windows for the name" }, () => {
  const file = path.join(dir, "number.lock");
  const ours = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  const another = spawn("ping", ["-n", "60", "127.0.0.1"], { stdio: "ignore", windowsHide: true });
  try {
    writeFileSync(file, ours.pid + " " + new Date().toISOString());
    assert.equal(holdLock(file, 60_000)?.pid, ours.pid);
    writeFileSync(file, another.pid + " " + new Date().toISOString());
    assert.equal(holderOf(file, 60_000), undefined);
    assert.equal(holdLock(file, 60_000), undefined);
    assert.equal(holderOf(file, 60_000)?.pid, process.pid, "so it is free, and taken now");
  } finally {
    ours.kill();
    another.kill();
    rmSync(file, { force: true });
  }
});

test("a lock left by a program that was ended in the middle is taken over by one at a time, also when several come at the same moment", async () => {
  // The one that is slower must not take away the new lock of the one that was quicker. That goes wrong only now and then,
  // so four programs arrive together at one abandoned lock after the other.
  const files = Array.from({ length: 40 }, (_, i) => path.join(dir, "count" + i + ".txt"));
  const longAgo = new Date(Date.now() - 60_000);
  for (const f of files) {
    writeFileSync(f, "0");
    writeFileSync(f + ".lock", "");
    utimesSync(f + ".lock", longAgo, longAgo);
  }
  const began = Date.now();
  await atOnce(4, "lock", `
    const { readFileSync, writeFileSync } = await import("node:fs");
    const start = Math.ceil(Date.now() / 1000) * 1000;
    ${JSON.stringify(files)}.forEach((f, i) => {
      while (Date.now() < start + i * 60);
      it.withLock(f, () => {
        const count = Number(readFileSync(f, "utf8"));
        it.pause(5);
        writeFileSync(f, String(count + 1));
      });
    });`);
  assert.deepEqual(files.map((f) => readFileSync(f, "utf8")), files.map(() => "4"));
  assert.ok(Date.now() - began < 25_000, "nobody waited until they gave up");
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes(".lock")), []);
});
