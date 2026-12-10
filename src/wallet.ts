/**
 * The bot wallet: a small wallet made only for the bot, for budget mode.
 *
 *   npm run wallet -- new                 make it: a new key, encrypted for your Windows user, kept outside this folder
 *   npm run wallet -- new --for-cloud     make one for the cloud: shows the key once, for the BOT_PRIVATE_KEY secret
 *   npm run wallet -- status              its address, balances, spending in the last 24 hours, where its key is
 *   npm run wallet -- withdraw --to <your address> (--amount <x> | --all) [--dry-run]
 *                                         send its sDAI back to you
 *   npm run wallet -- export              show its key, to import it into a browser wallet
 *
 * withdraw, export and new --for-cloud ask you to type a word at the keyboard first. An unattended run (the
 * scheduler, an AI agent's shell) has no keyboard, so it cannot empty the wallet or read its key through them.
 */
import "./settings.js";
import readline from "node:readline/promises";
import { formatUnits, getAddress, isAddress, isAddressEqual, parseUnits, type Abi, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { marketFactoryAbi } from "./abis.js";
import { parseArgs } from "./args.js";
import { canSignFor, keyFile, loadBotKey, newBotKey } from "./botkey.js";
import { getPublicClient, getWalletClient } from "./clients.js";
import { CHAINS, parseChainId, SEER_ADDRESSES } from "./config.js";
import { erc20FullAbi } from "./dex.js";
import { setEnvValues } from "./envfile.js";
import { spentLastDay } from "./limits.js";
import { botMode, limits } from "./settings.js";
import { sendAndWait } from "./tx.js";

const args = parseArgs(process.argv.slice(2));
const cmd = String(args._[0] ?? "status");
const chainId = parseChainId(args.chain as string | undefined);
const wallet = process.env.LIQUIDITY_WALLET;
const transferAbi = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const satisfies Abi;

/** Asks for a typed word. Only a person at a terminal can answer; anything else is a no. */
async function confirmTyped(word: string, what: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(what + " needs you at the keyboard: run this yourself in a terminal. An unattended run cannot do it, by design.");
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question("Type " + word + " to go ahead (anything else stops): ")).trim() === word;
  } finally {
    rl.close();
  }
}

async function collateral(): Promise<{ address: Address; symbol: string; decimals: number }> {
  const client = getPublicClient(chainId);
  const address = (await client.readContract({ address: SEER_ADDRESSES[chainId].MarketFactory, abi: marketFactoryAbi, functionName: "collateralToken" })) as Address;
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20FullAbi, functionName: "symbol" }),
    client.readContract({ address, abi: erc20FullAbi, functionName: "decimals" }),
  ]);
  return { address, symbol, decimals: Number(decimals) };
}

function requireWallet(): Address {
  if (!wallet || !isAddress(wallet, { strict: false })) {
    console.error("LIQUIDITY_WALLET is not set in .env. Make the bot wallet with `npm run wallet -- new`, or run `npm run setup`.");
    process.exit(2);
  }
  return getAddress(wallet);
}

if (cmd === "new") {
  if (args["for-cloud"]) {
    // nothing is stored: the key exists only in this terminal until you paste it into the GitHub secret
    console.log("This makes a new wallet for the bot in the cloud and shows its private key ONCE, for the BOT_PRIVATE_KEY secret.");
    console.log("Nothing is saved. Anyone who sees the key can spend what is in the wallet.");
    if (!(await confirmTyped("SHOW", "Showing a new key"))) process.exit(1);
    const pk = generatePrivateKey();
    console.log("");
    console.log("  address      " + privateKeyToAccount(pk).address + "   (the LIQUIDITY_WALLET variable)");
    console.log("  private key  " + pk + "   (the BOT_PRIVATE_KEY secret)");
    console.log("");
    console.log("Paste both into your repository's settings now (CLOUD.md, step 3), then clear this terminal.");
    process.exit(0);
  }
  if (wallet && isAddress(wallet, { strict: false }) && canSignFor(wallet) && !args.force) {
    console.log("This folder already has its bot wallet: " + getAddress(wallet) + " (key at " + keyFile(getAddress(wallet)) + ").");
    console.log("A second one would split the bot's money. Add --force if you really want a new one.");
    process.exit(0);
  }
  const { address, file } = newBotKey();
  setEnvValues({ LIQUIDITY_WALLET: address, BOT_MODE: "budget" });
  console.log("New bot wallet: " + address);
  console.log("  Its key is stored at " + file + ", encrypted so that only your Windows account on this PC can use it.");
  console.log("  It is not in .env, not in this folder, and never shown to the AI. Set as LIQUIDITY_WALLET in .env (budget mode).");
  console.log("");
  console.log("Next: send it a small budget in sDAI and about 0.1 xDAI for gas, on Gnosis. Only what you are OK losing.");
  console.log("To get the money back later: npm run wallet -- withdraw --to <your address> --all");
  console.log("If this PC dies, so does the key: `npm run wallet -- export` shows it, to keep a copy somewhere safe.");
  process.exit(0);
}

if (cmd === "status") {
  const address = requireWallet();
  const client = getPublicClient(chainId);
  const c = await collateral();
  const [native, bal] = await Promise.all([client.getBalance({ address }), client.readContract({ address: c.address, abi: erc20FullAbi, functionName: "balanceOf", args: [address] })]);
  const { bankrollMax, maxTrade, maxDaily } = limits();
  const mode = botMode();
  const line = (k: string, v: string) => console.log("  " + k.padEnd(10) + v);
  console.log((mode === "budget" ? "BOT WALLET " : "WALLET     ") + address + "   on " + CHAINS[chainId].name + ", " + mode + " mode");
  if (mode === "budget") line("key", canSignFor(address) ? (process.env.PRIVATE_KEY ? "in this job's environment" : keyFile(address) + " (encrypted for this Windows user)") : "MISSING on this machine: `npm run wallet -- new` makes one");
  else line("key", "none needed: your browser wallet signs every trade you approve");
  line(CHAINS[chainId].nativeCurrency.symbol, Number(formatUnits(native, 18)).toFixed(4) + "   (gas: a trade costs well under 0.01)");
  line(c.symbol, Number(formatUnits(bal, c.decimals)).toFixed(4));
  if (mode === "budget") line("spent", spentLastDay().toFixed(2) + " in the last 24 hours" + (maxDaily !== undefined ? " of MAX_DAILY " + maxDaily : ""));
  line("limits", "BANKROLL_MAX " + (bankrollMax ?? "none") + ", MAX_TRADE " + (maxTrade ?? "none") + (mode === "budget" ? ", MAX_DAILY " + (maxDaily ?? "none") : ""));
  console.log("  positions `npm run portfolio -- --account " + address + "`");
  process.exit(0);
}

if (cmd === "withdraw") {
  const address = requireWallet();
  const to = String(args.to ?? "");
  if (!isAddress(to, { strict: false })) {
    console.error("usage: npm run wallet -- withdraw --to <your address> (--amount <x> | --all) [--dry-run]");
    process.exit(2);
  }
  if (isAddressEqual(getAddress(to), address)) {
    console.error("--to is the bot wallet itself. Give your own wallet's address.");
    process.exit(2);
  }
  const client = getPublicClient(chainId);
  const c = await collateral();
  const bal = await client.readContract({ address: c.address, abi: erc20FullAbi, functionName: "balanceOf", args: [address] });
  const amount = args.all ? bal : args.amount !== undefined ? parseUnits(String(args.amount), c.decimals) : -1n;
  if (amount < 0n) {
    console.error("Say how much: --amount <x> or --all.");
    process.exit(2);
  }
  if (amount === 0n) {
    console.log("The bot wallet holds no " + c.symbol + ". (Open positions are not sent: unwind or redeem them first.)");
    process.exit(0);
  }
  if (amount > bal) {
    console.error("The bot wallet holds " + formatUnits(bal, c.decimals) + " " + c.symbol + ", less than " + formatUnits(amount, c.decimals) + ".");
    process.exit(2);
  }
  console.log("WITHDRAW " + formatUnits(amount, c.decimals) + " " + c.symbol + " from the bot wallet " + address + " to " + getAddress(to) + " on " + CHAINS[chainId].name + ".");
  if (args["dry-run"]) {
    console.log("Dry run: nothing sent.");
    process.exit(0);
  }
  if (!(await confirmTyped("SEND", "Withdrawing"))) process.exit(1);
  const walletClient = getWalletClient(chainId);
  if (!isAddressEqual(walletClient.account.address, address)) {
    console.error("The key here belongs to " + walletClient.account.address + ", not to LIQUIDITY_WALLET " + address + ". Nothing sent.");
    process.exit(1);
  }
  const res = await sendAndWait(walletClient, client, chainId, { address: c.address, abi: transferAbi, functionName: "transfer", args: [getAddress(to), amount] }, "withdraw", (l) => console.log(l));
  console.log("Sent: " + CHAINS[chainId].blockExplorers?.default.url + "/tx/" + res.hash);
  process.exit(0);
}

if (cmd === "export") {
  const address = requireWallet();
  if (!canSignFor(address)) {
    console.error("There is no key for " + address + " on this machine (approve mode needs none).");
    process.exit(2);
  }
  console.log("This shows the bot wallet's private key. Anyone who sees it can spend what is in the wallet.");
  if (!(await confirmTyped("SHOW", "Showing the key"))) process.exit(1);
  console.log("");
  console.log("  address      " + address);
  console.log("  private key  " + loadBotKey(address));
  console.log("");
  console.log("Import it into your browser wallet (Import account -> private key), then clear this terminal.");
  process.exit(0);
}

console.error("unknown command: " + cmd + ". Use new, status, withdraw or export.");
process.exit(2);
