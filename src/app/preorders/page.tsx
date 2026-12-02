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
  Printer,
} from "lucide-react";
import { jsPDF } from "jspdf";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import { useIsLaptop } from "@/lib/use-device";
import { listProducts } from "@/lib/repositories/products";
import {
  createStaffPreorder,
  findPreorders,
  updatePreorderStatus,
  type PreorderRecord,
} from "@/lib/repositories/preorders";
import { formatINR } from "@/lib/sku";
import type { Product } from "@/types/database";

type ViewTab = "today" | "tomorrow" | "active" | "closed" | "bake";

function isoDateOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export default function PreordersPage() {
  const { isAdmin } = useAuth();
  const { isLaptop } = useIsLaptop();

  const [orders, setOrders] = useState<PreorderRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ViewTab>("today");
  const [search, setSearch] = useState("");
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
      const [po, prods] = await Promise.all([
        findPreorders(""),
        listProducts(false),
      ]);
      setOrders(po);
      setProducts(prods);
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not load pre-orders.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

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
          {(
            [
              { id: "today", label: "Pickups Today" },
              { id: "tomorrow", label: "Tomorrow" },
              { id: "active", label: "All Open" },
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

        {tab === "bake" ? (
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
                          href={`https://wa.me/91${po.customer_phone}?text=${encodeURIComponent(
                            `Hi ${po.customer_name}, your Marcelino's by La Isla Bonita pre-order ${po.order_no} (Pickup Code: ${po.pickup_code}) is ${po.status === "ready" ? "ready for pickup" : `scheduled for ${po.pickup_date}`}! Amount payable at stall: ${formatINR(po.total)}.`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-pine/12 text-pine font-bold text-xs"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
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
    </AppShell>
  );
}
