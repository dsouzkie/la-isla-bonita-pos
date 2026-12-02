import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { Coupon, CouponType } from "@/types/database";

const DEMO_COUPONS_KEY = "marcelinos_demo_coupons_v1";

const SEED_DEMO_COUPONS: Coupon[] = [
  {
    id: "demo-cpn-1",
    code: "XMAS10",
    description: "10% off festive orders above ₹1000",
    discount_type: "min_order_percent",
    discount_value: 10,
    min_order_amount: 1000,
    buy_qty: null,
    get_qty: null,
    max_uses: 200,
    current_uses: 0,
    per_customer_limit: 2,
    expires_at: "2026-12-31T23:59:59Z",
    is_active: true,
    created_at: new Date().toISOString(),
  },
  {
    id: "demo-cpn-2",
    code: "WELCOME50",
    description: "Flat ₹50 off on orders ₹300+",
    discount_type: "flat",
    discount_value: 50,
    min_order_amount: 300,
    buy_qty: null,
    get_qty: null,
    max_uses: 100,
    current_uses: 0,
    per_customer_limit: 1,
    expires_at: "2026-12-31T23:59:59Z",
    is_active: true,
    created_at: new Date().toISOString(),
  },
  {
    id: "demo-cpn-3",
    code: "BUY2GET1",
    description: "Festive Buy 2 Get 1 Free (cheapest item free)",
    discount_type: "buy_x_get_y",
    discount_value: 0,
    min_order_amount: 0,
    buy_qty: 2,
    get_qty: 1,
    max_uses: 100,
    current_uses: 0,
    per_customer_limit: 2,
    expires_at: "2026-12-31T23:59:59Z",
    is_active: true,
    created_at: new Date().toISOString(),
  },
];

function readDemoCoupons(): Coupon[] {
  if (typeof window === "undefined") return SEED_DEMO_COUPONS;
  const raw = window.localStorage.getItem(DEMO_COUPONS_KEY);
  if (!raw) {
    window.localStorage.setItem(
      DEMO_COUPONS_KEY,
      JSON.stringify(SEED_DEMO_COUPONS)
    );
    return SEED_DEMO_COUPONS;
  }
  try {
    return JSON.parse(raw) as Coupon[];
  } catch {
    return SEED_DEMO_COUPONS;
  }
}

function writeDemoCoupons(coupons: Coupon[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(DEMO_COUPONS_KEY, JSON.stringify(coupons));
}

export async function listCoupons(activeOnly = false): Promise<Coupon[]> {
  if (!isSupabaseConfigured()) {
    const all = readDemoCoupons();
    return activeOnly ? all.filter((c) => c.is_active) : all;
  }

  const supabase = getSupabaseBrowserClient()!;
  let query = supabase
    .from("coupons")
    .select("*")
    .order("created_at", { ascending: false });
  if (activeOnly) query = query.eq("is_active", true);

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as Coupon[];
}

export async function findCouponByCode(code: string): Promise<Coupon | null> {
  const clean = code.trim().toUpperCase();
  if (!clean) return null;

  if (!isSupabaseConfigured()) {
    return (
      readDemoCoupons().find((c) => c.code.toUpperCase() === clean) ?? null
    );
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data } = await supabase
    .from("coupons")
    .select("*")
    .eq("code", clean)
    .maybeSingle();

  return (data as Coupon) ?? null;
}

export async function createCoupon(input: {
  code: string;
  description: string;
  discount_type: CouponType;
  discount_value: number;
  min_order_amount: number;
  buy_qty?: number | null;
  get_qty?: number | null;
  max_uses?: number | null;
  per_customer_limit?: number | null;
  expires_at?: string | null;
}): Promise<Coupon> {
  const cleanCode = input.code.trim().toUpperCase();
  if (!cleanCode) throw new Error("Coupon code is required.");

  if (!isSupabaseConfigured()) {
    const existing = readDemoCoupons();
    if (existing.some((c) => c.code.toUpperCase() === cleanCode)) {
      throw new Error(`Coupon "${cleanCode}" already exists.`);
    }
    const created: Coupon = {
      id: `cpn-${crypto.randomUUID()}`,
      code: cleanCode,
      description: input.description.trim(),
      discount_type: input.discount_type,
      discount_value: input.discount_value,
      min_order_amount: input.min_order_amount || 0,
      buy_qty: input.buy_qty ?? null,
      get_qty: input.get_qty ?? null,
      max_uses: input.max_uses ?? null,
      current_uses: 0,
      per_customer_limit: input.per_customer_limit ?? 1,
      expires_at: input.expires_at || null,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    writeDemoCoupons([created, ...existing]);
    return created;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("coupons")
    .insert({
      code: cleanCode,
      description: input.description.trim(),
      discount_type: input.discount_type,
      discount_value: input.discount_value,
      min_order_amount: input.min_order_amount || 0,
      buy_qty: input.buy_qty ?? null,
      get_qty: input.get_qty ?? null,
      max_uses: input.max_uses ?? null,
      per_customer_limit: input.per_customer_limit ?? 1,
      expires_at: input.expires_at || null,
      is_active: true,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as Coupon;
}

export async function toggleCouponActive(
  id: string,
  isActive: boolean
): Promise<void> {
  if (!isSupabaseConfigured()) {
    const existing = readDemoCoupons();
    writeDemoCoupons(
      existing.map((c) => (c.id === id ? { ...c, is_active: isActive } : c))
    );
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase
    .from("coupons")
    .update({ is_active: isActive })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

export function incrementDemoCouponUsage(couponId: string): void {
  if (typeof window === "undefined") return;
  const all = readDemoCoupons();
  writeDemoCoupons(
    all.map((c) =>
      c.id === couponId ? { ...c, current_uses: c.current_uses + 1 } : c
    )
  );
}
