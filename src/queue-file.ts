/**
 * The two files of an agent's queue: pending.jsonl, what waits to be sent, and executed.jsonl, what became of the rest. One
 * JSON object per line.
 *
 * A pass's model queues trades while an executor may be sending, a cycle files leftovers away and a person declines some, all
 * at once. So a file is only changed under a lock that everybody takes, and what is written back is always made from what is
 * in the file at that moment.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { addLines, openable, replaceFile, withLock } from "./lock.js";
import { recordsOf } from "./paths.js";
import type { Step } from "./steps.js";

export interface Item {
  id: string;
  createdAt: string;
  /** the agent that decided it; none in a folder that is one bot */
  agent?: string;
  model?: string;
  wallet?: string;
  chain: number;
  /**
   * "trade" (the default) runs `npm run trade`; "unwind" runs `npm run unwind` to exit the market's position; "redeem" is
   * never queued, only filed: the executor's sweep cashing in a resolved market
   */
  kind?: "trade" | "unwind" | "redeem";
  market: string;
  outcome: number;
  route: "direct" | "split" | "fade" | "buy" | "sell";
  size: string;
  /**
   * What the agent thinks of the market and how much may be risked on it: the options of `plan` for that, word by word (reasons.ts).
   * By them `trade` judges at the prices of then whether it is still worth it, so without them nothing is sent that nobody looks at.
   */
  reasons?: string[];
  /** the new money it takes out of the wallet, in dollars, as it was counted against MAX_TRADE when it was queued */
  usd?: number;
  /** The market at the top of its path. Trades below the same one can live from the complete sets that the first of them makes. */
  root?: string;
  /**
   * What it leaves for the next trades of the same plan, see Behind in one-trade.ts, with the amounts in base units: so none of them is counted
   * as if it had to buy what this one leaves. Only for looking ahead; whoever sends looks into the wallet and at the pools.
   */
  leaves?: { alone: Array<{ token: string; amount: string }>; sales: Array<{ token: string; amount: string }>; asks: Array<{ token: string; quote: string; price: number }> };
  /** a futarchy proposal: route buy|sell, --size in its money (buy) or asset (sell), prices are money per asset */
  futarchy?: boolean;
  allowAdd: boolean;
  /** unwind only: at most so many tokens of each outcome go this time */
  sets?: string;
  note?: string;
  /** What it does, as `trade` says it (Buy "Yes" (outcome 0)), for the page of a run on GitHub. The gate writes it (queue-import.ts), and nothing goes by it. */
  title?: string;
  /** the price of every outcome when it was queued, in the pools that it is about (null where nothing says one) */
  prices?: (number | null)[];
  pricedAt?: string;
  /**
   * The folder (under PASSES) of the pass that queued it, from the PASS_DIR that pass.ts gives its model; absent for a trade
   * queued from chat. No run of `execute` sends it before that pass has written its report (its decision), and when a cycle
   * gives up, cycle.ts files its passes' items stale by this and leaves a trade the human asked for to the human's click.
   */
  pass?: string;
  /**
   * When its trade was started. One that still waits after that was cut off in the middle, because the PC went off or somebody
   * closed the window: it may have been sent, so nobody sends it again (see unsent()).
   */
  startedAt?: string;
}

/** Something that the wallet holds: how it is called in the middle of a sentence, and how much of it, as a decimal number. */
export interface Holding {
  token: string;
  name: string;
  amount: string;
  decimals: number;
}

export interface Executed extends Item {
  executedAt: string;
  /**
   * What became of it, as the chain has it (unfinished.ts):
   *  - done: all of it went through.
   *  - partial: a part of it went through and the rest did not, or not yet. What the wallet holds because of it is in `left`.
   *  - failed: it was tried, nothing of it went through, and nothing of it still can. A permission may have been given.
   *  - declined: a person said no to it, and nothing of it went through.
   *  - unverified: it may have been sent, and nobody can say yet whether it goes through.
   *  - stale, repriced: it was never started. dry-run: only tried out.
   */
  status: "done" | "partial" | "failed" | "stale" | "dry-run" | "unverified" | "repriced" | "declined";
  exitCode?: number;
  log?: string;
  reason?: string;
  /** done, and nothing had to be sent for it: there was nothing left of the position that was to end */
  idle?: true;
  /** of one that did not simply get done: what was sent of it, without the permissions, and everything that may still happen */
  steps?: Array<Pick<Step, "label" | "hashes" | "is"> & Partial<Step>>;
  /** what was planned and has not happened, by the names of the steps */
  rest?: string[];
  /** why it stopped, where the steps alone do not tell */
  stopped?: string;
  /** partial: what the wallet holds because of the part that went through. Of the end of a position: all that is left of it. Missing when that could not be read */
  left?: Holding[];
  /** the question of its market */
  about?: string;
  /** its lines in the record of what is spent (limits.ts), for as long as it may still turn out that nothing was */
  spends?: string[];
  /** This line was written when the chain was asked once more. It takes the place of the one before it with the same id. */
  askedAt?: string;
}

/** So far may a price have gone since a trade was decided: in points, and in a proposal as a part of the old price. See otherPrices() in queued.ts. */
export const SAME_PRICE = 0.02;

/** The lock of whoever sends the trades of a wallet is a leftover when it is older than this: no run takes that long. */
export const SENDING_MS = 3 * 3600_000;

/** So many hours a trade waits for a person's yes (`npm run approve`). After that it was decided at the prices of another time. */
export const YES_HOURS = 12;

/** What to write down for an item that leaves the queue without being sent now. Of one whose trade was cut off, nobody can say that it was not. */
export function unsent(item: Item, status: "stale" | "repriced" | "declined", reason: string): Executed {
  const executedAt = new Date().toISOString();
  if (!item.startedAt) return { ...item, executedAt, status, reason };
  return { ...item, executedAt, status: "unverified", reason: "its trade was started at " + item.startedAt + " and cut off in the middle, so it may have been sent. It is not sent again: the wallet shows whether it went through" };
}

/** The files of an agent's queue; without an id those of the folder as one bot. `AGENT` for the agent this program runs as. */
export function queueOf(agentId: string | undefined) {
  const dir = recordsOf(agentId).queue;
  const pendingFile = path.join(dir, "pending.jsonl");
  const executedFile = path.join(dir, "executed.jsonl");
  const read = <T>(file: string): T[] =>
    openable(file, () =>
      existsSync(file)
        ? readFileSync(file, "utf8")
            .split(/\r?\n/)
            .flatMap((line) => {
              try {
                const one: unknown = line.trim() ? JSON.parse(line) : undefined;
                return one && typeof one === "object" && !Array.isArray(one) ? [one as T] : [];
              } catch {
                return []; // cut short by a crash: whatever it was to say was never complete
              }
            })
        : [],
    );
  const lines = (items: readonly unknown[]) => items.map((i) => JSON.stringify(i) + "\n").join("");
  const whileHeld = <T>(change: () => T): T => {
    mkdirSync(dir, { recursive: true });
    return withLock(pendingFile, change);
  };
  return {
    pendingFile,
    executedFile,
    pending: () => read<Item>(pendingFile),
    /** Each with what the last look at the chain has found out about it. */
    executed(): Executed[] {
      const all: Executed[] = [];
      for (const e of read<Executed>(executedFile)) {
        const before = e.askedAt ? all.map((x) => x.id === e.id && (x.status === "partial" || x.status === "unverified")).lastIndexOf(true) : -1;
        if (before < 0) all.push(e);
        else all[before] = e;
      }
      return all;
    },
    add: (item: Item): void => whileHeld(() => addLines(pendingFile, [item])),
    /** From now on what waits here, and `goes` lets go, waits in the queue of this agent. A crash in the middle leaves a trade in both: the next try knows it there by its id. */
    handOver(to: string, goes: (item: Item) => boolean): void {
      if (!read<Item>(pendingFile).length) return;
      whileHeld(() => {
        const its = queueOf(to), there = new Set([...its.pending(), ...its.executed()].map((x) => x.id)), stays: Item[] = [];
        for (const item of read<Item>(pendingFile)) {
          if (!goes(item)) stays.push(item);
          else if (!there.has(item.id)) its.add(item);
        }
        replaceFile(pendingFile, lines(stays));
      });
    },
    /** Writes down what became of something that never waited in the queue: a redemption. */
    file: (result: Executed): void => whileHeld(() => addLines(executedFile, [result])),
    /**
     * Notes on a waiting item, before anything of it is sent, that its trade starts now; or, `false`, that nothing of it was sent
     * after all. Returns it as it now stands in the queue: undefined when somebody has taken it out meanwhile, and then it is not sent.
     */
    start(id: string, starts = true): Item | undefined {
      const startedAt = starts ? new Date().toISOString() : undefined;
      return whileHeld(() => {
        const all = read<Item>(pendingFile).map((item) => (item.id === id ? { ...item, startedAt } : item));
        replaceFile(pendingFile, lines(all));
        return all.find((item) => item.id === id);
      });
    },
    /**
     * Takes items out of the queue and writes down what became of them. `outcome` gets each waiting item and returns what
     * became of it, or undefined for one that goes on waiting. Returns what was filed.
     */
    settle(outcome: (item: Item) => Executed | undefined): Executed[] {
      return whileHeld(() => {
        const filed: Executed[] = [];
        const keep = read<Item>(pendingFile).filter((item) => {
          const result = outcome(item);
          if (result) filed.push(result);
          return !result;
        });
        if (!filed.length) return [];
        // Out of the queue first, and in one step. A crash between the two then loses a line of the record; the other way
        // round it would leave a trade that was sent waiting to be sent again.
        replaceFile(pendingFile, lines(keep));
        addLines(executedFile, filed);
        return filed;
      });
    },
  };
}
