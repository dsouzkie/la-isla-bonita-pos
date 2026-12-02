import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";

function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function verifySession(req: Request): Promise<{ ok: boolean; userId?: string }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) {
    // Only allow unauthenticated in local dev demo mode
    return { ok: process.env.NODE_ENV !== "production" };
  }

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return { ok: false };

  const supabase = createClient(url, anon);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return { ok: false };
  return { ok: true, userId: data.user.id };
}

interface SendInvoiceBody {
  invoiceId?: string;
  to: string;
  invoiceNumber: string;
  customerName: string;
  finalTotal: number;
  stallName?: string;
  hasLib?: boolean;
  hasMrc?: boolean;
  footer?: string;
  pdfBase64: string;
}

const SECONDARY_BRAND_SCALE = 0.6;

export async function POST(req: Request) {
  try {
    // B-23: Require valid authenticated Supabase session
    const session = await verifySession(req);
    if (!session.ok) {
      return NextResponse.json(
        { sent: false, error: "Unauthorized. Valid session required." },
        { status: 401 }
      );
    }

    const body = (await req.json()) as SendInvoiceBody;

    if (!body.to || !body.invoiceNumber || !body.pdfBase64) {
      return NextResponse.json(
        { sent: false, error: "Missing recipient email, invoice number, or PDF." },
        { status: 400 }
      );
    }

    let finalTotal = Number(body.finalTotal);
    let invoiceNumber = body.invoiceNumber;
    let customerName = body.customerName || "Customer";
    let recipientEmail = body.to;

    // B-23: If service-role key & invoiceId are available, load authoritative invoice from DB
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (url && serviceKey && body.invoiceId) {
      const adminClient = createClient(url, serviceKey);
      const { data: dbInv } = await adminClient
        .from("invoices")
        .select("invoice_number, customer_name, customer_email, final_total")
        .eq("id", body.invoiceId)
        .maybeSingle();
      if (dbInv) {
        invoiceNumber = dbInv.invoice_number;
        customerName = dbInv.customer_name || "Customer";
        finalTotal = Number(dbInv.final_total);
        if (dbInv.customer_email) recipientEmail = dbInv.customer_email;
      }
    }

    const hasMrc = Boolean(body.hasMrc);
    // La Isla Bonita is always primary; whenever Marcelino's is present (even Marcelino's-only), show both
    const showDual = hasMrc;

    const primaryName = "La Isla Bonita";
    const primaryScript = "Cakes & Gifts";
    const primaryColor = "#17594A";
    const fromBrandName = showDual
      ? "La Isla Bonita & Marcelino's"
      : primaryName;
    const defaultFooter = showDual
      ? "Thank you for visiting La Isla Bonita & Marcelino's!"
      : "Thank you for visiting La Isla Bonita!";

    const safeInvNo = escapeHtml(invoiceNumber);
    const safeCustomer = escapeHtml(customerName);
    const safeFooter = escapeHtml(body.footer || defaultFooter);
    const primaryPx = 22;
    const secondaryPx = Math.round(primaryPx * SECONDARY_BRAND_SCALE);

    const headerHtml = showDual
      ? `<h2 style="color: #17594A; font-size: ${primaryPx}px; margin: 0 0 2px 0;">La Isla Bonita</h2>
         <div style="font-family: sans-serif; font-size: 12px; font-style: italic; color: #C85549; margin-bottom: 6px;">Cakes &amp; Gifts</div>
         <div style="color: #5C261F; font-size: ${secondaryPx}px; font-weight: bold; margin: 0 0 2px 0;">Marcelino&#39;s</div>
         <div style="font-family: sans-serif; font-size: 10px; font-style: italic; color: #7D463E; margin-bottom: 12px;">Artisan Cakes &amp; Bakes</div>`
      : `<h2 style="color: ${primaryColor}; font-size: ${primaryPx}px; margin: 0 0 2px 0;">${escapeHtml(primaryName)}</h2>
         <div style="font-family: sans-serif; font-size: 12px; font-style: italic; color: #C85549; margin-bottom: 12px;">${escapeHtml(primaryScript)}</div>`;

    const subject = `Your ${fromBrandName} Invoice ${invoiceNumber}`;
    const html = `
      <div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #FDF9F3; border: 1px solid #E5D6C1; border-radius: 12px; color: #1E2421;">
        ${headerHtml}
        <p style="font-family: sans-serif; font-size: 14px;">Hi ${safeCustomer},</p>
        <p style="font-family: sans-serif; font-size: 14px;">
          Thank you for shopping with us! Please find your invoice
          <strong>${safeInvNo}</strong> for
          <strong>₹${finalTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</strong>
          attached as a PDF.
        </p>
        <p style="font-family: sans-serif; font-size: 13px; color: ${primaryColor}; margin-top: 20px;">
          ${safeFooter}
        </p>
      </div>
    `;

    // Option 1: Google Apps Script Web App
    const appsScriptUrl = process.env.GOOGLE_APPS_SCRIPT_URL;
    if (appsScriptUrl) {
      const gasRes = await fetch(appsScriptUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "follow",
        body: JSON.stringify({
          secret: process.env.GOOGLE_APPS_SCRIPT_SECRET || "",
          to: recipientEmail,
          fromName: fromBrandName,
          subject,
          html,
          attachmentName: `${invoiceNumber}.pdf`,
          pdfBase64: body.pdfBase64,
        }),
      });

      const text = await gasRes.text();
      try {
        const parsed = JSON.parse(text) as { sent?: boolean; error?: string };
        if (parsed.sent) {
          return NextResponse.json({ sent: true, provider: "apps_script" });
        }
        return NextResponse.json({
          sent: false,
          queued: true,
          error: parsed.error || "Apps Script returned an error.",
        });
      } catch {
        return NextResponse.json({
          sent: false,
          queued: true,
          error: "Apps Script did not return JSON.",
        });
      }
    }

    // Option 2: Resend API
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        {
          sent: false,
          queued: true,
          error:
            "Set GOOGLE_APPS_SCRIPT_URL or RESEND_API_KEY in .env.local to send emails.",
        },
        { status: 200 }
      );
    }

    const resend = new Resend(apiKey);
    const fromEmail =
      process.env.RESEND_FROM_EMAIL || "La Isla Bonita <onboarding@resend.dev>";

    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: [recipientEmail],
      subject,
      html,
      attachments: [
        {
          filename: `${invoiceNumber}.pdf`,
          content: Buffer.from(body.pdfBase64, "base64"),
        },
      ],
    });

    if (error) {
      return NextResponse.json(
        { sent: false, queued: true, error: error.message },
        { status: 200 }
      );
    }

    return NextResponse.json({ sent: true, id: data?.id, provider: "resend" });
  } catch (err) {
    return NextResponse.json(
      {
        sent: false,
        queued: true,
        error: err instanceof Error ? err.message : "Failed to send email.",
      },
      { status: 200 }
    );
  }
}
