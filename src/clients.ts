import "./env.js";
import { botMode } from "./settings.js";
import { createPublicClient, createWalletClient, custom, fallback, http, isAddress, parseAbi, type Address, type Hex, type HttpTransport, type HttpTransportConfig, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadBotKey } from "./botkey.js";
import { noteAge } from "./clock.js";
import { CHAIN_SHORT, CHAINS, parseChainId, PUBLIC_RPC, type ChainId } from "./config.js";
import { attachToSigner, startMetaMaskBridge } from "./metamask-bridge.js";

/** What an endpoint is asked for. The public ones are not equally good at all three (PUBLIC_RPC in config.ts). */
export type Job = "read" | "simulate" | "logs";

/**
 * Every endpoint for a chain, best first: --rpc, then RPC_URL_<chainId>, then RPC_URL only when this is the folder's
 * own chain (CHAIN_ID, default 100), and then the public ones. RPC_URL is a key for one network; sending a Gnosis read
 * to the Optimism endpoint returned "no data" from contracts that do not exist there.
 *
 * The configured value may list several endpoints, comma separated, and they are tried in that order before any
 * public one: that is where a second paid node goes, for the day the first runs out of credit.
 *
 * Only the check of a trade is asked of a public one before them: the prices come from the configured one, and one that is wrong would
 * find them right (config.ts). An endpoint on this PC is the person's own node, and it is asked first for everything.
 *
 * Nobody has asked the configured ones yet which chain they serve. The clients below do that by themselves; whoever
 * needs an address on its own takes checkedRpcUrls().
 */
export function getRpcUrls(chainId: ChainId, override?: string, job: Job = "read"): string[] {
  const configured = configuredUrls(chainId, override), others = PUBLIC_RPC[chainId][job].filter((u) => !configured.includes(u));
  const first = job === "simulate" && configured.length && !ON_THIS_PC.test(configured[0]) ? others.splice(0, 1) : [];
  return [...first, ...configured, ...others];
}
const ON_THIS_PC = /^https?:\/\/(localhost|127(\.\d+){3}|\[::1\])(:|\/|$)/i;

function configuredUrls(chainId: ChainId, override?: string): string[] {
  const perChain = process.env["RPC_URL_" + chainId];
  const own = process.env.RPC_URL && parseChainId(undefined) === Number(chainId) ? process.env.RPC_URL : undefined;
  return (override ?? perChain ?? own ?? "").split(",").map((u) => u.trim()).filter(Boolean);
}

/**
 * The same list without the configured endpoints that serve another chain or do not answer. For the places that use an
 * address by itself: the wallet page, and sending one signed transaction to every endpoint.
 */
export async function checkedRpcUrls(chainId: ChainId, override?: string, job: Job = "read"): Promise<string[]> {
  const configured = configuredUrls(chainId, override);
  const right = await Promise.all(configured.map(async (url) => PUBLIC_RPC[chainId][job].includes(url) || (await chainServedBy(url).then((is) => !misplaced(chainId, url, is), () => false))));
  return getRpcUrls(chainId, override, job).filter((url) => !configured.includes(url) || right[configured.indexOf(url)]);
}

const served = new Map<string, Promise<number>>();
/** The chain an endpoint serves, by its own word. Asked once; one that did not answer is asked again the next time. */
export function chainServedBy(url: string): Promise<number> {
  let chain = served.get(url);
  if (!chain) {
    chain = createPublicClient({ transport: http(url, { retryCount: 1, timeout: 8_000 }) }).getChainId();
    served.set(url, chain);
    chain.catch(() => served.delete(url));
  }
  return chain;
}

const said = new Set<string>();
/** Says once which line of .env to correct when an endpoint serves another chain, and returns that sentence. */
function misplaced(chainId: ChainId, url: string, is: number): string | undefined {
  if (is === Number(chainId)) return undefined;
  const why = "The endpoint " + new URL(url).host + " is for " + (is in CHAINS ? CHAIN_SHORT[is as ChainId] : "chain " + is) + ", not for " + CHAIN_SHORT[chainId] + ", so it is not used.";
  if (!said.has(why)) console.error(why + " Correct " + (["RPC_URL_" + chainId, "RPC_URL"].find((name) => process.env[name]?.includes(url)) ?? "--rpc") + ".");
  said.add(why);
  return why;
}

/**
 * Endpoints that failed a moment ago. Free ones limit, block or go down for minutes, and asking the first of a list again
 * for every single read made a slow command out of a fast one. Until the time given here the next in the list is asked
 * first; when all of them rest, all are tried.
 */
const resting = new Map<string, { until: number; why: string; silent?: boolean; short?: boolean }>();
const REST_MS = 60_000;
/**
 * An endpoint that let its whole time pass without a word gets only this long for the next question: when all of them are silent, a command
 * would otherwise take many minutes to say so. The one after that has the whole time again, because on a slow line no answer may come sooner.
 * Not where the answer is a lot of work, and never for a transaction that is sent: whoever stops listening to those does not know whether
 * they are on their way.
 */
const AGAIN_MS = 3_000;
const WORK = /^eth_(simulate|estimateGas|getLogs|send)/;
const rests = (url: string) => (resting.get(url)?.until ?? 0) > Date.now();

let personWaits = false;
/**
 * For a program that a person is waiting for and that sends nothing. On a PC without internet a connection may take ten seconds to fail, and one
 * question goes to every endpoint several times. So once all of them were silent, the questions of the next moments are told at once.
 */
export const tellSoon = (soon = true): void => void (personWaits = soon);
const SOON_MS = 20_000;
/** When all endpoints of such a list had been asked and none had said a word. */
const silence = new Map<string, number>();
interface Refusal {
  name?: string;
  status?: number;
  code?: number;
  details?: string;
  data?: unknown;
  message?: string;
  cause?: Refusal;
}
function causes(e: unknown): Refusal[] {
  const out: Refusal[] = [];
  for (let x = e as Refusal | undefined; x && out.length < 12; x = x.cause) out.push(x);
  return out;
}
/** what the endpoint said, without viem's own words and the request */
const words = (e: unknown) => causes(e).map((x) => (x.details ?? x.message ?? "") + " " + (typeof x.data === "string" ? x.data : "")).join(" "); // prettier-ignore

/** A contract's own no, whatever words are in it. */
const reverted = (e: unknown): boolean => causes(e).some((x) => x.code === 3) || /revert/i.test(words(e));

/** The endpoint refused so many blocks, or results, in one request for event logs: fewer at a time may well be answered. */
export const tooWide = (e: unknown): boolean => !reverted(e) && /\b(blocks|block range|range|response size|results)\b/i.test(words(e));
/** The same for so many addresses in one. */
export const tooMany = (e: unknown): boolean => !reverted(e) && /\baddresses\b/i.test(words(e));

/** No answer came in time, or nobody even took the call. */
const noWord = (e: unknown): boolean => causes(e).some((x) => /^(Connect)?TimeoutError$/.test(x.name ?? ""));

/**
 * The endpoint itself is in trouble, as opposed to one that refuses this one request or tells what a contract answered. A limit
 * on requests comes as status 429, as code -32005 or in words only, depending on who runs it.
 */
function inTrouble(e: unknown): boolean {
  const all = causes(e);
  const http = all.find((x) => x.name === "HttpRequestError");
  if (http) return http.status !== 400 && http.status !== 413; // these two are about the request
  if (all.some((x) => x.name === "TimeoutError")) return true;
  if (reverted(e) || tooWide(e)) return false;
  return all.some((x) => x.code === -32005) || /rate.?limit|rate exceeded|too many requests|per second|(usage|request|daily|monthly) limit|quota|credit|unauthori[sz]ed|api key/i.test(words(e));
}

/** Seconds since an endpoint's newest block, by this PC's clock. Asked once a minute; NaN when it did not say. */
const ages = new Map<string, { at: number; age: Promise<number> }>();
function ageOf(url: string): Promise<number> {
  const kept = ages.get(url);
  if (kept && Math.abs(Date.now() - kept.at) < REST_MS) return kept.age;
  const age = createPublicClient({ transport: http(url, { retryCount: 0, timeout: 5_000 }) }).getBlock().then((b) => Date.now() / 1000 - Number(b.timestamp), () => (ages.delete(url), NaN)); // prettier-ignore
  ages.set(url, { at: Date.now(), age });
  return age;
}

/** The endpoints of one chain are two blocks apart at most: 13 seconds on Ethereum, 3 on the others. */
const LATE_S = 60;
/**
 * How many seconds an endpoint is behind, 0 when it is not. One that is stuck answers every question, with the past: the wallet
 * still has its money and the trade of a minute ago never happened, so the bot would make it a second time. The PC's clock may
 * be the one that is wrong, so when the two disagree the other endpoints are asked. The newest block counts that two of them have:
 * with a clock that is two minutes fast, one that names the time of that clock would put all others out of use, and be the only one
 * that the bot asks.
 */
async function behind(chainId: ChainId, url: string): Promise<number> {
  const age = await ageOf(url);
  if (Number.isNaN(age)) return 0;
  if (Math.abs(age) < LATE_S) {
    noteAge(chainId, age);
    return 0;
  }
  const others = (await Promise.all(getRpcUrls(chainId).filter((u) => u !== url).map(ageOf))).filter((a) => !Number.isNaN(a));
  const newest = [age, ...others].sort((a, b) => a - b)[others.length > 1 ? 1 : 0];
  noteAge(chainId, newest);
  const late = others.length ? age - newest : age;
  return late > LATE_S ? late : 0;
}

/**
 * Multicall3, at the same address on all four chains, always has an answer to this. An endpoint that gets none from it gets none
 * from any contract. Its code alone proves nothing: an endpoint can show that and still answer every call with "0x".
 */
const STANDS = { address: "0xcA11bde05977b3631167028862bE2a173976CA11", abi: parseAbi(["function getChainId() view returns (uint256)"]), functionName: "getChainId" } as const;
const isBlank = (url: string) => createPublicClient({ transport: http(url, { retryCount: 0, timeout: 5_000 }) }).readContract(STANDS).then(() => false, () => true); // prettier-ignore

/**
 * An endpoint that somebody configured is asked for its chain before anything else. In the wrong line of .env it would
 * answer about whatever stands at the same address on its own chain, and one address can be a market on two: the bot would
 * read one and trade the other. Such an endpoint is passed over, and the public ones answer. So is one that is behind the
 * others, and one that answers with nothing: read as an answer, that would be an empty pool or a wallet without money.
 */
function endpoint(chainId: ChainId, url: string, options: HttpTransportConfig, list: readonly string[] = [url]): HttpTransport {
  const make = http(url, options), hurried = http(url, { ...options, timeout: Math.min(AGAIN_MS, options.timeout ?? AGAIN_MS) });
  const isPublic = Object.values(PUBLIC_RPC[chainId]).some((urls) => urls.includes(url)), all = list.join(" ");
  return ((params) => {
    const t = make(params), quick = hurried(params);
    const request = async (...asked: Parameters<typeof t.request>) => {
      if (rests(url) && list.some((other) => !rests(other))) throw new Error("The endpoint " + new URL(url).host + " failed a moment ago: " + resting.get(url)!.why);
      const { method } = asked[0] as { method: string }, small = !WORK.test(method), hurry = small && resting.get(url)?.short;
      if (personWaits && small && Date.now() - (silence.get(all) ?? 0) < SOON_MS) throw new Error("no endpoint answers");
      try {
        const why = isPublic ? undefined : misplaced(chainId, url, await chainServedBy(url));
        if (why) throw new Error(why);
        const unfit = (what: string) => {
          resting.set(url, { until: Date.now() + REST_MS, why: "it " + what });
          return new Error("The endpoint " + new URL(url).host + " " + what + ", so it is not used.");
        };
        const late = behind(chainId, url); // at the same moment as the question, so it costs no time
        const answer: unknown = await (hurry ? quick : t).request(...asked).finally(async () => {
          if (await late) throw unfit("is " + Math.round((await late) / 60) + " minutes behind the chain");
        });
        // "null" is an answer only about a transaction or a block that is not there (yet)
        if (answer === undefined || (answer === null && !/^eth_get(Transaction|Block)/.test(method))) throw unfit("answers with nothing");
        if (answer === "0x" && method === "eth_call" && (await isBlank(url))) throw unfit("gets no answer from any contract");
        resting.delete(url);
        silence.delete(all);
        return answer;
      } catch (e) {
        if (inTrouble(e)) resting.set(url, { until: Date.now() + REST_MS, silent: noWord(e), short: noWord(e) && !hurry, why: ((e as { details?: string }).details ?? (e as Error).message).split("\n")[0].slice(0, 100) });
        if (list.length > 1 && url === list[list.length - 1] && list.every((u) => resting.get(u)?.silent)) silence.set(all, Date.now());
        // so many blocks are refused again however often one asks, and viem would ask again after some of these codes
        if (tooWide(e)) throw Object.assign(new Error(words(e)), { code: -32602 });
        throw e;
      }
    };
    return { ...t, request: request as typeof t.request };
  }) as HttpTransport;
}

/** The --rpc a client was made with, for the jobs that go to other endpoints than its own reads. */
const madeWith = new WeakMap<object, string | undefined>();
export const rpcOf = (client: object): string | undefined => madeWith.get(client);

/** A client for reading a chain; for old event logs name the job. viem moves to the next endpoint on everything but a revert. */
export function getPublicClient(chainId: ChainId, rpcUrl?: string, job: Job = "read") {
  const urls = getRpcUrls(chainId, rpcUrl, job);
  // Moving on is quicker than asking the same one again; withRetry() in dex.ts brings the patience. Answers take a second, and
  // now and then one never comes: the first endpoint for Ethereum's logs left one of ten requests open for half a minute.
  const options = { retryCount: 0, timeout: job === "logs" ? 6_000 : 12_000 };
  const transport = fallback(urls.map((u) => endpoint(chainId, u, options, urls)), { rank: false, retryCount: 1, retryDelay: 400 });
  const client = createPublicClient({ chain: CHAINS[chainId], transport });
  madeWith.set(client, rpcUrl);
  return client;
}

/** One client per endpoint, best first, for work where it matters which of them refuses. */
export function eachClient(chainId: ChainId, rpcUrl: string | undefined, job: Job): Array<{ host: string; client: PublicClient }> {
  return getRpcUrls(chainId, rpcUrl, job).map((url) => ({ host: new URL(url).host, client: createPublicClient({ chain: CHAINS[chainId], transport: endpoint(chainId, url, { retryCount: 0, timeout: 20_000 }) }) as PublicClient }));
}

/** The bot wallet (budget mode): its stored key on Windows, or PRIVATE_KEY in a cloud job's environment. Never logs it. */
export function getAccount() {
  return privateKeyToAccount(loadBotKey() as Hex);
}

/**
 * Key-mode wallet client. Sends are sequential and each waits for its receipt, so a fallback list is safe here too:
 * a signed transaction has one nonce and one hash whichever endpoint carries it, so a re-send after a failed
 * response is the same transaction, not a second one. What matters is patience: the free endpoints answer "requests
 * per second exceeded" when several bots run at once, and viem's retry backoff doubles each time (1s, 2s, 4s, 8s,
 * 16s), which outlasts a rate-limit window.
 */
export function getWalletClient(chainId: ChainId, rpcUrl?: string) {
  const urls = getRpcUrls(chainId, rpcUrl);
  return createWalletClient({
    chain: CHAINS[chainId],
    transport: fallback(urls.map((u, i) => endpoint(chainId, u, { retryCount: i ? 2 : 5, retryDelay: 1000 }, urls)), { rank: false, retryCount: 1 }),
    account: getAccount(),
  });
}

export type SignerMode = "key" | "metamask";

export interface Signer {
  mode: SignerMode;
  address: Address;
  /** created lazily for the key signer; for MetaMask it is the bridge-backed client */
  walletClient: () => WalletClient;
  /** present when the wallet can execute atomic batches (MetaMask smart account on this chain): one confirmation per batch */
  batch?: (calls: Array<{ to: Address; data: Hex; value: bigint; label?: string }>, label: string) => Promise<Hex[]>;
  /** stops the local bridge server (MetaMask mode) so the process can exit */
  close: () => void;
}

/** Who signs: what --signer says, or else the settings. */
export const signerMode = (said?: string): SignerMode => ((said || process.env.LIQUIDITY_SIGNER || "metamask").toLowerCase() === "key" ? "key" : "metamask");

/**
 * Resolves who signs the transactions of a trading command.
 *  - "key": the bot wallet (budget mode): its stored key, or PRIVATE_KEY in a cloud job's environment.
 *  - "metamask": your browser wallet through the local signer page (approve mode; no key on this machine).
 * LIQUIDITY_SIGNER decides, which settings.ts derives from BOT_MODE. In approve mode no key signs, whatever is asked for: nothing is sent
 * there that its person has not confirmed, and no limit for a day holds. A dry run never opens the browser and never touches a key:
 * it plans as `--account 0x..`, or failing that as `--expect-account 0x..`, since nothing is signed.
 */
export async function resolveSigner(chainId: ChainId, opts: { signer?: string; rpc?: string; account?: string; expectAccount?: string; dryRun?: boolean; noBatch?: boolean }): Promise<Signer> {
  const mode = signerMode(opts.signer);
  if (mode === "key" && botMode() !== "budget") throw new Error("This bot is in approve mode: you confirm each transaction in your own wallet, and no stored key signs. Leave out --signer key, or take LIQUIDITY_SIGNER=key out of .env. Nothing was sent.");
  // a dry run with no account given plans as the bot's own wallet: it needs no key either way
  const planned = opts.account ?? opts.expectAccount ?? (opts.dryRun ? process.env.LIQUIDITY_WALLET : undefined);
  if (opts.dryRun && planned && isAddress(planned, { strict: false })) {
    return { mode, address: planned as Address, walletClient: () => { throw new Error("dry run: no signer"); }, close: () => {} };
  }
  if (mode === "key") {
    const address = getAccount().address;
    return { mode, address, walletClient: () => getWalletClient(chainId, opts.rpc), close: () => {} };
  }
  const [rpcUrl] = await checkedRpcUrls(chainId, opts.rpc);
  // a signer page started with `npm run signer` takes the work (one tab for the whole session); otherwise open our own
  const bridge = (process.env.BRIDGE_NO_ATTACH ? undefined : await attachToSigner(chainId, rpcUrl)) ?? (await startMetaMaskBridge(chainId, rpcUrl));
  if (bridge.attached) console.log(`MetaMask signer: using the signer tab already open (${bridge.url}); confirm there.`);
  else
    console.log(
      `MetaMask signer: a page has been opened in your browser (${bridge.url}).\nConnect your wallet there, with the account that this is for. It then asks you to confirm each transaction.\n(tip: \`npm run signer\` once per session keeps a single tab for all commands)`,
    );
  const address = await bridge.account;
  const atomic = (await bridge.atomic) && !opts.noBatch;
  console.log(`Connected wallet ${address}. Batching: ${atomic ? "available, one confirmation per batch" : "not available, one confirmation per transaction"}\n`);
  const walletClient = createWalletClient({ chain: CHAINS[chainId], transport: custom(bridge.provider), account: address });
  return { mode, address, walletClient: () => walletClient, batch: atomic ? bridge.sendCalls : undefined, close: () => bridge.close() };
}
