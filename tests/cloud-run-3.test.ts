/** The third part of the cases in cloud-run.test.ts (see parts.ts). */
process.env.PART = "3";
await import("./cloud-run.test.js");
export {};
