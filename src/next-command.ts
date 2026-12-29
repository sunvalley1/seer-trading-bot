/**
 * What a printed command needs so that it acts for the same wallet as the one that prints it. Of several agents each has a wallet of its own.
 * And where the bot signs with its own keys, a person who makes one trade from a browser wallet has to say so in every command: without that
 * the next one looks for a key which is not there.
 */
import { walletOf } from "./agent-wallets.js";
import { AGENTS } from "./agents.js";
import { signerMode, type SignerMode } from "./clients.js";
import type { ChainId } from "./config.js";
import { AGENT } from "./env.js";
import { insidePass } from "./env.js";
import "./settings.js"; // says who signs where nobody has said it

const signedBy = (mode: SignerMode): string => (mode === signerMode() ? "" : " --signer " + mode);
const of = (account: string | undefined): string => (account ? " --expect-account " + account : "");
const agent = AGENT ? " --agent " + AGENT : "";

/** What stands behind the market in a line that goes on where this command ends. */
export const goOn = (chainId: ChainId, { mode, address }: { mode: SignerMode; address?: string }): string => " --chain " + chainId + agent + signedBy(mode) + of(address);

/** Whose plan it was, in the lines that a plan prints: they are typed in the same folder. In a pass every command works as its agent already. */
export const planned = (): string => (insidePass() ? "" : agent);

/** Whether the bot in this folder has the key of this wallet, by its own records. Any other wallet is a person's. */
function ofTheBot(wallet: string): boolean {
  const own = () => [process.env.LIQUIDITY_WALLET?.trim(), ...AGENTS.map((a) => walletOf(a.id))].some((w) => w?.toLowerCase() === wallet.toLowerCase());
  try {
    return own();
  } catch {
    // an address in there cannot be read. Whoever sends from it is told so.
    return true;
  }
}
/** Whose wallet it is and where it signs, in the command for a trade that was only planned: nobody has signed yet. */
export const forAccount = (account: string | undefined): string => (account && !ofTheBot(account) ? signedBy("metamask") : "") + of(account);
