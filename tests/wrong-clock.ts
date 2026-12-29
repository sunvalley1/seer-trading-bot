/** Loaded before a program: the clock of its PC is CLOCK_AHEAD seconds ahead of the right time, or behind when that is below zero. */
const now = Date.now.bind(Date), Real = Date;
const wrong = () => now() + Number(process.env.CLOCK_AHEAD ?? 0) * 1000;
globalThis.Date = new Proxy(Real, {
  construct: (T, args: []) => (args.length ? new T(...args) : new T(wrong())),
  get: (T, k) => (k === "now" ? wrong : (T as unknown as Record<PropertyKey, unknown>)[k]),
});
