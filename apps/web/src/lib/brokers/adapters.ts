import "server-only";
import { createHash } from "node:crypto";
import { login as growwLogin, sessionEnd as sixIst } from "@/lib/growwVendor";
import { BrokerError, request, type Init } from "./http";
import { fields, gain, holding, list, newest, num, order, price, qty, text, type Fields } from "./parse";
import type { BrokerId, Fund, Holding, Keys, Order, Portfolio, Position, Session } from "./types";

/**
 * Read only broker clients. The only POSTs are the logins and Dhan's price lookup. There is no code here
 * that places, changes or cancels an order. The order books are read with GET only, at the same addresses
 * where a POST would place one, and brokers.test.ts checks every address and method that gets called.
 */

export type Opened = { session: Session; endsAt: Date; account: string };
/** `code` is what the broker sent back after its login page, or what the user pasted. */
export type Input = { code?: string; redirectUri?: string };
export type Adapter = {
  name: string;
  /** The broker's own login page, for brokers that send the user back to us. */
  loginUrl?: (keys: Keys, redirectUri: string, state: string) => string;
  open: (keys: Keys, input: Input, now: Date) => Promise<Opened>;
  portfolio: (keys: Keys, session: Session, now: Date) => Promise<Portfolio>;
  /** Extends a login that is still running, where the broker offers that without the user. */
  renew?: (session: Session, now: Date) => Promise<Opened>;
};

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const form = (values: Record<string, string>): Init => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(values).toString(),
});

/** The next time the clock shows this UTC time. */
function nextUtc(now: Date, hours: number, minutes: number) {
  const end = new Date(now);
  end.setUTCHours(hours, minutes, 0, 0);
  if (end <= now) end.setUTCDate(end.getUTCDate() + 1);
  return end;
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new BrokerError(`Save your ${what} first.`);
  return value;
}

/** A value that goes into a header or a form: printable, no spaces. */
function clean(value: string | undefined, what: string): string {
  const v = value?.trim() ?? "";
  if (!v || v.length > 4096 || !/^[!-~]+$/.test(v)) throw new BrokerError(`The ${what} is missing or has characters it cannot have.`);
  return v;
}

/** The broker's own words for a refusal, cut short. It is shown only to the account's owner. */
function said(data: unknown): string {
  const d = fields(data);
  const first = list(d.errors)[0] ?? {};
  const message = text(d.message) || text(first.message) || text(d.errorMessage) || text(d.Error) || text(fields(d.error).message);
  return message ? ` It said: ${message.slice(0, 160)}` : "";
}

async function call(name: string, url: string, init: Init): Promise<unknown> {
  const { status, data } = await request(url, init);
  if (status === 401 || status === 403) throw new BrokerError(`${name} refused the login. Log in again.${said(data)}`, true);
  if (status === 429) throw new BrokerError(`${name}'s request limit was reached. Wait a minute, then refresh.`);
  if (status < 200 || status >= 300 || data === undefined) throw new BrokerError(`${name} refused the request.${said(data)}`);
  return data;
}

/**
 * Reads the four parts side by side. One that fails is left unread with a note. When all of them fail for
 * want of a login, the login is over.
 */
async function read(
  holdings: () => Promise<Holding[]>,
  positions: () => Promise<Position[]>,
  funds: () => Promise<Fund[]>,
  orders: () => Promise<Order[]>,
  notes: string[] = [],
): Promise<Portfolio> {
  const results = await Promise.allSettled([holdings(), positions(), funds(), orders()] as const);
  const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (failures.length === results.length) {
    const login = failures.find((e) => e instanceof BrokerError && e.login);
    throw login ?? failures[0];
  }
  const part = <T>(r: PromiseSettledResult<T>, label: string): T | null => {
    if (r.status === "fulfilled") return r.value;
    notes.push(`${label} could not be read. ${r.reason instanceof BrokerError ? r.reason.message : "Try again."}`);
    return null;
  };
  return { holdings: part(results[0], "Holdings"), positions: part(results[1], "Positions"), funds: part(results[2], "Funds"), orders: part(results[3], "Orders"), notes };
}

/** An order book a broker splits by market. A market that fails is left out with a note; all failing is a failure. */
async function books(name: string, markets: readonly string[], one: (market: string) => Promise<Order[]>, notes: string[]) {
  const results = await Promise.allSettled(markets.map(one));
  const failed = results.flatMap((r, i) => (r.status === "rejected" ? [{ market: markets[i], reason: r.reason }] : []));
  if (failed.length === markets.length) throw failed[0].reason;
  for (const f of failed) notes.push(`${name}'s ${f.market} orders could not be read.`);
  return newest(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
}

const fund = (label: string, value: unknown): Fund[] => (num(value) === null ? [] : [{ label, value: num(value)! }]);

// ---------------------------------------------------------------- Zerodha (Kite Connect)
const KITE = "https://api.kite.trade";

const zerodha: Adapter = {
  name: "Zerodha",
  loginUrl: (keys) => `https://kite.zerodha.com/connect/login?${new URLSearchParams({ v: "3", api_key: need(keys.key, "API key") })}`,
  async open(keys, input, now) {
    const apiKey = need(keys.key, "API key");
    const token = clean(input.code, "login code from Zerodha");
    const init = form({ api_key: apiKey, request_token: token, checksum: sha256(apiKey + token + need(keys.secret, "API secret")) });
    const reply = fields(fields(await call("Zerodha", `${KITE}/session/token`, { ...init, headers: { ...init.headers, "X-Kite-Version": "3" } })).data);
    const access = clean(text(reply.access_token), "access token from Zerodha");
    return { session: { token: access }, endsAt: sixIst(now), account: text(reply.user_id) };
  },
  portfolio(keys, session) {
    const get = async (path: string) =>
      fields(await call("Zerodha", KITE + path, { headers: { "X-Kite-Version": "3", Authorization: `token ${keys.key}:${session.token}` } })).data;
    return read(
      async () => list(await get("/portfolio/holdings")).flatMap((h) => {
        const symbol = text(h.tradingsymbol), exchange = text(h.exchange), last = price(h.last_price);
        // `quantity` is only the settled part; unsettled and pledged shares are reported beside it.
        const own = qty(h.quantity) + qty(h.t1_quantity) + qty(h.collateral_quantity);
        const mtf = fields(h.mtf);
        return [
          ...(own ? [holding(symbol, exchange, own, price(h.average_price), last)] : []),
          ...(qty(mtf.quantity) ? [holding(symbol, exchange, qty(mtf.quantity), price(mtf.average_price), last, "MTF")] : []),
        ];
      }),
      async () => list(fields(await get("/portfolio/positions")).net).map((p): Position => ({
        symbol: text(p.tradingsymbol), exchange: text(p.exchange), product: text(p.product), quantity: qty(p.quantity),
        average: price(p.average_price), last: price(p.last_price), pnl: num(p.pnl),
      })),
      async () => {
        const equity = fields(fields(await get("/user/margins")).equity);
        return [...fund("Available to trade", equity.net), ...fund("Margin in use", fields(equity.utilised).debits)];
      },
      async () => newest(list(await get("/orders")).map((o) => order({
        id: text(o.order_id), symbol: text(o.tradingsymbol), exchange: text(o.exchange), product: text(o.product),
        side: o.transaction_type, type: text(o.order_type), quantity: qty(o.quantity), filled: qty(o.filled_quantity),
        price: price(o.price), average: price(o.average_price), status: o.status, at: o.order_timestamp, note: o.status_message,
      }))),
    );
  },
};

// ---------------------------------------------------------------- Upstox
const UPSTOX = "https://api.upstox.com/v2";

const upstox: Adapter = {
  name: "Upstox",
  loginUrl: (keys, redirectUri, state) =>
    `${UPSTOX}/login/authorization/dialog?${new URLSearchParams({ response_type: "code", client_id: need(keys.key, "API key"), redirect_uri: redirectUri, state })}`,
  async open(keys, input, now) {
    const init = form({
      code: clean(input.code, "login code from Upstox"), client_id: need(keys.key, "API key"), client_secret: need(keys.secret, "API secret"),
      redirect_uri: need(input.redirectUri, "redirect URL"), grant_type: "authorization_code",
    });
    const reply = fields(await call("Upstox", `${UPSTOX}/login/authorization/token`, init));
    // Upstox ends every token at 03:30 IST.
    return { session: { token: clean(text(reply.access_token), "access token from Upstox") }, endsAt: nextUtc(now, 22, 0), account: text(reply.user_id) };
  },
  portfolio(_keys, session) {
    const get = async (path: string) => fields(await call("Upstox", UPSTOX + path, { headers: { Authorization: `Bearer ${session.token}` } })).data;
    return read(
      async () => list(await get("/portfolio/long-term-holdings")).map((h) =>
        holding(text(h.trading_symbol) || text(h.tradingsymbol), text(h.exchange), qty(h.quantity), price(h.average_price), price(h.last_price))),
      async () => list(await get("/portfolio/short-term-positions")).map((p): Position => ({
        symbol: text(p.trading_symbol) || text(p.tradingsymbol), exchange: text(p.exchange), product: text(p.product), quantity: qty(p.quantity),
        average: price(p.average_price), last: price(p.last_price), pnl: num(p.pnl),
      })),
      async () => {
        const equity = fields(fields(await get("/user/get-funds-and-margin")).equity);
        return [...fund("Available to trade", equity.available_margin), ...fund("Margin in use", equity.used_margin)];
      },
      async () => newest(list(await get("/order/retrieve-all")).map((o) => order({
        id: text(o.order_id), symbol: text(o.trading_symbol) || text(o.tradingsymbol), exchange: text(o.exchange), product: text(o.product),
        side: o.transaction_type, type: text(o.order_type), quantity: qty(o.quantity), filled: qty(o.filled_quantity),
        price: price(o.price), average: price(o.average_price), status: o.status, at: o.order_timestamp, note: o.status_message,
      }))),
    );
  },
};

// ---------------------------------------------------------------- Dhan
const DHAN = "https://api.dhan.co/v2";

/** Dhan writes "30/03/2025 15:37" in Indian time. */
function dhanTime(value: string): Date | null {
  const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)/.exec(value);
  if (!m) return null;
  const at = new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00+05:30`);
  return Number.isNaN(at.getTime()) ? null : at;
}

async function dhanList(token: string, path: string): Promise<Fields[]> {
  const { status, data } = await request(DHAN + path, { headers: { "access-token": token } });
  // An empty demat account is answered with an error code rather than an empty list.
  if (fields(data).errorCode === "DH-1111") return [];
  if (status === 401 || status === 403) throw new BrokerError(`Dhan refused the login. Log in again.${said(data)}`, true);
  if (status !== 200 || !Array.isArray(data)) throw new BrokerError(`Dhan refused the request.${said(data)}`);
  return list(data);
}

const dhan: Adapter = {
  name: "Dhan",
  async open(_keys, input, now) {
    const token = clean(input.code, "Dhan access token");
    const profile = fields(await call("Dhan", `${DHAN}/profile`, { headers: { "access-token": token } }));
    const clientId = text(profile.dhanClientId);
    if (!clientId) throw new BrokerError("Dhan did not accept that access token.");
    const stated = dhanTime(text(profile.tokenValidity));
    const endsAt = stated && stated > now ? stated : new Date(now.getTime() + 24 * 3600_000);
    return { session: { token, clientId, dataPlan: text(profile.dataPlan) === "Active" }, endsAt, account: clientId };
  },
  async renew(session, now) {
    const reply = fields(await call("Dhan", `${DHAN}/RenewToken`, { headers: { "access-token": session.token, dhanClientId: session.clientId ?? "" } }));
    const token = clean(text(reply.accessToken) || text(reply.token) || text(fields(reply.data).accessToken), "renewed token from Dhan");
    try {
      return await dhan.open({}, { code: token }, now);
    } catch {
      // The old token is already dead, so the new one is kept even when its expiry cannot be read yet.
      return { session: { ...session, token }, endsAt: new Date(now.getTime() + 24 * 3600_000), account: session.clientId ?? "" };
    }
  },
  async portfolio(_keys, session) {
    const notes: string[] = [];
    const holdings = async () => {
      const rows = await dhanList(session.token, "/holdings");
      const prices = await dhanPrices(session, rows.map((h) => num(h.securityId)).filter((id): id is number => id !== null), notes);
      return rows.map((h) => holding(text(h.tradingSymbol), text(h.exchange), qty(h.totalQty), price(h.avgCostPrice), prices.get(text(h.securityId)) ?? null));
    };
    return read(
      holdings,
      async () => (await dhanList(session.token, "/positions")).map((p): Position => {
        const quantity = qty(p.netQty);
        const booked = num(p.realizedProfit), open = num(p.unrealizedProfit);
        return {
          symbol: text(p.tradingSymbol), exchange: text(p.exchangeSegment), product: text(p.productType), quantity,
          average: quantity > 0 ? price(p.buyAvg) : quantity < 0 ? price(p.sellAvg) : null, last: null,
          pnl: booked === null && open === null ? null : (booked ?? 0) + (open ?? 0),
        };
      }),
      async () => {
        const f = fields(await call("Dhan", `${DHAN}/fundlimit`, { headers: { "access-token": session.token } }));
        // The misspelling is Dhan's.
        return [...fund("Available to trade", f.availabelBalance), ...fund("Margin in use", f.utilizedAmount), ...fund("Withdrawable", f.withdrawableBalance)];
      },
      async () => newest((await dhanList(session.token, "/orders")).map((o) => order({
        id: text(o.orderId), symbol: text(o.tradingSymbol) || text(o.securityId), exchange: text(o.exchangeSegment), product: text(o.productType),
        side: o.transactionType, type: text(o.orderType), quantity: qty(o.quantity), filled: qty(o.filledQty),
        price: price(o.price), average: price(o.averageTradedPrice), status: o.orderStatus, at: o.createTime, note: o.omsErrorDescription,
      }))),
      notes,
    );
  },
};

/** Dhan's holdings carry no price; prices need its paid Data API. */
async function dhanPrices(session: Session, ids: number[], notes: string[]): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  if (!ids.length) return found;
  if (!session.dataPlan) {
    notes.push("Dhan sends no current price without its paid Data API plan, so holdings show cost only.");
    return found;
  }
  try {
    const reply = fields(await call("Dhan", `${DHAN}/marketfeed/ltp`, {
      method: "POST",
      headers: { "access-token": session.token, "client-id": session.clientId ?? "", "Content-Type": "application/json" },
      body: JSON.stringify({ NSE_EQ: ids.slice(0, 1000) }),
    }));
    for (const [id, row] of Object.entries(fields(fields(reply.data).NSE_EQ))) {
      const last = price(fields(row).last_price);
      if (last !== null) found.set(id, last);
    }
  } catch {
    notes.push("Dhan's current prices could not be read, so holdings show cost only.");
  }
  return found;
}

// ---------------------------------------------------------------- Groww
const GROWW = "https://api.groww.in/v1";

const groww: Adapter = {
  name: "Groww",
  async open(keys) {
    try {
      const { token, endsAt } = await growwLogin({ apiKey: need(keys.key, "API key"), secret: need(keys.secret, "API secret"), totp: keys.totp });
      return { session: { token }, endsAt, account: "" };
    } catch (e) {
      throw e instanceof BrokerError ? e : new BrokerError(e instanceof Error && e.name === "GrowwError" ? e.message : "Groww did not answer. Try again.");
    }
  },
  async portfolio(_keys, session) {
    const notes: string[] = [];
    const get = async (path: string) => fields(fields(await call("Groww", GROWW + path,
      { headers: { Authorization: `Bearer ${session.token}`, "X-API-VERSION": "1.0" } })).payload);

    /** Last prices, 50 at a time. A batch that fails leaves those rows without a price. */
    async function prices(segment: string, keys: string[]) {
      const found = new Map<string, number>();
      for (let i = 0; i < keys.length && i < 500; i += 50) {
        try {
          const reply = await get(`/live-data/ltp?${new URLSearchParams({ segment, exchange_symbols: keys.slice(i, i + 50).join(",") })}`);
          for (const [key, value] of Object.entries(reply)) {
            const last = price(value);
            if (last !== null) found.set(key, last);
          }
        } catch {
          notes.push("Some Groww prices could not be read, so those rows show cost only.");
        }
      }
      return found;
    }

    return read(
      async () => {
        const rows = list((await get("/holdings/user")).holdings);
        const last = await prices("CASH", rows.map((h) => `NSE_${text(h.trading_symbol)}`));
        return rows.map((h) => holding(text(h.trading_symbol), "NSE", qty(h.quantity), price(h.average_price), last.get(`NSE_${text(h.trading_symbol)}`) ?? null));
      },
      async () => {
        const rows = list((await get("/positions/user")).positions);
        const key = (p: Fields) => `${text(p.exchange)}_${text(p.trading_symbol)}`;
        const last = new Map<string, number>();
        for (const segment of new Set(rows.filter((p) => qty(p.quantity)).map((p) => text(p.segment) || "CASH"))) {
          const wanted = rows.filter((p) => qty(p.quantity) && (text(p.segment) || "CASH") === segment).map(key);
          for (const [k, v] of await prices(segment, wanted)) last.set(k, v);
        }
        return rows.map((p): Position => {
          const quantity = qty(p.quantity), average = price(p.net_price), now = last.get(key(p)) ?? null;
          const open = quantity ? gain(quantity, average, now) : 0;
          return {
            symbol: text(p.trading_symbol), exchange: text(p.exchange), product: text(p.product), quantity, average, last: now,
            pnl: open === null ? null : open + qty(p.realised_pnl),
          };
        });
      },
      async () => {
        const m = await get("/margins/detail/user");
        return [...fund("Clear cash", m.clear_cash), ...fund("Margin in use", m.net_margin_used)];
      },
      () => books("Groww", ["CASH", "FNO"], async (segment) => {
        const rows: Fields[] = [];
        // 100 a page. Five pages is more than a day of one person's orders.
        for (let page = 0; page < 5; page++) {
          const batch = list((await get(`/order/list?${new URLSearchParams({ segment, page: String(page), page_size: "100" })}`)).order_list);
          rows.push(...batch);
          if (batch.length < 100) break;
          if (page === 4) notes.push(`Only the first 500 Groww ${segment} orders are shown.`);
        }
        return rows.map((o) => order({
          id: text(o.groww_order_id), symbol: text(o.trading_symbol), exchange: text(o.exchange), product: text(o.product),
          side: o.transaction_type, type: text(o.order_type), quantity: qty(o.quantity), filled: qty(o.filled_quantity),
          price: price(o.price), average: price(o.average_fill_price), status: o.order_status, at: o.created_at, note: o.remark,
        }));
      }, notes),
      notes,
    );
  },
};

// ---------------------------------------------------------------- ICICI Direct (Breeze)
const BREEZE = "https://api.icicidirect.com/breezeapi/api/v1";

const icici: Adapter = {
  name: "ICICI Direct",
  loginUrl: (keys) => `https://api.icicidirect.com/apiuser/login?api_key=${encodeURIComponent(need(keys.key, "API key"))}`,
  async open(keys, input, now) {
    const apiSession = clean(input.code, "API session from ICICI");
    const reply = fields(await call("ICICI Direct", `${BREEZE}/customerdetails`, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ SessionToken: apiSession, AppKey: need(keys.key, "API key") }),
    }));
    const success = fields(reply.Success);
    const token = text(success.session_token);
    if (!token) throw new BrokerError(`ICICI Direct did not accept that API session.${said(reply)}`);
    // A session lasts until midnight in India at the latest.
    return { session: { token, apiSession }, endsAt: nextUtc(now, 18, 30), account: text(success.idirect_userid) };
  },
  portfolio(keys, session, now) {
    if (!keys.secret) return Promise.resolve({
      holdings: null, positions: null, funds: null, orders: null,
      notes: ["ICICI signs every portfolio request with your secret key. Without it this connection only serves live market data."],
    });
    async function get(path: string, params: Record<string, string> = {}): Promise<unknown> {
      const body = JSON.stringify(params);
      const at = now.toISOString().slice(0, 19) + ".000Z";
      const reply = fields(await call("ICICI Direct", BREEZE + path, {
        headers: {
          "Content-Type": "application/json", "X-Checksum": "token " + sha256(at + body + keys.secret), "X-Timestamp": at,
          "X-AppKey": keys.key!, "X-SessionToken": session.token,
        },
        body,
      }));
      if (reply.Status === 200) return reply.Success;
      // An empty account is an error to Breeze.
      if (/no data/i.test(text(reply.Error))) return [];
      if (reply.Status === 401 || reply.Status === 403 || /session/i.test(text(reply.Error)))
        throw new BrokerError(`ICICI Direct ended this login.${said(reply)}`, true);
      throw new BrokerError(`ICICI Direct refused the request.${said(reply)}`);
    }
    const notes: string[] = [];
    // ICICI's order list is asked by exchange and date. Its documents name NSE and NFO only.
    const today = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    const contract = (p: Fields) =>
      [text(p.stock_code), text(p.expiry_date), Number(text(p.strike_price)) ? text(p.strike_price) : "", /call|put/i.test(text(p.right)) ? text(p.right) : ""]
        .filter(Boolean).join(" ");
    return read(
      async () => {
        const demat = list(await get("/dematholdings"));
        const priced = new Map<string, Fields>();
        try {
          for (const row of list(await get("/portfolioholdings", { exchange_code: "NSE", from_date: "", to_date: "", stock_code: "", portfolio_type: "" })))
            priced.set(text(row.stock_code), row);
        } catch {
          notes.push("ICICI's prices and average costs could not be read, so holdings show quantity only.");
        }
        return demat.map((h) => {
          const row = priced.get(text(h.stock_code)) ?? {};
          return holding(text(h.stock_code), "NSE", qty(h.quantity), price(row.average_price), price(row.current_market_price));
        });
      },
      async () => list(await get("/portfoliopositions")).map((p): Position => {
        const quantity = (/sell/i.test(text(p.action)) ? -1 : 1) * Math.abs(qty(p.quantity));
        const average = price(p.average_price), last = price(p.ltp);
        return {
          symbol: contract(p), exchange: text(p.exchange_code), product: text(p.product_type),
          quantity: quantity || 0, average, last, pnl: quantity ? gain(quantity, average, last) : null,
        };
      }),
      async () => {
        const f = fields(await get("/funds"));
        return [...fund("Bank balance", f.total_bank_balance), ...fund("Unallocated", f.unallocated_balance),
          ...fund("Allocated to equity", f.allocated_equity), ...fund("Allocated to F&O", f.allocated_fno)];
      },
      () => books("ICICI Direct", ["NSE", "NFO"], async (exchange) =>
        list(await get("/order", { exchange_code: exchange, from_date: `${today}T00:00:00.000Z`, to_date: `${today}T23:59:59.000Z` })).map((o) => order({
          id: text(o.order_id), symbol: contract(o), exchange: text(o.exchange_code), product: text(o.product_type),
          side: o.action, type: text(o.order_type), quantity: qty(o.quantity),
          // ICICI states what is pending or cancelled, not what filled. With no fill price nothing has filled.
          filled: price(o.average_price) === null ? 0 : Math.max(0, qty(o.quantity) - qty(o.pending_quantity) - qty(o.cancelled_quantity)),
          price: price(o.price), average: price(o.average_price), status: o.status, at: o.order_datetime, note: "",
        })), notes),
      notes,
    );
  },
};

export const ADAPTERS: Record<BrokerId, Adapter> = { zerodha, upstox, dhan, groww, icici };
