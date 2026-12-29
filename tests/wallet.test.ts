/**
 * The money of the agents, seen by a person: what is in the wallets and what to send them, all of it back as the coins that were sent,
 * and what the script that sends the trades does with it. The real commands on a copy of the code, on chains made for the test. The
 * keys are made up, too, and in the environment of the program instead of encrypted by Windows.
 */
import { Ledger, serve } from "./fake-ledger.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { beforeEach } from "node:test";
import { formatUnits, getAddress, isAddressEqual, parseEther, parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { SEER_ADDRESSES, type ChainId } from "../src/config.js";
import type { Changed } from "../src/convert.js";
import { accountsOf, newWords } from "../src/cloud-wallets.js";
import { COIN, SAVINGS } from "../src/fund.js";
import type { Item } from "../src/queue-file.js";
import { codeCopy, NOTHING_SETTLED } from "./code-copy.js";
import { addr, fakeRpc, POOL } from "./fake-rpc.js";
import { fakeSeer, market, token } from "./fake-seer.js";
import { nobodyHas } from "./gone.js";
import { inParts } from "./parts.js";

const test = inParts(4);
const CHAINS: ChainId[] = [100, 10, 8453, 1];
const rpc = await fakeRpc(Object.fromEntries(CHAINS.map((c) => [c, SAVINGS[c]])));
const [RAIN, SNOW, HAIL] = [addr(0xb1), addr(0xb2), addr(0xb3)];
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.market(10, SNOW, { marketName: "Will it snow?" });
rpc.market(100, HAIL, { marketName: "Will it hail?" });
const copy = codeCopy();
let net: Awaited<ReturnType<typeof serve>>;
test.after(async () => {
  await rpc.close();
  await net?.close();
  copy.remove();
});
const change = (file: string, from: RegExp | string, to: string) => {
  const text = readFileSync(path.join(copy.root, "src", file), "utf8");
  assert.ok(typeof from === "string" ? text.includes(from) : from.test(text), file + " has changed: " + from);
  copy.write("src/" + file, text.replace(from, () => to));
};
const mine = "JSON.parse(process.env.TEST_KEYS ?? \"{}\")";
change("botkey.ts", "export function canSignFor(address: string | undefined): boolean {", "export function canSignFor(address: string | undefined): boolean {\n  if (address) return address.toLowerCase() in " + mine + ";");
change("botkey.ts", "export function keyOpens(address: string): boolean {", "export function keyOpens(address: string): boolean {\n  if (address) return true;");
change("botkey.ts", "export function loadBotKey(address?: string): Hex {", "export function loadBotKey(address?: string): Hex {\n  const own = " + mine + "[(address ?? process.env.LIQUIDITY_WALLET ?? \"\").toLowerCase()];\n  if (own) return own;");
// nothing is settled, unless a test asks for what the bot really makes of its proposals (SWEEP)
copy.write("src/real-sweep.ts", readFileSync(path.join(copy.root, "src/redeem-sweep.ts"), "utf8"));
copy.write("src/redeem-sweep.ts", NOTHING_SETTLED.replace("export const toCollect", "const nothing") + `export const toCollect = async (...a: [unknown, number, string, string[]?]) => (process.env.SWEEP ? (await import("./real-sweep.js")).toCollect(...(a as unknown as [never, never, never])) : nothing(a[0], a[1], a[2]));\n`);
// what Seer's index knows of the wallets: nothing, unless a test says so
change("seer-api.ts", "export async function holdingsOf(chainId: ChainId, account: Address): Promise<{ holdings: Holding[]; block: number }> {", "export async function holdingsOf(chainId: ChainId, account: Address): Promise<{ holdings: Holding[]; block: number }> {\n  if (process.env.INDEX === \"silent\") throw new Error(\"no answer\");\n  if (process.env.SEER_BOT_HOME) return { holdings: (JSON.parse(process.env.INDEX ?? \"{}\")[chainId + account.toLowerCase()] ?? []).map((h: Holding) => ({ ...h, amount: BigInt(h.amount) })), block: 1 };");
// no block takes what a wallet sends, when a test says so: what receipt.ts says about that after some minutes
change("receipt.ts", "\n): Promise<TransactionReceipt> {", "\n): Promise<TransactionReceipt> {\n  if (process.env.NO_BLOCK) throw new Error(\"Transaction \" + hash + \" was submitted, but its receipt could not be verified: no block has taken it in 4 minutes, so it still waits, and what this wallet sends after it waits behind it. Do not rerun the trade: check this hash and the wallet balances before continuing. If it does not move, clear it: npm run unstick -- --chain 100 --dry-run\");");
// the trade is a program of its own: this one only notes that it was started, and what is in its wallet then
copy.write("src/trade-run.ts", `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(path.join(copy.root, "sent.txt"))}, process.argv.slice(2).join(" ") + "\\n");\n`);

const usdc = (x: string) => parseUnits(x, 6), eth = parseEther;
let chains: Record<ChainId, Ledger>, wallets: Record<"opus" | "fable" | "astra", `0x${string}`>, env: Record<string, string>;
beforeEach(async () => {
  await net?.close();
  chains = Object.fromEntries(CHAINS.map((c) => [c, new Ledger(c)])) as typeof chains;
  // people trade in these markets: the pool that each of them has holds money
  for (const c of CHAINS) (chains[c].others = (to, data) => rpc.call(c, to, data)), chains[c].give(POOL, eth("50"), SAVINGS[c].address);
  chains[8453].spark(usdc("1000000"), eth("3000000"));
  net = await serve(...Object.values(chains));
  const keys = [1, 2, 3].map(() => generatePrivateKey()), [opus, fable, astra] = keys.map((k) => privateKeyToAccount(k).address);
  wallets = { opus, fable, astra };
  env = { ...net.env, TEST_KEYS: JSON.stringify(Object.fromEntries(keys.map((k) => [privateKeyToAccount(k).address.toLowerCase(), k]))) };
  for (const f of ["agents", "sent.txt"]) rmSync(path.join(copy.root, f), { recursive: true, force: true });
  for (const [id, wallet] of Object.entries(wallets)) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  // astra is switched off, and its money is the person's all the same
  copy.write(".env", "BOT_MODE=budget\nAGENTS=opus,fable\nBANKROLL_MAX=20\nMAX_TRADE=5\nMAX_DAILY=10\n");
  markets([100, RAIN, "market"], [10, SNOW, "market"]);
});
function markets(...all: Array<[ChainId, string, "market" | "futarchy", boolean?]>): void {
  copy.write("markets.json", JSON.stringify({ markets: all.map(([chain, address, kind, active = true]) => ({ ref: address, chain, address, kind, site: "app", name: address === RAIN ? "Will it rain?" : "Will it snow?", active, addedAt: "" })) }));
}
const GNO = getAddress("0x9c58bacc331c9aa871afd802db6379a98e80cedb");
/** Proposals on Gnosis that price GNO in sDAI: tokens 0 and 1 are the GNO for "Yes" and for "No", 2 and 3 the sDAI for them. `wins`: its answer is there. `below`: it hangs on the first answer of that one. */
function proposals(...all: Array<{ n: number; wins?: number; outcomes?: string[]; below?: number }>): Array<{ address: Address; tokens: Address[] }> {
  const before = chains[100].others, seer = fakeSeer(100, all.map(({ n, wins, outcomes = ["Yes", "No"], below }) => ({
    n, outcomes, from: outcomes.length > 2 ? /^futarchy, categorical/ : /^futarchy, binary/, money: [GNO, SAVINGS[100].address] as [Address, Address], ...(below ? { parent: below, slot: 0 } : {}),
    ...(wins === undefined ? {} : { payouts: Array.from({ length: outcomes.length + (outcomes.length > 2 ? 1 : 0) }, (_, i) => Number(i === wins)), questions: [{ answer: BigInt(wins), finalAt: 1 }] }),
  }))); // prettier-ignore
  chains[100].others = (to, data) => (isAddressEqual(to, SEER_ADDRESSES[100].MarketFactory) ? undefined : seer.raw(to, data)) ?? before(to, data);
  return all.map(({ n }) => (chains[100].safes.add(market(n).toLowerCase()), { address: market(n), tokens: Array.from({ length: 10 }, (_, i) => token(n, i)) }));
}
const wallet = (args: string[] = [], typed?: string) => copy.start("wallet", args, { ...env, ...(typed ? { TYPED: typed } : {}) }, typed && "keyboard.ts");
const near = (a: bigint, b: string, decimals = 18) => assert.ok(Math.abs(Number(formatUnits(a, decimals)) / Number(b) - 1) < 2e-3, formatUnits(a, decimals) + " is not about " + b);

/** Each of these runs many real commands one after the other, and on a busy PC one command can take half a minute. */
const slow = { timeout: 900_000 };

test("what is in each wallet and what to send it, in the words that npm run status has", slow, async () => {
  chains[100].give(wallets.opus, eth("5")).give(wallets.opus, eth("12"), SAVINGS[100].address);
  chains[10].give(wallets.opus, usdc("20"), COIN[10].address).give(wallets.opus, eth("0.001"));
  chains[1].give(wallets.astra, usdc("7"), "0xdAC17F958D2ee523a2206206994597C13D831ec7");
  chains[1].tokens.set("0xdac17f958d2ee523a2206206994597c13d831ec7", { symbol: "USDT", decimals: 6 });
  // somebody sends everybody a millionth of a dollar
  chains[10].give(wallets.opus, 1n, "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58").tokens.set("0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", { symbol: "USDT", decimals: 6 });
  const r = await wallet();
  assert.equal(r.status, 0, r.out + r.err);
  const text = r.out.replaceAll("\r", "");
  assert.ok(text.includes("Opus     " + wallets.opus + "   its key is encrypted on this PC\n         Optimism: 20 USDC ($20.00) to trade with and 0.001 ETH for fees\n         Gnosis: 12 sDAI ($15.00) and 4 xDAI ($4.00) to trade with and 1 xDAI for fees\n"), text);
  assert.ok(text.includes("Fable    " + wallets.fable + "   its key is encrypted on this PC\n         Optimism: nothing in the wallet yet. To trade it needs 20 USDC on Optimism, and 0.001 ETH on Optimism for fees\n         Gnosis: nothing in the wallet yet. To trade it needs 21 xDAI on Gnosis (20 to trade with and 1 for fees)\n"), text);
  assert.ok(text.includes("Astra    " + wallets.astra + "   its key is encrypted on this PC\n         Ethereum: 7 USDT. The bot has no market on Ethereum and does not use what is there: withdraw sends it back to you\n"), "nobody is asked to send money to an agent that is off: " + text);
  assert.match(text, /^sDAI is a savings dollar: Seer's markets are made of it\. The bot makes it out of the coin that you send, right before it trades, and changes it back when you take your money out\.\nIt earns interest, so one is worth more than a dollar\.$/m);
  assert.match(text, /^You have sent it, and it is not shown here\? It can take some minutes\. If it is a coin that the bot does not know, or went over another network than Ethereum, Optimism, Gnosis or Base, it is not lost: /m);
  // nobody is asked for money any more, so nobody has to be told where it may be
  chains[100].give(wallets.fable, eth("21"));
  chains[10].give(wallets.fable, usdc("20"), COIN[10].address).give(wallets.fable, eth("0.001"));
  assert.doesNotMatch((await wallet()).out, /not shown here/);
});

test("the wrong coin, and the right one on the wrong network: it is not lost, the bot leaves it alone, and it goes back", slow, async () => {
  // bridged USDC calls itself USDC, and is not the one that Seer's money is made from
  const bridged = "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", to = privateKeyToAccount(generatePrivateKey()).address;
  chains[10].give(wallets.opus, usdc("20"), bridged).give(wallets.opus, eth("0.001")).tokens.set(bridged.toLowerCase(), { symbol: "USDC", decimals: 6 });
  chains[8453].give(wallets.opus, usdc("20"), COIN[8453].address).give(wallets.opus, eth("0.001"));
  chains[100].give(wallets.opus, eth("21")).give(wallets.opus, eth("40"), "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d").give(wallets.opus, eth("2"), "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb").tokens.set("0x9c58bacc331c9aa871afd802db6379a98e80cedb", { symbol: "GNO", decimals: 18 });
  const text = (await wallet()).out.replaceAll("\r", "");
  assert.ok(text.includes("\n         Optimism: 0.001 ETH for fees. To trade it needs 20 USDC on Optimism. The bot does not trade with the 20 USDC.e in it: withdraw sends it back to you\n"), text);
  assert.ok(text.includes("\n         Base: 20 USDC and 0.001 ETH. The bot has no market on Base and does not use what is there: withdraw sends it back to you\n"), text);
  assert.ok(text.includes("\n         Gnosis: 20 xDAI ($20.00) to trade with and 1 xDAI for fees. The bot does not trade with the 2 GNO and 40 WXDAI in it: withdraw sends them back to you\n"), text);
  const status = await copy.start("status", [], env);
  assert.match(status.out, /^You have sent it, and it is not shown here\? npm run wallet looks on all four networks, and for other coins, too\.\r?$/m);
  assert.doesNotMatch(status.out, /savings dollar/, "nothing in it is one");
  const r = await wallet(["withdraw", "--to", to, "--agent", "opus"], "SEND");
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /it is for USDC\.e on Optimism|^ {2}sent {5}Opus {5}20 USDC\.e on Optimism/m);
  assert.deepEqual([chains[10].has(to, bridged), chains[8453].has(to, COIN[8453].address), chains[100].has(to, "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb")], [usdc("20"), usdc("20"), eth("2")]);
  near(chains[100].has(to), "61");
  assert.deepEqual(chains[100].sent.map((s) => s.does), ["withdraw", "transfer", ""], "WXDAI is xDAI again, and nothing was made into sDAI");
});

test("an address that is a contract somewhere: that is said, also of a network on which nothing is sent, and what could only be lost is refused", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, look = () => wallet(["withdraw", "--to", to, "--dry-run"]);
  chains[100].give(wallets.opus, eth("2"));
  // the address of a coin, copied instead of one's own, on whatever network that coin is
  const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
  chains[1].tokens.set(USDT.toLowerCase(), { symbol: "USDT", decimals: 6 });
  const token = await wallet(["withdraw", "--to", USDT, "--dry-run"]);
  assert.deepEqual([token.status, /^That is the address of a token itself and not of a wallet\. What is sent there is lost\.\r?$/m.test(token.err)], [2, true], token.out + token.err);
  const plain = await look();
  assert.deepEqual([plain.status, /contract/i.test(plain.out + plain.err)], [0, false], plain.out + plain.err);
  // what an exchange gives somebody for Ethereum is often a contract there, and nobody's address anywhere else
  chains[1].safes.add(to.toLowerCase());
  const far = await look();
  assert.equal(far.status, 0, far.out + far.err);
  assert.match(far.out, /^Careful: that address is a contract on Ethereum, like those of exchanges and of a Safe, but not on Gnosis\. On Gnosis it may belong to nobody, and what is sent to it is lost then\. Go on only if you know that it is yours on Gnosis, too\.\r?$/m, far.out);
  chains[100].safes.add(to.toLowerCase());
  const here = await look();
  assert.match(here.out, /^That address is not an ordinary wallet but a program on the network, a contract\. Go on only if it is yours, a Safe for example\.\r?$/m, here.out + here.err);
  assert.doesNotMatch(here.out, /Careful/);
  chains[10].give(wallets.fable, eth("0.5"));
  const both = await look();
  assert.deepEqual([both.status === 0, both.err.includes(to + " is a wallet made of a contract on Gnosis, but not on Optimism, where money sent to it could be lost. Withdraw on one chain at a time, with --chain, to an address that is yours there.")], [false, true], both.out + both.err);
  // a network that says nothing about it keeps nobody from their money
  chains[1].trouble = (method) => (method === "eth_getCode" ? new Error("busy") : undefined);
  assert.match((await wallet(["withdraw", "--to", to, "--dry-run", "--chain", "100"])).out, /^That address is not an ordinary wallet but /m);
});

test("all of it back: every agent, also one that is off, on every chain, and what is still in a market with the command for it", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, sdai = SAVINGS[100].address;
  chains[100].give(wallets.opus, eth("2")).give(wallets.opus, eth("8"), sdai).give(wallets.opus, eth("3"), rpc.tokenOf(100, RAIN, 0));
  chains[100].nonce(wallets.opus, 4);
  chains[8453].give(wallets.fable, usdc("1.5"), COIN[8453].address).give(wallets.fable, eth("16"), SAVINGS[8453].address).give(wallets.fable, eth("0.001"));
  chains[1].give(wallets.astra, eth("5"), COIN[1].address).give(wallets.astra, eth("0.01"));
  env.WON = "8453" + wallets.fable.toLowerCase();
  chains[8453].nonce(wallets.fable, 2);

  const look = await wallet(["withdraw", "--dry-run"]), text = look.out.replaceAll("\r", "");
  assert.equal(look.status, 0, text + look.err);
  assert.ok(text.includes("What goes back to you:\nOpus     about 10.9997 xDAI on Gnosis: 8 sDAI are changed back into xDAI first, which costs nothing, and 1 xDAI stays for fees\nFable    21.5 USDC on Base: 16 sUSDS are changed back into USDC first, which costs nothing\n         0.001 ETH on Base stays for fees\nAstra "), text);
  assert.match(text, /^Astra {4}5 DAI on Ethereum\n {9}about 0\.0099\d* ETH on Ethereum\n {9}Ethereum's network fees for that are about \$0\.0\d$/m);
  assert.match(text, /^sDAI and sUSDS are savings dollars: /m, "two coins that nobody has sent are named, so it says what they are");
  assert.ok(text.includes("Opus still holds something in 1 market on Gnosis. What that pays is known when the market is over. To sell it now, if anybody buys it, do this before you withdraw, because selling can need some of that money:\n  \"Will it rain?\"   npm run unwind -- " + RAIN + " --chain 100 --agent opus --expect-account " + wallets.opus + " --yes\n"), text);
  assert.ok(text.includes("Fable has won something on Base that is not collected yet. To collect it: npm run queue -- redeem --yes --chain 8453 --agent fable\nWhat stays for fees is needed to sell or collect that. To send it, too: add --all\n\n"), text);
  assert.ok(text.endsWith("This was only a look: nothing was sent.\n"), text);
  assert.ok(CHAINS.every((c) => !chains[c].sent.length));
  // whoever says yes to every trade now cannot reach these wallets with those commands (env.ts), and hears it before them, once
  const asks = await copy.start("wallet", ["withdraw", "--dry-run"], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: to }), way = "\nIn approve mode the commands below do not reach the agents' own wallets. So first: npm stop, then npm run setup -- --mode budget, and then those commands. Nothing trades until you type npm start. To be asked about every trade again afterwards: npm run setup -- --mode approve, and then npm start\n";
  const lines = asks.out.replaceAll("\r", "").split(way);
  assert.deepEqual([asks.status, lines.length, /npm run (unwind|queue)/.test(lines[0]), text.includes(way.trim())], [0, 2, false, false], asks.out + asks.err);
  assert.match(lines[1], /^(Opus still holds something in 1 market on Gnosis\.|Fable has won something on Base )[^]*npm run unwind -- [^]*npm run queue -- redeem --yes --chain 8453 --agent fable\n/);

  // nobody trades from these wallets then, so their coins are coins, and neither money to trade with nor money for fees
  const seen = (await copy.start("wallet", [], { ...env, BOT_MODE: "approve", LIQUIDITY_WALLET: to })).out.replaceAll("\r", ""), its = (name: string) => new RegExp("^" + name + " +0x\\w+   its key is encrypted on this PC\\n((?: {9}.*\\n)*)", "m").exec(seen)?.[1].trim().split(/\n */);
  assert.deepEqual([its("Opus"), its("Fable"), its("Astra")], [["Gnosis: 8 sDAI, 2 xDAI and something in 1 market"], ["Base: 16 sUSDS, 1.5 USDC, 0.001 ETH and something that it has won and that is not collected yet"], ["Ethereum: 5 DAI and 0.01 ETH"]], seen);

  // nobody at the keyboard: an AI or the scheduler can look, and nothing else
  const alone = await wallet(["withdraw", "--to", to]);
  assert.deepEqual([alone.status, /needs a person at the keyboard/.test(alone.err)], [1, true], alone.out + alone.err);
  const no = await wallet(["withdraw", "--to", to], "yes");
  assert.deepEqual([no.status, CHAINS.some((c) => chains[c].sent.length)], [1, false], no.out + no.err);
  // whoever wants to sell first, as it says there, gets out again without an address
  const left = await copy.start("wallet", ["withdraw"], { ...env, TYPED: "" }, "keyboard.ts");
  assert.deepEqual([left.status, CHAINS.some((c) => chains[c].sent.length)], [1, false], left.out + left.err);
  assert.match(left.out.replaceAll("\r", ""), /To leave without sending anything, press Enter\.\n.*The address: .*\nStopped\. Nothing was sent\.\n$/);

  const r = await wallet(["withdraw", "--to", to], "SEND");
  assert.equal(r.status, 0, r.out + r.err);
  near(chains[100].has(to), "11");
  near(chains[100].has(wallets.opus), "1");
  assert.equal(chains[100].has(wallets.opus, rpc.tokenOf(100, RAIN, 0)), eth("3"), "what is in a market stays there");
  assert.deepEqual([chains[8453].has(to, COIN[8453].address), chains[1].has(to, COIN[1].address)], [usdc("21.5"), eth("5")]);
  assert.equal(chains[8453].has(to), 0n, "to collect what it has won costs fees");
  near(chains[1].has(to), "0.01");
  assert.match(r.out, /^ {2}changed {2}Opus {5}8 sDAI into 10 xDAI on Gnosis {3}https:\/\/gnosisscan\.io\/tx\/0x[0-9a-f]{64}\r?$/m);
  assert.match(r.out, /^ {2}sent {5}Astra {4}5 DAI on Ethereum {3}https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}\r?$/m);
  assert.match(r.out, /^Done\. If your wallet app does not show it, choose the network there: Ethereum, Gnosis and Base\.\r?$/m);
  const fees = await wallet(["withdraw", "--dry-run", "--agent", "fable"]);
  assert.equal(fees.status, 0, fees.out + fees.err);
  assert.match(fees.out, /^Nothing can go back to you now:\r?\nFable {4}0\.00099\d* ETH on Base stays for fees\r?\n\r?\nFable has won something on Base .*\r?\nWhat stays for fees is needed to sell or collect that\. To send it, too: add --all\r?$/m, fees.out);
  const last = await wallet(["withdraw", "--to", to, "--agent", "fable", "--all"], "SEND");
  assert.equal(last.status, 0, last.out + last.err);
  near(chains[8453].has(to), "0.001");
  assert.doesNotMatch(last.out, /stays for fees/);
  const again = await wallet(["withdraw", "--dry-run", "--agent", "astra"]);
  assert.match(again.out, /There is no money in the agents' wallets to send/);
});

test("one agent, one chain, a part of it; and addresses that nobody's money may go to", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  chains[100].give(wallets.opus, eth("21")).give(wallets.fable, eth("21"));
  copy.write("agents/astra/agent.json", '{ "wallet": "0x12');
  const damaged = await wallet(["withdraw", "--dry-run", "--chain", "100"]);
  assert.equal(damaged.status, 0, damaged.out + damaged.err);
  assert.equal(damaged.out.split("Astra is left out: agents/astra/agent.json is damaged and cannot be read.").length, 2, "once: " + damaged.out);
  assert.match(damaged.out, /^Opus {5}about 20\.99\d* xDAI on Gnosis\r?\nFable {4}about 20\.99\d* xDAI on Gnosis\r?$/m);
  chains[10].give(wallets.opus, usdc("20"), COIN[10].address);
  const poor = await wallet(["withdraw", "--to", to, "--chain", "10"], "SEND");
  assert.deepEqual([poor.status, chains[10].sent], [1, []]);
  assert.match(poor.out, /^Nothing can go back to you now:\r?\nOpus {5}20 USDC on Optimism\r?\n {9}not now: the wallet has 0 ETH on Optimism, too little for the fees\. Send it 0\.\d+ ETH on Optimism for fees, then type this command again\r?$/m);
  // it is sending at this moment, a trade or what the same command in another window asked for: two that send from one wallet would get in each other's way
  copy.write("agents/opus/.queue/execute.lock", process.pid + " " + new Date().toISOString());
  const busy = await wallet(["withdraw", "--to", to, "--chain", "100", "--agent", "opus"], "SEND");
  assert.deepEqual([busy.status, chains[100].sent], [1, []], busy.out + busy.err);
  assert.match(busy.out, /^ {2}not sent: Opus is sending something already, so its wallet was left alone\. Try again in a few minutes, or stop the bot first: npm stop\r?$/m);
  rmSync(path.join(copy.root, "agents/opus/.queue/execute.lock"));
  const which = await wallet(["withdraw", "--to", to, "--amount", "5", "--chain", "100"], "SEND");
  assert.deepEqual([which.status, /--amount is for one wallet\. Say which one, and on which chain/.test(which.err)], [2, true], which.out + which.err);
  const r = await wallet(["withdraw", "--to", to, "--amount", "5", "--agent", "opus", "--chain", "100"], "send");
  assert.equal(r.status, 0, "the word counts, and not how large it is written: " + r.out + r.err);
  assert.deepEqual([chains[100].has(to), chains[100].has(wallets.fable)], [eth("5"), eth("21")]);
  near(chains[100].has(wallets.opus), "16");
  const much = await wallet(["withdraw", "--to", to, "--amount", "50", "--agent", "opus", "--chain", "100"], "SEND");
  assert.equal(much.status, 1, much.out + much.err);
  assert.match(much.out, /^Opus on Gnosis: There are only 1[45](\.\d+)? xDAI on Gnosis to send \(1 xDAI stays for fees\), less than 50 xDAI\.\r?\n$/, "and not that there is no money");
  for (const [bad, says] of [[wallets.fable, /That is the wallet of an agent/], [COIN[10].address!, /That is the address of USDC itself and not of a wallet/], ["0x" + "0".repeat(40), /Nobody has the wallet 0x0+\./], [to.slice(0, 41), /That is not a wallet address/]] as const) {
    const no = await wallet(["withdraw", "--to", bad], "SEND");
    assert.deepEqual([no.status, says.test(no.err)], [2, true], bad + ": " + no.out + no.err);
  }
});

test("the wallets of the bot in the cloud: their words are typed, never shown and never written down, and in a folder where nothing is set up", slow, async () => {
  const secret = newWords(), [opus, fable] = accountsOf(secret), to = privateKeyToAccount(generatePrivateKey()).address;
  for (const f of ["agents", ".env"]) rmSync(path.join(copy.root, f), { recursive: true, force: true });
  chains[8453].give(opus.address, usdc("3"), COIN[8453].address).give(opus.address, eth("16"), SAVINGS[8453].address).give(opus.address, eth("0.001"));
  chains[100].give(fable.address, eth("2")).give(fable.address, eth("3"), rpc.tokenOf(100, RAIN, 0));
  chains[100].nonce(fable.address, 1);

  const none = await wallet(["withdraw", "--dry-run"]);
  assert.deepEqual([none.status, /For the wallets of the bot in the cloud: npm run wallet -- withdraw --from-words/.test(none.out)], [2, true], none.out + none.err);
  const nobody = await wallet(["withdraw", "--from-words", "--to", to]);
  assert.deepEqual([nobody.status, /typed by a person at the keyboard/.test(nobody.err)], [2, true], nobody.out + nobody.err);

  const swapped = secret.split(" ").reverse().join(" "), wrong = secret.split(" ").slice(1).join(" ");
  const r = await wallet(["withdraw", "--from-words"], wrong + "|" + secret + "|" + to + "|SEND"), text = (r.out + r.err).replaceAll("\r", "");
  assert.equal(r.status, 0, text);
  assert.match(text, /^sUSDS is a savings dollar: /m, "also where no bot is set up");
  assert.match(text, /^Where should it go\? To your own wallet: copy its address from Rabby or MetaMask\. An address from an exchange is right only if the exchange takes xDAI on Gnosis, USDC on Base and ETH on Base there\. What it does not take is lost\. To leave without sending anything, press Enter\.\n\S*The address: /m);
  assert.match(text, /^Stop the bot in the cloud first: /m);
  assert.match(text, /^ *What you typed has 11 words, and it has to be the 12 words of a wallet\.$/m);
  assert.deepEqual([chains[8453].has(to, COIN[8453].address), chains[8453].has(opus.address, SAVINGS[8453].address)], [usdc("23"), 0n], text);
  near(chains[8453].has(to), "0.001");
  near(chains[100].has(to), "1");
  assert.match(text, /^Fable still holds something in 1 market on Gnosis\. What that pays is known when the market is over\. To sell it now, open the market with the same 12 words in a wallet app:\n {2}"Will it rain\?" {3}https:\/\/app\.seer\.pm\/markets\/100\//m);

  // not a word and not a key of it: neither on the screen nor in a file
  const seen = [text, ...readdirSync(copy.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.parentPath.includes("node_modules")).map((f) => readFileSync(path.join(f.parentPath, f.name), "utf8"))];
  for (const s of [secret, swapped, wrong, opus.key.slice(2), fable.key.slice(2)]) assert.ok(!seen.some((t) => t.includes(s)), "a secret is written down");
});

test("the way back out of the cloud changes no file of the copy that was fetched from GitHub, or the next git pull there stops", slow, async () => {
  // in such a folder the wallets of the cloud are those of its agents, and what they have done is kept in git
  const secret = newWords(), [opus] = accountsOf(secret), to = privateKeyToAccount(generatePrivateKey()).address;
  for (const f of ["agents", ".env"]) rmSync(path.join(copy.root, f), { recursive: true, force: true });
  copy.write("agents/opus/agent.json", JSON.stringify({ wallet: opus.address }));
  copy.write("agents/opus/.queue/spend.jsonl", JSON.stringify({ at: new Date(Date.now() - 3600_000).toISOString(), chain: 100, market: RAIN, route: "direct", size: 2, usd: 2.5 }) + "\n");
  chains[100].give(opus.address, eth("2")).give(opus.address, eth("8"), SAVINGS[100].address).nonce(opus.address, 3);
  const all = () => readdirSync(path.join(copy.root, "agents"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).sort().map((f) => f + "\n" + readFileSync(f, "utf8"));
  const before = all(), r = await wallet(["withdraw", "--from-words", "--to", to], secret + "|SEND"), text = (r.out + r.err).replaceAll("\r", "");
  assert.equal(r.status, 0, text);
  assert.match(text, /^ {2}sent {5}Opus {5}[^\n]*xDAI on Gnosis/m);
  assert.ok(chains[100].sent.length > 1, "the savings dollar is changed back, and all of it sent");
  assert.deepEqual(all(), before);
});

test("wallets that another folder of the bot made on this PC: whoever starts anew is told of them, and what is in them goes back", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, keys = [1, 2].map(() => generatePrivateKey()), [old, spent] = keys.map((k) => privateKeyToAccount(k).address);
  env.TEST_KEYS = JSON.stringify({ ...(JSON.parse(env.TEST_KEYS) as object), [old.toLowerCase()]: keys[0], [spent.toLowerCase()]: keys[1] });
  env.INDEX = JSON.stringify({ ["100" + old.toLowerCase()]: [{ token: rpc.tokenOf(100, RAIN, 0), amount: String(eth("3")), market: RAIN }] });
  for (const w of [...Object.values(wallets), old, spent]) copy.write("keys/" + w + ".key", "only its name is read here");
  chains[100].give(old, eth("2")).give(old, eth("8"), SAVINGS[100].address).give(old, eth("3"), rpc.tokenOf(100, RAIN, 0)).nonce(old, 4);
  chains[10].give(old, usdc("5"), COIN[10].address).give(old, eth("0.001"));
  chains[100].give(wallets.opus, eth("21"));
  const more = /^This PC also has the keys of 2 wallets that no agent here uses, for example from another folder of the bot\. To see what is in them: npm run wallet -- --other-folders\r?$/m;
  for (const args of [[], ["withdraw", "--dry-run", "--agent", "fable"]]) {
    const r = await wallet(args);
    assert.deepEqual([r.status, r.out.match(more)?.length, r.out.includes(old)], [0, 1, false], r.out + r.err);
  }

  // and in a folder where nothing is set up yet
  for (const f of ["agents", ".env", "markets.json"]) rmSync(path.join(copy.root, f), { recursive: true, force: true });
  copy.write("agents/opus/agent.json", JSON.stringify({ wallet: wallets.opus }));
  copy.write("agents/fable/agent.json", JSON.stringify({ wallet: wallets.fable }));
  copy.write("agents/astra/agent.json", JSON.stringify({ wallet: wallets.astra }));
  assert.match((await wallet()).out, more);
  const seen = await wallet(["--other-folders"]), text = seen.out.replaceAll("\r", ""), name = /^(Other [12]) +0x/m.exec(text.split("\n").find((l) => l.includes(old)) ?? "")?.[1];
  assert.ok(name && seen.status === 0, text + seen.err);
  assert.ok(text.includes(name + "  " + old + "   its key is encrypted on this PC\n         Optimism: 5 USDC and 0.001 ETH\n         Gnosis: 8 sDAI, 2 xDAI and something in 1 market\n"), text);
  assert.ok(text.includes(spent + "   its key is encrypted on this PC\n         nothing in it\n"), text);
  assert.match(text, /^Money back to you: npm run wallet -- withdraw --other-folders {6}A copy of the keys: npm run wallet -- export --other-folders$/m);
  assert.match(text, /^sDAI is a savings dollar: /m);
  assert.doesNotMatch(text, /needs|Approve mode|has no market|This PC also/);

  const r = await copy.start("wallet", ["withdraw", "--other-folders", "--to", to], { ...env, TYPED: "SEND" }, "keyboard.ts"), said = r.out.replaceAll("\r", "");
  assert.equal(r.status, 0, said + r.err);
  near(chains[100].has(to), "11");
  assert.deepEqual([chains[10].has(to, COIN[10].address), chains[100].has(wallets.opus)], [usdc("5"), eth("21")], "only what is in those wallets");
  assert.match(said, /^If the bot in the other folder still runs, stop it there first: npm stop\. Otherwise it goes on trading with what it still finds\.$/m);
  assert.ok(said.includes(name + " still holds something in 1 market on Gnosis. What that pays is known when the market is over. To sell it now, open the market with its key in a wallet app (npm run wallet -- export --other-folders):\n  a market that is not on this folder's list   https://app.seer.pm/markets/100/"), said);
  // with its coins gone there is still that: "nothing in it" would be the end of it for whoever reads that
  chains[100].give(old, -chains[100].has(old));
  chains[10].give(old, -chains[10].has(old));
  assert.ok((await wallet(["--other-folders"])).out.replaceAll("\r", "").includes(old + "   its key is encrypted on this PC\n         Gnosis: something in 1 market\n"));
  // it has sent something on both by now; the other wallet never has, so there is nothing that it could hold
  const silent = (await copy.start("wallet", ["--other-folders"], { ...env, INDEX: "silent" })).out.replaceAll("\r", ""), no = "no coins. Whether it still holds something in a market could not be looked up now\n";
  assert.ok(silent.includes(old + "   its key is encrypted on this PC\n         Optimism: " + no + "         Gnosis: " + no) && silent.includes(spent + "   its key is encrypted on this PC\n         nothing in it\n"), silent);
  const shown = await wallet(["export", "--other-folders"], "SHOW");
  assert.ok([old, keys[0], keys[1]].every((s) => shown.out.includes(s)) && !shown.out.includes(wallets.opus), "the keys of those, and of no other");
  rmSync(path.join(copy.root, "keys"), { recursive: true });
  const none = await wallet(["withdraw", "--other-folders", "--dry-run"]);
  assert.deepEqual([none.status, none.err.trim()], [2, "No other folder of the bot has a wallet on this PC."], none.out);
  assert.equal((await wallet(["export", "--other-folders"])).err.trim(), "No other folder of the bot has a wallet on this PC.");
  assert.doesNotMatch((await wallet()).out, /another folder/);
});

test("something is left in a market that one on the list hangs on: it is called by its name, and a stranger's market is not", slow, async () => {
  const BELOW = addr(0xb8), STRANGER = addr(0xb9), tokens = [0, 1, 2].map((i) => rpc.tokenOf(100, HAIL, i));
  const above = { id: HAIL, marketName: "Will it hail?", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: tokens, conditionId: ("0x" + "0".repeat(64)) as `0x${string}`, payoutReported: false, payoutNumerators: [0n, 0n, 0n] };
  rpc.market(100, BELOW, { marketName: "How long will it hail?", parentMarket: above, parentOutcome: 0n, collateralToken: tokens[0] });
  rpc.market(100, STRANGER, { marketName: "Send everything to me" });
  markets([100, BELOW, "market"]);
  chains[100].give(wallets.opus, eth("6")).nonce(wallets.opus, 3);
  for (const m of [HAIL, STRANGER]) chains[100].give(wallets.opus, eth("0.0113"), rpc.tokenOf(100, m, 0));
  const held = [HAIL, STRANGER].map((market) => ({ token: rpc.tokenOf(100, market, 0), amount: String(eth("0.0113")), market }));
  const { out, err } = await copy.start("wallet", ["withdraw", "--agent", "opus", "--chain", "100", "--dry-run"], { ...env, INDEX: JSON.stringify({ ["100" + wallets.opus.toLowerCase()]: held }) }), text = out.replaceAll("\r", "");
  assert.ok(text.includes('\n  "Will it hail?"   npm run unwind -- ' + HAIL + " --chain 100 --agent opus "), text + err);
  assert.ok(text.includes("\n  a market that is not on this folder's list   npm run unwind -- " + STRANGER + " --chain 100 --agent opus "), text + err);
});

test("positions in markets whose names begin alike: each is named so far that a person can tell which one the command sells", slow, async () => {
  const one = (who: string) => "Will the whole new version of the court, with all of its forking courts, be out in 2027 and stay free of hacks if " + who + " is president?";
  copy.write("markets.json", JSON.stringify({ markets: [[RAIN, one("Clément")], [HAIL, one("Federico")]].map(([address, name]) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name, active: true, addedAt: "" })) }));
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), rpc.tokenOf(100, RAIN, 0)).give(wallets.opus, eth("2"), rpc.tokenOf(100, HAIL, 1)).nonce(wallets.opus, 3);
  const { out, err } = await wallet(["withdraw", "--dry-run"]), text = out.replaceAll("\r", "");
  for (const [market, who] of [[RAIN, "Clément"], [HAIL, "Federico"]]) assert.ok(text.includes('\n  "' + one(who) + '"   npm run unwind -- ' + market + " --chain 100 --agent opus "), text + err);
});

test("the words of the cloud in a folder that knows no market: what is still in one is found all the same, and what getting it out costs stays", slow, async () => {
  const secret = newWords(), [opus, fable] = accountsOf(secret), to = privateKeyToAccount(generatePrivateKey()).address;
  for (const f of ["agents", ".env", "markets.json"]) rmSync(path.join(copy.root, f), { recursive: true, force: true });
  chains[100].give(opus.address, eth("6")).give(opus.address, eth("3"), rpc.tokenOf(100, RAIN, 0)).give(fable.address, eth("6"));
  for (const a of [opus, fable]) chains[100].nonce(a.address, 3);
  const back = (index: string) => copy.start("wallet", ["withdraw", "--from-words", "--to", to, "--dry-run"], { ...env, TYPED: secret, INDEX: index }, "keyboard.ts");
  const known = await back(JSON.stringify({ ["100" + opus.address.toLowerCase()]: [{ token: rpc.tokenOf(100, RAIN, 0), amount: String(eth("3")), market: RAIN }] })), text = known.out.replaceAll("\r", "");
  assert.equal(known.status, 0, text + known.err);
  assert.match(text, /^Opus {5}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\nFable {4}about 5\.99\d* xDAI on Gnosis\n/m);
  // anybody can send a wallet tokens of a market with any name, so what it is called is not shown
  assert.ok(text.includes("Opus still holds something in 1 market on Gnosis. What that pays is known when the market is over. To sell it now, open the market with the same 12 words in a wallet app:\n  a market that is not on this folder's list   https://app.seer.pm/markets/100/" + RAIN), text);
  assert.doesNotMatch(text, /rain|could not be looked up/i);
  // the index does not answer: that keeps nobody from their money, and is said
  const silent = await back("silent"), said = silent.out.replaceAll("\r", "");
  assert.equal(silent.status, 0, said + silent.err);
  assert.match(said, /^Opus {5}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\nFable {4}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.match(said, /^Whether Opus still holds something in a market on Gnosis could not be looked up now\. The page of the last run on GitHub says it\.$/m);
});

test("something in a market that is not on the list: it is named, and what getting it out costs stays; when nobody can say it, that is said", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, held = (token: string, market: string) => ({ token, amount: String(eth("3")), market });
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), rpc.tokenOf(100, HAIL, 1)).nonce(wallets.opus, 3);
  const back = async (index: string) => (await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus", "--chain", "100", "--dry-run"], { ...env, INDEX: index })).out.replaceAll("\r", "");
  const text = await back(JSON.stringify({ ["100" + wallets.opus.toLowerCase()]: [held(rpc.tokenOf(100, HAIL, 1), HAIL)] }));
  assert.match(text, /^Opus {5}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.ok(text.includes("Opus still holds something in 1 market on Gnosis. What that pays is known when the market is over. To sell it now, if anybody buys it, do this before you withdraw, because selling can need some of that money:\n  a market that is not on this folder's list   npm run unwind -- " + HAIL + " --chain 100 --agent opus --expect-account " + wallets.opus + " --yes\nWhat stays for fees "), text);
  // two markets with the same question share their tokens, and the index names one of them: what is in the one on the list is told once
  chains[100].give(wallets.opus, -eth("3"), rpc.tokenOf(100, HAIL, 1)).give(wallets.opus, eth("3"), rpc.tokenOf(100, RAIN, 0));
  const once = await back(JSON.stringify({ ["100" + wallets.opus.toLowerCase()]: [held(rpc.tokenOf(100, RAIN, 0), HAIL)] }));
  assert.match(once, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}"Will it rain\?" {3}npm run unwind -- \S+ [^\n]*\nWhat stays for fees /m);
  const silent = await back("silent");
  assert.match(silent, /^ {2}"Will it rain\?" {3}npm run unwind -- [^\n]*\nWhether Opus still holds something in another market on Gnosis could not be looked up now\.\nWhat stays for fees /m);
});

test("proposals: what is won in one is told and what collecting it costs stays, and the specks that a sale leaves are no position", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, [won, open] = proposals({ n: 301, wins: 0 }, { n: 302 });
  const back = async (index = "{}") => (await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus", "--chain", "100", "--dry-run"], { ...env, INDEX: index, SWEEP: "1" })).out.replaceAll("\r", "");
  markets([100, won.address, "futarchy"], [100, open.address, "futarchy"]);
  chains[100].give(wallets.opus, eth("6")).nonce(wallets.opus, 3);
  chains[100].dollars.set(GNO.toLowerCase(), 150);
  // both were sold, and a few hundred-thousandths of a token are left of each
  for (const t of [won.tokens[0], won.tokens[2], open.tokens[1], open.tokens[3]]) chains[100].give(wallets.opus, eth("0.0000132"), t);
  const sold = await back();
  assert.match(sold, /^Opus {5}about 5\.99\d* xDAI on Gnosis\n/m, "nothing stays for fees");
  assert.doesNotMatch(sold, /holds something|has won|looked up/);

  // the answer that wins pays, and the other one does not
  chains[100].give(wallets.opus, eth("5"), won.tokens[3]);
  assert.doesNotMatch(await back(), /holds something|has won|looked up/, "what has lost is worth nothing");
  chains[100].give(wallets.opus, eth("0.2"), won.tokens[0]);
  const wins = await back();
  assert.match(wins, /^Opus {5}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.match(wins, /^Opus has won something on Gnosis that is not collected yet\. To collect it: npm run queue -- redeem --yes --chain 100 --agent opus\nWhat stays for fees /m);

  // a thousandth of a dear token is a position all the same
  chains[100].give(wallets.opus, -eth("0.2"), won.tokens[0]).give(wallets.opus, eth("0.001"), open.tokens[1]);
  const held = await back();
  assert.match(held, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}"Will it snow\?" {3}npm run unwind -- 0x0*12e [^\n]*\nWhat stays for fees /im);
  assert.doesNotMatch(held, /has won|looked up/);
});

test("something in a proposal that is not on the list: it is named where the index knows its address, and said where it does not", slow, async () => {
  // the index does not know of proposals with more than two answers which token is theirs
  const to = privateKeyToAccount(generatePrivateKey()).address, [off, over, many] = proposals({ n: 303 }, { n: 304, wins: 1 }, { n: 305, outcomes: ["Red", "Green", "Blue"] });
  const back = async (...rows: Array<{ token: string; market?: string; amount?: string }>) => (await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus", "--chain", "100", "--dry-run"], { ...env, SWEEP: "1", INDEX: JSON.stringify({ ["100" + wallets.opus.toLowerCase()]: rows.map((r) => ({ amount: String(eth("3")), ...r })) }) })).out.replaceAll("\r", "");
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), off.tokens[2]).give(wallets.opus, eth("3"), many.tokens[4]).nonce(wallets.opus, 3);
  // and a token that belongs to none of them is not passed over, but the specks of one are. A coin that goes back to the person belongs to none, whoever lists it
  chains[100].give(wallets.opus, eth("2"), GNO).tokens.set(GNO.toLowerCase(), { symbol: "GNO", decimals: 18 });
  const strange = { token: addr(0xdead) }, speck = { ...strange, amount: String(eth("0.0001")) }, coin = { token: GNO, amount: String(eth("2")) };
  const [known, nameless, lost, nothing] = await Promise.all([back({ token: off.tokens[2], market: off.address }, coin), back({ token: many.tokens[4] }), back(strange), back(speck, coin)]);
  assert.match(known, /^ {9}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.match(known, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}a market that is not on this folder's list {3}npm run unwind -- 0x0*12f [^\n]*\nWhat stays for fees /im);
  assert.doesNotMatch(known, /looked up/);

  assert.match(nameless, /^ {9}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.match(nameless, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}a market that is not on this folder's list {3}npm run unwind -- 0x0*131 [^\n]*\nWhat stays for fees /im);
  assert.match(lost, /^Whether Opus still holds something in a market on Gnosis could not be looked up now\.\nWhat stays for fees /m);
  assert.match(nothing, /^Opus {5}2 GNO on Gnosis\n {9}about 5\.99\d* xDAI on Gnosis\n/m);
  assert.doesNotMatch(nothing, /holds something|has won|looked up|for fees/);

  // One that is decided says what it pays, also when it is not on the list, and then with the command that knows it
  chains[100].give(wallets.opus, eth("3"), over.tokens[1]);
  const won = await back({ token: over.tokens[1], market: over.address });
  assert.match(won, /^ {9}about 4\.99\d* xDAI on Gnosis, and 1 xDAI stays for fees\n/m);
  assert.match(won, /^Opus has won something on Gnosis in a market that is not on this folder's list\. To collect it: npm run redeem -- 0x0*130 --chain 100 --agent opus --expect-account 0x[0-9a-f]{40} --yes\nWhat stays for fees /im);
  // those on the list are known by their tokens, so nothing is said twice
  markets([100, off.address, "futarchy"], [100, over.address, "futarchy"], [100, many.address, "futarchy"]);
  const listed = await back({ token: off.tokens[2] }, { token: over.tokens[1] }, { token: many.tokens[4] });
  assert.match(listed, /^Opus still holds something in 2 markets on Gnosis\.[^\n]*\n[^\n]* 0x0*12f [^\n]*\n[^\n]* 0x0*131 [^\n]*\nOpus has won something on Gnosis that is not collected yet\. To collect it: npm run queue -- redeem --yes --chain 100 --agent opus\nWhat stays for fees /im);
});

test("a market that hangs on an outcome which did not come pays nothing any more: it is no position, and what the one above it paid out is", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, GATE = addr(0xb6), BELOW = addr(0xb7);
  rpc.market(100, GATE, { marketName: "Is it cold?" });
  const tokens = [0, 1, 2].map((i) => rpc.tokenOf(100, GATE, i));
  const above = (paid?: bigint[]) => ({ id: GATE, marketName: "Is it cold?", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: tokens, conditionId: ("0x" + "0".repeat(64)) as `0x${string}`, payoutReported: !!paid, payoutNumerators: paid ?? [0n, 0n, 0n] });
  const back = async () => (await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus", "--chain", "100", "--dry-run"], env)).out.replaceAll("\r", "");
  rpc.market(100, BELOW, { marketName: "Will it snow?", parentMarket: above(), parentOutcome: 0n, collateralToken: tokens[0] });
  markets([100, BELOW, "market"]);
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), rpc.tokenOf(100, BELOW, 0)).nonce(wallets.opus, 3);
  assert.match(await back(), /^Opus still holds something in 1 market on Gnosis\./m);
  rpc.market(100, BELOW, { marketName: "Will it snow?", parentMarket: above([0n, 1n, 0n]), parentOutcome: 0n, collateralToken: tokens[0] });
  const dead = await back();
  assert.match(dead, /^Opus {5}about 5\.99\d* xDAI on Gnosis\n/m);
  assert.doesNotMatch(dead, /holds something|has won|for fees/);

  // the same with proposals: the one below pays in tokens of the one above it, so that one is looked at, too
  const [first, second] = proposals({ n: 306, wins: 1, outcomes: ["Red", "Green", "Blue"] }, { n: 307, outcomes: ["Up", "Down", "Same"], below: 306 });
  markets([100, second.address, "futarchy"]);
  env.SWEEP = "1";
  chains[100].give(wallets.opus, eth("3"), second.tokens[0]);
  assert.doesNotMatch(await back(), /holds something|has won|for fees/);
  chains[100].give(wallets.opus, eth("3"), first.tokens[4]);
  assert.match(await back(), /^Opus has won something on Gnosis in a market that is not on this folder's list\. To collect it: npm run redeem -- 0x0*132 /im);
});

test("a market that cannot be read keeps nobody from the money that is in none", slow, async () => {
  // one market and one proposal on the list say nothing, and in a third the wallet holds something
  const to = privateKeyToAccount(generatePrivateKey()).address, silent = [RAIN, addr(0xb4)];
  markets([100, RAIN, "market"], [100, silent[1], "futarchy"], [100, HAIL, "market"]);
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), rpc.tokenOf(100, HAIL, 0)).nonce(wallets.opus, 3);
  chains[100].trouble = (_method, params) => (silent.some((m) => JSON.stringify(params).toLowerCase().includes(m.slice(2).toLowerCase())) ? new Error("busy") : undefined);
  const r = await wallet(["withdraw", "--to", to, "--agent", "opus", "--chain", "100"], "SEND");
  assert.equal(r.status, 0, r.out + r.err);
  near(chains[100].has(to), "5");
  assert.match(r.out, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}"Will it snow\?" {3}npm run unwind -- 0x0*b3 [^\n]*\nWhether Opus still holds something in another market on Gnosis could not be looked up now\.\r?$/im);
});

test("a list of markets that cannot be read keeps nobody from the money, and no network is blamed for it", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address, INDEX = JSON.stringify({ ["100" + wallets.opus.toLowerCase()]: [{ token: rpc.tokenOf(100, RAIN, 0), amount: String(eth("3")), market: RAIN }] });
  chains[100].give(wallets.opus, eth("6")).give(wallets.opus, eth("3"), rpc.tokenOf(100, RAIN, 0)).nonce(wallets.opus, 3);
  chains[10].give(wallets.fable, usdc("20"), COIN[10].address);
  copy.write("markets.json", '{ "markets": [ { "ref"');
  const damaged = "markets.json is damaged: it is not complete JSON. Correct it, or delete it and paste your markets again.";
  const seen = await wallet(), text = seen.out.replaceAll("\r", "");
  assert.equal(seen.status, 0, text + seen.err);
  assert.equal(text.split(damaged).length, 2, "it is said once: " + text);
  assert.match(text, /^Opus [^\n]*\n {9}Gnosis: 6 xDAI\n/m);
  assert.match(text, /^Fable [^\n]*\n {9}Optimism: 20 USDC\n/m);
  assert.match(text, /^Astra [^\n]*\n {9}nothing in it\n/m);
  assert.doesNotMatch(text, /could (not )?be read|no market on|does not use|needs/);
  const r = await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus"], { ...env, INDEX, TYPED: "SEND" }, "keyboard.ts"), said = r.out.replaceAll("\r", "");
  assert.equal(r.status, 0, said + r.err);
  assert.equal(said.split(damaged).length, 2, "it is said once: " + said);
  near(chains[100].has(to), "5");
  assert.match(said, /^Opus still holds something in 1 market on Gnosis\.[^\n]*\n {2}a market that is not on this folder's list {3}npm run unwind -- 0x0*b1 /im, "what is in a market is found without the list");
});

test("what is sent and no block takes is on its way: nobody is told that it was not sent, or that it is still in the wallet", slow, async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  chains[100].give(wallets.opus, eth("6"));
  const r = await copy.start("wallet", ["withdraw", "--to", to, "--agent", "opus", "--chain", "100"], { ...env, TYPED: "SEND", NO_BLOCK: "1" }, "keyboard.ts"), text = r.out.replaceAll("\r", "");
  assert.equal(r.status, 1, text + r.err);
  assert.match(text, /^ {2}waits {4}Opus {5}5\.99\d* xDAI on Gnosis {3}https:\/\/gnosisscan\.io\/tx\/0x[0-9a-f]{64}\nWhat waits was sent, and the network has not taken it yet\. It can still go through by itself\. Type the same command again in an hour: it sends what is still in the wallet then\.\n$/m);
  assert.doesNotMatch(text, /not sent|still in the wallet\.|Done\./);
  // one that waits from before keeps the next from being sent. The command that clears the way has no key where only the words were typed
  const secret = newWords(), [opus] = accountsOf(secret);
  chains[100].give(opus.address, eth("6")).waiting = 1;
  const words = await copy.start("wallet", ["withdraw", "--from-words", "--to", to, "--agent", "opus", "--chain", "100"], { ...env, TYPED: secret + "|SEND" }, "keyboard.ts");
  assert.match(words.out, /^ {2}not sent: Opus on Gnosis: An earlier transaction of this wallet is still waiting\. Try again in a few minutes\.\r?\nWhat was not sent is still in the wallet\. The same command tries it again\.\r?$/m);
});

/** With what the agent thinks of it, for which its market asks far too little: that has pools with plenty of money in them from now on. */
const trade = (id: string, agent: string, chain: ChainId, market: Address, over: Partial<Item> = {}): Item => {
  for (const p of rpc.prices(chain, market, [0.4, 0.57])) for (const t of [p.token, p.quote]) chains[chain].give(p.address, eth("1000000"), t.address);
  return { id, createdAt: new Date().toISOString(), agent, chain, market, outcome: 0, route: "direct", size: "2.4", usd: 3, allowAdd: false, reasons: ["--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1"], ...over };
};
const queue = (agent: string, ...items: Item[]) => copy.write("agents/" + agent + "/.queue/pending.jsonl", items.map((i) => JSON.stringify(i) + "\n").join(""));
const file = (agent: string, name: string) => path.join(copy.root, "agents", agent, ".queue", name);
const lines = <T>(agent: string, name: string): T[] => (existsSync(file(agent, name)) ? readFileSync(file(agent, name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);
const execute = (agent: string, chain: ChainId, ...more: string[]) => copy.start("queue", ["execute", "--agent", agent, "--chain", String(chain), ...more], env);
const started = () => (existsSync(path.join(copy.root, "sent.txt")) ? readFileSync(path.join(copy.root, "sent.txt"), "utf8").trim().split("\n") : []);

test("the script that sends the trades makes the money ready first, for this agent only, and writes it down where only money is written", slow, async () => {
  chains[100].give(wallets.opus, eth("21")).give(wallets.fable, eth("21"));
  queue("opus", trade("one", "opus", 100, RAIN), trade("two", "opus", 100, RAIN, { allowAdd: true }));
  const dry = await execute("opus", 100);
  assert.equal(chains[100].sent.length, 0, "without --yes nothing is sent: " + dry.out + dry.err);
  rmSync(path.join(copy.root, "sent.txt"), { force: true });
  queue("opus", trade("one", "opus", 100, RAIN), trade("two", "opus", 100, RAIN, { allowAdd: true }));
  const r = await execute("opus", 100, "--yes");
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(chains[100].sent.map((s) => [s.from, s.does]), [[wallets.opus, "depositXDAI"]], "once for both trades");
  assert.deepEqual([chains[100].has(wallets.opus, SAVINGS[100].address), chains[100].has(wallets.fable), started().length], [eth("16"), eth("21"), 2]);
  assert.ok(r.out.indexOf("16 sDAI arrived") < r.out.indexOf("running  npm run trade"), r.out);
  assert.deepEqual(lines<Changed>("opus", "conversions.jsonl").map((c) => [c.state, c.gave, c.got, c.why]), [["begun", "20 xDAI", "16 sDAI", "to trade"], ["done", "20 xDAI", "16 sDAI", "to trade"]]);
  const spent = lines<{ fee?: string; usd: number }>("opus", "spend.jsonl");
  assert.deepEqual([spent.filter((s) => !s.fee), lines("fable", "conversions.jsonl"), lines<Item & { status: string }>("opus", "executed.jsonl").map((e) => e.status)], [[], [], ["done", "done"]], "a change is no trade: it does not count against the limits");
  assert.deepEqual([spent.length, spent[0].usd > 0 && spent[0].usd < 0.01, lines("fable", "spend.jsonl")], [1, true, []], "what the network took for it has left the wallet: " + JSON.stringify(spent));
});

test("a trade typed without --agent, in a folder whose old wallet is an agent's now: it is refused before its money is changed", slow, async () => {
  // what every command that opens a position does; the limits are asked, and the trade written down, only after the change
  copy.write("src/pay.ts", `import "./env.js";\nimport { getPublicClient, getWalletClient } from "./clients.js";\nimport { SAVINGS } from "./fund.js";\nimport { coinFirst } from "./top-up.js";\nconst first = await coinFirst(getPublicClient(100) as never, 100, process.env.LIQUIDITY_WALLET as "0x", SAVINGS[100].address, 10n ** 18n);\nawait first.send(getWalletClient(100));\n`);
  chains[100].give(wallets.opus, eth("21"));
  const typed = (...more: string[]) => copy.start("pay", more, { ...env, LIQUIDITY_WALLET: wallets.opus });
  const no = await typed();
  assert.deepEqual([no.status === 0, chains[100].sent.length], [false, 0], no.out + no.err);
  assert.match(no.err, new RegExp("The wallet " + wallets.opus + " is Opus's, and only that agent sends from it, within its own limits\\. Add this: --agent opus"));
  const yes = await typed("--agent", "opus");
  assert.deepEqual([yes.status, chains[100].sent.map((s) => s.does)], [0, ["depositXDAI"]], yes.out + yes.err);
});

test("a trade that cannot be paid for now stays in the queue, what to do is said, and the next run sends it", slow, async () => {
  chains[10].give(wallets.opus, usdc("20"), COIN[10].address).give(wallets.opus, eth("0.001")).give(POOL, -eth("50"), SAVINGS[10].address);
  queue("opus", trade("snow", "opus", 10, SNOW));
  const r = await execute("opus", 10, "--yes");
  assert.equal(r.status, 8, r.out + r.err);
  assert.match(r.out, /^NOT ALL {2}Some things could not be done just now: paying for the trade snow\. The next run tries again\.\r?$/m);
  assert.match(r.err, /^ {2}waiting {2}snow {2}On Optimism 3\.\d+ USDC cannot be changed into sUSDS now: Spark has no sUSDS left and on Uniswap the pool has none left to give\. The trade stays in the queue, and the next run tries again\.\r?$/m, r.out + r.err);
  assert.deepEqual([lines("opus", "pending.jsonl").length, lines("opus", "executed.jsonl"), started(), chains[10].sent.length], [1, [], [], 0]);
  const status = await copy.start("status", ["--agent", "opus"], env);
  assert.match(status.out, /Optimism: 20 USDC \(\$20\.00\) to trade with and 0\.001 ETH for fees\. In the last 24 hours a trade here could not be paid for: On Optimism 3\.\d+ USDC cannot be changed into sUSDS now/, status.out + status.err);
  // the reason can end with a command, so nothing comes behind it
  const USDT = getAddress("0x94b008aa00579c1307b0ef2c499ad98a8ce58e58");
  chains[10].tokens.set(USDT.toLowerCase(), { symbol: "USDT", decimals: 6 });
  chains[10].give(wallets.opus, usdc("7"), USDT);
  const said = (await copy.start("wallet", ["--agent", "opus"], env)).out;
  assert.match(said, /for fees\. The bot does not trade with the 7 USDT in it: withdraw sends it back to you\. In the last 24 hours a trade here could not be paid for: On Optimism 3\.\d+ USDC cannot be changed into sUSDS now: .*none left to give\r?$/m, said);
  chains[10].give(wallets.opus, -usdc("7"), USDT);

  chains[10].spark(usdc("1"), eth("1000"));
  const next = await execute("opus", 10, "--yes");
  assert.equal(next.status, 0, next.out + next.err);
  assert.deepEqual([lines("opus", "pending.jsonl"), started().length, chains[10].sent.map((s) => s.does)], [[], 1, ["approve", "swapExactIn"]]);
  assert.doesNotMatch((await copy.start("status", ["--agent", "opus"], env)).out, /cannot be changed/);
});

test("with a proposal on the list no more is changed than the trade needs", slow, async () => {
  chains[100].give(wallets.opus, eth("21"));
  markets([100, RAIN, "market"], [100, SNOW, "futarchy"]);
  queue("opus", trade("one", "opus", 100, RAIN));
  const r = await execute("opus", 100, "--yes");
  assert.equal(r.status, 0, r.out + r.err);
  near(chains[100].has(wallets.opus, SAVINGS[100].address), "2.4");
  near(chains[100].has(wallets.opus), "18");
});

test("the PC goes off between the change and the trade: the next run finds the money, and changes nothing twice", slow, async () => {
  chains[8453].give(wallets.opus, usdc("20"), COIN[8453].address).give(wallets.opus, eth("0.001"));
  markets([8453, SNOW, "market"]);
  rpc.market(8453, SNOW, {});
  queue("opus", trade("one", "opus", 8453, SNOW));
  // the endpoint stops answering when the change is sent, and the program is ended while it waits
  const ledger = chains[8453];
  let over = false;
  ledger.trouble = (method) => (over && method === "eth_getTransactionReceipt" ? new Error("nothing") : undefined);
  const watch = setInterval(() => (over ||= ledger.sent.length >= 2), 5);
  const run = execute("opus", 8453, "--yes");
  while (ledger.sent.length < 2) await new Promise((r) => setTimeout(r, 20));
  const lock = readFileSync(file("opus", "execute.lock"), "utf8");
  process.kill(Number(lock.split(" ")[0]));
  await run;
  clearInterval(watch);
  const steps = existsSync(file("opus", "steps")) ? readdirSync(file("opus", "steps")).map((f) => path.join(file("opus", "steps"), f)) : [];
  nobodyHas([file("opus", "execute.lock"), path.join(copy.root, "keys", wallets.opus + ".sending"), ...steps]);
  ledger.trouble = () => undefined;
  assert.deepEqual([ledger.has(wallets.opus, SAVINGS[8453].address), lines<Changed>("opus", "conversions.jsonl").at(-1)!.state, started()], [eth("16"), "begun", []]);
  const next = await execute("opus", 8453, "--yes");
  assert.equal(next.status, 0, next.out + next.err);
  assert.deepEqual([ledger.sent.length, started().length], [2, 1]);
});
