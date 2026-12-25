import type { Metadata, Viewport } from "next";
import { Anek_Latin, IBM_Plex_Mono } from "next/font/google";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

const sans = Anek_Latin({ subsets: ["latin", "latin-ext"], variable: "--font-anek", display: "swap" });
// figures and code: one width per digit, a slashed zero
const figures = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-plex-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Trading Labs: research desk for systematic traders", template: "%s | Trading Labs" },
  description:
    "Research, validate and deploy trading strategies with quant discipline. Selection bias checks, a research ledger and a prop evaluation simulator in one workspace.",
  applicationName: "Trading Labs",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0f0f0f" },
  ],
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script sets data-theme before React runs, so the attribute differs from the server's on purpose.
    <html lang="en" className={`${sans.variable} ${figures.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
