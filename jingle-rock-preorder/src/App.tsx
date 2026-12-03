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

  return (
    <CustomerFlow
      config={config}
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((d) => !d)}
    />
  );
}
