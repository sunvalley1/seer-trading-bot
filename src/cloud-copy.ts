/**
 * cloud.json, in a copy of the bot that runs on GitHub and asks before it trades. The person answers on their own computer, in a
 * clone of that copy where nothing else is set up, and this file tells `npm run approve` there which wallet the trades are for.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { Address } from "viem";
import { walletAddress } from "./agent-wallets.js";
import { AGENTS } from "./agents.js";
import { isSetUp } from "./envfile.js";
import { replaceFile } from "./lock.js";
import { CLOUD_FILE } from "./paths.js";

export interface CloudCopy {
  /** the wallet the trades are for */
  wallet: Address;
  /** MAX_TRADE: one that costs more by now is not offered */
  maxTrade?: string;
}

/** Writes it; without an argument it goes, because the agents ask nobody. */
export function noteCloudCopy(c?: CloudCopy): void {
  if (c) replaceFile(CLOUD_FILE, JSON.stringify(c, null, 2) + "\n");
  else rmSync(CLOUD_FILE, { force: true });
}

/** Whether this folder is such a clone. One in which the bot was started has settings of its own, and they count. */
export const isCloudCopy = (): boolean => !isSetUp() && existsSync(CLOUD_FILE);

/** Takes over what the file says, for this program and those it starts. All agents count: one that rests by now can have left a trade behind. */
export function useCloudCopy(): void {
  let c: Partial<CloudCopy>;
  try {
    c = JSON.parse(readFileSync(CLOUD_FILE, "utf8")) as Partial<CloudCopy>;
    Object.assign(process.env, { BOT_MODE: "approve", LIQUIDITY_WALLET: walletAddress(String(c.wallet)), AGENTS: AGENTS.map((a) => a.id).join(",") });
  } catch {
    throw new Error("cloud.json in this folder is damaged. Get your copy again from GitHub: git checkout -- cloud.json");
  }
  if (c.maxTrade && !process.env.MAX_TRADE) process.env.MAX_TRADE = String(c.maxTrade);
}
/** The same for a command that only shows something: in such a clone the file says whose wallet it is, and a damaged one ends the command with a sentence. */
export function lookInClone(): void {
  try {
    if (isCloudCopy()) useCloudCopy();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}
