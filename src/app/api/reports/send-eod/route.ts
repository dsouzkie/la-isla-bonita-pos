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

async function verifyAdminSession(req: Request): Promise<{ ok: boolean }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) {
    return { ok: process.env.NODE_ENV !== "production" };
  }

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return { ok: false };

  const supabase = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return { ok: false };

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", data.user.id)
    .maybeSingle();

  return { ok: Boolean(profile && profile.is_active && profile.role === "admin") };
}

interface EodReportBody {
  to?: string;
  stallName: string;
  dateLabel: string;
  revenue: number;
  billCount: number;
  itemsSold: number;
  discountsGiven: number;
  upiTotal: number;
  cashTotal: number;
  stockLeftUnits: number;
  restockItems: { name: string; sku: string; stock_qty: number }[];
}

export async function POST(req: Request) {
  try {
    // B-23: Require authenticated active Admin session
    const session = await verifyAdminSession(req);
    if (!session.ok) {
      return NextResponse.json(
        { sent: false, error: "Unauthorized. Admin session required." },
        { status: 401 }
      );
    }

    const body = (await req.json()) as EodReportBody;

    // B-23: Prefer authoritative settings.owner_email from DB when available
    let ownerEmail = body.to || "";
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (url && serviceKey) {
      const adminClient = createClient(url, serviceKey);
      const { data: dbSettings } = await adminClient
        .from("settings")
        .select("owner_email, stall_email")
        .eq("id", 1)
        .maybeSingle();
      if (dbSettings?.owner_email || dbSettings?.stall_email) {
        ownerEmail = dbSettings.owner_email || dbSettings.stall_email;
      }
    }

    if (!ownerEmail) {
      return NextResponse.json(
        { sent: false, error: "Owner email is not configured in Settings." },
        { status: 400 }
      );
    }

    const stallName = escapeHtml(body.stallName || "La Isla Bonita");
    const safeDate = escapeHtml(body.dateLabel || "");
    const subject = `${body.stallName || "La Isla Bonita"} End-of-Day Closing Report — ${body.dateLabel}`;
    const inr = (n: number) =>
      `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const restockHtml =
      !body.restockItems || body.restockItems.length === 0
        ? `<p style="color:#2D5A3D;">All products are above their low-stock threshold.</p>`
        : `<ul>${body.restockItems
            .map(
              (r) =>
                `<li><strong>${escapeHtml(r.name)}</strong> (${escapeHtml(r.sku)}) — <strong>${Number(r.stock_qty)} left</strong></li>`
            )
            .join("")}</ul>`;

    const html = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #FBF7F0; border: 1px solid #E5D6C1; border-radius: 12px; color: #2C1810;">
        <h2 style="font-family: Georgia, serif; color: #5C261F; margin: 0;">${stallName} — Closing Report</h2>
        <p style="color: #9E2A2B; margin: 4px 0 18px 0; font-size: 13px;">${safeDate}</p>

        <table style="width: 100%; border-collapse: collapse; background: #fff; border-radius: 8px;">
          <tr><td style="padding: 10px; border-bottom: 1px solid #eee;">Total Revenue</td><td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right; font-weight: bold; color: #9E2A2B;">${inr(body.revenue)}</td></tr>
          <tr><td style="padding: 10px; border-bottom: 1px solid #eee;">Bills / Items Sold</td><td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right; font-weight: bold;">${Number(body.billCount)} bills · ${Number(body.itemsSold)} items</td></tr>
          <tr><td style="padding: 10px; border-bottom: 1px solid #eee;">UPI / Cash Split</td><td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">UPI: ${inr(body.upiTotal)} · Cash: ${inr(body.cashTotal)}</td></tr>
          <tr><td style="padding: 10px; border-bottom: 1px solid #eee;">Total Discounts Given</td><td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">${inr(body.discountsGiven)}</td></tr>
          <tr><td style="padding: 10px;">Remaining Stock Units</td><td style="padding: 10px; text-align: right; font-weight: bold;">${Number(body.stockLeftUnits)} units</td></tr>
        </table>

        <h3 style="font-family: Georgia, serif; color: #5C261F; margin-top: 20px;">Items to Restock</h3>
        ${restockHtml}
      </div>
    `;

    const appsScriptUrl = process.env.GOOGLE_APPS_SCRIPT_URL;
    if (appsScriptUrl) {
      const gasRes = await fetch(appsScriptUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "follow",
        body: JSON.stringify({
          secret: process.env.GOOGLE_APPS_SCRIPT_SECRET || "",
          to: ownerEmail,
          fromName: body.stallName || "La Isla Bonita",
          subject,
          html,
        }),
      });
      const text = await gasRes.text();
      try {
        const parsed = JSON.parse(text) as { sent?: boolean; error?: string };
        return NextResponse.json({
          sent: Boolean(parsed.sent),
          error: parsed.error,
          provider: "apps_script",
        });
      } catch {
        return NextResponse.json({
          sent: false,
          error: "Apps Script did not return JSON.",
        });
      }
    }

    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        {
          sent: false,
          error:
            "Set GOOGLE_APPS_SCRIPT_URL or RESEND_API_KEY in .env.local to email closing reports.",
        },
        { status: 200 }
      );
    }

    const resend = new Resend(apiKey);
    const fromEmail =
      process.env.RESEND_FROM_EMAIL || "La Isla Bonita <onboarding@resend.dev>";

    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: [ownerEmail],
      subject,
      html,
    });

    if (error) {
      return NextResponse.json({ sent: false, error: error.message });
    }
    return NextResponse.json({ sent: true, id: data?.id, provider: "resend" });
  } catch (err) {
    return NextResponse.json({
      sent: false,
      error: err instanceof Error ? err.message : "Failed to send EOD report.",
    });
  }
}
