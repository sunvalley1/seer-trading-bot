import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { codeCopy } from "./code-copy.js";
import { atOnce } from "./at-once.js";

const copy = codeCopy();
test.after(() => copy.remove());
const it = JSON.stringify(pathToFileURL(path.join(copy.root, "src", "queue-file.ts")).href);
const file = (name: string) => path.join(copy.root, "agents", "opus", ".queue", name);
const lines = (name: string) => readFileSync(file(name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const item = '({ id: String(id), createdAt: new Date().toISOString(), chain: 100, market: "0x" + "11".repeat(20), outcome: 0, route: "direct", size: "1", allowAdd: false })';

test("agents that queue while an executor files away and a person clears: nothing is lost and nothing is there twice", async () => {
  await atOnce(4, "env", `
    const { queueOf } = await import(${it});
    const queue = queueOf("opus");
    const item = (id) => ${item};
    // two add twelve each, two file away the even and the odd ones of the first ten: until all of those have come, because on a busy
    // PC they would else be through before the first one is there
    const mine = (q) => Number(q.id.split("-")[1]) < 10 && Number(q.id.split("-")[1]) % 2 === n % 2;
    if (n < 2) for (let i = 0; i < 12; i++) queue.add(item(n + "-" + i));
    else for (const end = Date.now() + 60_000; queue.executed().filter(mine).length < 10 && Date.now() < end; ) queue.settle((q) => (mine(q) ? { ...q, executedAt: "now", status: "done" } : undefined));`);
  const [waiting, filed] = [lines("pending.jsonl"), lines("executed.jsonl")];
  assert.deepEqual([waiting.length, filed.length, new Set([...waiting, ...filed].map((q) => q.id)).size], [4, 20, 24]);
});

test("what became of a trade is on the disk before anything else happens: a power cut must not take it together with the steps of the trade", () => {
  copy.write("src/flushed.ts", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const seen: Array<[string, boolean]> = [], append = fs.appendFileSync;
    fs.appendFileSync = ((file: string, text: string, how: { flush?: boolean }) => (seen.push([file.split(/[\\\\/]/).pop()!, !!how?.flush]), append(file, text, how as never))) as never;
    syncBuiltinESMExports();
    const { queueOf } = await import("./queue-file.js");
    const queue = queueOf("sol"), id = "kept";
    queue.add(${item} as never);
    queue.settle((q) => ({ ...q, executedAt: "now", status: "partial" }));
    queue.file({ ...${item}, executedAt: "now", status: "done" } as never);
    console.log(JSON.stringify(seen));`);
  const r = copy.run("flushed");
  assert.equal(r.err, "");
  assert.deepEqual(JSON.parse(r.out), [["pending.jsonl", true], ["executed.jsonl", true], ["executed.jsonl", true]]);
});

test("a line that a crash cut short is left out and does not swallow the next one", () => {
  copy.write("src/cut.ts", `
    import "./env.js";
    import { queueOf } from "./queue-file.js";
    const queue = queueOf("opus");
    const id = "after";
    queue.add(${item} as never);
    console.log(JSON.stringify({ ids: queue.pending().map((q) => q.id), none: queueOf("sol").pending(), again: queue.settle(() => undefined).length }));`);
  const before = lines("pending.jsonl").map((q) => q.id);
  appendFileSync(file("pending.jsonl"), '{"id":"cut","createdAt":"2026-');
  const r = copy.run("cut");
  assert.equal(r.err, "");
  assert.deepEqual(JSON.parse(r.out), { ids: [...before, "after"], none: [], again: 0 });
});
