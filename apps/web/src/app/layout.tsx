import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Trading Labs", template: "%s · Trading Labs" },
  description: "Research, validate and deploy trading strategies with quant discipline, from idea to funded prop account.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
