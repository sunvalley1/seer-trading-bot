/**
 * The bot wallet's key. Budget mode only: in approve mode there is no key anywhere, your browser wallet signs.
 *
 * Where it lives:
 *  - On Windows: %USERPROFILE%\.seer-bot\<address>.key, outside this folder, encrypted with Windows data protection
 *    (DPAPI) for the signed-in user. Another user or another machine cannot read it. It is never in .env and never
 *    in the AI's environment; only the command that sends a trade decrypts it, in its own process.
 *  - In the cloud (GitHub Actions): the BOT_PRIVATE_KEY secret, given as PRIVATE_KEY to the job that sends trades
 *    and to no other. The job that runs the AI never has it.
 *
 * Nothing here prints a key. SEER_BOT_HOME moves the key folder (tests use it).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const keyHome = () => process.env.SEER_BOT_HOME?.trim() || path.join(os.homedir(), ".seer-bot");
export const keyFile = (address: Address) => path.join(keyHome(), getAddress(address) + ".key");

const isKey = (v: string | undefined): v is Hex => !!v && /^0x[0-9a-fA-F]{64}$/.test(v.trim());

/** Windows data protection, through PowerShell. The secret goes in on stdin, never on a command line. */
function dpapi(op: "protect" | "unprotect", input: string): string {
  if (process.platform !== "win32") {
    throw new Error("Storing the bot key on this machine needs Windows. In the cloud, the key is the BOT_PRIVATE_KEY secret (CLOUD.md).");
  }
  const script =
    op === "protect"
      ? "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))"
      : "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error("Windows data protection failed: " + String(r.stderr || r.error?.message || "").trim().split("\n")[0]);
  return String(r.stdout).trim();
}

/** Whether this process can sign for `address`: PRIVATE_KEY in the environment (cloud), or its stored key (Windows). */
export function canSignFor(address: string | undefined): boolean {
  if (!address || !isAddress(address, { strict: false })) return false;
  const env = process.env.PRIVATE_KEY?.trim();
  if (isKey(env)) return privateKeyToAccount(env).address.toLowerCase() === address.toLowerCase();
  return existsSync(keyFile(getAddress(address)));
}

// decrypted once per process: each decryption starts PowerShell, a few seconds on a laptop
const decrypted = new Map<string, Hex>();

/** The key for the bot wallet (LIQUIDITY_WALLET unless given). Throws with a plain explanation when there is none. */
export function loadBotKey(address?: string): Hex {
  const env = process.env.PRIVATE_KEY?.trim();
  if (isKey(env)) return env;
  const wallet = address ?? process.env.LIQUIDITY_WALLET;
  const known = wallet ? decrypted.get(wallet.toLowerCase()) : undefined;
  if (known) return known;
  if (!wallet || !isAddress(wallet, { strict: false })) {
    throw new Error("No bot key: LIQUIDITY_WALLET is not set and no PRIVATE_KEY is in the environment. Run `npm run wallet -- new` (budget mode) or switch BOT_MODE to approve.");
  }
  const file = keyFile(getAddress(wallet));
  if (!existsSync(file)) {
    throw new Error("No key for the bot wallet " + getAddress(wallet) + " on this machine (" + file + "). Make one with `npm run wallet -- new`, or switch BOT_MODE to approve.");
  }
  const pk = dpapi("unprotect", readFileSync(file, "utf8"));
  if (!isKey(pk)) throw new Error("The key in " + file + " could not be read. It can only be read by the Windows user who made it.");
  if (privateKeyToAccount(pk).address.toLowerCase() !== getAddress(wallet).toLowerCase()) throw new Error("The key in " + file + " does not belong to " + getAddress(wallet) + ".");
  decrypted.set(wallet.toLowerCase(), pk);
  return pk;
}

/** Makes a brand-new bot wallet and stores its key (Windows). Nothing is printed and nothing goes into .env here. */
export function newBotKey(): { address: Address; file: string } {
  return saveBotKey(generatePrivateKey());
}

/** Stores a key for budget mode (Windows), reads it back to be sure, and returns its address and file. Never overwrites. */
export function saveBotKey(pk: Hex): { address: Address; file: string } {
  if (!isKey(pk)) throw new Error("not a private key");
  const address = privateKeyToAccount(pk).address;
  mkdirSync(keyHome(), { recursive: true });
  const file = keyFile(address);
  if (existsSync(file)) throw new Error(file + " already exists; refusing to overwrite a wallet key.");
  writeFileSync(file, dpapi("protect", pk), { flag: "wx" });
  if (dpapi("unprotect", readFileSync(file, "utf8")) !== pk) throw new Error("The key was stored but could not be read back. Do not fund " + address + ".");
  return { address, file };
}
