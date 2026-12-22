import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { cookieOptions, ERROR_COOKIE, logIn, LOGIN_COOKIE, redirectUri } from "@/lib/brokers/flow";
import { BrokerError } from "@/lib/brokers/http";
import { isBroker } from "@/lib/brokers/types";

type Context = { params: Promise<{ broker: string }> };

const back = (request: NextRequest, query: string) => NextResponse.redirect(new URL(`/app/brokers${query}`, request.url), 303);

/** The broker sends the user back here after they log in on its own page. */
export async function GET(request: NextRequest, { params }: Context) {
  const { broker } = await params;
  if (!isBroker(broker)) return new NextResponse("Not found", { status: 404 });
  const userId = (await auth())?.user?.id;
  if (!userId) return NextResponse.redirect(new URL("/login", request.url), 303);

  const query = request.nextUrl.searchParams;
  const [started, state] = (request.cookies.get(LOGIN_COOKIE)?.value ?? "").split(":");
  let error = "";
  try {
    // Only a login this browser started is accepted. Upstox also returns the value we sent it.
    if (started !== broker || (broker === "upstox" && query.get("state") !== state))
      throw new BrokerError("That login did not start here, or took over ten minutes. Press Log in again.");
    const code = broker === "zerodha" ? query.get("request_token")
      : broker === "upstox" ? query.get("code")
      : broker === "icici" ? query.get("apisession") ?? query.get("API_Session")
      : null;
    if (!code) throw new BrokerError("The broker sent no login code back. Press Log in again.");
    await logIn(userId, broker, code, redirectUri(request.headers, broker));
  } catch (e) {
    error = e instanceof BrokerError ? e.message : "The login could not be finished. Try again.";
  }
  const response = back(request, `?${error ? "failed" : "connected"}=${broker}`);
  response.cookies.delete(LOGIN_COOKIE);
  if (error) response.cookies.set(ERROR_COOKIE, error.slice(0, 300), cookieOptions(60));
  return response;
}

/**
 * ICICI posts its API session as a form. A cross site post carries no sign in cookie, so this only turns it
 * into the GET above, which does.
 */
export async function POST(request: NextRequest, { params }: Context) {
  const { broker } = await params;
  if (broker !== "icici") return new NextResponse("Not found", { status: 404 });
  const form = await request.formData().catch(() => null);
  const session = form?.get("apisession") ?? form?.get("API_Session") ?? request.nextUrl.searchParams.get("apisession");
  const url = new URL("/api/brokers/callback/icici", request.url);
  if (typeof session === "string" && session.length <= 200) url.searchParams.set("apisession", session);
  return NextResponse.redirect(url, 303);
}
