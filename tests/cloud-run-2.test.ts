/** The second part of the cases in cloud-run.test.ts (see parts.ts). */
process.env.PART = "2";
await import("./cloud-run.test.js");
export {};
