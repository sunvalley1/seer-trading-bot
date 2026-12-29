import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// a key folder of its own, and no key in the environment
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-botkey-"));
process.env.SEER_BOT_HOME = dir;
delete process.env.PRIVATE_KEY;
const { canSignFor, keyFile, keyOpens, loadBotKey, saveBotKeys } = await import("../src/botkey.js");

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("a stored key is encrypted on disk and reads back for its own address only", { skip: process.platform !== "win32" && "Windows data protection only" }, () => {
  const pk = generatePrivateKey();
  const [{ address, file }] = saveBotKeys([pk]);
  assert.equal(address, privateKeyToAccount(pk).address);
  assert.equal(file, keyFile(address));
  assert.ok(existsSync(file));
  const onDisk = readFileSync(file, "utf8");
  assert.ok(!onDisk.includes(pk.slice(2)), "the file must not hold the key in the clear");
  assert.ok(canSignFor(address));
  assert.equal(loadBotKey(address), pk);
  assert.throws(() => saveBotKeys([pk]), /refusing to overwrite/);
  const stranger = privateKeyToAccount(generatePrivateKey()).address;
  assert.equal(canSignFor(stranger), false);
  assert.throws(() => loadBotKey(stranger), /No key for the bot wallet/);
  // somebody who writes programs may have the key of something else in all his terminals
  process.env.PRIVATE_KEY = generatePrivateKey();
  try {
    assert.ok(canSignFor(address));
    assert.equal(loadBotKey(address), pk);
    assert.equal(canSignFor(stranger), false);
    assert.throws(() => loadBotKey(stranger), /^Error: The key in PRIVATE_KEY is not the key of the bot wallet/);
  } finally {
    delete process.env.PRIVATE_KEY;
  }
});

test("a key from another PC is there, but it does not open: that is known before anybody relies on it, and said in a sentence", { skip: process.platform !== "win32" && "Windows data protection only" }, () => {
  const [mine, theirs, empty] = saveBotKeys([1, 2, 3].map(() => generatePrivateKey()));
  const bytes = Buffer.from(readFileSync(theirs.file, "utf8"), "base64");
  for (let i = 40; i < bytes.length; i++) bytes[i] ^= 0x5a;
  writeFileSync(theirs.file, bytes.toString("base64") + "\n");
  writeFileSync(empty.file, ""); // what a full disk leaves
  assert.deepEqual([mine, theirs, empty].map((m) => [canSignFor(m.address), keyOpens(m.address)]), [[true, true], [true, false], [true, false]]);
  assert.throws(() => loadBotKey(theirs.address), (e: Error) => e.message.startsWith("The key in " + theirs.file + " could not be opened. Only the Windows account that made it can do that, on the same PC, and no longer after somebody reset its password."));
});

test("in the cloud the key comes from PRIVATE_KEY, for its own address only", () => {
  const pk = generatePrivateKey();
  process.env.PRIVATE_KEY = pk;
  try {
    assert.equal(loadBotKey(), pk);
    assert.ok(canSignFor(privateKeyToAccount(pk).address));
    assert.equal(canSignFor(privateKeyToAccount(generatePrivateKey()).address), false);
    // a program an agent starts inherits the environment, and the key in it may be of another agent's wallet
    process.env.LIQUIDITY_WALLET = privateKeyToAccount(generatePrivateKey()).address;
    assert.throws(() => loadBotKey(), (e: Error) => /^The key in PRIVATE_KEY is not the key of the bot wallet 0x/.test(e.message) && !e.message.includes(pk.slice(2, 12)));
    process.env.LIQUIDITY_WALLET = privateKeyToAccount(pk).address.toLowerCase();
    assert.equal(loadBotKey(), pk);
    // four agents may run with one key around them: only the one whose wallet it is may use it
    process.env.SEER_AGENT = "sol";
    assert.equal(loadBotKey(), pk);
    delete process.env.LIQUIDITY_WALLET;
    assert.throws(() => loadBotKey(), /^Error: This agent has no wallet of its own, so the key in PRIVATE_KEY is not used\. .*agents\/sol\/agent\.json\.$/);
  } finally {
    delete process.env.PRIVATE_KEY;
    delete process.env.LIQUIDITY_WALLET;
    delete process.env.SEER_AGENT;
  }
});

test("nobody has said whose wallet it is: the first words are what a person can type", () => {
  delete process.env.LIQUIDITY_WALLET;
  assert.throws(() => loadBotKey(), /^Error: It is not known whose wallet this is for\. Say which agent: --agent opus \(or fable, astra, sol\)\. /);
});
