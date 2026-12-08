"use client";

import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { formatINR } from "@/lib/sku";

/**
 * Exact crop math for Razorpay's 674x1644 UPI QR poster image:
 * QR matrix sits at (146, 658)-(525, 1037) = 380x380.
 * With 14px white quiet-zone padding -> 408x408 box from (132, 644).
 */
export function CroppedRazorpayQr({
  imageUrl,
  alt,
  className = "w-64 h-64 sm:w-72 sm:h-72",
}: {
  imageUrl: string;
  alt: string;
  className?: string;
}) {
  return (
    <div
      className={`relative overflow-hidden bg-white rounded-2xl border-2 border-espresso/15 shadow-xs ${className}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={imageUrl}
        alt={alt}
        draggable={false}
        style={{
          position: "absolute",
          width: "165.2%",
          maxWidth: "none",
          height: "auto",
          left: "-32.35%",
          top: "-157.84%",
        }}
      />
    </div>
  );
}

interface UpiQrCardProps {
  vpa?: string;
  payeeName?: string;
  accountLabel?: string;
  amount: number;
  reference: string;
  customerName?: string;
  compact?: boolean;
  onQrReady?: (imageUrl: string | null) => void;
  onRazorpayPaid?: () => void;
}

export function UpiQrCard({
  amount,
  reference,
  customerName,
  compact = false,
  onQrReady,
  onRazorpayPaid,
}: UpiQrCardProps) {
  const [rzpQrId, setRzpQrId] = useState<string | null>(null);
  const [rzpImageUrl, setRzpImageUrl] = useState<string | null>(null);
  const [rzpPaid, setRzpPaid] = useState(false);
  const [paidRetryNeeded, setPaidRetryNeeded] = useState(false);
  const [rzpLoading, setRzpLoading] = useState(true);
  const [qrError, setQrError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const onQrReadyRef = useRef(onQrReady);
  const onRazorpayPaidRef = useRef(onRazorpayPaid);
  const paidFiredRef = useRef(false);
  onQrReadyRef.current = onQrReady;
  onRazorpayPaidRef.current = onRazorpayPaid;

  // 1. Create (or reuse cached) live Razorpay single-use Dynamic UPI QR (NO fallback QR flash!)
  useEffect(() => {
    paidFiredRef.current = false;
    setRzpPaid(false);
    setQrError(null);

    if (amount < 1 || !reference) {
      setRzpQrId(null);
      setRzpImageUrl(null);
      onQrReadyRef.current?.(null);
      setRzpLoading(false);
      return;
    }

    const cacheKey = `rzp_qr_${reference}_${Math.round(amount * 100)}`;
    if (retryTick === 0 && typeof window !== "undefined") {
      try {
        const cachedRaw = window.sessionStorage.getItem(cacheKey);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw) as {
            qr_id: string;
            image_url: string;
            createdAt: number;
          };
          // Reuse same QR for up to 12 minutes so re-renders / refreshes never replace a scanned QR!
          if (
            cached.qr_id &&
            cached.image_url &&
            Date.now() - cached.createdAt < 12 * 60 * 1000
          ) {
            setRzpQrId(cached.qr_id);
            setRzpImageUrl(cached.image_url);
            setRzpLoading(false);
            onQrReadyRef.current?.(cached.image_url);
            return;
          }
        }
      } catch {
        // ignore cache error
      }
    }

    setRzpQrId(null);
    setRzpImageUrl(null);
    onQrReadyRef.current?.(null);

    let active = true;
    setRzpLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/razorpay/qr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount,
            reference,
            customerName: customerName || "",
          }),
        });
        const data = (await res.json()) as {
          enabled?: boolean;
          qr_id?: string;
          image_url?: string;
          error?: string;
        };
        if (!active) return;
        if (data.enabled && data.qr_id && data.image_url) {
          try {
            window.sessionStorage.setItem(
              cacheKey,
              JSON.stringify({
                qr_id: data.qr_id,
                image_url: data.image_url,
                createdAt: Date.now(),
              })
            );
          } catch {
            // ignore storage quota
          }
          setRzpQrId(data.qr_id);
          setRzpImageUrl(data.image_url);
          onQrReadyRef.current?.(data.image_url);
        } else {
          setQrError(data.error || "Could not generate payment QR. Tap Retry.");
        }
      } catch {
        if (active) {
          setQrError("Network error while generating QR. Tap Retry.");
        }
      } finally {
        if (active) setRzpLoading(false);
      }
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [amount, reference, customerName, retryTick]);

  const checkQrStatusNow = async (qrIdToCheck: string) => {
    if (paidFiredRef.current) return;
    try {
      const res = await fetch(
        `/api/razorpay/qr-status?qr_id=${encodeURIComponent(qrIdToCheck)}&_t=${Date.now()}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as { paid?: boolean };
      if (data.paid && !paidFiredRef.current) {
        paidFiredRef.current = true;
        setRzpPaid(true);
        setPaidRetryNeeded(false);
        try {
          window.sessionStorage.removeItem(
            `rzp_qr_${reference}_${Math.round(amount * 100)}`
          );
        } catch {
          // ignore
        }
        try {
          await Promise.resolve(onRazorpayPaidRef.current?.());
        } catch {
          setPaidRetryNeeded(true);
        }
      }
    } catch {
      // keep polling
    }
  };

  // 2. Poll Razorpay QR payment status every 1.5 seconds (and immediately on mount) for instant auto-verification
  useEffect(() => {
    if (!rzpQrId || rzpPaid) return;
    let active = true;
    checkQrStatusNow(rzpQrId);
    const poll = window.setInterval(() => {
      if (active) checkQrStatusNow(rzpQrId);
    }, 1500);

    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [rzpQrId, rzpPaid]);

  const sizeClass = compact ? "w-60 h-60 sm:w-64 sm:h-64" : "w-64 h-64 sm:w-72 sm:h-72";

  return (
    <div className="bg-white rounded-3xl border-2 border-mahogany/20 p-5 sm:p-6 shadow-sm flex flex-col items-center text-center space-y-4">
      <div className="space-y-1">
        <div className="text-xs font-bold uppercase tracking-wider text-espresso/60">
          Scan &amp; Pay via UPI
        </div>
        <div className="text-4xl font-extrabold text-cranberry tracking-tight">
          {formatINR(amount)}
        </div>
      </div>

      {/* Pure cropped QR only — no fallback flash, no Razorpay branding/text */}
      {rzpImageUrl ? (
        <CroppedRazorpayQr
          imageUrl={rzpImageUrl}
          alt={`UPI QR for ${formatINR(amount)}`}
          className={sizeClass}
        />
      ) : qrError ? (
        <div
          className={`${sizeClass} rounded-2xl border-2 border-cranberry/30 bg-cranberry/5 flex flex-col items-center justify-center gap-3 p-4 text-center`}
        >
          <AlertCircle className="w-8 h-8 text-cranberry" />
          <p className="text-xs font-bold text-cranberry">{qrError}</p>
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-mahogany text-parchment text-xs font-bold cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry QR</span>
          </button>
        </div>
      ) : (
        <div
          className={`${sizeClass} rounded-2xl border-2 border-border-warm bg-parchment/50 flex flex-col items-center justify-center gap-2.5 text-espresso/70`}
        >
          <Loader2 className="w-8 h-8 animate-spin text-mahogany" />
          <span className="text-xs font-bold">
            {rzpLoading ? "Generating Payment QR…" : "Enter amount > ₹0"}
          </span>
        </div>
      )}

      {/* Auto-verification status */}
      {rzpPaid ? (
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider px-4 py-1.5 rounded-full bg-pine text-white">
            <CheckCircle2 className="w-4 h-4" />
            <span>Payment Verified!</span>
          </div>
          {paidRetryNeeded && (
            <div>
              <button
                type="button"
                onClick={() => {
                  setPaidRetryNeeded(false);
                  Promise.resolve(onRazorpayPaidRef.current?.()).catch(() =>
                    setPaidRetryNeeded(true)
                  );
                }}
                className="px-4 py-2 rounded-xl bg-cranberry text-white text-xs font-extrabold cursor-pointer"
              >
                Tap to Retry Completing Order
              </button>
            </div>
          )}
        </div>
      ) : rzpQrId ? (
        <div className="flex flex-col items-center gap-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-1.5 rounded-full bg-pine/10 text-pine">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Waiting for customer payment · Auto-verifies</span>
          </div>
          <button
            type="button"
            onClick={() => checkQrStatusNow(rzpQrId)}
            className="text-[11px] font-bold text-espresso/60 hover:text-mahogany underline cursor-pointer"
          >
            Re-check status now
          </button>
        </div>
      ) : null}
    </div>
  );
}
