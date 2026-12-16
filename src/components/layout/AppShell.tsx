"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Package,
  QrCode,
  ScanBarcode,
  Boxes,
  BarChart3,
  Settings,
  LogOut,
  ShieldCheck,
  User,
  Sparkles,
  Zap,
  Receipt,
  MessageSquare,
  MoreHorizontal,
  X,
  CalendarCheck,
  CalendarRange,
  ClipboardCheck,
  Flame,
  Monitor,
  AlertTriangle,
  MailWarning,
  Bell,
} from "lucide-react";
import { useAuth } from "@/lib/auth/auth-context";
import { getActiveEvent, type StallEvent } from "@/lib/repositories/events";
import { countOpenPendingOrders } from "@/lib/repositories/pending-orders";
import {
  listEmailQueue,
  listInvoices,
  sendAndTrackInvoiceEmail,
} from "@/lib/repositories/invoices";
import { getSettings } from "@/lib/repositories/settings";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { FeedbackWidget } from "@/components/feedback/FeedbackWidget";
import { OfflineSyncManager } from "@/components/pwa/OfflineSyncManager";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
  statsAccess?: boolean;
  laptopOnly?: boolean;
}

const DESKTOP_NAV: NavItem[] = [
  { href: "/pos", label: "POS", icon: ScanBarcode },
  { href: "/preorders", label: "Pre-Orders", icon: CalendarCheck },
  { href: "/quick-pay", label: "Quick Pay", icon: Zap },
  { href: "/invoices", label: "Invoices", icon: Receipt },
  { href: "/products", label: "Products", icon: Package },
  { href: "/deals", label: "Day Deals", icon: Flame },
  { href: "/labels", label: "Labels", icon: QrCode, laptopOnly: true },
  { href: "/display", label: "Customer Screen", icon: Monitor, laptopOnly: true },
  { href: "/inventory", label: "Stock", icon: Boxes },
  { href: "/dashboard", label: "Stats", icon: BarChart3, statsAccess: true },
  {
    href: "/staff-transactions",
    label: "Team Transactions",
    icon: ClipboardCheck,
    adminOnly: true,
  },
  {
    href: "/feedback",
    label: "Feedback",
    icon: MessageSquare,
    adminOnly: true,
  },
  { href: "/settings", label: "Settings", icon: Settings, adminOnly: true },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, loading, isDemoMode, isAdmin, canViewStats, signOut } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [moreOpen, setMoreOpen] = useState(false);
  const [activeEvent, setActiveEvent] = useState<StallEvent | null>(null);
  const [eventLoaded, setEventLoaded] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [unsentEmailCount, setUnsentEmailCount] = useState(0);
  const [adminAlerts, setAdminAlerts] = useState<
    { id: string; title: string; message: string; created_at: string }[]
  >([]);

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, user, router]);

  useEffect(() => {
    if (!user || isDemoMode) {
      setEventLoaded(true);
      return;
    }
    let mounted = true;
    const refresh = () => {
      getActiveEvent()
        .then((ev) => {
          if (mounted) {
            setActiveEvent(ev);
            setEventLoaded(true);
          }
        })
        .catch(() => {
          if (mounted) setEventLoaded(true);
        });
    };
    refresh();

    if (!isSupabaseConfigured()) return () => { mounted = false; };
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return () => { mounted = false; };

    const ch = supabase
      .channel("appshell-active-event")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "events" },
        refresh
      )
      .subscribe();

    return () => {
      mounted = false;
      supabase.removeChannel(ch);
    };
  }, [user, isDemoMode]);

  // Step 5: Live Admin badge for open pending orders needing review
  useEffect(() => {
    if (!user || !isAdmin || isDemoMode) {
      setPendingCount(0);
      return;
    }
    let mounted = true;
    const refreshPending = () => {
      countOpenPendingOrders()
        .then((c) => {
          if (mounted) setPendingCount(c);
        })
        .catch(() => {});
    };
    refreshPending();
    const timer = window.setInterval(refreshPending, 60000);

    if (!isSupabaseConfigured()) {
      return () => {
        mounted = false;
        window.clearInterval(timer);
      };
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      return () => {
        mounted = false;
        window.clearInterval(timer);
      };
    }
    const ch = supabase
      .channel("appshell-pending-orders")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pending_orders" },
        refreshPending
      )
      .subscribe();

    return () => {
      mounted = false;
      window.clearInterval(timer);
      supabase.removeChannel(ch);
    };
  }, [user, isAdmin, isDemoMode]);

  // Step 9 #1: On Admin load, check & auto-retry failed/unsent invoice emails + show badge
  useEffect(() => {
    if (!user || !isAdmin || isDemoMode || !isSupabaseConfigured()) {
      setUnsentEmailCount(0);
      return;
    }
    let mounted = true;
    (async () => {
      try {
        const [queue, invs] = await Promise.all([
          listEmailQueue(),
          listInvoices(),
        ]);
        const sentIds = new Set(
          queue.filter((q) => q.status === "sent" && q.invoice_id).map((q) => q.invoice_id!)
        );
        const unsentInvoices = invs.filter(
          (i) =>
            i.payment_status === "paid" &&
            i.customer_email &&
            !sentIds.has(i.id)
        );
        if (mounted) setUnsentEmailCount(unsentInvoices.length);

        // Silently retry up to 3 unsent emails once per browser session
        const retryKey = "lib_admin_email_retry_ran_v1";
        if (
          unsentInvoices.length > 0 &&
          typeof window !== "undefined" &&
          !window.sessionStorage.getItem(retryKey) &&
          navigator.onLine
        ) {
          window.sessionStorage.setItem(retryKey, "1");
          const settings = await getSettings();
          let remaining = unsentInvoices.length;
          for (const inv of unsentInvoices.slice(0, 3)) {
            const res = await sendAndTrackInvoiceEmail(inv, settings);
            if (res.sent) remaining = Math.max(0, remaining - 1);
          }
          if (mounted) setUnsentEmailCount(remaining);
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      mounted = false;
    };
  }, [user, isAdmin, isDemoMode]);

  // Live Admin notifications (e.g., when a Team Member sets or stops a Day Deal)
  useEffect(() => {
    if (!user || !isAdmin || isDemoMode || !isSupabaseConfigured()) {
      setAdminAlerts([]);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let mounted = true;
    const loadAlerts = async () => {
      const { data } = await supabase
        .from("admin_notifications")
        .select("id, title, message, created_at")
        .eq("is_read", false)
        .order("created_at", { ascending: false })
        .limit(5);
      if (mounted && data) {
        setAdminAlerts(
          data as { id: string; title: string; message: string; created_at: string }[]
        );
      }
    };
    loadAlerts();
    const ch = supabase
      .channel("appshell-admin-notifications")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "admin_notifications" },
        loadAlerts
      )
      .subscribe();
    return () => {
      mounted = false;
      supabase.removeChannel(ch);
    };
  }, [user, isAdmin, isDemoMode]);

  const dismissAdminAlert = async (alertId: string) => {
    setAdminAlerts((prev) => prev.filter((a) => a.id !== alertId));
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      await supabase
        .from("admin_notifications")
        .update({ is_read: true })
        .eq("id", alertId);
    }
  };

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  if (loading || !user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-parchment gap-4">
        <img
          src="/assets/brands/la-isla-bonita.png"
          alt="La Isla Bonita"
          className="w-24 h-24 rounded-full shadow-md border-2 border-gold/60 bg-parchment object-cover"
        />
        <p className="text-mahogany font-serif text-lg animate-pulse">
          Loading La Isla Bonita…
        </p>
      </div>
    );
  }

  const visibleDesktopNav = DESKTOP_NAV.filter(
    (item) =>
      (!item.adminOnly || isAdmin) && (!item.statsAccess || canViewStats)
  );

  // Phase 8 & B-30: 4 primary tabs + More sheet (NO Labels on phones)
  const primaryMobileTabs: NavItem[] = [
    { href: "/pos", label: "POS", icon: ScanBarcode },
    { href: "/inventory", label: "Stock", icon: Boxes },
    canViewStats
      ? { href: "/dashboard", label: "Stats", icon: BarChart3 }
      : { href: "/quick-pay", label: "Quick Pay", icon: Zap },
    { href: "/invoices", label: "Invoices", icon: Receipt },
  ];

  const moreSheetItems: NavItem[] = [
    { href: "/preorders", label: "Pre-Orders", icon: CalendarCheck },
    { href: "/deals", label: "Day Deals", icon: Flame },
    ...(canViewStats ? [{ href: "/quick-pay", label: "Quick Pay", icon: Zap }] : []),
    { href: "/products", label: "Products", icon: Package },
    ...(isAdmin
      ? [
          {
            href: "/staff-transactions",
            label: "Team Transactions",
            icon: ClipboardCheck,
          },
          { href: "/feedback", label: "Feedback", icon: MessageSquare },
          { href: "/settings", label: "Settings", icon: Settings },
        ]
      : []),
  ];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-parchment">
      {/* Laptop / Desktop Sidebar (>= 1024px) */}
      <aside className="no-print hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-mahogany text-parchment shadow-xl z-30">
        <div className="p-5 border-b border-white/15 flex items-center gap-3">
          <img
            src="/assets/brands/la-isla-bonita.png"
            alt="La Isla Bonita Logo"
            className="w-13 h-13 object-cover rounded-full border-2 border-gold/80 shadow-sm bg-parchment shrink-0"
          />
          <div className="min-w-0">
            <h1 className="font-serif text-xl font-bold tracking-wide text-parchment leading-tight truncate">
              La Isla Bonita
            </h1>
            <p className="text-[11px] text-gold/95 tracking-wide uppercase mt-0.5 truncate">
              Cakes &amp; Gifts POS
            </p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1.5 overflow-y-auto">
          {visibleDesktopNav.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.href}/`);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 px-4 py-3 rounded-xl font-medium transition-all ${
                  active
                    ? "bg-cranberry text-white shadow-md"
                    : "text-parchment/85 hover:bg-white/10 hover:text-white"
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="flex-1 truncate">{item.label}</span>
                {item.href === "/staff-transactions" && pendingCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-cranberry text-white text-[11px] font-extrabold">
                    {pendingCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/15 space-y-3">
          {isDemoMode && (
            <div className="flex items-center gap-2 text-xs bg-gold/20 text-parchment px-3 py-2 rounded-lg border border-gold/40">
              <Sparkles className="w-4 h-4 text-gold shrink-0" />
              <span>Local Dev Demo</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{user.full_name}</p>
              <span className="inline-flex items-center gap-1 text-xs text-gold">
                {isAdmin ? (
                  <ShieldCheck className="w-3.5 h-3.5" />
                ) : (
                  <User className="w-3.5 h-3.5" />
                )}
                {isAdmin ? "Admin" : "Team Member"}
              </span>
            </div>
            <button
              onClick={() => signOut()}
              title="Sign out"
              className="p-2.5 rounded-xl bg-white/10 hover:bg-cranberry text-parchment transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col lg:pl-64 min-h-screen">
        {/* Mobile / Tablet Top Header (< 1024px) */}
        <header className="no-print lg:hidden sticky top-0 z-30 bg-mahogany text-parchment px-4 py-2.5 shadow-md flex items-center justify-between">
          <Link href="/pos" className="flex items-center gap-2.5">
            <img
              src="/assets/brands/la-isla-bonita.png"
              alt="La Isla Bonita"
              className="w-10 h-10 object-cover rounded-full border border-gold/80 bg-parchment"
            />
            <div>
              <div className="font-serif font-bold text-lg leading-none">
                La Isla Bonita
              </div>
              <div className="text-[10px] text-gold/95 uppercase tracking-wider mt-0.5 flex items-center gap-1.5">
                <span>{isAdmin ? "Admin" : "Team Member"}</span>
                {isDemoMode && <span>· Demo</span>}
              </div>
            </div>
          </Link>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <Link
                href="/settings"
                className="p-2.5 rounded-xl bg-white/10 text-parchment"
                aria-label="Settings"
              >
                <Settings className="w-5 h-5" />
              </Link>
            )}
            <button
              onClick={() => signOut()}
              className="p-2.5 rounded-xl bg-white/10 text-parchment cursor-pointer"
              aria-label="Sign out"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </header>

        <OfflineSyncManager />

        {/* Step 4 & Step 9 #1: Active Event Chip + Unsent Emails Badge */}
        {eventLoaded && !isDemoMode && (activeEvent || isAdmin) && (
          <div className="no-print px-3 sm:px-4 pt-2.5">
            <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-2">
              {activeEvent ? (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-pine/12 border border-pine/30 text-pine text-xs font-bold max-w-full">
                  <span className="w-2 h-2 rounded-full bg-pine shrink-0 animate-pulse" />
                  <CalendarRange className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Event: {activeEvent.name}</span>
                  {isAdmin && (
                    <Link
                      href="/settings/events"
                      className="underline text-[11px] text-mahogany shrink-0 ml-1"
                    >
                      Manage
                    </Link>
                  )}
                </div>
              ) : (
                isAdmin && (
                  <Link
                    href="/settings/events"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold hover:bg-amber-100 max-w-full"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="truncate">
                      No active event — sales are not tagged
                    </span>
                  </Link>
                )
              )}

              {isAdmin && unsentEmailCount > 0 && (
                <Link
                  href="/invoices"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cranberry/10 border border-cranberry/30 text-cranberry text-xs font-bold hover:bg-cranberry/15"
                >
                  <MailWarning className="w-3.5 h-3.5 shrink-0" />
                  <span>Unsent emails ({unsentEmailCount})</span>
                </Link>
              )}
            </div>
          </div>
        )}

        {/* Live Admin Alerts (Day Deals created/stopped by Team Members) */}
        {isAdmin && adminAlerts.length > 0 && (
          <div className="no-print px-3 sm:px-4 pt-2 space-y-1.5">
            {adminAlerts.map((al) => (
              <div
                key={al.id}
                className="max-w-6xl mx-auto flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs shadow-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Bell className="w-4 h-4 text-cranberry shrink-0" />
                  <span className="font-bold truncate">{al.title}:</span>
                  <span className="truncate">{al.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => dismissAdminAlert(al.id)}
                  className="px-2 py-1 rounded-lg bg-white border border-amber-300 text-[11px] font-bold text-amber-900 hover:bg-amber-100 shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            ))}
          </div>
        )}

        <main className="flex-1 pb-24 lg:pb-8">{children}</main>

        <FeedbackWidget />

        {/* Mobile Bottom Nav: 4 Primary Tabs + More Sheet (Fixes B-30) */}
        <nav className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-border-warm shadow-[0_-4px_16px_rgba(23,89,74,0.08)]">
          <div className="grid grid-cols-5">
            {primaryMobileTabs.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex flex-col items-center justify-center py-2.5 px-1 gap-1 text-[11px] font-semibold transition-colors ${
                    active ? "text-cranberry" : "text-espresso/65"
                  }`}
                >
                  <div
                    className={`p-1.5 rounded-xl ${
                      active ? "bg-cranberry/12" : ""
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}

            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              className={`flex flex-col items-center justify-center py-2.5 px-1 gap-1 text-[11px] font-semibold cursor-pointer ${
                moreOpen ? "text-cranberry" : "text-espresso/65"
              }`}
            >
              <div
                className={`p-1.5 rounded-xl ${
                  moreOpen ? "bg-cranberry/12" : ""
                }`}
              >
                <MoreHorizontal className="w-5 h-5" />
              </div>
              <span>More</span>
            </button>
          </div>
        </nav>

        {/* Mobile "More" Bottom Sheet */}
        {moreOpen && (
          <div
            className="no-print lg:hidden fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-end"
            onClick={() => setMoreOpen(false)}
          >
            <div
              className="bg-white w-full rounded-t-3xl p-5 pb-8 space-y-4 shadow-2xl border-t border-border-warm"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-serif text-lg font-bold text-mahogany">
                    More
                  </h2>
                  <p className="text-xs text-espresso/65">
                    {user.full_name} · {isAdmin ? "Admin" : "Team Member"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  className="p-2 rounded-xl bg-parchment text-mahogany cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {moreSheetItems.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`flex items-center gap-3 p-3.5 rounded-2xl border font-bold text-sm ${
                        active
                          ? "bg-mahogany text-parchment border-mahogany"
                          : "bg-parchment text-espresso border-border-warm"
                      }`}
                    >
                      <Icon className="w-5 h-5 shrink-0" />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => signOut()}
                className="w-full py-3.5 rounded-2xl bg-cranberry/10 text-cranberry font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
