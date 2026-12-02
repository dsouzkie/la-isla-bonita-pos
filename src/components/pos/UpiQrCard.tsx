"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { AlertCircle, Smartphone, WifiOff } from "lucide-react";
import { buildUpiUri } from "@/lib/discounts";
import { isValidVpa } from "@/lib/totals";
import { formatINR } from "@/lib/sku";

interface UpiQrCardProps {
  vpa: string;
  payeeName: string;
  accountLabel?: string;
  amount: number;
  reference: string;
  compact?: boolean;
}

export function UpiQrCard({
  vpa,
  payeeName,
  accountLabel,
  amount,
  reference,
  compact = false,
}: UpiQrCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [qrError, setQrError] = useState<string | null>(null);

  const hasVpa = isValidVpa(vpa);

  useEffect(() => {
    if (!hasVpa || amount <= 0) {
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
  }, [vpa, payeeName, amount, reference, hasVpa, compact]);

  if (!hasVpa) {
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
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`UPI QR for ${formatINR(amount)}`}
              className={compact ? "w-44 h-44" : "w-56 h-56"}
            />
          ) : (
            <div
              className={`${
                compact ? "w-44 h-44" : "w-56 h-56"
              } flex items-center justify-center text-xs text-espresso/60`}
            >
              {qrError || "Enter amount > ₹0"}
            </div>
          )}
        </div>

        {/* Amount & Payee Info Beside QR */}
        <div className="flex-1 text-center sm:text-left space-y-2 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-pine/10 text-pine">
            <Smartphone className="w-3.5 h-3.5" />
            <span>Scan with GPay · PhonePe · Paytm</span>
          </div>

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
