/** Loaded before `odds`: the two sites that it asks, with answers that are made up here. Nothing else can be reached. */
const market = (yes_sub_title: string, yes_bid_dollars: string, yes_ask_dollars: string, last_price_dollars: string) => ({ yes_sub_title, status: "active", yes_bid_dollars, yes_ask_dollars, last_price_dollars, volume_fp: "10.00" });
const answers: Array<[RegExp, unknown]> = [
  [/^https:\/\/gamma-api\.polymarket\.com\/public-search\?q=who%20wins&/, {
    events: [{ title: "Who wins?", slug: "who-wins", closed: false, volume: "30", endDate: "2027-04-01T00:00:00Z", markets: [
      { groupItemTitle: "A", outcomes: '["Yes", "No"]', outcomePrices: '["0.6", "0.4"]', volume: "30", closed: false, active: true },
      { groupItemTitle: "Other", outcomes: '["Yes", "No"]', outcomePrices: '["0.5", "0.5"]', volume: "0", closed: false, active: false },
    ] }],
  }],
  [/\/events\?status=open/, { cursor: "", events: [{ title: "Who wins?", event_ticker: "WINS-1", series_ticker: "WINS" }] }],
  [/\/markets\?event_ticker=WINS-1&/, {
    markets: [
      market("both sides", "0.3200", "0.3400", "0.9000"),
      market("nobody bids", "0.0000", "0.0200", "0.4400"),
      market("nobody bids, never traded", "0.0000", "0.0800", "0.0000"),
      market("nobody asks", "0.7100", "1.0000", "0.6000"),
      market("no orders", "0.0000", "1.0000", "0.3000"),
      market("no orders, never traded", "0.0000", "1.0000", "0.0000"),
    ],
  }],
]; // prettier-ignore
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input), found = answers.find(([of]) => of.test(url));
  if (!found) throw new Error("a test tried to reach " + url.slice(0, 80));
  return Response.json(found[1]);
};
