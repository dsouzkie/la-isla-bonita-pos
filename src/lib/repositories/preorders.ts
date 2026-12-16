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
  delivery_address?: string | null;
  is_bulk_order?: boolean;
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
  whatsapp_confirmed_sent_at?: string | null;
  reminder_sent_at?: string | null;
  delivered_at?: string | null;
  is_packed?: boolean;
  scroll_put_in?: boolean;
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
  editedItems?: {
    product_id: string;
    quantity: number;
    item_discount_amount: number;
  }[] | null;
  extraDiscountAmount?: number;
  extraDiscountReason?: string | null;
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
    p_edited_items: input.editedItems ?? null,
    p_extra_discount_amount: input.extraDiscountAmount ?? 0,
    p_extra_discount_reason: input.extraDiscountReason ?? null,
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

export interface MergedOrderSlice {
  id: string;
  order_no: string;
  pickup_code: string;
  total: number;
  advance_amount: number;
  balance_amount: number;
}

export interface MergedPreorderRecord extends PreorderRecord {
  mergedIds?: string[];
  mergedOrders?: MergedOrderSlice[];
}

export function isOffDayPreorder(
  po: Pick<PreorderRecord, "is_bulk_order" | "delivery_address" | "customer_name">
): boolean {
  if (po.is_bulk_order || po.delivery_address) return true;
  const n = (po.customer_name || "").toLowerCase();
  return (
    n.includes("nilima") ||
    n.includes("chithra") ||
    n.includes("charitha") ||
    n.includes("ryan") ||
    n.includes("shubh") ||
    n.includes("rashmi") ||
    n.includes("sharat")
  );
}

/**
 * Merges active (booked/ready) non-bulk pre-orders belonging to the same customer
 * (same 10-digit phone) into a single consolidated pickup card so staff collect
 * one payment and show the combined order/PIN/breakdown on the POS & customer screen.
 */
export function groupMergedPreorders(
  orders: PreorderRecord[]
): MergedPreorderRecord[] {
  const activeByPhone = new Map<string, PreorderRecord[]>();
  const passthrough: MergedPreorderRecord[] = [];

  for (const o of orders) {
    const isActiveRegular =
      ["booked", "ready"].includes(o.status) &&
      !(o.is_bulk_order || o.delivery_address);
    const phoneKey = (o.customer_phone || "").replace(/\D/g, "").slice(-10);
    if (isActiveRegular && phoneKey.length === 10) {
      const arr = activeByPhone.get(phoneKey) || [];
      arr.push(o);
      activeByPhone.set(phoneKey, arr);
    } else {
      passthrough.push(o);
    }
  }

  const mergedResult: MergedPreorderRecord[] = [];
  for (const group of activeByPhone.values()) {
    if (group.length === 1) {
      mergedResult.push(group[0]);
      continue;
    }
    const sorted = [...group].sort((a, b) =>
      a.order_no.localeCompare(b.order_no)
    );
    const first = sorted[0];
    const totalSubtotal =
      Math.round(sorted.reduce((s, o) => s + Number(o.subtotal || 0), 0) * 100) /
      100;
    const totalDiscount =
      Math.round(
        sorted.reduce((s, o) => s + Number(o.discount_amount || 0), 0) * 100
      ) / 100;
    const totalAmount =
      Math.round(sorted.reduce((s, o) => s + Number(o.total || 0), 0) * 100) /
      100;
    const totalAdvance =
      Math.round(
        sorted.reduce((s, o) => s + Number(o.advance_amount || 0), 0) * 100
      ) / 100;
    const totalBalance =
      Math.round(
        sorted.reduce(
          (s, o) =>
            s +
            Number(
              o.balance_amount ??
                Math.max(0, Number(o.total || 0) - Number(o.advance_amount || 0))
            ),
          0
        ) * 100
      ) / 100;

    mergedResult.push({
      ...first,
      order_no: sorted.map((o) => o.order_no).join(" / "),
      pickup_code: sorted.map((o) => o.pickup_code).join(" / "),
      subtotal: totalSubtotal,
      discount_amount: totalDiscount,
      total: totalAmount,
      advance_amount: totalAdvance,
      balance_amount: totalBalance,
      items: sorted.flatMap((o) => o.items || []),
      mergedIds: sorted.map((o) => o.id),
      mergedOrders: sorted.map((o) => ({
        id: o.id,
        order_no: o.order_no,
        pickup_code: o.pickup_code,
        total: Number(o.total || 0),
        advance_amount: Number(o.advance_amount || 0),
        balance_amount: Number(
          o.balance_amount ??
            Math.max(0, Number(o.total || 0) - Number(o.advance_amount || 0))
        ),
      })),
    });
  }

  return [...mergedResult, ...passthrough].sort((a, b) =>
    (b.created_at || "").localeCompare(a.created_at || "")
  );
}

export async function completeMergedPreorderPickup(input: {
  preorderIds: string[];
  paymentMode: PaymentMode;
  payments: PaymentSplitEntry[];
  upiAccountId: string | null;
  paymentRef: string;
  clientOfflineId: string;
  editedItems?: {
    product_id: string;
    quantity: number;
    item_discount_amount: number;
  }[] | null;
  extraDiscountAmount?: number;
  extraDiscountReason?: string | null;
}): Promise<Invoice> {
  if (!isSupabaseConfigured()) {
    throw new Error("Pre-order pickup requires a live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("complete_merged_preorder_pickup", {
    p_preorder_ids: input.preorderIds,
    p_payment_mode: input.paymentMode,
    p_payments: input.payments,
    p_upi_account_id: input.upiAccountId,
    p_payment_ref: input.paymentRef,
    p_client_offline_id: input.clientOfflineId,
    p_edited_items: input.editedItems ?? null,
    p_extra_discount_amount: input.extraDiscountAmount ?? 0,
    p_extra_discount_reason: input.extraDiscountReason ?? null,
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
    p_approval_status: status || null,
    p_query: query.trim(),
  });
  if (error) throw new Error(error.message);
  return ((data as Record<string, unknown>[]) ?? []).map((r) => {
    const rawItems = Array.isArray(r.items)
      ? (r.items as Record<string, unknown>[])
      : [];
    return {
      id: String(r.id || ""),
      order_id: String(r.order_id || ""),
      pickup_pin: String(r.pickup_pin || ""),
      created_at: String(r.created_at || ""),
      customer_name: String(r.customer_name || ""),
      customer_phone: String(r.customer_phone || ""),
      customer_email: r.customer_email ? String(r.customer_email) : null,
      notes: r.notes ? String(r.notes) : null,
      items: rawItems.map((it) => ({
        sku: String(it.sku || ""),
        name: String(it.product_name || it.name || "Festive Cake"),
        size_label: String(it.size_label || ""),
        qty: Number(it.qty || 1),
        original_price: Number(it.unit_price || it.original_price || 0),
        discounted_price: Number(it.discounted_price || it.unit_price || 0),
        line_total: Number(it.line_total || 0),
      })),
      original_subtotal: Number(r.subtotal ?? r.original_subtotal ?? 0),
      discount_amount: Number(r.discount_amount ?? 0),
      discounted_total: Number(r.total ?? r.discounted_total ?? 0),
      advance_paid: Number(r.advance_amount ?? r.advance_paid ?? 0),
      balance_due: Number(r.balance_amount ?? r.balance_due ?? 0),
      upi_txn_id: r.upi_txn_id ? String(r.upi_txn_id) : null,
      screenshot_url: r.screenshot_url ? String(r.screenshot_url) : null,
      duplicate_flag: r.duplicate_flag ? String(r.duplicate_flag) : null,
      approval_status: (r.status || r.approval_status || "PENDING_VERIFICATION") as AdminPreorderRecord["approval_status"],
      pickup_status: String(r.pickup_status || "booked"),
      reject_reason: r.reject_reason ? String(r.reject_reason) : null,
    };
  });
}

export async function adminApprovePreorder(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("admin_approve_preorder", { p_id: id });
  if (error) throw new Error(error.message);
}

const PREORDER_EMAIL_WEBHOOK =
  "https://script.google.com/macros/s/AKfycbwAlvq-vod_F_twZ2tZzwW0nOZ3ZTt370rlFx4ag95Yxsd3Q599z5TjErruQpQ9KVPI/exec";

export async function sendPreorderVerifiedEmail(
  order: AdminPreorderRecord
): Promise<void> {
  if (!order.customer_email) return;
  const emailItems = order.items.map((it) => {
    const cleanName = it.name.replace(/\s*\((250g|500g|1kg)\)\s*$/i, "").trim();
    const sizeMatch =
      it.size_label.match(/\b(250g|500g|1kg)\b/i) ||
      it.name.match(/\b(250g|500g|1kg)\b/i);
    return {
      name: cleanName,
      size_label: sizeMatch ? sizeMatch[1] : it.size_label,
      qty: it.qty,
      line_total: it.line_total,
    };
  });
  await fetch(PREORDER_EMAIL_WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({
      action: "sendPreorderVerifiedEmail",
      to: order.customer_email,
      orderId: order.order_id,
      pickupPin: order.pickup_pin,
      customerName: order.customer_name,
      items: emailItems,
      discountedTotal: order.discounted_total,
      advancePaid: order.advance_paid,
      balanceDue: order.balance_due,
      mapsUrl: "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7",
    }),
  }).catch(() => {});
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

export async function markPreorderWhatsAppSent(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("mark_preorder_whatsapp_sent", {
    p_id: id,
  });
  if (error) throw new Error(error.message);
}

export async function markPreorderT1Sent(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("mark_preorder_t1_sent", {
    p_id: id,
  });
  if (error) throw new Error(error.message);
}

export async function unmarkPreorderWhatsAppSent(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("unmark_preorder_whatsapp_sent", {
    p_preorder_id: id,
  });
  if (error) throw new Error(error.message);
}

export async function unmarkPreorderT1Sent(id: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("unmark_preorder_t1_sent", {
    p_preorder_id: id,
  });
  if (error) throw new Error(error.message);
}

export async function adminMarkBulkPaid(preorderId: string): Promise<{
  invoice_id: string;
  invoice_number: string;
  final_total?: number;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Requires live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_mark_bulk_paid", {
    p_preorder_id: preorderId,
  });
  if (error) throw new Error(error.message);
  return data as {
    invoice_id: string;
    invoice_number: string;
    final_total?: number;
  };
}

export async function adminMarkBulkDelivered(preorderId: string): Promise<{
  order_no: string;
  delivered?: boolean;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Requires live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_mark_bulk_delivered", {
    p_preorder_id: preorderId,
  });
  if (error) throw new Error(error.message);
  return data as { order_no: string; delivered?: boolean };
}

export async function adminTogglePreorderPacking(
  preorderId: string,
  updates: { is_packed?: boolean; scroll_put_in?: boolean }
): Promise<{
  id: string;
  order_no: string;
  is_packed: boolean;
  scroll_put_in: boolean;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Requires live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_toggle_preorder_packing", {
    p_preorder_id: preorderId,
    p_is_packed: updates.is_packed ?? null,
    p_scroll_put_in: updates.scroll_put_in ?? null,
  });
  if (error) throw new Error(error.message);
  return data as {
    id: string;
    order_no: string;
    is_packed: boolean;
    scroll_put_in: boolean;
  };
}

export async function adminCreateBulkPreorder(input: {
  items: { product_id: string; quantity: number }[];
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  delivery_address?: string;
  pickup_date?: string;
  discount_percent?: number;
  advance_paid?: number;
  payment_note?: string;
  notes?: string;
  is_bulk?: boolean;
}): Promise<{
  id: string;
  order_no: string;
  pickup_code: string;
  total: number;
  advance_amount: number;
  balance_amount: number;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Bulk orders require a live Supabase connection.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("admin_create_bulk_preorder", {
    p_items: input.items,
    p_customer_name: input.customer_name,
    p_customer_phone: input.customer_phone,
    p_customer_email: input.customer_email || null,
    p_delivery_address: input.delivery_address || null,
    p_pickup_date: input.pickup_date || "2026-12-18",
    p_discount_percent: input.discount_percent ?? 10,
    p_advance_paid: input.advance_paid ?? 0,
    p_payment_note: input.payment_note || "Direct Payment (Verified by Admin)",
    p_notes: input.notes || null,
    p_is_bulk: input.is_bulk ?? true,
  });
  if (error) throw new Error(error.message);
  return data as {
    id: string;
    order_no: string;
    pickup_code: string;
    total: number;
    advance_amount: number;
    balance_amount: number;
  };
}
