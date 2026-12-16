"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Plus,
  Search,
  Printer,
  Edit3,
  Archive,
  RotateCcw,
  AlertTriangle,
  Package,
  Calendar,
  Tag,
  Flame,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { ProductFormModal } from "@/components/products/ProductFormModal";
import { useAuth } from "@/lib/auth/auth-context";
import {
  createProduct,
  listProducts,
  setProductArchived,
  updateProduct,
} from "@/lib/repositories/products";
import { formatINR } from "@/lib/sku";
import {
  PRODUCT_CATEGORIES,
  type Product,
  type ProductInput,
} from "@/types/database";

export default function ProductsPage() {
  const { isAdmin } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [showArchived, setShowArchived] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listProducts(true);
      setProducts(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load products.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const lowStockProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          p.is_active &&
          (p.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
          p.low_stock_threshold > 0 &&
          p.stock_qty <= p.low_stock_threshold
      ),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (!showArchived && !p.is_active) return false;
      if (selectedCategory !== "All" && p.category !== selectedCategory)
        return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.weight_size || "").toLowerCase().includes(q)
      );
    });
  }, [products, search, selectedCategory, showArchived]);

  const handleSaveProduct = async (input: ProductInput, editingId?: string) => {
    if (editingId) {
      await updateProduct(editingId, input);
    } else {
      await createProduct(input);
    }
    await load();
  };

  const handleToggleArchive = async (product: Product) => {
    const willArchive = product.is_active;
    const confirmed = window.confirm(
      willArchive
        ? `Archive "${product.name}"? It will be hidden from POS but its sales history is safely preserved.`
        : `Restore "${product.name}" to active products?`
    );
    if (!confirmed) return;
    await setProductArchived(product.id, willArchive);
    await load();
  };

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
                Products &amp; SKUs
              </h1>
              {!isAdmin && (
                <span className="px-2.5 py-1 rounded-full bg-parchment-deep border border-border-warm text-xs font-bold text-mahogany">
                  View only
                </span>
              )}
            </div>
            <p className="text-sm text-espresso/75 mt-0.5">
              One barcode per product · Printing labels never changes stock
            </p>
          </div>

          {isAdmin && (
            <div className="flex items-center gap-2.5">
              <Link
                href="/labels"
                className="hidden lg:inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-sm hover:bg-parchment-deep shadow-xs"
              >
                <Printer className="w-4 h-4 text-cranberry" />
                <span>Print Labels</span>
              </Link>
              <button
                onClick={() => {
                  setEditingProduct(null);
                  setModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-md cursor-pointer"
              >
                <Plus className="w-5 h-5" />
                <span>Add Product</span>
              </button>
            </div>
          )}
        </div>

        {/* Low Stock Alert Banner with One-Tap Reprint Shortcut */}
        {lowStockProducts.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-300/80 text-amber-950 shadow-xs">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-sm">
                  {lowStockProducts.length}{" "}
                  {lowStockProducts.length === 1 ? "item is" : "items are"}{" "}
                  running low on stock
                </p>
                <p className="text-xs text-amber-900/80 mt-0.5">
                  {lowStockProducts
                    .slice(0, 3)
                    .map((p) => `${p.name} (${p.stock_qty} left)`)
                    .join(" · ")}
                  {lowStockProducts.length > 3 ? " …" : ""}
                </p>
              </div>
            </div>
            {isAdmin && (
              <Link
                href="/labels?lowStock=1"
                className="hidden lg:inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0 shadow-xs"
              >
                <Printer className="w-4 h-4" />
                <span>Running low, reprint labels?</span>
              </Link>
            )}
          </div>
        )}

        {/* Search & Filter Bar */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-5 h-5 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search product name, SKU, weight…"
                className="w-full pl-11 pr-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>

            <label className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-white border border-border-warm text-sm font-semibold text-espresso cursor-pointer select-none shrink-0">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="w-4 h-4 accent-cranberry rounded"
              />
              Show Archived
            </label>
          </div>

          {/* Category Pills */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {["All", ...PRODUCT_CATEGORIES].map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-4 py-2 rounded-full text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? "bg-mahogany text-parchment shadow-xs"
                      : "bg-white text-espresso/80 border border-border-warm hover:bg-parchment-deep"
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <div className="p-4 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium">
            {error}
          </div>
        )}

        {/* Products Grid */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-44 rounded-2xl bg-white/70 border border-border-warm animate-pulse"
              />
            ))}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="text-center py-14 px-4 bg-white rounded-2xl border border-border-warm">
            <Package className="w-12 h-12 text-mahogany/35 mx-auto mb-3" />
            <h3 className="font-serif text-xl font-bold text-mahogany">
              No matching products
            </h3>
            <p className="text-sm text-espresso/70 mt-1">
              Try a different search or add a new stall product.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredProducts.map((product) => {
              const isOut = product.stock_qty === 0;
              const isLow =
                !isOut &&
                (product.brand_id || "la_isla_bonita") !== "la_isla_bonita" &&
                product.low_stock_threshold > 0 &&
                product.stock_qty <= product.low_stock_threshold;
              const margin =
                isAdmin && product.cost_price !== null
                  ? product.selling_price - product.cost_price
                  : null;

              return (
                <div
                  key={product.id}
                  className={`bg-white rounded-2xl border p-4 flex flex-col justify-between gap-3.5 shadow-xs transition-shadow hover:shadow-md ${
                    product.is_active
                      ? "border-border-warm"
                      : "border-dashed border-espresso/30 opacity-75"
                  }`}
                >
                  {/* Top Section */}
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3 min-w-0">
                        {product.image_url && (
                          <img
                            src={product.image_url}
                            alt={product.name}
                            className="w-12 h-12 rounded-xl object-cover border border-border-warm shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <h3 className="font-bold text-base text-espresso leading-snug line-clamp-2">
                            {product.name}
                          </h3>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-parchment-deep text-mahogany">
                              {product.category}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                product.brand_id === "marcelinos"
                                  ? "bg-amber-100 text-mahogany border border-gold/40"
                                  : "bg-pine/10 text-pine"
                              }`}
                            >
                              {product.brand_id === "marcelinos"
                                ? "Marcelino's"
                                : "La Isla Bonita"}
                            </span>
                            {product.weight_size && (
                              <span className="text-xs text-espresso/70">
                                {product.weight_size}
                              </span>
                            )}
                            {!product.is_active && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-espresso/15 text-espresso">
                                Archived
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-lg font-extrabold text-cranberry">
                          {formatINR(product.selling_price)}
                        </div>
                        {margin !== null && (
                          <div className="text-[11px] font-medium text-pine">
                            +{formatINR(margin)} margin
                          </div>
                        )}
                      </div>
                    </div>

                    {/* SKU + Stock + Expiry Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-parchment-deep text-xs">
                      <span className="inline-flex items-center gap-1 font-mono font-bold text-mahogany bg-parchment px-2 py-1 rounded-lg border border-border-warm">
                        <Tag className="w-3 h-3 text-gold" />
                        {product.sku}
                      </span>

                      <span
                        className={`font-bold px-2.5 py-1 rounded-full ${
                          isOut
                            ? "bg-cranberry/15 text-cranberry"
                            : isLow
                              ? "bg-amber-100 text-amber-800"
                              : "bg-pine/12 text-pine"
                        }`}
                      >
                        {isOut
                          ? "Out of stock"
                          : `${product.stock_qty} in stock`}
                      </span>
                    </div>

                    {product.expiry_date && (
                      <div className="flex items-center gap-1.5 text-[11px] text-espresso/70">
                        <Calendar className="w-3.5 h-3.5 text-gold" />
                        <span>Best before: {product.expiry_date}</span>
                      </div>
                    )}
                  </div>

                  {/* Action Buttons (Admin-only writes & label printing) */}
                  {isAdmin && (
                    <div className="flex items-center gap-2 pt-1">
                      <Link
                        href={`/labels?sku=${encodeURIComponent(product.sku)}&qty=12`}
                        className="hidden lg:inline-flex flex-1 items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-parchment hover:bg-parchment-deep border border-border-warm text-mahogany font-bold text-xs transition-colors"
                      >
                        <Printer className="w-4 h-4 text-cranberry" />
                        <span>Reprint Labels</span>
                      </Link>
                      <Link
                        href={`/deals?productId=${encodeURIComponent(product.id)}`}
                        className="inline-flex items-center gap-1 px-2.5 py-2.5 rounded-xl bg-cranberry/10 hover:bg-cranberry/20 text-cranberry font-bold text-xs"
                        title="Start Day Deal"
                      >
                        <Flame className="w-3.5 h-3.5" />
                        <span>Deal</span>
                      </Link>
                      <button
                        onClick={() => {
                          setEditingProduct(product);
                          setModalOpen(true);
                        }}
                        className="p-2.5 rounded-xl bg-white hover:bg-parchment-deep border border-border-warm text-mahogany cursor-pointer"
                        title="Edit product"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleToggleArchive(product)}
                        className="p-2.5 rounded-xl bg-white hover:bg-parchment-deep border border-border-warm text-espresso/75 cursor-pointer"
                        title={
                          product.is_active
                            ? "Archive product"
                            : "Restore product"
                        }
                      >
                        {product.is_active ? (
                          <Archive className="w-4 h-4" />
                        ) : (
                          <RotateCcw className="w-4 h-4 text-pine" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {isAdmin && (
        <ProductFormModal
          open={modalOpen}
          editingProduct={editingProduct}
          existingProducts={products}
          isAdmin={isAdmin}
          onClose={() => setModalOpen(false)}
          onSave={handleSaveProduct}
        />
      )}
    </AppShell>
  );
}
