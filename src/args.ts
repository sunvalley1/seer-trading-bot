import { parseChainId, type ChainId } from "./config.js";

/** Tiny argv parser: `--key value`, `--key=value`, `--flag`, and positional args. */
export interface Args {
  _: string[];
  [key: string]: string | boolean | string[] | undefined;
}

export function parseArgs(argv: string[]): Args & { chain?: string; rpc?: string } {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 2) {
        out[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out as Args & { chain?: string; rpc?: string };
}

/**
 * An option that is a share, such as 0.05 for 5%. What cannot be read as one ("5%", "0,05", nothing after the name) ends the
 * command. As a number it would be none, nothing is more than that, and so a cap would be gone without a word.
 */
export function shareArg(args: Args, name: string, otherwise: number, most = 1): number {
  const given = args[name];
  if (given === undefined) return otherwise;
  const x = typeof given === "string" && given.trim() ? Number(given) : NaN;
  if (x >= 0 && x <= most) return x;
  console.error("--" + name + " must be a number from 0 to " + most + ": for 5% write 0.05. Nothing was sent.");
  process.exit(2);
}

/** The wallet that a command is about, as it was typed or as the settings have it. It may not even be an address: whoever asks for it has to look. */
export const walletArg = (args: Args): string | undefined => [args.account, args["expect-account"], process.env.LIQUIDITY_WALLET?.trim()].find((x): x is string => typeof x === "string" && !!x);

/** The chain that --chain names, or else the one of the settings. Where there is none like that, the command ends with a sentence. */
export function chainArg(args: Args): ChainId {
  try {
    return parseChainId(args.chain as string | undefined);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}

/** What somebody looks for in the names of markets: an expression, or these very letters where it is none, like "what (is". */
export function wordsArg(text: string): RegExp {
  try {
    return new RegExp(text, "i");
  } catch {
    return new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "i");
  }
}
