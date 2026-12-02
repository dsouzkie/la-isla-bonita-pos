import type { Metadata, Viewport } from "next";
import { Playfair_Display, Plus_Jakarta_Sans } from "next/font/google";
import { AuthProvider } from "@/lib/auth/auth-context";
import "./globals.css";

const playfair = Playfair_Display({
  subsets: ["latin"],
  variable: "--font-playfair",
  weight: ["600", "700"],
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "La Isla Bonita — Stock, Billing & Barcode POS",
  description:
    "La Isla Bonita Cakes & Gifts — Stall Inventory, Barcode Labels & Scan-and-Bill POS",
  manifest: "/manifest.json",
  icons: {
    icon: "/favicon.png?v=2",
    shortcut: "/favicon.png?v=2",
    apple: "/icons/icon-192.png?v=2",
  },
};

export const viewport: Viewport = {
  themeColor: "#17594A",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${playfair.variable} ${jakarta.variable}`}>
      <body className="min-h-screen antialiased bg-parchment text-espresso">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
