/**
 * `npm run redeem -- <market> [--chain 10] [--expect-account 0x..] [--account 0x..] [--join | --no-join] [--dry-run | --yes]`
 *
 * Cashes in what the wallet holds of a market whose answer is there: each token pays its outcome's part of the result, which for
 * one winner is all or nothing. Only outcomes that pay are touched.
 *
 * A market that depends on another one pays in that one's tokens. So this goes on upwards, through every market above that is
 * settled, until it comes out in money. In one above that is still open, complete sets are put together again unless the wallet
 * holds something else that depends on it (--join: in any case, --no-join: never). What is left there waits for its answer.
 *
 * An answer can be final although nobody has told the market yet. Anybody may do that, and until it is done nothing pays, so this
 * does it. Everything is simulated together, in order, before anything is sent. The queue's executor runs this by itself for every
 * market that redeem-sweep.ts finds.
 */
import "./env.js";
import { getPublicClient } from "./clients.js";
import { conditionsOf } from "./describe.js";
import { cashIn, command, commandLine, results, signerFor, stateLines, Work } from "./exits.js";
import { ifFutarchy } from "./futarchy.js";
import { marketFromArgs } from "./market-ref.js";
import { asRecorded, judgeState } from "./market-state.js";
import { tokenInfo } from "./money.js";
import { readPath } from "./path.js";
import { readHoldings } from "./snapshot.js";

await command("redeem", async () => {
  const { args, ref, dryRun } = commandLine("usage: npm run redeem -- <market> [--chain 10] [--expect-account 0x..] [--account 0x..] [--join | --no-join] [--dry-run | --yes]");
  const found = await marketFromArgs(ref, args), { chainId } = found;
  await ifFutarchy(found, args, async (c, id, proposal) => (await import("./futarchy-exec.js")).futarchyRedeem(c, id, proposal, args));
  const client = getPublicClient(chainId, args.rpc as string | undefined), read = () => readPath(client, chainId, found.address);
  const path = await read();
  console.log("MARKET   " + path.levels[path.levels.length - 1].name);
  console.log("         " + found.link);
  conditionsOf(path).forEach((c, i) => console.log((i ? "         and only if " : "ONLY IF  ") + c));
  stateLines(judgeState(path, "nothing"), path).forEach((l, i) => console.log((i ? "" : "STATE").padEnd(9) + l));
  if (!asRecorded(path).path.levels.some((l) => l.payouts)) {
    console.log("");
    console.log("Nothing to redeem yet.");
    return;
  }

  const signer = await signerFor(chainId, args, false);
  try {
    const [money, wallet] = await Promise.all([tokenInfo(client, path.collateral), readHoldings(client, chainId, signer.address, path.levels.flatMap((l) => l.tokens), [path.collateral])]), work = new Work(client, chainId, signer, wallet);
    await cashIn({ work, path, read, args, money });
    if (work.sent) results(work, path, money, "redeemed");
    else console.log(work.idle(dryRun) ? "\nNothing to redeem: the wallet holds nothing here that pays now." : "\nDRY RUN  nothing was sent. With --yes it is.");
  } finally {
    signer.close();
  }
});
