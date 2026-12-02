import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type {
  BrandId,
  CompleteSaleInput,
  PaymentMode,
} from "@/types/database";

export interface PendingOrderItemSnapshot {
  product_id: string;
  name: string;
  weight_size?: string;
  sku: string;
  brand_id: BrandId;
  qty: number;
  unit_price: number;
  item_discount_amount: number;
  line_total: number;
}

export interface PendingOrderPayload {
  saleInput: CompleteSaleInput;
  displayItems: PendingOrderItemSnapshot[];
  subtotal: number;
  discountTotal: number;
  finalTotal: number;
  eventName?: string | null;
}

export interface PendingOrderRecord {
  id: string;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  status: "open" | "approved" | "rejected" | "completed";
  payload: PendingOrderPayload;
  approved_by: string | null;
  approved_at: string | null;
  invoice_id: string | null;
  reject_reason: string | null;
}

/**
 * Inserts or updates the current checkout's single open pending_orders row.
 * Silently returns null if offline so billing is never blocked.
 */
export async function upsertOpenPendingOrder(
  existingId: string | null,
  createdBy: string | null,
  createdByName: string,
  payload: PendingOrderPayload
): Promise<string | null> {
  if (!isSupabaseConfigured() || !createdBy) return existingId;
  try {
    const supabase = getSupabaseBrowserClient()!;
    const now = new Date().toISOString();

    if (existingId) {
      const { error } = await supabase
        .from("pending_orders")
        .update({
          payload,
          updated_at: now,
        })
        .eq("id", existingId)
        .eq("status", "open");
      if (!error) return existingId;
    }

    const { data, error } = await supabase
      .from("pending_orders")
      .insert({
        created_by: createdBy,
        created_by_name: createdByName || "Team Member",
        status: "open",
        payload,
        updated_at: now,
      })
      .select("id")
      .single();

    if (error || !data) return existingId;
    return data.id as string;
  } catch {
    return existingId;
  }
}

export async function markPendingOrderCompleted(
  pendingOrderId: string | null | undefined,
  invoiceId: string
): Promise<void> {
  if (!pendingOrderId || !isSupabaseConfigured()) return;
  try {
    const supabase = getSupabaseBrowserClient()!;
    await supabase
      .from("pending_orders")
      .update({
        status: "completed",
        invoice_id: invoiceId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", pendingOrderId)
      .eq("status", "open");
  } catch {
    // non-fatal
  }
}

export async function markPendingOrderCancelled(
  pendingOrderId: string | null | undefined
): Promise<void> {
  if (!pendingOrderId || !isSupabaseConfigured()) return;
  try {
    const supabase = getSupabaseBrowserClient()!;
    await supabase
      .from("pending_orders")
      .update({
        status: "rejected",
        reject_reason: "Cancelled by team member",
        updated_at: new Date().toISOString(),
      })
      .eq("id", pendingOrderId)
      .eq("status", "open");
  } catch {
    // non-fatal
  }
}

export async function listPendingOrders(): Promise<PendingOrderRecord[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("pending_orders")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []) as PendingOrderRecord[];
}

export async function countOpenPendingOrders(): Promise<number> {
  if (!isSupabaseConfigured()) return 0;
  const supabase = getSupabaseBrowserClient()!;
  const twoMinAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const { count, error } = await supabase
    .from("pending_orders")
    .select("id", { count: "exact", head: true })
    .eq("status", "open")
    .lte("updated_at", twoMinAgo);
  if (error) return 0;
  return count ?? 0;
}

export async function approvePendingOrder(
  id: string,
  overrides?: {
    customerEmail?: string;
    paymentMode?: PaymentMode;
    paymentRef?: string;
  }
): Promise<{ invoice_id: string; invoice_number: string }> {
  if (!isSupabaseConfigured()) {
    throw new Error("Pending order approval is not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_approve_pending_order", {
    p_id: id,
    p_customer_email: overrides?.customerEmail?.trim() || null,
    p_payment_mode: overrides?.paymentMode || null,
    p_payment_ref: overrides?.paymentRef?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return data as { invoice_id: string; invoice_number: string };
}

export async function rejectPendingOrder(
  id: string,
  reason?: string
): Promise<void> {
  if (!isSupabaseConfigured()) {
    throw new Error("Not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_reject_pending_order", {
    p_id: id,
    p_reason: reason?.trim() || "Rejected by admin",
  });
  if (error) throw new Error(error.message);
}
