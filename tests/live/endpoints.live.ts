/** Every public endpoint in config.ts, asked for what it is listed for. Free endpoints come and go: this says which line to correct. */
import assert from "node:assert/strict";
import test from "node:test";
import { createPublicClient, encodeFunctionData, http, numberToHex, parseAbi } from "viem";
import { CHAIN_SHORT, CHAINS, MAX_TX_GAS, PUBLIC_RPC, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { DEXES } from "../../src/dex.js";

const abi = parseAbi(["function collateralToken() view returns (address)"]);

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  test("the endpoints of " + CHAIN_SHORT[chain], { timeout: 240_000 }, async () => {
    const heads: Array<{ url: string; block: bigint }> = [];
    for (const [job, urls] of Object.entries(PUBLIC_RPC[chain])) {
      let good = 0;
      for (const url of urls) {
        const client = createPublicClient({ transport: http(url, { retryCount: 1, timeout: 20_000 }) });
        const began = Date.now();
        try {
          assert.equal(await client.getChainId(), Number(chain), "serves another chain");
          const block = await client.getBlockNumber();
          heads.push({ url, block });
          const factory = SEER_ADDRESSES[chain].MarketFactory;
          if (job === "read") await client.readContract({ address: factory, abi, functionName: "collateralToken" });
          if (job === "simulate") {
            // as many calls as the largest markets need, each with all the gas a transaction may have
            const call = { to: factory, data: encodeFunctionData({ abi }), gas: numberToHex(MAX_TX_GAS - 100_000n) };
            const [answer] = (await client.request({ method: "eth_simulateV1", params: [{ blockStateCalls: [{ blockOverrides: { gasLimit: numberToHex(500_000_000n) }, calls: Array(134).fill(call) }], validation: false }, "latest"] } as never)) as unknown as Array<{ calls: Array<{ status: string }> }>;
            assert.ok(answer.calls.length === 134 && answer.calls.every((c) => c.status === "0x1"), "did not run all calls");
          }
          if (job === "logs") for (const from of [block - 1_000n, block - 3_000_000n]) await client.request({ method: "eth_getLogs", params: [{ address: DEXES[chain].factory, fromBlock: numberToHex(from), toBlock: numberToHex(from + 999n) }] });
          good++;
          console.log("  " + CHAIN_SHORT[chain].padEnd(9) + job.padEnd(9) + "ok    " + String(Date.now() - began).padStart(6) + " ms  " + url);
        } catch (e) {
          console.log("  " + CHAIN_SHORT[chain].padEnd(9) + job.padEnd(9) + "FAILS " + String(Date.now() - began).padStart(6) + " ms  " + url + "  " + ((e as { details?: string }).details ?? (e as Error).message).split("\n")[0].slice(0, 120));
        }
      }
      assert.ok(good >= 2, "fewer than two endpoints left for " + job);
    }
    // blocks a node lags behind are blocks in which it does not know the trade that was just made
    const seconds = { 1: 12, 10: 2, 100: 5, 8453: 0.2 }[chain];
    const first = heads.reduce((x, h) => (h.block > x ? h.block : x), 0n);
    for (const h of heads) if (Number(first - h.block) * seconds > 60) console.log("  " + CHAIN_SHORT[chain].padEnd(9) + "behind by " + (first - h.block) + " blocks: " + h.url);
  });
}
