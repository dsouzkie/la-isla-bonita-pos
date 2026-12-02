"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Search,
  CheckCircle2,
  AlertTriangle,
  Smartphone,
  Banknote,
  Split,
  ArrowLeft,
  ShieldCheck,
  QrCode,
  Monitor,
} from "lucide-react";
import { BarcodeScanner } from "@/components/pos/BarcodeScanner";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import {
  extractFirstName,
  getPairedDisplay,
  pushDisplayState,
} from "@/lib/realtime/display";
import {
  completePreorderPickup,
  findPreorders,
  type PreorderRecord,
} from "@/lib/repositories/preorders";
import { reservePaymentRef } from "@/lib/repositories/sales";
import { formatINR } from "@/lib/sku";
import { isValidVpa, round2 } from "@/lib/totals";
import type {
  Invoice,
  PaymentMode,
  PaymentSplitEntry,
  StallSettings,
  UpiAccount,
} from "@/types/database";

interface PickupTabProps {
  initialQuery?: string;
  activeUpi: UpiAccount | null;
  settings: StallSettings;
  onPickupPaid: (invoice: Invoice) => void;
}

export function PickupTab({
  initialQuery = "",
  activeUpi,
  settings,
  onPickupPaid,
}: PickupTabProps) {
  const [query, setQuery] = useState(initialQuery);
  const [orders, setOrders] = useState<PreorderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [showQrScanner, setShowQrScanner] = useState(false);

  // Selected order ready for Step 4 Payment
  const [selected, setSelected] = useState<PreorderRecord | null>(null);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("UPI");
  const [paymentRef, setPaymentRef] = useState("");
  const [splitUpiInput, setSplitUpiInput] = useState("");
  const [splitUpiTicked, setSplitUpiTicked] = useState(false);
  const [splitCashTicked, setSplitCashTicked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchOrders = useCallback(async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      const results = await findPreorders(q);
      setOrders(results);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not search pre-orders."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    searchOrders(initialQuery);
  }, [initialQuery, searchOrders]);

  const effectiveVpa = activeUpi?.vpa || settings.upi_vpa;
  const effectivePayee =
    activeUpi?.payee_name || settings.upi_payee_name || "La Isla Bonita";
  const hasValidUpi = isValidVpa(effectiveVpa);

  const balanceDue = selected
    ? round2(selected.balance_amount ?? selected.total)
    : 0;
  const advancePaid = selected ? round2(selected.advance_amount ?? 0) : 0;

  const openPaymentFor = async (po: PreorderRecord) => {
    setError(null);
    setSelected(po);
    setPaymentMode("UPI");
    const due = round2(po.balance_amount ?? po.total);
    setSplitUpiInput(String(Math.floor(due / 2)));
    setSplitUpiTicked(false);
    setSplitCashTicked(false);
    const ref = await reservePaymentRef();
    setPaymentRef(ref);
  };

  const splitUpiAmt = selected
    ? round2(Math.min(balanceDue, Math.max(0, parseFloat(splitUpiInput || "0") || 0)))
    : 0;
  const splitCashAmt = selected
    ? Math.max(0, round2(balanceDue - splitUpiAmt))
    : 0;
  const splitValid =
    Boolean(selected) &&
    splitUpiAmt >= 1 &&
    splitCashAmt >= 1 &&
    Math.abs(round2(splitUpiAmt + splitCashAmt) - balanceDue) <= 0.01;

  // Sync selected Pickup order's remaining BALANCE to the paired Customer Display (/display)!
  useEffect(() => {
    const paired = getPairedDisplay();
    if (!paired) return;
    if (!selected) {
      pushDisplayState(paired, {
        status: "idle",
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
      return;
    }

    const upiAmt =
      paymentMode === "UPI"
        ? balanceDue
        : paymentMode === "Split"
          ? splitUpiAmt
          : 0;
    const cashAmt =
      paymentMode === "Cash"
        ? balanceDue
        : paymentMode === "Split"
          ? splitCashAmt
          : 0;

    pushDisplayState(paired, {
      status: "order_confirmed",
      customerFirstName: extractFirstName(selected.customer_name),
      items: selected.items.map((it) => ({
        name: it.weight_size
          ? `${it.product_name} (${it.weight_size})`
          : it.product_name,
        qty: it.quantity,
        unitPrice: it.unit_price,
        lineTotal: it.line_total,
      })),
      subtotal: selected.subtotal,
      discountTotal: round2(selected.discount_amount + advancePaid),
      totalAmount: balanceDue,
      upiAmount: upiAmt,
      cashAmount: cashAmt,
      paymentMode,
      paymentRef,
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
  }, [
    selected,
    balanceDue,
    advancePaid,
    paymentMode,
    splitUpiAmt,
    splitCashAmt,
    paymentRef,
  ]);

  const handleConfirmPickupPayment = async () => {
    if (!selected || submitting) return;
    setError(null);

    if (paymentMode === "UPI" && balanceDue > 0 && !hasValidUpi) {
      setError("No valid active UPI account configured in Settings.");
      return;
    }
    if (
      paymentMode === "Split" &&
      (!hasValidUpi || !splitValid || !splitUpiTicked || !splitCashTicked)
    ) {
      setError("Confirm both UPI and Cash split amounts first.");
      return;
    }

    const payments: PaymentSplitEntry[] =
      balanceDue <= 0
        ? []
        : paymentMode === "Split"
          ? [
              { mode: "UPI", amount: splitUpiAmt },
              { mode: "Cash", amount: splitCashAmt },
            ]
          : [
              {
                mode: paymentMode === "Cash" ? "Cash" : "UPI",
                amount: balanceDue,
              },
            ];

    setSubmitting(true);
    try {
      const invoice = await completePreorderPickup({
        preorderId: selected.id,
        paymentMode,
        payments,
        upiAccountId: paymentMode === "Cash" ? null : (activeUpi?.id ?? null),
        paymentRef,
        clientOfflineId: `preorder-${selected.id}`,
      });

      // Trigger 6-second green celebration on connected Customer Display (/display)
      const paired = getPairedDisplay();
      if (paired) {
        pushDisplayState(paired, {
          status: "payment_done",
          customerFirstName: extractFirstName(selected.customer_name),
          totalAmount: balanceDue,
          invoiceNumber: invoice.invoice_number,
          updatedAt: new Date().toISOString(),
        }).catch(() => {});
      }

      setSelected(null);
      onPickupPaid(invoice);
      await searchOrders(query);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not complete pickup payment."
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Payment Screen for selected Pre-Order
  if (selected) {
    return (
      <div className="space-y-4">
        <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between">
            <div>
              <span className="font-mono font-extrabold text-base text-mahogany">
                {selected.order_no}
              </span>
              <span className="ml-2 text-xs font-bold px-2 py-0.5 rounded bg-parchment border border-border-warm">
                {selected.pickup_code}
              </span>
            </div>
            <div className="text-right">
              <span className="text-xl font-extrabold text-cranberry">
                {formatINR(balanceDue)}
              </span>
              {advancePaid > 0 && (
                <div className="text-[11px] font-bold text-pine">
                  Advance Paid: {formatINR(advancePaid)} · Total{" "}
                  {formatINR(selected.total)}
                </div>
              )}
            </div>
          </div>
          {getPairedDisplay() && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-pine/10 text-pine text-[11px] font-bold">
              <Monitor className="w-3.5 h-3.5" />
              <span>
                Live on {getPairedDisplay()!.label} ({getPairedDisplay()!.code})
              </span>
            </div>
          )}
          <div className="text-xs text-espresso/75">
            <strong>{selected.customer_name}</strong> · {selected.customer_phone}
            {selected.customer_email ? ` · ${selected.customer_email}` : ""}
          </div>
          <div className="text-xs bg-parchment rounded-xl p-2.5 space-y-1">
            {selected.items.map((it) => (
              <div key={it.id} className="flex justify-between">
                <span>
                  {it.product_name}
                  {it.weight_size ? ` (${it.weight_size})` : ""} × {it.quantity}
                </span>
                <span className="font-bold">{formatINR(it.line_total)}</span>
              </div>
            ))}
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { id: "UPI", label: "UPI", icon: Smartphone },
              { id: "Cash", label: "Cash", icon: Banknote },
              { id: "Split", label: "Split", icon: Split },
            ] as const
          ).map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setPaymentMode(m.id)}
                className={`flex flex-col items-center justify-center gap-1 py-3.5 rounded-2xl border font-bold text-sm cursor-pointer ${
                  paymentMode === m.id
                    ? "bg-mahogany text-parchment border-mahogany"
                    : "bg-white text-espresso border-border-warm"
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        {paymentMode === "UPI" && balanceDue > 0 && (
          <UpiQrCard
            vpa={effectiveVpa}
            payeeName={effectivePayee}
            accountLabel={activeUpi?.label}
            amount={balanceDue}
            reference={paymentRef}
          />
        )}

        {paymentMode === "Split" && (
          <div className="space-y-3">
            <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-mahogany mb-1">
                    UPI (₹)
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={splitUpiInput}
                    onChange={(e) => {
                      setSplitUpiInput(e.target.value);
                      setSplitUpiTicked(false);
                    }}
                    className="w-full px-3 py-2.5 rounded-xl bg-parchment border border-border-warm font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-mahogany mb-1">
                    Cash (₹)
                  </label>
                  <div className="px-3 py-2.5 rounded-xl bg-parchment-deep font-extrabold">
                    {formatINR(splitCashAmt)}
                  </div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={splitUpiTicked}
                  onChange={(e) => setSplitUpiTicked(e.target.checked)}
                  className="w-5 h-5 accent-pine"
                />
                <span>UPI {formatINR(splitUpiAmt)} received</span>
              </label>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={splitCashTicked}
                  onChange={(e) => setSplitCashTicked(e.target.checked)}
                  className="w-5 h-5 accent-pine"
                />
                <span>Cash {formatINR(splitCashAmt)} received</span>
              </label>
            </div>
            {splitUpiAmt >= 1 && (
              <UpiQrCard
                vpa={effectiveVpa}
                payeeName={effectivePayee}
                accountLabel={activeUpi?.label}
                amount={splitUpiAmt}
                reference={paymentRef}
                compact
              />
            )}
          </div>
        )}

        <div className="flex items-start gap-2 p-3 rounded-xl bg-pine/10 border border-pine/25 text-pine text-xs">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Stock is deducted <strong>only</strong> after you tap{" "}
            <strong>Payment Done</strong>. Going back leaves the pre-order
            untouched.
          </span>
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={handleConfirmPickupPayment}
          className="w-full py-4 rounded-2xl bg-pine hover:bg-pine/90 text-white font-extrabold text-base shadow-xl disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
        >
          <CheckCircle2 className="w-5 h-5" />
          <span>
            {submitting
              ? "Confirming Pickup…"
              : `Payment Done (${paymentMode}) · ${formatINR(balanceDue)}`}
          </span>
        </button>

        <button
          type="button"
          disabled={submitting}
          onClick={() => setSelected(null)}
          className="w-full py-3 rounded-xl bg-white border border-border-warm font-bold text-sm text-espresso flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Pickup Search</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-border-warm p-3.5 space-y-3 shadow-xs">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                searchOrders(e.target.value);
              }}
              placeholder="Enter 4-digit Pickup PIN, Order ID, phone, or name…"
              className="w-full min-w-0 pl-10 pr-4 py-3 rounded-xl bg-parchment/70 border border-border-warm text-base"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowQrScanner((v) => !v)}
            className="px-3.5 rounded-xl bg-mahogany text-parchment font-bold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <QrCode className="w-4 h-4" />
            <span>Scan QR</span>
          </button>
        </div>

        {showQrScanner && (
          <BarcodeScanner
            onScan={(code) => {
              setShowQrScanner(false);
              setQuery(code);
              searchOrders(code);
            }}
          />
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-xs font-semibold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-espresso/60">
          Searching pre-orders…
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-border-warm p-8 text-center text-sm text-espresso/75 font-semibold">
          {query.trim()
            ? "No approved order found for this PIN. Please check with admin."
            : "No approved pre-orders waiting for pickup yet."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {orders.map((po) => {
            const collectible = ["booked", "ready"].includes(po.status);
            const poBalance = round2(po.balance_amount ?? po.total);
            const poAdvance = round2(po.advance_amount ?? 0);
            return (
              <div
                key={po.id}
                className="bg-white rounded-2xl border border-border-warm p-4 space-y-2.5 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-extrabold text-base text-mahogany">
                        {po.order_no}
                      </span>
                      <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-parchment border border-border-warm">
                        PIN: {po.pickup_code}
                      </span>
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-pine/15 text-pine">
                        Approved
                      </span>
                    </div>
                    <div className="text-xs text-espresso/75 mt-1">
                      <strong>{po.customer_name}</strong> · {po.customer_phone}{" "}
                      · {po.pickup_date}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-lg font-extrabold text-cranberry">
                      {formatINR(poBalance)}
                    </div>
                    {poAdvance > 0 && (
                      <div className="text-[10px] font-bold text-pine">
                        Adv paid: {formatINR(poAdvance)}
                      </div>
                    )}
                  </div>
                </div>

                {collectible ? (
                  <button
                    type="button"
                    onClick={() => openPaymentFor(po)}
                    className="w-full py-3 rounded-xl bg-pine text-white font-bold text-sm cursor-pointer"
                  >
                    Collect Balance &amp; Show on Screen · {formatINR(poBalance)}
                  </button>
                ) : (
                  <p className="text-xs text-espresso/60 italic">
                    {po.status === "picked_up"
                      ? "Already collected and paid."
                      : po.status === "no_show"
                        ? "Marked No-Show — Admin must Reopen in Pre-Orders first."
                        : "Cancelled order."}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
