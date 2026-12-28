/**
 * The layer of connections: what moves what, from world events through currencies and commodities to indices, Indian
 * sectors and stocks. These are the usual links, written down by hand. None has been tested on prices (the one test run,
 * US to India, is noted on its link), they change with time, and the page says so.
 */
export type Kind = "event" | "money" | "market" | "sector";
export type Node = {
  id: string;
  /** Read as "<name> goes up", so every link's direction has one meaning. */
  name: string;
  kind: Kind;
  /** Headline words that start a chain here. A node with none is only ever reached. */
  match?: RegExp;
  stocks?: string;
};

export const NODES: Node[] = [
  // events
  { id: "war", name: "War and conflict", kind: "event",
    match: /\b(iran|israel|gaza|russia|ukraine|china|taiwan|pakistan|north korea|middle east|red sea|houthis?)\b.*\b(war|strikes?|attacks?|missiles?|ceasefire|military|troops|invasion)\b|\b(war|strikes?|attacks?|missiles?|ceasefire|military|troops|invasion)\b.*\b(iran|israel|gaza|russia|ukraine|china|taiwan|pakistan|north korea|middle east|red sea|houthis?)\b/i },
  { id: "curbs", name: "US trade curbs (tariffs, visas, sanctions)", kind: "event", match: /\b(tariffs?|trade (deal|war|talks|pact)|sanctions|export controls?|h-?1b|offshoring|outsourcing)\b/i },
  { id: "usrates", name: "Expected US interest rates", kind: "event",
    match: /\b(federal reserve|fomc|jerome powell|fed chair|warsh|nonfarm|payrolls|the fed)\b|\bfed (rates?|cuts?|hikes?|holds?|officials?|minutes|meeting|policy|decision)\b|\bus (inflation|cpi|ppi|jobs|gdp|economy|retail sales)\b/i },
  { id: "europe", name: "Expected Europe interest rates", kind: "event", match: /\b(ecb|european central bank|bank of england)\b/i },
  { id: "japan", name: "Japan rates and the yen", kind: "event", match: /\b(bank of japan|boj|yen carry|carry trade)\b|\byen (jumps|surges|soars|strengthens)\b/i },
  { id: "china", name: "China demand", kind: "event", match: /\bchina\b.*\b(stimulus|property|demand|factory|pmi|gdp|exports|economy|pboc)\b|\bpboc\b/i },
  { id: "rbi", name: "Easier money from the RBI", kind: "event", match: /\b(rbi|reserve bank of india|repo rate)\b/i },
  { id: "monsoon", name: "Monsoon and farm incomes", kind: "event", match: /\b(monsoon|kharif|rabi (crop|sowing)|rural demand)\b/i },
  { id: "growth", name: "India growth", kind: "event", match: /\b(gst)\b|\bindia'?s? (gdp|economy|growth|factory|exports|pmi)\b/i },
  { id: "capex", name: "Government building and defence spending", kind: "event", match: /\b(union budget|capex|capital expenditure|defence (order|contract|deal)s?|infrastructure spending)\b/i },
  { id: "itspend", name: "US spending on tech services", kind: "event", match: /\b(accenture|cognizant|capgemini|gartner)\b|\b(it|tech) spending\b/i },
  { id: "usbanks", name: "US bank profits", kind: "event", match: /\b(jpmorgan|jp morgan|citigroup|bank of america|wells fargo|goldman sachs|morgan stanley)\b.*\b(earnings|results|profit|quarter)\b/i },
  { id: "usdrug", name: "Tougher US drug rules and prices", kind: "event", match: /\b(fda|drug prices?|drug pricing|generic drugs?|pharma tariffs?)\b/i },
  { id: "luxury", name: "Luxury car demand (Jaguar Land Rover)", kind: "event", match: /\b(land rover|jlr)\b/i },
  // money, commodities, crypto
  { id: "crude", name: "Crude oil", kind: "money", match: /\b(crude oil|crude (prices?|futures|falls|rises|jumps|slips|surges|drops)|brent (crude|oil|rises|falls|jumps|slips|settles|futures|tops|drops|surges)|opec|wti|hormuz)\b|\boil (prices?|supply|output|production|futures)\b/i },
  { id: "gas", name: "Natural gas", kind: "money", match: /\b(natural gas|lng)\b/i },
  { id: "gold", name: "Gold", kind: "money", match: /\b(bullion|spot gold|gold (price|prices|futures|rate|rises|falls|jumps|slips|hits|surges|drops))\b/i },
  { id: "metals", name: "Metal prices", kind: "money", match: /\b(steel|alumini?um|copper|iron ore|zinc) (price|prices|futures|output|demand|supply|market|tariffs?)\b/i },
  { id: "dollar", name: "US dollar", kind: "money", match: /\b(dollar index|dxy|us dollar|greenback)\b/i },
  { id: "yields", name: "US bond yields", kind: "money", match: /\b(treasury yields?|us bond yields?|10-year yield)\b/i },
  { id: "weakrupee", name: "Rupee weakness", kind: "money", match: /\b(rupee|forex reserves)\b/i },
  { id: "inflation", name: "India inflation", kind: "money", match: /\bindia'?s? (inflation|cpi|wpi)\b|\b(retail|wholesale) inflation\b/i },
  { id: "crypto", name: "Crypto (Bitcoin, Ether)", kind: "money", match: /\b(bitcoin|ethereum|crypto\w*|stablecoins?)\b/i },
  // index markets
  { id: "us", name: "US shares", kind: "market", match: /\b(wall street(?! journal)|s&p 500|dow jones|us stocks|us stock markets?)\b/i },
  { id: "ustech", name: "US tech shares", kind: "market", match: /\b(nasdaq|nvidia|tsmc|chipmakers?|semiconductors?|ai stocks)\b|\b(apple|microsoft|alphabet|google|amazon|meta)('s)? (shares|stock|earnings|results|revenue)\b/i },
  { id: "asia", name: "Asian shares", kind: "market", match: /\b(nikkei (225|index|rises|falls|closes|ends|hits)|hang seng|kospi|asian (markets|shares|stocks))\b/i },
  { id: "fii", name: "Foreign buying of India", kind: "market", match: /\b(fiis?|fpis?|foreign (portfolio )?investors)\b/i },
  { id: "nifty", name: "Nifty", kind: "market", match: /\b(sensex|gift nifty|nifty ?(50|bank|it|index|futures|today)|indian (stock )?(markets|shares|stocks))\b/i },
  { id: "banknifty", name: "Bank Nifty", kind: "market", match: /\bbank nifty\b/i },
  // Indian sectors
  { id: "it", name: "IT services", kind: "sector", stocks: "TCS, Infosys, HCLTech, Wipro, Tech Mahindra", match: /\b(infosys|tcs|tata consultancy|wipro|hcltech|hcl tech|tech mahindra|ltimindtree)\b/i },
  { id: "banks", name: "Banks", kind: "sector", stocks: "HDFC Bank, ICICI Bank, SBI, Axis, Kotak", match: /\b(hdfc bank|icici bank|state bank of india|axis bank|kotak)\b/i },
  { id: "nbfc", name: "Lenders (NBFC)", kind: "sector", stocks: "Bajaj Finance, Shriram, Cholamandalam" },
  { id: "omc", name: "Fuel retailers", kind: "sector", stocks: "IOC, BPCL, HPCL", match: /\b(indian oil|bpcl|hpcl|bharat petroleum|hindustan petroleum)\b/i },
  { id: "upstream", name: "Oil and gas producers", kind: "sector", stocks: "ONGC, Oil India", match: /\b(ongc|oil india)\b/i },
  { id: "citygas", name: "City gas", kind: "sector", stocks: "IGL, MGL, Gujarat Gas" },
  { id: "fertiliser", name: "Fertiliser makers", kind: "sector", stocks: "Chambal, Coromandel, GNFC" },
  { id: "paints", name: "Paints and tyres", kind: "sector", stocks: "Asian Paints, Berger, Apollo Tyres, MRF" },
  { id: "airlines", name: "Airlines", kind: "sector", stocks: "IndiGo", match: /\bIndiGo\b|\bair india\b|\bInterGlobe\b/ },
  { id: "auto", name: "Car and two wheeler makers", kind: "sector", stocks: "Maruti, M&M, Hero, Bajaj Auto, TVS", match: /\b(maruti suzuki|mahindra & mahindra|hero motocorp|bajaj auto|auto sales)\b/i },
  { id: "tatapv", name: "Tata Motors Passenger", kind: "sector", stocks: "owns Jaguar Land Rover", match: /\btata motors\b/i },
  { id: "metalco", name: "Metal makers", kind: "sector", stocks: "Tata Steel, JSW Steel, Hindalco, Vedanta, Hindustan Zinc", match: /\b(tata steel|jsw steel|hindalco|vedanta (ltd|limited|resources|shares|aluminium|demerger)|hindustan zinc)\b/i },
  { id: "pharma", name: "Drug makers", kind: "sector", stocks: "Sun Pharma, Dr Reddy's, Cipla, Lupin, Aurobindo", match: /\b(sun pharma|dr\.? reddy'?s|cipla|lupin (ltd|limited|pharma|shares)|aurobindo pharma)\b/i },
  { id: "fmcg", name: "Consumer goods", kind: "sector", stocks: "HUL, ITC, Britannia, Dabur" },
  { id: "realty", name: "Property", kind: "sector", stocks: "DLF, Godrej Properties, Oberoi" },
  { id: "cement", name: "Cement and builders", kind: "sector", stocks: "UltraTech, Ambuja, Larsen & Toubro" },
  { id: "defence", name: "Defence", kind: "sector", stocks: "HAL, Bharat Electronics, Mazagon Dock", match: /\b(hindustan aeronautics|bharat electronics|mazagon dock)\b|\bHAL (shares|order|stock)\b/ },
  { id: "goldloan", name: "Gold lenders", kind: "sector", stocks: "Muthoot Finance, Manappuram" },
  { id: "jewellery", name: "Jewellers", kind: "sector", stocks: "Titan, Kalyan" },
  { id: "exporters", name: "Goods exporters", kind: "sector", stocks: "textiles, auto parts, gems" },
];

/** [from, to, +1 same direction or -1 opposite, why, "loose" when it often breaks] */
export type Link = [string, string, 1 | -1, string, "loose"?];

export const LINKS: Link[] = [
  ["war", "crude", 1, "supply is put in doubt"], ["war", "gold", 1, "money moves to safety"], ["war", "us", -1, "money leaves risk", "loose"],
  ["war", "nifty", -1, "money leaves risk", "loose"], ["war", "defence", 1, "order hopes", "loose"],
  ["curbs", "us", -1, "costs and uncertainty"], ["curbs", "exporters", -1, "the US is a large buyer"], ["curbs", "it", -1, "visa and outsourcing curbs", "loose"],
  ["curbs", "gold", 1, "money moves to safety", "loose"], ["curbs", "nifty", -1, "risk off", "loose"],
  ["usrates", "yields", 1, "bonds reprice first"], ["usrates", "dollar", 1, "higher returns pull money into dollars"],
  ["europe", "dollar", -1, "money moves to the euro or pound", "loose"],
  ["japan", "us", -1, "money borrowed in yen is paid back", "loose"], ["japan", "asia", -1, "a strong yen hits Japan's exporters"], ["japan", "crypto", -1, "borrowed money is pulled", "loose"],
  ["china", "metals", 1, "China buys much of the world's metal"], ["china", "crude", 1, "China is a top oil buyer", "loose"], ["china", "fii", -1, "funds shift from India to China", "loose"],
  ["yields", "us", -1, "future profits are worth less", "loose"], ["yields", "gold", -1, "gold pays no interest", "loose"],
  ["yields", "fii", -1, "safe US returns compete with India"], ["yields", "crypto", -1, "less spare money", "loose"],
  ["dollar", "gold", -1, "gold is priced in dollars", "loose"], ["dollar", "metals", -1, "metals are priced in dollars", "loose"],
  ["dollar", "crude", -1, "oil is priced in dollars", "loose"], ["dollar", "weakrupee", 1, "a strong dollar lifts it against the rupee"], ["dollar", "fii", -1, "money flows home to the US", "loose"],
  ["crude", "weakrupee", 1, "India pays more dollars for imports"], ["crude", "inflation", 1, "fuel and transport cost more"],
  ["crude", "omc", -1, "buy crude dear, pump prices move slowly"], ["crude", "upstream", 1, "they sell it"], ["crude", "paints", -1, "oil is a raw material"],
  ["crude", "airlines", -1, "fuel is the largest cost"], ["crude", "nifty", -1, "a bigger import bill", "loose"],
  ["gas", "citygas", -1, "dearer supply"], ["gas", "fertiliser", -1, "gas is the raw material", "loose"],
  ["gold", "goldloan", 1, "the gold pledged is worth more"], ["gold", "jewellery", -1, "buyers hold back", "loose"],
  ["metals", "metalco", 1, "they sell it"], ["metals", "auto", -1, "dearer inputs", "loose"], ["metals", "cement", -1, "building costs rise", "loose"],
  ["weakrupee", "it", 1, "they earn dollars"], ["weakrupee", "pharma", 1, "they earn dollars", "loose"], ["weakrupee", "omc", -1, "crude is paid in dollars"],
  ["weakrupee", "inflation", 1, "imports cost more"], ["weakrupee", "fii", -1, "rupee losses cut their return", "loose"],
  ["us", "asia", 1, "Asia opens after Wall Street"],
  ["us", "nifty", 1, "tested: the opening gap follows; nothing to trade after 09:16"],
  ["ustech", "us", 1, "they are a large part of it"], ["ustech", "it", 1, "mood more than order books", "loose"], ["ustech", "crypto", 1, "both ride risk appetite", "loose"],
  ["asia", "nifty", 1, "regional mood", "loose"],
  ["itspend", "it", 1, "US clients are their largest market"], ["usbanks", "it", 1, "banks are the biggest buyers of tech work", "loose"],
  ["usdrug", "pharma", -1, "the US is a main market"], ["luxury", "tatapv", 1, "most of its sales are Jaguar Land Rover"],
  ["inflation", "rbi", -1, "high inflation keeps rates up"], ["rbi", "banks", 1, "more lending, but thinner margins", "loose"],
  ["rbi", "nbfc", 1, "they borrow cheaper"], ["rbi", "auto", 1, "cheaper loans"], ["rbi", "realty", 1, "cheaper home loans"],
  ["monsoon", "fmcg", 1, "rural buying"], ["monsoon", "auto", 1, "tractors and two wheelers"], ["monsoon", "inflation", -1, "cheaper food"],
  ["growth", "banks", 1, "more borrowing"], ["growth", "cement", 1, "more building"], ["growth", "nifty", 1, "profits", "loose"],
  ["capex", "cement", 1, "orders"], ["capex", "defence", 1, "orders"], ["capex", "metalco", 1, "demand", "loose"],
  ["fii", "nifty", 1, "they own much of the largest companies"], ["fii", "banknifty", 1, "banks are their biggest holding"], ["fii", "weakrupee", -1, "they bring dollars in"],
  ["banks", "banknifty", 1, "they are the index"], ["banknifty", "nifty", 1, "a large weight"], ["it", "nifty", 1, "a large weight"],
];

export const STEPS = 3;
const byId = new Map(NODES.map((n) => [n.id, n]));
export const node = (id: string) => byId.get(id);

export type Effect = {
  id: string;
  /** +1 up, -1 down, 0 when two routes of the same length disagree. */
  way: 1 | -1 | 0;
  step: number;
  /** What it came through, and why. */
  via: string;
  why: string;
  /** Some link on the way often breaks. */
  loose: boolean;
};

/** What follows when `start` goes up (or down), shortest route first, to STEPS links away. */
export function chain(start: string, up: 1 | -1 = 1): Effect[] {
  const done = new Map<string, Effect>();
  let front: Effect[] = [{ id: start, way: up, step: 0, via: "", why: "", loose: false }];
  for (let step = 1; step <= STEPS && front.length; step++) {
    const next = new Map<string, Effect>();
    for (const at of front) {
      if (!at.way) continue;                      // a mixed result is not carried further
      for (const [from, to, sign, why, loose] of LINKS) {
        if (from !== at.id || to === start || done.has(to)) continue;
        const found: Effect = { id: to, way: (at.way * sign) as 1 | -1, step, via: at.id, why, loose: at.loose || !!loose };
        const other = next.get(to);
        if (!other) next.set(to, found);
        else if (other.way !== found.way) next.set(to, { ...other, way: 0, loose: true });
        else if (other.loose && !found.loose) next.set(to, found);
      }
    }
    for (const [id, e] of next) done.set(id, e);
    front = [...next.values()];
  }
  return [...done.values()];
}

/** Share tips and filings reports, which fill news searches and move nothing. */
const NOISE = /\b(shares (sold|bought|purchased|acquired)|stake (in|by)|short interest|price target|should you buy|stocks? to (buy|watch)|marketbeat|horoscope|gold medal|(power|electricity|water|mobile) tariffs?)\b|^tag:/i;

/** Every pattern in one, ignoring case: a headline it misses matches none of them. It saves trying each in turn. */
const ANY = new RegExp(NODES.flatMap((n) => (n.match ? [n.match.source] : [])).join("|"), "i");

/** Where a headline enters the map, by its words alone. */
export function nodesOf(title: string): string[] {
  return !ANY.test(title) || NOISE.test(title) ? [] : NODES.filter((n) => n.match?.test(title)).map((n) => n.id);
}
