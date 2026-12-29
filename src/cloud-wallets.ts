/**
 * The agents' wallets in the cloud. The secret BOT_WALLETS holds the 12 words of a wallet that was made for this and nothing
 * else: its first account is Opus's wallet, the second Fable's, then Astra's and Sol's. Any wallet app opens it with the same
 * words, which is how a person gets the money back when GitHub or this bot is gone.
 *
 * Only the job without an AI ever has the words. They are never printed, written to a file or handed to another program: what
 * sends for an agent gets the key of that agent's wallet alone. No message here says any part of a secret.
 */
import { createHash } from "node:crypto";
import { bytesToHex, isAddressEqual, type Address, type Hex } from "viem";
import { english, generateMnemonic, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { saveAgentSettings, takeRecords, walletOf } from "./agent-wallets.js";
import { AGENTS, type AgentDef } from "./agents.js";
import { holdsSignIn } from "./env.js";

interface Account {
  address: Address;
  key: Hex;
}

/** Twelve new words. */
export const newWords = (): string => generateMnemonic(english);

/**
 * The words in a text that a person pasted: the capitals, commas and numbers that a wallet app or a note puts around them do not
 * matter. The last word depends on all the others, so a slip of the pen is found here. Otherwise it would be another wallet, an
 * empty one, and money sent there could only be moved by whoever makes the same slip again.
 *
 * Lines do matter. GitHub hides every line of a secret for itself, wherever it turns up, and does not pass on what has one of them
 * in it. A word on its own line can be a part of what one job tells the next: "able" is in "fable", and Fable would never work.
 */
export function readWords(text: string): string {
  if (/[0-9a-f]{64}/i.test(text)) throw new Error("BOT_WALLETS holds a private key, and it has to be the 12 words of a wallet. The key of a single wallet goes into the secret BOT_PRIVATE_KEY.");
  // whoever has several values to paste can take the wrong one, and GitHub does not show afterwards what is where
  const other = /^\s*0x[0-9a-f]{40}\s*$/i.test(text) ? "the address of a wallet" : holdsSignIn(text) ? "the sign-in of an AI" : undefined;
  if (other) throw new Error("BOT_WALLETS holds " + other + ", and it has to be the 12 words of a wallet.");
  if (/[\r\n]/.test(text.trim())) throw new Error("BOT_WALLETS has its words on several lines, and they have to be on one, with a space between them: GitHub hides every line of a secret wherever it finds it, also in the middle of what the bot writes down.");
  const words = text.normalize("NFKD").toLowerCase().match(/[a-z]+/g) ?? [];
  if (![12, 15, 18, 21, 24].includes(words.length)) throw new Error("BOT_WALLETS has " + words.length + " words, and it has to be the 12 words of a wallet.");
  const numbers = words.map((w) => english.indexOf(w));
  const wrong = numbers.indexOf(-1);
  if (wrong >= 0) throw new Error("Word " + (wrong + 1) + " in BOT_WALLETS is not one that wallets use. Look for a typing mistake.");
  const bits = numbers.map((n) => n.toString(2).padStart(11, "0")).join("");
  const own = (bits.length * 32) / 33;
  const entropy = Buffer.from(bits.slice(0, own).match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const check = [...createHash("sha256").update(entropy).digest()].map((b) => b.toString(2).padStart(8, "0")).join("").slice(0, bits.length - own);
  if (bits.slice(own) !== check) throw new Error("The words in BOT_WALLETS do not belong together: one of them is wrong, or two have changed places.");
  return words.join(" ");
}

/** The wallets behind the words, one for each of the four agents, in the order in which a wallet app shows them. */
export const accountsOf = (words: string): Array<Account & { agent: AgentDef }> =>
  AGENTS.map((agent, addressIndex) => {
    const account = mnemonicToAccount(words, { addressIndex });
    return { agent, address: account.address, key: bytesToHex(account.getHdKey().privateKey!) };
  });

/** The one key of a copy that has a wallet for a single agent. Some apps show a key without the 0x. */
function singleKey(text: string): Account {
  const m = /^\s*["']?(?:0x)?([0-9a-f]{64})["']?\s*$/i.exec(text);
  if (!m) throw new Error("BOT_PRIVATE_KEY does not hold a private key, which is 0x and 64 characters from 0 to 9 and a to f. The 12 words of a wallet go into the secret BOT_WALLETS.");
  const key = ("0x" + m[1].toLowerCase()) as Hex;
  return { address: privateKeyToAccount(key).address, key };
}

/** Whether there is a secret that wallets come from. */
export const hasWalletSecret = (env: NodeJS.ProcessEnv = process.env): boolean => !!(env.BOT_WALLETS?.trim() || env.BOT_PRIVATE_KEY?.trim());
const secrets = (env: NodeJS.ProcessEnv) => ({
  fromWords: env.BOT_WALLETS?.trim() ? accountsOf(readWords(env.BOT_WALLETS)) : [],
  single: env.BOT_PRIVATE_KEY?.trim() ? singleKey(env.BOT_PRIVATE_KEY) : undefined,
});

export interface Given {
  agent: AgentDef;
  /** undefined: there is none for it among the secrets */
  wallet?: Address;
  /** the wallet it had until now, whose key is no longer among the secrets */
  before?: Address;
}

/**
 * Writes down which wallet each of these agents has: the address, in agents/<id>/agent.json. An agent keeps the one it has for as
 * long as its key is there, because its money and its positions are in it.
 */
export function giveWallets(agents: readonly AgentDef[], env: NodeJS.ProcessEnv = process.env): Given[] {
  const { fromWords, single } = secrets(env);
  const all = [...fromWords, ...(single ? [single] : [])];
  const taken = AGENTS.map((a) => walletOf(a.id));
  return agents.map((agent) => {
    const now = walletOf(agent.id);
    if (now && all.some((a) => isAddressEqual(a.address, now))) return { agent, wallet: now };
    const free = (a: Account | undefined) => (a && !taken.some((t) => t && isAddressEqual(t, a.address)) ? a : undefined);
    const next = free(fromWords.find((a) => a.agent.id === agent.id)) ?? free(single);
    if (!next) return { agent, before: now };
    // what a copy from the time of one bot has spent today goes on counting
    if (next === single && !now) takeRecords(agent.id);
    saveAgentSettings(agent.id, { wallet: next.address });
    taken.push(next.address);
    return { agent, wallet: next.address, before: now };
  });
}

/** The key of the wallet of this agent; undefined when it is not among the secrets. Only for the environment of the program that sends for it. */
export function keyFor(id: string, env: NodeJS.ProcessEnv = process.env): Hex | undefined {
  const wallet = walletOf(id);
  const { fromWords, single } = secrets(env);
  return wallet && [...fromWords, ...(single ? [single] : [])].find((a) => isAddressEqual(a.address, wallet))?.key;
}
