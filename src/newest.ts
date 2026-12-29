/**
 * What a wallet holds, by the endpoint that has seen the newest block.
 *
 * The endpoints of a chain are a few blocks apart, and the one that is asked first may be late. For a wallet that has just sent
 * something that matters: a late one says that the coin is still there, and it would be changed a second time, or that what it was
 * changed into has not arrived, and a trade would be refused. So all of them are asked at once, each for everything at one block.
 *
 * The newest block alone is not enough: an endpoint that is wrong could say that a wallet is empty, and its owner would hear that there
 * is no money to send back. What one says is taken when another one says it, too.
 */
import { parseAbi, type Address, type PublicClient } from "viem";
import { awake } from "./awake.js";
import { eachClient } from "./clients.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { countsOf } from "./fate.js";
import { MULTICALL3 } from "./many.js";
import { forWallet } from "./words.js";

const abi = parseAbi(["function getEthBalance(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);
/** How long the others are waited for once one has answered. */
const SLOWER_MS = 3_000;
const BETWEEN_MS = 1_500;
/** How long one that is alone with what it says is waited for: a new block of Ethereum comes every 12 seconds, and then the others know it, too. */
const ALONE_MS = 15_000;
const sleep = (ms: number) => new Promise<undefined>((r) => setTimeout(r, ms));

/** The answers that come: all of them, or those that are there a moment after the first. */
async function answers<T>(asked: Array<Promise<T>>): Promise<T[]> {
  const got: T[] = [];
  const all = Promise.all(asked.map((a) => a.then((x) => void got.push(x), () => {})));
  await Promise.race([all, Promise.any(asked).then(() => sleep(SLOWER_MS), () => {})]);
  return got;
}

export interface Holds {
  block: bigint;
  /** of the chain's own coin */
  native: bigint;
  /** of one of the tokens that were asked for */
  held: (token: Address) => bigint;
}

/** Whether two say the same of a wallet. Not to the last digit: some tokens grow with every block. */
const alike = ([, ...a]: bigint[], [, ...b]: bigint[]) => a.every((x, i) => 1000n * (x > b[i] ? x - b[i] : b[i] - x) <= x);

/**
 * The wallet as of the newest block that two endpoints say the same of, or the only one that answers. `notBefore`: a block in which it is
 * known to have sent something; an answer from before that is none. Throws a sentence when nobody answers, when all of them stay behind
 * that block, or when no two agree.
 */
export async function newest(chainId: ChainId, wallet: Address, tokens: readonly Address[], notBefore = 0n, patienceMs = 20_000): Promise<Holds> {
  const contracts = [{ address: MULTICALL3, abi, functionName: "getEthBalance", args: [wallet] }, ...tokens.map((address) => ({ address, abi, functionName: "balanceOf", args: [wallet] }))];
  const endpoints = eachClient(chainId, undefined, "read");
  const ask = async (client: PublicClient): Promise<bigint[]> => {
    const block = await client.getBlockNumber({ cacheTime: 0 });
    // At that block and no other, all of it in one request (batchSize 0). Behind one address there can be several machines, and one
    // that does not have the block yet says so.
    return [block, ...((await client.multicall({ contracts, allowFailure: false, batchSize: 0, blockNumber: block, multicallAddress: MULTICALL3 })) as bigint[])];
  };
  for (const began = awake(); ; await sleep(BETWEEN_MS)) {
    const said = await answers(endpoints.map(({ client }) => ask(client))), waited = awake() - began;
    const fresh = said.filter(([block]) => block >= notBefore).sort((a, b) => Number(b[0] - a[0]));
    const best = fresh.length === 1 ? fresh[0] : fresh.find((a) => fresh.some((b) => b !== a && alike(a, b)));
    if (best && (said.length === 1 || (best === fresh[0] && fresh.length > 1) || waited > Math.min(ALONE_MS, patienceMs))) {
      const [block, native, ...held] = best;
      return { block, native, held: (token) => held[tokens.findIndex((t) => t.toLowerCase() === token.toLowerCase())] };
    }
    if (waited > patienceMs) throw new Error(!said.length ? CHAIN_SHORT[chainId] + " does not answer." : fresh.length ? "No two endpoints of " + CHAIN_SHORT[chainId] + " say the same about what the wallet holds." : "The endpoints of " + CHAIN_SHORT[chainId] + " are behind the chain, so it is not known what the wallet holds now.");
  }
}

/**
 * What a wallet has of the coin that pays the fees, where the endpoint that was asked says it is too little. That one may be behind, or
 * wrong, and then a wallet with enough could send nothing, not even the money back to its owner. So what two of all of them say counts.
 */
export async function feeCoins(chainId: ChainId, wallet: Address, said: bigint, rpc?: string): Promise<bigint> {
  const all = await answers(eachClient(chainId, rpc, "read").map(({ client }) => client.getBalance({ address: wallet })));
  return all.sort((a, b) => Number(b - a))[1] ?? said;
}

/**
 * The number of the wallet's next transaction, by the endpoint that has seen most of them. Not while an earlier one waits: this one would
 * wait behind it, and what the wallet holds is about to change once more. `agent`: whose wallet it is, for the command that clears the way.
 */
export async function nextNonce(chain: ChainId, wallet: Address, agent?: string): Promise<number> {
  for (const began = awake(); ; await sleep(3_000)) {
    const { mined, waiting } = await countsOf(chain, wallet);
    if (mined !== undefined && !waiting) return mined;
    if (awake() - began < 30_000) continue;
    throw new Error(mined === undefined ? CHAIN_SHORT[chain] + " does not answer." : "An earlier transaction of this wallet is still waiting. Try again in a few minutes. If it does not move, clear it: npm run unstick -- " + forWallet(chain, wallet, agent) + " --dry-run");
  }
}

/**
 * Waits until every endpoint that answers is past this block, so that a program that starts now finds what was sent in it, whichever
 * one it asks. Behind one address there can be several machines, a block apart: hence past it, not at it.
 */
export async function seenByAll(chainId: ChainId, block: bigint, patienceMs = 30_000): Promise<void> {
  const all = [...eachClient(chainId, undefined, "read"), ...eachClient(chainId, undefined, "simulate")];
  let late = all.filter((one, i) => all.findIndex((x) => x.host === one.host) === i);
  for (const began = awake(); ; await sleep(BETWEEN_MS)) {
    const at = await Promise.all(late.map(({ client }) => Promise.race([client.getBlockNumber({ cacheTime: 0 }).catch(() => undefined), sleep(SLOWER_MS)])));
    // one that says nothing is not waited for: whoever comes next goes on to another one, too
    late = late.filter((_, i) => at[i] !== undefined && at[i]! <= block);
    if (!late.length || awake() - began > patienceMs) return;
  }
}
