// TEST BRANCH ONLY. Never merged. Lets the redesign preview be clicked through by a test account
// against a throwaway database branch, because GitHub sign in only returns to the production domain.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const want = process.env.PREVIEW_LOGIN_CODE ?? "";
  const got = req.nextUrl.searchParams.get("code") ?? "";
  if (process.env.VERCEL_ENV !== "preview" || want.length < 32 || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want)))
    return new NextResponse("Not found", { status: 404 });
  const email = "preview-tester@example.com";
  const user = await db.user.upsert({ where: { email }, update: {}, create: { email, name: "Preview Tester" } });
  const token = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 24 * 3600_000);
  await db.session.create({ data: { sessionToken: token, userId: user.id, expires } });
  const res = NextResponse.redirect(new URL("/app", req.url));
  res.cookies.set("__Secure-authjs.session-token", token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", expires });
  return res;
}
