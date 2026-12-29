/**
 * The tests in a fraction of the time, for whoever runs them often (Node 22.15 or later):
 *
 *   node --import ./tests/fast.mjs --test tests/*.test.ts
 *
 * `npm test` runs the same tests with tsx itself. See quick.mjs for what is different.
 */
import { viemFrom } from "./quick.mjs";

process.setSourceMapsEnabled(true);
const { packages } = await import("./code-copy.ts");
viemFrom(packages());
