import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type {
  BrandId,
  ComboComponentItem,
  Product,
  ProductInput,
} from "@/types/database";

export function resolveProductBrand(brandId?: BrandId | null): BrandId {
  return brandId === "marcelinos" ? "marcelinos" : "la_isla_bonita";
}

const DEMO_STORAGE_KEY = "marcelinos_demo_products_v1";

const SEED_DEMO_PRODUCTS: Product[] = [
  {
    id: "demo-1",
    sku: "MRC-CAK-001",
    name: "Rich Rum Plum Cake",
    category: "Cakes",
    weight_size: "500g",
    selling_price: 550,
    cost_price: 310,
    stock_qty: 24,
    low_stock_threshold: 5,
    image_url: null,
    shelf_life_days: 30,
    expiry_date: "2026-12-31",
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-2",
    sku: "MRC-CAK-002",
    name: "Rich Rum Plum Cake (Large)",
    category: "Cakes",
    weight_size: "1kg",
    selling_price: 1050,
    cost_price: 590,
    stock_qty: 12,
    low_stock_threshold: 4,
    image_url: null,
    shelf_life_days: 30,
    expiry_date: "2026-12-31",
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-3",
    sku: "MRC-CAK-003",
    name: "Classic Fruit Cake (Alcohol-Free)",
    category: "Cakes",
    weight_size: "500g",
    selling_price: 480,
    cost_price: 260,
    stock_qty: 3,
    low_stock_threshold: 5,
    image_url: null,
    shelf_life_days: 21,
    expiry_date: "2026-12-26",
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-4",
    sku: "MRC-CAK-004",
    name: "Spiced Gingerbread Loaf",
    category: "Cakes",
    weight_size: "350g",
    selling_price: 320,
    cost_price: 175,
    stock_qty: 15,
    low_stock_threshold: 5,
    image_url: null,
    shelf_life_days: 14,
    expiry_date: "2026-12-22",
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-5",
    sku: "MRC-CND-001",
    name: "Cinnamon Pine Soy Candle",
    category: "Candles",
    weight_size: "200g Jar",
    selling_price: 380,
    cost_price: 190,
    stock_qty: 20,
    low_stock_threshold: 5,
    image_url: null,
    shelf_life_days: null,
    expiry_date: null,
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-6",
    sku: "MRC-CND-002",
    name: "Vanilla Mulled Wine Pillar Candle",
    category: "Candles",
    weight_size: "150g",
    selling_price: 260,
    cost_price: 130,
    stock_qty: 4,
    low_stock_threshold: 5,
    image_url: null,
    shelf_life_days: null,
    expiry_date: null,
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-7",
    sku: "MRC-DEC-001",
    name: "Handcrafted Star Wreath",
    category: "Decor",
    weight_size: "30cm",
    selling_price: 450,
    cost_price: 220,
    stock_qty: 10,
    low_stock_threshold: 3,
    image_url: null,
    shelf_life_days: null,
    expiry_date: null,
    is_combo: false,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    id: "demo-8",
    sku: "MRC-GFT-001",
    name: "Marcelino's Festive Gift Hamper",
    category: "Hampers",
    weight_size: "Assorted Box",
    selling_price: 1499,
    cost_price: 850,
    stock_qty: 8,
    low_stock_threshold: 3,
    image_url: null,
    shelf_life_days: 21,
    expiry_date: "2026-12-28",
    is_combo: true,
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
];

function readDemoProducts(): Product[] {
  if (typeof window === "undefined") return SEED_DEMO_PRODUCTS;
  const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
  if (!raw) {
    window.localStorage.setItem(
      DEMO_STORAGE_KEY,
      JSON.stringify(SEED_DEMO_PRODUCTS)
    );
    return SEED_DEMO_PRODUCTS;
  }
  try {
    return JSON.parse(raw) as Product[];
  } catch {
    return SEED_DEMO_PRODUCTS;
  }
}

function writeDemoProducts(products: Product[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(products));
}

export async function listProducts(includeArchived = true): Promise<Product[]> {
  if (!isSupabaseConfigured()) {
    const all = readDemoProducts();
    return includeArchived ? all : all.filter((p) => p.is_active);
  }

  const supabase = getSupabaseBrowserClient()!;
  let query = supabase
    .from("products")
    .select("*")
    .order("created_at", { ascending: false });

  if (!includeArchived) {
    query = query.eq("is_active", true);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as Product[];
}

export async function createProduct(input: ProductInput): Promise<Product> {
  const cleanName = input.name.trim();
  const cleanSku = input.sku.trim().toUpperCase();

  if (!cleanName) throw new Error("Product name is required.");
  if (!cleanSku) throw new Error("SKU is required.");

  if (!isSupabaseConfigured()) {
    const existing = readDemoProducts();
    const cleanSize = (input.weight_size || "").trim().toLowerCase();
    if (
      existing.some(
        (p) =>
          p.name.trim().toLowerCase() === cleanName.toLowerCase() &&
          (p.weight_size || "").trim().toLowerCase() === cleanSize
      )
    ) {
      throw new Error(
        `A product named "${cleanName}"${cleanSize ? ` (${input.weight_size.trim()})` : ""} already exists.`
      );
    }
    if (existing.some((p) => p.sku.trim().toUpperCase() === cleanSku)) {
      throw new Error(`SKU "${cleanSku}" is already in use.`);
    }

    const now = new Date().toISOString();
    const created: Product = {
      id: `prod-${crypto.randomUUID()}`,
      sku: cleanSku,
      name: cleanName,
      category: input.category || "Other",
      brand_id: resolveProductBrand(input.brand_id),
      weight_size: input.weight_size.trim(),
      selling_price: Number(input.selling_price),
      cost_price: input.cost_price !== null ? Number(input.cost_price) : null,
      stock_qty: Math.max(0, Math.floor(Number(input.stock_qty ?? 0))),
      low_stock_threshold: Math.max(
        0,
        Math.floor(Number(input.low_stock_threshold ?? 5))
      ),
      image_url: input.image_url ?? null,
      shelf_life_days: input.shelf_life_days ?? null,
      expiry_date: input.expiry_date || null,
      is_combo: Boolean(input.is_combo),
      is_active: true,
      created_at: now,
      updated_at: now,
    };

    writeDemoProducts([created, ...existing]);
    return created;
  }

  const supabase = getSupabaseBrowserClient()!;
  const resolvedBrand = resolveProductBrand(input.brand_id);
  const { data, error } = await supabase
    .from("products")
    .insert({
      sku: cleanSku,
      name: cleanName,
      category: input.category || "Other",
      brand_id: resolvedBrand,
      weight_size: input.weight_size.trim(),
      selling_price: Number(input.selling_price),
      cost_price: input.cost_price !== null ? Number(input.cost_price) : null,
      stock_qty: Math.max(0, Math.floor(Number(input.stock_qty ?? 0))),
      low_stock_threshold: Math.max(
        0,
        Math.floor(Number(input.low_stock_threshold ?? 5))
      ),
      image_url: input.image_url ?? null,
      shelf_life_days: input.shelf_life_days ?? null,
      expiry_date: input.expiry_date || null,
      is_combo: Boolean(input.is_combo),
      is_active: true,
    })
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new Error(
        "Duplicate product name/size or SKU. Every product must have a unique name+size and SKU."
      );
    }
    throw new Error(error.message);
  }

  const created = data as Product;
  if (input.is_combo && input.combo_components) {
    await saveComboComponents(created.id, input.combo_components);
  }
  return created;
}

export async function updateProduct(
  id: string,
  input: Partial<ProductInput>
): Promise<Product> {
  const cleanName = input.name?.trim();
  const cleanSku = input.sku?.trim().toUpperCase();

  if (!isSupabaseConfigured()) {
    const existing = readDemoProducts();
    const target = existing.find((p) => p.id === id);
    if (!target) throw new Error("Product not found.");

    const nextSize = (
      input.weight_size !== undefined ? input.weight_size : target.weight_size
    )
      .trim()
      .toLowerCase();
    if (
      cleanName &&
      existing.some(
        (p) =>
          p.id !== id &&
          p.name.trim().toLowerCase() === cleanName.toLowerCase() &&
          (p.weight_size || "").trim().toLowerCase() === nextSize
      )
    ) {
      throw new Error(`A product named "${cleanName}" with that size already exists.`);
    }
    if (
      cleanSku &&
      existing.some(
        (p) => p.id !== id && p.sku.trim().toUpperCase() === cleanSku
      )
    ) {
      throw new Error(`SKU "${cleanSku}" is already in use.`);
    }

    const updated: Product = {
      ...target,
      ...input,
      name: cleanName ?? target.name,
      sku: cleanSku ?? target.sku,
      weight_size:
        input.weight_size !== undefined
          ? input.weight_size.trim()
          : target.weight_size,
      selling_price:
        input.selling_price !== undefined
          ? Number(input.selling_price)
          : target.selling_price,
      cost_price:
        input.cost_price !== undefined ? input.cost_price : target.cost_price,
      low_stock_threshold:
        input.low_stock_threshold !== undefined
          ? Math.max(0, Math.floor(Number(input.low_stock_threshold)))
          : target.low_stock_threshold,
      updated_at: new Date().toISOString(),
    };

    writeDemoProducts(existing.map((p) => (p.id === id ? updated : p)));
    return updated;
  }

  const supabase = getSupabaseBrowserClient()!;
  const payload: Record<string, unknown> = { ...input };
  const comboComponents = input.combo_components;
  delete payload.combo_components;
  if (cleanName) payload.name = cleanName;
  if (cleanSku) payload.sku = cleanSku;
  // Never overwrite stock_qty directly from edit form (stock changes happen via sales or restock/adjustments)
  delete payload.stock_qty;

  const { data, error } = await supabase
    .from("products")
    .update(payload)
    .eq("id", id)
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new Error("Duplicate product name/size or SKU.");
    }
    throw new Error(error.message);
  }
  if (comboComponents !== undefined) {
    await saveComboComponents(id, input.is_combo ? comboComponents : []);
  }
  return data as Product;
}

export async function listComboComponents(
  comboProductId: string
): Promise<ComboComponentItem[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("product_combo_items")
    .select("component_product_id, quantity")
    .eq("combo_product_id", comboProductId);
  if (error) return [];
  return (data ?? []) as ComboComponentItem[];
}

export async function saveComboComponents(
  comboProductId: string,
  components: ComboComponentItem[]
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  await supabase
    .from("product_combo_items")
    .delete()
    .eq("combo_product_id", comboProductId);

  const valid = components.filter(
    (c) => c.component_product_id && c.component_product_id !== comboProductId && c.quantity > 0
  );
  if (valid.length === 0) return;

  const { error } = await supabase.from("product_combo_items").insert(
    valid.map((c) => ({
      combo_product_id: comboProductId,
      component_product_id: c.component_product_id,
      quantity: c.quantity,
    }))
  );
  if (error) throw new Error(error.message);
}

/**
 * Archive or restore a product.
 * We NEVER hard-delete products so sales history and invoices stay intact.
 */
export async function setProductArchived(
  id: string,
  archived: boolean
): Promise<Product> {
  if (!isSupabaseConfigured()) {
    const existing = readDemoProducts();
    const target = existing.find((p) => p.id === id);
    if (!target) throw new Error("Product not found.");
    const updated: Product = {
      ...target,
      is_active: !archived,
      updated_at: new Date().toISOString(),
    };
    writeDemoProducts(existing.map((p) => (p.id === id ? updated : p)));
    return updated;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("products")
    .update({ is_active: !archived })
    .eq("id", id)
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as Product;
}

export async function adminSetReservedPickupStock(
  productId: string,
  qty: number
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_set_reserved_pickup_stock", {
    p_product_id: productId,
    p_qty: Math.max(0, Math.floor(qty)),
  });
  if (error) throw new Error(error.message);
}

export async function adminTransferReservedToNormal(
  productId: string,
  qty: number
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_transfer_reserved_to_normal", {
    p_product_id: productId,
    p_qty: Math.max(1, Math.floor(qty)),
  });
  if (error) throw new Error(error.message);
}

export async function adminToggleFastPickup(
  productId: string,
  enabled: boolean
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_toggle_fast_pickup", {
    p_product_id: productId,
    p_enabled: enabled,
  });
  if (error) throw new Error(error.message);
}
