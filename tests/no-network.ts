/** Import this first: a test that reaches for the network fails at once instead of depending on it. */
globalThis.fetch = async (input) => {
  throw new Error("a test tried to reach " + String(input instanceof Request ? input.url : input).slice(0, 80));
};
