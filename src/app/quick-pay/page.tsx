"use client";

import React, { useEffect, useState } from "react";
import {
  Zap,
  CheckCircle2,
  Banknote,
  Smartphone,
  Sparkles,
  Info,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import { useAuth } from "@/lib/auth/auth-context";
import { DEFAULT_SETTINGS, getSettings } from "@/lib/repositories/settings";
import {
  completeQuickPaySale,
  reservePaymentRef,
} from "@/lib/repositories/sales";
import { getActiveUpiAccount } from "@/lib/repositories/upi";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { isValidVpa } from "@/lib/totals";
import { formatINR } from "@/lib/sku";
import type { BrandId, Invoice, StallSettings, UpiAccount } from "@/types/database";

const PRESET_AMOUNTS = [20, 40, 50, 100];

export default function QuickPayPage() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [activeUpi, setActiveUpi] = useState<UpiAccount | null>(null);
  const [brandId, setBrandId] = useState<BrandId>("la_isla_bonita");
  const [amount, setAmount] = useState<number>(50);
  const [customInput, setCustomInput] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [refId, setRefId] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [lastLogged, setLastLogged] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getSettings()
      .then(setSettings)
      .catch(() => {});
    getActiveUpiAccount()
      .then(setActiveUpi)
      .catch(() => setActiveUpi(null));
    reservePaymentRef().then(setRefId);

    if (!isSupabaseConfigured()) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const channel = supabase
      .channel("quickpay-active-upi")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "upi_accounts" },
        () => {
          getActiveUpiAccount().then(setActiveUpi).catch(() => {});
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const selectPreset = (val: number) => {
    setAmount(val);
    setCustomInput("");
    reservePaymentRef().then(setRefId);
    setLastLogged(null);
    setError(null);
  };

  const handleCustomChange = (val: string) => {
    setCustomInput(val);
    const num = parseFloat(val);
    if (!Number.isNaN(num) && num > 0) {
      setAmount(num);
    } else {
      setAmount(0);
    }
    setLastLogged(null);
  };

  const effectiveVpa = activeUpi?.vpa || settings.upi_vpa;
  const effectivePayee =
    activeUpi?.payee_name || settings.upi_payee_name || settings.stall_name;

  const handleConfirm = async (mode: "UPI" | "Cash") => {
    if (amount <= 0) {
      setError("Please select a preset or enter a custom amount.");
      return;
    }
    if (mode === "UPI" && !isValidVpa(effectiveVpa)) {
      setError("No valid active UPI account configured in Settings.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await completeQuickPaySale({
        amount,
        payment_mode: mode,
        payment_ref: refId || null,
        upi_account_id: mode === "UPI" ? (activeUpi?.id ?? null) : null,
        quick_pay_brand_id: brandId,
        notes: note.trim() || `Quick Pay ${formatINR(amount)}`,
        performed_by: user?.id ?? null,
      });
      setLastLogged(res.invoice);
      setNote("");
      reservePaymentRef().then(setRefId);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not record Quick Pay."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-2xl mx-auto px-4 py-5 space-y-5">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany flex items-center gap-2">
            <Zap className="w-6 h-6 text-cranberry" />
            <span>Quick Pay UPI</span>
          </h1>
          <p className="text-sm text-espresso/75 mt-0.5">
            Instant QR for small bites, tea, or custom amounts · Logs as a sale
            with <strong>no stock deduction</strong>
          </p>
        </div>

        {/* Q6: Brand selector for Quick Pay ledger attribution */}
        <div className="grid grid-cols-2 gap-2 bg-white p-1.5 rounded-2xl border border-border-warm">
          {(
            [
              { id: "la_isla_bonita", label: "La Isla Bonita" },
              { id: "marcelinos", label: "Marcelino's" },
            ] as const
          ).map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBrandId(b.id)}
              className={`py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm cursor-pointer transition-colors ${
                brandId === b.id
                  ? "bg-mahogany text-parchment shadow-xs"
                  : "text-espresso/75 hover:bg-parchment"
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>

        {/* Preset Big Buttons */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {PRESET_AMOUNTS.map((preset) => {
            const active = amount === preset && customInput === "";
            return (
              <button
                key={preset}
                type="button"
                onClick={() => selectPreset(preset)}
                className={`py-5 rounded-2xl font-extrabold text-2xl border transition-all cursor-pointer shadow-xs ${
                  active
                    ? "bg-cranberry text-white border-cranberry shadow-md scale-[1.02]"
                    : "bg-white text-mahogany border-border-warm hover:bg-parchment-deep"
                }`}
              >
                ₹{preset}
              </button>
            );
          })}
        </div>

        {/* Custom Amount + Optional Note */}
        <div className="bg-white rounded-2xl border border-border-warm p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 shadow-xs">
          <div>
            <label className="block text-xs font-bold text-mahogany mb-1">
              Custom Amount (₹)
            </label>
            <input
              type="number"
              inputMode="decimal"
              min={1}
              value={customInput}
              onChange={(e) => handleCustomChange(e.target.value)}
              placeholder="e.g. 75, 150, 250…"
              className="w-full px-4 py-3 rounded-xl bg-parchment/70 border border-border-warm text-lg font-bold focus:outline-none focus:ring-2 focus:ring-cranberry"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-mahogany mb-1">
              Note (optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Cake slice, Hot chocolate"
              className="w-full px-4 py-3 rounded-xl bg-parchment/70 border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
            />
          </div>
        </div>

        {/* Live High-Contrast Dynamic UPI QR */}
        {amount > 0 && (
          <UpiQrCard
            vpa={effectiveVpa}
            payeeName={effectivePayee}
            accountLabel={activeUpi?.label}
            amount={amount}
            reference={refId}
          />
        )}

        {error && (
          <div className="p-3.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium">
            {error}
          </div>
        )}

        {lastLogged && (
          <div className="p-4 rounded-2xl bg-pine/12 border border-pine/30 text-pine flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-sm font-bold">
              <Sparkles className="w-5 h-5 shrink-0" />
              <span>
                Recorded {formatINR(lastLogged.final_total)} (
                {lastLogged.payment_mode}) · {lastLogged.invoice_number}
              </span>
            </div>
          </div>
        )}

        {/* Confirm Payment Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            disabled={submitting || amount <= 0}
            onClick={() => handleConfirm("UPI")}
            className="sm:col-span-2 py-4 px-5 rounded-2xl bg-pine hover:bg-pine/90 text-white font-extrabold text-base shadow-lg disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-5 h-5" />
            <Smartphone className="w-4 h-4" />
            <span>
              {submitting
                ? "Recording…"
                : `UPI Payment Received · ${formatINR(amount)}`}
            </span>
          </button>

          <button
            type="button"
            disabled={submitting || amount <= 0}
            onClick={() => handleConfirm("Cash")}
            className="py-4 px-4 rounded-2xl bg-mahogany hover:bg-mahogany-dark text-parchment font-bold text-sm shadow-md disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
          >
            <Banknote className="w-5 h-5" />
            <span>Cash Received</span>
          </button>
        </div>

        <p className="text-xs text-center text-espresso/60 flex items-center justify-center gap-1.5">
          <Info className="w-3.5 h-3.5" />
          Works completely offline — only needs your UPI ID and amount.
        </p>
      </div>
    </AppShell>
  );
}
