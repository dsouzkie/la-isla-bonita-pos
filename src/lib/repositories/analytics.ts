import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { BrandId } from "@/types/database";

export type BrandPortalTab = BrandId | "combined";

export interface BrandStatsResult {
  brand: BrandPortalTab;
  gross_revenue: number;
  net_revenue: number;
  bill_count: number;
  units_sold: number;
  avg_bill: number;
  total_discounts: number;
  cogs: number;
  gross_profit: number;
  margin_percent: number | null;
  void_count: number;
  void_amount: number;
  upi_collected: number;
  cash_collected: number;
}

export interface BrandTopProduct {
  product_id: string;
  name: string;
  sku: string;
  brand_id: BrandId;
  units: number;
  revenue: number;
  profit: number;
}

export interface BrandHourlyPoint {
  hour: number;
  revenue: number;
  bills: number;
}

export interface BrandBillerRow {
  biller_name: string;
  bills: number;
  revenue: number;
  discounts: number;
}

export interface SettlementReportResult {
  by_brand: {
    brand_id: BrandId;
    brand_name: string;
    net_earned: number;
    cogs: number;
    gross_profit: number;
    bills: number;
  }[];
  by_upi_account: {
    account_label: string;
    vpa: string;
    total_collected: number;
    tx_count: number;
  }[];
  cash_collected: number;
  cross_sell_bills: number;
  total_bills: number;
}

export async function fetchBrandAnalytics(
  brand: BrandPortalTab,
  fromIso: string | null,
  toIso: string | null,
  eventId?: string | null
): Promise<{
  stats: BrandStatsResult;
  topProducts: BrandTopProduct[];
  hourly: BrandHourlyPoint[];
  billers: BrandBillerRow[];
}> {
  if (!isSupabaseConfigured()) {
    return {
      stats: {
        brand,
        gross_revenue: 0,
        net_revenue: 0,
        bill_count: 0,
        units_sold: 0,
        avg_bill: 0,
        total_discounts: 0,
        cogs: 0,
        gross_profit: 0,
        margin_percent: null,
        void_count: 0,
        void_amount: 0,
        upi_collected: 0,
        cash_collected: 0,
      },
      topProducts: [],
      hourly: [],
      billers: [],
    };
  }

  const supabase = getSupabaseBrowserClient()!;
  const params = {
    p_brand: brand,
    p_from: eventId ? null : fromIso,
    p_to: eventId ? null : toIso,
    p_event_id: eventId ?? null,
  };

  const [statsRes, topRes, hourRes, billerRes] = await Promise.all([
    supabase.rpc("brand_stats", params),
    supabase.rpc("brand_top_products", params),
    supabase.rpc("brand_hourly", params),
    supabase.rpc("brand_biller_stats", params),
  ]);

  if (statsRes.error) throw new Error(statsRes.error.message);

  return {
    stats: statsRes.data as BrandStatsResult,
    topProducts: (topRes.data as BrandTopProduct[]) ?? [],
    hourly: (hourRes.data as BrandHourlyPoint[]) ?? [],
    billers: (billerRes.data as BrandBillerRow[]) ?? [],
  };
}

export async function fetchSettlementReport(
  fromIso: string | null,
  toIso: string | null,
  eventId?: string | null
): Promise<SettlementReportResult | null> {
  if (!isSupabaseConfigured()) return null;
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("settlement_report", {
    p_from: eventId ? null : fromIso,
    p_to: eventId ? null : toIso,
    p_event_id: eventId ?? null,
  });
  if (error) return null;
  return data as SettlementReportResult;
}
