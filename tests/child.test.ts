/** Waiting for other programs. */
import assert from "node:assert/strict";
import test from "node:test";
import { hear } from "../src/child.js";

test("a program that has ended is not waited for because of another one that it left running with its output open", { timeout: 60_000 }, async () => {
  // what an AI leaves behind when it starts a server, for example; on Windows only one that is detached goes on
  const leaves = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 40000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true }); c.unref(); console.log('left ' + c.pid); process.exitCode = 7;";
  const began = Date.now();
  const r = await hear('"' + process.execPath + '" -e "' + leaves + '"');
  const took = Date.now() - began;
  const pid = Number(/left (\d+)/.exec(r.out)?.[1]);
  try {
    assert.equal(r.code, 7, r.out + r.err);
    assert.ok(took < 25_000, "it took " + took + " ms");
  } finally {
    process.kill(pid);
  }
});

test("what a program printed is there in full, and one that takes too long or does not exist has no exit code", { timeout: 60_000 }, async () => {
  const much = await hear('"' + process.execPath + '" -e "process.stdout.write(\'x\'.repeat(3000000))"');
  assert.deepEqual([much.code, much.out.length], [0, 3_000_000]);
  assert.equal((await hear('"' + process.execPath + '" -e "setTimeout(() => {}, 30000)"', { ms: 1_000 })).code, null);
  assert.notEqual((await hear("a-program-that-is-not-there")).code, 0);
});
