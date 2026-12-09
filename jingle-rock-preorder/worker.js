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
  const discMap = new Map();
  for (const p of cfg.products || []) {
    const k = String(p.sku || "").toUpperCase();
    priceMap.set(k, Number(p.original_price || 0));
    discMap.set(k, Number(p.discounted_price || 0));
  }

  let subtotal = 0;
  let total = 0;
  let cartPlumGrams = 0;
  let cartWineGrams = 0;
  for (const it of items) {
    const sku = String(it.sku || "").toUpperCase();
    const qty = Number(it.qty || 0);
    const unit = priceMap.get(sku);
    const discUnit = discMap.get(sku);
    if (!unit || !discUnit || qty < 1 || qty > 50) {
      return json({ error: `Invalid item or quantity: ${sku}` }, 400);
    }
    if (sku === "PLUM-250") cartPlumGrams += qty * 250;
    else if (sku === "PLUM-500") cartPlumGrams += qty * 500;
    else if (sku === "PLUM-1KG") cartPlumGrams += qty * 1000;
    else if (sku === "WINE-250") cartWineGrams += qty * 250;
    else if (sku === "WINE-500") cartWineGrams += qty * 500;
    else if (sku === "WINE-1KG") cartWineGrams += qty * 1000;
    subtotal = round2(subtotal + unit * qty);
    total = round2(total + discUnit * qty);
  }

  const plumRemGrams = Math.round(Number(cfg.plum_remaining_kg ?? 26.5) * 1000);
  const wineRemGrams = Math.round(Number(cfg.wine_remaining_kg ?? 9.75) * 1000);

  if (cartPlumGrams > plumRemGrams) {
    const remKg = (plumRemGrams / 1000).toFixed(2).replace(/\.00$/, "");
    return json(
      {
        error:
          plumRemGrams < 250
            ? "Rich Rum Plum Cake is now out of stock!"
            : `Only ${remKg} kg of Rich Rum Plum Cake is remaining. Please reduce your quantity.`,
      },
      400
    );
  }

  if (cartWineGrams > wineRemGrams) {
    const remKg = (wineRemGrams / 1000).toFixed(2).replace(/\.00$/, "");
    return json(
      {
        error:
          wineRemGrams < 250
            ? "Royal Velvet Wine Cake is now out of stock!"
            : `Only ${remKg} kg of Royal Velvet Wine Cake is remaining. Please reduce your quantity.`,
      },
      400
    );
  }

  const advPct = Number(cfg.advance_percent ?? 20);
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

  const itemsCsv = items
    .map((it) => `${String(it.sku || "").toUpperCase()}:${Number(it.qty || 1)}`)
    .join(",")
    .slice(0, 240);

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
        customer_email: String(body.customer_email || "").slice(0, 120),
        items_csv: itemsCsv,
        customer_notes: String(body.notes || "").slice(0, 200),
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

function parseItemsCsv(csv) {
  return String(csv || "")
    .split(",")
    .map((part) => {
      const [sku, qtyStr] = part.trim().split(":");
      const qty = Number(qtyStr || 0);
      return sku && qty > 0 ? { sku: sku.trim().toUpperCase(), qty } : null;
    })
    .filter(Boolean);
}

async function saveAndEmailVerifiedOrder(payload, ctx) {
  // Check if this payment was already saved (avoid sending duplicate confirmation emails)
  let alreadyExisted = false;
  try {
    const chk = await fetch(
      `${SUPABASE_URL}/rest/v1/preorders?razorpay_payment_id=eq.${encodeURIComponent(
        payload.razorpay_payment_id
      )}&select=id&limit=1`,
      { headers: { apikey: SUPABASE_ANON_KEY } }
    );
    if (chk.ok) {
      const rows = await chk.json();
      if (Array.isArray(rows) && rows.length > 0) alreadyExisted = true;
    }
  } catch {
    // non-fatal
  }

  // Save directly as APPROVED / ready in Supabase (idempotent on razorpay_payment_id)
  const sbRes = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/submit_razorpay_verified_preorder`,
    {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_items: payload.items || [],
        p_customer_name: payload.customer_name || "",
        p_customer_phone: payload.customer_phone || "",
        p_customer_email: payload.customer_email || "",
        p_razorpay_order_id: payload.razorpay_order_id,
        p_razorpay_payment_id: payload.razorpay_payment_id,
        p_notes: payload.notes || null,
        p_preferred_order_no: payload.preorder_no || null,
        p_preferred_pickup_code: payload.pickup_pin || null,
      }),
    }
  );

  const sbData = await sbRes.json();
  if (!sbRes.ok) {
    return {
      ok: false,
      status: 500,
      error: sbData?.message || "Payment captured, but failed to save order.",
    };
  }

  // Fire official Verified & Confirmed email immediately via Google Apps Script (only on first save!)
  if (!alreadyExisted && sbData && sbData.customer_email) {
    const rawItems = Array.isArray(sbData.items) ? sbData.items : [];
    const discPct = Number(sbData.discount_percent ?? 5);
    const subtotalVal = Number(sbData.subtotal ?? 0);
    const discAmtVal = Number(sbData.discount_amount ?? 0);
    const totalVal = Number(sbData.total ?? 0);
    const advVal = Number(sbData.advance_amount ?? 0);
    const balVal = Number(sbData.balance_amount ?? 0);
    const mapsFullUrl =
      "https://www.google.com/maps/place/St.+John's+Medical+College+Hospital/@12.9295368,77.6186969,17z";
    const waFullUrl = "https://api.whatsapp.com/send?phone=917829000325";

    const esc = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const fmt = (n) =>
      Number(n || 0).toLocaleString("en-IN", {
        minimumFractionDigits: Number.isInteger(Number(n || 0)) ? 0 : 2,
        maximumFractionDigits: 2,
      });

    const rowsHtml = rawItems
      .map((it) => {
        const rawName = String(it.product_name || it.name || "Festive Cake");
        const cleanName = rawName.replace(/\s*\((250g|500g|1kg)\)\s*$/i, "").trim();
        const rawSize = String(it.size_label || "");
        const sizeMatch =
          rawSize.match(/\b(250g|500g|1kg)\b/i) ||
          rawName.match(/\b(250g|500g|1kg)\b/i);
        const sizeLbl = sizeMatch ? sizeMatch[1] : rawSize;
        const qty = Number(it.qty || 1);
        const lineTotal = Number(it.line_total || 0);
        return (
          '<tr><td style="padding:8px 0;border-bottom:1px solid #EFE4D6;">' +
          esc(cleanName) +
          (sizeLbl ? " (" + esc(sizeLbl) + ")" : "") +
          " &times; " +
          qty +
          '</td><td style="padding:8px 0;border-bottom:1px solid #EFE4D6;text-align:right;font-weight:700;">&#8377;' +
          fmt(lineTotal) +
          "</td></tr>"
        );
      })
      .join("");

    const emailHtml =
      '<div style="font-family:Georgia,serif;max-width:540px;margin:0 auto;background:#FFFDF9;border:1px solid #E5D4C0;border-radius:16px;overflow:hidden;">' +
      '<div style="background:#1B4332;color:#FFFDF9;padding:24px;text-align:center;">' +
      '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">La Isla Bonita &times; Marcelino\'s</div>' +
      '<div style="display:inline-block;margin-top:8px;padding:4px 10px;border-radius:999px;background:rgba(212,175,55,0.2);border:1px solid rgba(212,175,55,0.6);font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#F8E192;font-weight:800;">Christmas Rush Hour &middot; Final Batch &middot; Flat ' +
      discPct +
      "% OFF (Online Pre-Order &middot; Pickup Only)</div>" +
      '<h1 style="margin:8px 0 0;font-size:23px;">Payment Verified &amp; Order Confirmed!</h1>' +
      '<div style="font-size:12px;color:#F3E5D0;margin-top:4px;">La Isla Bonita Stall &middot; Jingle Rock 2026 &middot; 18 December 2026</div>' +
      "</div>" +
      '<div style="padding:24px;font-family:Arial,sans-serif;color:#2B1914;">' +
      '<p style="margin:0 0 12px;font-size:14px;">Hi <strong>' +
      esc(sbData.customer_name || "Friend") +
      "</strong>,</p>" +
      '<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Great news! Your cake pre-order with <strong>La Isla Bonita &times; Marcelino\'s</strong> is now <strong>officially confirmed</strong> for pickup on <strong>18 December 2026</strong>.</p>' +
      '<div style="background:#E8F5E9;border:1px solid #A5D6A7;border-radius:12px;padding:12px 14px;font-size:12px;color:#1B5E20;margin-bottom:18px;line-height:1.6;"><strong>Payment Verified!</strong> Your cakes are officially locked in for pickup on 18 December 2026. Simply share your 4-digit Pickup PIN below at our stall.</div>' +
      '<div style="background:#3B1C1A;color:#FFFDF9;border-radius:14px;padding:18px;text-align:center;margin-bottom:18px;">' +
      '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">Your 4-Digit Pickup PIN</div>' +
      '<div style="font-family:monospace;font-size:40px;font-weight:900;letter-spacing:10px;margin:6px 0;">' +
      esc(sbData.pickup_pin) +
      "</div>" +
      '<div style="font-size:12px;color:#F3E5D0;">Order ID: <strong>' +
      esc(sbData.order_id || "") +
      "</strong></div>" +
      "</div>" +
      '<div style="background:#FFF8EE;border:1px solid #E5D4C0;border-radius:12px;padding:14px;font-size:13px;line-height:1.7;margin-bottom:18px;">' +
      '<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#8B1E24;font-weight:800;margin-bottom:6px;">&#128205; Pickup &amp; Event Details</div>' +
      "<div><strong>Stall:</strong> La Isla Bonita Stall</div>" +
      "<div><strong>Event:</strong> Jingle Rock 2026</div>" +
      "<div><strong>Date:</strong> 18 December 2026</div>" +
      "<div><strong>Venue:</strong> St. John's Medical College and Hospital</div>" +
      '<div style="margin-top:10px;"><a href="' +
      mapsFullUrl +
      '" style="display:inline-block;background:#3B1C1A;color:#FFFDF9;text-decoration:none;font-weight:700;font-size:12px;padding:9px 14px;border-radius:8px;">&#128506; Open Venue in Google Maps</a></div>' +
      "</div>" +
      '<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">' +
      rowsHtml +
      "</table>" +
      '<div style="background:#F7EFE4;border-radius:12px;padding:14px;font-size:13px;line-height:1.8;">' +
      (subtotalVal > totalVal
        ? '<div style="color:#6D564A;">MRP Subtotal: &#8377;' +
          fmt(subtotalVal) +
          " &middot; Christmas Rush Hour (" +
          discPct +
          "% OFF): <strong>-&#8377;" +
          fmt(discAmtVal) +
          "</strong></div>"
        : "") +
      "<div>Order Total (after " +
      discPct +
      "% Christmas Rush Hour off): <strong>&#8377;" +
      fmt(totalVal) +
      "</strong></div>" +
      '<div style="color:#1B5E20;">20% Advance Paid: <strong>&#8377;' +
      fmt(advVal) +
      "</strong></div>" +
      '<div style="color:#8B1E24;font-size:15px;font-weight:700;">80% Balance Due at Pickup: &#8377;' +
      fmt(balVal) +
      "</div>" +
      "</div>" +
      '<div style="text-align:center;margin-top:20px;">' +
      '<p style="margin:0 0 10px;font-size:13px;color:#5A463B;">Wishing you a joyful Merry Christmas! &#10024;<br/>Questions or more orders? Call or WhatsApp <strong>+91 7829000325</strong></p>' +
      '<a href="' +
      waFullUrl +
      '" style="display:inline-block;background:#25D366;color:#FFFFFF;text-decoration:none;font-weight:800;font-size:13px;padding:11px 20px;border-radius:10px;">&#128172; WhatsApp Us for Orders &amp; Questions</a>' +
      "</div>" +
      '<p style="margin:16px 0 0;font-size:11px;text-align:center;color:#8C7365;">La Isla Bonita &middot; Marcelino\'s &mdash; A Dad\'s Love in Every Bite</p>' +
      "</div></div>";

    const emailSubject =
      "Order Confirmed - Pickup PIN: " +
      sbData.pickup_pin +
      " (" +
      (sbData.order_id || "") +
      ") - La Isla Bonita";

    const emailPromise = fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        secret: "laislabonita",
        to: sbData.customer_email,
        subject: emailSubject,
        html: emailHtml,
      }),
    }).catch(() => {});

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(emailPromise);
    }
  }

  return { ok: true, data: sbData };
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

  const res = await saveAndEmailVerifiedOrder(
    {
      items: body.items || [],
      customer_name: body.customer_name || "",
      customer_phone: body.customer_phone || "",
      customer_email: body.customer_email || "",
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      notes: body.notes || null,
      preorder_no: body.preorder_no || null,
      pickup_pin: body.pickup_pin || null,
    },
    ctx
  );

  if (!res.ok) return json({ error: res.error }, res.status || 500);
  return json(res.data);
}

// Auto-recovery endpoint for mobile UPI app-switches (when GPay returns or reloads tab)
async function handleCheckOrder(request, env, ctx) {
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keyId || !keySecret) {
    return json({ paid: false }, 200);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ paid: false }, 400);
  }

  const rzpOrderId = String(body.razorpay_order_id || "").trim();
  if (!rzpOrderId) return json({ paid: false }, 400);

  const auth = btoa(`${keyId}:${keySecret}`);
  const payRes = await fetch(
    `https://api.razorpay.com/v1/orders/${encodeURIComponent(rzpOrderId)}/payments`,
    { headers: { Authorization: `Basic ${auth}` } }
  );
  if (!payRes.ok) return json({ paid: false }, 200);

  const payData = await payRes.json();
  const captured = (payData.items || []).find((p) =>
    ["captured", "authorized"].includes(String(p.status || "").toLowerCase())
  );
  if (!captured) return json({ paid: false }, 200);

  const itemsFromNotes = parseItemsCsv(captured.notes?.items_csv);
  const items =
    Array.isArray(body.items) && body.items.length > 0
      ? body.items
      : itemsFromNotes;
  if (!items || items.length === 0) return json({ paid: false }, 200);

  const res = await saveAndEmailVerifiedOrder(
    {
      items,
      customer_name: body.customer_name || captured.notes?.customer_name || "",
      customer_phone:
        body.customer_phone ||
        captured.notes?.customer_phone ||
        String(captured.contact || "").replace(/\D/g, "").slice(-10),
      customer_email:
        body.customer_email ||
        captured.notes?.customer_email ||
        captured.email ||
        "",
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: captured.id,
      notes: body.notes || captured.notes?.customer_notes || null,
      preorder_no: body.preorder_no || captured.notes?.order_id || null,
      pickup_pin: body.pickup_pin || captured.notes?.pickup_pin || null,
    },
    ctx
  );

  if (!res.ok) return json({ paid: false, error: res.error }, 500);
  return json({ paid: true, order: res.data });
}

// Server-to-server Razorpay Webhook (payment.captured / order.paid) — guarantees zero lost orders even if browser is closed
async function handleRazorpayWebhook(request, env, ctx) {
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  if (!keyId || !keySecret) return json({ ok: false }, 503);

  let event;
  try {
    event = await request.json();
  } catch {
    return json({ ok: false }, 400);
  }

  const payEntity = event?.payload?.payment?.entity;
  const paymentId = String(payEntity?.id || "").trim();
  if (!paymentId) return json({ ok: true, ignored: true });

  // Verify live directly with Razorpay API (spoof-proof even without separate webhook secret)
  const auth = btoa(`${keyId}:${keySecret}`);
  const liveRes = await fetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
    { headers: { Authorization: `Basic ${auth}` } }
  );
  if (!liveRes.ok) return json({ ok: false }, 400);
  const livePay = await liveRes.json();

  if (
    !["captured", "authorized"].includes(String(livePay.status || "").toLowerCase()) ||
    livePay.notes?.source !== "jingle-rock-2026"
  ) {
    return json({ ok: true, ignored: true });
  }

  let items = parseItemsCsv(livePay.notes?.items_csv);
  let orderNotes = livePay.notes || {};
  if (items.length === 0 && livePay.order_id) {
    const ordRes = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(livePay.order_id)}`,
      { headers: { Authorization: `Basic ${auth}` } }
    );
    if (ordRes.ok) {
      const ordData = await ordRes.json();
      orderNotes = { ...orderNotes, ...(ordData.notes || {}) };
      items = parseItemsCsv(ordData.notes?.items_csv);
    }
  }
  if (items.length === 0) return json({ ok: true, skipped: "no_items_csv" });

  const res = await saveAndEmailVerifiedOrder(
    {
      items,
      customer_name: orderNotes.customer_name || "",
      customer_phone:
        orderNotes.customer_phone ||
        String(livePay.contact || "").replace(/\D/g, "").slice(-10),
      customer_email: orderNotes.customer_email || livePay.email || "",
      razorpay_order_id: livePay.order_id || "",
      razorpay_payment_id: livePay.id,
      notes: orderNotes.customer_notes || null,
      preorder_no: orderNotes.order_id || null,
      pickup_pin: orderNotes.pickup_pin || null,
    },
    ctx
  );

  return json({ ok: res.ok, order_id: res.data?.order_id || null });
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
    if (request.method === "POST" && url.pathname === "/api/razorpay/check-order") {
      return handleCheckOrder(request, env, ctx);
    }
    if (request.method === "POST" && url.pathname === "/api/razorpay/webhook") {
      return handleRazorpayWebhook(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
