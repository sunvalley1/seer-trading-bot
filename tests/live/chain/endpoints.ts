/**
 * The real chains behind the test chain. Only this file talks to them, and only the reads named in READS can leave this PC:
 * a list of what may go out, not of what may not, so that a method nobody thought of stays here. No transaction is on it, and
 * none that is signed can hide in a read.
 *
 * The test chain keeps its own tables of endpoints and addresses. Taken from the bot, a wrong one there would look right here.
 */
import net from "node:net";
import { parseTransaction, type Address, type Hex } from "viem";

export type ChainId = 1 | 10 | 100 | 8453;
export const CHAIN_IDS: ChainId[] = [100, 10, 8453, 1];

/** Seer's contracts, each checked on-chain on 23 December 2026. `cash` is what an ordinary market is made from: sDAI or sUSDS. */
export const PLACES: Record<ChainId, { name: string; coin: string; blockSeconds: number; cash: Address; router: Address; conditionalTokens: Address; reality: Address }> = {
  100: { name: "Gnosis", coin: "xDAI", blockSeconds: 5, cash: "0xaf204776c7245bF4147c2612BF6e5972Ee483701", router: "0xeC9048b59b3467415b1a38F63416407eA0c70fB8", conditionalTokens: "0xCeAfDD6bc0bEF976fdCd1112955828E00543c0Ce", reality: "0xE78996A233895bE74a66F451f1019cA9734205cc" },
  10: { name: "Optimism", coin: "ETH", blockSeconds: 2, cash: "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0", router: "0x179d8F8c811B8C759c33809dbc6c5ceDc62D05DD", conditionalTokens: "0x8bdC504dC3A05310059c1c67E0A2667309D27B93", reality: "0x0eF940F7f053a2eF5D6578841072488aF0c7d89A" },
  8453: { name: "Base", coin: "ETH", blockSeconds: 0.2, cash: "0x5875eEE11Cf8398102FdAd704C9E96607675467a", router: "0x3124e97ebF4c9592A17d40E54623953Ff3c77a73", conditionalTokens: "0xAb797C4C6022A401c31543E316D3cd04c67a87fC", reality: "0x2F39f464d16402Ca3D8527dA89617b73DE2F60e8" },
  1: { name: "Ethereum", coin: "ETH", blockSeconds: 12, cash: "0x83F20F44975D03b1b09e64809B757c47f942BEeA", router: "0x886Ef0A78faBbAE942F1dA1791A8ed02a5aF8BC6", conditionalTokens: "0xC59b0e4De5F1248C1140964E0fF287B192407E0C", reality: "0x5b7dD1E86623548AF054A4985F7fc8Ccbb554E2c" },
};

/** These still answer about a block of hours ago, and simulate up to 500M gas in one request. The first of a chain that answers does the work. */
const STATE: Record<ChainId, string[]> = {
  100: ["https://rpc.gnosischain.com", "https://rpc.gnosis.gateway.fm", "https://100.rpc.thirdweb.com", "https://gnosis.drpc.org"],
  10: ["https://mainnet.optimism.io", "https://optimism.public.blockpi.network/v1/rpc/public", "https://10.rpc.thirdweb.com", "https://optimism.drpc.org"],
  8453: ["https://mainnet.base.org", "https://8453.rpc.thirdweb.com", "https://base.public.blockpi.network/v1/rpc/public", "https://base.drpc.org"],
  // the last two forget a block after about 25 minutes
  1: ["https://1.rpc.thirdweb.com", "https://eth.drpc.org", "https://eth.rpc.blxrbdn.com", "https://rpc.mevblocker.io"],
};
const LOGS: Record<ChainId, string[]> = {
  100: ["https://rpc.gnosischain.com", "https://gnosis-rpc.publicnode.com", "https://gnosis.drpc.org"],
  10: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com", "https://10.rpc.thirdweb.com"],
  8453: ["https://base.gateway.tenderly.co", "https://8453.rpc.thirdweb.com", "https://base-rpc.publicnode.com"],
  1: ["https://rpc.mevblocker.io", "https://1.rpc.thirdweb.com", "https://ethereum-rpc.publicnode.com"],
};

const READS = new Set(["eth_chainId", "eth_call", "eth_simulateV1", "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getTransactionCount", "eth_getBalance", "eth_getCode", "eth_getStorageAt", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_feeHistory"]);

/** A JSON-RPC error: what a node says to a request it understood. */
export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

// a connection from a slow line takes longer than the quarter of a second Node allows each address
net.setDefaultAutoSelectFamilyAttemptTimeout(6000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const host = (url: string) => new URL(url).host;

// more than a few requests at once, and the free endpoints start to refuse
let free = 6;
const queue: Array<() => void> = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (free > 0) free--;
  else await new Promise<void>((go) => queue.push(go));
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else free++;
  }
}

/** The keys of the tests' wallets, without 0x. They never leave this PC, and neither does anything that is signed. */
export const keys = new Set<string>();
/** Why a text must not leave this PC, whoever it is for; undefined when it may. */
export function mustStay(text: string): string | undefined {
  if (text.includes("\ufffd")) return "it is not text, so nobody can see what is in it.";
  const base64 = (text.match(/[\w+/-]{40,}/g) ?? []).filter((x) => !/^(0x)?[0-9a-f]+$/i.test(x)).map((x) => Buffer.from(x, "base64"));
  for (const t of [text, ...base64.flatMap((x) => [x.toString("hex"), x.toString("latin1")])]) {
    const low = t.toLowerCase();
    if ([...keys].some((k) => low.includes(k))) return "there is the key of a wallet in it.";
    if ((low.match(/[0-9a-f]{160,}/g) ?? []).some(signedIn)) return "there is a signed transaction in it.";
  }
}
const SIGNATURE = /(?:9[c-f]|a0)[0-9a-f]{56,64}(?:9[c-f]|a0)[0-9a-f]{56,64}$/;
/** Looks for a signed transaction at every place of some hex: its type, then a list that is as long as it says and ends with a signature. */
function signedIn(hex: string): boolean {
  for (const m of hex.matchAll(/(?=((?:0[1-4])?f[89ab]))/g)) {
    const at = m.index + m[1].length; // where it says how long the list is, in so many bytes
    const from = at + 2 * (parseInt(hex.slice(at - 2, at), 16) - 0xf7);
    const end = from + 2 * parseInt(hex.slice(at, from), 16);
    if (m.index % 2 || !(end <= hex.length) || !SIGNATURE.test(hex.slice(end - 134, end))) continue;
    try {
      if (parseTransaction(`0x${hex.slice(m.index, end)}`).r) return true;
    } catch {}
  }
  return false;
}

/** The gate: everything that leaves this PC for a real chain passes here. */
function mayLeave(method: string, text: string): void {
  const why = READS.has(method) ? mustStay(text) : "it is no read.";
  if (why) throw new RpcError(-32601, "test chain: " + method + " did not go to a real endpoint: " + why);
}

let id = 0;
async function post(url: string, method: string, params: unknown[], seconds = 20): Promise<{ result?: any; error?: { code: number; message: string; data?: unknown } }> {
  mayLeave(method, url + " " + JSON.stringify(params));
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(seconds * 1000) });
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("HTTP " + r.status);
  }
}

/**
 * What the chain itself says. Every other error is about the endpoint: a limit, a node that lags behind, a method it does not serve,
 * or a block it has forgotten ("insufficient changesets to revert to block"), which is not a contract that reverted.
 */
const ANSWER = /reverted|intrinsic|insufficient (funds|balance)|out of gas|gas required exceeds|opcode|stack (under|over)flow|jump destination|fee per gas|fee cap|gas uint64/i;

/** When an endpoint last failed. For a minute it is asked after the others, or every question would wait for it again. */
const failed = new Map<string, number>();
const tired = (url: string) => Number(Date.now() - (failed.get(url) ?? 0) < 60_000);

/**
 * Asks one endpoint after the other until one answers. `doubt` looks at an answer and says what is wrong with it, for the
 * cases where another endpoint may know better.
 */
export async function ask(chain: ChainId, method: string, params: unknown[], doubt?: (result: any) => string | undefined): Promise<any> {
  const urls = (method === "eth_getLogs" ? LOGS : STATE)[chain];
  const excuses = new Map<string, string>();
  for (let round = 0; round < 4; round++) {
    if (round) await sleep(1000 * 2 ** round);
    for (const url of [...urls].sort((a, b) => tired(a) - tired(b))) {
      try {
        const { result, error } = await inTurn(() => post(url, method, params, round ? 60 : 20));
        if (error) {
          if (error.code === 3 || ANSWER.test(error.message)) throw new RpcError(error.code, error.message, error.data);
          throw new Error(String(error.message));
        }
        const wrong = result === undefined ? "no result" : doubt?.(result);
        if (!wrong) return result;
        throw new Error(wrong);
      } catch (e) {
        if (e instanceof RpcError) throw e;
        excuses.set(host(url), (e as Error).message.slice(0, 80));
        failed.set(url, Date.now());
      }
    }
  }
  throw new Error("no real endpoint of " + PLACES[chain].name + " answered " + method + ": " + [...excuses].map(([h, why]) => h + " (" + why + ")").join("; "));
}

/** The chain an address on the web serves, by its own word; the bot may have endpoints configured that nobody here knows. */
const serves = new Map<string, Promise<number>>(
  Object.entries({
    100: ["gnosis.drpc.org", "gnosis-rpc.publicnode.com", "1rpc.io/gnosis", "rpc.gnosischain.com", "rpc.gnosis.gateway.fm", "100.rpc.thirdweb.com"],
    10: ["optimism.drpc.org", "optimism-rpc.publicnode.com", "1rpc.io/op", "mainnet.optimism.io", "10.rpc.thirdweb.com", "optimism.public.blockpi.network/v1/rpc/public"],
    8453: ["mainnet.base.org", "base-rpc.publicnode.com", "base.public.blockpi.network/v1/rpc/public", "8453.rpc.thirdweb.com", "base.drpc.org", "base.gateway.tenderly.co"],
    1: ["ethereum-rpc.publicnode.com", "rpc.mevblocker.io", "eth.drpc.org", "ethereum.public.blockpi.network/v1/rpc/public", "1.rpc.thirdweb.com", "rpc.flashbots.net", "rpc.flashbots.net/fast", "eth.rpc.blxrbdn.com"],
  }).flatMap(([chain, urls]) => urls.map((u): [string, Promise<number>] => ["https://" + u, Promise.resolve(Number(chain))])),
);
export function chainOf(url: string): Promise<number> {
  const at = url.replace(/\/+$/, "");
  let is = serves.get(at);
  if (!is) {
    is = post(at, "eth_chainId", []).then(({ result, error }) => {
      if (!result) throw new Error(error?.message ?? "no result");
      return Number(result);
    });
    serves.set(at, is);
    is.catch(() => serves.delete(at));
  }
  return is;
}

/**
 * Where the public nodes differ in a way that decides whether a call of the bot gets through, as measured on 23 December 2026.
 * callGas: millions of gas a call gets that names a fee but no gas; a wallet that could not pay for all of it is refused. The
 * nodes without an entry hand out as much gas as the wallet can pay for.
 * simBlock: the largest block of a simulation, in millions of gas.
 * fills: serves eth_fillTransaction. viem asks for it before a send, and where it gets an answer, the gas limit comes from there.
 */
const HOSTS: Record<string, { callGas?: number; simBlock?: number; fills?: true }> = {
  "gnosis.drpc.org": { callGas: 50, simBlock: Infinity },
  "gnosis-rpc.publicnode.com": { callGas: 100, simBlock: Infinity, fills: true },
  "ethereum-rpc.publicnode.com": { callGas: 10_000, fills: true },
  "rpc.mevblocker.io": { callGas: 500 },
  "ethereum.public.blockpi.network": { callGas: 600, fills: true },
  "1.rpc.thirdweb.com": { callGas: 600, fills: true },
  "eth.rpc.blxrbdn.com": { callGas: 25, fills: true },
  "optimism-rpc.publicnode.com": { simBlock: 50, fills: true },
  "optimism.public.blockpi.network": { fills: true },
  "10.rpc.thirdweb.com": { fills: true },
  "base-rpc.publicnode.com": { simBlock: 50, fills: true },
  "base.public.blockpi.network": { fills: true },
  "8453.rpc.thirdweb.com": { fills: true },
};
const SIM_BLOCK: Record<ChainId, number> = { 100: 500, 10: 600, 8453: 600, 1: Infinity };
export function habits(chain: ChainId, asked: string): { callGas?: bigint; simBlock?: bigint; fills?: true } {
  const { callGas, simBlock = SIM_BLOCK[chain], fills } = HOSTS[asked] ?? {};
  return { callGas: callGas === undefined ? undefined : BigInt(callGas) * 1_000_000n, simBlock: simBlock === Infinity ? undefined : BigInt(simBlock) * 1_000_000n, fills };
}

const unused = new Map<Address, Promise<unknown>>();
/** A wallet that owns anything on a real chain never gets into a test: then even a transaction that got out could move nothing. */
export async function ownsNothing(address: Address): Promise<void> {
  if (!unused.has(address)) unused.set(address, look(address));
  await unused.get(address)!.catch((e) => {
    unused.delete(address);
    throw e;
  });
}
function look(address: Address): Promise<unknown> {
  return Promise.all(
    CHAIN_IDS.map(async (chain) => {
      const [coin, sent, code, cash]: Hex[] = await Promise.all([
        ask(chain, "eth_getBalance", [address, "latest"]),
        ask(chain, "eth_getTransactionCount", [address, "latest"]),
        ask(chain, "eth_getCode", [address, "latest"]),
        ask(chain, "eth_call", [{ to: PLACES[chain].cash, data: "0x70a08231" + address.slice(2).toLowerCase().padStart(64, "0") }, "latest"]),
      ]);
      if (BigInt(coin) || BigInt(sent) || code !== "0x" || BigInt(cash)) throw new Error(address + " is in use on " + PLACES[chain].name + ". The test chain takes only wallets that own nothing and have never been used on any real chain.");
    }),
  );
}
