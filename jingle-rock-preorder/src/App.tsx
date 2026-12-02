import React, { useEffect, useState } from "react";
import { CustomerFlow } from "./components/CustomerFlow";
import { AdminPortal } from "./components/AdminPortal";
import {
  FALLBACK_PUBLIC_CONFIG,
  fetchPublicConfig,
  type PublicConfig,
} from "./lib/api";

export default function App() {
  const [config, setConfig] = useState<PublicConfig>(FALLBACK_PUBLIC_CONFIG);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("lib_jr2026_dark") === "1";
    } catch {
      return false;
    }
  });

  const isAdminRoute =
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/admin");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    try {
      window.localStorage.setItem("lib_jr2026_dark", darkMode ? "1" : "0");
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

  return (
    <CustomerFlow
      config={config}
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((d) => !d)}
    />
  );
}
