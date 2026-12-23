import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export const metadata: Metadata = {
  title: "MSME Syndication Platform (PoC)",
  description: "Proof of concept on synthetic data",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading headers makes every page dynamic, so Next applies the per-request CSP nonce.
  await headers();
  return (
    <html lang="en-IN">
      <body>
        <div className="bg-amber-100 px-4 py-1 text-center text-xs text-amber-900">
          Proof of concept: synthetic data only. Do not enter real borrower, lender or personal data.
        </div>
        {children}
      </body>
    </html>
  );
}
