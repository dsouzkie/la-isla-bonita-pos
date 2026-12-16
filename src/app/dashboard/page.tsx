"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  TrendingUp,
  Receipt,
  Percent,
  Clock,
  Users,
  Mail,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Sparkles,
  Scale,
  Smartphone,
  Banknote,
  Download,
  RefreshCw,
  FileText,
  GitCompareArrows,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import {
  getSupabaseAccessToken,
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import {
  fetchBrandAnalytics,
  fetchSettlementReport,
  type BrandBillerRow,
  type BrandHourlyPoint,
  type BrandPortalTab,
  type BrandStatsResult,
  type BrandTopProduct,
  type SettlementReportResult,
} from "@/lib/repositories/analytics";
import { listEvents, type StallEvent } from "@/lib/repositories/events";
import { exportClosingReportPdf } from "@/lib/reports";
import { listProducts } from "@/lib/repositories/products";
import { DEFAULT_SETTINGS, getSettings } from "@/lib/repositories/settings";
import { formatINR } from "@/lib/sku";
import type { Product, StallSettings } from "@/types/database";

type ScopeMode = "event" | "range" | "lifetime";
type DateRangeKey = "today" | "yesterday" | "7d" | "custom";

/** Computes IST (Asia/Kolkata, UTC+05:30) day boundaries explicitly so "Today" is never wrong near midnight */
function getIstDayBounds(offsetDays = 0): { startIso: string; endIso: string; dateStr: string } {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(Date.now() + istOffsetMs);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const d = nowIst.getUTCDate() + offsetDays;
  const startUtcMs = Date.UTC(y, m, d, 0, 0, 0, 0) - istOffsetMs;
  const endUtcMs = Date.UTC(y, m, d, 23, 59, 59, 999) - istOffsetMs;
  const labelDate = new Date(startUtcMs + istOffsetMs);
  return {
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
    dateStr: labelDate.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "UTC" }),
  };
}

function computeDateWindow(
  range: DateRangeKey,
  customFrom: string,
  customTo: string
): {
  fromIso: string | null;
  toIso: string | null;
  label: string;
} {
  const today = getIstDayBounds(0);
  if (range === "today") {
    return {
      fromIso: today.startIso,
      toIso: today.endIso,
      label: `Today (${today.dateStr})`,
    };
  }
  if (range === "yesterday") {
    const yest = getIstDayBounds(-1);
    return {
      fromIso: yest.startIso,
      toIso: yest.endIso,
      label: `Yesterday (${yest.dateStr})`,
    };
  }
  if (range === "7d") {
    const weekAgo = getIstDayBounds(-6);
    return {
      fromIso: weekAgo.startIso,
      toIso: today.endIso,
      label: "Last 7 Days",
    };
  }
  const f = customFrom ? new Date(customFrom).toISOString() : today.startIso;
  const t = customTo ? new Date(customTo).toISOString() : today.endIso;
  return {
    fromIso: f,
    toIso: t,
    label: `Custom (${customFrom || "Start"} → ${customTo || "Now"})`,
  };
}

export default function DashboardPage() {
  const { isAdmin, canViewStats, hasBrand, isDualBrandOwner } = useAuth();

  const [activeTab, setActiveTab] = useState<BrandPortalTab>("la_isla_bonita");
  const [scope, setScope] = useState<ScopeMode>("range");
  const [range, setRange] = useState<DateRangeKey>("today");
  const [customFrom, setCustomFrom] = useState<string>("");
  const [customTo, setCustomTo] = useState<string>("");
  const [events, setEvents] = useState<StallEvent[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareAId, setCompareAId] = useState<string>("");
  const [compareBId, setCompareBId] = useState<string>("");
  const [compareStatsA, setCompareStatsA] = useState<BrandStatsResult | null>(null);
  const [compareStatsB, setCompareStatsB] = useState<BrandStatsResult | null>(null);
  const [partnerCount, setPartnerCount] = useState<number>(2);

  const [stats, setStats] = useState<BrandStatsResult | null>(null);
  const [topProducts, setTopProducts] = useState<BrandTopProduct[]>([]);
  const [hourly, setHourly] = useState<BrandHourlyPoint[]>([]);
  const [billers, setBillers] = useState<BrandBillerRow[]>([]);
  const [settlement, setSettlement] = useState<SettlementReportResult | null>(
    null
  );
  const [products, setProducts] = useState<Product[]>([]);
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sendingEod, setSendingEod] = useState(false);
  const [eodNotice, setEodNotice] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // Ensure LIB-only users cannot stay on restricted tabs
  useEffect(() => {
    if (activeTab === "marcelinos" && !hasBrand("marcelinos")) {
      setActiveTab("la_isla_bonita");
    }
    if (activeTab === "combined" && !isDualBrandOwner) {
      setActiveTab("la_isla_bonita");
    }
  }, [activeTab, hasBrand, isDualBrandOwner]);

  // Load events list for Event scope & Comparison
  useEffect(() => {
    if (!canViewStats) return;
    listEvents()
      .then((list) => {
        setEvents(list);
        const active = list.find((e) => e.status === "active") || list[0];
        if (active && !selectedEventId) {
          setSelectedEventId(active.id);
        }
        if (list.length >= 2) {
          if (!compareAId) setCompareAId(list[0].id);
          if (!compareBId) setCompareBId(list[1].id);
        }
      })
      .catch(() => {});
  }, [canViewStats, selectedEventId, compareAId, compareBId]);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const { fromIso, toIso, label: dateLabel } = useMemo(() => {
    if (scope === "lifetime") {
      return { fromIso: null, toIso: null, label: "Lifetime (All Time)" };
    }
    if (scope === "event") {
      return {
        fromIso: null,
        toIso: null,
        label: selectedEvent
          ? `Event: ${selectedEvent.name}`
          : "Event (Select an event)",
      };
    }
    return computeDateWindow(range, customFrom, customTo);
  }, [scope, range, customFrom, customTo, selectedEvent]);

  const activeEventFilterId =
    scope === "event" && selectedEventId ? selectedEventId : null;

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [analytics, prods, setts, settle] = await Promise.all([
        fetchBrandAnalytics(activeTab, fromIso, toIso, activeEventFilterId),
        listProducts(false),
        getSettings().catch(() => DEFAULT_SETTINGS),
        isDualBrandOwner
          ? fetchSettlementReport(fromIso, toIso, activeEventFilterId)
          : Promise.resolve(null),
      ]);
      setStats(analytics.stats);
      setTopProducts(analytics.topProducts);
      setHourly(analytics.hourly);
      setBillers(analytics.billers);
      setProducts(prods);
      setSettings(setts);
      setSettlement(settle);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load brand analytics."
      );
    } finally {
      setLoading(false);
    }
  }, [activeTab, fromIso, toIso, activeEventFilterId, isDualBrandOwner]);

  // Load Event Comparison data when compare panel is open
  useEffect(() => {
    if (!compareOpen || !compareAId || !compareBId) return;
    Promise.all([
      fetchBrandAnalytics(activeTab, null, null, compareAId),
      fetchBrandAnalytics(activeTab, null, null, compareBId),
    ])
      .then(([a, b]) => {
        setCompareStatsA(a.stats);
        setCompareStatsB(b.stats);
      })
      .catch(() => {});
  }, [compareOpen, compareAId, compareBId, activeTab]);

  useEffect(() => {
    if (!canViewStats) return;
    loadData();
  }, [canViewStats, loadData]);

  // Realtime auto-refresh when new ledger entries arrive + 60s polling
  useEffect(() => {
    if (!canViewStats) return;
    const timer = setInterval(loadData, 60_000);

    if (!isSupabaseConfigured()) return () => clearInterval(timer);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return () => clearInterval(timer);

    const ch = supabase
      .channel("dashboard-ledger-live")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "ledger_entries" },
        () => loadData()
      )
      .subscribe();

    return () => {
      clearInterval(timer);
      supabase.removeChannel(ch);
    };
  }, [canViewStats, loadData]);

  // Brand-scoped low-stock items
  const brandProducts = useMemo(() => {
    if (activeTab === "combined") return products;
    return products.filter(
      (p) => (p.brand_id || "la_isla_bonita") === activeTab
    );
  }, [products, activeTab]);

  const lowStockBrandProducts = useMemo(
    () =>
      brandProducts.filter(
        (p) =>
          (p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
          p.low_stock_threshold > 0 &&
          p.stock_qty <= p.low_stock_threshold
      ),
    [brandProducts]
  );

  const handleExportBrandCsv = () => {
    if (!stats) return;
    const rows = [
      ["Brand", activeTab],
      ["Period", dateLabel],
      ["Net Revenue", stats.net_revenue],
      ["Gross Revenue", stats.gross_revenue],
      ["Bills", stats.bill_count],
      ["Units Sold", stats.units_sold],
      ["Discounts Given", stats.total_discounts],
      ["COGS", stats.cogs],
      ["Gross Profit", stats.gross_profit],
      ["UPI Collected", stats.upi_collected],
      ["Cash Collected", stats.cash_collected],
      ["Voids/Refunds", stats.void_amount],
      [],
      ["Top Product", "SKU", "Units", "Revenue", "Profit"],
      ...topProducts.map((p) => [
        `"${p.name.replace(/"/g, '""')}"`,
        p.sku,
        p.units,
        p.revenue,
        p.profit,
      ]),
    ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `la-isla-bonita-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSendEodEmail = async () => {
    if (!stats) return;
    setSendingEod(true);
    setEodNotice(null);
    try {
      const token = await getSupabaseAccessToken();
      const res = await fetch("/api/reports/send-eod", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          to: settings.owner_email || settings.stall_email,
          stallName:
            activeTab === "marcelinos"
              ? "Marcelino's"
              : settings.stall_name || "La Isla Bonita",
          dateLabel,
          revenue: stats.net_revenue,
          billCount: stats.bill_count,
          itemsSold: stats.units_sold,
          discountsGiven: stats.total_discounts,
          upiTotal: stats.upi_collected,
          cashTotal: stats.cash_collected,
          stockLeftUnits: brandProducts.reduce((s, p) => s + p.stock_qty, 0),
          restockItems: lowStockBrandProducts.map((p) => ({
            name: p.name,
            sku: p.sku,
            stock_qty: p.stock_qty,
          })),
        }),
      });
      const data = (await res.json()) as { sent?: boolean; error?: string };
      setEodNotice(
        data.sent
          ? { type: "ok", text: "Closing report emailed successfully!" }
          : {
              type: "err",
              text: data.error || "Could not email closing report.",
            }
      );
    } catch {
      setEodNotice({
        type: "err",
        text: "Network error while sending closing report.",
      });
    } finally {
      setSendingEod(false);
    }
  };

  if (!canViewStats) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto px-4 py-16 text-center space-y-3">
          <ShieldAlert className="w-12 h-12 text-cranberry mx-auto" />
          <h1 className="font-serif text-2xl font-bold text-mahogany">
            Restricted Access
          </h1>
          <p className="text-sm text-espresso/75">
            Sales analytics, profit margins, and settlement reports are
            restricted to authorized accounts.
          </p>
        </div>
      </AppShell>
    );
  }

  const maxHourRev = Math.max(1, ...hourly.map((h) => h.revenue));
  const totalCollected = (stats?.upi_collected || 0) + (stats?.cash_collected || 0);

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Header + Brand Portal Tabs (ONLY shown if user has both brands) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              {isDualBrandOwner
                ? "Brand Analytics & Settlement"
                : "La Isla Bonita — Analytics"}
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">{dateLabel}</p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadData}
              className="p-2.5 rounded-xl bg-white border border-border-warm text-mahogany cursor-pointer"
              aria-label="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!stats) return;
                exportClosingReportPdf(
                  {
                    revenue: stats.net_revenue,
                    billCount: stats.bill_count,
                    itemsSold: stats.units_sold,
                    avgBillValue: stats.avg_bill,
                    discountsGiven: stats.total_discounts,
                    estimatedProfit: stats.gross_profit,
                    marginPercent: stats.margin_percent,
                    byPaymentMode: {
                      UPI: stats.upi_collected,
                      Cash: stats.cash_collected,
                    },
                    stockLeftUnits: brandProducts.reduce(
                      (s, p) => s + p.stock_qty,
                      0
                    ),
                    stockValueSelling: brandProducts.reduce(
                      (s, p) => s + p.stock_qty * p.selling_price,
                      0
                    ),
                    stockValueCost: brandProducts.reduce(
                      (s, p) => s + p.stock_qty * (p.cost_price ?? 0),
                      0
                    ),
                    byCategory: [],
                    byHour: hourly.map((h) => ({
                      hour: h.hour,
                      label: `${String(h.hour).padStart(2, "0")}:00`,
                      revenue: h.revenue,
                      bills: h.bills,
                    })),
                    bestSellers: topProducts.map((tp) => ({
                      productId: tp.product_id,
                      name: tp.name,
                      sku: tp.sku,
                      units: tp.units,
                      revenue: tp.revenue,
                    })),
                    zeroSaleProducts: [],
                    runOutPredictions: [],
                    topCustomers: [],
                    repeatCustomerCount: 0,
                  },
                  settings,
                  dateLabel
                );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
            >
              <FileText className="w-4 h-4 text-cranberry" />
              <span>Report PDF</span>
            </button>
            <button
              type="button"
              onClick={handleExportBrandCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
            >
              <Download className="w-4 h-4 text-pine" />
              <span>CSV</span>
            </button>
            {isAdmin && (
              <button
                type="button"
                disabled={sendingEod}
                onClick={handleSendEodEmail}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-cranberry text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                <Mail className="w-4 h-4" />
                <span>{sendingEod ? "Sending…" : "Email EOD"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Two-Portal Brand Tabs (Hidden for LIB-only users) */}
        {isDualBrandOwner && (
          <div className="grid grid-cols-3 gap-1.5 bg-white p-1.5 rounded-2xl border border-border-warm shadow-xs">
            {(
              [
                { id: "la_isla_bonita", label: "La Isla Bonita" },
                { id: "marcelinos", label: "Marcelino's" },
                { id: "combined", label: "Combined & Split" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`py-2.5 px-2 rounded-xl font-bold text-xs sm:text-sm cursor-pointer transition-colors ${
                  activeTab === t.id
                    ? "bg-mahogany text-parchment shadow-xs"
                    : "text-espresso/75 hover:bg-parchment"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {/* Step 6: Scope Selector (Lifetime | Event | Time Range) */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(
                [
                  { id: "lifetime", label: "Lifetime" },
                  { id: "event", label: "Event" },
                  { id: "range", label: "Time Range" },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setScope(s.id)}
                  className={`px-4 py-2 min-h-[40px] rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer ${
                    scope === s.id
                      ? "bg-mahogany text-parchment shadow-xs"
                      : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {events.length >= 2 && (
              <button
                type="button"
                onClick={() => setCompareOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl text-xs font-bold cursor-pointer ${
                  compareOpen
                    ? "bg-pine text-white"
                    : "bg-white border border-border-warm text-mahogany"
                }`}
              >
                <GitCompareArrows className="w-4 h-4" />
                <span>Compare 2 Events</span>
              </button>
            )}
          </div>

          {scope === "event" && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <select
                value={selectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="w-full sm:w-auto min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-white border border-border-warm text-sm font-bold text-mahogany"
              >
                {events.length === 0 ? (
                  <option value="">No events yet — start one in Settings</option>
                ) : (
                  events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name} ({ev.status === "active" ? "Active" : new Date(ev.started_at).toLocaleDateString("en-IN")})
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {scope === "range" && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {(
                  [
                    { id: "today", label: "Today" },
                    { id: "yesterday", label: "Yesterday" },
                    { id: "7d", label: "Last 7 Days" },
                    { id: "custom", label: "Custom" },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setRange(r.id)}
                    className={`px-4 py-2 min-h-[40px] rounded-full text-xs font-bold whitespace-nowrap cursor-pointer ${
                      range === r.id
                        ? "bg-cranberry text-white shadow-xs"
                        : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              {range === "custom" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-3 rounded-2xl border border-border-warm">
                  <div className="min-w-0">
                    <label className="block text-[11px] font-bold text-mahogany mb-1">
                      From
                    </label>
                    <input
                      type="datetime-local"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-sm"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-[11px] font-bold text-mahogany mb-1">
                      To
                    </label>
                    <input
                      type="datetime-local"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Side-by-Side Event Comparison */}
          {compareOpen && events.length >= 2 && (
            <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={compareAId}
                  onChange={(e) => setCompareAId(e.target.value)}
                  className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      Event A: {ev.name}
                    </option>
                  ))}
                </select>
                <select
                  value={compareBId}
                  onChange={(e) => setCompareBId(e.target.value)}
                  className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      Event B: {ev.name}
                    </option>
                  ))}
                </select>
              </div>
              {compareStatsA && compareStatsB && (
                <div className="divide-y divide-parchment-deep text-xs">
                  {(
                    [
                      ["Net Revenue", formatINR(compareStatsA.net_revenue), formatINR(compareStatsB.net_revenue)],
                      ["Paid Bills", String(compareStatsA.bill_count), String(compareStatsB.bill_count)],
                      ["Avg Bill", formatINR(compareStatsA.avg_bill), formatINR(compareStatsB.avg_bill)],
                      ["Units Sold", String(compareStatsA.units_sold), String(compareStatsB.units_sold)],
                      ["Discounts", formatINR(compareStatsA.total_discounts), formatINR(compareStatsB.total_discounts)],
                      ["Gross Profit", formatINR(compareStatsA.gross_profit), formatINR(compareStatsB.gross_profit)],
                    ] as const
                  ).map(([metric, aVal, bVal]) => (
                    <div
                      key={metric}
                      className="py-2 grid grid-cols-3 gap-2 items-center"
                    >
                      <span className="font-semibold text-espresso/75">
                        {metric}
                      </span>
                      <span className="font-bold text-mahogany text-right">
                        {aVal}
                      </span>
                      <span className="font-bold text-pine text-right">
                        {bVal}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {eodNotice && (
          <div
            className={`p-3.5 rounded-xl border text-xs sm:text-sm font-medium flex items-center gap-2 ${
              eodNotice.type === "ok"
                ? "bg-pine/10 border-pine/30 text-pine"
                : "bg-amber-50 border-amber-300 text-amber-950"
            }`}
          >
            {eodNotice.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{eodNotice.text}</span>
          </div>
        )}

        {loading || !stats ? (
          <div className="py-12 text-center text-sm text-espresso/60">
            Loading live brand ledger…
          </div>
        ) : (
          <>
            {/* KPI Grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-semibold text-espresso/65">
                  <span>Net Revenue</span>
                  <TrendingUp className="w-4 h-4 text-cranberry" />
                </div>
                <div className="text-2xl sm:text-3xl font-extrabold text-cranberry mt-1.5">
                  {formatINR(stats.net_revenue)}
                </div>
                <div className="text-[11px] text-espresso/60 mt-1">
                  Avg bill: {formatINR(stats.avg_bill)}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-semibold text-espresso/65">
                  <span>Bills &amp; Units</span>
                  <Receipt className="w-4 h-4 text-mahogany" />
                </div>
                <div className="text-2xl sm:text-3xl font-extrabold text-mahogany mt-1.5">
                  {stats.bill_count}
                </div>
                <div className="text-[11px] text-espresso/60 mt-1">
                  {stats.units_sold} units sold
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-semibold text-espresso/65">
                  <span>Gross Profit</span>
                  <Sparkles className="w-4 h-4 text-pine" />
                </div>
                <div className="text-2xl sm:text-3xl font-extrabold text-pine mt-1.5">
                  {formatINR(stats.gross_profit)}
                </div>
                <div className="text-[11px] text-espresso/60 mt-1">
                  {stats.margin_percent !== null
                    ? `${stats.margin_percent}% margin (COGS ${formatINR(stats.cogs)})`
                    : "Enter cost prices to track"}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                <div className="flex items-center justify-between text-xs font-semibold text-espresso/65">
                  <span>Discounts / Voids</span>
                  <Percent className="w-4 h-4 text-gold" />
                </div>
                <div className="text-2xl sm:text-3xl font-extrabold text-espresso mt-1.5">
                  {formatINR(stats.total_discounts)}
                </div>
                <div className="text-[11px] text-espresso/60 mt-1">
                  Voids: {stats.void_count} ({formatINR(stats.void_amount)})
                </div>
              </div>
            </div>

            {/* Partner Profit Split Banner */}
            {activeTab === "marcelinos" && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-gold/60 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-mahogany">
                    Marcelino&apos;s Profit Attribution (100% Sheetal)
                  </div>
                  <div className="text-sm text-espresso/80 mt-0.5">
                    Net earned: <strong>{formatINR(stats.net_revenue)}</strong>{" "}
                    · Gross profit:{" "}
                    <strong>{formatINR(stats.gross_profit)}</strong>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "la_isla_bonita" && (
              <div className="p-4 rounded-2xl bg-white border border-border-warm flex flex-wrap items-center justify-between gap-3 shadow-xs">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-mahogany">
                    La Isla Bonita Partner Split
                  </div>
                  <div className="text-sm text-espresso/80 mt-0.5">
                    Profit per partner ({partnerCount} equal partners):{" "}
                    <strong className="text-pine text-base">
                      {formatINR(
                        partnerCount > 0
                          ? stats.gross_profit / partnerCount
                          : stats.gross_profit
                      )}
                    </strong>{" "}
                    (Revenue per partner:{" "}
                    <strong>
                      {formatINR(
                        partnerCount > 0
                          ? stats.net_revenue / partnerCount
                          : stats.net_revenue
                      )}
                    </strong>
                    )
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-bold text-mahogany">
                  <span>Partners:</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={partnerCount}
                    onChange={(e) =>
                      setPartnerCount(
                        Math.max(1, parseInt(e.target.value || "1", 10))
                      )
                    }
                    className="w-16 px-2.5 py-1.5 rounded-xl bg-parchment border border-border-warm text-center font-bold"
                  />
                </label>
              </div>
            )}

            {/* SETTLEMENT REPORT (Combined Tab — Dual-brand owners only) */}
            {activeTab === "combined" && settlement && (
              <div className="bg-white rounded-2xl border-2 border-mahogany/25 p-5 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Scale className="w-5 h-5 text-cranberry" />
                    <h2 className="font-serif text-xl font-bold text-mahogany">
                      Settlement Report (Shared QR Reconciliation)
                    </h2>
                  </div>
                  <span className="text-xs font-bold text-pine bg-pine/10 px-3 py-1 rounded-full">
                    Cross-sell bills: {settlement.cross_sell_bills} /{" "}
                    {settlement.total_bills}
                  </span>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Earned by Brand */}
                  <div className="p-4 rounded-xl bg-parchment border border-border-warm space-y-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-mahogany">
                      1. Who Earned What (Ledger)
                    </h3>
                    {settlement.by_brand.map((b) => (
                      <div
                        key={b.brand_id}
                        className="flex items-center justify-between text-sm py-1.5 border-b border-border-warm/60 last:border-0"
                      >
                        <div>
                          <div className="font-bold text-espresso">
                            {b.brand_name}
                          </div>
                          <div className="text-[11px] text-espresso/65">
                            {b.bills} bills · Profit{" "}
                            {formatINR(b.gross_profit)}
                          </div>
                        </div>
                        <div className="font-extrabold text-base text-cranberry">
                          {formatINR(b.net_earned)}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Physically Collected per UPI Account + Cash */}
                  <div className="p-4 rounded-xl bg-parchment border border-border-warm space-y-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-mahogany">
                      2. Where the Money Landed (UPI &amp; Cash)
                    </h3>
                    {settlement.by_upi_account.map((u) => (
                      <div
                        key={`${u.account_label}-${u.vpa}`}
                        className="flex items-center justify-between text-sm py-1.5 border-b border-border-warm/60"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Smartphone className="w-4 h-4 text-pine shrink-0" />
                          <div className="min-w-0">
                            <div className="font-bold text-espresso truncate">
                              {u.account_label}
                            </div>
                            <div className="text-[11px] text-espresso/60 font-mono truncate">
                              {u.vpa || "UPI"} · {u.tx_count} tx
                            </div>
                          </div>
                        </div>
                        <div className="font-extrabold text-mahogany shrink-0">
                          {formatINR(u.total_collected)}
                        </div>
                      </div>
                    ))}
                    <div className="flex items-center justify-between text-sm py-1.5">
                      <div className="flex items-center gap-2">
                        <Banknote className="w-4 h-4 text-cranberry" />
                        <span className="font-bold text-espresso">
                          Cash Drawer
                        </span>
                      </div>
                      <span className="font-extrabold text-mahogany">
                        {formatINR(settlement.cash_collected)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Payment Split (UPI vs Cash — accurate for Split bills) + Hourly Rush Times */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                <h2 className="font-serif text-lg font-bold text-mahogany">
                  UPI vs Cash Split
                </h2>
                <div className="space-y-3">
                  {(
                    [
                      {
                        label: "UPI",
                        amt: stats.upi_collected,
                        color: "bg-pine",
                      },
                      {
                        label: "Cash",
                        amt: stats.cash_collected,
                        color: "bg-cranberry",
                      },
                    ] as const
                  ).map((row) => {
                    const pct =
                      totalCollected > 0 ? (row.amt / totalCollected) * 100 : 0;
                    return (
                      <div key={row.label} className="space-y-1">
                        <div className="flex justify-between text-xs font-bold">
                          <span>{row.label}</span>
                          <span className="text-mahogany">
                            {formatINR(row.amt)} ({pct.toFixed(0)}%)
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full bg-parchment-deep overflow-hidden">
                          <div
                            className={`h-full rounded-full ${row.color}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                <h2 className="font-serif text-lg font-bold text-mahogany flex items-center gap-2">
                  <Clock className="w-4 h-4 text-cranberry" />
                  <span>Sales by Hour (IST)</span>
                </h2>
                {hourly.length === 0 ? (
                  <p className="text-xs text-espresso/60 py-6 text-center">
                    No sales recorded in this period yet.
                  </p>
                ) : (
                  <div className="flex items-end gap-2 h-36 pt-4 overflow-x-auto">
                    {hourly.map((h) => {
                      const h12 = h.hour % 12 === 0 ? 12 : h.hour % 12;
                      const ampm = h.hour < 12 ? "AM" : "PM";
                      return (
                        <div
                          key={h.hour}
                          className="flex-1 min-w-[40px] flex flex-col items-center gap-1 h-full justify-end"
                        >
                          <span className="text-[10px] font-bold text-mahogany">
                            {formatINR(h.revenue)}
                          </span>
                          <div
                            className="w-full rounded-t-lg bg-cranberry/85"
                            style={{
                              height: `${Math.max(10, (h.revenue / maxHourRev) * 100)}%`,
                            }}
                          />
                          <span className="text-[10px] font-semibold text-espresso/70">
                            {h12}
                            {ampm}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Best Sellers + Sales by Biller */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-2.5 shadow-xs">
                <h2 className="font-serif text-lg font-bold text-mahogany">
                  Best Sellers
                </h2>
                {topProducts.length === 0 ? (
                  <p className="text-xs text-espresso/60 py-4">No sales yet.</p>
                ) : (
                  <div className="divide-y divide-parchment-deep text-xs">
                    {topProducts.slice(0, 10).map((p, idx) => (
                      <div
                        key={p.product_id}
                        className="py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-espresso truncate">
                            {idx + 1}. {p.name}
                          </div>
                          <div className="text-espresso/60 font-mono">
                            {p.sku} · {p.units} sold
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-extrabold text-cranberry">
                            {formatINR(p.revenue)}
                          </div>
                          <div className="text-[11px] text-pine font-semibold">
                            Profit {formatINR(p.profit)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-2.5 shadow-xs">
                <h2 className="font-serif text-lg font-bold text-mahogany flex items-center gap-2">
                  <Users className="w-4 h-4 text-mahogany" />
                  <span>Sales by Biller</span>
                </h2>
                {billers.length === 0 ? (
                  <p className="text-xs text-espresso/60 py-4">No sales yet.</p>
                ) : (
                  <div className="divide-y divide-parchment-deep text-xs">
                    {billers.map((b) => (
                      <div
                        key={b.biller_name}
                        className="py-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-bold text-espresso">
                            {b.biller_name}
                          </div>
                          <div className="text-espresso/60">
                            {b.bills} bills · Discounts{" "}
                            {formatINR(b.discounts)}
                          </div>
                        </div>
                        <div className="font-extrabold text-mahogany">
                          {formatINR(b.revenue)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
