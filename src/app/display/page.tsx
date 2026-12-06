"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import {
  CheckCircle2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ArrowLeft,
  Smartphone,
  Banknote,
  Wifi,
} from "lucide-react";
import { useAuth } from "@/lib/auth/auth-context";
import {
  clearHostDisplaySession,
  createOrReuseDisplaySession,
  fetchDisplayState,
  updateDisplaySessionLabel,
  type DisplaySession,
  type DisplayStatePayload,
} from "@/lib/realtime/display";
import { getActiveUpiAccount } from "@/lib/repositories/upi";
import { DEFAULT_SETTINGS, getSettings } from "@/lib/repositories/settings";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { buildUpiUri } from "@/lib/discounts";
import { isValidVpa } from "@/lib/totals";
import { formatINR } from "@/lib/sku";
import type { StallSettings, UpiAccount } from "@/types/database";

export default function CustomerDisplayPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [session, setSession] = useState<DisplaySession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [displayState, setDisplayState] = useState<DisplayStatePayload>({
    status: "idle",
    updatedAt: new Date().toISOString(),
  });
  const [activeUpi, setActiveUpi] = useState<UpiAccount | null>(null);
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState("Counter 1");

  // Redirect unauthenticated users to login
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login");
    }
  }, [authLoading, user, router]);

  // Load active UPI + settings
  const refreshUpiAndSettings = useCallback(async () => {
    try {
      const [upi, s] = await Promise.all([getActiveUpiAccount(), getSettings()]);
      setActiveUpi(upi);
      setSettings(s);
    } catch {
      // ignore transient network errors
    }
  }, []);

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
    refreshUpiAndSettings();
  }, [user, initSession, refreshUpiAndSettings]);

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
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "upi_accounts" },
        () => {
          refreshUpiAndSettings();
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
      // Also keep active UPI fresh in case of realtime drop
      const upi = await getActiveUpiAccount();
      setActiveUpi((prev) => {
        if (prev?.id === upi?.id && prev?.vpa === upi?.vpa) return prev;
        return upi;
      });
    }, 2000);

    return () => {
      window.clearInterval(pollId);
      supabase.removeChannel(broadcastChannel);
      supabase.removeChannel(dbChannel);
    };
  }, [session, refreshUpiAndSettings]);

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

  // Effective UPI details (auto-updates live when activeUpi changes!)
  const effectiveVpa = activeUpi?.vpa || settings.upi_vpa || "";
  const effectivePayee =
    activeUpi?.payee_name || settings.upi_payee_name || "La Isla Bonita";
  const hasValidUpi = isValidVpa(effectiveVpa);

  const upiAmount =
    displayState.status === "order_confirmed"
      ? Number(displayState.upiAmount ?? 0)
      : 0;

  const showUpiQr =
    displayState.status === "order_confirmed" &&
    (displayState.paymentMode === "UPI" ||
      displayState.paymentMode === "Split") &&
    upiAmount > 0 &&
    (Boolean(displayState.qrImageUrl) || hasValidUpi);

  // Regenerate custom UPI QR whenever amount, ref, OR activeUpi changes (unless Razorpay Dynamic QR is provided!)
  useEffect(() => {
    if (!showUpiQr) {
      setQrDataUrl("");
      return;
    }
    if (displayState.qrImageUrl) {
      setQrDataUrl(displayState.qrImageUrl);
      return;
    }

    const uri = buildUpiUri({
      vpa: effectiveVpa,
      payeeName: effectivePayee,
      amount: upiAmount,
      ref: displayState.paymentRef || "LIB",
    });

    let active = true;
    QRCode.toDataURL(uri, {
      width: 420,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#111111",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl("");
      });

    return () => {
      active = false;
    };
  }, [
    showUpiQr,
    effectiveVpa,
    effectivePayee,
    upiAmount,
    displayState.paymentRef,
    displayState.qrImageUrl,
  ]);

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
    <div className="min-h-screen w-full bg-parchment text-espresso flex flex-col relative overflow-hidden select-none">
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
          STATE 2: ORDER CONFIRMED (Hello Name + Item List + HUGE Amount + Custom UPI QR)
          ==================================================================== */}
      {displayState.status === "order_confirmed" && (
        <main className="flex-1 flex flex-col lg:flex-row items-stretch justify-center max-w-7xl w-full mx-auto p-6 sm:p-10 gap-8">
          {/* Left: Greeting + Item List + HUGE Amount */}
          <div className="flex-1 flex flex-col justify-between bg-white rounded-3xl border border-border-warm shadow-lg p-7 sm:p-9">
            <div className="space-y-6">
              {/* Brand header + Greeting */}
              <div className="flex items-center gap-4">
                <img
                  src="/assets/brands/la-isla-bonita.png"
                  alt="La Isla Bonita"
                  className="w-16 h-16 rounded-full object-cover border-2 border-gold/80 shadow-xs shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-widest text-pine">
                    La Isla Bonita
                  </p>
                  <h1 className="font-serif text-4xl sm:text-5xl font-bold text-mahogany leading-tight truncate">
                    {firstName ? `Hello, ${firstName}!` : "Hello!"}
                  </h1>
                </div>
              </div>

              {/* Compact Item List & Price Details */}
              {items.length > 0 && (
                <div className="border-t border-b border-parchment-deep py-4 space-y-2.5 max-h-[38vh] overflow-y-auto pr-1">
                  {items.map((item, idx) => (
                    <div
                      key={`${item.name}-${idx}`}
                      className="flex items-baseline justify-between gap-4 text-base sm:text-lg"
                    >
                      <div className="flex items-baseline gap-2.5 min-w-0">
                        <span className="px-2 py-0.5 rounded-lg bg-parchment border border-border-warm font-bold text-mahogany text-sm shrink-0">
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
                    <div className="flex items-center justify-between pt-2 border-t border-dashed border-border-warm text-sm sm:text-base font-bold text-pine">
                      <span>You saved</span>
                      <span>-{formatINR(discountTotal)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* HUGE Amount Display */}
            <div className="pt-6 space-y-2">
              <p className="text-sm sm:text-base font-bold uppercase tracking-widest text-espresso/60">
                {displayState.paymentMode === "Split"
                  ? "Amount to Scan via UPI"
                  : displayState.paymentMode === "Cash"
                    ? "Total Cash Due"
                    : "Amount to Pay"}
              </p>
              <div className="text-6xl sm:text-7xl xl:text-8xl font-extrabold text-cranberry tracking-tight leading-none">
                {formatINR(
                  displayState.paymentMode === "Split" ? upiAmount : totalAmount
                )}
              </div>
              {displayState.paymentMode === "Split" && (
                <div className="flex flex-wrap items-center gap-3 pt-2 text-base font-bold text-mahogany">
                  <span className="px-3 py-1 rounded-full bg-parchment border border-border-warm">
                    Bill Total: {formatINR(totalAmount)}
                  </span>
                  <span className="px-3 py-1 rounded-full bg-pine/10 text-pine border border-pine/20">
                    + Cash: {formatINR(cashAmount)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Right: Custom Live UPI QR (auto-updates if UPI account is switched!) */}
          {showUpiQr ? (
            <div className="lg:w-[440px] xl:w-[480px] bg-mahogany text-parchment rounded-3xl shadow-2xl p-7 sm:p-9 flex flex-col items-center justify-center text-center space-y-5">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/15 text-gold text-xs font-bold uppercase tracking-widest">
                <Smartphone className="w-4 h-4" />
                <span>Scan &amp; Pay with any UPI App</span>
              </div>

              <div className="bg-white p-4 rounded-3xl shadow-xl">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`UPI QR for ${formatINR(upiAmount)}`}
                    className="w-72 h-72 sm:w-80 sm:h-80 object-contain"
                  />
                ) : (
                  <div className="w-72 h-72 sm:w-80 sm:h-80 flex items-center justify-center text-espresso/60 text-sm">
                    Generating QR…
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <p className="font-serif text-xl font-bold text-white">
                  {effectivePayee}
                </p>
                <p className="font-mono text-sm text-gold/95 break-all">
                  {effectiveVpa}
                </p>
                {activeUpi?.label && (
                  <p className="text-xs text-parchment/70">
                    {activeUpi.label}
                    {displayState.paymentRef
                      ? ` · Ref ${displayState.paymentRef}`
                      : ""}
                  </p>
                )}
              </div>

              <p className="text-xs text-parchment/75">
                GPay · PhonePe · Paytm · BHIM · Any UPI App
              </p>
            </div>
          ) : (
            <div className="lg:w-[400px] bg-mahogany text-parchment rounded-3xl shadow-2xl p-8 flex flex-col items-center justify-center text-center space-y-5">
              <img
                src="/assets/brands/la-isla-bonita.png"
                alt="La Isla Bonita"
                className="w-40 h-40 rounded-full object-cover border-4 border-gold/70 shadow-lg"
              />
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/15 text-gold text-sm font-bold">
                <Banknote className="w-5 h-5" />
                <span>Cash Payment</span>
              </div>
              <p className="text-parchment/85 text-base">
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
