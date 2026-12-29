/**
 * An endpoint that answers from a table instead of a chain: import this before anything that opens a client. `node.methods` maps
 * a method to its answer, `node.contract` the functions of a contract; what nobody has given an answer for fails the test by
 * name. A GraphQL query (Seer's public index) is the method "graphql", with the query and its variables as params.
 *
 * Every client also asks how old an endpoint's newest block is. Where a test says nothing about it, it is a second old, and there is
 * code at every address; neither question is in `asked`. One that answered "0x" is asked whether Multicall3 answers: here it does.
 */
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, encodeErrorResult, parseAbi, type Abi, type Address, type Hex } from "viem";
import { Revert } from "./fake-pool.js";

export { Revert };

/** an endpoint that is in trouble: this status and nothing else */
export class Down extends Error {
  constructor(public readonly status = 503) {
    super("down");
  }
}
/** an error of the node itself, with its own code */
export class NodeError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    /** of the HTTP answer that carries it */
    public readonly status = 200,
    public readonly data?: string,
  ) {
    super(message);
  }
}

const errorAbi = parseAbi(["error Error(string)"]);
export const revertData = (reason: string): Hex => (reason ? encodeErrorResult({ abi: errorAbi, errorName: "Error", args: [reason] }) : "0x");

const multicall3 = parseAbi(["struct Call3 { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call3[] calls) payable returns (Result[])", "function getChainId() view returns (uint256)", "function getEthBalance(address) view returns (uint256)"]);

export interface Asked {
  host: string;
  method: string;
  params: any[];
}
type Answer = (asked: Asked) => unknown;
interface Contract {
  abi: Abi;
  /** by function name; an answer may throw a Revert */
  on: Record<string, (args: any[], call: { to: Address; data: Hex; from?: Address; gas?: bigint; value?: bigint }) => unknown>;
}

class Node {
  readonly methods: Record<string, Answer> = {};
  readonly contracts = new Map<string, Contract>();
  /** every request, in order */
  asked: Asked[] = [];
  /** requests on their way at this moment, and the most there were */
  open = 0;
  most = 0;

  contract(address: Address, abi: Abi | readonly unknown[], on: Contract["on"]): void {
    const known = this.contracts.get(address.toLowerCase());
    this.contracts.set(address.toLowerCase(), { abi: [...(known?.abi ?? []), ...(abi as Abi)] as Abi, on: { ...known?.on, ...on } });
  }

  reset(): void {
    this.asked = [];
    this.contracts.clear();
    for (const k of Object.keys(this.methods)) delete this.methods[k];
    this.methods.eth_call = ({ params: [tx] }) => this.call(tx);
    this.most = 0;
  }

  /** what a contract returns for this call, encoded; throws a Revert */
  call(tx: { to: Address; data?: Hex; input?: Hex; from?: Address; gas?: Hex; value?: Hex }): Hex {
    const data = (tx.data ?? tx.input ?? "0x") as Hex;
    if (tx.to.toLowerCase() === "0xca11bde05977b3631167028862be2a173976ca11") {
      const { functionName, args } = decodeFunctionData({ abi: multicall3, data });
      if (functionName === "getChainId") return encodeFunctionResult({ abi: multicall3, functionName, result: 1n });
      if (functionName === "getEthBalance") return encodeFunctionResult({ abi: multicall3, functionName, result: 10n ** 18n });
      return encodeFunctionResult({
        abi: multicall3,
        functionName: "aggregate3",
        result: args[0].map((c) => {
          try {
            return { success: true, returnData: this.call({ to: c.target, data: c.callData }) };
          } catch (e) {
            if (e instanceof Revert) return { success: false, returnData: revertData(e.reason) };
            throw e;
          }
        }),
      });
    }
    const c = this.contracts.get(tx.to.toLowerCase());
    if (!c) return "0x"; // no code there
    let decoded: { functionName: string; args?: readonly unknown[] };
    try {
      decoded = decodeFunctionData({ abi: c.abi, data }) as typeof decoded;
    } catch {
      throw new Revert();
    }
    const answer = c.on[decoded.functionName];
    if (!answer) throw new Revert();
    const result = answer([...(decoded.args ?? [])], { to: tx.to, data, from: tx.from, gas: tx.gas ? BigInt(tx.gas) : undefined, value: tx.value ? BigInt(tx.value) : undefined });
    if (typeof result === "string" && result.startsWith("raw:")) return result.slice(4) as Hex;
    const item = c.abi.find((x) => x.type === "function" && x.name === decoded.functionName) as { outputs: readonly { type: string }[] };
    return encodeAbiParameters(item.outputs as never, (item.outputs.length === 1 ? [result] : (result as unknown[])) as never);
  }
}

export const node = new Node();
node.reset();

globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : "{}")));
  let status = 200;
  const one = async (r: { id: number; method: string; params?: any[] }) => {
    if (r.method === "eth_getBlockByNumber" && !node.methods[r.method]) return { jsonrpc: "2.0", id: r.id, result: { number: "0x1", timestamp: "0x" + Math.floor(Date.now() / 1000 - 1).toString(16), transactions: [] } };
    if (r.method === "eth_getCode" && !node.methods[r.method]) return { jsonrpc: "2.0", id: r.id, result: "0x6001" };
    const asked = { host: url.host, method: r.method, params: r.params ?? [] };
    node.asked.push(asked);
    const answer = node.methods[r.method];
    if (!answer) return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "the test gave no answer for " + r.method } };
    try {
      return { jsonrpc: "2.0", id: r.id, result: await answer(asked) };
    } catch (e) {
      if (e instanceof Revert) return { jsonrpc: "2.0", id: r.id, error: { code: 3, message: "execution reverted" + (e.reason ? ": " + e.reason : ""), data: revertData(e.reason) } };
      if (e instanceof NodeError) {
        status = e.status;
        return { jsonrpc: "2.0", id: r.id, error: { code: e.code, message: e.message, data: e.data } };
      }
      throw e;
    }
  };
  node.open++;
  node.most = Math.max(node.most, node.open);
  try {
    await new Promise((r) => setImmediate(r)); // so that requests of one moment are open together
    if (body.query) {
      const asked = { host: url.host, method: "graphql", params: [body.query, body.variables] };
      node.asked.push(asked);
      if (!node.methods.graphql) throw new Error("the test gave no answer for the public index");
      return new Response(JSON.stringify({ data: await node.methods.graphql(asked) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    return new Response(JSON.stringify(out), { status, headers: { "content-type": "application/json" } });
  } catch (e) {
    if (e instanceof Down) return new Response("", { status: e.status });
    throw e;
  } finally {
    node.open--;
  }
}) as typeof fetch;
