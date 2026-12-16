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
  Plus,
  Minus,
  Trash2,
  Percent,
} from "lucide-react";
import { BarcodeScanner } from "@/components/pos/BarcodeScanner";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import {
  extractFirstName,
  getPairedDisplay,
  pushDisplayState,
} from "@/lib/realtime/display";
import {
  completeMergedPreorderPickup,
  completePreorderPickup,
  findPreorders,
  groupMergedPreorders,
  type MergedPreorderRecord,
} from "@/lib/repositories/preorders";
import { listProducts } from "@/lib/repositories/products";
import { reservePaymentRef } from "@/lib/repositories/sales";
import { formatINR } from "@/lib/sku";
import { isValidVpa, round2 } from "@/lib/totals";
import type {
  Invoice,
  PaymentMode,
  PaymentSplitEntry,
  Product,
  StallSettings,
  UpiAccount,
} from "@/types/database";

interface EditablePickupLine {
  product_id: string;
  product_name: string;
  weight_size: string | null;
  mrp: number;
  unit_price: number;
  quantity: number;
}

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
  const [orders, setOrders] = useState<MergedPreorderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [showQrScanner, setShowQrScanner] = useState(false);

  // Selected order ready for Step 4 Payment (editable at pickup!)
  const [selected, setSelected] = useState<MergedPreorderRecord | null>(null);
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [editLines, setEditLines] = useState<EditablePickupLine[]>([]);
  const [itemsModified, setItemsModified] = useState(false);
  const [addSearch, setAddSearch] = useState("");
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [extraDiscMode, setExtraDiscMode] = useState<"flat" | "percent">("flat");
  const [extraDiscInput, setExtraDiscInput] = useState("");
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("UPI");
  const [paymentRef, setPaymentRef] = useState("");
  const [liveQrImageUrl, setLiveQrImageUrl] = useState<string | null>(null);
  const [splitUpiInput, setSplitUpiInput] = useState("");
  const [splitUpiTicked, setSplitUpiTicked] = useState(false);
  const [splitCashTicked, setSplitCashTicked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listProducts(false)
      .then((prods) => setCatalogProducts(prods.filter((p) => p.is_active)))
      .catch(() => {});
  }, []);

  const searchOrders = useCallback(async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      // Load full list first so multi-order customers always stay grouped even when searching by one PIN/Order No
      const raw = await findPreorders("");
      const merged = groupMergedPreorders(raw);
      const needle = q.trim().toLowerCase();
      const filtered = !needle
        ? merged
        : merged.filter((po) => {
            const hay = [
              po.order_no,
              po.pickup_code,
              po.customer_name,
              po.customer_phone,
              ...(po.mergedOrders?.flatMap((m) => [m.order_no, m.pickup_code]) || []),
            ]
              .join(" ")
              .toLowerCase();
            return hay.includes(needle);
          });
      setOrders(filtered);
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

  const itemsMrpSubtotal = round2(
    editLines.reduce((sum, l) => sum + l.mrp * l.quantity, 0)
  );
  const itemsNetSubtotal = round2(
    editLines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0)
  );
  const preorderItemsDiscount = Math.max(
    0,
    round2(itemsMrpSubtotal - itemsNetSubtotal)
  );
  const rawExtraDisc = Math.max(0, parseFloat(extraDiscInput || "0") || 0);
  const extraDiscountAmount = Math.min(
    itemsNetSubtotal,
    extraDiscMode === "percent"
      ? round2(itemsNetSubtotal * (Math.min(100, rawExtraDisc) / 100))
      : round2(rawExtraDisc)
  );
  const finalTotal = Math.max(0, round2(itemsNetSubtotal - extraDiscountAmount));
  const advancePaid = selected ? round2(selected.advance_amount ?? 0) : 0;
  const balanceDue = selected ? Math.max(0, round2(finalTotal - advancePaid)) : 0;

  const openPaymentFor = async (po: MergedPreorderRecord) => {
    setError(null);
    setSelected(po);
    setEditLines(
      po.items.map((it) => ({
        product_id: it.product_id,
        product_name: it.product_name,
        weight_size: it.weight_size,
        mrp: Number(it.mrp),
        unit_price: Number(it.unit_price),
        quantity: Number(it.quantity),
      }))
    );
    setItemsModified(false);
    setShowAddPicker(false);
    setAddSearch("");
    setExtraDiscMode("flat");
    setExtraDiscInput("");
    setPaymentMode("UPI");
    const due = round2(po.balance_amount ?? po.total);
    setSplitUpiInput(String(Math.floor(due / 2)));
    setSplitUpiTicked(false);
    setSplitCashTicked(false);
    const ref = await reservePaymentRef();
    setPaymentRef(ref);
  };

  const updateLineQty = (productId: string, delta: number) => {
    setItemsModified(true);
    setEditLines((prev) =>
      prev
        .map((l) =>
          l.product_id === productId
            ? { ...l, quantity: Math.max(0, l.quantity + delta) }
            : l
        )
        .filter((l) => l.quantity > 0)
    );
  };

  const addCatalogProduct = (p: Product) => {
    setItemsModified(true);
    setEditLines((prev) => {
      const existing = prev.find((l) => l.product_id === p.id);
      if (existing) {
        return prev.map((l) =>
          l.product_id === p.id ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [
        ...prev,
        {
          product_id: p.id,
          product_name: p.name,
          weight_size: p.weight_size || null,
          mrp: Number(p.selling_price),
          unit_price: Number(p.selling_price),
          quantity: 1,
        },
      ];
    });
    setShowAddPicker(false);
    setAddSearch("");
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
          ? splitUpiTicked
            ? 0
            : splitUpiAmt
          : 0;
    const cashAmt =
      paymentMode === "Cash"
        ? balanceDue
        : paymentMode === "Split"
          ? splitCashAmt
          : 0;

    const isMerged = Boolean(
      selected.mergedOrders && selected.mergedOrders.length > 1
    );
    const mergedHeader = isMerged
      ? `${selected.order_no} · PIN ${selected.pickup_code}`
      : undefined;
    const mergedBreakdown = isMerged
      ? `${selected.mergedOrders!
          .map((m) => `${m.order_no}: ${formatINR(m.balance_amount)}`)
          .join(" + ")} = ${formatINR(balanceDue)}`
      : undefined;

    pushDisplayState(paired, {
      status: "order_confirmed",
      customerFirstName: extractFirstName(selected.customer_name),
      items: editLines.map((it) => ({
        name: it.weight_size
          ? `${it.product_name} (${it.weight_size})`
          : it.product_name,
        qty: it.quantity,
        unitPrice: it.unit_price,
        lineTotal: round2(it.unit_price * it.quantity),
      })),
      subtotal: itemsMrpSubtotal,
      discountTotal: round2(
        preorderItemsDiscount + extraDiscountAmount + advancePaid
      ),
      totalAmount: balanceDue,
      upiAmount: upiAmt,
      cashAmount: cashAmt,
      paymentMode,
      paymentRef,
      qrImageUrl: liveQrImageUrl,
      mergedHeader,
      mergedBreakdown,
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
  }, [
    selected,
    editLines,
    itemsMrpSubtotal,
    preorderItemsDiscount,
    extraDiscountAmount,
    balanceDue,
    advancePaid,
    paymentMode,
    splitUpiAmt,
    splitCashAmt,
    splitUpiTicked,
    paymentRef,
    liveQrImageUrl,
  ]);

  const handleConfirmPickupPayment = async () => {
    if (!selected || submitting) return;
    setError(null);

    if (
      paymentMode === "Split" &&
      (!splitValid || !splitUpiTicked)
    ) {
      setError("Complete the UPI split payment first.");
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

    if (editLines.length === 0) {
      setError("Add at least one item before completing pickup.");
      return;
    }

    setSubmitting(true);
    try {
      const isMerged = Boolean(selected.mergedIds && selected.mergedIds.length > 1);
      const editedPayload = itemsModified
        ? editLines.map((l) => ({
            product_id: l.product_id,
            quantity: l.quantity,
            item_discount_amount: round2(
              Math.max(0, (l.mrp - l.unit_price) * l.quantity)
            ),
          }))
        : null;
      const extraReason =
        extraDiscountAmount > 0
          ? extraDiscMode === "percent"
            ? `${rawExtraDisc}% pickup discount`
            : `₹${extraDiscountAmount} pickup discount`
          : null;

      const invoice = isMerged
        ? await completeMergedPreorderPickup({
            preorderIds: selected.mergedIds!,
            paymentMode,
            payments,
            upiAccountId: paymentMode === "Cash" ? null : (activeUpi?.id ?? null),
            paymentRef,
            clientOfflineId: `merged-preorder-${selected.mergedIds!.join("-")}`,
            editedItems: editedPayload,
            extraDiscountAmount,
            extraDiscountReason: extraReason,
          })
        : await completePreorderPickup({
            preorderId: selected.id,
            paymentMode,
            payments,
            upiAccountId: paymentMode === "Cash" ? null : (activeUpi?.id ?? null),
            paymentRef,
            clientOfflineId: `preorder-${selected.id}`,
            editedItems: editedPayload,
            extraDiscountAmount,
            extraDiscountReason: extraReason,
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
                  {formatINR(finalTotal)}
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

          {selected.mergedOrders && selected.mergedOrders.length > 1 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-950">
                  Merged Payment Breakdown ({selected.mergedOrders.length} Orders)
                </span>
                <span className="font-mono text-[11px] font-bold text-amber-900">
                  PIN: {selected.pickup_code}
                </span>
              </div>
              <div className="font-mono text-xs sm:text-sm font-extrabold text-mahogany">
                {selected.mergedOrders
                  .map((m) => `${m.order_no} (${formatINR(m.balance_amount)})`)
                  .join(" + ")}{" "}
                = {formatINR(balanceDue)}
              </div>
              <div className="text-[11px] text-amber-900/85">
                Combined Advance Paid:{" "}
                {selected.mergedOrders
                  .map((m) => formatINR(m.advance_amount))
                  .join(" + ")}{" "}
                = <strong>{formatINR(advancePaid)}</strong>
              </div>
            </div>
          )}

          {/* Editable Pre-Order Items */}
          <div className="bg-parchment rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-mahogany">
                Order Items ({editLines.reduce((s, l) => s + l.quantity, 0)})
              </span>
              <button
                type="button"
                onClick={() => setShowAddPicker((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-mahogany text-parchment text-[11px] font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showAddPicker ? "Close" : "Add Item"}</span>
              </button>
            </div>

            {showAddPicker && (
              <div className="p-2.5 rounded-xl bg-white border border-border-warm space-y-2">
                <input
                  type="search"
                  value={addSearch}
                  onChange={(e) => setAddSearch(e.target.value)}
                  placeholder="Search any product to add (cakes, gifts…)"
                  className="w-full px-3 py-2 rounded-lg bg-parchment border border-border-warm text-xs"
                />
                <div className="max-h-40 overflow-y-auto divide-y divide-parchment-deep">
                  {catalogProducts
                    .filter((p) => {
                      const q = addSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        p.name.toLowerCase().includes(q) ||
                        p.sku.toLowerCase().includes(q)
                      );
                    })
                    .slice(0, 12)
                    .map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addCatalogProduct(p)}
                        className="w-full py-2 px-1 flex items-center justify-between text-left hover:bg-parchment/70 text-xs cursor-pointer"
                      >
                        <span className="font-semibold text-espresso truncate pr-2">
                          {p.name}
                          {p.weight_size ? ` (${p.weight_size})` : ""}
                        </span>
                        <span className="font-mono font-bold text-pine shrink-0">
                          + {formatINR(p.selling_price)}
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {editLines.length === 0 ? (
              <div className="text-xs text-cranberry font-bold py-2 text-center">
                No items left — tap &quot;Add Item&quot; to add products.
              </div>
            ) : (
              <div className="divide-y divide-border-warm/60">
                {editLines.map((it) => (
                  <div
                    key={it.product_id}
                    className="py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-espresso break-words leading-snug">
                        {it.product_name}
                      </div>
                      <div className="text-[11px] text-espresso/65">
                        {formatINR(it.unit_price)} each
                        {it.unit_price < it.mrp && (
                          <span className="ml-1 line-through opacity-60">
                            {formatINR(it.mrp)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateLineQty(it.product_id, -1)}
                        className="w-7 h-7 rounded-lg bg-white border border-border-warm flex items-center justify-center cursor-pointer"
                        aria-label="Decrease quantity"
                      >
                        {it.quantity === 1 ? (
                          <Trash2 className="w-3.5 h-3.5 text-cranberry" />
                        ) : (
                          <Minus className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <span className="w-5 text-center font-extrabold">
                        {it.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateLineQty(it.product_id, 1)}
                        className="w-7 h-7 rounded-lg bg-mahogany text-parchment flex items-center justify-center cursor-pointer"
                        aria-label="Increase quantity"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-mono font-bold text-mahogany w-14 text-right">
                        {formatINR(round2(it.unit_price * it.quantity))}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Extra Discount at Pickup */}
            <div className="pt-2 border-t border-border-warm flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-mahogany inline-flex items-center gap-1">
                <Percent className="w-3.5 h-3.5 text-cranberry" />
                <span>Extra Pickup Discount</span>
              </span>
              <div className="flex items-center gap-1.5">
                <div className="inline-flex rounded-lg overflow-hidden border border-border-warm bg-white text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setExtraDiscMode("flat")}
                    className={`px-2 py-1 cursor-pointer ${
                      extraDiscMode === "flat"
                        ? "bg-mahogany text-parchment"
                        : "text-espresso/70"
                    }`}
                  >
                    ₹
                  </button>
                  <button
                    type="button"
                    onClick={() => setExtraDiscMode("percent")}
                    className={`px-2 py-1 cursor-pointer ${
                      extraDiscMode === "percent"
                        ? "bg-mahogany text-parchment"
                        : "text-espresso/70"
                    }`}
                  >
                    %
                  </button>
                </div>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={extraDiscInput}
                  onChange={(e) => setExtraDiscInput(e.target.value)}
                  placeholder="0"
                  className="w-20 px-2.5 py-1 rounded-lg bg-white border border-border-warm text-xs font-mono font-bold text-right"
                />
              </div>
            </div>

            {extraDiscountAmount > 0 && (
              <div className="flex justify-between text-xs font-bold text-pine">
                <span>Extra Pickup Discount Applied</span>
                <span>−{formatINR(extraDiscountAmount)}</span>
              </div>
            )}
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
            amount={balanceDue}
            reference={paymentRef}
            customerName={selected.customer_name}
            onQrReady={setLiveQrImageUrl}
            onRazorpayPaid={() => {
              handleConfirmPickupPayment();
            }}
          />
        )}

        {paymentMode === "Split" && (
          <div className="space-y-3">
            {!splitUpiTicked ? (
              <>
                <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-mahogany">
                      Step 1 of 2 · Collect UPI First
                    </span>
                    <span className="text-base font-extrabold text-cranberry">
                      Balance {formatINR(balanceDue)}
                    </span>
                  </div>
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
                          setSplitCashTicked(false);
                        }}
                        className="w-full px-3 py-2.5 rounded-xl bg-parchment border border-border-warm font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-mahogany mb-1">
                        Remaining Cash (₹)
                      </label>
                      <div className="px-3 py-2.5 rounded-xl bg-parchment-deep font-extrabold">
                        {formatINR(splitCashAmt)}
                      </div>
                    </div>
                  </div>
                </div>
                {splitUpiAmt >= 1 && (
                  <UpiQrCard
                    amount={splitUpiAmt}
                    reference={paymentRef}
                    customerName={selected.customer_name}
                    onQrReady={setLiveQrImageUrl}
                    onRazorpayPaid={() => {
                      setSplitUpiTicked(true);
                      setSplitCashTicked(true);
                    }}
                  />
                )}
              </>
            ) : (
              <div className="bg-white rounded-3xl border-2 border-pine/40 p-5 space-y-4 shadow-sm">
                <div className="p-3.5 rounded-2xl bg-pine/12 border border-pine/30 flex items-center gap-2.5 text-pine">
                  <CheckCircle2 className="w-6 h-6 shrink-0" />
                  <div>
                    <div className="font-extrabold text-sm">
                      Step 1 Complete · UPI {formatINR(splitUpiAmt)} Verified!
                    </div>
                    <div className="text-xs opacity-85">
                      Now collect the remaining cash below to complete pickup.
                    </div>
                  </div>
                </div>
                <div className="text-center py-2 space-y-1">
                  <div className="text-xs font-bold uppercase tracking-wider text-espresso/60">
                    Step 2 of 2 · Collect Remaining Cash
                  </div>
                  <div className="text-4xl font-extrabold text-cranberry">
                    {formatINR(splitCashAmt)}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex items-start gap-2 p-3 rounded-xl bg-pine/10 border border-pine/25 text-pine text-xs">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Stock is deducted <strong>automatically</strong> once payment is
            verified. Going back leaves the pre-order untouched.
          </span>
        </div>

        {(paymentMode === "Cash" ||
          balanceDue <= 0 ||
          (paymentMode === "Split" && splitUpiTicked)) && (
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
                : paymentMode === "Split"
                  ? `Payment Received (Cash ${formatINR(splitCashAmt)}) · Complete Pickup`
                  : `Payment Received (Cash) · ${formatINR(balanceDue)}`}
            </span>
          </button>
        )}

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
                      {po.mergedOrders && po.mergedOrders.length > 1 && (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 border border-amber-300">
                          Merged · {po.mergedOrders.length} Orders
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-espresso/75 mt-1">
                      <strong>{po.customer_name}</strong> · {po.customer_phone}{" "}
                      · {po.pickup_date}
                    </div>
                    {po.mergedOrders && po.mergedOrders.length > 1 && (
                      <div className="mt-1.5 inline-block px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 font-mono text-[11px] font-bold text-amber-950">
                        {po.mergedOrders
                          .map((m) => `${m.order_no}: ${formatINR(m.balance_amount)}`)
                          .join(" + ")}{" "}
                        = {formatINR(poBalance)}
                      </div>
                    )}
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
