/**
 * A wallet on a test chain of its own (tests/live/chain), for tests that follow one position through several commands: what it holds,
 * what its bot says and does, and a protocol of both. SHOW=1 prints everything the commands say.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { formatUnits, isAddress, isAddressEqual, type Address, type Hex } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { FACTORIES } from "../../src/origin.js";
import type { Person } from "./chain/person.js";
import { startTestNet, type TestNet } from "./chain/server.js";

export const near = (a: number, b: number, what: string, within = 0.001) => assert.ok(Math.abs(a - b) <= within * Math.max(Math.abs(a), Math.abs(b)) + 1e-9, what + ": " + a + " is not " + b);
/** a command line as its arguments */
export const words = (line: string) => (line.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replaceAll('"', ""));
export const say = (x: number) => String(Number(x.toPrecision(6)));

interface Spent {
  id?: string;
  chain: ChainId;
  usd: number;
  undoes?: string;
  stands?: string;
  /** what the network took for this transaction, and `coin` in the coin of its chain */
  fee?: Hex;
  coin?: number;
}
/** What a bot has written down as spent: the trades that still count, and the lines of the network's fees. `folder`: that of the bot, or of one of its agents. */
export function spending(folder: string): { trades: Spent[]; fees: Spent[]; dollars: number } {
  const file = path.join(folder, ".queue", "spend.jsonl"), all = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Spent) : [];
  const undone = new Set(all.flatMap((l) => l.undoes ?? [])), trades = all.filter((l) => !l.fee && !l.undoes && !l.stands && !undone.has(l.id!));
  return { trades, fees: all.filter((l) => l.fee), dollars: trades.reduce((a, l) => a + l.usd, 0) };
}

export class Scene {
  constructor(
    readonly net: TestNet,
    readonly bot: Awaited<ReturnType<TestNet["bot"]>>,
    readonly chain: ChainId,
    readonly t: TestContext,
    /** what the person at the wallet does, in approve mode */
    readonly person: Person = {},
  ) {}
  async has(token: Address): Promise<number> {
    const h = (await this.net.holdings(this.chain, this.bot.address)).find((x) => isAddressEqual(x.token, token));
    return h ? Number(formatUnits(h.amount, h.decimals)) : 0;
  }
  /** of the money of this chain that the markets are made from */
  cash = () => this.has(SEER_ADDRESSES[this.chain].Collateral);
  /** the bot's own list */
  list(markets: Array<{ ref: string; chain: ChainId; address: Address } & Record<string, unknown>>): void {
    writeFileSync(path.join(this.bot.folder, "markets.json"), JSON.stringify({ markets: markets.map((m) => ({ kind: "market", site: "app", name: "", active: true, addedAt: "", ...m })) }));
  }
  /** Runs a command. `status`: what it has to end with, one or several. */
  async run(name: string, args: string[], status: number | number[] = 0, more: Person = {}): Promise<{ out: string; status: number | null }> {
    const r = await this.bot.run(name, args, { minutes: 25, ...this.person, ...more });
    if (process.env.SHOW) console.log("\n$ npm run " + name + " -- " + args.join(" ") + "   (exit " + r.status + ", " + r.seconds.toFixed(0) + " s)\n" + r.out);
    assert.ok([status].flat().includes(r.status!), name + " " + args.join(" ") + " ended with " + r.status + "\n" + r.out);
    assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m, "no stack trace");
    return r;
  }
  /** One line of the protocol. It starts with a mark, so that it can be found among everything else. */
  note = (text: string) => console.log("@ " + text);
}

/**
 * On an older block some contracts that the bot asks are not there yet. A factory from later has made no market until then, so an
 * empty list stands in for it. The others only tell what is on the chain (MarketView): they get the code that they have today.
 */
async function standIns(net: TestNet, chain: ChainId): Promise<void> {
  const c = await net.chain(chain), missing = async (a: Address) => (await c.handle("eth_getCode", [a, "latest"])) === "0x";
  for (const { address } of FACTORIES[chain]) if (await missing(address)) await c.put({ [address]: { code: "0x6020600052600060205260406000f3" } });
  for (const a of Object.values(SEER_ADDRESSES[chain]).filter((x): x is Address => typeof x === "string" && isAddress(x)))
    if (await missing(a)) await c.put({ [a]: { code: (await getPublicClient(chain).getCode({ address: a })) as Hex } });
}

/** One test on a chain of its own. `at`: an older block to go on from, for a market that was open then. */
export function scene(name: string, chain: ChainId, work: (s: Scene) => Promise<void>, o: { cash?: string; gas?: string; gwei?: string; env?: Record<string, string>; person?: Person; at?: bigint } = {}): void {
  test(name, { timeout: 90 * 60_000 }, async (t) => {
    const net = await startTestNet(o.at ? { at: { [chain]: o.at } } : {});
    try {
      if (o.at) await standIns(net, chain);
      const bot = await net.bot({ chain, cash: o.cash ?? "200", gas: o.gas ?? "1", env: { MAX_TRADE: "50", MAX_DAILY: "1000", BANKROLL_MAX: "250", ...o.env } });
      if (o.gwei) await net.gasPrice(chain, o.gwei);
      await work(new Scene(net, bot, chain, t, o.person));
    } finally {
      await net.stop();
    }
  });
}
