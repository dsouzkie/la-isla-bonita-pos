import React, { useCallback, useEffect, useState } from "react";
import {
  LayoutDashboard,
  Clock,
  CheckCircle2,
  Search,
  BarChart3,
  LogOut,
  Download,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
  Printer,
  ZoomIn,
  X,
} from "lucide-react";
import { formatINR } from "../config/catalog";
import { sendPreorderVerifiedEmail, supabase } from "../lib/api";

const EVENT_MAPS_URL = "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7";

function buildAdminVerifiedWhatsAppUrl(o: {
  customer_phone: string;
  customer_name: string;
  order_id: string;
  pickup_pin: string;
  items: { product_name: string; qty: number }[];
  advance_amount: number;
  balance_amount: number;
}): string {
  const digits = o.customer_phone.replace(/\D/g, "").slice(-10);
  const itemsText = o.items
    .map((it) => `${it.product_name} × ${it.qty}`)
    .join(", ");
  const msg = [
    `Hi ${o.customer_name}! 🎄`,
    ``,
    `Your cake pre-order *${o.order_id}* with *La Isla Bonita × Marcelino's* has been *successfully verified*! ✅`,
    ``,
    `🔑 *Your 4-Digit Pickup PIN:* *${o.pickup_pin}*`,
    ``,
    `📍 *Pickup Details:*`,
    `• Stall: La Isla Bonita Stall`,
    `• Event: Jingle Rock 2026`,
    `• Date: 18 December 2026`,
    `• Venue: St. John's Medical College and Hospital`,
    `• Google Maps: ${EVENT_MAPS_URL}`,
    ``,
    `🍰 *Order:* ${itemsText}`,
    `✅ 20% Advance Paid: ${formatINR(o.advance_amount)}`,
    `💳 Balance Due at Pickup: *${formatINR(o.balance_amount)}*`,
    ``,
    `Just tell us your 4-digit PIN at our stall to collect your order!`,
    `Wishing you a joyful Merry Christmas! ✨`,
    `— La Isla Bonita (+91 7829000325)`,
  ].join("\n");
  return `https://wa.me/91${digits}?text=${encodeURIComponent(msg)}`;
}

type AdminTab = "dashboard" | "pending" | "approved" | "search" | "analytics";

interface OrderRecord {
  id: string;
  order_id: string;
  created_at: string;
  status: string;
  pickup_status?: string;
  pickup_pin: string;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  notes?: string;
  total: number;
  advance_amount: number;
  balance_amount: number;
  upi_txn_id?: string;
  screenshot_url?: string;
  duplicate_flag?: string;
  reject_reason?: string;
  reminder_sent_at?: string;
  items: {
    sku: string;
    product_name: string;
    size_label: string;
    qty: number;
    unit_price: number;
    line_total: number;
  }[];
}

interface AnalyticsData {
  counts: {
    total: number;
    pending: number;
    approved: number;
    completed: number;
    rejected: number;
  };
  revenue: {
    advances_collected: number;
    expected_balance: number;
    total_expected: number;
  };
  by_sku: {
    sku: string;
    name: string;
    size_label: string;
    stock_qty: number;
    committed: number;
    units: number;
    revenue: number;
    cost: number;
    profit: number;
  }[];
}

const REJECT_REASONS = [
  "Screenshot unclear or cropped",
  "Amount paid does not match 20% advance",
  "Payment not received in bank/UPI",
  "Duplicate payment screenshot / UTR",
  "Other",
];

export function AdminPortal() {
  const [adminUser, setAdminUser] = useState<{ email: string; name: string } | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<AdminTab>("pending");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [pending, setPending] = useState<OrderRecord[]>([]);
  const [approved, setApproved] = useState<OrderRecord[]>([]);
  const [justApproved, setJustApproved] = useState<OrderRecord | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<OrderRecord[]>([]);

  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<OrderRecord | null>(null);
  const [rejectReason, setRejectReason] = useState(REJECT_REASONS[0]);

  const verifyAdminSession = useCallback(async () => {
    setCheckingAuth(true);
    try {
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) {
        setAdminUser(null);
        return;
      }
      const { data: profile } = await supabase
        .from("users")
        .select("full_name, email, role, is_active")
        .eq("id", authData.user.id)
        .maybeSingle();

      if (!profile || profile.role !== "admin" || !profile.is_active) {
        await supabase.auth.signOut();
        setAdminUser(null);
        setLoginErr("Admin account required. Team Members should use the main POS Pickup tab.");
        return;
      }
      setAdminUser({
        email: profile.email || authData.user.email || "",
        name: profile.full_name || "Admin",
      });
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    verifyAdminSession();
  }, [verifyAdminSession]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr(null);
    setLoggingIn(true);
    try {
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInErr) throw new Error(signInErr.message);
      await verifyAdminSession();
      setPassword("");
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : "Login failed.");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setAdminUser(null);
  };

  const loadTab = useCallback(async () => {
    if (!adminUser) return;
    setLoading(true);
    setError(null);
    try {
      if (tab === "dashboard" || tab === "analytics") {
        const { data, error: err } = await supabase.rpc("admin_preorder_analytics");
        if (err) throw new Error(err.message);
        setAnalytics(data as AnalyticsData);
      }
      if (tab === "pending") {
        const { data, error: err } = await supabase.rpc(
          "admin_list_jingle_rock_preorders",
          { p_approval_status: "PENDING_VERIFICATION", p_query: "" }
        );
        if (err) throw new Error(err.message);
        setPending((data as OrderRecord[]) ?? []);
      }
      if (tab === "approved") {
        const { data, error: err } = await supabase.rpc(
          "admin_list_jingle_rock_preorders",
          { p_approval_status: "APPROVED", p_query: "" }
        );
        if (err) throw new Error(err.message);
        setApproved((data as OrderRecord[]) ?? []);
      }
      if (tab === "search") {
        const { data, error: err } = await supabase.rpc(
          "admin_list_jingle_rock_preorders",
          { p_approval_status: null, p_query: searchQuery }
        );
        if (err) throw new Error(err.message);
        setSearchResults((data as OrderRecord[]) ?? []);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load data. Ensure migration 005_jingle_rock_preorders.sql is applied."
      );
    } finally {
      setLoading(false);
    }
  }, [adminUser, tab, searchQuery]);

  useEffect(() => {
    if (adminUser) loadTab();
  }, [adminUser, loadTab]);

  const exportApprovedCsv = () => {
    const headers = [
      "Order ID",
      "PIN",
      "Customer",
      "Phone",
      "Items",
      "Total",
      "Advance Paid",
      "Balance Due",
    ];
    const rows = [
      headers.join(","),
      ...approved.map((o) =>
        [
          o.order_id,
          o.pickup_pin,
          `"${(o.customer_name || "").replace(/"/g, '""')}"`,
          o.customer_phone,
          `"${o.items.map((i) => `${i.sku} x${i.qty}`).join("; ")}"`,
          o.total,
          o.advance_amount,
          o.balance_amount,
        ].join(",")
      ),
    ];
    const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "jingle-rock-approved-preorders.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-cream flex items-center justify-center text-mahogany font-serif">
        Checking Admin session…
      </div>
    );
  }

  if (!adminUser) {
    return (
      <div className="min-h-screen bg-cream dark:bg-[#16100f] flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="bg-white dark:bg-[#221716] w-full max-w-sm rounded-3xl border border-border-warm dark:border-white/10 p-6 space-y-4 shadow-xl"
        >
          <div className="text-center space-y-2">
            <img
              src="/images/la-isla-bonita.png"
              alt="La Isla Bonita"
              className="w-16 h-16 rounded-full mx-auto border-2 border-gold bg-cream"
            />
            <h1 className="font-serif text-2xl font-bold text-mahogany dark:text-gold">
              Pre-Order Admin Approval
            </h1>
            <p className="text-xs opacity-70">
              Sign in with your Supabase Admin email &amp; password. Approved
              orders automatically appear in your POS Pickup tab!
            </p>
          </div>

          {loginErr && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold">
              {loginErr}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold mb-1">Admin Email</label>
            <input
              type="email"
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-base"
            />
          </div>

          <div>
            <label className="block text-xs font-bold mb-1">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-base"
            />
          </div>

          <button
            type="submit"
            disabled={loggingIn}
            className="w-full py-3.5 min-h-[48px] rounded-xl bg-mahogany hover:bg-wine text-cream font-extrabold text-sm shadow-md cursor-pointer disabled:opacity-50"
          >
            {loggingIn ? "Signing in…" : "Sign In as Admin"}
          </button>

          <a
            href="/"
            className="block text-center text-xs font-bold text-wine dark:text-gold underline"
          >
            ← Back to Customer Pre-Order Site
          </a>
        </form>
      </div>
    );
  }

  const navItems: {
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: "pending", label: "Pending Approvals", icon: Clock },
    { id: "approved", label: "Approved (In POS)", icon: CheckCircle2 },
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "search", label: "Search All", icon: Search },
    { id: "analytics", label: "Profit & Analytics", icon: BarChart3 },
  ];

  const totalRevenue =
    analytics?.by_sku.reduce((s, r) => s + Number(r.revenue || 0), 0) ?? 0;
  const totalProfit =
    analytics?.by_sku.reduce((s, r) => s + Number(r.profit || 0), 0) ?? 0;

  return (
    <div className="min-h-screen bg-cream dark:bg-[#16100f] text-espresso dark:text-[#f7efe6] pb-20">
      <header className="sticky top-0 z-30 bg-mahogany text-cream px-3 py-2.5 shadow-md">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="w-5 h-5 text-gold shrink-0" />
            <div className="min-w-0">
              <div className="font-serif font-bold text-base truncate">
                Pre-Order Admin (Supabase Connected)
              </div>
              <div className="text-[10px] text-gold uppercase tracking-wider truncate">
                {adminUser.name} · Approving sends directly to POS Pickup
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadTab}
              className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center cursor-pointer"
              aria-label="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 h-10 rounded-xl bg-white/10 hover:bg-wine text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      <nav className="bg-white dark:bg-[#221716] border-b border-border-warm dark:border-white/10 px-3 py-2 overflow-x-auto">
        <div className="max-w-5xl mx-auto flex items-center gap-1.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setNotice(null);
                  setError(null);
                  setTab(item.id);
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer ${
                  tab === item.id
                    ? "bg-mahogany text-cream shadow-xs"
                    : "bg-cream dark:bg-white/5 text-espresso/80 dark:text-white/80"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <main className="max-w-5xl mx-auto px-3 sm:px-4 pt-5 space-y-4">
        {error && (
          <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm font-bold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {justApproved && (
          <div className="p-4 rounded-2xl bg-[#25D366]/12 border-2 border-[#25D366]/50 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs sm:text-sm">
              <div className="font-extrabold text-pine dark:text-emerald-300">
                ✅ {justApproved.order_id} verified &amp; confirmation email sent!
              </div>
              <div className="opacity-75">
                PIN <strong className="font-mono">{justApproved.pickup_pin}</strong> ·{" "}
                {justApproved.customer_name} ({justApproved.customer_phone})
              </div>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={buildAdminVerifiedWhatsAppUrl(justApproved)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-extrabold text-xs sm:text-sm shadow-sm"
              >
                <span>💬 Send Verified on WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => setJustApproved(null)}
                className="p-2 rounded-xl border border-border-warm bg-white dark:bg-white/10 text-xs cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-2xl bg-pine/15 border border-pine/30 text-pine dark:text-emerald-300 text-xs sm:text-sm font-bold">
            {notice}
          </div>
        )}

        {/* PENDING APPROVALS */}
        {tab === "pending" && (
          <div className="space-y-3">
            <h2 className="font-serif text-xl font-bold text-mahogany dark:text-gold">
              Pending Payment Verification ({pending.length})
            </h2>
            {pending.length === 0 ? (
              <div className="p-8 bg-white dark:bg-[#221716] rounded-2xl border border-border-warm text-center text-sm opacity-70">
                All caught up — no pending payment screenshots!
              </div>
            ) : (
              pending.map((o) => (
                <div
                  key={o.id}
                  className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-4 space-y-3 shadow-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-base">
                        {o.customer_name}{" "}
                        <span className="font-mono text-xs opacity-65">
                          ({o.order_id} · PIN {o.pickup_pin})
                        </span>
                      </div>
                      <div className="text-xs opacity-75">
                        {o.customer_phone} · {o.customer_email}
                      </div>
                      {o.upi_txn_id && (
                        <div className="text-xs font-mono mt-0.5">
                          UTR: <strong>{o.upi_txn_id}</strong>
                        </div>
                      )}
                    </div>
                    <div className="text-right">
                      <div className="text-lg font-extrabold text-pine dark:text-emerald-300">
                        Advance: {formatINR(o.advance_amount)}
                      </div>
                      <div className="text-xs opacity-70">
                        Total: {formatINR(o.total)} · Balance:{" "}
                        {formatINR(o.balance_amount)}
                      </div>
                    </div>
                  </div>

                  {o.duplicate_flag && (
                    <div className="p-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold">
                      ⚠️ Flag: {o.duplicate_flag} — verify bank statement carefully!
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-cream dark:bg-white/5 text-xs space-y-1">
                    {o.items.map((it, idx) => (
                      <div key={idx} className="flex justify-between">
                        <span>
                          {it.product_name} ({it.size_label}) × {it.qty}
                        </span>
                        <span className="font-bold">{formatINR(it.line_total)}</span>
                      </div>
                    ))}
                  </div>

                  {o.screenshot_url && (
                    <button
                      type="button"
                      onClick={() => setZoomImage(o.screenshot_url!)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-xl bg-cream-deep dark:bg-white/10 text-xs font-bold cursor-pointer"
                    >
                      <ZoomIn className="w-4 h-4" />
                      <span>Open Payment Screenshot Full-Screen</span>
                    </button>
                  )}

                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={async () => {
                        const { error: err } = await supabase.rpc(
                          "admin_approve_preorder",
                          { p_id: o.id }
                        );
                        if (err) {
                          setError(err.message);
                          return;
                        }
                        sendPreorderVerifiedEmail({
                          to: o.customer_email || "",
                          orderId: o.order_id,
                          pickupPin: o.pickup_pin,
                          customerName: o.customer_name,
                          items: o.items.map((it) => ({
                            name: it.product_name,
                            size_label: it.size_label,
                            qty: it.qty,
                            line_total: it.line_total,
                          })),
                          discountedTotal: o.total,
                          advancePaid: o.advance_amount,
                          balanceDue: o.balance_amount,
                        }).catch(() => {});
                        setJustApproved(o);
                        setNotice(
                          `✅ Verified ${o.order_id} (PIN ${o.pickup_pin}) — confirmation email sent & now live in your POS Pickup tab!`
                        );
                        loadTab();
                      }}
                      className="flex-1 py-3 min-h-[48px] rounded-xl bg-pine text-white font-bold text-sm cursor-pointer"
                    >
                      ✅ Approve → Send to POS Pickup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRejectTarget(o);
                        setRejectReason(REJECT_REASONS[0]);
                      }}
                      className="flex-1 py-3 min-h-[48px] rounded-xl bg-red-600 text-white font-bold text-sm cursor-pointer"
                    >
                      ❌ Reject
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* APPROVED (LIVE IN POS PICKUP TAB) */}
        {tab === "approved" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-bold text-mahogany dark:text-gold">
                Approved Pre-Orders Ready for POS Pickup ({approved.length})
              </h2>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={exportApprovedCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-xl bg-white dark:bg-white/10 border border-border-warm text-xs font-bold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-xl bg-white dark:bg-white/10 border border-border-warm text-xs font-bold cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Pick List</span>
                </button>
              </div>
            </div>

            {approved.map((o) => (
              <div
                key={o.id}
                className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-4 space-y-2"
              >
                <div className="flex justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm">
                      {o.customer_name}{" "}
                      <span className="font-mono text-xs opacity-65">
                        ({o.order_id} · PIN {o.pickup_pin})
                      </span>
                    </div>
                    <div className="text-xs opacity-70">
                      {o.customer_phone} · {o.customer_email}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-extrabold text-wine dark:text-gold">
                      Balance: {formatINR(o.balance_amount)}
                    </div>
                    <div className="text-[11px] opacity-65">
                      Advance Paid: {formatINR(o.advance_amount)}
                    </div>
                  </div>
                </div>
                <div className="text-xs opacity-80">
                  {o.items
                    .map((i) => `${i.product_name} (${i.size_label}) × ${i.qty}`)
                    .join(" · ")}
                </div>
                <div className="pt-1 flex flex-wrap gap-2">
                  <a
                    href={buildAdminVerifiedWhatsAppUrl(o)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-xs shadow-xs"
                  >
                    <span>💬 Send Verified on WhatsApp</span>
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* DASHBOARD & ANALYTICS */}
        {(tab === "dashboard" || tab === "analytics") && analytics && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              {(
                [
                  ["Total", analytics.counts.total],
                  ["Pending", analytics.counts.pending],
                  ["Approved", analytics.counts.approved],
                  ["Completed", analytics.counts.completed],
                  ["Rejected", analytics.counts.rejected],
                ] as const
              ).map(([label, val]) => (
                <div
                  key={label}
                  className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-3.5"
                >
                  <div className="text-[11px] font-bold uppercase opacity-65">
                    {label}
                  </div>
                  <div className="text-2xl font-extrabold text-mahogany dark:text-gold mt-0.5">
                    {val}
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4">
                <div className="text-xs opacity-65">Advances Collected</div>
                <div className="text-xl font-extrabold text-pine dark:text-emerald-300">
                  {formatINR(analytics.revenue.advances_collected)}
                </div>
              </div>
              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4">
                <div className="text-xs opacity-65">Expected Balance at Pickup</div>
                <div className="text-xl font-extrabold text-wine dark:text-gold">
                  {formatINR(analytics.revenue.expected_balance)}
                </div>
              </div>
              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4">
                <div className="text-xs opacity-65">Approved Revenue</div>
                <div className="text-xl font-extrabold">{formatINR(totalRevenue)}</div>
              </div>
              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4">
                <div className="text-xs opacity-65">Admin Profit (after COGS)</div>
                <div className="text-xl font-extrabold text-pine dark:text-emerald-300">
                  {formatINR(totalProfit)}
                </div>
              </div>
            </div>

            <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4 space-y-2 text-xs">
              <h3 className="font-serif text-base font-bold text-mahogany dark:text-gold">
                Per-SKU Committed vs Live POS Stock &amp; Profit
              </h3>
              {analytics.by_sku.map((s) => (
                <div
                  key={s.sku}
                  className="py-2.5 border-t border-border-warm dark:border-white/10 flex flex-wrap justify-between gap-2"
                >
                  <div>
                    <strong>{s.name}</strong> ({s.size_label}) ·{" "}
                    <span className="font-mono">{s.sku}</span>
                  </div>
                  <div className="text-right">
                    <span>
                      Committed: <strong>{s.committed}</strong> / POS Stock:{" "}
                      <strong>{s.stock_qty}</strong>
                    </span>
                    <span className="ml-3 text-pine dark:text-emerald-300 font-bold">
                      Profit: {formatINR(s.profit)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SEARCH ALL */}
        {tab === "search" && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                loadTab();
              }}
              className="flex gap-2"
            >
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search phone, name, 4-digit PIN, or Order ID…"
                className="flex-1 min-w-0 min-h-[48px] px-3.5 rounded-xl bg-white dark:bg-[#221716] border border-border-warm text-base"
              />
              <button
                type="submit"
                className="px-4 min-h-[48px] rounded-xl bg-mahogany text-cream text-xs font-bold cursor-pointer shrink-0"
              >
                Search
              </button>
            </form>

            {searchResults.map((o) => (
              <div
                key={o.id}
                className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm p-4 space-y-2 text-xs"
              >
                <div className="flex justify-between gap-2">
                  <div>
                    <strong className="text-sm">{o.customer_name}</strong> ({o.order_id}) · PIN{" "}
                    <strong className="font-mono">{o.pickup_pin}</strong>
                    <div>
                      {o.customer_phone} · {o.customer_email}
                    </div>
                  </div>
                  <span className="px-2.5 py-1 h-fit rounded-full bg-cream-deep font-extrabold">
                    {o.status}
                  </span>
                </div>
                <div>
                  Total {formatINR(o.total)} · Advance {formatINR(o.advance_amount)} · Balance{" "}
                  {formatINR(o.balance_amount)}
                </div>
                {o.screenshot_url && (
                  <button
                    type="button"
                    onClick={() => setZoomImage(o.screenshot_url!)}
                    className="underline font-bold text-wine dark:text-gold cursor-pointer"
                  >
                    View Screenshot
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </main>

      {zoomImage && (
        <div
          onClick={() => setZoomImage(null)}
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
        >
          <button
            type="button"
            className="fixed top-4 right-4 w-11 h-11 rounded-full bg-white/20 text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={zoomImage}
            alt="Payment screenshot"
            className="max-w-full max-h-[90vh] object-contain rounded-xl"
          />
        </div>
      )}

      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#221716] w-full max-w-sm rounded-3xl p-5 space-y-4">
            <h3 className="font-serif text-lg font-bold text-red-700">
              Reject {rejectTarget.order_id}?
            </h3>
            <select
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="w-full min-h-[48px] px-3 rounded-xl bg-cream dark:bg-white/5 border border-border-warm text-sm"
            >
              {REJECT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="flex-1 py-3 min-h-[44px] rounded-xl bg-cream-deep text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { error: err } = await supabase.rpc(
                    "admin_reject_preorder",
                    { p_id: rejectTarget.id, p_reason: rejectReason }
                  );
                  if (err) {
                    setError(err.message);
                    return;
                  }
                  setNotice(`Rejected ${rejectTarget.order_id}.`);
                  setRejectTarget(null);
                  loadTab();
                }}
                className="flex-1 py-3 min-h-[44px] rounded-xl bg-red-600 text-white text-xs font-bold cursor-pointer"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
