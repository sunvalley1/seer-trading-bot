import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// a key folder of its own, and no key in the environment
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-botkey-"));
process.env.SEER_BOT_HOME = dir;
delete process.env.PRIVATE_KEY;
const { canSignFor, keyFile, loadBotKey, saveBotKey } = await import("../src/botkey.js");

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("a stored key is encrypted on disk and reads back for its own address only", { skip: process.platform !== "win32" && "Windows data protection only" }, () => {
  const pk = generatePrivateKey();
  const { address, file } = saveBotKey(pk);
  assert.equal(address, privateKeyToAccount(pk).address);
  assert.equal(file, keyFile(address));
  assert.ok(existsSync(file));
  const onDisk = readFileSync(file, "utf8");
  assert.ok(!onDisk.includes(pk.slice(2)), "the file must not hold the key in the clear");
  assert.ok(canSignFor(address));
  assert.equal(loadBotKey(address), pk);
  assert.throws(() => saveBotKey(pk), /refusing to overwrite/);
  const stranger = privateKeyToAccount(generatePrivateKey()).address;
  assert.equal(canSignFor(stranger), false);
  assert.throws(() => loadBotKey(stranger), /No key for the bot wallet/);
});

test("in the cloud the key comes from PRIVATE_KEY, for its own address only", () => {
  const pk = generatePrivateKey();
  process.env.PRIVATE_KEY = pk;
  try {
    assert.equal(loadBotKey(), pk);
    assert.ok(canSignFor(privateKeyToAccount(pk).address));
    assert.equal(canSignFor(privateKeyToAccount(generatePrivateKey()).address), false);
  } finally {
    delete process.env.PRIVATE_KEY;
  }
});
