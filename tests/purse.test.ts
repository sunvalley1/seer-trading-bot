import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { contents, forEach, lacking, needed, ours, savingsWords, type Money, type Purse } from "../src/purse.js";
import { withoutPauses } from "./fake-chain.js";
import { addr, fakeRpc } from "./fake-rpc.js";

process.env.BOT_MODE = "budget";
/** The same in the other mode, where the wallet is the person's own. */
const approving = <T>(work: () => T): T => {
  process.env.BOT_MODE = "approve";
  try {
    return work();
  } finally {
    process.env.BOT_MODE = "budget";
  }
};

const sdai: Money = { address: addr(1), symbol: "sDAI", decimals: 18, usd: 1.27, root: true };
const purse = (over: Partial<Purse> & { has?: number; money?: Array<Money & { amount: number }> } = {}): Purse => {
  const { has = 0, ...rest } = over;
  const money = rest.money ?? [{ ...sdai, amount: has }];
  return { wallet: addr(9), chainId: 100, money, usd: money.reduce((s, m) => s + m.amount * (m.usd ?? 0), 0), gas: 0, enoughGas: false, used: false, ...rest };
};

test("an empty wallet is asked for both, one with fees only for money, one with money only for fees", () => {
  assert.deepEqual(lacking(purse(), 20), { why: "has no money on Gnosis yet", send: "21 xDAI on Gnosis (20 to trade with and 1 for fees)" });
  assert.deepEqual(lacking(purse({ gas: 1, enoughGas: true }), 20), { why: "has 1 xDAI on Gnosis, which pays the fees, but less than $2.50 to trade with", send: "20 xDAI on Gnosis" });
  // only what is there above the xDAI for fees can be traded with, so what is missing of that has to come along
  assert.equal(lacking(purse({ gas: 0.5, enoughGas: true }), 20)!.send, "21 xDAI on Gnosis (20 to trade with and 1 for fees)");
  const base = { chainId: 8453 as const, money: [{ ...sdai, symbol: "sUSDS", usd: 1.12, amount: 0 }] };
  assert.equal(lacking(purse(base), 20)!.send, "20 USDC on Base, and 0.001 ETH on Base for fees");
  assert.equal(lacking(purse({ ...base, gas: 0.0004, enoughGas: true }), 20)!.send, "20 USDC on Base");
  assert.deepEqual(lacking(purse({ has: 10 }), 20), { why: "has $12.70 on Gnosis to trade with, but not enough xDAI to pay the network's fees", send: "1 xDAI on Gnosis for fees" });
  assert.equal(lacking(purse({ has: 10, gas: 1, enoughGas: true }), 20), undefined);
});

test("in approve mode nothing is changed in the person's wallet, so there the savings dollar itself is asked for", () => {
  approving(() => {
    assert.deepEqual(lacking(purse(), 20), { why: "has no money on Gnosis yet", send: "16 sDAI on Gnosis (Savings xDAI, worth about $20), and 1 xDAI on Gnosis for fees" });
    assert.deepEqual(lacking(purse({ gas: 0.5, enoughGas: true }), 20), { why: "has 0.5 xDAI on Gnosis, which pays the fees, but less than $2.50 to trade with", send: "16 sDAI on Gnosis (Savings xDAI, worth about $20)" });
  });
});

test("while gas is dear the wallet is asked for more, and it is said why", () => {
  assert.deepEqual(lacking(purse({ has: 10, gas: 0.2, fees: 3 }), 20), { why: "has $12.70 on Gnosis to trade with, but not enough xDAI to pay the network's fees, which are high now", send: "3 xDAI on Gnosis for fees" });
});

test("what is in a wallet is said with its use, and what a person sent by its own name and not twice", () => {
  assert.deepEqual(contents(purse()), []);
  assert.deepEqual(contents(purse({ has: 10, gas: 1 })), ["10 sDAI ($12.70) to trade with", "1 xDAI for fees"]);
  // what a trade has left over: not "0.00004 sDAI ($0.00)", which somebody who never heard of sDAI would have to think about
  assert.deepEqual(contents(purse({ has: 0.00004, gas: 1 })), ["1 xDAI for fees"]);
  assert.deepEqual(contents(purse({ money: [{ ...sdai, usd: undefined, amount: 0.00004 }], usd: undefined })), ["0.00004 sDAI to trade with"], "without a price nobody knows that it is nothing");
  // 21 xDAI came in, of which 20 will be sDAI: that is what `money` counts already
  const sent = { has: 15.735, coin: { symbol: "xDAI", amount: 20, makes: 15.735 }, gas: 21 };
  assert.deepEqual(contents(purse(sent)), ["20 xDAI ($20.00) to trade with", "1 xDAI for fees"]);
  assert.deepEqual(contents(purse({ ...sent, has: 18.735 })), ["3 sDAI ($3.81) and 20 xDAI ($20.00) to trade with", "1 xDAI for fees"]);
  // on the other chains the coin is another one than that for the fees
  const usdc = { chainId: 10 as const, money: [{ ...sdai, symbol: "sUSDS", usd: 1.12, amount: 17.84 }], coin: { symbol: "USDC", amount: 20, makes: 17.84 }, gas: 0.001 };
  assert.deepEqual(contents(purse(usdc)), ["20 USDC ($20.00) to trade with", "0.001 ETH for fees"]);
  // a proposal that is paid for with the same coin counts it as well
  assert.deepEqual(contents(purse({ ...sent, money: [{ ...sdai, amount: 15.735 }, { address: addr(2), symbol: "xDAI", decimals: 18, usd: 1, root: false, amount: 20.9 }] })), ["20.9 xDAI ($20.90) to trade with", "1 xDAI for fees"]);
});

test("what the savings dollar is that a wallet has is said by its name, and where none is named there is nothing to say", () => {
  assert.equal(savingsWords("12 sDAI ($15.00) to trade with and 1 xDAI for fees"), "sDAI is a savings dollar: Seer's markets are made of it. The bot makes it out of the coin that you send, right before it trades, and changes it back when you take your money out.\nIt earns interest, so one is worth more than a dollar.");
  assert.equal(savingsWords("3 sUSDS ($3.36)\n12 sDAI ($15.00)"), "sDAI and sUSDS are savings dollars: Seer's markets are made of them. The bot makes them out of the coin that you send, right before it trades, and changes them back when you take your money out.\nThey earn interest, so one is worth more than a dollar.");
  assert.equal(savingsWords("20 xDAI ($20.00) to trade with, 5 USDC and 2 asDAIx"), undefined);
  // on Ethereum the markets are made of sDAI: there sUSDS is a coin that somebody sent by mistake, and the bot has just said that it does not trade with it
  assert.equal(savingsWords("Ethereum: 0.05 ETH for fees. The bot does not trade with the 7 sUSDS in it: withdraw sends it back to you"), undefined);
  assert.equal(savingsWords("7 sUSDS on Ethereum\n0.05 ETH on Ethereum"), undefined);
  assert.match(savingsWords("7 sUSDS on Ethereum\nabout 20 xDAI on Gnosis: 16 sDAI are changed back into xDAI first")!, /^sDAI is a savings dollar: /);
  assert.match(savingsWords("Ethereum: 7 sUSDS\nBase: 16 sUSDS to trade with")!, /^sUSDS is a savings dollar: /);
  approving(() => assert.equal(savingsWords("12 sDAI"), undefined, "there the bot makes none"));
});

test("with less than the smallest trade needs there is no money to trade with, and whoever sent what was asked for has enough", () => {
  const with_ = (usd: number, meant = 20) => lacking(purse({ has: usd / 1.27, gas: 1, enoughGas: true }), meant);
  // a trade puts in half a dollar at least, and at most a fifth of the money goes into one market: with $2 the AI could only look
  assert.match(with_(2.49)!.why, /less than \$2\.50 to trade with$/);
  assert.equal(with_(2.5), undefined);
  assert.match(lacking(purse({ has: 0.1 }), 20)!.why, /^has less than \$2\.50 on Gnosis$/);
  // "$2.20 to trade with. To trade it needs 20 xDAI" would be a riddle
  const goes = (usd: number, over = {}) => needed(purse({ has: usd / 1.27, gas: 1, enoughGas: true, ...over }), 20);
  assert.deepEqual([goes(2.2), goes(0), goes(0.004), goes(3)], ["more: 20 xDAI on Gnosis", "20 xDAI on Gnosis", "20 xDAI on Gnosis", undefined]);
  assert.equal(goes(10, { gas: 0, enoughGas: false }), "1 xDAI on Gnosis for fees");
  // whoever set a smaller budget was asked for that much, and is not asked again (that no trade fits it is said with the limits)
  assert.match(with_(1.99, 2)!.why, /less than \$2 to trade with$/);
  assert.deepEqual([with_(2, 2), with_(0.5, 0.5)], [undefined, undefined]);
  try {
    process.env.MIN_TRADE = "0.05";
    assert.match(with_(0.99)!.why, /less than \$1 to trade with$/);
    assert.equal(with_(1), undefined);
    // one USDC, which counts with the most that changing it may cost: it is shown as $1.00, so it is not "less than $1"
    const one = purse({ chainId: 10, money: [{ ...sdai, symbol: "sUSDS", usd: 1.12, amount: 0.9992 / 1.12 }], coin: { symbol: "USDC", amount: 1, makes: 0.9992 / 1.12 }, gas: 0.001, enoughGas: true });
    assert.deepEqual([contents(one)[0], lacking(one, 20)], ["1 USDC ($1.00) to trade with", undefined]);
  } finally {
    delete process.env.MIN_TRADE;
  }
});

test("money that nothing prices now is not called too little", () => {
  const money = [{ ...sdai, usd: undefined, amount: 3 }];
  assert.equal(lacking(purse({ money, usd: undefined, gas: 1, enoughGas: true }), 20), undefined);
  assert.equal(lacking(purse({ money, usd: undefined }), 20)!.why, "has money on Gnosis to trade with, but not enough xDAI to pay the network's fees");
});

test("a proposal's own money is asked for by its name, and what it prices is never asked for", () => {
  const weth = { address: addr(2), symbol: "ETH", decimals: 18, usd: 3800, root: false, amount: 0 };
  const gno = { address: addr(3), symbol: "GNO", decimals: 18, usd: 130, root: false, asset: true, amount: 0 };
  assert.equal(lacking(purse({ chainId: 1, money: [weth, gno] }), 20)!.send, "0.0153 ETH on Ethereum (0.0053 to trade with, worth about $20, and 0.01 for fees)");
  // with the asset there is something to sell, so it can trade
  assert.equal(lacking(purse({ chainId: 1, money: [weth, { ...gno, amount: 1 }], gas: 1, enoughGas: true }), 20), undefined);
});

test("nobody is asked for the money of a market that rests, and what is there of it counts all the same", () => {
  const [usds, wsteth] = [{ address: addr(4), symbol: "USDS", decimals: 18, usd: 1, root: false }, { address: addr(5), symbol: "wstETH", decimals: 18, usd: 4000, root: false }], on = { chainId: 1 as const, money: [{ ...sdai, amount: 0 }, { ...usds, amount: 0 }, { ...wsteth, amount: 0 }] };
  assert.equal(lacking(purse(on), 20)!.send, "20 DAI on Ethereum, 20 USDS on Ethereum and 0.005 wstETH on Ethereum (worth about $20), and 0.01 ETH on Ethereum for fees");
  // the ordinary market, which is the only one that is paid for in DAI, has been answered
  assert.equal(lacking(purse(on), 20, [usds, wsteth])!.send, "20 USDS on Ethereum and 0.005 wstETH on Ethereum (worth about $20), and 0.01 ETH on Ethereum for fees");
  assert.equal(needed(purse({ ...on, gas: 0.01, enoughGas: true }), 20, [usds]), "20 USDS on Ethereum");
  assert.equal(lacking(purse({ ...on, money: on.money.map((m) => ({ ...m, amount: m.root ? 16 : 0 })), gas: 0.01, enoughGas: true }), 20, [usds]), undefined);
  assert.equal(lacking(purse(on), 20, [])!.send, "0.01 ETH on Ethereum for fees", "and with everything at rest only what a sale needs");
});

test("of the markets on the list only Seer's own are asked for anything, and what one did not say is asked again the next time", async () => {
  const [RAIN, STRANGE] = [addr(0xb1), addr(0xd1)], list = [{ chain: 100 as const, address: STRANGE }, { chain: 100 as const, address: RAIN }];
  const rpc = await fakeRpc({ 100: { address: addr(1), symbol: "sDAI" } }), wall = globalThis.fetch;
  let there = true;
  globalThis.fetch = async (_url, init) => {
    const { id, method, params } = JSON.parse(String(init!.body));
    if (!there) return new Response("", { status: 503 });
    try {
      return Response.json({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x64" : method === "eth_call" ? rpc.call(100, params[0].to, params[0].data) : { number: "0x1", timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16) } });
    } catch {
      return Response.json({ jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted" } });
    }
  };
  try {
    rpc.market(100, RAIN, { parentMarket: { id: undefined } as never });
    await assert.rejects(ours(list), /does not say which market it depends on/);
    rpc.market(100, RAIN);
    assert.deepEqual(await ours(list), [list[1]]);
    there = false;
    await assert.rejects(withoutPauses(() => ours([{ chain: 100 as const, address: addr(0xb2) }])), /RPC failed after/, "a chain that says nothing has not said that a market is strange");
  } finally {
    globalThis.fetch = wall;
    await rpc.close();
  }
});

test("work on many things at once keeps their order, and one that fails fails all", async () => {
  let open = 0, most = 0;
  const doubled = await forEach([5, 1, 4, 2, 3], async (n) => {
    most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, n));
    open--;
    return n * 2;
  }, 2);
  assert.deepEqual([doubled, most], [[10, 2, 8, 4, 6], 2]);
  await assert.rejects(forEach([1, 2, 3], async (n) => { if (n === 2) throw new Error("no answer"); }), /no answer/);
});
