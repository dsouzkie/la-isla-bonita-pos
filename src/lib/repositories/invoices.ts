import {
  getSupabaseAccessToken,
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import {
  BRAND_META,
  DUAL_BRAND_FOOTER,
  generateInvoicePdfBase64,
  getInvoiceBrands,
} from "@/lib/invoice-pdf";
import type {
  Invoice,
  Product,
  StallSettings,
  StockMovement,
} from "@/types/database";

const DEMO_INVOICES_KEY = "marcelinos_demo_invoices_v1";
const DEMO_PRODUCTS_KEY = "marcelinos_demo_products_v1";
const DEMO_MOVEMENTS_KEY = "marcelinos_demo_stock_movements_v1";
const DEMO_EMAIL_QUEUE_KEY = "marcelinos_demo_email_queue_v1";

export interface EmailQueueRecord {
  id: string;
  invoice_id: string | null;
  email_type: "invoice" | "eod_report";
  recipient_email: string;
  subject: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
}

export async function listInvoices(): Promise<Invoice[]> {
  if (!isSupabaseConfigured()) {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(DEMO_INVOICES_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as Invoice[];
    } catch {
      return [];
    }
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("invoices")
    .select("*, items:invoice_items(*)")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) throw new Error(error.message);
  return (data ?? []) as Invoice[];
}

export async function getInvoiceById(id: string): Promise<Invoice | null> {
  if (!isSupabaseConfigured()) {
    const all = await listInvoices();
    return all.find((i) => i.id === id) ?? null;
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("invoices")
    .select("*, items:invoice_items(*)")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return data as Invoice;
}

export async function listEmailQueue(): Promise<EmailQueueRecord[]> {
  if (!isSupabaseConfigured()) {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(DEMO_EMAIL_QUEUE_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as EmailQueueRecord[];
    } catch {
      return [];
    }
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("email_queue")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) throw new Error(error.message);
  return (data ?? []) as EmailQueueRecord[];
}

async function upsertEmailQueueRecord(record: {
  invoice_id: string;
  recipient_email: string;
  subject: string;
  status: "sent" | "failed";
  last_error: string | null;
}): Promise<EmailQueueRecord> {
  const now = new Date().toISOString();

  if (!isSupabaseConfigured()) {
    const existing = await listEmailQueue();
    const prev = existing.find((e) => e.invoice_id === record.invoice_id);
    const updated: EmailQueueRecord = prev
      ? {
          ...prev,
          recipient_email: record.recipient_email,
          status: record.status,
          attempts: prev.attempts + 1,
          last_error: record.last_error,
          sent_at: record.status === "sent" ? now : prev.sent_at,
        }
      : {
          id: `eq-${crypto.randomUUID()}`,
          invoice_id: record.invoice_id,
          email_type: "invoice",
          recipient_email: record.recipient_email,
          subject: record.subject,
          status: record.status,
          attempts: 1,
          last_error: record.last_error,
          sent_at: record.status === "sent" ? now : null,
          created_at: now,
        };

    const next = prev
      ? existing.map((e) => (e.id === prev.id ? updated : e))
      : [updated, ...existing];
    window.localStorage.setItem(DEMO_EMAIL_QUEUE_KEY, JSON.stringify(next));
    return updated;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data: existing } = await supabase
    .from("email_queue")
    .select("*")
    .eq("invoice_id", record.invoice_id)
    .maybeSingle();

  if (existing) {
    const { data, error } = await supabase
      .from("email_queue")
      .update({
        status: record.status,
        attempts: (existing.attempts || 0) + 1,
        last_error: record.last_error,
        sent_at: record.status === "sent" ? now : existing.sent_at,
      })
      .eq("id", existing.id)
      .select()
      .single();
    if (error) throw new Error(error.message);
    return data as EmailQueueRecord;
  }

  const { data, error } = await supabase
    .from("email_queue")
    .insert({
      invoice_id: record.invoice_id,
      email_type: "invoice",
      recipient_email: record.recipient_email,
      subject: record.subject,
      status: record.status,
      attempts: 1,
      last_error: record.last_error,
      sent_at: record.status === "sent" ? now : null,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as EmailQueueRecord;
}

/**
 * Generates the Invoice PDF, sends it via /api/invoices/send-email,
 * and records the result in email_queue (for retry/Resend if failed).
 */
export async function sendAndTrackInvoiceEmail(
  invoice: Invoice,
  settings: StallSettings
): Promise<{ sent: boolean; error?: string }> {
  if (!invoice.customer_email) {
    return { sent: false, error: "No customer email on this invoice." };
  }

  const { hasLib, hasMrc } = getInvoiceBrands(invoice);
  const showDual = hasMrc;
  const brandTitle = showDual
    ? `${BRAND_META.la_isla_bonita.name} & ${BRAND_META.marcelinos.name}`
    : BRAND_META.la_isla_bonita.name;
  const brandFooter = showDual
    ? DUAL_BRAND_FOOTER
    : BRAND_META.la_isla_bonita.footerLine;
  const subject = `Your ${brandTitle} Invoice ${invoice.invoice_number}`;

  try {
    const pdfBase64 = await generateInvoicePdfBase64(invoice, settings);
    const token = await getSupabaseAccessToken();
    const res = await fetch("/api/invoices/send-email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        invoiceId: invoice.id,
        to: invoice.customer_email,
        invoiceNumber: invoice.invoice_number,
        customerName: invoice.customer_name || "Customer",
        finalTotal: invoice.final_total,
        stallName: brandTitle,
        hasLib,
        hasMrc,
        footer: brandFooter,
        pdfBase64,
      }),
    });

    const data = (await res.json()) as { sent?: boolean; error?: string };
    const sent = Boolean(data.sent);

    await upsertEmailQueueRecord({
      invoice_id: invoice.id,
      recipient_email: invoice.customer_email,
      subject,
      status: sent ? "sent" : "failed",
      last_error: sent ? null : data.error || "Email delivery failed.",
    });

    return { sent, error: data.error };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Network error while sending email.";
    await upsertEmailQueueRecord({
      invoice_id: invoice.id,
      recipient_email: invoice.customer_email,
      subject,
      status: "failed",
      last_error: message,
    });
    return { sent: false, error: message };
  }
}

/**
 * VOID or REFUND an invoice (Admin only).
 * Invoices are NEVER deleted. Restores stock atomically and logs void_restore.
 */
export async function voidOrRefundInvoice(input: {
  invoiceId: string;
  status: "voided" | "refunded";
  reason: string;
  approvalId?: string;
  performedBy?: string | null;
}): Promise<void> {
  if (!input.reason.trim()) {
    throw new Error("A reason is required to void or refund an invoice.");
  }

  if (!isSupabaseConfigured()) {
    const invoices = await listInvoices();
    const target = invoices.find((i) => i.id === input.invoiceId);
    if (!target) throw new Error("Invoice not found.");
    if (target.payment_status !== "paid") {
      throw new Error(`Invoice is already ${target.payment_status}.`);
    }

    const now = new Date().toISOString();

    // Restore stock for non-quick-pay items
    if (!target.is_quick_pay && target.items && target.items.length > 0) {
      const rawProducts = window.localStorage.getItem(DEMO_PRODUCTS_KEY);
      if (rawProducts) {
        const products = JSON.parse(rawProducts) as Product[];
        const newMovements: StockMovement[] = [];

        for (const item of target.items) {
          const prod = products.find((p) => p.id === item.product_id);
          if (prod) {
            const before = prod.stock_qty;
            const after = before + item.quantity;
            prod.stock_qty = after;
            prod.updated_at = now;

            newMovements.push({
              id: `mov-${crypto.randomUUID()}`,
              product_id: prod.id,
              movement_type: "void_restore",
              quantity_change: item.quantity,
              quantity_before: before,
              quantity_after: after,
              reason: `${input.status.toUpperCase()} ${target.invoice_number}: ${input.reason.trim()}`,
              reference_id: target.id,
              performed_by: input.performedBy ?? null,
              created_at: now,
            });
          }
        }

        window.localStorage.setItem(DEMO_PRODUCTS_KEY, JSON.stringify(products));
        const prevMovements = JSON.parse(
          window.localStorage.getItem(DEMO_MOVEMENTS_KEY) || "[]"
        ) as StockMovement[];
        window.localStorage.setItem(
          DEMO_MOVEMENTS_KEY,
          JSON.stringify([...newMovements, ...prevMovements])
        );
      }
    }

    const updatedInvoices = invoices.map((inv) =>
      inv.id === target.id
        ? { ...inv, payment_status: input.status, notes: `${inv.notes ? `${inv.notes} · ` : ""}${input.status.toUpperCase()}: ${input.reason.trim()}` }
        : inv
    );
    window.localStorage.setItem(
      DEMO_INVOICES_KEY,
      JSON.stringify(updatedInvoices)
    );
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("void_invoice", {
    p_invoice_id: input.invoiceId,
    p_status: input.status,
    p_reason: input.reason.trim(),
    p_approval_id: input.approvalId ?? null,
  });
  if (error) throw new Error(error.message);
}
