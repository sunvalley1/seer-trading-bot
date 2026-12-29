import assert from "node:assert/strict";
import test from "node:test";
import { parseEther, parseUnits } from "viem";
import { CHAINS, type ChainId } from "../src/config.js";
import { after, COIN, enoughGas, fairFor, feesFor, MOST_LOST, SAVINGS, spareCoin, toSend } from "../src/fund.js";

const chains = Object.keys(CHAINS).map(Number) as ChainId[];
const gwei = 10n ** 9n;

test("each chain asks for the coin that an exchange has, and for its own gas, by the names a wallet shows", () => {
  const ask = (c: ChainId) => toSend(c, 20, [{ symbol: COIN[c].symbol, usd: 1 }], feesFor(c));
  assert.equal(ask(100), "21 xDAI on Gnosis (20 to trade with and 1 for fees)", "one coin for both");
  assert.equal(ask(10), "20 USDC on Optimism, and 0.001 ETH on Optimism for fees");
  assert.equal(ask(8453), "20 USDC on Base, and 0.001 ETH on Base for fees");
  assert.equal(ask(1), "20 DAI on Ethereum, and 0.01 ETH on Ethereum for fees");
});

test("only what is missing is asked for", () => {
  assert.equal(toSend(100, 20, [{ symbol: "xDAI", usd: 1 }], 0), "20 xDAI on Gnosis");
  assert.equal(toSend(100, 20, [], 1), "1 xDAI on Gnosis for fees");
  assert.equal(toSend(1, 20, [], 0.01), "0.01 ETH on Ethereum for fees");
});

test("of a coin that is a dollar just the limit is asked for, whatever number it is and whatever its price is today", () => {
  const usdc = (dollars: number, usd = 1) => toSend(10, dollars, [{ symbol: "USDC", usd }], 0);
  assert.deepEqual([usdc(125), usdc(12.5), usdc(1234), usdc(0.5), usdc(20.01), usdc(20, 0.9996), usdc(20, 1.002)], ["125 USDC on Optimism", "12.5 USDC on Optimism", "1234 USDC on Optimism", "0.5 USDC on Optimism", "20.01 USDC on Optimism", "20 USDC on Optimism", "20 USDC on Optimism"]);
  assert.equal(toSend(100, 125, [{ symbol: "xDAI", usd: 1 }], 1), "126 xDAI on Gnosis (125 to trade with and 1 for fees)");
});

test("the amount of any other coin is rounded up to two digits, so it never falls short", () => {
  const sdai = (dollars: number) => toSend(100, dollars, [{ symbol: "sDAI", usd: 1.273 }], 0);
  assert.deepEqual([sdai(20), sdai(1000), sdai(5), sdai(1.273), sdai(0.5)], ["16 sDAI on Gnosis (worth about $20)", "790 sDAI on Gnosis (worth about $1000)", "4 sDAI on Gnosis (worth about $5)", "1 sDAI on Gnosis (worth about $1.273)", "0.4 sDAI on Gnosis (worth about $0.5)"]);
});

test("a proposal is paid for in its own money; what is asked for twice is asked for once", () => {
  assert.equal(toSend(1, 20, [{ symbol: "GNO", usd: 130 }], 0), "0.16 GNO on Ethereum (worth about $20)");
  assert.equal(toSend(1, 20, [{ symbol: "GNO" }], 0.01), "GNO on Ethereum, and 0.01 ETH on Ethereum for fees", "nothing prices it now");
  assert.equal(toSend(1, 20, [{ symbol: "DAI", usd: 1 }, { symbol: "ETH", usd: 3800 }], 0.01), "20 DAI on Ethereum and 0.0153 ETH on Ethereum (0.0053 to trade with, worth about $20, and 0.01 for fees)");
  assert.equal(toSend(100, 20, [{ symbol: "xDAI", usd: 1 }, { symbol: "xDAI", usd: 0.999 }], 1), "21 xDAI on Gnosis (20 to trade with and 1 for fees)");
});

test("a little gas is enough, almost none is not, and while gas is dear it takes more", () => {
  assert.deepEqual([enoughGas(100, parseEther("0.05")), enoughGas(100, parseEther("0.04")), enoughGas(1, parseEther("0.0005")), enoughGas(10, 0n)], [true, false, true, false]);
  for (const c of chains) assert.ok(enoughGas(c, parseEther(String(feesFor(c)))), "what is asked for is enough");
  // two trades and their ways out at 2 gwei, on Ethereum
  assert.deepEqual([enoughGas(1, parseEther("0.0059"), 2n * gwei), enoughGas(1, parseEther("0.006"), 2n * gwei)], [false, true]);
  assert.deepEqual([feesFor(1, gwei / 2n), feesFor(1, 2n * gwei), feesFor(1, 20n * gwei)], [0.01, 0.012, 0.12]);
  for (const c of chains) for (const g of [1n, 7n, 33n]) assert.ok(enoughGas(c, parseEther(String(feesFor(c, g * gwei))), g * gwei), "also then");
});

test("of the coin that a person sent everything may be changed, but where it pays the fees, too, those stay", () => {
  assert.equal(spareCoin(100, parseEther("21")), parseEther("20"));
  assert.deepEqual([spareCoin(100, parseEther("1")), spareCoin(100, parseEther("0.3")), spareCoin(100, 0n)], [0n, 0n, 0n]);
  assert.equal(spareCoin(100, parseEther("21"), 500n * gwei), parseEther("18"), "gas is dear: 3 xDAI stay");
  assert.equal(spareCoin(8453, parseUnits("20", 6)), parseUnits("20", 6));
  assert.deepEqual([spareCoin(8453, parseUnits("0.009", 6)), spareCoin(8453, parseUnits("0.01", 6)), spareCoin(100, parseEther("1.0000001"))], [0n, parseUnits("0.01", 6), 0n], "a cent is worth a sentence, and less is not");
});

test("a change is worth what the savings are worth, there and back, also between coins of 6 and 18 decimals", () => {
  const rate = 1_120_914_300_000_000_000_000_000_000n; // 1.1209143, as Spark says it
  assert.equal(fairFor(10, "in", parseUnits("20", 6), rate), 17_842_577_260_366_827_330n);
  assert.equal(fairFor(10, "out", parseUnits("20", 18), rate), 22_418_286n);
  assert.equal(fairFor(100, "in", parseEther("20"), 2n * 10n ** 27n), parseEther("10"));
  for (const c of chains) assert.deepEqual([SAVINGS[c].decimals, COIN[c].decimals], [18, c === 10 || c === 8453 ? 6 : 18]);
  assert.equal(after(10_000n, MOST_LOST), 9_992n);
});
