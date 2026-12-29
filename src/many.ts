/**
 * Many reads in few requests, with two answers kept apart that viem's own multicall mixes up.
 *
 * There, "failure" can mean that the contract refused, that the request got no answer at all, or that the call ran out of
 * gas because its neighbours had used it up. A market read that way would look settled, empty or not Seer's after a mere
 * outage. Here a refusal is `undefined`, and it only counts once the call was asked alone. Everything else is asked again,
 * in smaller parts, and thrown when it still gets no answer.
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Abi, type Address, type PublicClient } from "viem";
import { withRetry } from "./dex.js";

export interface Call {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
}

/** The same address on all four chains. */
export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const aggregate = parseAbi(["struct Asked { address target; bool allowFailure; bytes callData; }", "struct Said { bool success; bytes returnData; }", "function aggregate3(Asked[] calls) view returns (Said[])"]);
/** Requests at the same moment. With more, the free endpoints start to refuse. */
const AT_A_TIME = 5;

/** Whether an error means that nobody answered. The words are withRetry's own; anything else is the contract's answer. */
export const noAnswer = (e: unknown): boolean => /RPC failed after/.test((e as Error)?.message ?? "");

/**
 * Whether a failed read is the contract's own no. Only the node's words count. viem's do not: it calls a node's own trouble
 * a revert ("Remote Error" from 1rpc.io), and names the function and the address in the same sentence, where a word like
 * "timeout" or "429" says nothing. An old contract's no is "invalid opcode", which viem calls a wrong request. (What the
 * endpoints of all four chains answered on 2026-12-23.)
 */
export function refused(e: unknown): boolean {
  const all: Array<{ name?: string; message?: string; details?: string; code?: unknown }> = [];
  for (let x = e as (typeof all)[number] & { cause?: unknown }; x && all.length < 12; x = x.cause as typeof x) all.push(x);
  const node = all.find((x) => x.name === "RpcRequestError");
  if (node) return node.code === 3 || /revert|invalid opcode|InvalidFEOpcode/i.test(node.details ?? "");
  if (all.some((x) => /^(HttpRequest|WebSocketRequest|SocketClosed|Timeout)Error$/.test(x.name ?? ""))) return false;
  if (/reverted/.test(all[0]?.message ?? "")) return true;
  // viem puts this one around whatever goes wrong on the way, also around what clients.ts says of an endpoint it does not want to use.
  // Without it there was an answer, and it does not fit: there is no contract, or one of another kind.
  return !all.some((x) => x.name === "CallExecutionError") && all.some((x) => /^(Abi|ContractFunction)/.test(x.name ?? ""));
}

/**
 * `read` for all of these at once. When that ends in a sentence about one of them, each half is read by itself, so that the
 * others still get their answers and that one gets its sentence, as an error in its place. An outage stays an outage for all.
 */
export async function readApart<M, T>(all: readonly M[], read: (some: readonly M[]) => Promise<T[]>): Promise<Array<T | Error>> {
  try {
    return await read(all);
  } catch (e) {
    if (noAnswer(e)) throw e;
    if (all.length < 2) return all.map(() => e as Error);
    const half = all.length >> 1;
    return [...(await readApart(all.slice(0, half), read)), ...(await readApart(all.slice(half), read))];
  }
}

/**
 * One result per call, in the same order; `undefined` where the contract itself said no. `what` names the reads in the
 * error of an outage. `atOnce` is how many go into one request: about 100 plain getters, fewer when each is a lot of work.
 */
export async function readMany<T>(client: PublicClient, calls: readonly Call[], what: string, atOnce = 100): Promise<Array<T | undefined>> {
  const out = new Array<T | undefined>(calls.length);
  const alone = async (i: number): Promise<void> => {
    const ask = async (): Promise<T | undefined> => {
      try {
        return (await client.readContract(calls[i] as Parameters<typeof client.readContract>[0])) as T;
      } catch (e) {
        if (refused(e)) return undefined;
        const { details, shortMessage, message } = e as { details?: string; shortMessage?: string; message?: string };
        throw new Error("no answer (" + (details || shortMessage || message || "").split("\n")[0] + ")"); // withRetry tries again, whatever viem called it
      }
    };
    out[i] = await withRetry(ask, what);
  };
  const ask = async (which: number[]): Promise<void> => {
    if (which.length < 3) return void (await Promise.all(which.map(alone)));
    const halves = async (left: number[]) => {
      const half = Math.ceil(left.length / 2);
      await ask(left.slice(0, half));
      await ask(left.slice(half));
    };
    let said: ReadonlyArray<{ success: boolean; returnData: `0x${string}` }>;
    try {
      said = await client.readContract({
        address: MULTICALL3,
        abi: aggregate,
        functionName: "aggregate3",
        args: [which.map((i) => ({ target: calls[i].address, allowFailure: true, callData: encodeFunctionData(calls[i] as Parameters<typeof encodeFunctionData>[0]) }))],
      });
      if (said.length !== which.length) throw new Error("a part of the answer is missing");
    } catch {
      // too much for one request, or nobody there: a single call tells the two apart, and throws when it is the second
      await alone(which[0]);
      return halves(which.slice(1));
    }
    const unclear: number[] = [];
    said.forEach((r, k) => {
      const i = which[k];
      try {
        if (!r.success || r.returnData === "0x") throw new Error("no");
        out[i] = decodeFunctionResult({ ...calls[i], data: r.returnData } as Parameters<typeof decodeFunctionResult>[0]) as T;
      } catch {
        unclear.push(i);
      }
    });
    if (unclear.length === which.length) return halves(unclear);
    return ask(unclear);
  };
  const parts: number[][] = [];
  for (let i = 0; i < calls.length; i += atOnce) parts.push(Array.from({ length: Math.min(atOnce, calls.length - i) }, (_, k) => i + k));
  await Promise.all(
    Array.from({ length: Math.min(AT_A_TIME, parts.length) }, async () => {
      for (let part = parts.shift(); part; part = parts.shift())
        await ask(part).catch((e: unknown) => {
          parts.length = 0; // the others need not go on asking for an answer that nobody will use
          throw e;
        });
    }),
  );
  return out;
}
