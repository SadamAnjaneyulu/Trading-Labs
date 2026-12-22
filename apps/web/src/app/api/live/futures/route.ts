import { auth } from "@/auth";
import { listedFutures } from "@/lib/live/breeze";
import { indices } from "@/lib/live/session";
import { BINANCE_ASSETS } from "@/lib/live/binanceOptions";

export const maxDuration = 130;
const reply = (body: unknown, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "private, no-store"}});

export async function GET(req: Request) {
  if (!(await auth())?.user?.id) return reply({error: "Sign in to view contracts."}, 401);
  const params = new URL(req.url).searchParams;
  const venue = params.get("venue"), symbol = params.get("symbol");
  try {
    let dates: string[];
    if (symbol && venue === "india" && indices.some(([code]) => code === symbol)) {
      dates = await listedFutures(symbol);
    } else if (symbol && venue === "crypto" && BINANCE_ASSETS.some(code => code === symbol)) {
      const response = await fetch("https://dapi.binance.com/dapi/v1/exchangeInfo", {
        redirect: "error", signal: AbortSignal.timeout(8000), next: {revalidate: 300},
      });
      if (response.status === 451 || response.status === 403) return reply({error: "Binance denied access to COIN-M contracts from this region."}, 503);
      if (!response.ok) return reply({error: "Binance could not provide the futures list."}, 502);
      const data: {symbols: {symbol:string; deliveryDate:number; contractStatus:string}[]} = await response.json();
      dates = data.symbols.filter(s => s.symbol.startsWith(symbol + "USD_") && /_\d{6}$/.test(s.symbol)
        && s.contractStatus === "TRADING" && s.deliveryDate > Date.now()).map(s => new Date(s.deliveryDate).toISOString().slice(0,10)).sort();
    } else return reply({error: "Choose an index or crypto asset."}, 400);
    return dates.length ? reply({dates}) : reply({error: "No open dated futures listed for this instrument."}, 404);
  } catch {
    return reply({error: "Could not load the exchange’s contract list. Try again shortly."}, 502);
  }
}
