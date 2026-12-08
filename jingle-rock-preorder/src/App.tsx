import React, { useEffect, useState } from "react";
import { CustomerFlow } from "./components/CustomerFlow";
import { AdminPortal } from "./components/AdminPortal";
import {
  FALLBACK_PUBLIC_CONFIG,
  fetchPublicConfig,
  type PublicConfig,
} from "./lib/api";

// Flip to true to close pre-orders temporarily
const PREORDERS_CLOSED = false;

export default function App() {
  const [config, setConfig] = useState<PublicConfig>(FALLBACK_PUBLIC_CONFIG);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("lib_jr2026_theme_v2");
      return saved === null ? true : saved === "dark";
    } catch {
      return true;
    }
  });

  const isAdminRoute =
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/admin");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    try {
      window.localStorage.setItem("lib_jr2026_theme_v2", darkMode ? "dark" : "light");
    } catch {
      // ignore
    }
  }, [darkMode]);

  useEffect(() => {
    if (!isAdminRoute) {
      fetchPublicConfig().then(setConfig);
    }
  }, [isAdminRoute]);

  if (isAdminRoute) {
    return <AdminPortal />;
  }

  if (PREORDERS_CLOSED || config.preorders_open === false) {
    return (
      <div className="min-h-screen bg-[#160e0e] text-[#FAF3E8] flex flex-col items-center justify-center px-5 py-10 text-center">
        <div className="max-w-md w-full bg-[#221716] border border-white/10 rounded-3xl p-7 sm:p-9 shadow-2xl space-y-5">
          <img
            src="/images/la-isla-bonita.png"
            alt="La Isla Bonita"
            className="w-20 h-20 rounded-full object-cover mx-auto border-2 border-[#D4A64A] shadow-lg"
          />
          <div className="space-y-1.5">
            <span className="inline-block px-3 py-1 rounded-full bg-red-500/20 border border-red-400/40 text-red-300 text-[11px] font-extrabold uppercase tracking-widest">
              Christmas Sale Complete
            </span>
            <h1 className="font-serif text-3xl sm:text-4xl font-bold text-[#D4A64A] pt-1">
              We Have Reached Our Capacity!
            </h1>
            <p className="text-sm sm:text-base text-[#FAF3E8]/85 leading-relaxed pt-1">
              Thank you so much for the overwhelming love for{" "}
              <strong>Marcelino&apos;s Festive Cakes</strong> by{" "}
              <strong>La Isla Bonita</strong>. Our Special Christmas Sale batch
              is now completely sold out and pre-orders are closed!
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-white/5 border border-white/10 text-xs text-[#FAF3E8]/80 space-y-1.5 text-left">
            <div className="font-bold text-[#D4A64A] text-center">
              Already Pre-Ordered?
            </div>
            <p className="text-center leading-relaxed">
              Your confirmed order &amp; 4-digit Pickup PIN remain 100% valid for{" "}
              <strong>18 December 2026</strong> at{" "}
              <strong>La Isla Bonita Stall · Jingle Rock 2026</strong> (St.
              John&apos;s Medical College &amp; Hospital).
            </p>
          </div>

          <a
            href="https://wa.me/917829000325"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center w-full py-3.5 px-5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-extrabold text-sm shadow-md"
          >
            Questions? WhatsApp +91 7829000325
          </a>
        </div>
      </div>
    );
  }

  return (
    <CustomerFlow
      config={config}
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((d) => !d)}
    />
  );
}
