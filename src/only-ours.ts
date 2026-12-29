/**
 * What the signer page may put in front of the person's own wallet: a transaction that this bot makes, and no other.
 *
 * A command asks the page over HTTP, with what it finds in signer.json, and an AI with a shell can find it there as well. A web page that has fooled
 * it could then have it ask for a transfer, under the name of the trade that the person has just said yes to. The wallet's own window would
 * show what it is, to somebody who expects one more of the bot's. So each call is taken apart first: where it goes, what it does there, and who gets
 * what comes out. What this cannot see is what a token is worth: a swap at a bad price still gets through, and pays the person's own wallet.
 */
import { decodeFunctionData, isAddress, isAddressEqual, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { FUTARCHY, MAX_TX_GAS, SEER_ADDRESSES, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { algebraRouterAbi, erc20FullAbi, getDex, routerExtrasAbi, seerRouterAbi, swapRouter02Abi, univ3RouterAbi, v4RouterAbi } from "./dex.js";
import { futarchyProposalAbi, futarchyRouterAbi, wethAbi } from "./futarchy.js";
import { cleanName } from "./names.js";
import { originsOf } from "./origin.js";
import { asSent } from "./pools.js";
import { sound, type ContractCall } from "./tx.js";

/** A call as somebody asks for it: nothing in it is known to be right. */
type Asked = Readonly<Record<string, unknown>>;
interface Offered { tx?: Record<string, unknown>; calls?: Array<{ to: Address; data: Hex; value: Hex }>; from: Address } // prettier-ignore

const is = (a: unknown, ...of: ReadonlyArray<Address | undefined>) => typeof a === "string" && isAddress(a, { strict: false }) && of.some((x) => x && isAddressEqual(a, x));
const read = (abi: Abi, data: unknown): { functionName: string; args: readonly unknown[] } | undefined => {
  try {
    const { functionName, args = [] } = decodeFunctionData({ abi, data: data as Hex });
    return { functionName, args };
  } catch {
    return undefined;
  }
};
const no = (why: string) => new Error("This bot does not make that transaction: " + why + ".");
const shown = (x: unknown) => cleanName(String(x), 60);

/** Looks at one call. Throws when it is not one of the bot's; otherwise returns the market it works with, if one of Seer's routers is told that. */
function look(chainId: ChainId, wallet: Address, { to, data, value = 0 }: Asked): Address | undefined {
  const dex = getDex(chainId), seer = SEER_ADDRESSES[chainId].Router, futarchy = Object.values(FUTARCHY[chainId] ?? {}).map((f) => f.router);
  if (is(to, WRAPPED_NATIVE[chainId]) && read(wethAbi, data)?.functionName === "deposit") return undefined; // the coin stays in the wallet, wrapped
  if (BigInt(value as string)) throw no("it pays " + shown(to) + " in the chain's own coin");
  if (is(to, seer, ...futarchy)) {
    const call = read(is(to, seer) ? seerRouterAbi : futarchyRouterAbi, data);
    if (!call || !/^(split|merge|redeem)Positions?$/.test(call.functionName)) throw no("it is none of the things this bot does at Seer's router");
    return call.args[is(to, seer) ? 1 : 0] as Address;
  }
  if (is(to, dex.router, dex.v4?.router)) return void lookAtSwap(chainId, wallet, to as Address, data);
  const call = read([...erc20FullAbi, ...futarchyProposalAbi], data);
  if (call?.functionName === "resolve") return undefined; // writes down an answer that is final, for everybody
  if (call?.functionName !== "approve") throw no("it goes to " + shown(to) + ", where the bot has nothing to do");
  if (!is(call.args[0], seer, ...futarchy, dex.router, dex.v4?.router)) throw no("it lets " + shown(call.args[0]) + " take tokens out of the wallet");
  return undefined;
}

/** The same questions that asSent() asks of the bot's own swaps, asked of one that is already packed. */
function lookAtSwap(chainId: ChainId, wallet: Address, to: Address, data: unknown): void {
  const dex = getDex(chainId), v4 = is(to, dex.v4?.router), algebra = dex.kind === "algebra";
  const abi: Abi = v4 ? v4RouterAbi : algebra ? [...algebraRouterAbi, ...routerExtrasAbi] : swapRouter02Abi, call = read(abi, data);
  if (!call) throw no("it is none of the swaps this bot makes");
  asSent(chainId, wallet, { address: to, abi, ...call } as ContractCall);
  if (v4 && !is((call.args[3] as { hooks?: Address }).hooks, dex.v4!.hook)) throw no("it swaps in a pool that is not one of Seer's");
  if (call.functionName !== "multicall") return;
  const inside = (call.args.at(-1) as Hex[]).map((d) => read([...(algebra ? algebraRouterAbi : univ3RouterAbi), ...routerExtrasAbi], d)!);
  // What an exact amount out brings is at the exchange first, and the last step hands it on. asSent() makes that step anew, and here it has to be right.
  const swept = inside.filter((c) => c.functionName === "sweepToken").map((c) => c.args), swaps = inside.filter((c) => c.functionName !== "sweepToken").map((c) => c.args[0] as Asked);
  if (swept.some(([, , receiver]) => !is(receiver, wallet)) || swaps.some((s) => !is(s.recipient, wallet) && !swept.some(([token]) => is(token, s.tokenOut as Address)))) throw no("what it buys would not go to the wallet that pays");
}

/**
 * What a program asks the signer page for, as it may go to the wallet `from`. Throws, with the reason, when a part of it is not the bot's own.
 * Of a single transaction only what the bot itself gives goes on, and the network gets no more for it than the bot offers.
 */
export async function onlyOurs(client: PublicClient, chainId: ChainId, from: Address | undefined, { tx, calls }: { tx?: Asked; calls?: readonly Asked[] }): Promise<Offered> {
  if (!from || !isAddress(from, { strict: false })) throw no("it does not say from which wallet");
  const all = calls ?? (tx ? [tx] : []), markets = all.flatMap((c) => look(chainId, from, c) ?? []);
  if (!all.length) throw no("there is nothing in it");
  // a contract that only looks like a market keeps what the router is told to make its outcomes from
  for (const o of await originsOf(client, chainId, markets)) if (o.may === "never") throw new Error(o.why);
  const plain = (c: Asked) => ({ to: c.to as Address, data: c.data as Hex, value: ("0x" + BigInt((c.value ?? 0) as string).toString(16)) as Hex });
  if (calls) return { calls: calls.map(plain), from };
  const { gas, maxFeePerGas, maxPriorityFeePerGas } = tx!, hex = (x: bigint) => "0x" + x.toString(16);
  const fees = maxFeePerGas === undefined ? undefined : sound(chainId, { maxFeePerGas: BigInt(maxFeePerGas as Hex), maxPriorityFeePerGas: BigInt((maxPriorityFeePerGas ?? 0) as Hex) }, BigInt((gas || MAX_TX_GAS) as Hex));
  return { tx: { from, ...plain(tx!), ...(gas ? { gas } : {}), ...(fees ? { maxFeePerGas: hex(fees.maxFeePerGas), maxPriorityFeePerGas: hex(fees.maxPriorityFeePerGas) } : {}) }, from };
}
