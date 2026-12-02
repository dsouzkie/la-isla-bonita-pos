import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pre-Order Christmas Cakes — Marcelino's by La Isla Bonita",
  description:
    "Pre-order your Marcelino's Christmas cakes with 5% off. Pay at the stall when you collect.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
