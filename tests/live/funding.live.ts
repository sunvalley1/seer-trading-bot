/**
 * The money's whole way, on the test chain (tests/live/chain) with the real contracts: an empty wallet says what to send it, gets
 * exactly that and nothing else, trades, and gives everything back as the coin that was sent. What each wallet has is printed at every
 * step. Then the same when something goes wrong on the way. No money moves, and nothing signed leaves this PC.
 *
 * No market is named here. SEER_TEST_MARKETS names one for each chain that is tested: "100:0x...,10:0x...,8453:0x...@1,1:0x...@3@direct".
 * The two things after the address are the size of the trade, 3 when there is none, and its route, split when there is none.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, formatUnits, getAddress, isAddressEqual, keccak256, numberToHex, parseEther, parseUnits, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN_SHORT, NATIVE_SYMBOL, SAVINGS_RATE, SPARK_PSM3, WRAPPED_NATIVE, type ChainId } from "../../src/config.js";
import type { Changed } from "../../src/convert.js";
import { DEXES } from "../../src/dex.js";
import { after as less, COIN, MOST_LOST, SAVINGS } from "../../src/fund.js";
import { nobodyHas } from "../gone.js";
import type { Bot } from "./chain/bot.js";
import { PLACES } from "./chain/endpoints.js";
import { view } from "./chain/markets.js";
import { startTestNet } from "./chain/server.js";
import { spending } from "./scene.js";

const MARKETS = (process.env.SEER_TEST_MARKETS ?? "").split(",").filter(Boolean).map((x) => {
  const [where, size = "3", route = "split"] = x.split("@"), [chain, address] = where.split(":");
  return { chain: Number(chain) as ChainId, market: getAddress(address), size, route };
});
const net = await startTestNet();
after(() => net.stop());
const LIMITS = { BANKROLL_MAX: "20", MAX_TRADE: "5", MAX_DAILY: "10" };
/** What the agent thinks of the first outcome, for which every market here asks less: without numbers of its own no trade is queued. */
const SURE = ["--own", "0=0.97", "--bankroll", "20", "--weight", "1"];
const [TRANSFER] = encodeEventTopics({ abi: erc20Abi, eventName: "Transfer" });
const nobody = (): Address => privateKeyToAccount(generatePrivateKey()).address;

/** What a wallet has: of the chain's own coin, of the coin that a person sends, of the savings dollar, and of everything else. */
async function has(chain: ChainId, wallet: Address) {
  const all = await net.holdings(chain, wallet), of = (t?: Address) => all.find((h) => t && isAddressEqual(h.token, t))?.amount ?? 0n;
  const native = await (await net.chain(chain)).balance(wallet);
  // asked for by itself: Ethereum's sDAI says nothing of a deposit in the way that tokens do, so the test chain does not know that the wallet has some
  const savings = (await net.read(chain, SAVINGS[chain].address, "balanceOf(address) returns (uint256)", [wallet])) as bigint;
  return { native, coin: of(COIN[chain].address), savings, rest: all.filter((h) => h.amount && ![COIN[chain].address, SAVINGS[chain].address].some((t) => t && isAddressEqual(t, h.token))) };
}
type Has = Awaited<ReturnType<typeof has>>;
const words = (chain: ChainId, h: Has) => [formatUnits(h.native, 18) + " " + NATIVE_SYMBOL[chain], ...(COIN[chain].address ? [formatUnits(h.coin, COIN[chain].decimals) + " " + COIN[chain].symbol] : []), formatUnits(h.savings, 18) + " " + SAVINGS[chain].symbol, ...h.rest.map((r) => formatUnits(r.amount, r.decimals) + " " + r.symbol)].join(", ");
async function note(chain: ChainId, what: string, wallet: Address): Promise<Has> {
  const h = await has(chain, wallet);
  console.log("  " + CHAIN_SHORT[chain].padEnd(9) + what.padEnd(34) + words(chain, h));
  return h;
}

/**
 * The open markets on Ethereum are not made for trading: whoever answers has to put up more than anybody would, which the bot refuses
 * (market-state.ts), and their pools have room for some cents, which the gas would eat up. Here it is only about the money, so on this
 * chain the oracle asks for less (field 7 of a question), gas is cheap, and somebody has put a lot into the pool of the first outcome.
 */
const deep = new Set<string>();
async function deepen(chain: ChainId, market: Address): Promise<void> {
  if (deep.has(chain + market)) return;
  deep.add(chain + market);
  const whale = nobody(), { nfpm, factory } = DEXES[chain], cash = PLACES[chain].cash, fee = "100", much = "10000";
  const [first] = (await net.read(chain, market, "wrappedOutcome(uint256) returns (address, bytes)", ["0"])) as [Address];
  assert.notEqual(await net.read(chain, factory, "getPool(address,address,uint24) returns (address)", [first, cash, fee]), "0x" + "0".repeat(40), "there is a pool");
  await net.fund(chain, whale, { cash: much, gas: "1" });
  await net.give(chain, whale, market, [0], much);
  for (const t of [first, cash]) await net.as(chain, whale, t, "approve(address,uint256)", [nfpm, String(parseEther(much))]);
  const pair = [first, cash].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)), all = String(parseEther(much));
  const put = await net.as(chain, whale, nfpm, "mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline) p)", [JSON.stringify([...pair, fee, "-887272", "887272", all, all, "0", "0", whale, "99999999999"])]);
  console.log("  " + CHAIN_SHORT[chain].padEnd(9) + "somebody has put money into its pool:" + put.replace(/^\d+ gas/, "").replace(/ from 0x\w+ to 0x\w+/g, "").replace(/\s+/g, " "));
}
async function easyToTrade(chain: ChainId, market: Address): Promise<void> {
  await deepen(chain, market);
  await net.gasPrice(chain, "0.001");
  const c = await net.chain(chain), { reality } = PLACES[chain], most = parseEther("0.1");
  for (const q of await view<Hex[]>(c, market, "questionsIds")) {
    if ((await view<bigint>(c, reality, "getMinBond", [q])) <= most) continue;
    const place = numberToHex(BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [q, 4n]))) + 7n, { size: 32 });
    await c.put({ [reality]: { stateDiff: { [place]: numberToHex(most, { size: 32 }) } } });
    assert.equal(await view<bigint>(c, reality, "getMinBond", [q]), most);
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + "in this test the oracle asks for 0.1 ETH behind an answer, and gas is cheap; on the real chain both are more");
  }
}

/** A bot with an empty wallet and this market on its list. */
async function empty(chain: ChainId, market: Address, env: Record<string, string> = {}): Promise<Bot> {
  if (Number(chain) === 1) await easyToTrade(chain, market);
  const bot = await net.bot({ chain, env: { ...LIMITS, ...env } });
  bot.write("markets.json", JSON.stringify({ markets: [{ ref: market, chain, address: market, kind: "market", site: "app", name: "The market of this test", active: true, addedAt: "" }] }));
  return bot;
}
/** One of the bot's commands. What is left of one that was ended in the middle is as after a power cut: nobody has its number any more (gone.ts). */
async function run(bot: Bot, name: string, args: string[], o: { answers?: string[]; minutes?: number } = {}) {
  const r = await bot.run(name, args, o), records = path.join(bot.folder, ".queue"), steps = path.join(records, "steps");
  nobodyHas([path.join(records, "execute.lock"), path.join(bot.folder, "keys", bot.address + ".sending"), ...(existsSync(steps) ? readdirSync(steps).map((f) => path.join(steps, f)) : [])]);
  return r;
}
const ran = async (bot: Bot, name: string, args: string[], o: { answers?: string[]; minutes?: number } = {}) => {
  const r = await run(bot, name, args, o);
  assert.equal(r.status, 0, name + " " + args.join(" ") + "\n" + r.out);
  return r.out.replaceAll("\r", "");
};
/** What the bot asks a person to send, sent as it says: "20 USDC on Optimism, and 0.001 ETH on Optimism for fees". */
async function send(chain: ChainId, bot: Bot, asks: string): Promise<{ coin: bigint; native: bigint }> {
  const sent = { coin: 0n, native: 0n };
  for (const [, amount, symbol, on] of asks.replace(/\([^)]*\)/g, "").matchAll(/([\d.]+) (\w+) on (\w+)/g)) {
    assert.equal(on, CHAIN_SHORT[chain]);
    const native = symbol === NATIVE_SYMBOL[chain];
    assert.ok(native || symbol === COIN[chain].symbol, "a coin that nobody was told of: " + symbol);
    await net.fund(chain, bot.address, native ? { gas: amount } : { cash: amount, token: COIN[chain].address });
    if (native) sent.native += parseEther(amount);
    else sent.coin += parseUnits(amount, COIN[chain].decimals);
  }
  return sent;
}
const needs = (out: string) => /To trade it needs (?:more: )?(.*?)(?:\. In the last 24 hours.*)?$/m.exec(out)?.[1];
const changes = (bot: Bot): Changed[] => {
  const file = path.join(bot.folder, ".queue", "conversions.jsonl"), all = new Map<string, Changed>();
  for (const line of existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []) all.set(JSON.parse(line).id, JSON.parse(line));
  return [...all.values()];
};
const sentBy = async (chain: ChainId, wallet: Address) => (await net.chain(chain)).txs.filter((t) => isAddressEqual(t.from, wallet));
/** How often this wallet has given away the coin that a person sent: each change does it once, whatever permissions went before. */
async function changed(chain: ChainId, bot: Bot): Promise<number> {
  const coin = COIN[chain].address, me = bot.address.slice(2).toLowerCase();
  return (await sentBy(chain, bot.address)).filter((t) => (coin ? (t.logs ?? []).some((l) => isAddressEqual(l.address, coin) && l.topics[0] === TRANSFER && l.topics[1].toLowerCase().endsWith(me)) : t.value > parseEther("1"))).length;
}

for (const { chain, market, size, route } of MARKETS)
  test(CHAIN_SHORT[chain] + ": from an empty wallet to a trade, and back to the coin that was sent", { timeout: 1_800_000 }, async () => {
    const id = String(chain), bot = await empty(chain, market), me = bot.address, to = nobody();
    const list = ["--chain", id], coin = COIN[chain], one = 10n ** BigInt(coin.decimals);
    await note(chain, "at first", me);

    // ---- what to send
    const asks = needs(await ran(bot, "wallet", list))!;
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + "it asks for: " + asks);
    const sent = await send(chain, bot, asks);
    await note(chain, "sent as it asked", me);
    assert.equal(needs(await ran(bot, "wallet", list)), undefined, "what it asked for is enough");

    // ---- an AI looks at a trade before anything is changed
    const trade = [market, ...list, "--outcome", "0", "--route", route, "--size", size];
    const look = await ran(bot, "trade", [...trade, "--dry-run", "--expect-account", "me"]);
    assert.match(look, /^FIRST {4}.* (is|are) changed into .* by .*$/m);
    assert.match(look, /every call succeeds|^DRY RUN {2}Nothing was sent\./m);
    assert.equal((await sentBy(chain, me)).length, 0);

    // ---- the script that sends the trades
    await ran(bot, "queue", ["add", market, ...list, "--outcome", "0", "--route", route, "--size", size, ...SURE]);
    const out = await ran(bot, "queue", ["execute", "--yes", ...list], { minutes: 15 });
    for (const l of out.split("\n").filter((l) => /^ {2}money/.test(l))) console.log("  " + CHAIN_SHORT[chain].padEnd(9) + l.trim());
    const [change, ...more] = changes(bot);
    assert.deepEqual([change.state, change.why, more.length], ["done", "to trade", 0], out);
    const traded = await note(chain, "after its first trade", me);
    assert.ok(traded.savings > 0n && traded.rest.length > 0, "it has the savings dollar and holds something: " + out);
    assert.ok(change.cost <= MOST_LOST * 20.01, "it lost $" + change.cost);
    assert.equal(spending(bot.folder).trades.length, 1, "only the trade counts against the limits, and the network's fees");
    if (coin.address) assert.ok(traded.coin < one / 100n, "all that the agent plans with was changed at once");

    // ---- and back, while something is still in the market
    const first = await ran(bot, "wallet", ["withdraw", ...list, "--to", to], { answers: ["SEND"], minutes: 15 });
    console.log(first.split("\n").filter((l) => /^(This bot| {2}(changed|sent) | {9})/.test(l)).map((l) => "  " + CHAIN_SHORT[chain].padEnd(9) + "| " + l.replace(/https:\S+/, "").trim()).join("\n"));
    const command = /^ {2}"The market of this test" {3}npm run (unwind) -- (.*)$/m.exec(first);
    assert.ok(command, "it says how to get out of the market: " + first);
    const kept = await note(chain, "after withdraw", me);
    assert.ok(kept.savings < parseEther("0.01") && kept.coin < one / 100n && kept.native > 0n && kept.rest.length === traded.rest.length, "what the fees need stays, and what is in the market");
    await note(chain, "the person has", to);

    // ---- out of the market with the command that it named, and the rest
    const sold = await ran(bot, "unwind", command[2].split(" "), { minutes: 15 });
    console.log(sold.trimEnd().split("\n").filter((l) => l.trim() && !/^ {2}(submitted|tx|ok) /.test(l)).slice(-8).map((l) => "  " + CHAIN_SHORT[chain].padEnd(9) + "| " + l.slice(0, 300)).join("\n"));
    await note(chain, "after that command", me);
    // a last bit that nobody buys can be left of the position, and for that one the money for fees would stay
    await ran(bot, "wallet", ["withdraw", ...list, "--all", "--to", to], { answers: ["SEND"], minutes: 15 });
    const left = await note(chain, "after withdraw again", me), back = await note(chain, "the person has", to);
    assert.ok(left.savings < parseEther("0.01") && left.coin < one / 100n && left.native < (chain === 100 ? parseEther("0.01") : parseEther("0.00005")), "nothing worth a cent is left");
    assert.equal(back.savings, 0n, "the person never gets a coin that they do not know");

    // ---- the account
    const gave = coin.address ? sent.coin : sent.native, got = coin.address ? back.coin : back.native;
    const lost = Number(formatUnits(gave - got, coin.decimals)), fees = Number(formatUnits(sent.native - back.native, 18));
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + "sent " + formatUnits(gave, coin.decimals) + " " + coin.symbol + ", got back " + formatUnits(got, coin.decimals) + ": the trade, its way out and all changes cost " + lost.toFixed(4) + (coin.address ? ", and the fees " + fees.toFixed(8) + " " + NATIVE_SYMBOL[chain] : ""));
    assert.ok(lost >= 0 && lost < 0.6, "of 20 dollars " + lost + " are gone");
  });
if (!MARKETS.length) test("the money's whole way", { skip: "name a market for each chain in SEER_TEST_MARKETS" }, () => {});

// ---------------------------------------------------------------- when something goes wrong

const FEES = { 100: "1", 10: "0.001", 8453: "0.001", 1: "0.01" } as const;
/** A bot whose wallet has what it asked for, and a trade in its queue. */
async function ready({ chain, market, size, route }: (typeof MARKETS)[number], money: { coin?: string; fees?: string } = {}, env: Record<string, string> = {}): Promise<Bot> {
  const bot = await empty(chain, market, env), coin = money.coin ?? "20", fees = money.fees ?? FEES[chain];
  if (COIN[chain].address) await net.fund(chain, bot.address, { cash: coin, token: COIN[chain].address });
  const native = COIN[chain].address ? fees : String(Number(coin) + Number(fees));
  if (Number(native)) await net.fund(chain, bot.address, { gas: native });
  await ran(bot, "queue", ["add", market, "--chain", String(chain), "--outcome", "0", "--route", route, "--size", size, ...SURE]);
  return bot;
}
const execute = async (chain: ChainId, bot: Bot, minutes = 15) => {
  const r = await run(bot, "queue", ["execute", "--yes", "--chain", String(chain)], { minutes });
  return { ...r, out: r.out.replaceAll("\r", "") };
};
const queued = (bot: Bot) => {
  const file = path.join(bot.folder, ".queue", "pending.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).length : 0;
};
const show = (text: string) => console.log(text.split("\n").filter((l) => /^ {2}(money|waiting|waits|running|FAILED|UNVERIFIED|not now)|not now:/.test(l)).map((l) => "    | " + l.trim().slice(0, 420)).join("\n"));
const deeds = async (chain: ChainId, bot: Bot) => (await sentBy(chain, bot.address)).length;
/** All that a command said, for whoever reads the output of this test. */
const read = (text: string) => console.log(text.split("\n").filter((l) => l.trim() && !/^npm run|https:/.test(l)).map((l) => "    | " + l.trimEnd().slice(0, 420)).join("\n"));
/** What one savings dollar is changed for, in the coin that it is made from. */
async function worth(chain: ChainId): Promise<number> {
  const root = SAVINGS[chain].address, spark = SAVINGS_RATE[chain]?.[root.toLowerCase()];
  const rate = await (spark ? net.read(chain, spark.provider, "getConversionRate() returns (uint256)", []) : net.read(chain, root, "convertToAssets(uint256) returns (uint256)", [String(10n ** 27n)]));
  return Number(formatUnits(BigInt(String(rate)), 27));
}
/** What people send by mistake: xDAI wrapped, or a dollar that has the right name on the wrong contract. */
const WRONG: Record<number, Address> = { 100: WRAPPED_NATIVE[100]!, 10: "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", 8453: "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", 1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" };

for (const m of MARKETS) {
  const { chain } = m, on = CHAIN_SHORT[chain], list = ["--chain", String(chain)];
  const few = COIN[chain].address ? "0" : "0.0001";

  test(on + ": too little for the fees, in and out: it says how much to send, and that is enough", { timeout: 1_800_000 }, async () => {
    const bot = await ready(m, { coin: COIN[chain].address ? "20" : "0", fees: few });
    const first = await execute(chain, bot);
    show(first.out);
    const asks = /^ {2}waiting .* Send 0x\w{40} (.*)\. The trade stays in the queue, and the next run tries again\.$/m.exec(first.out)?.[1];
    assert.ok(asks && queued(bot) === 1 && !(await deeds(chain, bot)), first.out);
    assert.ok(first.status === 8 && /^NOT ALL {2}.*paying for the trade /m.test(first.out), "whoever started it knows that something is left: " + first.out);
    // a person who changes their mind
    if (COIN[chain].address) {
      const back = await run(bot, "wallet", ["withdraw", ...list, "--to", nobody()], { answers: ["SEND"] });
      show(back.out);
      const little = /not now: the wallet has .*, too little for the fees\. Send it (.*), then type this command again/.exec(back.out)?.[1];
      assert.ok(little && back.status === 1 && !(await deeds(chain, bot)), back.out);
      await send(chain, bot, little);
      const to = nobody();
      await ran(bot, "wallet", ["withdraw", ...list, "--to", to, "--amount", "5"], { answers: ["SEND"] });
      assert.equal((await note(chain, "5 of it sent back, the person has", to)).coin, parseUnits("5", COIN[chain].decimals));
    }
    await send(chain, bot, asks);
    if (!COIN[chain].address) await net.fund(chain, bot.address, { gas: "20" });
    const next = await execute(chain, bot);
    show(next.out);
    assert.deepEqual([next.status, queued(bot), changes(bot).map((c) => c.state)], [0, 0, ["done"]], next.out);
  });

  test(on + ": the PC goes off after each step of the change: nothing is done twice, and the trade is sent", { timeout: 1_800_000 }, async () => {
    for (const tx of COIN[chain].address ? [1, 2] : [1]) {
      const bot = await ready(m);
      net.fault({ kind: "kill-all", tx });
      const cut = await execute(chain, bot);
      show(cut.out);
      const before = await note(chain, "the PC went off at step " + tx, bot.address);
      assert.deepEqual([queued(bot), changes(bot).at(-1)?.state, await deeds(chain, bot)], [1, "begun", tx], "it is known that something was begun: " + cut.out);
      const next = await execute(chain, bot);
      show(next.out);
      assert.deepEqual([next.status, queued(bot)], [0, 0], next.out);
      await note(chain, "after the next run", bot.address);
      assert.equal(await changed(chain, bot), 1, "it was changed once, whichever run did it");
      assert.ok(before.native > 0n);
    }
  });

  test(on + ": the PC goes off when a typed trade has just changed the money: no trade has begun, and typed again it goes on from there", { timeout: 1_800_000 }, async () => {
    const bot = await empty(chain, m.market), coin = COIN[chain], trade = [m.market, ...list, "--outcome", "0", "--route", m.route, "--size", m.size, "--yes", "--expect-account", "me"];
    if (coin.address) await net.fund(chain, bot.address, { cash: "20", token: coin.address });
    await net.fund(chain, bot.address, { gas: coin.address ? FEES[chain] : "21" });
    net.fault({ kind: "kill-all", tx: coin.address ? 2 : 1 });
    const cut = await run(bot, "trade", trade, { minutes: 15 }), then = await note(chain, "the PC went off after the change", bot.address);
    assert.deepEqual([changes(bot).map((c) => c.state), then.rest.length, then.savings > 0n], [["begun"], 0, true], cut.out);
    // whatever runs next finds what was sent, and it is no trade that somebody has to finish
    const next = await execute(chain, bot), says = await ran(bot, "wallet", list);
    assert.doesNotMatch(next.out + says, /HALF|in the middle|could not be paid for/);
    assert.equal(next.status, 0, next.out);
    await ran(bot, "trade", trade, { minutes: 15 });
    assert.ok((await note(chain, "typed again", bot.address)).rest.length > 0, "the trade is there");
    assert.equal(await changed(chain, bot), 1, "it was changed once");
  });

  test(on + ": a trade that a person types: its own command changes the money first, once, and that is no spending", { timeout: 1_800_000 }, async () => {
    const bot = await empty(chain, m.market), coin = COIN[chain], trade = [m.market, ...list, "--outcome", "0", "--route", m.route, "--size", m.size, "--yes", "--expect-account", "me"];
    if (coin.address) await net.fund(chain, bot.address, { cash: "20", token: coin.address });
    await net.fund(chain, bot.address, { gas: coin.address ? FEES[chain] : "21" });
    await note(chain, "sent to it", bot.address);
    read((await ran(bot, "trade", trade, { minutes: 15 })).split("\n").filter((l) => /^(FIRST|CHECK|LIMITS|DONE|BOUGHT|HOLDS)/.test(l)).join("\n"));
    const after = await note(chain, "after the trade", bot.address);
    assert.deepEqual(changes(bot).map((c) => [c.state, c.why]), [["done", "to trade"]]);
    const spent = spending(bot.folder).trades.map((l) => l.usd);
    assert.ok(after.rest.length > 0 && after.savings > 0n && spent.length === 1 && spent[0] < 5, "the trade is there, and only it counts: " + spent);
  });

  test(on + ": the PC goes off after each step of the way back: the next withdraw sends the rest, and nothing is lost", { timeout: 2_400_000 }, async () => {
    const coin = COIN[chain], root = SAVINGS[chain];
    for (let tx = 1, last = 9; tx <= last; tx++) {
      const bot = await empty(chain, m.market), to = nobody(), back = () => run(bot, "wallet", ["withdraw", ...list, "--to", to], { answers: ["SEND"], minutes: 15 });
      await net.fund(chain, bot.address, { cash: "8", token: root.address });
      if (coin.address) await net.fund(chain, bot.address, { cash: "10", token: coin.address });
      await net.fund(chain, bot.address, { gas: coin.address ? FEES[chain] : "11" });
      net.fault({ kind: "kill-all", tx });
      const cut = await back(), step = (await sentBy(chain, bot.address)).length;
      assert.equal(step, tx, "it was cut off right after this transaction: " + cut.out);
      const then = await note(chain, "the PC went off at step " + tx, bot.address), sent = await has(chain, to);
      const next = await back();
      await net.calm();
      const left = await has(chain, bot.address), got = await note(chain, "the person has in the end", to);
      assert.equal(next.status, 0, next.out);
      // 10 of the coin, and what 8 savings dollars are worth
      const all = Number(formatUnits(coin.address ? got.coin : got.native, coin.decimals)), should = (coin.address ? 10 : 11) + 8 * (await worth(chain));
      assert.ok(Math.abs(all / should - 1) < 0.003, "of " + should + " " + coin.symbol + " " + all + " arrived");
      assert.ok(left.savings === 0n && left.coin === 0n && got.savings === 0n && (!coin.address || got.native > 0n), "nothing is left, and the money for fees came last");
      // the chain's own coin goes last: once that has left, the way back is at its end
      if (sent.native > 0n || (!then.savings && !then.coin && !coin.address && then.native < parseEther("0.01"))) last = tx;
    }
  });

  test(on + ": the change gets stuck: the trade waits for it, and once it is through nothing is changed again", { timeout: 2_400_000 }, async () => {
    const bot = await ready(m);
    net.fault({ kind: "stuck", tx: 1 });
    const slow = await execute(chain, bot, 25);
    show(slow.out);
    console.log("    after " + slow.seconds + " s: exit " + slow.status + ", in the queue " + queued(bot));
    await net.calm();
    const next = queued(bot) ? await execute(chain, bot, 25) : slow;
    show(next.out);
    await note(chain, "after the next run", bot.address);
    assert.deepEqual([next.status, queued(bot)], [0, 0], next.out);
    assert.ok((await has(chain, bot.address)).rest.length > 0, "the trade is there");
  });

  test(on + ": one endpoint is half an hour behind: it is not believed", { timeout: 1_800_000 }, async () => {
    const bot = await ready(m);
    net.jump(3600);
    const host = { 100: "rpc.gnosis.gateway.fm", 10: "mainnet.optimism.io", 8453: "mainnet.base.org", 1: "eth.rpc.blxrbdn.com" }[chain];
    net.fault({ kind: "lag", host, seconds: 1800 });
    const r = await execute(chain, bot);
    show(r.out);
    await net.calm();
    await note(chain, "after the run", bot.address);
    assert.deepEqual([r.status, queued(bot), changes(bot).map((c) => c.state)], [0, 0, ["done"]], r.out);
  });

  test(on + ": nobody answers: the trade waits, nothing is sent, and the next run sends it", { timeout: 1_800_000 }, async () => {
    const bot = await ready(m);
    net.fault({ kind: "refuse", method: "eth_simulateV1" });
    const r = await execute(chain, bot);
    show(r.out);
    await net.calm();
    assert.deepEqual([r.status, queued(bot), await deeds(chain, bot)], [8, 1, 0], r.out);
    const status = await ran(bot, "wallet", list);
    assert.match(status, /In the last 24 hours a trade here could not be paid for: /);
    console.log("    | " + /^ +\w+: .*could not be paid for.*$/m.exec(status)![0].trim());
    const next = await execute(chain, bot);
    show(next.out);
    assert.deepEqual([next.status, queued(bot)], [0, 0], next.out);
    assert.doesNotMatch(await ran(bot, "wallet", list), /could not be paid for/);
  });

  test(on + ": odd money: a cent, far too much, the savings dollar itself, the wrong coin, the wrong network", { timeout: 2_400_000 }, async () => {
    const coin = COIN[chain], root = SAVINGS[chain], fees = FEES[chain], x = (h: Has) => Number(formatUnits(coin.address ? h.coin : h.native, coin.decimals));
    const back = async (bot: Bot, more: string[] = []) => {
      const to = nobody(), r = await run(bot, "wallet", ["withdraw", ...list, "--to", to, ...more], { answers: ["SEND"], minutes: 15 });
      read(r.out.replaceAll("\r", ""));
      return { ...r, to };
    };

    console.log("  -- a cent");
    const poor = await ready(m, { coin: "0.01" });
    read(await ran(poor, "wallet", list));
    const a = await execute(chain, poor);
    show(a.out);
    assert.deepEqual([await deeds(chain, poor), changes(poor)], [0, []], a.out);

    console.log("  -- ten thousand");
    const rich = await ready(m, { coin: "10000" });
    read(await ran(rich, "wallet", list));
    const b = await execute(chain, rich);
    show(b.out);
    assert.deepEqual([b.status, queued(rich), changes(rich).map((c) => c.state)], [0, 0, ["done"]], b.out);
    const kept = x(await note(chain, "after a trade", rich.address));
    assert.ok(kept > 9_979 && kept < 9_982, "only what the limit lets it plan with is changed, and " + kept + " is left");
    const all = await back(rich, ["--all"]), got = x(await note(chain, "the person has", all.to));
    assert.ok(all.status === 0 && got > 9_994, "all but the trade is back: " + got);

    console.log("  -- the savings dollar itself");
    const own = await empty(chain, m.market);
    await net.fund(chain, own.address, { cash: "17", token: root.address, gas: fees });
    await ran(own, "queue", ["add", m.market, ...list, "--outcome", "0", "--route", m.route, "--size", m.size, ...SURE]);
    read(await ran(own, "wallet", list));
    const c = await execute(chain, own);
    show(c.out);
    assert.deepEqual([c.status, queued(own), changes(own)], [0, 0, []], "it trades with that, and changes nothing: " + c.out);
    const same = await back(own, ["--all"]), had = await note(chain, "the person has", same.to);
    assert.ok(same.status === 0 && x(had) > 13 && had.savings === 0n, "as the coin that is asked for");

    console.log("  -- far too much of it");
    await net.fund(chain, own.address, { cash: "50000", token: root.address, gas: fees });
    const much = await back(own, ["--all"]), some = await note(chain, "the person has", much.to);
    if (much.status !== 0) {
      assert.ok(some.savings === 0n && /--as-is/.test(much.out), "it says what else can be done: " + much.out);
      const part = await back(own, ["--amount", "1000"]);
      assert.ok(part.status === 0 && x(await note(chain, "the person has", part.to)) === 1000, "a part of it goes: " + part.out);
      if ((await has(chain, own.address)).native < parseEther(fees)) await net.fund(chain, own.address, { gas: fees });
      const asIs = await back(own, ["--all", "--as-is"]);
      assert.ok(asIs.status === 0 && (await note(chain, "the person has", asIs.to)).savings > parseEther("49000"), "the rest of it, as it is");
    } else assert.ok(x(some) > 50_000 * 1.1 && some.savings === 0n, "all of it, changed");

    console.log("  -- the wrong coin");
    const lost = await ready(m, { coin: "0" });
    await net.fund(chain, lost.address, { cash: "7", token: WRONG[chain] });
    const says = await ran(lost, "wallet", list);
    read(says);
    assert.match(says, /The bot does not trade with the 7 \S+ in it: withdraw sends it back to you/);
    const d = await execute(chain, lost);
    show(d.out);
    assert.deepEqual([await deeds(chain, lost), changes(lost)], [0, []], "it is left alone: " + d.out);
    const again = await back(lost), theirs = await note(chain, "the person has", again.to);
    assert.equal(again.status, 0);
    // xDAI that was wrapped comes back as xDAI
    if (chain === 100) assert.ok(x(theirs) > 7.9 && x(theirs) <= 8, "7 and what was there for fees");
    else assert.deepEqual(theirs.rest.map((r) => [getAddress(r.token), formatUnits(r.amount, r.decimals)]), [[getAddress(WRONG[chain]), "7"]]);

    console.log("  -- the wrong network");
    const other: ChainId = chain === 10 ? 8453 : 10, far = await empty(chain, m.market);
    await net.fund(other, far.address, { cash: "20", token: COIN[other].address, gas: "0.001" });
    const where = await ran(far, "wallet", []);
    read(where);
    assert.match(where, new RegExp("The bot has no market on " + CHAIN_SHORT[other] + " and does not use what is there: withdraw sends it back to you"));
    const me = nobody(), home = await far.run("wallet", ["withdraw", "--to", me], { answers: ["SEND"], minutes: 15 });
    read(home.out.replaceAll("\r", ""));
    assert.deepEqual([home.status, (await note(other, "the person has", me)).coin], [0, parseUnits("20", COIN[other].decimals)], home.out);
  });

  test(on + ": more is asked for than there is: the number that is named can be typed instead, and exactly so much arrives", { timeout: 1_800_000 }, async () => {
    const coin = COIN[chain], bot = await empty(chain, m.market), to = nobody();
    await net.fund(chain, bot.address, { cash: "12", token: SAVINGS[chain].address, gas: coin.address ? FEES[chain] : "5" });
    if (coin.address) await net.fund(chain, bot.address, { cash: "4", token: coin.address });
    const ask = async (amount: string) => {
      const r = await run(bot, "wallet", ["withdraw", ...list, "--to", to, "--amount", amount], { answers: ["SEND"], minutes: 15 });
      read(r.out.replaceAll("\r", ""));
      return r;
    };
    const no = await ask("1000"), named = / on \w+: There are only ([\d.]+) \S+ on \w+ to send.*, less than 1000 /.exec(no.out)?.[1];
    assert.ok(named && no.status === 1 && !(await deeds(chain, bot)), no.out);
    const yes = await ask(named), got = await note(chain, "the person has", to), left = await note(chain, "and the bot's wallet", bot.address);
    assert.deepEqual([yes.status, coin.address ? got.coin : got.native], [0, parseUnits(named, coin.decimals)], yes.out);
    assert.ok(Number(formatUnits(left.savings, 18)) < 0.1 && left.native > parseEther(coin.address ? FEES[chain] : "1") / 2n, "the savings are changed back, and the money for fees stays");
  });

  test(on + ": approve mode changes nothing in the person's own wallet", { timeout: 900_000 }, async () => {
    const bot = await empty(chain, m.market, { BOT_MODE: "approve" });
    await net.fund(chain, bot.address, { gas: "21" });
    if (COIN[chain].address) await net.fund(chain, bot.address, { cash: "20", token: COIN[chain].address });
    const r = await run(bot, "trade", [m.market, ...list, "--outcome", "0", "--route", m.route, "--size", m.size, "--dry-run", "--account", "me"]);
    assert.doesNotMatch(r.out, /changed into|FIRST/);
    assert.deepEqual([await deeds(chain, bot), changes(bot)], [0, []]);
    const says = await ran(bot, "wallet", list);
    assert.ok(needs(says)?.includes(SAVINGS[chain].symbol), "there the savings dollar itself is asked for: " + says);
    console.log("    | " + says.split("\n").find((l) => l.includes("To trade it needs"))?.trim());
  });
}

const pool = MARKETS.find((m) => m.chain === 10), base = MARKETS.find((m) => m.chain === 8453);
const amountOf = async (chain: ChainId, token: Address, who: Address) => BigInt(String(await net.read(chain, token, "balanceOf(address) returns (uint256)", [who])));
/** Somebody with a lot of money, who moves the price of the pool on Optimism. */
async function mover() {
  const whale = nobody(), usdc = COIN[10].address!, susds = SAVINGS[10].address, router = DEXES[10].router, spark = await sparkOf(10);
  await net.fund(10, whale, { gas: "1" });
  return {
    whale,
    /** Trades one way until the pool's price is 0.3% off, however much that takes: whoever changes a little the same way gets clearly too little there. */
    async push(from: Address): Promise<void> {
      const to = from === usdc ? susds : usdc, little = from === usdc ? 20_000_000n : parseEther("20"), fair = await spark.gives(from, to, little);
      // a pool tells its price in the token with the higher address, for one of the other, as a square root with 96 bits behind the point
      const price = BigInt(from) > BigInt(to) ? (Number(little) / Number(fair)) * 1.003 : Number(fair) / Number(little) / 1.003;
      await net.fund(10, whale, { cash: "1000000", token: from });
      await this.swap(from, await amountOf(10, from, whale), BigInt(Math.round(Math.sqrt(price) * 2 ** 48)) * 2n ** 48n);
    },
    async swap(from: Address, amount: bigint, upTo = 0n): Promise<void> {
      await net.as(10, whale, from, "approve(address,uint256)", [router, String(amount)]);
      const did = await net.as(10, whale, router, "exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) p)", [JSON.stringify([from, from === usdc ? susds : usdc, 500, whale, String(amount), "0", String(upTo)])]);
      console.log("    somebody moves the pool's price: " + did.replace(/\s+/g, " "));
    },
  };
}
/** What Spark has, and hands for giving it some and for taking it away. Its USDC may be kept in another place than its sUSDS. */
async function sparkOf(chain: ChainId) {
  const psm = SPARK_PSM3[chain]!, whale = nobody(), pocket = getAddress(String(await net.read(chain, psm, "pocket() returns (address)")));
  const both = [{ ...SAVINGS[chain], at: psm }, { ...COIN[chain], address: COIN[chain].address!, at: pocket }];
  await net.fund(chain, whale, { gas: "1" });
  return {
    has: async () => (await Promise.all(both.map(async (t) => formatUnits(await amountOf(chain, t.address, t.at), t.decimals) + " " + t.symbol))).join(" and "),
    async fill(cash: string): Promise<void> {
      for (const t of both) {
        await net.fund(chain, whale, { cash, token: t.address });
        await net.as(chain, whale, t.address, "transfer(address,uint256)", [t.at, String(parseUnits(cash, t.decimals))]);
      }
    },
    async empty(): Promise<void> {
      for (const t of both) await net.as(chain, t.at, t.address, "transfer(address,uint256)", [whale, String(await amountOf(chain, t.address, t.at))]);
    },
    gives: async (from: Address, to: Address, amount: bigint) => BigInt(String(await net.read(chain, psm, "previewSwapExactIn(address,address,uint256) returns (uint256)", [from, to, String(amount)]))),
  };
}
const home = async (chain: ChainId, bot: Bot) => {
  const to = nobody(), out = await ran(bot, "wallet", ["withdraw", "--chain", String(chain), "--to", to], { answers: ["SEND"], minutes: 15 });
  read(out.split("\n").filter((l) => /^ {2}(changed|sent) |changed back into/.test(l)).join("\n"));
  await note(chain, "the person has", to);
  assert.deepEqual([(await has(chain, bot.address)).savings, (await has(chain, bot.address)).coin], [0n, 0n], out);
  return changes(bot).at(-1)!;
};

if (pool)
  test("Optimism: Spark has money again: whichever gives more changes it, in and out, and while the pool's price is off it is Spark", { timeout: 2_400_000 }, async () => {
    const usdc = COIN[10].address!, susds = SAVINGS[10].address, spark = await sparkOf(10);
    console.log("    Spark has " + (await spark.has()));
    await spark.fill("5000");
    console.log("    somebody fills it: " + (await spark.has()));
    const bot = await ready(pool), offered = await spark.gives(usdc, susds, 20_000_000n), r = await execute(10, bot);
    show(r.out);
    assert.deepEqual([r.status, queued(bot), changes(bot).map((c) => c.state)], [0, 0, ["done"]], r.out);
    const [first] = changes(bot), left = (await has(10, bot.address)).savings, back = await spark.gives(susds, usdc, left), last = await home(10, bot);
    console.log("    in: Spark offered " + formatUnits(offered, 18) + ", and " + first.by + " gave " + first.got + "; out: Spark offered " + formatUnits(back, 6) + ", and " + last.by + " gave " + last.got);
    assert.ok(parseEther(first.got.split(" ")[0]) >= less(offered, 1e-5) && parseUnits(last.got.split(" ")[0], 6) >= less(back, 1e-5), "never less than the other one would have given");

    const trader = await mover();
    await trader.push(usdc);
    const second = await ready(pool), next = await execute(10, second);
    show(next.out);
    assert.deepEqual([next.status, changes(second).map((c) => c.by + " " + c.state)], [0, ["Spark done"]], next.out);
    // the other way round now, so that whoever changes sUSDS back gets too little there
    await trader.push(susds);
    assert.equal((await home(10, second)).by, "Spark");
  });

if (base)
  test("Base: Spark has nothing left: the trade waits and says why, what is there can be taken out as it is, and once Spark has some it goes on", { timeout: 2_400_000 }, async () => {
    const spark = await sparkOf(8453), susds = SAVINGS[8453].address;
    console.log("    Spark has " + (await spark.has()));
    await spark.empty();
    console.log("    somebody takes all of it: " + (await spark.has()));
    const bot = await ready(base), r = await execute(8453, bot);
    show(r.out);
    assert.deepEqual([queued(bot), await deeds(8453, bot)], [1, 0], r.out);
    assert.match(r.out, /cannot be changed into sUSDS now: .*Spark has no sUSDS left/);
    const says = await ran(bot, "wallet", ["--chain", "8453"]);
    read(says);
    assert.match(says, /Spark has no sUSDS left/, "whoever looks is told why nothing happens");
    // the savings dollar cannot be changed back either: it stays, unless it is asked for as it is
    await net.fund(8453, bot.address, { cash: "3", token: susds });
    const stuck = await run(bot, "wallet", ["withdraw", "--chain", "8453", "--to", nobody()], { answers: ["SEND"], minutes: 15 });
    read(stuck.out.replaceAll("\r", ""));
    assert.ok(/--as-is/.test(stuck.out) && (await has(8453, bot.address)).savings === parseEther("3"), stuck.out);
    const me = nobody(), as = await ran(bot, "wallet", ["withdraw", "--chain", "8453", "--to", me, "--as-is"], { answers: ["SEND"], minutes: 15 });
    assert.deepEqual([(await note(8453, "as it is, the person has", me)).savings, (await has(8453, bot.address)).savings], [parseEther("3"), 0n], as);
    await spark.fill("5000");
    await net.fund(8453, bot.address, { cash: "20", token: COIN[8453].address, gas: FEES[8453] });
    console.log("    somebody fills it: " + (await spark.has()));
    const next = await execute(8453, bot), { by, state } = changes(bot).at(-1)!;
    show(next.out);
    assert.deepEqual([next.status, queued(bot), by, state], [0, 0, "Spark", "done"], next.out);
    assert.equal((await home(8453, bot)).by, "Spark");
  });

if (pool)
  test("Optimism: somebody has moved the pool's price: nothing is changed until it is right again", { timeout: 1_800_000 }, async () => {
    const bot = await ready(pool), trader = await mover(), usdc = COIN[10].address!, susds = SAVINGS[10].address;
    // the scene before this one may have filled it, and then nobody needs the pool
    await (await sparkOf(10)).empty();
    await trader.push(usdc);
    const r = await execute(10, bot);
    show(r.out);
    const refused = /would take ([\d.]+)% of it, and at most 0\.08% is accepted/.exec(r.out);
    await note(10, "after the run", bot.address);
    assert.ok(refused, r.out);
    assert.deepEqual([queued(bot), await deeds(10, bot)], [1, 0], r.out);
    await trader.swap(susds, await amountOf(10, susds, trader.whale));
    const next = await execute(10, bot);
    show(next.out);
    assert.deepEqual([next.status, queued(bot)], [0, 0], next.out);
  });
