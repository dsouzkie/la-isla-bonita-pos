import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { Invoice, PaymentMode, PaymentSplitEntry } from "@/types/database";

export type PreorderStatus =
  | "booked"
  | "ready"
  | "picked_up"
  | "cancelled"
  | "no_show";

export interface PreorderItemRecord {
  id: string;
  preorder_id: string;
  product_id: string;
  product_name: string;
  weight_size: string | null;
  quantity: number;
  mrp: number;
  unit_price: number;
  line_total: number;
  item_note: string | null;
}

export interface PreorderRecord {
  id: string;
  order_no: string;
  pickup_code: string;
  public_token: string;
  source: "web" | "staff";
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  pickup_date: string;
  pickup_slot: string | null;
  message_on_cake: string | null;
  notes: string | null;
  status: PreorderStatus;
  approval_status?: "PENDING_VERIFICATION" | "APPROVED" | "REJECTED" | "COMPLETED";
  discount_percent: number;
  subtotal: number;
  discount_amount: number;
  total: number;
  advance_percent?: number;
  advance_amount?: number;
  balance_amount?: number;
  invoice_id: string | null;
  created_at: string;
  items: PreorderItemRecord[];
}

export async function findPreorders(query = ""): Promise<PreorderRecord[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("find_preorder", {
    p_query: query.trim(),
  });
  if (error) throw new Error(error.message);
  return ((data as PreorderRecord[]) ?? []).map((r) => ({
    ...r,
    items: Array.isArray(r.items) ? r.items : [],
  }));
}

export async function createStaffPreorder(input: {
  items: { product_id: string; quantity: number; item_note?: string }[];
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  pickup_date: string;
  pickup_slot?: string;
  message_on_cake?: string;
  notes?: string;
  override_discount_percent?: number | null;
}): Promise<{
  id: string;
  order_no: string;
  pickup_code: string;
  public_token: string;
  total: number;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Pre-orders require a live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("create_preorder", {
    p_items: input.items,
    p_customer_name: input.customer_name,
    p_customer_phone: input.customer_phone,
    p_customer_email: input.customer_email || null,
    p_pickup_date: input.pickup_date,
    p_pickup_slot: input.pickup_slot || null,
    p_message_on_cake: input.message_on_cake || null,
    p_notes: input.notes || null,
    p_source: "staff",
    p_override_discount_percent: input.override_discount_percent ?? null,
  });
  if (error) throw new Error(error.message);
  return data as {
    id: string;
    order_no: string;
    pickup_code: string;
    public_token: string;
    total: number;
  };
}

export async function updatePreorderStatus(
  preorderId: string,
  status: Exclude<PreorderStatus, "picked_up">,
  reason?: string
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("update_preorder_status", {
    p_preorder_id: preorderId,
    p_status: status,
    p_reason: reason ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function completePreorderPickup(input: {
  preorderId: string;
  paymentMode: PaymentMode;
  payments: PaymentSplitEntry[];
  upiAccountId: string | null;
  paymentRef: string;
  clientOfflineId: string;
}): Promise<Invoice> {
  if (!isSupabaseConfigured()) {
    throw new Error("Pre-order pickup requires a live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("complete_preorder_pickup", {
    p_preorder_id: input.preorderId,
    p_payment_mode: input.paymentMode,
    p_payments: input.payments,
    p_upi_account_id: input.upiAccountId,
    p_payment_ref: input.paymentRef,
    p_client_offline_id: input.clientOfflineId,
  });
  if (error) throw new Error(error.message);

  const res = data as { invoice_id: string };
  const { data: fullInv, error: invErr } = await supabase
    .from("invoices")
    .select("*, items:invoice_items(*)")
    .eq("id", res.invoice_id)
    .single();
  if (invErr || !fullInv) {
    throw new Error(invErr?.message || "Pickup paid, failed to reload invoice.");
  }
  return fullInv as Invoice;
}

export interface AdminPreorderRecord {
  id: string;
  order_id: string;
  pickup_pin: string;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  notes: string | null;
  items: {
    sku: string;
    name: string;
    size_label: string;
    qty: number;
    original_price: number;
    discounted_price: number;
    line_total: number;
  }[];
  original_subtotal: number;
  discount_amount: number;
  discounted_total: number;
  advance_paid: number;
  balance_due: number;
  upi_txn_id: string | null;
  screenshot_url: string | null;
  duplicate_flag: string | null;
  approval_status: "PENDING_VERIFICATION" | "APPROVED" | "REJECTED" | "COMPLETED";
  pickup_status: string;
  reject_reason: string | null;
}

export async function adminListPreorders(
  status = "PENDING_VERIFICATION",
  query = ""
): Promise<AdminPreorderRecord[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_list_jingle_rock_preorders", {
    p_status: status,
    p_query: query.trim(),
  });
  if (error) throw new Error(error.message);
  return ((data as AdminPreorderRecord[]) ?? []).map((r) => ({
    ...r,
    items: Array.isArray(r.items) ? r.items : [],
  }));
}

export async function adminApprovePreorder(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_approve_preorder", { p_id: id });
  if (error) throw new Error(error.message);
}

export async function adminRejectPreorder(
  id: string,
  reason: string
): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_reject_preorder", {
    p_id: id,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}
