"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { AlertCircle, CheckCircle2, Loader2, Smartphone, WifiOff } from "lucide-react";
import { buildUpiUri } from "@/lib/discounts";
import { isValidVpa } from "@/lib/totals";
import { formatINR } from "@/lib/sku";

interface UpiQrCardProps {
  vpa: string;
  payeeName: string;
  accountLabel?: string;
  amount: number;
  reference: string;
  customerName?: string;
  compact?: boolean;
  onQrReady?: (imageUrl: string | null) => void;
  onRazorpayPaid?: () => void;
}

export function UpiQrCard({
  vpa,
  payeeName,
  accountLabel,
  amount,
  reference,
  customerName,
  compact = false,
  onQrReady,
  onRazorpayPaid,
}: UpiQrCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [rzpQrId, setRzpQrId] = useState<string | null>(null);
  const [rzpImageUrl, setRzpImageUrl] = useState<string | null>(null);
  const [rzpPaid, setRzpPaid] = useState(false);
  const [rzpLoading, setRzpLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  const onQrReadyRef = useRef(onQrReady);
  const onRazorpayPaidRef = useRef(onRazorpayPaid);
  const paidFiredRef = useRef(false);
  onQrReadyRef.current = onQrReady;
  onRazorpayPaidRef.current = onRazorpayPaid;

  const hasVpa = isValidVpa(vpa);

  // 1. Try creating a live Razorpay single-use Dynamic UPI QR (auto-verifying!)
  useEffect(() => {
    paidFiredRef.current = false;
    setRzpPaid(false);
    setRzpQrId(null);
    setRzpImageUrl(null);
    onQrReadyRef.current?.(null);

    if (amount < 1 || !reference) return;

    let active = true;
    const timer = window.setTimeout(async () => {
      setRzpLoading(true);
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
        };
        if (active && data.enabled && data.qr_id && data.image_url) {
          setRzpQrId(data.qr_id);
          setRzpImageUrl(data.image_url);
          onQrReadyRef.current?.(data.image_url);
        }
      } catch {
        // Fallback silently to offline VPA QR below
      } finally {
        if (active) setRzpLoading(false);
      }
    }, 300);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [amount, reference, customerName]);

  // 2. Poll Razorpay QR payment status every 2 seconds for instant auto-confirm!
  useEffect(() => {
    if (!rzpQrId || rzpPaid) return;
    let active = true;
    const poll = window.setInterval(async () => {
      if (!active || paidFiredRef.current) return;
      try {
        const res = await fetch(
          `/api/razorpay/qr-status?qr_id=${encodeURIComponent(rzpQrId)}`,
          { cache: "no-store" }
        );
        const data = (await res.json()) as { paid?: boolean };
        if (active && data.paid && !paidFiredRef.current) {
          paidFiredRef.current = true;
          setRzpPaid(true);
          onRazorpayPaidRef.current?.();
        }
      } catch {
        // keep polling
      }
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [rzpQrId, rzpPaid]);

  // 3. Fallback offline VPA QR (when offline or Razorpay QR unavailable)
  useEffect(() => {
    if (rzpImageUrl || !hasVpa || amount <= 0) {
      setQrDataUrl("");
      return;
    }

    const uri = buildUpiUri({
      vpa,
      payeeName,
      amount,
      ref: reference,
    });

    let active = true;
    QRCode.toDataURL(uri, {
      width: compact ? 220 : 300,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#111111",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) {
          setQrDataUrl(url);
          setQrError(null);
        }
      })
      .catch(() => {
        if (active) setQrError("Could not generate UPI QR.");
      });

    return () => {
      active = false;
    };
  }, [vpa, payeeName, amount, reference, hasVpa, compact, rzpImageUrl]);

  const activeQrSrc = rzpImageUrl || qrDataUrl;

  if (!hasVpa && !rzpImageUrl && !rzpLoading) {
    return (
      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-sm space-y-2">
        <div className="flex items-center gap-2 font-bold">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>UPI ID (VPA) not configured yet</span>
        </div>
        <p className="text-xs text-amber-900/80">
          Add your stall UPI ID (e.g. <code>laislabonita@okicici</code>) in
          Settings to generate dynamic payment QRs.
        </p>
        <Link
          href="/settings"
          className="inline-block px-3.5 py-2 rounded-xl bg-amber-600 text-white font-bold text-xs"
        >
          Configure UPI ID in Settings
        </Link>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border-2 border-mahogany/20 p-4 shadow-sm">
      <div
        className={`flex flex-col ${
          compact ? "sm:flex-row" : "sm:flex-row"
        } items-center justify-between gap-4`}
      >
        {/* High-contrast QR container */}
        <div className="bg-white p-2.5 rounded-2xl border-2 border-espresso/15 shadow-xs shrink-0">
          {activeQrSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={activeQrSrc}
              alt={`UPI QR for ${formatINR(amount)}`}
              className={`${compact ? "w-44 h-44" : "w-56 h-56"} object-contain`}
            />
          ) : (
            <div
              className={`${
                compact ? "w-44 h-44" : "w-56 h-56"
              } flex items-center justify-center text-xs text-espresso/60`}
            >
              {rzpLoading ? "Generating Razorpay QR…" : qrError || "Enter amount > ₹0"}
            </div>
          )}
        </div>

        {/* Amount & Payee Info Beside QR */}
        <div className="flex-1 text-center sm:text-left space-y-2 min-w-0">
          {rzpPaid ? (
            <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider px-3 py-1 rounded-full bg-pine text-white">
              <CheckCircle2 className="w-4 h-4" />
              <span>Razorpay Payment Verified!</span>
            </div>
          ) : rzpQrId ? (
            <div className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full bg-pine/15 text-pine">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Razorpay Live QR · Auto-Verifying…</span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-pine/10 text-pine">
              <Smartphone className="w-3.5 h-3.5" />
              <span>Scan with GPay · PhonePe · Paytm</span>
            </div>
          )}

          <div>
            <div className="text-xs text-espresso/65 font-semibold">
              Payable Amount
            </div>
            <div className="text-3xl sm:text-4xl font-extrabold text-cranberry tracking-tight">
              {formatINR(amount)}
            </div>
          </div>

          <div className="text-xs text-espresso/75 space-y-0.5 pt-1">
            {accountLabel && (
              <div className="text-[11px] font-bold text-pine">
                Collecting on: {accountLabel}
              </div>
            )}
            <div>
              Payee: <strong className="text-mahogany">{payeeName}</strong>
            </div>
            <div className="font-mono text-[11px] truncate">VPA: {vpa}</div>
            <div className="font-mono text-[11px] text-espresso/55">
              Ref: {reference}
            </div>
          </div>

          <div className="inline-flex items-center gap-1 text-[11px] text-espresso/55 pt-1">
            <WifiOff className="w-3 h-3" />
            <span>Works offline · Updates live with discounts</span>
          </div>
        </div>
      </div>
    </div>
  );
}
