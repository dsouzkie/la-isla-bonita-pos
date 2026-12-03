"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CalendarCheck,
  Plus,
  Search,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Share2,
  ArrowRight,
  ChefHat,
  X,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  ExternalLink,
  Printer,
} from "lucide-react";
import { jsPDF } from "jspdf";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import { useIsLaptop } from "@/lib/use-device";
import { listProducts } from "@/lib/repositories/products";
import {
  adminApprovePreorder,
  adminListPreorders,
  adminRejectPreorder,
  createStaffPreorder,
  findPreorders,
  sendPreorderVerifiedEmail,
  updatePreorderStatus,
  type AdminPreorderRecord,
  type PreorderRecord,
} from "@/lib/repositories/preorders";
import { formatINR } from "@/lib/sku";
import type { Product } from "@/types/database";

type ViewTab = "verify" | "today" | "tomorrow" | "active" | "closed" | "bake";

const EVENT_MAPS_URL = "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7";

function buildVerifiedWhatsAppUrl(params: {
  phone: string;
  customerName: string;
  orderNo: string;
  pickupPin: string;
  itemsSummary: string;
  advancePaid: number;
  balanceDue: number;
}): string {
  const digits = params.phone.replace(/\D/g, "").slice(-10);
  const msg = [
    `Hi ${params.customerName}! 🎄`,
    ``,
    `Your cake pre-order *${params.orderNo}* with *La Isla Bonita × Marcelino's* has been *successfully verified*! ✅`,
    ``,
    `🔑 *Your 4-Digit Pickup PIN:* *${params.pickupPin}*`,
    ``,
    `📍 *Pickup Details:*`,
    `• Stall: La Isla Bonita Stall`,
    `• Event: Jingle Rock 2026`,
    `• Date: 18 December 2026`,
    `• Venue: St. John's Medical College and Hospital`,
    `• Google Maps: ${EVENT_MAPS_URL}`,
    ``,
    `🍰 *Order:* ${params.itemsSummary}`,
    ...(params.advancePaid > 0
      ? [
          `✅ 20% Advance Paid: ${formatINR(params.advancePaid)}`,
          `💳 Balance Due at Pickup: *${formatINR(params.balanceDue)}*`,
        ]
      : [`💳 Amount Payable at Pickup: *${formatINR(params.balanceDue)}*`]),
    ``,
    `Just tell us your 4-digit PIN at our stall to collect your order!`,
    `Wishing you a joyful Merry Christmas! ✨`,
    `— La Isla Bonita (+91 7829000325)`,
  ].join("\n");
  return `https://wa.me/91${digits}?text=${encodeURIComponent(msg)}`;
}

const REJECT_REASONS = [
  "Payment not received",
  "Amount mismatch",
  "Unclear / invalid screenshot",
  "Duplicate order",
  "Other",
];

function isoDateOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export default function PreordersPage() {
  const { isAdmin } = useAuth();
  const { isLaptop } = useIsLaptop();

  const [orders, setOrders] = useState<PreorderRecord[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<AdminPreorderRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ViewTab>("active");
  const [didAutoSelectVerify, setDidAutoSelectVerify] = useState(false);
  const [search, setSearch] = useState("");
  const [busyVerifyId, setBusyVerifyId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminPreorderRecord | null>(null);
  const [rejectReason, setRejectReason] = useState(REJECT_REASONS[0]);
  const [justApprovedOrder, setJustApprovedOrder] =
    useState<AdminPreorderRecord | null>(null);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Create Staff Pre-order Modal (laptop only)
  const [createOpen, setCreateOpen] = useState(false);
  const [cName, setCName] = useState("");
  const [cPhone, setCPhone] = useState("");
  const [cEmail, setCEmail] = useState("");
  const [cDate, setCDate] = useState(() => isoDateOffset(1));
  const [cSlot, setCSlot] = useState("11:00-13:00");
  const [cMsg, setCMsg] = useState("");
  const [cNotes, setCNotes] = useState("");
  const [cItems, setCItems] = useState<{ product_id: string; quantity: number }[]>(
    []
  );
  const [saving, setSaving] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [po, prods, pending] = await Promise.all([
        findPreorders(""),
        listProducts(false),
        isAdmin ? adminListPreorders("PENDING_VERIFICATION", "") : Promise.resolve([]),
      ]);
      setOrders(po);
      setProducts(prods);
      setPendingApprovals(pending);
      if (isAdmin && !didAutoSelectVerify && pending.length > 0) {
        setTab("verify");
        setDidAutoSelectVerify(true);
      }
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not load pre-orders.",
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin, didAutoSelectVerify]);

  const handleApprovePreorder = async (order: AdminPreorderRecord) => {
    setBusyVerifyId(order.id);
    setToast(null);
    try {
      await adminApprovePreorder(order.id);
      sendPreorderVerifiedEmail(order).catch(() => {});
      setJustApprovedOrder(order);
      setToast({
        type: "ok",
        text: `Verified ${order.order_id} (PIN ${order.pickup_pin}) — confirmation email sent & now live in POS Pickup tab!`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to approve pre-order.",
      });
    } finally {
      setBusyVerifyId(null);
    }
  };

  const handleConfirmRejectPreorder = async () => {
    if (!rejectTarget) return;
    setBusyVerifyId(rejectTarget.id);
    setToast(null);
    try {
      await adminRejectPreorder(rejectTarget.id, rejectReason);
      setToast({
        type: "ok",
        text: `Rejected ${rejectTarget.order_id} (${rejectReason}).`,
      });
      setRejectTarget(null);
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to reject pre-order.",
      });
    } finally {
      setBusyVerifyId(null);
    }
  };

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const marcelinosProducts = useMemo(
    () =>
      products.filter(
        (p) => p.is_active && !p.is_combo && p.brand_id === "marcelinos"
      ),
    [products]
  );

  const todayStr = isoDateOffset(0);
  const tomorrowStr = isoDateOffset(1);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (tab === "today") {
        if (o.pickup_date !== todayStr || !["booked", "ready"].includes(o.status))
          return false;
      } else if (tab === "tomorrow") {
        if (
          o.pickup_date !== tomorrowStr ||
          !["booked", "ready"].includes(o.status)
        )
          return false;
      } else if (tab === "active") {
        if (!["booked", "ready"].includes(o.status)) return false;
      } else if (tab === "closed") {
        if (["booked", "ready"].includes(o.status)) return false;
      }

      if (!q) return true;
      return (
        o.order_no.toLowerCase().includes(q) ||
        o.pickup_code.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.customer_phone.includes(q)
      );
    });
  }, [orders, tab, search, todayStr, tomorrowStr]);

  // Production / Bake Sheet grouped by pickup_date -> product
  const bakeSheet = useMemo(() => {
    const map = new Map<
      string,
      Map<string, { name: string; size: string; qty: number }>
    >();
    for (const o of orders) {
      if (!["booked", "ready"].includes(o.status)) continue;
      if (!map.has(o.pickup_date)) map.set(o.pickup_date, new Map());
      const dateMap = map.get(o.pickup_date)!;
      for (const item of o.items) {
        const key = `${item.product_name}||${item.weight_size || ""}`;
        const prev = dateMap.get(key) || {
          name: item.product_name,
          size: item.weight_size || "",
          qty: 0,
        };
        prev.qty += item.quantity;
        dateMap.set(key, prev);
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, itemsMap]) => ({
        date,
        items: Array.from(itemsMap.values()).sort((a, b) => b.qty - a.qty),
      }));
  }, [orders]);

  const handlePrintBakePdf = () => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setFillColor(23, 89, 74);
    doc.rect(0, 0, 210, 8, "F");
    doc.setFont("times", "bold");
    doc.setFontSize(18);
    doc.setTextColor(23, 89, 74);
    doc.text("Marcelino's — Pre-Order Bake Sheet", 16, 20);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(90, 90, 90);
    doc.text(`Generated ${new Date().toLocaleString("en-IN")}`, 16, 26);

    let y = 36;
    for (const day of bakeSheet) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.setTextColor(200, 85, 73);
      doc.text(`Pickup Date: ${day.date}`, 16, y);
      y += 6;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10.5);
      doc.setTextColor(30, 36, 33);
      for (const it of day.items) {
        doc.text(
          `• ${it.name}${it.size ? ` (${it.size})` : ""}`,
          20,
          y
        );
        doc.setFont("helvetica", "bold");
        doc.text(`${it.qty} pcs`, 190, y, { align: "right" });
        doc.setFont("helvetica", "normal");
        y += 6;
      }
      y += 4;
    }
    doc.save(`marcelinos-bake-sheet-${todayStr}.pdf`);
  };

  const handleStatusChange = async (
    po: PreorderRecord,
    next: "ready" | "cancelled" | "booked"
  ) => {
    setToast(null);
    let reason: string | undefined;
    if (next === "cancelled") {
      const r = window.prompt(`Reason for cancelling ${po.order_no}:`);
      if (r === null) return;
      reason = r || "Cancelled by team member";
    }
    try {
      await updatePreorderStatus(po.id, next, reason);
      setToast({
        type: "ok",
        text: `${po.order_no} updated to ${next.toUpperCase()}.`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Status update failed.",
      });
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    if (cItems.length === 0) {
      setCreateErr("Add at least one Marcelino's product.");
      return;
    }
    setSaving(true);
    try {
      const res = await createStaffPreorder({
        items: cItems,
        customer_name: cName,
        customer_phone: cPhone,
        customer_email: cEmail || undefined,
        pickup_date: cDate,
        pickup_slot: cSlot,
        message_on_cake: cMsg || undefined,
        notes: cNotes || undefined,
      });
      setCreateOpen(false);
      setCName("");
      setCPhone("");
      setCEmail("");
      setCMsg("");
      setCNotes("");
      setCItems([]);
      setToast({
        type: "ok",
        text: `Created pre-order ${res.order_no} (Code: ${res.pickup_code}) · Pay ${formatINR(res.total)} at pickup.`,
      });
      await loadAll();
    } catch (err) {
      setCreateErr(
        err instanceof Error ? err.message : "Could not create pre-order."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany flex items-center gap-2">
              <CalendarCheck className="w-7 h-7 text-cranberry" />
              <span>Pre-Orders (Pay at Pickup)</span>
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              5% off locked at booking · Stock is deducted only when paid at
              pickup
            </p>
          </div>

          <div className="flex items-center gap-2">
            {bakeSheet.length > 0 && (
              <button
                type="button"
                onClick={handlePrintBakePdf}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
              >
                <Printer className="w-4 h-4 text-cranberry" />
                <span>Bake Sheet PDF</span>
              </button>
            )}
            {isLaptop && (
              <button
                type="button"
                onClick={() => {
                  setCreateErr(null);
                  setCItems(
                    marcelinosProducts[0]
                      ? [{ product_id: marcelinosProducts[0].id, quantity: 1 }]
                      : []
                  );
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-xs sm:text-sm shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Write Pre-Order</span>
              </button>
            )}
          </div>
        </div>

        {justApprovedOrder && (
          <div className="p-4 rounded-2xl bg-[#25D366]/10 border-2 border-[#25D366]/50 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="space-y-0.5">
              <div className="text-sm font-extrabold text-pine flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {justApprovedOrder.order_id} verified! Send confirmation to{" "}
                  {justApprovedOrder.customer_name}
                </span>
              </div>
              <p className="text-xs text-espresso/75">
                PIN <strong className="font-mono">{justApprovedOrder.pickup_pin}</strong> ·{" "}
                {justApprovedOrder.customer_phone} · Balance:{" "}
                <strong>{formatINR(justApprovedOrder.balance_due)}</strong>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={buildVerifiedWhatsAppUrl({
                  phone: justApprovedOrder.customer_phone,
                  customerName: justApprovedOrder.customer_name,
                  orderNo: justApprovedOrder.order_id,
                  pickupPin: justApprovedOrder.pickup_pin,
                  itemsSummary: justApprovedOrder.items
                    .map((it) => `${it.name} × ${it.qty}`)
                    .join(", "),
                  advancePaid: justApprovedOrder.advance_paid,
                  balanceDue: justApprovedOrder.balance_due,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-extrabold text-xs sm:text-sm shadow-sm"
              >
                <Share2 className="w-4 h-4" />
                <span>Send Verified on WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => setJustApprovedOrder(null)}
                className="p-2 rounded-xl border border-border-warm bg-white text-espresso/60 hover:text-espresso cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {toast && (
          <div
            className={`p-3.5 rounded-xl border text-sm font-medium flex items-center gap-2 ${
              toast.type === "ok"
                ? "bg-pine/10 border-pine/30 text-pine"
                : "bg-cranberry/10 border-cranberry/30 text-cranberry"
            }`}
          >
            {toast.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}

        {/* Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setTab("verify")}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap cursor-pointer ${
                tab === "verify"
                  ? "bg-cranberry text-white shadow-xs"
                  : "bg-white border border-cranberry/40 text-cranberry hover:bg-cranberry/5"
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Verify Payments</span>
              {pendingApprovals.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                    tab === "verify"
                      ? "bg-white text-cranberry"
                      : "bg-cranberry text-white"
                  }`}
                >
                  {pendingApprovals.length}
                </span>
              )}
            </button>
          )}
          {(
            [
              { id: "active", label: "Approved / Open" },
              { id: "today", label: "Pickups Today" },
              { id: "tomorrow", label: "Tomorrow" },
              { id: "bake", label: "Bake Sheet" },
              { id: "closed", label: "Completed / Cancelled" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap cursor-pointer ${
                tab === t.id
                  ? "bg-mahogany text-parchment shadow-xs"
                  : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "verify" && isAdmin ? (
          <div className="space-y-4">
            {loading ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/60">
                Loading pending pre-orders…
              </div>
            ) : pendingApprovals.length === 0 ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-pine mx-auto" />
                <div className="font-serif text-lg font-bold text-mahogany">
                  All Caught Up!
                </div>
                <p className="text-xs text-espresso/65">
                  No pre-orders waiting for payment verification right now.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {pendingApprovals.map((po) => {
                  const busy = busyVerifyId === po.id;
                  return (
                    <div
                      key={po.id}
                      className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-extrabold text-sm text-mahogany">
                              {po.order_id}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-mono text-xs font-extrabold">
                              PIN {po.pickup_pin}
                            </span>
                          </div>
                          <div className="font-bold text-base text-espresso mt-0.5">
                            {po.customer_name}
                          </div>
                          <div className="text-xs text-espresso/70">
                            {po.customer_phone}
                            {po.customer_email ? ` · ${po.customer_email}` : ""}
                          </div>
                          <div className="text-[11px] text-espresso/50 mt-0.5">
                            {new Date(po.created_at).toLocaleString("en-IN", {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] uppercase tracking-wider text-espresso/55 font-bold">
                            20% Advance
                          </div>
                          <div className="font-mono font-extrabold text-lg text-pine">
                            {formatINR(po.advance_paid)}
                          </div>
                          <div className="text-[11px] text-cranberry font-bold">
                            Bal: {formatINR(po.balance_due)}
                          </div>
                        </div>
                      </div>

                      {po.duplicate_flag && (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                          <span>{po.duplicate_flag}</span>
                        </div>
                      )}

                      <div className="p-2.5 rounded-xl bg-parchment border border-border-warm text-xs space-y-1">
                        {po.items.map((it, idx) => (
                          <div
                            key={`${po.id}-${it.sku}-${idx}`}
                            className="flex justify-between gap-2"
                          >
                            <span className="font-medium text-espresso">
                              {it.name}{" "}
                              {it.size_label ? `(${it.size_label})` : ""} ×{" "}
                              {it.qty}
                            </span>
                            <span className="font-mono font-bold text-mahogany shrink-0">
                              {formatINR(it.line_total)}
                            </span>
                          </div>
                        ))}
                        <div className="pt-1 mt-1 border-t border-border-warm flex justify-between font-bold">
                          <span>Total (after 10% off)</span>
                          <span className="font-mono">
                            {formatINR(po.discounted_total)}
                          </span>
                        </div>
                        {po.upi_txn_id && (
                          <div className="text-[11px] text-espresso/70 pt-0.5">
                            UTR: <strong className="font-mono">{po.upi_txn_id}</strong>
                          </div>
                        )}
                        {po.notes && (
                          <div className="text-[11px] text-espresso/70">
                            Note: {po.notes}
                          </div>
                        )}
                      </div>

                      {po.screenshot_url ? (
                        <div className="space-y-1.5">
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(po.screenshot_url)}
                            className="w-full rounded-xl overflow-hidden border border-border-warm bg-parchment-deep/50 p-1.5 hover:border-cranberry transition-colors cursor-pointer"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={po.screenshot_url}
                              alt={`Payment proof for ${po.order_id}`}
                              className="max-h-56 mx-auto rounded-lg object-contain"
                            />
                          </button>
                          <div className="flex items-center justify-between text-[11px]">
                            <button
                              type="button"
                              onClick={() => setLightboxUrl(po.screenshot_url)}
                              className="text-cranberry font-bold hover:underline cursor-pointer"
                            >
                              Tap screenshot to zoom
                            </button>
                            <a
                              href={po.screenshot_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-espresso/70 hover:text-mahogany font-semibold"
                            >
                              <span>Open in tab</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      ) : (
                        <div className="p-3 rounded-xl bg-cranberry/10 text-cranberry text-xs font-bold">
                          No screenshot uploaded.
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleApprovePreorder(po)}
                          className="py-2.5 px-3 rounded-xl bg-pine hover:bg-pine/90 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>{busy ? "Working…" : "Approve"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRejectReason(REJECT_REASONS[0]);
                            setRejectTarget(po);
                          }}
                          className="py-2.5 px-3 rounded-xl bg-white border border-cranberry/40 text-cranberry hover:bg-cranberry/5 font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="w-4 h-4" />
                          <span>Reject</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : tab === "bake" ? (
          <div className="space-y-4">
            {bakeSheet.length === 0 ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/60">
                No open pre-orders to bake.
              </div>
            ) : (
              bakeSheet.map((day) => (
                <div
                  key={day.date}
                  className="bg-white rounded-2xl border border-border-warm p-4 space-y-2.5 shadow-xs"
                >
                  <h2 className="font-serif text-lg font-bold text-mahogany flex items-center gap-2">
                    <ChefHat className="w-5 h-5 text-cranberry" />
                    <span>Pickup Date: {day.date}</span>
                  </h2>
                  <div className="divide-y divide-parchment-deep text-sm">
                    {day.items.map((it) => (
                      <div
                        key={`${it.name}-${it.size}`}
                        className="py-2 flex items-center justify-between"
                      >
                        <span className="font-semibold text-espresso">
                          {it.name}
                          {it.size ? ` (${it.size})` : ""}
                        </span>
                        <span className="px-3 py-1 rounded-full bg-cranberry/12 text-cranberry font-extrabold text-xs">
                          {it.qty} pcs
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order ID (PO-1001), pickup code, customer name or phone…"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-white border border-border-warm text-base"
              />
            </div>

            {loading ? (
              <div className="py-10 text-center text-sm text-espresso/60">
                Loading pre-orders…
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/65">
                No pre-orders in this view.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredOrders.map((po) => {
                  const isOverdue =
                    ["booked", "ready"].includes(po.status) &&
                    po.pickup_date < todayStr;
                  return (
                    <div
                      key={po.id}
                      className={`bg-white rounded-2xl border p-4 space-y-3 shadow-xs ${
                        isOverdue ? "border-cranberry/50" : "border-border-warm"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-extrabold text-base text-mahogany">
                              {po.order_no}
                            </span>
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-parchment border border-border-warm text-espresso">
                              Code: {po.pickup_code}
                            </span>
                            <span
                              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                po.status === "ready"
                                  ? "bg-pine text-white"
                                  : po.status === "booked"
                                    ? "bg-amber-100 text-amber-900"
                                    : po.status === "picked_up"
                                      ? "bg-pine/15 text-pine"
                                      : "bg-cranberry/15 text-cranberry"
                              }`}
                            >
                              {po.status.replace("_", " ")}
                            </span>
                            {isOverdue && (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-cranberry text-white">
                                Overdue
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-espresso/75 mt-1">
                            <strong>{po.customer_name}</strong> ·{" "}
                            {po.customer_phone} · Pickup:{" "}
                            <strong>{po.pickup_date}</strong>
                            {po.pickup_slot ? ` (${po.pickup_slot})` : ""}
                          </div>
                          {po.message_on_cake && (
                            <div className="text-xs text-mahogany italic mt-0.5">
                              Cake message: &ldquo;{po.message_on_cake}&rdquo;
                            </div>
                          )}
                        </div>

                        <div className="text-right">
                          <div className="text-lg font-extrabold text-cranberry">
                            {formatINR(po.total)}
                          </div>
                          <div className="text-[11px] text-pine font-semibold">
                            {po.discount_percent}% pre-order off
                          </div>
                        </div>
                      </div>

                      <div className="text-xs bg-parchment/70 rounded-xl px-3 py-2 space-y-1">
                        {po.items.map((it) => (
                          <div key={it.id} className="flex justify-between">
                            <span>
                              {it.product_name}
                              {it.weight_size ? ` (${it.weight_size})` : ""} ×{" "}
                              {it.quantity}
                            </span>
                            <span className="font-bold">
                              {formatINR(it.line_total)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {["booked", "ready"].includes(po.status) && (
                          <Link
                            href={`/pos?pickup=${encodeURIComponent(po.order_no)}`}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine text-white font-bold text-xs"
                          >
                            <span>Collect in POS</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </Link>
                        )}
                        {po.status === "booked" && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(po, "ready")}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-mahogany text-parchment font-bold text-xs cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark Ready</span>
                          </button>
                        )}
                        <a
                          href={buildVerifiedWhatsAppUrl({
                            phone: po.customer_phone,
                            customerName: po.customer_name,
                            orderNo: po.order_no,
                            pickupPin: po.pickup_code,
                            itemsSummary: po.items
                              .map((it) => `${it.product_name} × ${it.quantity}`)
                              .join(", "),
                            advancePaid: Number(po.advance_amount ?? 0),
                            balanceDue: Number(po.balance_amount ?? po.total),
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-xs shadow-xs"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>Send Verified on WhatsApp</span>
                        </a>
                        {["booked", "ready"].includes(po.status) && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(po, "cancelled")}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cranberry/10 text-cranberry font-bold text-xs cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Cancel</span>
                          </button>
                        )}
                        {po.status === "no_show" && isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(po, "booked")}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-amber-100 text-amber-900 font-bold text-xs cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Reopen (Admin)</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Write Staff Pre-order Modal (Laptop) */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="bg-parchment w-full max-w-lg max-h-[92vh] rounded-2xl shadow-2xl border border-border-warm flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 bg-mahogany text-parchment flex items-center justify-between">
              <div>
                <h2 className="font-serif text-lg font-bold">
                  Write Pre-Order (Pay at Pickup)
                </h2>
                <p className="text-xs text-gold">
                  Marcelino&apos;s items · Auto 5% pre-order discount
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded-lg bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 overflow-y-auto flex-1">
              {createErr && (
                <div className="p-3 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-xs font-semibold">
                  {createErr}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={cName}
                  onChange={(e) => setCName(e.target.value)}
                  placeholder="Customer name *"
                  className="px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                />
                <input
                  type="tel"
                  required
                  maxLength={10}
                  value={cPhone}
                  onChange={(e) => setCPhone(e.target.value)}
                  placeholder="10-digit phone *"
                  className="px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                />
              </div>

              <input
                type="email"
                value={cEmail}
                onChange={(e) => setCEmail(e.target.value)}
                placeholder="Customer email (for confirmation)"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
              />

              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="date"
                  required
                  value={cDate}
                  onChange={(e) => setCDate(e.target.value)}
                  className="px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                />
                <select
                  value={cSlot}
                  onChange={(e) => setCSlot(e.target.value)}
                  className="px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                >
                  <option value="10:00-12:00">10:00 – 12:00</option>
                  <option value="12:00-15:00">12:00 – 15:00</option>
                  <option value="15:00-18:00">15:00 – 18:00</option>
                  <option value="18:00-21:00">18:00 – 21:00</option>
                </select>
              </div>

              {/* Items */}
              <div className="p-3 rounded-xl bg-white border border-border-warm space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-mahogany">
                    Marcelino&apos;s Items *
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (marcelinosProducts[0]) {
                        setCItems((prev) => [
                          ...prev,
                          { product_id: marcelinosProducts[0].id, quantity: 1 },
                        ]);
                      }
                    }}
                    className="text-xs font-bold text-cranberry cursor-pointer"
                  >
                    + Add item
                  </button>
                </div>

                {marcelinosProducts.length === 0 ? (
                  <p className="text-xs text-cranberry">
                    No active Marcelino&apos;s products found. Mark a product as
                    Marcelino&apos;s in Products first.
                  </p>
                ) : (
                  cItems.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <select
                        value={row.product_id}
                        onChange={(e) =>
                          setCItems((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, product_id: e.target.value }
                                : r
                            )
                          )
                        }
                        className="min-w-0 flex-1 h-11 px-2.5 rounded-lg bg-parchment border border-border-warm text-sm"
                      >
                        {marcelinosProducts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.weight_size ? ` (${p.weight_size})` : ""} —{" "}
                            {formatINR(p.selling_price)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={row.quantity}
                        onChange={(e) =>
                          setCItems((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    quantity: Math.max(
                                      1,
                                      parseInt(e.target.value || "1", 10)
                                    ),
                                  }
                                : r
                            )
                          )
                        }
                        className="w-16 px-2 py-2 rounded-lg bg-parchment border border-border-warm text-xs text-center font-bold"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setCItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="text-cranberry p-1 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              <input
                type="text"
                value={cMsg}
                onChange={(e) => setCMsg(e.target.value)}
                placeholder="Message on cake (optional)"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
              />
              <input
                type="text"
                value={cNotes}
                onChange={(e) => setCNotes(e.target.value)}
                placeholder="Notes (optional)"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
              />
            </div>

            <div className="p-4 bg-white border-t border-border-warm flex gap-2.5">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="flex-1 py-3 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex-1 py-3 rounded-xl bg-cranberry text-white font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? "Creating…" : "Create Pre-Order"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Full-Screen Payment Screenshot Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="w-6 h-6" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxUrl}
            alt="Payment screenshot full screen"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[95vw] rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}

      {/* Reject Pre-Order Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-parchment w-full max-w-md rounded-2xl border border-border-warm shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-cranberry text-white flex items-center justify-between">
              <h3 className="font-serif text-lg font-bold">
                Reject {rejectTarget.order_id}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="p-1.5 rounded-lg bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-espresso/75">
                Rejecting <strong>{rejectTarget.customer_name}</strong>&apos;s
                order keeps it out of the POS Pickup tab. Select a reason:
              </p>
              <select
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm font-medium"
              >
                {REJECT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="flex-1 py-2.5 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyVerifyId === rejectTarget.id}
                  onClick={handleConfirmRejectPreorder}
                  className="flex-1 py-2.5 rounded-xl bg-cranberry text-white font-bold text-sm disabled:opacity-50 cursor-pointer"
                >
                  Confirm Reject
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
