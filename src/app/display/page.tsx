"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ArrowLeft,
  Smartphone,
  Banknote,
  Wifi,
  Loader2,
} from "lucide-react";
import { CroppedRazorpayQr } from "@/components/pos/UpiQrCard";
import { useAuth } from "@/lib/auth/auth-context";
import {
  clearHostDisplaySession,
  createOrReuseDisplaySession,
  fetchDisplayState,
  updateDisplaySessionLabel,
  type DisplaySession,
  type DisplayStatePayload,
} from "@/lib/realtime/display";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { formatINR } from "@/lib/sku";

export default function CustomerDisplayPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [session, setSession] = useState<DisplaySession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [displayState, setDisplayState] = useState<DisplayStatePayload>({
    status: "idle",
    updatedAt: new Date().toISOString(),
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState("Counter 1");

  // Redirect unauthenticated users to login
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login");
    }
  }, [authLoading, user, router]);

  // Init display session
  const initSession = useCallback(async (forceNew = false) => {
    setSessionError(null);
    try {
      if (forceNew) clearHostDisplaySession();
      const s = await createOrReuseDisplaySession(forceNew, labelDraft || "Counter 1");
      setSession(s);
      setLabelDraft(s.label || "Counter 1");
      const latest = await fetchDisplayState(s.id);
      if (latest) setDisplayState(latest);
    } catch (err) {
      setSessionError(
        err instanceof Error
          ? err.message
          : "Could not start customer display session. Ensure migration 003e_display.sql is applied."
      );
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    initSession(false);
  }, [user, initSession]);

  // Subscribe to Realtime Broadcast + DB changes + 2s fallback poll + live UPI account switches
  useEffect(() => {
    if (!session) return;

    if (!isSupabaseConfigured()) {
      if (typeof window !== "undefined" && "BroadcastChannel" in window) {
        const bc = new BroadcastChannel(`lib_display_${session.code}`);
        bc.onmessage = (ev) => {
          if (ev.data?.status) {
            setDisplayState(ev.data as DisplayStatePayload);
          }
        };
        return () => bc.close();
      }
      return;
    }

    const supabase = getSupabaseBrowserClient()!;

    // 1. Instant Broadcast channel
    const broadcastChannel = supabase
      .channel(`display:${session.code}`)
      .on("broadcast", { event: "display_state" }, ({ payload }) => {
        if (payload?.status) {
          setDisplayState(payload as DisplayStatePayload);
        }
      })
      .subscribe();

    // 2. Postgres Changes on display_state + upi_accounts (auto-updates QR on UPI switch!)
    const dbChannel = supabase
      .channel(`display-db:${session.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "display_state",
          filter: `session_id=eq.${session.id}`,
        },
        (payload) => {
          const row = payload.new as {
            status?: DisplayStatePayload["status"];
            payload?: DisplayStatePayload;
            updated_at?: string;
          };
          if (row?.status) {
            setDisplayState({
              ...(row.payload || {}),
              status: row.status,
              updatedAt:
                row.payload?.updatedAt ||
                row.updated_at ||
                new Date().toISOString(),
            });
          }
        }
      )
      .subscribe();

    // 3. 2-second fallback poll in case laptop woke from sleep
    const pollId = window.setInterval(async () => {
      const latest = await fetchDisplayState(session.id);
      if (latest) {
        setDisplayState((prev) =>
          latest.updatedAt !== prev.updatedAt ? latest : prev
        );
      }
    }, 2000);

    return () => {
      window.clearInterval(pollId);
      supabase.removeChannel(broadcastChannel);
      supabase.removeChannel(dbChannel);
    };
  }, [session]);

  // Auto-return to idle logo 6 seconds after payment_done
  useEffect(() => {
    if (displayState.status !== "payment_done") return;
    const t = window.setTimeout(() => {
      setDisplayState({
        status: "idle",
        updatedAt: new Date().toISOString(),
      });
    }, 6000);
    return () => window.clearTimeout(t);
  }, [displayState.status, displayState.updatedAt]);

  const upiAmount =
    displayState.status === "order_confirmed"
      ? Number(displayState.upiAmount ?? 0)
      : 0;

  const showUpiQr =
    displayState.status === "order_confirmed" &&
    (displayState.paymentMode === "UPI" ||
      displayState.paymentMode === "Split") &&
    upiAmount > 0;

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-parchment flex items-center justify-center">
        <img
          src="/assets/brands/la-isla-bonita.png"
          alt="La Isla Bonita"
          className="w-32 h-32 rounded-full animate-pulse"
        />
      </div>
    );
  }

  const formattedCode = session?.code
    ? `${session.code.slice(0, 3)} ${session.code.slice(3)}`
    : "··· ···";

  const firstName = displayState.customerFirstName?.trim() || "";
  const items = displayState.items || [];
  const totalAmount = Number(displayState.totalAmount ?? 0);
  const cashAmount = Number(displayState.cashAmount ?? 0);
  const discountTotal = Number(displayState.discountTotal ?? 0);

  return (
    <div className="h-screen w-full bg-parchment text-espresso flex flex-col relative overflow-hidden select-none">
      {/* Subtle top-right staff controls (barely visible until hovered) */}
      <div className="fixed top-4 right-4 z-30 flex items-center gap-2 opacity-30 hover:opacity-100 transition-opacity">
        <Link
          href="/pos"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/90 border border-border-warm text-xs font-bold text-mahogany shadow-xs"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>POS</span>
        </Link>
        <button
          type="button"
          onClick={() => initSession(true)}
          title="Generate new pairing code"
          className="p-2 rounded-full bg-white/90 border border-border-warm text-mahogany shadow-xs cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={toggleFullscreen}
          title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          className="p-2 rounded-full bg-white/90 border border-border-warm text-mahogany shadow-xs cursor-pointer"
        >
          {isFullscreen ? (
            <Minimize2 className="w-3.5 h-3.5" />
          ) : (
            <Maximize2 className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Error Banner if migration not applied */}
      {sessionError && (
        <div className="fixed top-4 left-4 z-30 max-w-md p-3 rounded-xl bg-cranberry text-white text-xs font-semibold shadow-lg">
          {sessionError}
        </div>
      )}

      {/* ====================================================================
          STATE 1: IDLE (Payment QR not showing -> Just our logo!)
          ==================================================================== */}
      {displayState.status === "idle" && (
        <main className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <img
            src="/assets/brands/la-isla-bonita.png"
            alt="La Isla Bonita"
            className="w-64 h-64 sm:w-80 sm:h-80 md:w-96 md:h-96 rounded-full object-cover shadow-2xl border-4 border-gold/70 bg-parchment"
          />

          {/* Subtle per-tab counter label & pairing code in bottom corner */}
          <div className="fixed bottom-5 right-5 flex flex-wrap items-center gap-2 px-4 py-2 rounded-full bg-white/90 border border-border-warm shadow-xs text-xs text-espresso/80">
            <Wifi className="w-3.5 h-3.5 text-pine shrink-0" />
            {editingLabel && session ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const updated = await updateDisplaySessionLabel(
                    session,
                    labelDraft
                  );
                  setSession(updated);
                  setEditingLabel(false);
                }}
                className="inline-flex items-center gap-1"
              >
                <input
                  type="text"
                  autoFocus
                  value={labelDraft}
                  onChange={(e) => setLabelDraft(e.target.value)}
                  onBlur={async () => {
                    const updated = await updateDisplaySessionLabel(
                      session,
                      labelDraft
                    );
                    setSession(updated);
                    setEditingLabel(false);
                  }}
                  className="w-28 px-2 py-0.5 rounded bg-parchment border border-border-warm text-xs font-bold text-mahogany"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setEditingLabel(true)}
                title="Click to rename this counter tab"
                className="font-bold text-mahogany hover:underline cursor-pointer"
              >
                {session?.label || "Counter 1"}
              </button>
            )}
            <span>·</span>
            <span>Code:</span>
            <strong className="font-mono text-sm text-mahogany tracking-widest">
              {formattedCode}
            </strong>
          </div>
        </main>
      )}

      {/* ====================================================================
          STATE 2: ORDER CONFIRMED (Fits 100% in Half-Screen Laptop — ZERO Scrolling!)
          ==================================================================== */}
      {displayState.status === "order_confirmed" && (
        <main className="flex-1 min-h-0 flex flex-col xl:flex-row items-stretch justify-center max-w-7xl w-full mx-auto p-3 sm:p-5 gap-3 sm:gap-5 overflow-hidden">
          {/* Top / Left: Compact Greeting + Item List + HUGE Amount */}
          <div className="flex-1 min-h-0 flex flex-col justify-between bg-white rounded-3xl border border-border-warm shadow-lg p-4 sm:p-6 overflow-hidden">
            <div className="space-y-3 min-h-0 flex flex-col">
              {/* Brand header + Greeting */}
              <div className="flex items-center gap-3 shrink-0">
                <img
                  src="/assets/brands/la-isla-bonita.png"
                  alt="La Isla Bonita"
                  className="w-11 h-11 sm:w-14 sm:h-14 rounded-full object-cover border-2 border-gold/80 shadow-xs shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-pine">
                    La Isla Bonita
                  </p>
                  <h1 className="font-serif text-2xl sm:text-3xl xl:text-4xl font-bold text-mahogany leading-tight truncate">
                    {firstName ? `Hello, ${firstName}!` : "Hello!"}
                  </h1>
                  {displayState.mergedHeader && (
                    <div className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 font-mono text-[11px] sm:text-xs font-extrabold">
                      <span>Merged Orders:</span>
                      <span>{displayState.mergedHeader}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Compact Item List */}
              {items.length > 0 && (
                <div className="border-t border-b border-parchment-deep py-2.5 space-y-1.5 overflow-y-auto min-h-0 flex-1 pr-1">
                  {items.map((item, idx) => (
                    <div
                      key={`${item.name}-${idx}`}
                      className="flex items-baseline justify-between gap-3 text-sm sm:text-base"
                    >
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span className="px-1.5 py-0.5 rounded-md bg-parchment border border-border-warm font-bold text-mahogany text-xs shrink-0">
                          {item.qty}×
                        </span>
                        <span className="font-medium text-espresso truncate">
                          {item.name}
                        </span>
                      </div>
                      <span className="font-bold text-mahogany shrink-0">
                        {formatINR(item.lineTotal)}
                      </span>
                    </div>
                  ))}
                  {discountTotal > 0 && (
                    <div className="flex items-center justify-between pt-1.5 border-t border-dashed border-border-warm text-xs sm:text-sm font-bold text-pine">
                      <span>You saved</span>
                      <span>-{formatINR(discountTotal)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* HUGE Amount Display */}
            <div className="pt-3 shrink-0 space-y-1">
              {displayState.mergedBreakdown && (
                <div className="mb-1.5 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-mono text-xs sm:text-sm font-extrabold">
                  {displayState.mergedBreakdown}
                </div>
              )}
              <p className="text-xs sm:text-sm font-bold uppercase tracking-widest text-espresso/60">
                {displayState.paymentMode === "Split"
                  ? "Amount to Scan via UPI"
                  : displayState.paymentMode === "Cash"
                    ? "Total Cash Due"
                    : "Amount to Pay"}
              </p>
              <div className="text-4xl sm:text-5xl xl:text-7xl font-extrabold text-cranberry tracking-tight leading-none">
                {formatINR(
                  displayState.paymentMode === "Split" ? upiAmount : totalAmount
                )}
              </div>
              {displayState.paymentMode === "Split" && (
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs sm:text-sm font-bold text-mahogany">
                  <span className="px-2.5 py-0.5 rounded-full bg-parchment border border-border-warm">
                    Bill: {formatINR(totalAmount)}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-pine/10 text-pine border border-pine/20">
                    + Cash: {formatINR(cashAmount)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Bottom / Right: Pure Large Cropped Razorpay QR Only (Fits cleanly in half-screen without scrolling) */}
          {showUpiQr ? (
            <div className="xl:w-[440px] shrink-0 bg-mahogany text-parchment rounded-3xl shadow-2xl p-4 sm:p-6 flex flex-col items-center justify-center text-center space-y-3">
              <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-white/15 text-gold text-[11px] font-bold uppercase tracking-widest">
                <Smartphone className="w-3.5 h-3.5" />
                <span>Scan &amp; Pay with any UPI App</span>
              </div>

              {displayState.qrImageUrl ? (
                <CroppedRazorpayQr
                  imageUrl={displayState.qrImageUrl}
                  alt={`UPI QR for ${formatINR(upiAmount)}`}
                  className="w-56 h-56 sm:w-64 sm:h-64 xl:w-80 xl:h-80 shadow-2xl border-4 border-white"
                />
              ) : (
                <div className="w-56 h-56 sm:w-64 sm:h-64 xl:w-80 xl:h-80 rounded-3xl bg-white flex flex-col items-center justify-center gap-3 text-espresso/70 shadow-xl">
                  <Loader2 className="w-9 h-9 animate-spin text-mahogany" />
                  <span className="text-xs sm:text-sm font-bold">Generating Payment QR…</span>
                </div>
              )}

              <p className="text-xs font-semibold text-parchment/85">
                GPay · PhonePe · Paytm · BHIM · Any UPI App
              </p>
            </div>
          ) : (
            <div className="xl:w-[380px] shrink-0 bg-mahogany text-parchment rounded-3xl shadow-2xl p-6 flex flex-col items-center justify-center text-center space-y-4">
              <img
                src="/assets/brands/la-isla-bonita.png"
                alt="La Isla Bonita"
                className="w-28 h-28 sm:w-36 sm:h-36 rounded-full object-cover border-4 border-gold/70 shadow-lg"
              />
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/15 text-gold text-sm font-bold">
                <Banknote className="w-5 h-5" />
                <span>Cash Payment</span>
              </div>
              <p className="text-parchment/85 text-sm sm:text-base">
                Please pay at the counter. Thank you for shopping with us!
              </p>
            </div>
          )}
        </main>
      )}

      {/* ====================================================================
          STATE 3: PAYMENT DONE (6-second green celebration, then back to logo)
          ==================================================================== */}
      {displayState.status === "payment_done" && (
        <main className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-pine text-white space-y-6">
          <div className="w-28 h-28 rounded-full bg-white/15 flex items-center justify-center shadow-xl">
            <CheckCircle2 className="w-16 h-16 text-white" />
          </div>
          <div className="space-y-2">
            <h1 className="font-serif text-5xl sm:text-6xl font-bold">
              {firstName ? `Thank you, ${firstName}!` : "Thank you!"}
            </h1>
            <p className="text-2xl sm:text-3xl font-extrabold text-gold">
              Payment Received · {formatINR(totalAmount)}
            </p>
            {displayState.invoiceNumber && (
              <p className="text-sm text-white/80 font-mono pt-1">
                Invoice {displayState.invoiceNumber}
              </p>
            )}
          </div>
          <img
            src="/assets/brands/la-isla-bonita.png"
            alt="La Isla Bonita"
            className="w-24 h-24 rounded-full object-cover border-2 border-gold/80 shadow-md mt-4"
          />
        </main>
      )}
    </div>
  );
}
