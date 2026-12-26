/**
 * Futures prop firm accounts, mapped to the simulator's rules.
 *
 * Every number was read from the firm's own pages (listed in `sources`) on CHECKED. Nothing is filled
 * in from memory: a price or payout rule that was not read is left null, and anything a firm does that
 * the simulator does not copy is written in `notes`. When a rule page's numbers change, the daily check
 * (lib/propFirms/watch.ts) flags the firm until this file is reviewed and CHECKED moves forward.
 */

export const CHECKED = "2026-12-24";

export type Tier = { from_profit: number; minis: number; daily_loss_limit?: number | null };

export type FirmEval = {
  size: number; target: number; max_drawdown: number; drawdown_type: "eod" | "intraday" | "static";
  trailing_lock?: number; daily_loss_limit?: number; daily_loss_mode?: "fail" | "fail_below_start";
  consistency_pct?: number; min_days?: number; max_days?: number;
  phase2_target?: number; size_tiers: Tier[];
};

export type FirmPayout = {
  size?: number; max_drawdown?: number; drawdown_type?: "eod" | "intraday" | "static"; trailing_lock?: number;
  daily_loss_limit?: number; size_tiers?: Tier[]; min_days_between?: number; buffer?: number; min_payout?: number;
  max_payout?: number; profit_split: number; max_payouts?: number; close_after_max_payouts?: boolean;
  consistency_pct?: number; min_winning_days?: number; winning_day_min?: number; min_cycle_profit?: number;
  payout_fraction?: number; cycle_multiple?: number; max_payout_steps?: number[]; after_payout_floor?: number;
  /** One value for payout 1, payout 2, ...; the last one repeats. */
  min_cycle_profit_steps?: number[]; consistency_steps?: number[];
};

/** Prices in US dollars. null: not read from the firm's pages, so the user types it. */
export type Fees = { eval_fee: number | null; activation_fee: number | null; monthly_fee: number | null };

export type Account = {
  id: string; firm: string; plan: string; size: string;
  rules: FirmEval; payout: FirmPayout | null; fees: Fees; notes: string[];
  /** No evaluation: the price buys a funded account. rules are that account's, and its target is unused. */
  instant?: true;
};

export type Firm = {
  id: string; name: string;
  india: string;
  bots: { status: "conditions" | "ask" | "banned"; note: string };
  sources: string[];
  /** Chicago time by which positions must be closed each day. See HOURS. */
  flatBy: string;
};

const help = (host: string, ...ids: string[]) => ids.map((id) => `https://${host}/en/articles/${id}`);
const INDIA = "India is not on the firm's list of blocked countries.";

/** Chicago time by which each firm wants positions closed, and the help page it was read on (25 Dec 2026). The daily
 *  check flags a changed page but does not change the time. */
const HOURS: Record<string, [string, string]> = {
  topstep: ["15:10", "https://www.topstep.com/live-funded-account-rules"],
  mffu: ["15:10", "https://help.myfundedfutures.com/en/articles/9558251-permitted-times-to-trade"],
  apex: ["15:59", "https://support.apextraderfunding.com/hc/en-us/articles/31519771524891-Futures-Trading-Times"],
  lucid: ["15:45", "https://support.lucidtrading.com/en/articles/11404729-allowed-trading-times"],
  tradeify: ["15:45", "https://help.tradeify.co/en/articles/10495876-rules-permitted-times-to-trade"],
  fundednext: ["15:10", "https://helpfutures.fundednext.com/en/articles/17225754-what-are-the-trading-hours-in-fundednext-futures"],
  tpt: ["15:55", "https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/15170347090461-Rule-4-Trade-Approved-Products-During-Approved-Hours"],
  alpha: ["15:20", "https://help.alpha-futures.com/en/articles/9492096-what-and-when-you-can-trade"],
  tradeday: ["15:50", "https://tradeday.freshdesk.com/en/support/solutions/articles/103000018874"],
  bulenox: ["15:59", "https://bulenox.com/help-center/qualification"],
  earn2trade: ["15:50", "https://help.earn2trade.com/en/articles/3224526-are-there-any-restrictions-on-when-i-can-trade-in-my-evaluation-account"],
};

export const HOUR_PAGES: ReadonlySet<string> = new Set(Object.values(HOURS).map(([, page]) => page));

const LISTED: Omit<Firm, "flatBy">[] = [
  {
    id: "topstep", name: "Topstep", india: INDIA + " Payouts outside the US go by wire, $30 each.",
    bots: { status: "conditions", note: "Bots allowed through the TopstepX API only, from your own computer: no VPS or VPN, and not on a Live Funded account." },
    sources: help("help.topstep.com", "8284197-trading-combine-parameters", "8284204-what-is-the-maximum-loss-limit",
      "14289835-topstep-pricing-and-payment-questions", "8284215-express-funded-account-parameters", "8284233-topstep-payout-policy",
      "8284223-what-is-the-scaling-plan", "15520357-topstep-labs", "18466040-topstep-challenges", "8284116-am-i-eligible-to-trade-with-topstep"),
  },
  {
    id: "mffu", name: "MyFundedFutures", india: INDIA,
    bots: { status: "conditions", note: "Bots allowed without high frequency trading or exploiting simulated fills. Some plans allow Hyperprop only." },
    sources: [
      ...help("help.myfundedfutures.com", "11802636-traders-evaluation-simplified", "13134709-rapid-plan-50k-a-comprehensive-look",
        "18337038-rapid-eod-with-dll-a-detailed-look", "17573707-comprehensive-look-into-redesigned-pro-plan",
        "15072271-flex-plan-50-000-a-comprehensive-guide", "17036130-builder-plan-25k-a-comprehensive-look",
        "17035331-builder-plan-150k-comprehensive-guide", "8229993-restricted-countries-policy"),
    ],
  },
  {
    id: "apex", name: "Apex Trader Funding", india: INDIA,
    bots: { status: "banned", note: "Bots are banned at every stage. These accounts are for trading by hand only." },
    sources: [
      "eod-trailing-drawdown-accounts/eod-evaluations", "eod-trailing-drawdown-accounts/eod-performance-accounts-pa",
      "eod-trailing-drawdown-accounts/eod-payouts", "intraday-trailing-drawdown-accounts/intraday-trailing-drawdown-explained",
      "intraday-trailing-drawdown-accounts/intraday-trailing-drawdown-payouts", "additional-helpful-items/scaling-levels-pa-explained",
      "getting-started/restricted-countries",
    ].map((p) => `https://apextraderfunding.com/help-center/${p}`),
  },
  {
    id: "lucid", name: "Lucid Trading", india: INDIA,
    bots: { status: "ask", note: "The help centre allows bots, but the LucidPro and LucidDirect agreements ask for written approval first." },
    sources: help("support.lucidtrading.com", "12945790", "12945815-lucidflex-drawdown", "12945796-lucidflex-payouts",
      "12945808-lucidflex-scaling-plan", "12945795-lucidflex-funded-account", "12890029-lucidpro-evaluation-account",
      "12890069-lucidpro-funded-account", "12890092-lucidpro-payouts", "12890122-lucidpro-daily-loss-limit", "11404636-restricted-countries",
      "12890148", "12890164", "12890185", "12890192", "12890178"),
  },
  {
    id: "tradeify", name: "Tradeify", india: INDIA,
    bots: { status: "conditions", note: "Your own bot only, used only at Tradeify, shown on a live video call. No login from a VPS." },
    sources: help("help.tradeify.co", "12853921-select-evaluation-accounts", "12853966-select-flex-and-select-daily-payout-policies",
      "10495915-growth-evaluation-accounts", "10468320-rules-consistency-rule", "10495888-rules-restricted-countries",
      "10495938", "10495932", "10495897"),
  },
  {
    id: "fundednext", name: "FundedNext Futures", india: INDIA,
    bots: { status: "conditions", note: "Bots and a VPS are allowed. The strategy must be your own, not a shared one." },
    sources: help("helpfutures.fundednext.com", "18732222-fundednext-futures-flex", "18568768-fundednext-futures-rapid-daily",
      "17228899-what-are-the-available-account-sizes-and-their-prices-in-fundednext-futures",
      "17230292-daily-loss-limit-and-maximum-loss-limit-at-fundednext-futures",
      "17230245-is-there-any-consistency-rule-to-be-followed-in-the-fundednext-futures-challenge-fundednext-account",
      "17228971-are-any-countries-restricted-on-fundednext-futures", "17430065"),
  },
  {
    id: "tpt", name: "Take Profit Trader", india: INDIA,
    bots: { status: "banned", note: "Bots and algorithms are banned. These accounts are for trading by hand only." },
    sources: [
      "https://takeprofittrader.com/blog/plans",
      ...["40866438124957", "40866438043037", "40739474201501", "15170265979165", "15171769361053", "15172219527581",
        "40419036993437", "34431153546397", "22447557656477"].map((id) => `https://takeprofittraderhelp.zendesk.com/hc/en-us/articles/${id}`),
    ],
  },
  {
    id: "alpha", name: "Alpha Futures", india: INDIA,
    bots: { status: "banned", note: "Bots are banned. These accounts are for trading by hand only." },
    sources: help("help.alpha-futures.com", "15838742-direct-account-overview", "9492051", "9491999-maximum-loss-limit-mll",
      "9492014-daily-loss-guard", "9523389"),
  },
  {
    id: "tradeday", name: "TradeDay", india: INDIA,
    bots: { status: "conditions", note: "Your own automated system is allowed with conditions. A bought bot is not." },
    sources: ["https://tradeday.com/rules-and-fees",
      ...["103000405229", "103000405228", "103000123294"].map((id) => `https://tradeday.freshdesk.com/support/solutions/articles/${id}`)],
  },
  {
    id: "bulenox", name: "Bulenox", india: INDIA,
    bots: { status: "conditions", note: "Bots are allowed. Running one from outside the platform needs the Rithmic API, $100 a month from a third party." },
    sources: ["master", "qualification"].map((p) => `https://bulenox.com/help-center/${p}`).concat("https://bulenox.com/accounts-pricing", "https://bulenox.com/faq"),
  },
  {
    id: "earn2trade", name: "Earn2Trade", india: "Whether India is accepted was not checked on the firm's own pages.",
    bots: { status: "ask", note: "No rule about bots was found on the firm's pages. Ask them before running one." },
    sources: help("help.earn2trade.com", "5941958", "5372687", "3395926", "3849975", "17779875", "5452472", "2159050")
      .concat("https://www.earn2trade.com/trader-career-path", "https://www.earn2trade.com/gauntlet-mini"),
  },
];

export const FIRMS: Firm[] = LISTED.map((f) => {
  const [flatBy, page] = HOURS[f.id]!;
  return { ...f, flatBy, sources: f.sources.includes(page) ? f.sources : [...f.sources, page] };
});

/** Firms whose pages have not been mapped yet, shown so their absence is not read as a verdict. */
export const NOT_ADDED = "Phidias (bans bots), Elite Trader Funding and DayTraders; also Bulenox Fast Track and Momentum, Earn2Trade's larger Gauntlet Mini sizes and Access plan, and FundedNext's Bolt plan.";

const NO_PRICE: Fees = { eval_fee: null, activation_fee: null, monthly_fee: null };
const K = (n: number) => `${n / 1000}K`;
const flat = (minis: number): Tier[] => [{ from_profit: 0, minis }];
const steps = (rows: [number, number, number?][]): Tier[] => rows.map(([from_profit, minis, dll]) => ({ from_profit, minis, daily_loss_limit: dll ?? null }));
const at = <T,>(xs: T[], i: number) => xs[i] as T;
/** A daily limit that stops at some profit: the later tier's limit is the whole account, which the loss limit always reaches first. */
const dllUntil = (size: number, minis: number, dll: number | null, until: number): Tier[] =>
  dll === null ? flat(minis) : steps([[0, minis, dll], [until, minis, size]]);

function topstep(): Account[] {
  const out: Account[] = [];
  const scaling = [
    steps([[0, 2], [1500, 3], [2000, 5]]),
    steps([[0, 3], [1500, 4], [2000, 5], [3000, 10]]),
    steps([[0, 3], [1500, 4], [2000, 5], [3000, 10], [4500, 15]]),
  ];
  [50000, 100000, 150000].forEach((size, i) => {
    const mll = at([2000, 3000, 4500], i);
    const rules: FirmEval = { size, target: at([3000, 6000, 9000], i), max_drawdown: mll, drawdown_type: "eod", trailing_lock: size, consistency_pct: 55, min_days: 2, size_tiers: flat(at([5, 10, 15], i)) };
    const fees: Fees = { eval_fee: 0, activation_fee: 149, monthly_fee: at([49, 99, 199], i) };
    const funded = { size, max_drawdown: mll, drawdown_type: "eod" as const, trailing_lock: size, after_payout_floor: 0, size_tiers: at(scaling, i), min_payout: 125, payout_fraction: 0.5, profit_split: 0.9 };
    const notes = [
      `Standard price. "No Activation Fee" is $${at([95, 149, 229], i)} a month with no activation fee.`,
      "Funded scaling levels were rebuilt from a picture on Topstep's page; check them before relying on the payout figures.",
      "Trading must be flat by 3:10 PM Chicago time; news limits apply.",
    ];
    out.push({ id: `topstep-combine-${K(size)}`, firm: "topstep", plan: "Trading Combine, standard payouts", size: K(size), rules, fees, notes,
      payout: { ...funded, min_winning_days: 5, winning_day_min: 150, min_cycle_profit: 0.01, max_payout: at([2000, 3000, 5000], i) } });
    out.push({ id: `topstep-combine-consistency-${K(size)}`, firm: "topstep", plan: "Trading Combine, consistency payouts", size: K(size), rules, fees,
      notes: [...notes, "The 50% of balance limit is applied to this payout path too; that was not confirmed."],
      payout: { ...funded, min_days_between: 3, consistency_pct: 40, max_payout: at([3000, 4000, 6000], i) } });
  });
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    out.push({ id: `topstep-static-${K(size)}`, firm: "topstep", plan: "Static Combine", size: K(size),
      rules: { size, target: at([2000, 4000, 8000, 12000], i), max_drawdown: at([1000, 2000, 4000, 6000], i), drawdown_type: "static", daily_loss_limit: at([500, 1000, 2000, 3000], i), consistency_pct: 55, max_days: 63, size_tiers: flat(at([2, 4, 10, 15], i)) },
      fees: { eval_fee: at([75, 149, 199, 279], i), activation_fee: 0, monthly_fee: 0 }, payout: null,
      notes: ["One-time price. The 90 day limit is counted as 63 trading days.", "Funded payout rules for this account were not complete, so payouts are not simulated."] });
  });
  [500, 1500, 3000, 6000, 9000].forEach((payout, i) => {
    out.push({ id: `topstep-challenge-${payout}`, firm: "topstep", plan: "Two step challenge", size: `$${payout} payout`,
      rules: { size: 50000, target: payout, phase2_target: payout, max_drawdown: at([200, 500, 1000, 2000, 3000], i), drawdown_type: "static", max_days: 63, size_tiers: flat(at([1, 2, 5, 10, 15], i)) },
      fees: { eval_fee: at([49, 99, 199, 399, 599], i), activation_fee: 0, monthly_fee: 0 }, payout: null,
      notes: [`Pass both rounds and Topstep pays $${payout} once and closes the account. There is no funded account.`,
        "The account starts at $0; 50,000 here is only the simulator's zero point. The 90 days are counted as 63 trading days for both rounds together."] });
  });
  return out;
}

function mffu(): Account[] {
  const out: Account[] = [];
  const sizes4 = [25000, 50000, 100000, 150000];
  sizes4.forEach((size, i) => {
    const mll = at([1000, 2000, 3000, 4500], i), minis = at([3, 4, 8, 10], i);
    out.push({ id: `mffu-rapid-${K(size)}`, firm: "mffu", plan: "Rapid", size: K(size), fees: NO_PRICE,
      rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: mll, drawdown_type: "eod", consistency_pct: 50, min_days: 2, size_tiers: flat(minis) },
      payout: { drawdown_type: "intraday", trailing_lock: size + 100, buffer: at([1100, 2100, 3100, 4600], i), min_payout: 500, min_days_between: 1, profit_split: 0.9 },
      notes: ["Funded drawdown trails intraday, so payouts need trade lists with MAE and MFE.", ...(size === 50000 ? ["50K allows 4 minis on new purchases."] : [])] });
  });
  [25000, 50000].forEach((size, i) => {
    out.push({ id: `mffu-rapid-eod-${K(size)}`, firm: "mffu", plan: "Rapid EOD", size: K(size), fees: NO_PRICE, payout: null,
      rules: { size, target: at([1500, 3000], i), max_drawdown: at([1000, 2000], i), drawdown_type: "eod", consistency_pct: 30, min_days: 4, size_tiers: flat(at([2, 3], i)) },
      notes: ["The version without a daily loss limit. Funded payout rules were not read, so payouts are not simulated."] });
  });
  [50000, 100000, 150000].forEach((size, i) => {
    out.push({ id: `mffu-pro-${K(size)}`, firm: "mffu", plan: "Pro", size: K(size), fees: NO_PRICE,
      rules: { size, target: at([3000, 6000, 9000], i), max_drawdown: at([2000, 3000, 4500], i), drawdown_type: "eod", consistency_pct: 50, min_days: 2, size_tiers: flat(at([3, 6, 9], i)) },
      payout: { after_payout_floor: 100, buffer: at([2100, 3100, 4600], i), min_days_between: 10, min_payout: 1000, max_payout: 100000, profit_split: 0.8 },
      notes: ["A payout every 14 calendar days is counted as 10 trading days. Funded contracts are taken to be the same as in the evaluation."] });
  });
  out.push({ id: "mffu-flex-50K", firm: "mffu", plan: "Flex", size: "50K", fees: NO_PRICE,
    rules: { size: 50000, target: 3000, max_drawdown: 2000, drawdown_type: "eod", consistency_pct: 50, min_days: 2, size_tiers: flat(3) },
    payout: { after_payout_floor: 100, min_winning_days: 5, winning_day_min: 150, min_cycle_profit: 500, min_payout: 500, payout_fraction: 0.5, max_payout: 2000, max_payouts: 5, close_after_max_payouts: true, profit_split: 0.8 },
    notes: ["Funded contracts are taken to be the same as in the evaluation."] });
  const builder: (FirmPayout | null)[] = [
    { buffer: 1100, min_cycle_profit: 250, min_payout: 250, max_payout: 1000, profit_split: 0.8 },
    { buffer: 2100, min_cycle_profit: 500, min_payout: 500, max_payout: 2000, profit_split: 0.8 },
    null,
    { buffer: 4600, min_cycle_profit: 1500, min_payout: 1500, max_payout: 4500, profit_split: 0.8 },
  ];
  sizes4.forEach((size, i) => {
    const p = builder[i];
    out.push({ id: `mffu-builder-${K(size)}`, firm: "mffu", plan: "Builder", size: K(size), fees: NO_PRICE,
      rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: at([1000, 2000, 3000, 4500], i), drawdown_type: "eod", daily_loss_limit: at([600, 1000, 1750, 2500], i), min_days: 1, size_tiers: flat(at([2, 4, 6, 9], i)) },
      payout: p && { ...p, trailing_lock: size + 100, consistency_pct: 50, min_days_between: 2, max_payouts: 5, close_after_max_payouts: true },
      notes: p ? [] : ["The 100K funded rules were not read, so payouts are not simulated."] });
  });
  return out;
}

function apex(): Account[] {
  const out: Account[] = [];
  const scaling = [
    [[0, 1, 500], [1000, 2, 500], [2000, 2, 1250]],
    [[0, 2, 1000], [1500, 3, 1000], [3000, 4, 2000], [6000, 4, 3000]],
    [[0, 3, 1750], [2000, 4, 1750], [3000, 5, 1750], [5000, 6, 2500], [10000, 6, 3500]],
    [[0, 4, 2500], [2000, 5, 2500], [3000, 7, 2500], [5000, 10, 3000], [10000, 10, 4000]],
  ] as [number, number, number][][];
  const capsEod = [[1000, 1000, 1000, 1000, 1000, 1000], [1500, 1500, 2000, 2500, 2500, 3000], [2000, 2500, 2500, 3000, 4000, 4000], [2500, 3000, 3000, 3000, 4000, 5000]];
  const capsIntraday = [[1000, 1000, 1000, 1000, 1000, 1000], [1500, 2000, 2500, 2500, 3000, 3000], [2000, 2500, 3000, 3000, 4000, 4000], [2500, 3000, 3000, 4000, 4000, 5000]];
  for (const kind of ["eod", "intraday"] as const) {
    const eod = kind === "eod";
    [25000, 50000, 100000, 150000].forEach((size, i) => {
      const dd = at([1000, 2000, 3000, 4000], i);
      out.push({ id: `apex-${kind}-${K(size)}`, firm: "apex", plan: eod ? "End of day trailing" : "Intraday trailing", size: K(size), fees: NO_PRICE,
        rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: dd, drawdown_type: kind, ...(eod ? { daily_loss_limit: at([500, 1000, 1500, 2000], i) } : {}), max_days: 21, size_tiers: flat(at([4, 6, 8, 12], i)) },
        payout: { drawdown_type: kind, trailing_lock: size + 100, size_tiers: steps(at(scaling, i).map(([a, b, c]) => (eod ? [a, b, c] : [a, b]) as [number, number, number?])),
          min_winning_days: 5, winning_day_min: at(eod ? [100, 250, 300, 350] : [100, 200, 250, 300], i), buffer: dd + 100, min_payout: 500, consistency_pct: 50,
          profit_split: 1, max_payout_steps: at(eod ? capsEod : capsIntraday, i), max_payouts: 6, close_after_max_payouts: true },
        notes: ["The 30 calendar day limit is counted as 21 trading days.",
          ...(eod ? ["Whether the evaluation's threshold stops trailing depends on the platform; here it never stops, the stricter case."]
            : ["Needs trade lists with MAE and MFE. The funded contract scaling is taken to be the same as for end of day accounts."])] });
    });
  }
  return out;
}

function lucid(): Account[] {
  const out: Account[] = [];
  const scaling = [
    steps([[0, 1], [1000, 2]]),
    steps([[0, 2], [1000, 3], [2000, 4]]),
    steps([[0, 3], [1000, 4], [2000, 5], [3000, 6]]),
    steps([[0, 4], [1000, 5], [2000, 6], [3000, 8], [4500, 10]]),
  ];
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    const mll = at([1000, 2000, 3000, 4500], i);
    const base = { size, target: at([1250, 3000, 6000, 9000], i), max_drawdown: mll, drawdown_type: "eod" as const, trailing_lock: size + 100, size_tiers: flat(at([2, 4, 6, 10], i)) };
    out.push({ id: `lucid-flex-${K(size)}`, firm: "lucid", plan: "LucidFlex", size: K(size), fees: NO_PRICE,
      rules: { ...base, consistency_pct: 40 },
      payout: { size_tiers: at(scaling, i), after_payout_floor: 100, min_winning_days: 5, winning_day_min: at([100, 150, 200, 250], i), min_cycle_profit: 0.01,
        min_payout: 500, payout_fraction: 0.5, max_payout: at([1000, 2000, 2500, 3000], i), max_payouts: 5, close_after_max_payouts: true, profit_split: 0.9 },
      notes: ["After 5 payouts the account moves to live trading, which is not simulated."] });
    const [first, later] = at([[1000, 1500], [2000, 2500], [2500, 3000], [3000, 3500]], i) as [number, number];
    const dll = at([null, 1200, 1800, 2700], i), minis = at([2, 4, 6, 10], i);
    out.push({ id: `lucid-pro-${K(size)}`, firm: "lucid", plan: "LucidPro", size: K(size), fees: NO_PRICE,
      rules: { ...base, ...(dll ? { daily_loss_limit: dll } : {}) },
      payout: { buffer: mll + 100, min_cycle_profit: at([250, 500, 750, 1000], i), consistency_pct: 40, min_payout: 500, max_payout_steps: [first, later], profit_split: 0.9,
        size_tiers: dllUntil(size, minis, dll, mll + 100) },
      notes: [...(dll ? ["Lucid also sells it without the daily limit, at a higher price. Above the lock balance the funded limit becomes 60% of your best closing profit, which is not simulated, so payout figures are optimistic."] : []),
        "No limit on the number of payouts was confirmed."] });
  });
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    const mll = at([1000, 2000, 3500, 5000], i), dll = at([null, 1200, 2100, 3000], i), minis = at([2, 4, 6, 10], i);
    const low = at([1000, 2000, 2500, 3000], i), high = at([1000, 2500, 3000, 3500], i);
    out.push({ id: `lucid-direct-${K(size)}`, firm: "lucid", plan: "LucidDirect", size: K(size), fees: NO_PRICE, instant: true,
      rules: { size, target: 0, max_drawdown: mll, drawdown_type: "eod", trailing_lock: size + 100, size_tiers: dllUntil(size, minis, dll, mll + 100) },
      payout: { consistency_pct: 20, min_cycle_profit_steps: at([[1500, 1250], [3000, 2500], [6000, 3500], [9000, 4500]], i), min_payout: 500,
        max_payout_steps: [low, low, low, high], profit_split: 0.9 },
      notes: [...(dll ? ["Above the lock balance the daily limit becomes 60% of your best closing profit, which is not simulated."] : []),
        "A cap on the number of payouts is not stated on the firm's pages."] });
  });
  return out;
}

function tradeify(): Account[] {
  const out: Account[] = [];
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    const dd = at([1000, 2000, 3000, 4500], i);
    const rules: FirmEval = { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: dd, drawdown_type: "eod", consistency_pct: 40, min_days: 3, size_tiers: flat(at([1, 4, 8, 12], i)) };
    out.push({ id: `tradeify-select-flex-${K(size)}`, firm: "tradeify", plan: "Select, Flex payouts", size: K(size), rules, fees: NO_PRICE,
      payout: { trailing_lock: size + 100, size_tiers: flat(at([1, 2, 3, 3], i)), min_winning_days: 5, winning_day_min: at([100, 150, 200, 250], i), min_cycle_profit: 0.01,
        payout_fraction: 0.5, max_payout: at([1250, 2500, 3500, 4500], i), profit_split: 0.9 },
      notes: [`Funded contracts grow to ${at([2, 4, 8, 12], i)} minis, but the levels are not published, so the starting size is kept.`] });
    out.push({ id: `tradeify-select-daily-${K(size)}`, firm: "tradeify", plan: "Select, Daily payouts", size: K(size), rules, fees: NO_PRICE,
      payout: { trailing_lock: size + 100, max_drawdown: at([1000, 2000, 2500, 3500], i), daily_loss_limit: at([500, 1000, 1250, 1750], i), buffer: at([1100, 2100, 2600, 3600], i),
        max_payout: at([600, 1250, 1750, 2500], i), cycle_multiple: 2, profit_split: 0.9 },
      notes: ["Funded contracts are taken to be the same as in the evaluation."] });
    out.push({ id: `tradeify-growth-${K(size)}`, firm: "tradeify", plan: "Growth Gauntlet", size: K(size), fees: NO_PRICE, payout: null,
      rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: at([1000, 2000, 3500, 5000], i), drawdown_type: "eod", daily_loss_limit: at([600, 1250, 2500, 3750], i), min_days: 1, size_tiers: flat(at([1, 4, 8, 12], i)) },
      notes: ["Funded payout rules were not complete, so payouts are not simulated."] });
  });
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    const dll = at([null, 1250, 2250, 3000], i);
    const low = at([1000, 2000, 2500, 3000], i), high = at([1000, 2500, 3000, 3500], i);
    out.push({ id: `tradeify-lightning-${K(size)}`, firm: "tradeify", plan: "Lightning", size: K(size), fees: NO_PRICE, instant: true,
      rules: { size, target: 0, max_drawdown: at([1000, 2000, 3500, 5250], i), drawdown_type: "eod", trailing_lock: size + 100, ...(dll ? { daily_loss_limit: dll } : {}), size_tiers: flat(at([1, 4, 8, 12], i)) },
      payout: { consistency_steps: [20, 25, 30], min_cycle_profit_steps: at([[1500, 1000], [3000, 2000], [6000, 3500], [9000, 4500]], i), min_payout: 1000,
        max_payout_steps: [low, low, low, high], profit_split: 0.9 },
      notes: size === 100000 ? ["The 100K loss limit is the one for accounts bought from 23 November 2026."] : [] });
  });
  return out;
}

function fundednext(): Account[] {
  const out: Account[] = [];
  [50000, 100000, 150000].forEach((size, i) => {
    out.push({ id: `fundednext-flex-${K(size)}`, firm: "fundednext", plan: "Flex", size: K(size),
      rules: { size, target: at([2500, 5000, 8000], i), max_drawdown: at([1500, 2500, 4000], i), drawdown_type: "eod", trailing_lock: size + 100, consistency_pct: 40, size_tiers: flat(at([3, 5, 8], i)) },
      fees: { eval_fee: at([141.99, 273.99, 490.99], i), activation_fee: 0, monthly_fee: 0 },
      payout: { after_payout_floor: 100, min_winning_days: 5, winning_day_min: at([200, 200, 250], i), min_cycle_profit: 500, min_payout: 250, payout_fraction: 0.5,
        max_payout: at([1500, 2500, 4000], i), max_payouts: 5, close_after_max_payouts: true, profit_split: 0.95 },
      notes: ["The firm measures the 40% best day against the target; here it is against total profit, which is slightly easier.", "Price before discount codes."] });
  });
  [25000, 50000, 100000].forEach((size, i) => {
    const mll = at([1000, 2000, 2500], i);
    const base = { size, target: at([1500, 3000, 5000], i), max_drawdown: mll, drawdown_type: "eod" as const, size_tiers: flat(at([2, 4, 6], i)) };
    const fees: Fees = { eval_fee: at([125.99, 299.99, 483.99], i), activation_fee: 0, monthly_fee: 0 };
    const [a, b] = at([[600, 850], [1000, 1250], [2000, 2500]], i) as [number, number];
    out.push({ id: `fundednext-rapid-daily-${K(size)}`, firm: "fundednext", plan: "Rapid Daily", size: K(size), fees,
      rules: { ...base, daily_loss_limit: at([500, 1000, 1250], i) },
      payout: { trailing_lock: size + 100, buffer: mll + 100, min_cycle_profit: 500, min_payout: 250, max_payout_steps: [a, a, a, b, b], max_payouts: 5, close_after_max_payouts: true, profit_split: 0.9 },
      notes: ["Price before discount codes."] });
    out.push({ id: `fundednext-rapid-pro-${K(size)}`, firm: "fundednext", plan: "Rapid Pro", size: K(size), fees, rules: base, payout: null,
      notes: ["Price before discount codes.", "Funded payout rules were not read, so payouts are not simulated."] });
  });
  [50000, 100000, 150000].forEach((size, i) => {
    const mll = at([2000, 3500, 5000], i);
    out.push({ id: `fundednext-direct-${K(size)}`, firm: "fundednext", plan: "Direct", size: K(size), instant: true,
      fees: { eval_fee: at([249.99, 516.99, 666.99], i), activation_fee: 0, monthly_fee: 0 },
      rules: { size, target: 0, max_drawdown: mll, drawdown_type: "eod", trailing_lock: size + 100, daily_loss_limit: at([1000, 2000, 3000], i), size_tiers: flat(at([3, 6, 8], i)) },
      payout: { buffer: mll + 100, consistency_pct: 20, min_payout: at([800, 1500, 2000], i), max_payout: at([1200, 2000, 2500], i),
        max_payouts: 5, close_after_max_payouts: true, profit_split: 0.9 },
      notes: ["The firm measures the 20% best day over the account's whole life; here it restarts after each payout, which is easier.", "Price before discount codes."] });
  });
  return out;
}

function tpt(): Account[] {
  const out: Account[] = [];
  const plans = [
    { id: "intraday", plan: "Intraday", test: "intraday", pro: "intraday", monthly: [110, 150, 360] },
    { id: "classic", plan: "Classic", test: "eod", pro: "intraday", monthly: [150, 170, 465] },
    { id: "eod", plan: "EOD", test: "eod", pro: "eod", monthly: [160, 209, 499] },
  ] as const;
  for (const p of plans) {
    [25000, 50000, 150000].forEach((size, i) => {
      const dd = at([1000, 2000, 4500], i), dll = p.id === "eod" ? at([500, 1000, 2500], i) : null;
      out.push({ id: `tpt-${p.id}-${K(size)}`, firm: "tpt", plan: p.plan, size: K(size),
        fees: { eval_fee: 0, activation_fee: 130, monthly_fee: at([...p.monthly], i) },
        rules: { size, target: at([1500, 3000, 9000], i), max_drawdown: dd, drawdown_type: p.test, trailing_lock: size, consistency_pct: 50, min_days: 3,
          ...(dll ? { daily_loss_limit: dll, daily_loss_mode: "fail_below_start" as const } : {}), size_tiers: flat(at([3, 6, 12], i)) },
        payout: { drawdown_type: p.pro, buffer: dd, profit_split: 0.8 },
        notes: ["List prices. The firm's discount codes lower them, and one removes the activation fee.",
          "Funded contracts are taken to be the same as in the test. No minimum withdrawal was read, and the daily profit cap ($5,000 or $10,000) is not simulated."] });
    });
  }
  return out;
}

function alpha(): Account[] {
  const out: Account[] = [];
  const winning = { min_winning_days: 5, winning_day_min: 200, min_cycle_profit: 0.01, payout_fraction: 0.5, profit_split: 0.9 };
  [25000, 50000, 100000].forEach((size, i) => {
    const dll = at([500, 1000, 2000], i);
    out.push({ id: `alpha-zero-${K(size)}`, firm: "alpha", plan: "Zero", size: K(size), fees: { eval_fee: 0, activation_fee: 0, monthly_fee: at([89, 169, 279], i) },
      rules: { size, target: at([1500, 3000, 6000], i), max_drawdown: at([1000, 2000, 3000], i), drawdown_type: "eod", trailing_lock: size, daily_loss_limit: dll, min_days: 1, size_tiers: flat(at([1, 3, 6], i)) },
      payout: { ...winning, consistency_pct: 40, min_payout: 200, max_payout: at([1000, 1500, 2500], i) },
      notes: ["The daily limit is taken to apply to the funded account too. Funded contract scaling was not read."] });
  });
  [50000, 100000, 150000].forEach((size, i) => {
    out.push({ id: `alpha-standard-${K(size)}`, firm: "alpha", plan: "Standard", size: K(size), fees: { eval_fee: 0, activation_fee: 0, monthly_fee: at([149, 249, 349], i) },
      rules: { size, target: at([3000, 6000, 9000], i), max_drawdown: at([2000, 3000, 4500], i), drawdown_type: "eod", trailing_lock: size, consistency_pct: 50, size_tiers: flat(at([5, 10, 15], i)) },
      payout: { ...winning, daily_loss_limit: at([1000, 2000, 3000], i), consistency_pct: 40, min_payout: 500, max_payout: at([3000, 4000, 5000], i) },
      notes: ["Funded contract scaling was not read, so payout figures are optimistic."] });
    out.push({ id: `alpha-advanced-${K(size)}`, firm: "alpha", plan: "Advanced", size: K(size), fees: { eval_fee: 0, activation_fee: 0, monthly_fee: at([209, 349, 489], i) },
      rules: { size, target: at([4000, 8000, 12000], i), max_drawdown: at([1750, 3500, 5250], i), drawdown_type: "eod", trailing_lock: size, consistency_pct: 40, size_tiers: flat(at([5, 10, 15], i)) },
      payout: { ...winning, min_payout: 1000, max_payout: 15000 },
      notes: ["No activation fee on accounts bought after 8 July 2026."] });
  });
  [25000, 50000, 100000, 150000].forEach((size, i) => {
    out.push({ id: `alpha-direct-${K(size)}`, firm: "alpha", plan: "Direct", size: K(size), instant: true,
      fees: { eval_fee: at([349, 519, 689, 859], i), activation_fee: 0, monthly_fee: 0 },
      rules: { size, target: 0, max_drawdown: at([1000, 2000, 3000, 4500], i), drawdown_type: "eod", trailing_lock: size, daily_loss_limit: at([500, 1000, 2000, 3000], i), size_tiers: flat(at([2, 4, 8, 10], i)) },
      payout: { consistency_pct: 20, min_cycle_profit_steps: at([[1500, 1000], [3000, 2000], [6000, 4000], [9000, 6000]], i), min_days_between: 5,
        min_payout: 500, max_payout: at([1000, 2000, 2500, 3000], i), profit_split: 0.9 },
      notes: ["Up to 4 payouts a month is counted as 5 trading days between payouts.", "List price."] });
  });
  return out;
}

function tradeday(): Account[] {
  const out: Account[] = [];
  const plans = [
    { id: "quick-intraday", plan: "Quick Pay, intraday", type: "intraday", fee: [39, 49, 99, 159] },
    { id: "quick-eod", plan: "Quick Pay, end of day", type: "eod", fee: [49, 69, 119, 176] },
    { id: "fast", plan: "Fast Pass", type: "eod", fee: [69, 99, 199, 290] },
  ] as const;
  for (const p of plans) {
    const fast = p.id === "fast";
    [25000, 50000, 100000, 150000].forEach((size, i) => {
      const top = at([2, 5, 10, 15], i);
      // Fast Pass funded accounts start smaller and add one contract per $2,000 of profit
      const scaling = steps(Array.from({ length: top - at([1, 2, 3, 4], i) + 1 }, (_, k) => [k * 2000, at([1, 2, 3, 4], i) + k] as [number, number]));
      out.push({ id: `tradeday-${p.id}-${K(size)}`, firm: "tradeday", plan: p.plan, size: K(size),
        fees: { eval_fee: at([...p.fee], i), activation_fee: 0, monthly_fee: 0 },
        rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: at([1000, 2000, 3000, 4500], i), drawdown_type: p.type, trailing_lock: size,
          consistency_pct: fast ? 45 : 30, min_days: fast ? 3 : 5, size_tiers: flat(top) },
        payout: fast
          ? { size_tiers: scaling, min_winning_days: 5, winning_day_min: at([100, 150, 200, 250], i), consistency_pct: 45, min_payout: 250, payout_fraction: 0.5,
              max_payout: at([750, 1500, 1875, 2250], i), max_payouts: 5, close_after_max_payouts: true, profit_split: 0.8 }
          : { drawdown_type: "intraday", min_days_between: 1, min_payout: 250, profit_split: 0.5 },
        notes: ["One-time price, a sale price when it was read.",
          ...(fast ? ["The firm's two pages differ on the evaluation's contract limit; the larger one is used. After 5 payouts the account moves to live, which is not simulated."]
            : ["The funded account trails intraday, so payouts need trade lists with MAE and MFE.", "The split is 50% up to $4,000 of profit, then 80%. It is counted as 50% throughout."])] });
    });
  }
  return out;
}

function bulenox(): Account[] {
  const out: Account[] = [];
  const contracts = [3, 7, 12, 15];
  const scaling = [
    [[0, 2], [1500, 3]],
    [[0, 2], [1500, 4], [4000, 7]],
    [[0, 3], [2000, 5], [3000, 8], [5000, 12]],
    [[0, 5], [4000, 8], [8000, 10], [10000, 15]],
  ] as [number, number][][];
  for (const kind of ["intraday", "eod"] as const) {
    const eod = kind === "eod";
    [25000, 50000, 100000, 150000].forEach((size, i) => {
      const dd = at([1500, 2500, 3000, 4500], i), dll = at([500, 1100, 2200, 3300], i);
      // the end of day option's daily limit goes away once the loss limit has trailed up to the starting balance
      const tiers: Tier[] = eod
        ? [...new Set([...at(scaling, i).map((t) => t[0]), dd])].sort((a, b) => a - b)
            .map((from) => ({ from_profit: from, minis: at(scaling, i).filter((t) => t[0] <= from).at(-1)![1], daily_loss_limit: from >= dd ? size : dll }))
        : flat(at(contracts, i));
      out.push({ id: `bulenox-${kind}-${K(size)}`, firm: "bulenox", plan: eod ? "Option 2, end of day" : "Option 1, trailing", size: K(size),
        fees: { eval_fee: at([145, 175, 215, 325], i), activation_fee: at([143, 148, 248, 498], i), monthly_fee: 0 },
        rules: { size, target: at([1500, 3000, 6000, 9000], i), max_drawdown: dd, drawdown_type: kind, max_days: 21, size_tiers: tiers },
        payout: { trailing_lock: size + 100, buffer: at([1600, 2600, 3100, 4600], i), min_payout: 1000, max_payout: at([1000, 1500, 1750, 2000], i),
          consistency_pct: 40, min_days_between: 10, profit_split: 0.9 },
        notes: ["The price gives 30 days, counted as 21 trading days.", "Whether the evaluation's loss limit stops trailing was not read; here it never stops, the stricter case.",
          "The payout cap is the one for the first three payouts; the firm's later limit is different."] });
    });
  }
  return out;
}

function earn2trade(): Account[] {
  return ([
    ["Trader Career Path", "tcp", 25000, 1750, 1500, 550, 2], ["Trader Career Path", "tcp", 50000, 3000, 2000, 1100, 4],
    ["Trader Career Path", "tcp", 100000, 6000, 3500, 2200, 8], ["Gauntlet Mini", "gauntlet", 50000, 3000, 2000, 1100, 4],
  ] as const).map(([plan, id, size, target, dd, dll, minis]) => ({
    id: `earn2trade-${id}-${K(size)}`, firm: "earn2trade", plan, size: K(size), payout: null,
    fees: { eval_fee: null, activation_fee: 139, monthly_fee: null },
    rules: { size, target, max_drawdown: dd, drawdown_type: "eod" as const, trailing_lock: size, daily_loss_limit: dll, daily_loss_mode: "fail" as const, consistency_pct: 30, size_tiers: flat(minis) },
    notes: ["Hitting the daily limit fails the account.", "The price was changing from monthly to one-time, so enter what you are quoted.",
      "Payouts are not simulated: the split depends on the size of each withdrawal, and there is a total cap before the account moves to live."],
  }));
}

export const ACCOUNTS: Account[] = [...topstep(), ...mffu(), ...apex(), ...lucid(), ...tradeify(), ...fundednext(),
  ...tpt(), ...alpha(), ...tradeday(), ...bulenox(), ...earn2trade()];
export const accountById = (id: string) => ACCOUNTS.find((a) => a.id === id);
export const firmById = (id: string) => FIRMS.find((f) => f.id === id);
