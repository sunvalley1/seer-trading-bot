/**
 * The bot wallet's key. Budget mode only: in approve mode there is no key anywhere, your browser wallet signs.
 *
 * Where it lives:
 *  - On Windows: %USERPROFILE%\.seer-bot\<address>.key, outside this folder, encrypted with Windows data protection
 *    (DPAPI) for the signed-in user. Another user or another machine cannot read it. It is never in .env and never
 *    in the AI's environment; only the command that sends a trade decrypts it, in its own process.
 *  - In the cloud (GitHub Actions): the secret BOT_WALLETS (cloud-wallets.ts), given as PRIVATE_KEY to the program that sends trades
 *    and to no other. The job that runs the AI never has it.
 *
 * Nothing here prints a key. SEER_BOT_HOME moves the key folder (tests use it).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const keyHome = () => process.env.SEER_BOT_HOME?.trim() || path.join(os.homedir(), ".seer-bot");
export const keyFile = (address: Address) => path.join(keyHome(), getAddress(address) + ".key");

const isKey = (v: string | undefined): v is Hex => !!v && /^0x[0-9a-fA-F]{64}$/.test(v.trim());

/**
 * Windows data protection, through PowerShell, for one or more secrets at a time: every start of PowerShell takes seconds on a
 * laptop. They go in on stdin, one per line, never on a command line. "try" only says of each whether it opens: yes or no.
 */
function dpapi(op: "protect" | "unprotect" | "try", secrets: readonly string[]): string[] {
  if (process.platform !== "win32") {
    throw new Error("Storing the bot key on this machine needs Windows. In the cloud the wallets come from the secret BOT_WALLETS (CLOUD.md).");
  }
  const opened = "[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($_),$null,'CurrentUser')";
  const one = {
    protect: "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($_),$null,'CurrentUser'))",
    unprotect: "[Text.Encoding]::UTF8.GetString(" + opened + ")",
    try: "try { $null = " + opened + "; 'yes' } catch { 'no' }",
  }[op];
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; [Console]::In.ReadToEnd().Trim() -split '\\s+' | ForEach-Object { " + one + " }";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input: secrets.join("\n"), encoding: "utf8", windowsHide: true, timeout: 120_000 });
  const out = String(r.stdout ?? "").trim().split(/\s+/);
  // what PowerShell says about a failure is not repeated beyond its first line, and never what came out
  if (r.status !== 0 || out.length !== secrets.length) throw new Error("Windows data protection failed: " + (String(r.stderr || r.error?.message || "").trim().split("\n")[0] || "it did not answer"));
  return out;
}

/** Whether `pk` is the key of `address`. */
const opens = (pk: string | undefined, address: string): boolean => isKey(pk) && privateKeyToAccount(pk).address.toLowerCase() === address.toLowerCase();

/** Whether this process can sign for `address`: PRIVATE_KEY in the environment (cloud), or its stored key (Windows). */
export function canSignFor(address: string | undefined): boolean {
  if (!address || !isAddress(address, { strict: false })) return false;
  return opens(process.env.PRIVATE_KEY?.trim(), address) || existsSync(keyFile(getAddress(address)));
}

/** The wallets whose keys are stored on this PC, whichever folder made them. */
export function storedWallets(): Address[] {
  const names = existsSync(keyHome()) ? readdirSync(keyHome()).filter((f) => f.endsWith(".key")).map((f) => f.slice(0, -".key".length)) : [];
  return names.filter((a) => isAddress(a, { strict: false })).map((a) => getAddress(a));
}

let shut: Set<string> | undefined;
/**
 * Whether Windows opens the stored key of `address` here. It does not when the key folder was copied from another PC, or when
 * somebody reset the password of this Windows account. Ask before a person sends money there, and before an AI works for hours for a
 * trade that nobody can sign. All stored keys are tried at once, and none of them leaves PowerShell.
 */
export function keyOpens(address: string): boolean {
  if (opens(process.env.PRIVATE_KEY?.trim(), address)) return true; // this one is not in a file
  shut ??= new Set(notOpening());
  return !shut.has(address.toLowerCase());
}
function notOpening(): string[] {
  if (process.platform !== "win32" || !existsSync(keyHome())) return [];
  const files = readdirSync(keyHome()).filter((f) => f.endsWith(".key"));
  if (!files.length) return [];
  try {
    const said = dpapi("try", files.map((f) => readFileSync(path.join(keyHome(), f), "utf8").replace(/\s/g, "") || "-"));
    return files.filter((_, i) => said[i] === "no").map((f) => f.slice(0, -".key".length).toLowerCase());
  } catch {
    return []; // not known: whoever needs the key finds out
  }
}

// decrypted once per process: each decryption starts PowerShell, a few seconds on a laptop
const decrypted = new Map<string, Hex>();

/** The key for the bot wallet (LIQUIDITY_WALLET unless given). Throws with a plain explanation when there is none. */
export function loadBotKey(address?: string): Hex {
  const env = process.env.PRIVATE_KEY?.trim();
  const wallet = (address ?? process.env.LIQUIDITY_WALLET)?.trim();
  // a program inherits the environment of whoever started it, and the key in it may be of another agent's wallet, or of another project's
  const other = isKey(env) && !!wallet && !opens(env, wallet);
  if (isKey(env) && !other) {
    const agent = process.env.SEER_AGENT;
    if (!wallet && agent) throw new Error("This agent has no wallet of its own, so the key in PRIVATE_KEY is not used. Name its wallet in agents/" + agent + "/agent.json.");
    return env;
  }
  const known = wallet ? decrypted.get(wallet.toLowerCase()) : undefined;
  if (known) return known;
  if (!wallet || !isAddress(wallet, { strict: false })) {
    throw new Error("It is not known whose wallet this is for. Say which agent: --agent opus (or fable, astra, sol). `npm start` makes a wallet for each that has none. (Without agents it is LIQUIDITY_WALLET in .env, or the one of PRIVATE_KEY.)");
  }
  const file = keyFile(getAddress(wallet));
  if (!existsSync(file)) {
    if (other) throw new Error("The key in PRIVATE_KEY is not the key of the bot wallet " + wallet.slice(0, 42) + ", so it is not used. Take PRIVATE_KEY out, or set the wallet it belongs to.");
    throw new Error("No key for the bot wallet " + getAddress(wallet) + " on this machine (" + file + "), so nothing can be sent from it. If the wallet was made on another computer, its key is there.");
  }
  let pk: string;
  try {
    [pk] = dpapi("unprotect", [readFileSync(file, "utf8").trim()]);
  } catch (e) {
    throw new Error("The key in " + file + " could not be opened. Only the Windows account that made it can do that, on the same PC, and no longer after somebody reset its password. (" + (e as Error).message + ")");
  }
  if (!isKey(pk)) throw new Error("The key in " + file + " could not be read. It can only be read by the Windows user who made it.");
  if (privateKeyToAccount(pk).address.toLowerCase() !== getAddress(wallet).toLowerCase()) throw new Error("The key in " + file + " does not belong to " + getAddress(wallet) + ".");
  decrypted.set(wallet.toLowerCase(), pk);
  return pk;
}

/** Makes brand-new bot wallets and stores their keys (Windows). Nothing is printed and nothing goes into .env here. */
export function newBotKeys(count: number): Array<{ address: Address; file: string }> {
  return saveBotKeys(Array.from({ length: count }, () => generatePrivateKey()));
}

/** Stores keys for budget mode (Windows), reads them back to be sure, and returns their addresses and files. Never overwrites. */
export function saveBotKeys(keys: readonly Hex[]): Array<{ address: Address; file: string }> {
  if (!keys.every(isKey)) throw new Error("not a private key");
  if (!keys.length) return [];
  mkdirSync(keyHome(), { recursive: true });
  const made = keys.map((pk) => privateKeyToAccount(pk).address).map((address) => ({ address, file: keyFile(address) }));
  const there = made.find((m) => existsSync(m.file));
  if (there) throw new Error(there.file + " already exists; refusing to overwrite a wallet key.");
  const closed = dpapi("protect", keys);
  // on the disk before anybody sees the address: a power cut must not take the key of a wallet that money is on its way to
  made.forEach((m, i) => writeFileSync(m.file, closed[i], { flag: "wx", flush: true }));
  const back = dpapi("unprotect", made.map((m) => readFileSync(m.file, "utf8")));
  const bad = made.find((_, i) => back[i] !== keys[i]);
  if (bad) throw new Error("The key was stored but could not be read back. Do not fund " + bad.address + ".");
  return made;
}
