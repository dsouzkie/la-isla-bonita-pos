import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { incrementDemoCouponUsage } from "@/lib/repositories/coupons";
import {
  enqueueOfflineSale,
  listQueuedOfflineSales,
  removeQueuedOfflineSale,
  updateQueuedOfflineSale,
} from "@/lib/offline-queue";
import { round2 } from "@/lib/totals";
import type {
  CompleteSaleInput,
  CompleteSaleResult,
  Invoice,
  InvoiceItem,
  PaymentMode,
  Product,
  StockMovement,
} from "@/types/database";

const DEMO_PRODUCTS_KEY = "marcelinos_demo_products_v1";
const DEMO_INVOICES_KEY = "marcelinos_demo_invoices_v1";
const DEMO_MOVEMENTS_KEY = "marcelinos_demo_stock_movements_v1";
const DEMO_SEQ_KEY = "marcelinos_demo_invoice_seq_v1";

function nextDemoInvoiceNumber(): string {
  const year = new Date().getFullYear();
  const current = parseInt(
    window.localStorage.getItem(DEMO_SEQ_KEY) || "0",
    10
  );
  const next = (Number.isNaN(current) ? 0 : current) + 1;
  window.localStorage.setItem(DEMO_SEQ_KEY, String(next));
  return `MRC-${year}-${String(next).padStart(4, "0")}`;
}

/** B-07: Reserve a DB-sequential payment reference (e.g. LIB-261127-0001) */
export async function reservePaymentRef(): Promise<string> {
  const fallback = `LIB-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${Math.floor(
    1000 + Math.random() * 9000
  )}`;

  if (!isSupabaseConfigured()) return fallback;
  if (typeof navigator !== "undefined" && !navigator.onLine) return fallback;

  try {
    const supabase = getSupabaseBrowserClient()!;
    const { data, error } = await supabase.rpc("reserve_payment_ref");
    if (error || !data) return fallback;
    return String(data);
  } catch {
    return fallback;
  }
}

function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("timeout") ||
    msg.includes("aborted")
  );
}

function buildOfflineReceipt(
  offlineId: string,
  createdAt: string,
  input: CompleteSaleInput,
  catalogProducts?: Product[]
): Invoice {
  const productMap = new Map((catalogProducts ?? []).map((p) => [p.id, p]));
  let subtotal = 0;
  const items: InvoiceItem[] = input.items.map((item) => {
    const prod = productMap.get(item.product_id);
    const unitPrice = prod?.selling_price ?? 0;
    const lineTotal = Math.max(
      0,
      round2(unitPrice * item.quantity - (item.item_discount_amount || 0))
    );
    subtotal = round2(subtotal + lineTotal);
    return {
      id: `off-item-${crypto.randomUUID()}`,
      invoice_id: offlineId,
      product_id: item.product_id,
      product_name: prod?.name || "Item",
      sku: prod?.sku || "",
      weight_size: prod?.weight_size || "",
      unit_price: unitPrice,
      cost_price: prod?.cost_price ?? null,
      quantity: item.quantity,
      item_discount_amount: item.item_discount_amount || 0,
      line_total: lineTotal,
    };
  });

  const discount = round2(input.discount_amount ?? 0);
  const finalTotal =
    input.expected_total !== undefined
      ? round2(input.expected_total)
      : Math.max(0, round2(subtotal - discount));

  return {
    id: offlineId,
    invoice_number: `OFFLINE-${offlineId.slice(-4).toUpperCase()}`,
    payment_ref: input.payment_ref ?? null,
    customer_id: input.customer_id ?? null,
    customer_name: input.is_walk_in
      ? "Walk-in Customer"
      : (input.customer_name ?? ""),
    customer_phone: input.is_walk_in ? "" : (input.customer_phone ?? ""),
    customer_email: input.is_walk_in ? "" : (input.customer_email ?? ""),
    is_walk_in: input.is_walk_in,
    is_quick_pay: false,
    subtotal: subtotal || round2(finalTotal + discount),
    discount_amount: discount,
    discount_reason: input.discount_reason ?? null,
    coupon_id: input.coupon_id ?? null,
    coupon_code: input.coupon_code ?? null,
    discount_approved_by: input.discount_approved_by ?? null,
    tax_amount: 0,
    tax_rate: 0,
    final_total: finalTotal,
    payment_mode: input.payment_mode,
    payment_status: "paid",
    notes: `${input.notes ? `${input.notes} · ` : ""}Saved offline — will sync automatically`,
    created_by: input.performed_by ?? null,
    created_at: createdAt,
    items,
  };
}

/**
 * Atomic checkout: ONLY called when staff confirms payment is received!
 * - B-03: Always sends client_offline_id (idempotent online & offline)
 * - B-04: 10s timeout + automatic offline queue on network errors
 * - B-01: Sends p_expected_total so server rejects on price/total mismatch
 */
export async function completeSale(
  input: CompleteSaleInput,
  catalogProducts?: Product[]
): Promise<CompleteSaleResult> {
  if (!input.items || input.items.length === 0) {
    throw new Error("Cart is empty.");
  }

  const idempotencyKey = input.client_offline_id || crypto.randomUUID();
  const payloadWithKey: CompleteSaleInput = {
    ...input,
    client_offline_id: idempotencyKey,
  };

  if (!isSupabaseConfigured()) {
    const rawProducts = window.localStorage.getItem(DEMO_PRODUCTS_KEY);
    if (!rawProducts) throw new Error("Product catalog not initialized.");

    const products = JSON.parse(rawProducts) as Product[];
    const productMap = new Map(products.map((p) => [p.id, p]));

    // Merge duplicate lines (B-09)
    const mergedMap = new Map<
      string,
      { product_id: string; quantity: number; item_discount_amount: number }
    >();
    for (const item of payloadWithKey.items) {
      const prev = mergedMap.get(item.product_id);
      if (prev) {
        prev.quantity += item.quantity;
        prev.item_discount_amount = round2(
          prev.item_discount_amount + (item.item_discount_amount || 0)
        );
      } else {
        mergedMap.set(item.product_id, { ...item });
      }
    }
    const mergedItems = Array.from(mergedMap.values());

    let subtotal = 0;
    for (const item of mergedItems) {
      const prod = productMap.get(item.product_id);
      if (!prod) throw new Error(`Product not found (${item.product_id}).`);
      if (!prod.is_active)
        throw new Error(`"${prod.name}" is archived and cannot be sold.`);
      if (prod.stock_qty < item.quantity) {
        throw new Error(
          `Insufficient stock for "${prod.name}" (available: ${prod.stock_qty}, requested: ${item.quantity}).`
        );
      }
      const lineTotal = Math.max(
        0,
        round2(prod.selling_price * item.quantity - (item.item_discount_amount || 0))
      );
      subtotal = round2(subtotal + lineTotal);
    }

    const discountAmount = Math.max(0, round2(payloadWithKey.discount_amount || 0));
    const finalTotal = Math.max(0, round2(subtotal - discountAmount));

    if (
      payloadWithKey.expected_total !== undefined &&
      Math.abs(round2(payloadWithKey.expected_total) - finalTotal) > 0.01
    ) {
      throw new Error(
        `TOTAL_MISMATCH: Prices changed (expected ₹${payloadWithKey.expected_total}, computed ₹${finalTotal}). Please review.`
      );
    }

    const now = new Date().toISOString();
    const invoiceId = `inv-${crypto.randomUUID()}`;
    const invoiceNumber = nextDemoInvoiceNumber();

    const invoiceItems: InvoiceItem[] = [];
    const newMovements: StockMovement[] = [];

    for (const item of mergedItems) {
      const prod = productMap.get(item.product_id)!;
      const before = prod.stock_qty;
      const after = before - item.quantity;
      prod.stock_qty = after;
      prod.updated_at = now;

      const lineTotal = Math.max(
        0,
        round2(prod.selling_price * item.quantity - (item.item_discount_amount || 0))
      );

      invoiceItems.push({
        id: `ii-${crypto.randomUUID()}`,
        invoice_id: invoiceId,
        product_id: prod.id,
        product_name: prod.name,
        sku: prod.sku,
        weight_size: prod.weight_size,
        unit_price: prod.selling_price,
        cost_price: prod.cost_price,
        quantity: item.quantity,
        item_discount_amount: item.item_discount_amount || 0,
        line_total: lineTotal,
      });

      newMovements.push({
        id: `mov-${crypto.randomUUID()}`,
        product_id: prod.id,
        movement_type: "sale",
        quantity_change: -item.quantity,
        quantity_before: before,
        quantity_after: after,
        reason: `Sale ${invoiceNumber}`,
        reference_id: invoiceId,
        performed_by: payloadWithKey.performed_by ?? null,
        created_at: now,
      });
    }

    const invoice: Invoice = {
      id: invoiceId,
      invoice_number: invoiceNumber,
      payment_ref: payloadWithKey.payment_ref ?? null,
      customer_id: payloadWithKey.customer_id ?? null,
      customer_name: payloadWithKey.is_walk_in
        ? "Walk-in Customer"
        : (payloadWithKey.customer_name ?? ""),
      customer_phone: payloadWithKey.is_walk_in
        ? ""
        : (payloadWithKey.customer_phone ?? ""),
      customer_email: payloadWithKey.is_walk_in
        ? ""
        : (payloadWithKey.customer_email ?? ""),
      is_walk_in: payloadWithKey.is_walk_in,
      is_quick_pay: false,
      subtotal,
      discount_amount: discountAmount,
      discount_reason: payloadWithKey.discount_reason ?? null,
      coupon_id: payloadWithKey.coupon_id ?? null,
      coupon_code: payloadWithKey.coupon_code ?? null,
      discount_approved_by: payloadWithKey.discount_approved_by ?? null,
      tax_amount: 0,
      tax_rate: 0,
      final_total: finalTotal,
      payment_mode: payloadWithKey.payment_mode,
      payment_status: "paid",
      notes: payloadWithKey.notes ?? null,
      created_by: payloadWithKey.performed_by ?? null,
      created_at: now,
      items: invoiceItems,
    };

    window.localStorage.setItem(DEMO_PRODUCTS_KEY, JSON.stringify(products));

    const prevInvoices = JSON.parse(
      window.localStorage.getItem(DEMO_INVOICES_KEY) || "[]"
    ) as Invoice[];
    window.localStorage.setItem(
      DEMO_INVOICES_KEY,
      JSON.stringify([invoice, ...prevInvoices])
    );

    const prevMovements = JSON.parse(
      window.localStorage.getItem(DEMO_MOVEMENTS_KEY) || "[]"
    ) as StockMovement[];
    window.localStorage.setItem(
      DEMO_MOVEMENTS_KEY,
      JSON.stringify([...newMovements, ...prevMovements])
    );

    if (payloadWithKey.coupon_id) {
      incrementDemoCouponUsage(payloadWithKey.coupon_id);
    }

    return { invoice };
  }

  // Live Supabase atomic Postgres RPC with offline fallback
  const supabase = getSupabaseBrowserClient()!;
  const isOffline = typeof navigator !== "undefined" && !navigator.onLine;

  if (isOffline) {
    const queued = await enqueueOfflineSale(payloadWithKey);
    window.dispatchEvent(new Event("marcelinos:offline-queue-changed"));
    return {
      invoice: buildOfflineReceipt(
        queued.id,
        queued.createdAt,
        payloadWithKey,
        catalogProducts
      ),
      offlineQueued: true,
    };
  }

  let rpcData: Record<string, unknown> | null = null;
  try {
    const rpcPromise = supabase.rpc("complete_sale", {
      p_items: payloadWithKey.items,
      p_payment_mode: payloadWithKey.payment_mode,
      p_customer_id: payloadWithKey.customer_id ?? null,
      p_customer_name: payloadWithKey.is_walk_in
        ? "Walk-in Customer"
        : (payloadWithKey.customer_name ?? ""),
      p_customer_phone: payloadWithKey.is_walk_in
        ? ""
        : (payloadWithKey.customer_phone ?? ""),
      p_customer_email: payloadWithKey.is_walk_in
        ? ""
        : (payloadWithKey.customer_email ?? ""),
      p_is_walk_in: payloadWithKey.is_walk_in,
      p_is_quick_pay: false,
      p_quick_pay_amount: 0,
      p_discount_amount: payloadWithKey.discount_amount ?? 0,
      p_discount_reason: payloadWithKey.discount_reason ?? null,
      p_coupon_id: payloadWithKey.coupon_id ?? null,
      p_coupon_code: payloadWithKey.coupon_code ?? null,
      p_discount_approved_by: payloadWithKey.discount_approved_by ?? null,
      p_notes: payloadWithKey.notes ?? null,
      p_client_offline_id: idempotencyKey,
      p_expected_total: payloadWithKey.expected_total ?? null,
      p_payment_ref: payloadWithKey.payment_ref ?? null,
      p_approval_id: payloadWithKey.approval_id ?? null,
      p_apply_customer_default: payloadWithKey.apply_customer_default ?? true,
      p_payments: payloadWithKey.payments ?? null,
      p_upi_account_id: payloadWithKey.upi_account_id ?? null,
    });

    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Request timeout")), 10000)
    );

    const { data, error } = await Promise.race([rpcPromise, timeoutPromise]);

    if (error) {
      // Postgres business error (e.g. out of stock, TOTAL_MISMATCH) — do NOT enqueue offline
      throw new Error(error.message);
    }
    rpcData = data as Record<string, unknown>;
  } catch (err) {
    if (isNetworkFailure(err)) {
      const queued = await enqueueOfflineSale(payloadWithKey);
      window.dispatchEvent(new Event("marcelinos:offline-queue-changed"));
      return {
        invoice: buildOfflineReceipt(
          queued.id,
          queued.createdAt,
          payloadWithKey,
          catalogProducts
        ),
        offlineQueued: true,
      };
    }
    throw err;
  }

  const invoiceId = String(rpcData?.invoice_id || "");
  const invoiceNumber = String(rpcData?.invoice_number || "");

  // B-03: If follow-up select fails, do NOT throw — build receipt from RPC result so cart still clears!
  try {
    const { data: fullInvoice, error: fetchErr } = await supabase
      .from("invoices")
      .select("*, items:invoice_items(*)")
      .eq("id", invoiceId)
      .single();

    if (!fetchErr && fullInvoice) {
      return { invoice: fullInvoice as Invoice };
    }
  } catch {
    // Fall through to synthesized receipt from committed RPC result
  }

  const fallbackInvoice = buildOfflineReceipt(
    invoiceId,
    new Date().toISOString(),
    payloadWithKey,
    catalogProducts
  );
  fallbackInvoice.invoice_number = invoiceNumber || fallbackInvoice.invoice_number;
  fallbackInvoice.final_total = Number(
    rpcData?.final_total ?? fallbackInvoice.final_total
  );
  fallbackInvoice.notes = payloadWithKey.notes ?? null;

  return { invoice: fallbackInvoice, receiptReloadFailed: true };
}

/** Syncs all IndexedDB-queued offline sales to Supabase idempotently */
export async function syncQueuedOfflineSales(): Promise<{
  synced: number;
  failed: number;
}> {
  if (!isSupabaseConfigured()) return { synced: 0, failed: 0 };
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { synced: 0, failed: 0 };
  }

  const supabase = getSupabaseBrowserClient()!;
  const queued = await listQueuedOfflineSales();
  let synced = 0;
  let failed = 0;

  for (const entry of queued) {
    const p = entry.payload;
    const { data: rpcData, error } = await supabase.rpc("complete_sale", {
      p_items: p.items,
      p_payment_mode: p.payment_mode,
      p_customer_id: p.customer_id ?? null,
      p_customer_name: p.is_walk_in
        ? "Walk-in Customer"
        : (p.customer_name ?? ""),
      p_customer_phone: p.is_walk_in ? "" : (p.customer_phone ?? ""),
      p_customer_email: p.is_walk_in ? "" : (p.customer_email ?? ""),
      p_is_walk_in: p.is_walk_in,
      p_is_quick_pay: false,
      p_quick_pay_amount: 0,
      p_discount_amount: p.discount_amount ?? 0,
      p_discount_reason: p.discount_reason ?? null,
      p_coupon_id: p.coupon_id ?? null,
      p_coupon_code: p.coupon_code ?? null,
      p_discount_approved_by: p.discount_approved_by ?? null,
      p_notes: p.notes ?? null,
      p_client_offline_id: p.client_offline_id || entry.id,
      p_expected_total: null, // allow offline sync even if price changed slightly
      p_payment_ref: p.payment_ref ?? null,
      p_approval_id: p.approval_id ?? null,
      p_apply_customer_default: p.apply_customer_default ?? true,
      p_payments: p.payments ?? null,
      p_upi_account_id: p.upi_account_id ?? null,
    });

    if (!error) {
      // Step 9 #3: Preserve original offline sale timestamp so event & day stats stay accurate
      const invId = (rpcData as { invoice_id?: string } | null)?.invoice_id;
      if (invId && entry.createdAt) {
        await supabase
          .rpc("set_invoice_occurred_at", {
            p_invoice_id: invId,
            p_occurred_at: entry.createdAt,
          })
          .then(() => {}, () => {});
        await supabase
          .from("invoices")
          .update({ source: "offline_sync" })
          .eq("id", invId)
          .then(() => {}, () => {});
      }
      await removeQueuedOfflineSale(entry.id);
      synced += 1;
    } else {
      await updateQueuedOfflineSale({
        ...entry,
        attempts: entry.attempts + 1,
        lastError: error.message,
      });
      failed += 1;
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("marcelinos:offline-queue-changed"));
  }
  return { synced, failed };
}

/**
 * Logs a Quick Pay sale (UPI or Cash only — no stock deduction).
 */
export async function completeQuickPaySale(input: {
  amount: number;
  payment_mode: Exclude<PaymentMode, "Split">;
  payment_ref?: string | null;
  upi_account_id?: string | null;
  quick_pay_brand_id?: "la_isla_bonita" | "marcelinos";
  notes?: string;
  performed_by?: string | null;
}): Promise<CompleteSaleResult> {
  const cleanAmount = round2(input.amount);
  if (cleanAmount <= 0) {
    throw new Error("Amount must be greater than ₹0.");
  }

  const idempotencyKey = crypto.randomUUID();

  if (!isSupabaseConfigured()) {
    const now = new Date().toISOString();
    const invoiceId = `inv-${crypto.randomUUID()}`;
    const invoiceNumber = nextDemoInvoiceNumber();
    const invoice: Invoice = {
      id: invoiceId,
      invoice_number: invoiceNumber,
      payment_ref: input.payment_ref ?? null,
      customer_id: null,
      customer_name: "Quick Pay Customer",
      customer_phone: "",
      customer_email: "",
      is_walk_in: true,
      is_quick_pay: true,
      subtotal: cleanAmount,
      discount_amount: 0,
      discount_reason: null,
      coupon_id: null,
      coupon_code: null,
      discount_approved_by: null,
      tax_amount: 0,
      tax_rate: 0,
      final_total: cleanAmount,
      payment_mode: input.payment_mode,
      payment_status: "paid",
      notes: input.notes?.trim() || "Quick Pay",
      created_by: input.performed_by ?? null,
      created_at: now,
      items: [],
    };

    const prevInvoices = JSON.parse(
      window.localStorage.getItem(DEMO_INVOICES_KEY) || "[]"
    ) as Invoice[];
    window.localStorage.setItem(
      DEMO_INVOICES_KEY,
      JSON.stringify([invoice, ...prevInvoices])
    );
    return { invoice };
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("complete_sale", {
    p_items: [],
    p_payment_mode: input.payment_mode,
    p_is_walk_in: true,
    p_is_quick_pay: true,
    p_quick_pay_amount: cleanAmount,
    p_notes: input.notes?.trim() || "Quick Pay",
    p_client_offline_id: idempotencyKey,
    p_expected_total: cleanAmount,
    p_payment_ref: input.payment_ref ?? null,
    p_upi_account_id: input.upi_account_id ?? null,
    p_quick_pay_brand_id: input.quick_pay_brand_id || "la_isla_bonita",
  });

  if (error) throw new Error(error.message);

  const rpcResult = data as { invoice_id: string; invoice_number: string };
  const { data: fullInvoice, error: fetchErr } = await supabase
    .from("invoices")
    .select("*, items:invoice_items(*)")
    .eq("id", rpcResult.invoice_id)
    .single();

  if (fetchErr || !fullInvoice) {
    return {
      invoice: {
        id: rpcResult.invoice_id,
        invoice_number: rpcResult.invoice_number,
        payment_ref: input.payment_ref ?? null,
        customer_id: null,
        customer_name: "Quick Pay Customer",
        customer_phone: "",
        customer_email: "",
        is_walk_in: true,
        is_quick_pay: true,
        subtotal: cleanAmount,
        discount_amount: 0,
        discount_reason: null,
        coupon_id: null,
        coupon_code: null,
        discount_approved_by: null,
        tax_amount: 0,
        tax_rate: 0,
        final_total: cleanAmount,
        payment_mode: input.payment_mode,
        payment_status: "paid",
        notes: input.notes?.trim() || "Quick Pay",
        created_by: input.performed_by ?? null,
        created_at: new Date().toISOString(),
        items: [],
      },
      receiptReloadFailed: true,
    };
  }
  return { invoice: fullInvoice as Invoice };
}
