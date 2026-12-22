import { cache } from "react";
import NextAuth from "next-auth";
import type { Provider } from "next-auth/providers";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { db } from "@/lib/db";

const providers: Provider[] = [];
if (process.env.AUTH_GITHUB_ID) providers.push(GitHub);
if (process.env.AUTH_GOOGLE_ID) providers.push(Google);

/** Providers shown on the sign in page. */
export const providerList = [
  ...(process.env.AUTH_GITHUB_ID ? [{ id: "github", name: "GitHub" }] : []),
  ...(process.env.AUTH_GOOGLE_ID ? [{ id: "google", name: "Google" }] : []),
];

const nextAuth = NextAuth({
  adapter: PrismaAdapter(db),
  providers,
  session: { strategy: "database" },
  pages: { signIn: "/login" },
  callbacks: {
    session({ session, user }) {
      if (session.user) session.user.id = user.id;
      return session;
    },
  },
});

export const { handlers, signIn, signOut } = nextAuth;

/** The session, read from the database once per request however many parts of a page ask for it. */
export const auth = cache(async () => nextAuth.auth());

/** The signed in user's id. Every data read and write is scoped by it. */
export async function requireUserId(): Promise<string> {
  const s = await auth();
  const id = s?.user?.id;
  if (!id) throw new Error("Not signed in");
  return id;
}
