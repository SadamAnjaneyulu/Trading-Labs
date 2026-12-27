/**
 * How a piece of news can reach other markets. These are the usual business links, written down by hand. None has been
 * tested on prices, and the page says so. A headline is matched by its title words alone: nothing reads the story or
 * decides which way the thing moved.
 */
export type Theme = {
  id: string;
  name: string;
  match: RegExp;
  /** The thing that moves, so `helps` and `hurts` read as "when it goes up". */
  when: string;
  helps: string[];
  hurts: string[];
  why: string;
};

export const THEMES: Theme[] = [
  { id: "it", name: "Tech services demand",
    match: /\b(accenture|cognizant|capgemini|gartner|infosys|tcs|tata consultancy|wipro|hcltech|hcl tech|tech mahindra|ltimindtree)\b|\b(it|tech) spending\b/i,
    when: "US spending on tech services rises", helps: ["TCS, Infosys, HCLTech, Wipro, Tech Mahindra"], hurts: [],
    why: "US clients are their largest market. Accenture reports first, so it is read as a demand signal." },
  { id: "ustech", name: "US tech shares",
    match: /\b(nasdaq|nvidia|microsoft|apple|alphabet|google|amazon|meta platforms|tsmc|chipmakers?|semiconductors?|ai stocks)\b/i,
    when: "US tech shares rise", helps: ["Nifty IT mood", "Nasdaq futures"], hurts: [],
    why: "Weaker than the demand link: it moves the mood more than the order books." },
  { id: "oil", name: "Crude oil",
    match: /\b(crude|brent|opec|wti|hormuz)\b|\boil (prices?|supply|output|production|futures)\b/i,
    when: "crude rises", helps: ["ONGC, Oil India"],
    hurts: ["IOC, BPCL, HPCL", "IndiGo", "Asian Paints", "tyre makers", "the rupee and Nifty as a whole"],
    why: "India imports most of its oil, so dearer crude raises costs and the import bill." },
  { id: "usrates", name: "US rates and data",
    match: /\b(federal reserve|fomc|powell|warsh|treasury yields?|nonfarm|payrolls)\b|\bfed\b|\bus (inflation|cpi|jobs|gdp|economy|bond yields?)\b/i,
    when: "US rates are expected to stay higher", helps: ["the dollar"],
    hurts: ["Nifty and Bank Nifty (foreign money leaves)", "gold", "Bitcoin", "Nasdaq"],
    why: "Higher US returns pull money toward dollars and away from riskier assets." },
  { id: "rupee", name: "Rupee and dollar",
    match: /\b(rupee|dollar index|dxy|forex reserves)\b/i,
    when: "the dollar rises against the rupee", helps: ["IT exporters", "pharma exporters"], hurts: ["oil refiners", "companies with dollar debt"],
    why: "Exporters earn dollars; importers pay in them." },
  { id: "gold", name: "Gold",
    match: /\b(gold price|gold prices|bullion|gold futures|gold rate|spot gold|gold (rises|falls|jumps|slips|hits|surges|drops))\b/i,
    when: "gold rises", helps: ["Muthoot Finance, Manappuram"], hurts: [],
    why: "Their loans are backed by gold. Gold often moves against the dollar." },
  { id: "metals", name: "Metals and China",
    match: /\b(steel|alumini?um|copper|iron ore|zinc)\b|\bchina\b.*\b(stimulus|property|demand|factory)\b/i,
    when: "metal prices rise", helps: ["Tata Steel, JSW Steel, Hindalco, Vedanta, Hindustan Zinc"], hurts: ["car makers and builders (dearer inputs)"],
    why: "China buys and makes much of the world's metal, so its demand sets prices." },
  { id: "pharma", name: "US drug rules",
    match: /\b(fda|drug prices?|drug pricing|generic drugs?|pharma tariffs?)\b/i,
    when: "US rules or prices get tougher", helps: [], hurts: ["Sun Pharma, Dr Reddy's, Cipla, Lupin, Aurobindo"],
    why: "The US is a main market for Indian generic drugs." },
  { id: "trade", name: "Tariffs, visas, sanctions",
    match: /\b(tariffs?|trade (deal|war|talks|pact)|sanctions|h-?1b)\b/i,
    when: "new US curbs arrive", helps: [], hurts: ["exporters: IT, pharma, textiles, auto parts, gems"],
    why: "A deal works the other way." },
  { id: "war", name: "War and conflict",
    match: /\b(iran|israel|russia|ukraine|china|taiwan|pakistan|middle east|red sea)\b.*\b(war|strikes?|attacks?|missiles?|ceasefire|military|troops)\b|\b(war|strikes?|attacks?|missiles?|ceasefire|military|troops)\b.*\b(iran|israel|russia|ukraine|china|taiwan|pakistan|middle east|red sea)\b/i,
    when: "a conflict escalates", helps: ["gold", "crude", "HAL, Bharat Electronics"], hurts: ["shares broadly"],
    why: "Money moves to safety and oil supply is put in doubt." },
  { id: "rbi", name: "RBI and India rates",
    match: /\b(rbi|reserve bank of india|repo rate|monetary policy committee)\b|\bindia'?s? inflation\b/i,
    when: "India's rates are expected to fall", helps: ["banks and lenders", "car makers", "property"], hurts: [],
    why: "Cheaper loans raise borrowing." },
  { id: "flows", name: "Foreign investors",
    match: /\b(fiis?|fpis?|foreign (portfolio )?investors)\b/i,
    when: "foreign investors sell", helps: [], hurts: ["Nifty, Bank Nifty", "the rupee"],
    why: "They hold a large share of the biggest Indian companies." },
  { id: "japan", name: "Japan and the yen",
    match: /\b(bank of japan|boj|yen carry|carry trade)\b/i,
    when: "the yen jumps", helps: [], hurts: ["world shares, Nifty included", "Bitcoin"],
    why: "Money borrowed cheaply in yen gets paid back by selling what it bought." },
  { id: "usbanks", name: "US bank results",
    match: /\b(jpmorgan|jp morgan|citigroup|bank of america|wells fargo|goldman sachs|morgan stanley)\b.*\b(earnings|results|profit|quarter)\b/i,
    when: "US banks do well", helps: ["IT firms with large banking clients"], hurts: [],
    why: "Banks are the biggest buyers of tech services." },
  { id: "crypto", name: "Crypto",
    match: /\b(bitcoin|ethereum|crypto\w*|stablecoins?)\b/i,
    when: "money flows into crypto", helps: ["Bitcoin, Ether and other coins"], hurts: [],
    why: "Flows into funds and rules on crypto move the coins directly." },
  { id: "autos", name: "Jaguar Land Rover and cars",
    match: /\b(jaguar|land rover|jlr|china car sales|tesla)\b/i,
    when: "global luxury car demand rises", helps: ["Tata Motors Passenger (owns Jaguar Land Rover)"], hurts: [],
    why: "Most of its sales are Jaguar Land Rover, sold abroad." },
  { id: "india", name: "India economy",
    match: /\b(monsoon|gst)\b|\bindia'?s? (gdp|economy|growth|factory|exports)\b/i,
    when: "rural income and growth rise", helps: ["HUL, ITC", "tractor and two wheeler makers"], hurts: [],
    why: "Consumer demand follows incomes." },
];

/** Share tips and filings reports, which fill news searches and move nothing. */
const NOISE = /\b(shares (sold|bought|purchased|acquired)|stake (in|by)|short interest|price target|should you buy|stocks? to (buy|watch)|marketbeat|horoscope|gold medal)\b/i;

export function themesOf(title: string): string[] {
  return NOISE.test(title) ? [] : THEMES.filter((t) => t.match.test(title)).map((t) => t.id);
}
