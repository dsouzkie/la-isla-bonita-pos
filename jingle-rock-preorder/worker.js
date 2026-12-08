const SUPABASE_URL = "https://xcnfrsilfjioeczmnrqw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_KBlVW11XnV3AnUmSf4lr7w_SeQ5pRsu";
const APPS_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbwAlvq-vod_F_twZ2tZzwW0nOZ3ZTt370rlFx4ag95Yxsd3Q599z5TjErruQpQ9KVPI/exec";
const EVENT_MAPS_URL = "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

const PREORDERS_CLOSED = false;

async function handleCreateOrder(request, env) {
  if (PREORDERS_CLOSED) {
    return json(
      { error: "Pre-orders are currently closed — we're out of stock and will be back soon!" },
      403
    );
  }
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keyId || !keySecret) {
    const missing = [
      !keyId ? "RAZORPAY_KEY_ID" : null,
      !keySecret ? "RAZORPAY_KEY_SECRET" : null,
    ]
      .filter(Boolean)
      .join(" and ");
    return json(
      { error: `Missing ${missing} on Cloudflare Worker.` },
      503
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    return json({ error: "Cart cannot be empty." }, 400);
  }

  // Fetch live prices from Supabase so client cannot tamper with amounts
  const cfgRes = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/get_jingle_rock_public_config`,
    {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: "{}",
    }
  );
  if (!cfgRes.ok) {
    return json({ error: "Could not load live cake prices." }, 502);
  }
  const cfg = await cfgRes.json();
  if (cfg.preorders_open === false) {
    return json(
      {
        error:
          "Our Christmas Sale batch has reached full capacity! Thank you so much — pre-orders are now closed.",
      },
      403
    );
  }
  const priceMap = new Map();
  for (const p of cfg.products || []) {
    priceMap.set(String(p.sku || "").toUpperCase(), Number(p.original_price || 0));
  }

  let subtotal = 0;
  let cartWineGrams = 0;
  for (const it of items) {
    const sku = String(it.sku || "").toUpperCase();
    if (sku.startsWith("PLUM")) {
      return json(
        {
          error:
            "Rich Rum Plum Cake is currently sold out! Only our Special Christmas Encore Batch of Royal Velvet Wine Cake is open for pre-order.",
        },
        400
      );
    }
    const qty = Number(it.qty || 0);
    const unit = priceMap.get(sku);
    if (!unit || qty < 1 || qty > 50) {
      return json({ error: `Invalid item or quantity: ${sku}` }, 400);
    }
    if (sku === "WINE-250") cartWineGrams += qty * 250;
    else if (sku === "WINE-500") cartWineGrams += qty * 500;
    else if (sku === "WINE-1KG") cartWineGrams += qty * 1000;
    subtotal = round2(subtotal + unit * qty);
  }

  const remainingGrams = Math.round(Number(cfg.wine_remaining_kg ?? 11) * 1000);
  if (cartWineGrams > remainingGrams) {
    const remKg = (remainingGrams / 1000).toFixed(2).replace(/\.00$/, "");
    return json(
      {
        error:
          remainingGrams < 250
            ? "Our Christmas Sale batch has reached full capacity! Pre-orders are now closed."
            : `Only ${remKg} kg of our Special Wine Cake batch is remaining. Please reduce your quantity.`,
      },
      400
    );
  }

  const discPct = Number(cfg.discount_percent ?? 5);
  const advPct = Number(cfg.advance_percent ?? 20);
  const discount = round2(subtotal * (discPct / 100));
  const total = round2(subtotal - discount);
  const advanceInr = Math.ceil(total * (advPct / 100));
  const amountPaise = Math.round(advanceInr * 100);

  if (amountPaise < 100) {
    return json({ error: "Advance amount must be at least ₹1." }, 400);
  }

  // Reserve the exact Order ID (JR-XXXX) and 4-digit Pickup PIN so Razorpay & GPay notes show them
  let preorderNo = `JR_${Date.now()}`.slice(0, 20);
  let pickupPin = String(Math.floor(1000 + Math.random() * 9000));
  try {
    const refRes = await fetch(
      `${SUPABASE_URL}/rest/v1/rpc/reserve_preorder_ref`,
      {
        method: "POST",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          "Content-Type": "application/json",
        },
        body: "{}",
      }
    );
    if (refRes.ok) {
      const refData = await refRes.json();
      if (refData?.order_id) preorderNo = String(refData.order_id);
      if (refData?.pickup_pin) pickupPin = String(refData.pickup_pin);
    }
  } catch {
    // Fallback to generated values above
  }

  const receipt = preorderNo.slice(0, 40);
  const auth = btoa(`${keyId}:${keySecret}`);

  const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      receipt,
      notes: {
        order_id: preorderNo,
        pickup_pin: pickupPin,
        source: "jingle-rock-2026",
        customer_name: String(body.customer_name || "").slice(0, 80),
        customer_phone: String(body.customer_phone || "").slice(0, 20),
      },
    }),
  });

  const rzpData = await rzpRes.json();
  if (!rzpRes.ok || !rzpData.id) {
    return json(
      { error: rzpData?.error?.description || "Failed to create Razorpay order." },
      502
    );
  }

  return json({
    order_id: rzpData.id,
    preorder_no: preorderNo,
    pickup_pin: pickupPin,
    amount_paise: amountPaise,
    amount_inr: advanceInr,
    key_id: keyId,
  });
}

async function handleVerifyPayment(request, env, ctx) {
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keySecret) {
    return json({ error: "Razorpay secret not configured." }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  const rzpOrderId = String(body.razorpay_order_id || "").trim();
  const rzpPaymentId = String(body.razorpay_payment_id || "").trim();
  const rzpSignature = String(body.razorpay_signature || "").trim();

  if (!rzpOrderId || !rzpPaymentId || !rzpSignature) {
    return json({ error: "Missing Razorpay payment signature fields." }, 400);
  }

  const expectedSig = await hmacSha256Hex(
    keySecret,
    `${rzpOrderId}|${rzpPaymentId}`
  );
  if (!timingSafeEqual(expectedSig, rzpSignature)) {
    return json({ error: "Payment signature verification failed." }, 400);
  }

  // Save directly as APPROVED / ready in Supabase
  const sbRes = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/submit_razorpay_verified_preorder`,
    {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_items: body.items || [],
        p_customer_name: body.customer_name || "",
        p_customer_phone: body.customer_phone || "",
        p_customer_email: body.customer_email || "",
        p_razorpay_order_id: rzpOrderId,
        p_razorpay_payment_id: rzpPaymentId,
        p_notes: body.notes || null,
        p_preferred_order_no: body.preorder_no || null,
        p_preferred_pickup_code: body.pickup_pin || null,
      }),
    }
  );

  const sbData = await sbRes.json();
  if (!sbRes.ok) {
    return json(
      { error: sbData?.message || "Payment captured, but failed to save order." },
      500
    );
  }

  // Fire official Verified & Confirmed email immediately via Google Apps Script
  if (sbData && sbData.customer_email) {
    const rawItems = Array.isArray(sbData.items) ? sbData.items : [];
    const emailItems = rawItems.map((it) => {
      const rawName = String(it.product_name || it.name || "Festive Cake");
      const cleanName = rawName.replace(/\s*\((250g|500g|1kg)\)\s*$/i, "").trim();
      const rawSize = String(it.size_label || "");
      const sizeMatch =
        rawSize.match(/\b(250g|500g|1kg)\b/i) ||
        rawName.match(/\b(250g|500g|1kg)\b/i);
      return {
        name: cleanName,
        size_label: sizeMatch ? sizeMatch[1] : rawSize,
        qty: Number(it.qty || 1),
        line_total: Number(it.line_total || 0),
      };
    });

    const emailPromise = fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "sendPreorderVerifiedEmail",
        to: sbData.customer_email,
        orderId: sbData.order_id,
        pickupPin: sbData.pickup_pin,
        customerName: sbData.customer_name,
        items: emailItems,
        discountedTotal: Number(sbData.total ?? 0),
        advancePaid: Number(sbData.advance_amount ?? 0),
        balanceDue: Number(sbData.balance_amount ?? 0),
        mapsUrl: EVENT_MAPS_URL,
      }),
    }).catch(() => {});

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(emailPromise);
    }
  }

  return json(sbData);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/razorpay/create-order") {
      return handleCreateOrder(request, env);
    }
    if (request.method === "POST" && url.pathname === "/api/razorpay/verify-payment") {
      return handleVerifyPayment(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
