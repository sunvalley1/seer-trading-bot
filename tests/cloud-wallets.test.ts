/** The 12 words of the cloud's wallets. The words here are the ones every developer tool uses for its tests; nobody keeps money there. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { agentDef, AGENTS } from "../src/agents.js";
import type * as Wallets from "../src/cloud-wallets.js";
import { codeCopy } from "./code-copy.js";

const WORDS = "test test test test test test test test test test test junk";
/** its first four accounts, as every wallet app shows them */
const FOUR = ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", "0x90F79bf6EB2c4f870365E785982E1f101E93b906"];
const SINGLE = ("0x" + "ab".repeat(32)) as `0x${string}`;
const single = privateKeyToAccount(SINGLE).address;

const copy = codeCopy();
test.after(() => copy.remove());
const { accountsOf, giveWallets, keyFor, newWords, readWords } = (await import(pathToFileURL(path.join(copy.root, "src", "cloud-wallets.ts")).href)) as typeof Wallets;
const agentsDir = path.join(copy.root, "agents");
const walletIn = (id: string) => (existsSync(path.join(agentsDir, id, "agent.json")) ? JSON.parse(readFileSync(path.join(agentsDir, id, "agent.json"), "utf8")).wallet : undefined);
const [opus, fable, astra] = ["opus", "fable", "astra"].map(agentDef);
test.beforeEach(() => ["agents", ".queue"].forEach((f) => rmSync(path.join(copy.root, f), { recursive: true, force: true })));

test("the agents' wallets are the first four accounts of the words, as any wallet app shows them", () => {
  const all = accountsOf(readWords(WORDS));
  assert.deepEqual(all.map((a) => [a.agent.id, a.address]), AGENTS.map((a, i) => [a.id, FOUR[i]]));
  for (const a of all) assert.equal(privateKeyToAccount(a.key).address, a.address);
});

test("words are read however they were pasted", () => {
  for (const text of ["  " + WORDS.toUpperCase() + "\r\n", '"' + WORDS + '"', WORDS.replaceAll(" ", ", "), WORDS.split(" ").map((w, i) => i + 1 + ". " + w).join("   ")]) assert.equal(readWords(text), WORDS, text);
  for (let i = 0; i < 20; i++) {
    const words = newWords();
    assert.equal(words.split(" ").length, 12);
    assert.equal(readWords(words), words);
  }
});

test("a slip of the pen is found, and no message says a part of the secret", () => {
  const says = (text: string, expected: RegExp) =>
    assert.throws(() => readWords(text), (e: Error) => {
      assert.match(e.message, expected);
      assert.doesNotMatch(e.message, /junk|test\b|abab/);
      return true;
    });
  says(WORDS.replace("junk", "test"), /do not belong together/);
  says("junk " + WORDS.slice(0, -5), /do not belong together/);
  says(WORDS.replace("junk", "junkk"), /^Word 12 in BOT_WALLETS is not one that wallets use/);
  says(WORDS.replace("test junk", "junk"), /has 11 words/);
  says(WORDS + " " + WORDS + " junk", /has 25 words/);
  for (const lines of [WORDS.replaceAll(" ", "\n"), WORDS.replace(" ", "\r\n")]) says(lines, /on several lines, and they have to be on one/);
  says(SINGLE, /holds a private key/);
  says(FOUR[0] + "\n", /^BOT_WALLETS holds the address of a wallet, and it has to be the 12 words of a wallet\.$/);
  for (const signIn of ["sk-ant-oat01-" + "A1b2_C3-".repeat(9), '{"tokens":{"id_token":"eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzb21lYm9keSJ9.c2ln"}}']) says(signIn, /^BOT_WALLETS holds the sign-in of an AI, and it has to be the 12 words of a wallet\.$/);
  says("", /has 0 words/);
});

test("each agent gets its own wallet and keeps it for as long as the key is there", () => {
  const env = { BOT_WALLETS: WORDS };
  assert.deepEqual(giveWallets([opus, astra], env), [{ agent: opus, wallet: FOUR[0], before: undefined }, { agent: astra, wallet: FOUR[2], before: undefined }]);
  assert.deepEqual([walletIn("opus"), walletIn("fable"), walletIn("astra")], [FOUR[0], undefined, FOUR[2]]);
  const text = readFileSync(path.join(agentsDir, "opus", "agent.json"), "utf8");
  assert.deepEqual(JSON.parse(text), { wallet: FOUR[0] }, "the address and nothing else");
  assert.deepEqual(giveWallets([opus, fable], env), [{ agent: opus, wallet: FOUR[0] }, { agent: fable, wallet: FOUR[1], before: undefined }]);
  assert.equal(privateKeyToAccount(keyFor("fable", env)!).address, FOUR[1]);
  assert.equal(keyFor("sol", env), undefined, "it has none yet");

  const others = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  const [given] = giveWallets([opus], { BOT_WALLETS: others });
  assert.equal(given.before, FOUR[0], "other words are other wallets, and a person has to hear where the money still is");
  assert.equal(given.wallet, accountsOf(others)[0].address);
  assert.equal(keyFor("fable", { BOT_WALLETS: others }), undefined, "and what is not among them cannot be sent from");
});

test("the one key of a copy that had one bot goes to one agent, and what that spent today counts", () => {
  copy.write(".queue/spend.jsonl", '{"at":"x"}\n');
  for (const text of [SINGLE, SINGLE.slice(2), " " + SINGLE.toUpperCase().replace("0X", "0x") + "\n"]) {
    rmSync(agentsDir, { recursive: true, force: true });
    assert.deepEqual(giveWallets([opus, fable], { BOT_PRIVATE_KEY: text }), [{ agent: opus, wallet: single, before: undefined }, { agent: fable, before: undefined }]);
  }
  assert.equal(readFileSync(path.join(agentsDir, "opus", ".queue", "spend.jsonl"), "utf8"), '{"at":"x"}\n');
  assert.equal(keyFor("opus", { BOT_PRIVATE_KEY: SINGLE.slice(2) }), SINGLE);
  // with the words added later, the first agent stays where its money is
  assert.deepEqual(giveWallets([opus, fable], { BOT_PRIVATE_KEY: SINGLE, BOT_WALLETS: WORDS }).map((g) => g.wallet), [single, FOUR[1]]);
  assert.throws(() => giveWallets([opus], { BOT_PRIVATE_KEY: WORDS }), /BOT_PRIVATE_KEY does not hold a private key.*go into the secret BOT_WALLETS/);
});

test("npm run wallet -- new --for-cloud shows nothing without a person at the keyboard", { timeout: 600_000 }, async () => {
  const { status, out, err } = await copy.start("wallet", ["new", "--for-cloud"]);
  assert.equal(status, 1);
  assert.match(err, /needs a person at the keyboard/);
  assert.doesNotMatch(out + err, /0x[0-9a-fA-F]{40}/);
});

test("to a person it shows the words once, with the wallets behind them, and keeps nothing", { timeout: 600_000 }, async () => {
  const before = readdirSync(copy.root).sort();
  const { status, out, err } = await copy.start("wallet", ["new", "--for-cloud"], { TYPED: "SHOW" }, "keyboard.ts");
  assert.equal(status, 0, out + err);
  const lines = out.split(/\r?\n/).filter((l) => /^ {2}([a-z]+ ){11}[a-z]+$/.test(l));
  assert.equal(lines.length, 1, out);
  assert.deepEqual([...out.matchAll(/0x[0-9a-fA-F]{40}/g)].map(String), accountsOf(readWords(lines[0])).map((a) => a.address));
  assert.match(out, /The name is BOT_WALLETS/);
  assert.deepEqual(readdirSync(copy.root).sort(), before, "no file was made");
  const no = await copy.start("wallet", ["new", "--for-cloud"], { TYPED: "yes" }, "keyboard.ts");
  assert.equal(no.status, 1);
  assert.doesNotMatch(no.out, /BOT_WALLETS/);
});
