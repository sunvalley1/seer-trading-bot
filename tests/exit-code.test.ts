/**
 * A program ends with the code it gives, also when it ends a moment after it has asked the web something. On Windows Node
 * crashes there, with a code of its own, unless env.ts sets what it does; without that this test fails every time.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { openAnywhere } from "./any-port.js";
import { codeCopy } from "./code-copy.js";

const copy = codeCopy("seer-copy-", { tsx: true });
const server = http.createServer((_, res) => void res.end("{}"));
await openAnywhere(server);
test.after(() => {
  server.close();
  server.closeAllConnections();
  copy.remove();
});

test("a program that has just asked the web something ends with its own exit code, and says nothing of its own", async () => {
  const asks = "for (let i = 0; i < 5; i++) await (await fetch(\"http://127.0.0.1:" + (server.address() as AddressInfo).port + "\")).text();\n";
  copy.write("src/exits.ts", 'import "./env.js";\n' + asks + "process.exit(3);\n");
  const ends = await Promise.all([1, 2, 3, 4].map(() => copy.start("exits")));
  assert.deepEqual(ends, Array(4).fill({ status: 3, out: "", err: "" }));
});
