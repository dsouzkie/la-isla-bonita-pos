"use client";

import React, { useEffect, useState } from "react";
import { X, RefreshCw, AlertCircle, Upload, Plus, Trash2 } from "lucide-react";
import {
  PRODUCT_CATEGORIES,
  type BrandId,
  type ComboComponentItem,
  type Product,
  type ProductInput,
} from "@/types/database";
import {
  listComboComponents,
  resolveProductBrand,
} from "@/lib/repositories/products";
import { generateUniqueSku } from "@/lib/sku";
import { BarcodeSvg } from "@/components/labels/BarcodeSvg";

interface ProductFormModalProps {
  open: boolean;
  editingProduct: Product | null;
  existingProducts: Product[];
  isAdmin: boolean;
  initialSku?: string;
  onClose: () => void;
  onSave: (input: ProductInput, editingId?: string) => Promise<void>;
}

export function ProductFormModal({
  open,
  editingProduct,
  existingProducts,
  isAdmin,
  initialSku,
  onClose,
  onSave,
}: ProductFormModalProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>("Other");
  const [brandId, setBrandId] = useState<BrandId>("la_isla_bonita");
  const [weightSize, setWeightSize] = useState("");
  const [sellingPrice, setSellingPrice] = useState("");
  const [costPrice, setCostPrice] = useState("");
  const [sku, setSku] = useState("");
  const [stockQty, setStockQty] = useState("0");
  const [lowStockThreshold, setLowStockThreshold] = useState("5");
  const [shelfLifeDays, setShelfLifeDays] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isCombo, setIsCombo] = useState(false);
  const [comboComponents, setComboComponents] = useState<ComboComponentItem[]>(
    []
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingProduct) {
      setName(editingProduct.name);
      setCategory(editingProduct.category);
      setBrandId(resolveProductBrand(editingProduct.brand_id));
      setWeightSize(editingProduct.weight_size || "");
      setSellingPrice(String(editingProduct.selling_price));
      setCostPrice(
        editingProduct.cost_price !== null
          ? String(editingProduct.cost_price)
          : ""
      );
      setSku(editingProduct.sku);
      setStockQty(String(editingProduct.stock_qty));
      setLowStockThreshold(String(editingProduct.low_stock_threshold));
      setShelfLifeDays(
        editingProduct.shelf_life_days !== null
          ? String(editingProduct.shelf_life_days)
          : ""
      );
      setExpiryDate(editingProduct.expiry_date || "");
      setImageUrl(editingProduct.image_url);
      setIsCombo(editingProduct.is_combo);
      if (editingProduct.is_combo) {
        listComboComponents(editingProduct.id).then(setComboComponents);
      } else {
        setComboComponents([]);
      }
    } else {
      setName("");
      setCategory("Other");
      setBrandId("la_isla_bonita");
      setWeightSize("");
      setSellingPrice("");
      setCostPrice("");
      setSku(
        initialSku?.trim()
          ? initialSku.trim().toUpperCase()
          : generateUniqueSku("Cakes", existingProducts)
      );
      setStockQty("0");
      setLowStockThreshold("5");
      setShelfLifeDays("");
      setExpiryDate("");
      setImageUrl(null);
      setIsCombo(false);
      setComboComponents([]);
    }
  }, [open, editingProduct, existingProducts, initialSku]);

  if (!open) return null;

  const handleCategoryChange = (newCat: string) => {
    setCategory(newCat);
    if (!editingProduct) {
      setSku(generateUniqueSku(newCat, existingProducts));
    }
  };

  const handleImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);

    // Resize & compress phone camera photos to ~400px JPEG so they save fast
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 400;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          setImageUrl(canvas.toDataURL("image/jpeg", 0.82));
        }
      } catch {
        setError("Could not process image. Please try another photo.");
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setError("Invalid image file.");
    };
    img.src = objectUrl;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsedPrice = parseFloat(sellingPrice);
    if (!name.trim()) {
      setError("Please enter a product name.");
      return;
    }
    if (!sku.trim()) {
      setError("SKU is required.");
      return;
    }
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      setError("Please enter a valid selling price.");
      return;
    }

    // B-15: Client-side duplicate check on (name, weight_size) pair
    const lowerName = name.trim().toLowerCase();
    const lowerSize = weightSize.trim().toLowerCase();
    const upperSku = sku.trim().toUpperCase();
    const dupName = existingProducts.find(
      (p) =>
        p.id !== editingProduct?.id &&
        p.name.trim().toLowerCase() === lowerName &&
        (p.weight_size || "").trim().toLowerCase() === lowerSize
    );
    if (dupName) {
      setError(
        `A product named "${dupName.name}"${lowerSize ? ` (${weightSize.trim()})` : ""} already exists.`
      );
      return;
    }
    const dupSku = existingProducts.find(
      (p) =>
        p.id !== editingProduct?.id && p.sku.trim().toUpperCase() === upperSku
    );
    if (dupSku) {
      setError(`SKU "${dupSku.sku}" is already used by ${dupSku.name}.`);
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          name: name.trim(),
          category,
          brand_id: brandId,
          weight_size: weightSize.trim(),
          selling_price: parsedPrice,
          cost_price: costPrice.trim() ? parseFloat(costPrice) : null,
          sku: upperSku,
          stock_qty: editingProduct ? undefined : parseInt(stockQty || "0", 10),
          low_stock_threshold: parseInt(lowStockThreshold || "5", 10),
          shelf_life_days: shelfLifeDays.trim()
            ? parseInt(shelfLifeDays, 10)
            : null,
          expiry_date: expiryDate || null,
          image_url: imageUrl,
          is_combo: isCombo,
          combo_components: isCombo ? comboComponents : [],
        },
        editingProduct?.id
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save product.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-parchment w-full sm:max-w-xl max-h-[92vh] rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border-warm flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-mahogany text-parchment flex items-center justify-between shrink-0">
          <div>
            <h2 className="font-serif text-xl font-bold">
              {editingProduct ? "Edit Product" : "Add New Product"}
            </h2>
            <p className="text-xs text-gold/90">
              One unique SKU / barcode per product
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          className="p-5 space-y-4 overflow-y-auto flex-1"
        >
          {error && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Product Name */}
          <div>
            <label className="block text-sm font-semibold text-mahogany mb-1">
              Product Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Rich Rum Plum Cake"
              className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
            />
          </div>

          {/* Category + Weight/Size */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Category *
              </label>
              <select
                value={category}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              >
                {PRODUCT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Weight / Size{" "}
                <span className="font-normal text-xs text-espresso/60">
                  (optional)
                </span>
              </label>
              <input
                type="text"
                value={weightSize}
                onChange={(e) => setWeightSize(e.target.value)}
                placeholder="e.g. 500g, 200g Jar, 30cm"
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>
          </div>

          {/* Brand Selector (drives ledger, dashboards & invoice logos automatically) */}
          <div>
            <label className="block text-sm font-semibold text-mahogany mb-1">
              Brand *
            </label>
            <div className="grid grid-cols-2 gap-2">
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
                  className={`py-3 px-3 rounded-xl text-sm font-bold border cursor-pointer transition-colors ${
                    brandId === b.id
                      ? "bg-mahogany text-parchment border-mahogany shadow-xs"
                      : "bg-white text-espresso border-border-warm hover:bg-parchment-deep"
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          {/* Selling Price + Cost Price */}
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Selling Price (₹) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={sellingPrice}
                onChange={(e) => setSellingPrice(e.target.value)}
                placeholder="550"
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base font-semibold focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>
            {isAdmin && (
              <div>
                <label className="block text-sm font-semibold text-mahogany mb-1">
                  Cost Price (₹){" "}
                  <span className="font-normal text-xs text-espresso/60">
                    (optional)
                  </span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={costPrice}
                  onChange={(e) => setCostPrice(e.target.value)}
                  placeholder="310"
                  className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
                />
              </div>
            )}
          </div>

          {/* Auto-generated SKU + Live Barcode Preview */}
          <div className="p-3.5 rounded-xl bg-white border border-border-warm space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-sm font-semibold text-mahogany">
                Unique SKU (Barcode Value) *
              </label>
              <button
                type="button"
                onClick={() =>
                  setSku(generateUniqueSku(category, existingProducts))
                }
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-cranberry hover:underline cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Auto-generate
              </button>
            </div>
            <input
              type="text"
              required
              value={sku}
              onChange={(e) => setSku(e.target.value.toUpperCase())}
              className="w-full px-3.5 py-2.5 rounded-lg bg-parchment border border-border-warm font-mono font-bold text-sm tracking-wider focus:outline-none focus:ring-2 focus:ring-cranberry"
            />
            {sku.trim() && (
              <div className="pt-1 max-w-[240px] mx-auto">
                <BarcodeSvg value={sku.trim()} height={36} />
              </div>
            )}
          </div>

          {/* Initial Stock (on create only) + Low Stock Threshold */}
          <div className="grid grid-cols-2 gap-3.5">
            {!editingProduct ? (
              <div>
                <label className="block text-sm font-semibold text-mahogany mb-1">
                  Opening Stock
                </label>
                <input
                  type="number"
                  min="0"
                  value={stockQty}
                  onChange={(e) => setStockQty(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
                />
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-parchment-deep/70 border border-border-warm flex flex-col justify-center">
                <span className="text-xs text-espresso/70">Current Stock</span>
                <span className="text-lg font-bold text-mahogany">
                  {editingProduct.stock_qty} units
                </span>
                <span className="text-[11px] text-espresso/60">
                  Adjust via Stock / Restock
                </span>
              </div>
            )}
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Low-Stock Alert At
              </label>
              <input
                type="number"
                min="0"
                value={lowStockThreshold}
                onChange={(e) => setLowStockThreshold(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>
          </div>

          {/* Optional Cake Shelf Life & Expiry */}
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Shelf Life (days){" "}
                <span className="font-normal text-xs text-espresso/60">
                  (cakes)
                </span>
              </label>
              <input
                type="number"
                min="1"
                value={shelfLifeDays}
                onChange={(e) => setShelfLifeDays(e.target.value)}
                placeholder="e.g. 21"
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Expiry Date{" "}
                <span className="font-normal text-xs text-espresso/60">
                  (optional)
                </span>
              </label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-white border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>
          </div>

          {/* Optional Image Upload + Combo toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-border-warm text-sm font-semibold text-mahogany cursor-pointer hover:bg-parchment-deep">
              <Upload className="w-4 h-4" />
              {imageUrl ? "Change Photo" : "Add Photo (optional)"}
              <input
                type="file"
                accept="image/*"
                onChange={handleImageFile}
                className="hidden"
              />
            </label>

            <label className="inline-flex items-center gap-2 text-sm font-medium text-espresso cursor-pointer">
              <input
                type="checkbox"
                checked={isCombo}
                onChange={(e) => setIsCombo(e.target.checked)}
                className="w-4 h-4 accent-cranberry rounded"
              />
              Gift Hamper / Combo SKU
            </label>
          </div>

          {/* B-12 & Section 4.3: Combo / Hamper Components Editor */}
          {isCombo && (
            <div className="p-3.5 rounded-xl bg-white border border-border-warm space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-mahogany">
                    Combo / Hamper Components
                  </div>
                  <p className="text-[11px] text-espresso/65">
                    Component stock is deducted on sale. Cross-brand hampers
                    split revenue across brands by component selling price.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const first = existingProducts.find(
                      (p) => p.id !== editingProduct?.id && !p.is_combo
                    );
                    if (first) {
                      setComboComponents((prev) => [
                        ...prev,
                        { component_product_id: first.id, quantity: 1 },
                      ]);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-parchment border border-border-warm text-xs font-bold text-mahogany shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>

              {comboComponents.map((comp, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <select
                    value={comp.component_product_id}
                    onChange={(e) =>
                      setComboComponents((prev) =>
                        prev.map((c, i) =>
                          i === idx
                            ? { ...c, component_product_id: e.target.value }
                            : c
                        )
                      )
                    }
                    className="flex-1 px-2.5 py-2 rounded-lg bg-parchment border border-border-warm text-xs"
                  >
                    {existingProducts
                      .filter((p) => p.id !== editingProduct?.id && !p.is_combo)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.sku})
                        </option>
                      ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={comp.quantity}
                    onChange={(e) =>
                      setComboComponents((prev) =>
                        prev.map((c, i) =>
                          i === idx
                            ? {
                                ...c,
                                quantity: Math.max(
                                  1,
                                  parseInt(e.target.value || "1", 10)
                                ),
                              }
                            : c
                        )
                      )
                    }
                    className="w-16 px-2 py-2 rounded-lg bg-parchment border border-border-warm text-xs text-center font-bold"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setComboComponents((prev) =>
                        prev.filter((_, i) => i !== idx)
                      )
                    }
                    className="p-2 text-cranberry cursor-pointer"
                    aria-label="Remove component"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {imageUrl && (
            <div className="flex items-center gap-3 p-2 bg-white rounded-xl border border-border-warm">
              <img
                src={imageUrl}
                alt="Preview"
                className="w-14 h-14 object-cover rounded-lg"
              />
              <button
                type="button"
                onClick={() => setImageUrl(null)}
                className="text-xs font-semibold text-cranberry hover:underline cursor-pointer"
              >
                Remove photo
              </button>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3.5 rounded-xl border border-border-warm bg-white font-semibold text-espresso hover:bg-parchment-deep cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-3.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold shadow-md disabled:opacity-60 cursor-pointer"
            >
              {saving
                ? "Saving…"
                : editingProduct
                  ? "Save Changes"
                  : "Create Product"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
