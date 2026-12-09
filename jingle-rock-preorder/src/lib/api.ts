import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined) ||
  "https://xcnfrsilfjioeczmnrqw.supabase.co";

export const SUPABASE_ANON_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ||
  "sb_publishable_KBlVW11XnV3AnUmSf4lr7w_SeQ5pRsu";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export interface PublicConfig {
  discount_percent: number;
  advance_percent: number;
  upi_id: string;
  payee_name: string;
  event_name: string;
  event_date: string;
  event_location: string;
  preorders_open: boolean;
  plum_booked_kg?: number;
  plum_remaining_kg?: number;
  plum_cap_kg?: number;
  wine_booked_kg?: number;
  wine_remaining_kg?: number;
  wine_cap_kg?: number;
  support_phone: string;
  products: {
    sku: string;
    cake_id: string;
    name: string;
    size_label: string;
    original_price: number;
    discounted_price: number;
  }[];
}

export const FALLBACK_PUBLIC_CONFIG: PublicConfig = {
  discount_percent: 5,
  advance_percent: 20,
  upi_id: "mariamosesdsouza@oksbi",
  payee_name: "La Isla Bonita",
  event_name: "Jingle Rock 2026",
  event_date: "18 December 2026",
  event_location: "St. John's Medical College and Hospital",
  preorders_open: true,
  support_phone: "+91 7829000325",
  products: [],
};

export async function fetchPublicConfig(): Promise<PublicConfig> {
  try {
    const { data, error } = await supabase.rpc("get_jingle_rock_public_config");
    if (error || !data) return FALLBACK_PUBLIC_CONFIG;
    const cfg = data as PublicConfig;
    if (!cfg.upi_id || cfg.upi_id.includes("REPLACE_WITH")) {
      cfg.upi_id = "mariamosesdsouza@oksbi";
    }
    return cfg;
  } catch {
    return FALLBACK_PUBLIC_CONFIG;
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(",");
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
  const bstr = atob(parts[1] || "");
  const u8 = new Uint8Array(bstr.length);
  for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
  return new Blob([u8], { type: mime });
}

const DRIVE_UPLOAD_URL =
  (import.meta.env.VITE_DRIVE_UPLOAD_URL as string | undefined) ||
  "https://script.google.com/macros/s/AKfycbwAlvq-vod_F_twZ2tZzwW0nOZ3ZTt370rlFx4ag95Yxsd3Q599z5TjErruQpQ9KVPI/exec";

export async function uploadPaymentScreenshot(
  orderTag: string,
  dataUrl: string
): Promise<string> {
  // Prefer Google Drive via Apps Script if VITE_DRIVE_UPLOAD_URL is configured
  if (DRIVE_UPLOAD_URL && DRIVE_UPLOAD_URL.startsWith("http")) {
    const res = await fetch(DRIVE_UPLOAD_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "uploadScreenshot",
        fileName: `${orderTag}_${Date.now()}`,
        mimeType: "image/jpeg",
        imageBase64: dataUrl,
      }),
    });
    const parsed = (await res.json()) as { ok?: boolean; url?: string; error?: string };
    if (!parsed.ok || !parsed.url) {
      throw new Error(parsed.error || "Google Drive upload failed.");
    }
    return parsed.url;
  }

  // Fallback: Supabase Storage bucket
  const blob = dataUrlToBlob(dataUrl);
  const path = `${orderTag}-${Date.now()}.jpg`;
  const { error } = await supabase.storage
    .from("preorder-screenshots")
    .upload(path, blob, { contentType: "image/jpeg", upsert: true });

  if (error) {
    throw new Error(`Screenshot upload failed: ${error.message}`);
  }
  const { data } = supabase.storage
    .from("preorder-screenshots")
    .getPublicUrl(path);
  return data.publicUrl;
}

export async function callApi<T>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  if (action === "submitOrder") {
    const screenshotUrl = await uploadPaymentScreenshot(
      String(payload.client_order_id || "JR"),
      String(payload.screenshot_base64 || "")
    );
    const { data, error } = await supabase.rpc("submit_jingle_rock_preorder", {
      p_items: payload.items,
      p_customer_name: payload.customer_name,
      p_customer_phone: payload.customer_phone,
      p_customer_email: payload.customer_email,
      p_notes: payload.notes || null,
      p_upi_txn_id: payload.upi_txn_id || null,
      p_screenshot_url: screenshotUrl,
    });
    if (error) throw new Error(error.message);

    // Fire-and-forget confirmation email via Google Apps Script (never blocks order screen)
    const result = data as Record<string, unknown>;
    if (DRIVE_UPLOAD_URL && result && result.customer_email) {
      const rawItems = Array.isArray(result.items)
        ? (result.items as Record<string, unknown>[])
        : [];
      const emailItems = rawItems.map((it) => {
        const rawName = String(it.product_name || it.name || "Festive Cake");
        const cleanName = rawName.replace(/\s*\((250g|500g|1kg)\)\s*$/i, "").trim();
        const rawSize = String(it.size_label || "");
        const sizeMatch = rawSize.match(/\b(250g|500g|1kg)\b/i) || rawName.match(/\b(250g|500g|1kg)\b/i);
        const cleanSize = sizeMatch ? sizeMatch[1] : rawSize.replace(/\s*\(.*?\)\s*/g, "").trim();
        return {
          name: cleanName,
          size_label: cleanSize || "Standard",
          qty: Number(it.qty || 1),
          line_total: Number(it.line_total || 0),
        };
      });

      fetch(DRIVE_UPLOAD_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "sendPreorderEmail",
          to: result.customer_email,
          orderId: result.order_id,
          pickupPin: result.pickup_pin,
          customerName: result.customer_name,
          items: emailItems,
          originalSubtotal: Number(result.subtotal ?? result.original_subtotal ?? 0),
          discountAmount: Number(result.discount_amount ?? 0),
          discountedTotal: Number(result.total ?? result.discounted_total ?? 0),
          advancePaid: Number(result.advance_amount ?? result.advance_paid ?? 0),
          balanceDue: Number(result.balance_amount ?? result.balance_due ?? 0),
          mapsUrl: "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7",
        }),
      }).catch(() => {});
    }

    return data as T;
  }

  throw new Error(`Unsupported action: ${action}`);
}

export async function sendPreorderVerifiedEmail(params: {
  to: string;
  orderId: string;
  pickupPin: string;
  customerName: string;
  items: { name: string; size_label: string; qty: number; line_total: number }[];
  discountedTotal: number;
  advancePaid: number;
  balanceDue: number;
}): Promise<void> {
  if (!DRIVE_UPLOAD_URL || !params.to) return;
  const emailItems = params.items.map((it) => {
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
  await fetch(DRIVE_UPLOAD_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({
      action: "sendPreorderVerifiedEmail",
      to: params.to,
      orderId: params.orderId,
      pickupPin: params.pickupPin,
      customerName: params.customerName,
      items: emailItems,
      discountedTotal: params.discountedTotal,
      advancePaid: params.advancePaid,
      balanceDue: params.balanceDue,
      mapsUrl: "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7",
    }),
  }).catch(() => {});
}
