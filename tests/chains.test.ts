/** The four chains in src/config.ts are written there, because viem's own list of all chains takes every command a second or two to load. */
import assert from "node:assert/strict";
import test from "node:test";
import type { Chain } from "viem";
import * as viem from "viem/chains";
import { CHAINS } from "../src/config.js";

test("the four chains are as viem has them, and none names an endpoint that nobody chose", () => {
  for (const [own, known] of [[CHAINS[100], viem.gnosis], [CHAINS[1], viem.mainnet], [CHAINS[8453], viem.base], [CHAINS[10], viem.optimism]] as Array<[Chain, Chain]>) {
    // the last three: a receipt of Optimism or Base also has the fee for Ethereum in it
    for (const what of ["id", "name", "nativeCurrency", "blockTime", "fees", "formatters", "serializers"] as const) assert.deepEqual(own[what], known[what], known.name + ": " + what);
    // the second: whoever empties a wallet on Optimism or Base asks it for the fee for Ethereum
    for (const what of ["multicall3", "gasPriceOracle"]) assert.deepEqual(own.contracts![what], known.contracts![what], known.name + ": " + what);
    assert.deepEqual([own.blockExplorers!.default.name, own.blockExplorers!.default.url], [known.blockExplorers!.default.name, known.blockExplorers!.default.url]);
    assert.deepEqual(own.rpcUrls, { default: { http: [] } });
  }
});
