"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Flame,
  Plus,
  StopCircle,
  CheckCircle2,
  AlertCircle,
  Tag,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import { listProducts } from "@/lib/repositories/products";
import {
  createDealRule,
  isRuleActiveNow,
  listPriceRules,
  stopDealRule,
  type DealDiscountType,
  type DealScope,
  type PriceRule,
} from "@/lib/repositories/deals";
import { formatINR } from "@/lib/sku";
import { PRODUCT_CATEGORIES, type BrandId, type Product } from "@/types/database";

const PRESET_PERCENTS = [10, 15, 20, 25, 30];

function DealsPageInner() {
  const { isAdmin, hasBrand } = useAuth();
  const searchParams = useSearchParams();
  const initialProductId = searchParams.get("productId") || "";

  const [rules, setRules] = useState<PriceRule[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Quick-create state
  const [scope, setScope] = useState<DealScope>("product");
  const [productId, setProductId] = useState<string>(initialProductId);
  const [category, setCategory] = useState<string>(PRODUCT_CATEGORIES[0]);
  const [brandId, setBrandId] = useState<BrandId>("la_isla_bonita");
  const [discountType, setDiscountType] = useState<DealDiscountType>("percent");
  const [discountValue, setDiscountValue] = useState<string>("20");
  const [duration, setDuration] = useState<"until_stop" | "eod" | "1h" | "2h">(
    "until_stop"
  );
  const [allowExtra, setAllowExtra] = useState(true);
  const [dealName, setDealName] = useState("");
  const [creating, setCreating] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [r, p] = await Promise.all([listPriceRules(), listProducts(false)]);
      setRules(r);
      setProducts(p);
      if (!productId && p.length > 0) {
        const firstAllowed = p.find((item) =>
          hasBrand(item.brand_id || "la_isla_bonita")
        );
        if (firstAllowed) setProductId(firstAllowed.id);
      }
    } finally {
      setLoading(false);
    }
  }, [hasBrand, productId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const allowedProducts = useMemo(
    () =>
      products.filter((p) => hasBrand(p.brand_id || "la_isla_bonita")),
    [products, hasBrand]
  );

  const activeRules = useMemo(
    () => rules.filter((r) => isRuleActiveNow(r)),
    [rules]
  );
  const endedRules = useMemo(
    () => rules.filter((r) => !isRuleActiveNow(r)),
    [rules]
  );

  const handleStartDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    setToast(null);
    const val = parseFloat(discountValue);
    if (Number.isNaN(val) || val <= 0) {
      setToast({ type: "err", text: "Enter a valid discount amount." });
      return;
    }

    let endsAt: string | null = null;
    const now = new Date();
    if (duration === "1h") {
      endsAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
    } else if (duration === "2h") {
      endsAt = new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString();
    } else if (duration === "eod") {
      const eod = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        23,
        59,
        59
      );
      endsAt = eod.toISOString();
    }

    const selectedProd = productById.get(productId);
    const autoName =
      dealName.trim() ||
      (scope === "product"
        ? `${selectedProd?.name || "Product"} ${discountType === "percent" ? `${val}% off` : `₹${val} off`}`
        : scope === "category"
          ? `${category} ${discountType === "percent" ? `${val}% off` : `₹${val} off`}`
          : `${brandId === "marcelinos" ? "Marcelino's" : "La Isla Bonita"} ${discountType === "percent" ? `${val}% off` : `₹${val} off`}`);

    setCreating(true);
    try {
      await createDealRule({
        name: autoName,
        scope,
        discount_type: discountType,
        discount_value: val,
        product_id: scope === "product" ? productId : null,
        category: scope === "category" ? category : null,
        brand_id: scope === "brand" ? brandId : null,
        ends_at: endsAt,
        allow_extra_discount: allowExtra,
      });
      setDealName("");
      setToast({ type: "ok", text: `Started Day Deal: ${autoName}` });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not start deal.",
      });
    } finally {
      setCreating(false);
    }
  };

  const handleStop = async (rule: PriceRule) => {
    setToast(null);
    try {
      await stopDealRule(rule.id);
      setToast({ type: "ok", text: `Stopped deal "${rule.name}".` });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not stop deal.",
      });
    }
  };

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto px-4 py-5 space-y-5">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany flex items-center gap-2">
            <Flame className="w-7 h-7 text-cranberry" />
            <span>Day Deals</span>
          </h1>
          <p className="text-sm text-espresso/75 mt-0.5">
            Featured discounts · Set a deal on any product, category, or brand —
            POS phones update live
          </p>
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

        {/* Quick 2-Tap Deal Creator (Admin & Active Team Members) */}
        <form
          onSubmit={handleStartDeal}
          className="bg-white rounded-2xl border border-border-warm p-5 space-y-4 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-serif text-lg font-bold text-mahogany">
              <Plus className="w-5 h-5 text-cranberry" />
              <span>Start a New Day Deal</span>
            </div>
            {!isAdmin && (
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-amber-50 border border-amber-300 text-amber-900">
                Admin is notified automatically when you set a Day Deal
              </span>
            )}
          </div>

            {/* Scope */}
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "product", label: "Single Product" },
                  { id: "category", label: "Category" },
                  { id: "brand", label: "Brand" },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setScope(s.id)}
                  className={`py-2.5 rounded-xl text-xs font-bold border cursor-pointer ${
                    scope === s.id
                      ? "bg-mahogany text-parchment border-mahogany"
                      : "bg-parchment text-espresso border-border-warm"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {/* Target Picker */}
            {scope === "product" && (
              <select
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className="w-full px-3.5 py-3 rounded-xl bg-parchment border border-border-warm text-sm font-semibold"
              >
                {allowedProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.weight_size ? ` (${p.weight_size})` : ""} —{" "}
                    {formatINR(p.selling_price)}
                  </option>
                ))}
              </select>
            )}

            {scope === "category" && (
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3.5 py-3 rounded-xl bg-parchment border border-border-warm text-sm font-semibold"
              >
                {PRODUCT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}

            {scope === "brand" && (
              <div className="grid grid-cols-2 gap-2">
                {hasBrand("la_isla_bonita") && (
                  <button
                    type="button"
                    onClick={() => setBrandId("la_isla_bonita")}
                    className={`py-2.5 rounded-xl text-xs font-bold border cursor-pointer ${
                      brandId === "la_isla_bonita"
                        ? "bg-pine text-white border-pine"
                        : "bg-parchment border-border-warm"
                    }`}
                  >
                    La Isla Bonita
                  </button>
                )}
                {hasBrand("marcelinos") && (
                  <button
                    type="button"
                    onClick={() => setBrandId("marcelinos")}
                    className={`py-2.5 rounded-xl text-xs font-bold border cursor-pointer ${
                      brandId === "marcelinos"
                        ? "bg-mahogany text-parchment border-mahogany"
                        : "bg-parchment border-border-warm"
                    }`}
                  >
                    Marcelino&apos;s
                  </button>
                )}
              </div>
            )}

            {/* Preset % Chips + Custom */}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {PRESET_PERCENTS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => {
                      setDiscountType("percent");
                      setDiscountValue(String(pct));
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-extrabold border cursor-pointer ${
                      discountType === "percent" &&
                      discountValue === String(pct)
                        ? "bg-cranberry text-white border-cranberry"
                        : "bg-parchment text-mahogany border-border-warm"
                    }`}
                  >
                    {pct}% OFF
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <select
                  value={discountType}
                  onChange={(e) =>
                    setDiscountType(e.target.value as DealDiscountType)
                  }
                  className="px-3 py-2.5 rounded-xl bg-parchment border border-border-warm text-xs font-bold"
                >
                  <option value="percent">% Off</option>
                  <option value="flat">₹ Off / unit</option>
                </select>
                <input
                  type="number"
                  inputMode="decimal"
                  min={1}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  className="w-28 px-3 py-2.5 rounded-xl bg-parchment border border-border-warm font-bold text-base"
                />
                <select
                  value={duration}
                  onChange={(e) =>
                    setDuration(
                      e.target.value as "until_stop" | "eod" | "1h" | "2h"
                    )
                  }
                  className="min-w-0 flex-1 h-11 px-3 rounded-xl bg-parchment border border-border-warm text-base font-bold"
                >
                  <option value="until_stop">Until I stop it</option>
                  <option value="eod">End of today</option>
                  <option value="1h">For 1 hour</option>
                  <option value="2h">For 2 hours</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-espresso cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowExtra}
                  onChange={(e) => setAllowExtra(e.target.checked)}
                  className="w-4 h-4 accent-pine"
                />
                Allow extra discount on top at checkout
              </label>

              <button
                type="submit"
                disabled={creating}
                className="px-6 py-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-extrabold text-sm shadow-md cursor-pointer disabled:opacity-50"
              >
                {creating ? "Starting…" : "Start Deal Now"}
              </button>
            </div>
          </form>

        {/* Active Deals */}
        <div className="space-y-3">
          <h2 className="font-serif text-lg font-bold text-pine">
            Active Now ({activeRules.length})
          </h2>
          {loading ? (
            <div className="py-6 text-center text-sm text-espresso/60">
              Loading deals…
            </div>
          ) : activeRules.length === 0 ? (
            <div className="bg-white rounded-2xl border border-border-warm p-8 text-center text-sm text-espresso/65">
              No active Day Deals right now.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {activeRules.map((rule) => {
                const prod = rule.product_id
                  ? productById.get(rule.product_id)
                  : null;
                return (
                  <div
                    key={rule.id}
                    className="bg-white rounded-2xl border-2 border-pine/30 p-4 flex items-start justify-between gap-3 shadow-xs"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-cranberry text-white text-xs font-extrabold">
                          {rule.discount_type === "percent"
                            ? `-${rule.discount_value}%`
                            : `-₹${rule.discount_value}`}
                        </span>
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-parchment-deep text-mahogany">
                          {rule.scope}
                        </span>
                      </div>
                      <div className="font-bold text-sm text-espresso truncate">
                        {rule.name}
                      </div>
                      {prod && (
                        <div className="text-xs text-espresso/70">
                          <span className="line-through mr-1.5">
                            {formatINR(prod.selling_price)}
                          </span>
                          <strong className="text-pine">
                            {formatINR(
                              rule.discount_type === "percent"
                                ? prod.selling_price *
                                    (1 - rule.discount_value / 100)
                                : Math.max(
                                    0,
                                    prod.selling_price - rule.discount_value
                                  )
                            )}
                          </strong>
                        </div>
                      )}
                      <div className="text-[11px] text-espresso/60">
                        {rule.ends_at
                          ? `Ends ${new Date(rule.ends_at).toLocaleString("en-IN", { timeStyle: "short", dateStyle: "short" })}`
                          : "Active until stopped"}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleStop(rule)}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cranberry/10 text-cranberry font-bold text-xs shrink-0 cursor-pointer"
                    >
                      <StopCircle className="w-4 h-4" />
                      <span>Stop</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Ended Deals */}
        {endedRules.length > 0 && (
          <div className="space-y-2">
            <h2 className="font-serif text-base font-bold text-espresso/70 flex items-center gap-1.5">
              <Tag className="w-4 h-4" />
              <span>Ended Deals ({endedRules.length})</span>
            </h2>
            <div className="bg-white rounded-2xl border border-border-warm divide-y divide-parchment-deep">
              {endedRules.slice(0, 10).map((r) => (
                <div
                  key={r.id}
                  className="px-4 py-2.5 flex items-center justify-between text-xs text-espresso/65"
                >
                  <span className="font-semibold">{r.name}</span>
                  <span>
                    {r.discount_type === "percent"
                      ? `-${r.discount_value}%`
                      : `-₹${r.discount_value}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function DealsPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-sm text-espresso/60">
          Loading Day Deals…
        </div>
      }
    >
      <DealsPageInner />
    </Suspense>
  );
}
