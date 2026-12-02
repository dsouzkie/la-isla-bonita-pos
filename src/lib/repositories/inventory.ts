import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { createProduct, listProducts } from "@/lib/repositories/products";
import { generateUniqueSku } from "@/lib/sku";
import type { Product, StockMovement } from "@/types/database";

const DEMO_PRODUCTS_KEY = "marcelinos_demo_products_v1";
const DEMO_MOVEMENTS_KEY = "marcelinos_demo_stock_movements_v1";

export type AdjustmentType =
  | "restock"
  | "damaged"
  | "wastage"
  | "gift"
  | "sample"
  | "correction"
  | "stock_count";

export async function listStockMovements(): Promise<StockMovement[]> {
  if (!isSupabaseConfigured()) {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(DEMO_MOVEMENTS_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as StockMovement[];
    } catch {
      return [];
    }
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("stock_movements")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);

  if (error) throw new Error(error.message);
  return (data ?? []) as StockMovement[];
}

export async function adjustStock(input: {
  productId: string;
  quantityChange: number;
  movementType: AdjustmentType;
  reason?: string;
  performedBy?: string | null;
}): Promise<{ stock_qty: number }> {
  if (input.quantityChange === 0) {
    throw new Error("Quantity change cannot be 0.");
  }

  if (!isSupabaseConfigured()) {
    const raw = window.localStorage.getItem(DEMO_PRODUCTS_KEY);
    if (!raw) throw new Error("Products not initialized.");
    const products = JSON.parse(raw) as Product[];
    const target = products.find((p) => p.id === input.productId);
    if (!target) throw new Error("Product not found.");

    const before = target.stock_qty;
    const after = before + input.quantityChange;
    if (after < 0) {
      throw new Error(
        `Stock cannot go below 0 (current: ${before}, change: ${input.quantityChange}).`
      );
    }

    const now = new Date().toISOString();
    target.stock_qty = after;
    target.updated_at = now;
    window.localStorage.setItem(DEMO_PRODUCTS_KEY, JSON.stringify(products));

    const movement: StockMovement = {
      id: `mov-${crypto.randomUUID()}`,
      product_id: target.id,
      movement_type: input.movementType,
      quantity_change: input.quantityChange,
      quantity_before: before,
      quantity_after: after,
      reason: input.reason?.trim() || input.movementType,
      reference_id: null,
      performed_by: input.performedBy ?? null,
      created_at: now,
    };

    const prevMovements = await listStockMovements();
    window.localStorage.setItem(
      DEMO_MOVEMENTS_KEY,
      JSON.stringify([movement, ...prevMovements])
    );

    return { stock_qty: after };
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("adjust_stock", {
    p_product_id: input.productId,
    p_quantity_change: input.quantityChange,
    p_movement_type: input.movementType,
    p_reason: input.reason?.trim() || input.movementType,
  });

  if (error) throw new Error(error.message);
  return data as { stock_qty: number };
}

export function exportProductsToCsv(products: Product[], includeCost: boolean): void {
  const headers = [
    "sku",
    "name",
    "category",
    "weight_size",
    "selling_price",
    ...(includeCost ? ["cost_price"] : []),
    "stock_qty",
    "low_stock_threshold",
    "expiry_date",
    "is_active",
  ];

  const escapeCsv = (val: string | number | boolean | null | undefined) => {
    const s = val === null || val === undefined ? "" : String(val);
    if (s.includes(",") || s.includes('"') || s.includes("\n")) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const rows = [
    headers.join(","),
    ...products.map((p) =>
      [
        p.sku,
        p.name,
        p.category,
        p.weight_size,
        p.selling_price,
        ...(includeCost ? [p.cost_price ?? ""] : []),
        p.stock_qty,
        p.low_stock_threshold,
        p.expiry_date ?? "",
        p.is_active,
      ]
        .map(escapeCsv)
        .join(",")
    ),
  ];

  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `marcelinos-inventory-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importProductsFromCsvText(
  csvText: string
): Promise<{ created: number; skipped: number; errors: string[] }> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error("CSV must have a header row and at least one product row.");
  }

  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const idx = (col: string) => headers.indexOf(col);

  const nameIdx = idx("name");
  const priceIdx = idx("selling_price");
  if (nameIdx < 0 || priceIdx < 0) {
    throw new Error('CSV must include at least "name" and "selling_price" columns.');
  }

  const existing = await listProducts(true);
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (let r = 1; r < lines.length; r++) {
    const cols = lines[r].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const name = cols[nameIdx];
    const price = parseFloat(cols[priceIdx] || "");
    if (!name || Number.isNaN(price)) {
      skipped += 1;
      continue;
    }

    const category =
      idx("category") >= 0 && cols[idx("category")]
        ? cols[idx("category")]
        : "Other";
    const rawSku = idx("sku") >= 0 ? cols[idx("sku")] : "";
    const sku = rawSku || generateUniqueSku(category, existing);

    try {
      const prod = await createProduct({
        sku,
        name,
        category,
        weight_size:
          idx("weight_size") >= 0 ? cols[idx("weight_size")] || "" : "",
        selling_price: price,
        cost_price:
          idx("cost_price") >= 0 && cols[idx("cost_price")]
            ? parseFloat(cols[idx("cost_price")])
            : null,
        stock_qty:
          idx("stock_qty") >= 0 && cols[idx("stock_qty")]
            ? parseInt(cols[idx("stock_qty")], 10)
            : 0,
        low_stock_threshold:
          idx("low_stock_threshold") >= 0 && cols[idx("low_stock_threshold")]
            ? parseInt(cols[idx("low_stock_threshold")], 10)
            : 5,
        expiry_date:
          idx("expiry_date") >= 0 && cols[idx("expiry_date")]
            ? cols[idx("expiry_date")]
            : null,
      });
      existing.push(prod);
      created += 1;
    } catch (err) {
      skipped += 1;
      errors.push(
        `Row ${r + 1} (${name}): ${err instanceof Error ? err.message : "Skipped"}`
      );
    }
  }

  return { created, skipped, errors };
}
