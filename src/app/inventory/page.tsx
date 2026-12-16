"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Boxes,
  PlusCircle,
  MinusCircle,
  Printer,
  History,
  ClipboardCheck,
  AlertTriangle,
  CalendarClock,
  Download,
  Upload,
  CheckCircle2,
  X,
  Search,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import {
  BarcodeScanner,
  playScanBeep,
  useUsbBarcodeScanner,
} from "@/components/pos/BarcodeScanner";
import { useAuth } from "@/lib/auth/auth-context";
import {
  adminSetReservedPickupStock,
  adminTransferReservedToNormal,
  listProducts,
} from "@/lib/repositories/products";
import {
  adjustStock,
  exportProductsToCsv,
  importProductsFromCsvText,
  listStockMovements,
  type AdjustmentType,
} from "@/lib/repositories/inventory";
import type { Product, StockMovement } from "@/types/database";

type TabId = "stock" | "count" | "ledger";

const REMOVAL_REASONS: { id: AdjustmentType; label: string }[] = [
  { id: "damaged", label: "Damaged" },
  { id: "wastage", label: "Wastage / Spoiled" },
  { id: "gift", label: "Gift / Complimentary" },
  { id: "sample", label: "Tasting Sample" },
  { id: "correction", label: "Manual Correction" },
];

export default function InventoryPage() {
  const { user, isAdmin } = useAuth();
  const [tab, setTab] = useState<TabId>("stock");
  const [products, setProducts] = useState<Product[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Restock / Remove Modal
  const [adjProduct, setAdjProduct] = useState<Product | null>(null);
  const [adjMode, setAdjMode] = useState<"add" | "remove">("add");
  const [adjQty, setAdjQty] = useState("10");
  const [adjType, setAdjType] = useState<AdjustmentType>("restock");
  const [adjReason, setAdjReason] = useState("");
  const [adjSaving, setAdjSaving] = useState(false);
  const [reservedBusyId, setReservedBusyId] = useState<string | null>(null);

  const handleSetReservedStock = async (p: Product) => {
    const current = Number(p.reserved_pickup_stock ?? 0);
    const input = window.prompt(
      `Set Reserved Pickup Stock for "${p.name}" (current: ${current}).\nThis stock is locked for pre-order pickups only and cannot be billed by team members:`,
      String(current)
    );
    if (input === null) return;
    const qty = parseInt(input.trim(), 10);
    if (Number.isNaN(qty) || qty < 0) {
      setToast({ type: "err", text: "Please enter a valid number (0 or more)." });
      return;
    }
    setReservedBusyId(p.id);
    setToast(null);
    try {
      await adminSetReservedPickupStock(p.id, qty);
      setToast({
        type: "ok",
        text: `${p.name}: Reserved Pickup Stock set to ${qty}.`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to update reserved stock.",
      });
    } finally {
      setReservedBusyId(null);
    }
  };

  const handleTransferReserved = async (p: Product) => {
    const current = Number(p.reserved_pickup_stock ?? 0);
    if (current <= 0) return;
    const input = window.prompt(
      `Transfer how many units of "${p.name}" from Reserved Pickup Stock (${current} available) to Normal Sellable Stock?`,
      "1"
    );
    if (input === null) return;
    const qty = parseInt(input.trim(), 10);
    if (Number.isNaN(qty) || qty <= 0 || qty > current) {
      setToast({
        type: "err",
        text: `Enter a quantity between 1 and ${current}.`,
      });
      return;
    }
    setReservedBusyId(p.id);
    setToast(null);
    try {
      await adminTransferReservedToNormal(p.id, qty);
      setToast({
        type: "ok",
        text: `Transferred ${qty} × "${p.name}" from Reserved Pickup → Normal Stock.`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to transfer reserved stock.",
      });
    } finally {
      setReservedBusyId(null);
    }
  };

  // Physical Stock Count Mode state: productId -> physically counted qty
  const [countedMap, setCountedMap] = useState<Record<string, number>>({});
  const [reconciling, setReconciling] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [prods, movs] = await Promise.all([
        listProducts(false),
        listStockMovements(),
      ]);
      setProducts(prods);
      setMovements(movs);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const productBySku = useMemo(
    () => new Map(products.map((p) => [p.sku.trim().toUpperCase(), p])),
    [products]
  );

  const lowStockItems = useMemo(
    () =>
      products.filter(
        (p) =>
          (p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
          p.low_stock_threshold > 0 &&
          p.stock_qty <= p.low_stock_threshold
      ),
    [products]
  );

  // Expiring within 3 days or already expired
  const expiringItems = useMemo(() => {
    const cutoff = Date.now() + 3 * 24 * 60 * 60 * 1000;
    return products.filter((p) => {
      if (!p.expiry_date || p.stock_qty <= 0) return false;
      const exp = new Date(p.expiry_date).getTime();
      return !Number.isNaN(exp) && exp <= cutoff;
    });
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }, [products, search]);

  const openAdjustment = (product: Product, mode: "add" | "remove") => {
    setAdjProduct(product);
    setAdjMode(mode);
    setAdjQty(mode === "add" ? "10" : "1");
    setAdjType(mode === "add" ? "restock" : "damaged");
    setAdjReason("");
  };

  const handleSaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjProduct) return;
    const qtyNum = parseInt(adjQty, 10);
    if (Number.isNaN(qtyNum) || qtyNum <= 0) return;

    setAdjSaving(true);
    setToast(null);
    try {
      const delta = adjMode === "add" ? qtyNum : -qtyNum;
      await adjustStock({
        productId: adjProduct.id,
        quantityChange: delta,
        movementType: adjMode === "add" ? "restock" : adjType,
        reason:
          adjReason.trim() ||
          (adjMode === "add" ? "Restocked at stall" : adjType),
        performedBy: user?.id ?? null,
      });
      setToast({
        type: "ok",
        text: `${adjProduct.name}: stock ${delta > 0 ? `+${delta}` : delta} updated.`,
      });
      setAdjProduct(null);
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Adjustment failed.",
      });
    } finally {
      setAdjSaving(false);
    }
  };

  // Stock Count Mode scanner handler
  const handleCountScan = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      const match = productBySku.get(code);
      if (!match) {
        playScanBeep(false);
        setToast({ type: "err", text: `Unknown barcode scanned: ${code}` });
        return;
      }
      playScanBeep(true);
      setCountedMap((prev) => ({
        ...prev,
        [match.id]: (prev[match.id] || 0) + 1,
      }));
      setToast({
        type: "ok",
        text: `Counted ${match.name} (+1)`,
      });
    },
    [productBySku]
  );

  useUsbBarcodeScanner(handleCountScan, isAdmin && tab === "count" && !adjProduct);

  // Latest physical stock_count movement per product (for read-only staff view)
  const lastCountByProduct = useMemo(() => {
    const map = new Map<string, StockMovement>();
    for (const m of movements) {
      if (m.movement_type === "stock_count" && !map.has(m.product_id)) {
        map.set(m.product_id, m);
      }
    }
    return map;
  }, [movements]);

  const countVariances = useMemo(() => {
    return Object.entries(countedMap)
      .map(([productId, physicalQty]) => {
        const prod = productById.get(productId);
        if (!prod) return null;
        return {
          product: prod,
          physicalQty,
          diff: physicalQty - prod.stock_qty,
        };
      })
      .filter(Boolean) as {
      product: Product;
      physicalQty: number;
      diff: number;
    }[];
  }, [countedMap, productById]);

  const handleReconcile = async () => {
    const toFix = countVariances.filter((v) => v.diff !== 0);
    if (toFix.length === 0) {
      setToast({ type: "ok", text: "All counted items already match system stock!" });
      return;
    }
    setReconciling(true);
    try {
      for (const item of toFix) {
        await adjustStock({
          productId: item.product.id,
          quantityChange: item.diff,
          movementType: "stock_count",
          reason: `Physical stock count (counted ${item.physicalQty}, system had ${item.product.stock_qty})`,
          performedBy: user?.id ?? null,
        });
      }
      setCountedMap({});
      await loadAll();
      setToast({
        type: "ok",
        text: `Reconciled ${toFix.length} product(s) to match physical stock.`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Reconciliation failed.",
      });
    } finally {
      setReconciling(false);
    }
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importProductsFromCsvText(text);
      await loadAll();
      setToast({
        type: "ok",
        text: `CSV import complete: ${res.created} added, ${res.skipped} skipped.`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "CSV import failed.",
      });
    } finally {
      e.target.value = "";
    }
  };

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
                Inventory &amp; Stock Ledger
              </h1>
              {!isAdmin && (
                <span className="px-2.5 py-1 rounded-full bg-parchment-deep border border-border-warm text-xs font-bold text-mahogany">
                  View only
                </span>
              )}
            </div>
            <p className="text-sm text-espresso/75 mt-0.5">
              {isAdmin
                ? "Restock, record wastage/gifts, run physical stock counts & audit every movement"
                : "View live stock levels, low-stock alerts & stock movement history"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportProductsToCsv(products, isAdmin)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs shadow-xs cursor-pointer hover:bg-parchment-deep"
            >
              <Download className="w-4 h-4 text-cranberry" />
              <span>Export CSV</span>
            </button>
            {isAdmin && (
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs shadow-xs cursor-pointer hover:bg-parchment-deep">
                <Upload className="w-4 h-4 text-pine" />
                <span>Import CSV</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvImport}
                  className="hidden"
                />
              </label>
            )}
          </div>
        </div>

        {/* Alerts: Low Stock + Expiring Cakes */}
        <div className="space-y-2.5">
          {lowStockItems.length > 0 && (
            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2.5 text-amber-950 text-xs sm:text-sm">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  <strong>{lowStockItems.length} low / out-of-stock</strong>{" "}
                  item(s):{" "}
                  {lowStockItems
                    .slice(0, 3)
                    .map((p) => `${p.name} (${p.stock_qty})`)
                    .join(" · ")}
                </span>
              </div>
              {isAdmin && (
                <Link
                  href="/labels?lowStock=1"
                  className="hidden lg:inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 text-white font-bold text-xs shrink-0"
                >
                  <Printer className="w-4 h-4" />
                  <span>Running low, reprint labels?</span>
                </Link>
              )}
            </div>
          )}

          {expiringItems.length > 0 && (
            <div className="p-3.5 rounded-2xl bg-cranberry/10 border border-cranberry/30 flex items-start gap-2.5 text-cranberry text-xs sm:text-sm">
              <CalendarClock className="w-5 h-5 shrink-0 mt-0.5" />
              <span>
                <strong>Cake Expiry Alert:</strong>{" "}
                {expiringItems
                  .map((p) => `${p.name} (exp ${p.expiry_date})`)
                  .join(" · ")}{" "}
                — sell oldest batch first!
              </span>
            </div>
          )}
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
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 gap-2 bg-white p-1.5 rounded-2xl border border-border-warm">
          {(
            [
              { id: "stock", label: "Stock & Restock", icon: Boxes },
              { id: "count", label: "Stock Count", icon: ClipboardCheck },
              { id: "ledger", label: "Ledger", icon: History },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`py-2.5 px-2 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  active
                    ? "bg-mahogany text-parchment shadow-xs"
                    : "text-espresso/75 hover:bg-parchment"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: STOCK & RESTOCK */}
        {tab === "stock" && (
          <div className="space-y-3.5">
            <div className="relative">
              <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search product or SKU…"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-white border border-border-warm text-base"
              />
            </div>

            {loading ? (
              <div className="py-10 text-center text-sm text-espresso/60">
                Loading stock…
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredProducts.map((p) => {
                  const isOut = p.stock_qty === 0;
                  const isLow =
                    !isOut &&
                    (p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
                    p.low_stock_threshold > 0 &&
                    p.stock_qty <= p.low_stock_threshold;
                  return (
                    <div
                      key={p.id}
                      className="bg-white rounded-2xl border border-border-warm p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {p.image_url && (
                          <img
                            src={p.image_url}
                            alt={p.name}
                            className="w-11 h-11 rounded-xl object-cover border border-border-warm shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-bold text-sm sm:text-base text-espresso truncate">
                            {p.name}
                            {p.weight_size ? (
                              <span className="font-normal text-espresso/65">
                                {" "}
                                ({p.weight_size})
                              </span>
                            ) : null}
                          </div>
                          <div className="text-xs text-espresso/65 flex flex-wrap items-center gap-2 mt-0.5">
                            <span className="font-mono font-bold text-mahogany">
                              {p.sku}
                            </span>
                            <span>·</span>
                            {(p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
                              p.low_stock_threshold > 0 && (
                                <span>Alert at ≤ {p.low_stock_threshold}</span>
                              )}
                            {p.expiry_date && (
                              <>
                                <span>·</span>
                                <span>Exp: {p.expiry_date}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <span
                          className={`px-3 py-1.5 rounded-full font-extrabold text-sm ${
                            isOut
                              ? "bg-cranberry/15 text-cranberry"
                              : isLow
                                ? "bg-amber-100 text-amber-800"
                                : "bg-pine/12 text-pine"
                          }`}
                        >
                          {p.stock_qty} in stock
                        </span>

                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => openAdjustment(p, "add")}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-pine text-white font-bold text-xs cursor-pointer"
                            >
                              <PlusCircle className="w-4 h-4" />
                              <span>Restock</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openAdjustment(p, "remove")}
                              disabled={p.stock_qty === 0}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-parchment border border-border-warm text-cranberry font-bold text-xs cursor-pointer disabled:opacity-40"
                            >
                              <MinusCircle className="w-4 h-4" />
                              <span>Remove</span>
                            </button>
                          </>
                        )}

                        {isAdmin && p.brand_id === "marcelinos" && (
                          <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-300">
                            <span className="text-xs font-extrabold text-amber-950">
                              Reserved Pickup: {Number(p.reserved_pickup_stock ?? 0)}
                            </span>
                            <button
                              type="button"
                              disabled={reservedBusyId === p.id}
                              onClick={() => handleSetReservedStock(p)}
                              className="px-2 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                            >
                              Set Reserved
                            </button>
                            {Number(p.reserved_pickup_stock ?? 0) > 0 && (
                              <button
                                type="button"
                                disabled={reservedBusyId === p.id}
                                onClick={() => handleTransferReserved(p)}
                                className="px-2 py-1 rounded-lg bg-pine hover:bg-pine/90 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                              >
                                Transfer → Normal
                              </button>
                            )}
                          </div>
                        )}

                        {isAdmin && (
                          <Link
                            href={`/labels?sku=${encodeURIComponent(p.sku)}&qty=12`}
                            className="hidden lg:inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-parchment-deep text-mahogany font-bold text-xs"
                          >
                            <Printer className="w-3.5 h-3.5 text-cranberry" />
                            <span>Print Labels</span>
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: PHYSICAL STOCK COUNT MODE */}
        {tab === "count" && (
          <div className="space-y-4">
            {isAdmin && <BarcodeScanner onScan={handleCountScan} />}

            <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-serif text-lg font-bold text-mahogany">
                    {isAdmin
                      ? "Physical Count vs System Stock"
                      : "System Stock vs Last Count (Read Only)"}
                  </h2>
                  <p className="text-xs text-espresso/65">
                    {isAdmin
                      ? "Scan items physically or type the counted number below, then reconcile differences."
                      : "Only admins can run physical stock counts or reconcile stock."}
                  </p>
                </div>
                {isAdmin && countVariances.length > 0 && (
                  <button
                    type="button"
                    disabled={reconciling}
                    onClick={handleReconcile}
                    className="px-4 py-2.5 rounded-xl bg-cranberry text-white font-bold text-xs shadow-sm cursor-pointer disabled:opacity-50"
                  >
                    {reconciling
                      ? "Reconciling…"
                      : `Reconcile ${countVariances.filter((v) => v.diff !== 0).length} Difference(s)`}
                  </button>
                )}
              </div>

              <div className="divide-y divide-parchment-deep">
                {products.map((p) => {
                  const hasCount = p.id in countedMap;
                  const phys = countedMap[p.id] ?? 0;
                  const diff = hasCount ? phys - p.stock_qty : 0;
                  const lastCount = lastCountByProduct.get(p.id);
                  return (
                    <div
                      key={p.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-espresso truncate">
                          {p.name}
                        </div>
                        <div className="text-xs text-espresso/65">
                          <span className="font-mono">{p.sku}</span> · System:{" "}
                          <strong>{p.stock_qty}</strong>
                          {!isAdmin && lastCount && (
                            <>
                              {" · "}Last count:{" "}
                              <strong>{lastCount.quantity_after}</strong>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <label className="text-xs font-semibold text-espresso/70">
                          {isAdmin ? "Physical:" : "Last count:"}
                        </label>
                        <input
                          type="number"
                          min={0}
                          disabled={!isAdmin}
                          value={
                            isAdmin
                              ? hasCount
                                ? phys
                                : ""
                              : lastCount
                                ? lastCount.quantity_after
                                : ""
                          }
                          placeholder="—"
                          onChange={(e) => {
                            if (!isAdmin) return;
                            const val = e.target.value;
                            if (val === "") {
                              setCountedMap((prev) => {
                                const next = { ...prev };
                                delete next[p.id];
                                return next;
                              });
                            } else {
                              setCountedMap((prev) => ({
                                ...prev,
                                [p.id]: Math.max(0, parseInt(val, 10) || 0),
                              }));
                            }
                          }}
                          className="w-20 px-3 py-2 rounded-xl bg-parchment border border-border-warm text-center font-bold text-sm disabled:opacity-60 disabled:cursor-not-allowed"
                        />
                        {isAdmin && hasCount && (
                          <span
                            className={`text-xs font-extrabold px-2.5 py-1 rounded-full min-w-[68px] text-center ${
                              diff === 0
                                ? "bg-pine/12 text-pine"
                                : diff > 0
                                  ? "bg-blue-100 text-blue-800"
                                  : "bg-cranberry/15 text-cranberry"
                            }`}
                          >
                            {diff === 0
                              ? "Match"
                              : diff > 0
                                ? `+${diff}`
                                : diff}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: FULL STOCK MOVEMENT LEDGER */}
        {tab === "ledger" && (
          <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
            <h2 className="font-serif text-lg font-bold text-mahogany">
              Stock Movement Ledger ({movements.length})
            </h2>

            {movements.length === 0 ? (
              <p className="py-8 text-center text-sm text-espresso/60">
                No stock movements recorded yet. Complete a sale or restock an
                item to see entries here.
              </p>
            ) : (
              <div className="divide-y divide-parchment-deep">
                {movements.map((m) => {
                  const prod = productById.get(m.product_id);
                  const positive = m.quantity_change > 0;
                  return (
                    <div
                      key={m.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-espresso">
                            {prod?.name || "Product"}
                          </span>
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-parchment-deep text-mahogany">
                            {m.movement_type.replace("_", " ")}
                          </span>
                        </div>
                        <div className="text-xs text-espresso/65 mt-0.5">
                          {new Date(m.created_at).toLocaleString("en-IN", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                          {m.reason ? ` · ${m.reason}` : ""}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-xs text-espresso/65 font-mono">
                          {m.quantity_before} → {m.quantity_after}
                        </span>
                        <span
                          className={`font-extrabold text-sm px-2.5 py-1 rounded-lg ${
                            positive
                              ? "bg-pine/12 text-pine"
                              : "bg-cranberry/12 text-cranberry"
                          }`}
                        >
                          {positive
                            ? `+${m.quantity_change}`
                            : m.quantity_change}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Restock / Remove Stock Modal */}
      {adjProduct && (
        <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveAdjustment}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border-warm overflow-hidden"
          >
            <div
              className={`px-5 py-4 text-white flex items-center justify-between ${
                adjMode === "add" ? "bg-pine" : "bg-cranberry"
              }`}
            >
              <div>
                <h2 className="font-serif text-lg font-bold">
                  {adjMode === "add" ? "Restock Item" : "Remove Stock"}
                </h2>
                <p className="text-xs text-white/85">
                  {adjProduct.name} (Current: {adjProduct.stock_qty})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjProduct(null)}
                className="p-1.5 rounded-lg bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Quantity *
                </label>
                <input
                  type="number"
                  min={1}
                  max={adjMode === "remove" ? adjProduct.stock_qty : 10000}
                  required
                  value={adjQty}
                  onChange={(e) => setAdjQty(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl bg-parchment border border-border-warm text-lg font-bold"
                />
              </div>

              {adjMode === "remove" && (
                <div>
                  <label className="block text-xs font-bold text-mahogany mb-1">
                    Reason Category *
                  </label>
                  <select
                    value={adjType}
                    onChange={(e) =>
                      setAdjType(e.target.value as AdjustmentType)
                    }
                    className="w-full px-3.5 py-3 rounded-xl bg-parchment border border-border-warm text-base"
                  >
                    {REMOVAL_REASONS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Notes / Details {adjMode === "remove" ? "*" : "(optional)"}
                </label>
                <input
                  type="text"
                  required={adjMode === "remove"}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder={
                    adjMode === "add"
                      ? "e.g. Morning batch from kitchen"
                      : "e.g. Box crushed during transport"
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment border border-border-warm text-base"
                />
              </div>

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setAdjProduct(null)}
                  className="flex-1 py-3 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={adjSaving}
                  className={`flex-1 py-3 rounded-xl text-white font-bold text-sm cursor-pointer disabled:opacity-60 ${
                    adjMode === "add" ? "bg-pine" : "bg-cranberry"
                  }`}
                >
                  {adjSaving ? "Saving…" : "Confirm"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
