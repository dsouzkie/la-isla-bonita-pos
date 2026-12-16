"use client";

import React, { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Printer,
  FileDown,
  Plus,
  Minus,
  Trash2,
  EyeOff,
  Eye,
  Info,
  Search,
  CheckCircle2,
  Scissors,
  Laptop,
  FlaskConical,
  AlertTriangle,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { LabelPreviewCard } from "@/components/labels/LabelPreviewCard";
import { listProducts } from "@/lib/repositories/products";
import {
  computePlainPaperLayout,
  LABEL_LAYOUT_LIST,
  LABEL_LAYOUTS,
  type CutGuideStyle,
  type LabelPresetKey,
} from "@/lib/label-layouts";
import { exportLabelsPdf } from "@/lib/label-pdf";
import { useIsLaptop } from "@/lib/use-device";
import { formatINR } from "@/lib/sku";
import type { Product } from "@/types/database";

function LabelsStudioInner() {
  const { isLaptop, ready: deviceReady } = useIsLaptop();
  const searchParams = useSearchParams();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [presetKey, setPresetKey] = useState<LabelPresetKey>("a4_plain_3x8");
  const [customGapMm, setCustomGapMm] = useState<number>(0);
  const [cutGuides, setCutGuides] = useState<CutGuideStyle>("dotted");
  const [hidePrice, setHidePrice] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const baseLayout = LABEL_LAYOUTS[presetKey] || LABEL_LAYOUTS.a4_plain_3x8;
  const layout = useMemo(
    () =>
      baseLayout.isPlainPaper
        ? computePlainPaperLayout(baseLayout, customGapMm)
        : baseLayout,
    [baseLayout, customGapMm]
  );

  useEffect(() => {
    let active = true;
    listProducts(false).then((data) => {
      if (!active) return;
      setProducts(data);

      const skuParam = searchParams.get("sku");
      const qtyParam = parseInt(searchParams.get("qty") || "12", 10);
      const lowStockParam = searchParams.get("lowStock");

      const initial: Record<string, number> = {};
      if (skuParam) {
        const match = data.find(
          (p) => p.sku.toUpperCase() === skuParam.toUpperCase()
        );
        if (match) {
          initial[match.id] = Math.max(
            1,
            Number.isNaN(qtyParam) ? 12 : qtyParam
          );
        }
      } else if (lowStockParam === "1") {
        data
          .filter((p) => p.stock_qty <= p.low_stock_threshold)
          .forEach((p) => {
            initial[p.id] = 12;
          });
      } else if (data.length > 0) {
        initial[data[0].id] = 6;
      }

      setQuantities(initial);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [searchParams]);

  const setQty = (productId: string, qty: number) => {
    setQuantities((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[productId];
      else next[productId] = Math.min(500, qty);
      return next;
    });
  };

  const selectLowStockOnly = () => {
    const next: Record<string, number> = {};
    products
      .filter(
        (p) =>
          (p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
          p.low_stock_threshold > 0 &&
          p.stock_qty <= p.low_stock_threshold
      )
      .forEach((p) => {
        next[p.id] = 12;
      });
    setQuantities(next);
  };

  // Fill exact label count for current walk-in inventory stock_qty (strictly excludes reserved_pickup_stock)
  const selectCurrentStock = () => {
    const next: Record<string, number> = {};
    products.forEach((p) => {
      const walkInQty = Math.max(0, Math.floor(Number(p.stock_qty || 0)));
      if (walkInQty > 0) {
        next[p.id] = Math.min(500, walkInQty);
      }
    });
    setQuantities(next);
  };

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

  const expandedLabels: Product[] = useMemo(() => {
    const list: Product[] = [];
    for (const product of products) {
      const qty = quantities[product.id] || 0;
      for (let i = 0; i < qty; i++) list.push(product);
    }
    return list;
  }, [products, quantities]);

  const selectedCount = Object.keys(quantities).length;
  const totalLabels = expandedLabels.length;
  const totalPages = Math.ceil(totalLabels / layout.perSheet);

  const printPages = useMemo(() => {
    const pages: Product[][] = [];
    for (let i = 0; i < expandedLabels.length; i += layout.perSheet) {
      pages.push(expandedLabels.slice(i, i + layout.perSheet));
    }
    return pages;
  }, [expandedLabels, layout.perSheet]);

  // Phase 8: Laptop-only route guard (must be AFTER all hooks!)
  if (deviceReady && !isLaptop) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto px-5 py-16 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-mahogany/10 text-mahogany flex items-center justify-center mx-auto">
            <Laptop className="w-8 h-8" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-mahogany">
            Laptop Only
          </h1>
          <p className="text-sm text-espresso/80 leading-relaxed">
            Label printing is available on the laptop. Open this page on your
            laptop to generate cut-friendly A4 sheets or thermal barcode labels.
          </p>
        </div>
      </AppShell>
    );
  }

  const handleExportPdf = async () => {
    if (totalLabels === 0) return;
    setExportingPdf(true);
    try {
      await exportLabelsPdf({
        labels: expandedLabels,
        layout,
        hidePrice,
        cutGuides,
        filenameTag: presetKey,
      });
    } finally {
      setExportingPdf(false);
    }
  };

  const handleTestPrint = async () => {
    if (products.length === 0) return;
    setExportingPdf(true);
    try {
      const sample = [
        products[0],
        products[1] || products[0],
        products[2] || products[0],
      ];
      await exportLabelsPdf({
        labels: sample,
        layout,
        hidePrice,
        cutGuides,
        filenameTag: `test-${presetKey}`,
      });
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <AppShell>
      <style>{`
        @media print {
          @page {
            size: ${layout.pageWidthMm}mm ${layout.pageHeightMm}mm;
            margin: 0;
          }
        }
      `}</style>

      <div className="no-print max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-3xl font-bold text-mahogany">
              Barcode Label Studio
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              La Isla Bonita logo on all labels · Vector Code128 · Plain paper
              cut guides &amp; thermal rolls
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTestPrint}
              disabled={products.length === 0 || exportingPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs hover:bg-parchment-deep disabled:opacity-50 cursor-pointer"
            >
              <FlaskConical className="w-4 h-4 text-gold" />
              <span>Test Print (3 labels)</span>
            </button>

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={totalLabels === 0 || exportingPdf}
              className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-md disabled:opacity-50 cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              <span>
                {exportingPdf
                  ? "Building PDF…"
                  : `Export Vector PDF (${totalLabels})`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => totalLabels > 0 && window.print()}
              disabled={totalLabels === 0}
              className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-mahogany hover:bg-mahogany-dark text-parchment font-bold text-sm shadow-sm disabled:opacity-50 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Browser Print</span>
            </button>
          </div>
        </div>

        {/* Print Scale Instruction + Stock Reminder */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-pine/10 border border-pine/25 text-pine text-xs font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Printing labels <strong>never changes stock</strong>. Checkout
              always uses the live database price.
            </span>
          </div>
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold">
            <Scissors className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              Print PDF at <strong>100% / Actual size</strong> with{" "}
              <strong>Margins: None</strong> so cut guides &amp; barcodes stay
              exact.
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* LEFT: Product Selector */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-border-warm p-4 space-y-3.5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-lg font-bold text-mahogany">
                1. Select Products &amp; Quantities
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={selectCurrentStock}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-pine text-white text-xs font-bold shadow-xs hover:bg-pine/90 cursor-pointer"
                  title="Fill exact labels for current walk-in stock (excludes reserved pre-order stock)"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Current Stock</span>
                </button>
                <button
                  type="button"
                  onClick={selectLowStockOnly}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Only Low-Stock</span>
                </button>
                {selectedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setQuantities({})}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cranberry hover:underline cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter products by name or SKU…"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-parchment/70 border border-border-warm text-sm"
              />
            </div>

            {loading ? (
              <div className="py-10 text-center text-sm text-espresso/60">
                Loading products…
              </div>
            ) : (
              <div className="divide-y divide-parchment-deep max-h-[480px] overflow-y-auto pr-1">
                {filteredProducts.map((product) => {
                  const qty = quantities[product.id] || 0;
                  return (
                    <div
                      key={product.id}
                      className={`py-3 flex items-center justify-between gap-2.5 ${
                        qty > 0 ? "bg-parchment/60 -mx-2 px-2 rounded-xl" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-espresso truncate">
                          {product.name}
                          {product.weight_size ? (
                            <span className="font-normal text-espresso/70">
                              {" "}
                              ({product.weight_size})
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-espresso/70 mt-0.5">
                          <span className="font-mono font-semibold text-mahogany">
                            {product.sku}
                          </span>
                          <span>·</span>
                          <span className="font-semibold text-cranberry">
                            {formatINR(product.selling_price)}
                          </span>
                          <span>·</span>
                          <span>Stock: {product.stock_qty}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setQty(product.id, qty - 1)}
                          disabled={qty === 0}
                          className="w-8 h-8 rounded-lg border border-border-warm bg-white flex items-center justify-center text-mahogany disabled:opacity-35 cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          value={qty}
                          onChange={(e) =>
                            setQty(
                              product.id,
                              parseInt(e.target.value || "0", 10)
                            )
                          }
                          className="w-14 h-8 text-center font-bold text-sm rounded-lg border border-border-warm bg-white"
                        />
                        <button
                          type="button"
                          onClick={() => setQty(product.id, qty + 1)}
                          className="w-8 h-8 rounded-lg bg-mahogany text-parchment flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setQty(product.id, qty + 12)}
                          className="px-2 h-8 rounded-lg bg-parchment-deep hover:bg-gold/30 text-mahogany font-bold text-xs cursor-pointer"
                        >
                          +12
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* RIGHT: Layout, Cut Guides & Live Preview */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3.5 shadow-xs">
              <h2 className="font-serif text-lg font-bold text-mahogany">
                2. Sheet Layout &amp; Cut Guides
              </h2>

              <select
                value={presetKey}
                onChange={(e) => {
                  const k = e.target.value as LabelPresetKey;
                  setPresetKey(k);
                }}
                className="w-full px-3.5 py-2.5 rounded-xl bg-parchment border border-border-warm font-bold text-sm text-mahogany"
              >
                {LABEL_LAYOUT_LIST.map(({ key, config }) => (
                  <option key={key} value={key}>
                    {config.name}
                  </option>
                ))}
              </select>

              <p className="text-xs text-espresso/70">
                {layout.description} —{" "}
                <strong>
                  {layout.cols} × {layout.rows} = {layout.perSheet}/sheet
                </strong>
              </p>

              {/* Adjustable Gap (Plain paper A4 only) */}
              {layout.isPlainPaper && (
                <div className="p-3 rounded-xl bg-parchment border border-border-warm space-y-1.5">
                  <div className="flex justify-between text-xs font-bold text-mahogany">
                    <span>Cut Gutter Gap</span>
                    <span>
                      {customGapMm === 0
                        ? "0.0 mm (No space · Single cutlines)"
                        : `${customGapMm.toFixed(1)} mm`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={5}
                    step={0.5}
                    value={customGapMm}
                    onChange={(e) => setCustomGapMm(parseFloat(e.target.value))}
                    className="w-full accent-cranberry"
                  />
                </div>
              )}

              {/* Cut Guides Selector (A4 only) */}
              {layout.kind === "a4" && (
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-mahogany">
                    Cut Guides (PDF)
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "dotted", label: "Dotted lines" },
                        { id: "corner", label: "Corner marks" },
                        { id: "none", label: "None" },
                      ] as const
                    ).map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setCutGuides(g.id)}
                        className={`py-2 px-2 rounded-xl text-xs font-bold border cursor-pointer ${
                          cutGuides === g.id
                            ? "bg-mahogany text-parchment border-mahogany"
                            : "bg-parchment text-espresso border-border-warm"
                        }`}
                      >
                        {g.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Hide Price Toggle */}
              <button
                type="button"
                onClick={() => setHidePrice((v) => !v)}
                className="w-full flex items-center justify-between p-3 rounded-xl bg-parchment border border-border-warm cursor-pointer"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-mahogany">
                  {hidePrice ? (
                    <EyeOff className="w-4 h-4 text-cranberry" />
                  ) : (
                    <Eye className="w-4 h-4 text-pine" />
                  )}
                  <span>Hide price on labels</span>
                </span>
                <span
                  className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                    hidePrice
                      ? "bg-cranberry text-white"
                      : "bg-white text-espresso/70 border border-border-warm"
                  }`}
                >
                  {hidePrice ? "Hidden" : "Shown"}
                </span>
              </button>
            </div>

            {/* Live Preview */}
            <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-lg font-bold text-mahogany">
                  3. Live Preview
                </h2>
                <span className="text-xs font-semibold text-espresso/70">
                  {totalLabels} labels · {totalPages}{" "}
                  {layout.kind === "a4"
                    ? totalPages === 1
                      ? "A4 sheet"
                      : "A4 sheets"
                    : "thermal"}
                </span>
              </div>

              {expandedLabels.length === 0 ? (
                <div className="py-8 text-center text-xs text-espresso/60 bg-parchment/50 rounded-xl border border-dashed border-border-warm">
                  Select at least 1 product on the left to preview.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div
                    className={`max-w-[280px] mx-auto p-2 rounded-xl ${
                      layout.kind === "a4" && cutGuides === "dotted"
                        ? "border-2 border-dashed border-espresso/45 bg-parchment/40"
                        : layout.kind === "a4" && cutGuides === "corner"
                          ? "border border-dotted border-espresso/35 bg-parchment/25"
                          : ""
                    }`}
                  >
                    <LabelPreviewCard
                      product={expandedLabels[0]}
                      layout={layout}
                      hidePrice={hidePrice}
                    />
                  </div>
                  {selectedCount > 1 && (
                    <p className="text-xs text-center text-espresso/65 flex items-center justify-center gap-1">
                      <Info className="w-3.5 h-3.5" />
                      All {selectedCount} selected products export in sequence.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* PRINT-ONLY SHEETS */}
      <div className="print-only">
        {printPages.map((pageItems, pageIdx) => (
          <div
            key={pageIdx}
            className="label-sheet-page bg-white"
            style={{
              width: `${layout.pageWidthMm}mm`,
              height: `${layout.pageHeightMm}mm`,
              paddingTop: `${layout.marginTopMm}mm`,
              paddingLeft: `${layout.marginLeftMm}mm`,
              boxSizing: "border-box",
              display: "grid",
              gridTemplateColumns: `repeat(${layout.cols}, ${layout.labelWidthMm}mm)`,
              gridTemplateRows: `repeat(${layout.rows}, ${layout.labelHeightMm}mm)`,
              columnGap: `${layout.gapXMm}mm`,
              rowGap: `${layout.gapYMm}mm`,
              overflow: "hidden",
            }}
          >
            {pageItems.map((prod, slotIdx) => {
              const row = Math.floor(slotIdx / layout.cols);
              const col = slotIdx % layout.cols;
              const isZeroGap = layout.gapXMm === 0 && layout.gapYMm === 0;
              const cutBorder =
                layout.kind === "a4" && cutGuides === "dotted"
                  ? "0.28mm dashed #666666"
                  : layout.kind === "a4" && cutGuides === "corner"
                    ? "0.25mm dotted #888888"
                    : "none";
              return (
                <div
                  key={`${pageIdx}-${slotIdx}-${prod.id}`}
                  style={{
                    boxSizing: "border-box",
                    ...(isZeroGap
                      ? {
                          borderTop: row === 0 ? cutBorder : "none",
                          borderLeft: col === 0 ? cutBorder : "none",
                          borderRight: cutBorder,
                          borderBottom: cutBorder,
                        }
                      : { border: cutBorder }),
                  }}
                >
                  <LabelPreviewCard
                    product={prod}
                    layout={layout}
                    hidePrice={hidePrice}
                    forPrint
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </AppShell>
  );
}

export default function LabelsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-parchment text-mahogany font-serif">
          Loading Label Studio…
        </div>
      }
    >
      <LabelsStudioInner />
    </Suspense>
  );
}
