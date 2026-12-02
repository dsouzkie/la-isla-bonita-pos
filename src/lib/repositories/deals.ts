import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { round2 } from "@/lib/totals";
import type { BrandId, Product } from "@/types/database";

export type DealScope = "product" | "category" | "brand" | "all";
export type DealDiscountType = "percent" | "flat";

export interface PriceRule {
  id: string;
  name: string;
  scope: DealScope;
  product_id: string | null;
  category: string | null;
  brand_id: BrandId | null;
  discount_type: DealDiscountType;
  discount_value: number;
  starts_at: string;
  ends_at: string | null;
  daily_start: string | null;
  daily_end: string | null;
  allow_extra_discount: boolean;
  is_active: boolean;
  note: string | null;
  created_at: string;
  stopped_at: string | null;
}

export interface ActiveDealMatch {
  rule: PriceRule;
  savingPerUnit: number;
  dealPrice: number;
  badgeText: string;
}

const SCOPE_RANK: Record<DealScope, number> = {
  product: 1,
  category: 2,
  brand: 3,
  all: 4,
};

export function isRuleActiveNow(rule: PriceRule, now = new Date()): boolean {
  if (!rule.is_active) return false;
  const nowMs = now.getTime();
  if (new Date(rule.starts_at).getTime() > nowMs) return false;
  if (rule.ends_at && new Date(rule.ends_at).getTime() < nowMs) return false;
  return true;
}

/**
 * Evaluates the single best active Day Deal for a product (mirrors SQL active_deal()).
 * Precedence: product -> category -> brand -> all; largest Rs saving wins.
 */
export function getActiveDealForProduct(
  product: Product,
  rules: PriceRule[],
  now = new Date()
): ActiveDealMatch | null {
  const prodBrand = product.brand_id || "la_isla_bonita";

  const matching = rules.filter((r) => {
    if (!isRuleActiveNow(r, now)) return false;
    if (r.scope === "product") return r.product_id === product.id;
    if (r.scope === "category") return r.category === product.category;
    if (r.scope === "brand") return r.brand_id === prodBrand;
    return r.scope === "all";
  });

  if (matching.length === 0) return null;

  const savingOf = (r: PriceRule) =>
    r.discount_type === "percent"
      ? round2((product.selling_price * Math.min(90, r.discount_value)) / 100)
      : Math.min(product.selling_price, round2(r.discount_value));

  matching.sort((a, b) => {
    const rankDiff = SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope];
    if (rankDiff !== 0) return rankDiff;
    return savingOf(b) - savingOf(a);
  });

  const best = matching[0];
  const savingPerUnit = savingOf(best);
  if (savingPerUnit <= 0) return null;

  const dealPrice = Math.max(0, round2(product.selling_price - savingPerUnit));
  const badgeText =
    best.discount_type === "percent"
      ? `-${best.discount_value}%`
      : `-₹${best.discount_value}`;

  return { rule: best, savingPerUnit, dealPrice, badgeText };
}

export async function listPriceRules(): Promise<PriceRule[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("price_rules")
    .select("*")
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as PriceRule[];
}

export async function createDealRule(input: {
  name: string;
  scope: DealScope;
  discount_type: DealDiscountType;
  discount_value: number;
  product_id?: string | null;
  category?: string | null;
  brand_id?: BrandId | null;
  ends_at?: string | null;
  allow_extra_discount?: boolean;
  note?: string | null;
}): Promise<void> {
  if (!isSupabaseConfigured()) {
    throw new Error("Day Deals require a live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("create_deal", {
    p_name: input.name,
    p_scope: input.scope,
    p_discount_type: input.discount_type,
    p_discount_value: input.discount_value,
    p_product_id: input.product_id ?? null,
    p_category: input.category ?? null,
    p_brand_id: input.brand_id ?? null,
    p_ends_at: input.ends_at ?? null,
    p_allow_extra_discount: input.allow_extra_discount ?? true,
    p_note: input.note ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function stopDealRule(ruleId: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("stop_deal", { p_rule_id: ruleId });
  if (error) throw new Error(error.message);
}
