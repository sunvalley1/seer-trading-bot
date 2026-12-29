/**
 * The person of approve mode: answers the questions at the terminal, and confirms in a browser wallet (Rabby, MetaMask) what the
 * bot's signer page shows. The wallet signs with the throwaway key and sends to the test chain, like any other program here.
 */
import { createWalletClient, encodeAbiParameters, encodeFunctionData, http, padHex, parseAbi, parseAbiParameters, publicActions, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const PAGE = /http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]+/g;

export interface Person {
  /** what is typed at each question, one after the other; when they are used up, the keyboard is gone */
  answers?: string[];
  /** which confirmation in the wallet is refused, counted from 1 */
  refuses?: number;
  /**
   * Its wallet takes several calls with one confirmation and sends them one after the other, as Rabby does, until one fails. "as one": it makes
   * one transaction of them, from itself to itself, as MetaMask does; for that it needs the code of MetaMask's contract (smartAccount).
   */
  batches?: boolean | "as one";
  /** after so many seconds without a receipt the page says that it does not know what became of them; the real one waits 900 */
  waits?: number;
  /** when the PC goes off, and the browser with it: what was confirmed before and is not sent yet never is */
  dark?: AbortSignal;
}

/** EIP7702StatelessDeleGatorImpl of MetaMask/delegation-framework (documents/Deployments.md): what an account becomes that MetaMask makes a smart one. */
const METAMASK_ACCOUNT = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B";
/** Makes a wallet such an account: for `put()` of its chain. */
export const smartAccount = async (chain: { handle(method: string, params: unknown[]): Promise<unknown> }, wallet: Address) => ({ [wallet]: { code: (await chain.handle("eth_getCode", [METAMASK_ACCOUNT, "latest"])) as Hex } });
/** Several calls as one transaction of the wallet to itself, all of them or none. */
const asOne = (wallet: Address, calls: Array<{ to: Address; data: Hex; value: Hex }>) => ({
  to: wallet,
  data: encodeFunctionData({
    abi: parseAbi(["function execute(bytes32 mode, bytes calls) payable"]),
    args: [padHex("0x01", { dir: "right", size: 32 }), encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes data)[]"), [calls.map((c) => ({ target: c.to, value: BigInt(c.value), data: c.data }))])],
  }),
  value: 0n,
  gas: 12_000_000n,
});

/** `heard` is told what the program prints (the new piece, and all of it), `typed` is called with an answer, or without one when there are no more. */
export function person(who: Person, key: Hex, net: string, typed: (line?: string) => void) {
  const answers = [...(who.answers ?? [])];
  const tabs = new Set<string>();
  let confirmed = 0;
  let quiet: NodeJS.Timeout | undefined;

  /** The page of a command that asks for a signature: connected and served until that command is gone. */
  async function open(page: string): Promise<void> {
    tabs.add(page);
    const { origin, search } = new URL(page);
    const account = privateKeyToAccount(key);
    const api = async (path: string, body?: object): Promise<any> => (await fetch(origin + path + search + "&page=test", body && { method: "POST", body: JSON.stringify({ page: "test", ...body }) })).json();
    try {
      await api("/api/hello", { hasWallet: true, wallet: "the test's wallet", account: account.address, status: "connected" });
      await api("/api/connected", { account: account.address, atomic: !!who.batches });
      for (;;) {
        const { pending, chainId } = await api("/api/wait");
        if (!pending) continue;
        const result = await (async () => {
          if (++confirmed === who.refuses) throw new Error("User rejected the request.");
          if (!pending.tx && !who.batches) throw new Error("test chain: its wallet confirms single transactions, not several calls at once.");
          const wallet = createWalletClient({ account, transport: http(net + "/rpc/" + chainId) }).extend(publicActions), hashes: Hex[] = [];
          for (const { to, data, value, gas } of pending.tx ? [pending.tx] : who.batches === "as one" ? [asOne(account.address, pending.calls)] : pending.calls) {
            if (who.dark?.aborted) return new Promise<never>(() => {});
            const hash = await wallet.sendTransaction({ chain: null, to, data, value: BigInt(value ?? 0), gas: gas && BigInt(gas) });
            if (pending.tx) return { hash };
            const receipt = await wallet.waitForTransactionReceipt({ hash, timeout: (who.waits ?? 900) * 1000 }).catch(() => undefined);
            if (!receipt) throw new Error("the wallet has not sent it within a quarter of an hour, or does not say so"); // the page's own words
            if (receipt.status !== "success") break;
            hashes.push(hash);
          }
          if (!hashes.length) throw new Error("batch failed with status 500");
          return { hashes };
        })().catch((e) => ({ error: e.shortMessage ?? e.message }));
        await api("/api/result", { id: pending.id, ...result });
      }
    } catch {
      tabs.delete(page); // the command that served the page has ended
    }
  }

  return {
    heard(text: string, all: string): void {
      for (const [page] of all.slice(-text.length - 100).matchAll(PAGE)) if (!tabs.has(page)) void open(page); // it may come in two pieces
      clearTimeout(quiet);
      // a question is a line that has no end, with nothing after it for a moment
      if (who.answers && !all.endsWith("\n")) quiet = setTimeout(() => typed(answers.shift()), 700);
    },
    gone: () => clearTimeout(quiet),
  };
}
