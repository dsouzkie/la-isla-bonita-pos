/**
 * ============================================================================
 * La Isla Bonita — Jingle Rock 2026 Cake Pre-Order Backend (Google Apps Script)
 * Database: Google Sheets (Products, Orders, OrderItems, Settings, StockLog)
 * Storage:  Google Drive (Payment Screenshots + Nightly CSV Backups)
 * Emails:   GmailApp (4 customer invoice emails + reminders + admin alerts)
 * ============================================================================
 *
 * FIRST-TIME SETUP:
 * 1. Create a blank Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this entire file into Code.gs and click Save.
 * 3. Select `setupSheets` in the top function dropdown and click Run (authorize).
 * 4. Open the `Settings` tab in your Google Sheet and replace all `REPLACE_WITH_*` values.
 *    To set real passwords, run `setPasswords("YourAdminPass", "YourPickupPin")` once!
 * 5. Click Deploy -> New deployment -> Web app -> Execute as: Me -> Who has access: Anyone.
 * 6. Copy the `/exec` URL into `VITE_APPS_SCRIPT_URL` in your frontend `.env` (and Netlify/Vercel).
 * 7. (Optional) Add time-driven triggers in Apps Script Triggers tab:
 *    - `runDailyBackup` -> Day timer -> Midnight to 1am
 *    - `sendScheduledReminders` -> Specific date/time -> 2026-12-17 10:00
 */

const TOKEN_SECRET_PROP = "LIB_TOKEN_SECRET_V1";

// ============================================================================
// 1. ONE-TIME SETUP & PASSWORD HELPERS
// ============================================================================

function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  ensureSheet_(ss, "Products", [
    "sku",
    "cake_id",
    "name",
    "size_label",
    "original_price",
    "cost_price",
    "stock_qty",
    "active",
  ], [
    ["PLUM-250", "plum", "Marcelino's Signature Rich Plum Cake", "250g (rectangular loaf/slice)", 450, 171, 40, true],
    ["PLUM-500", "plum", "Marcelino's Signature Rich Plum Cake", "500g (circular)", 825, 326, 30, true],
    ["PLUM-1KG", "plum", "Marcelino's Signature Rich Plum Cake", "1kg (circular)", 1600, 636, 20, true],
    ["WINE-250", "wine", "Marcelino's Royal Velvet Wine Cake", "250g (rectangular loaf/slice)", 300, 155, 40, true],
    ["WINE-500", "wine", "Marcelino's Royal Velvet Wine Cake", "500g (circular)", 500, 295, 30, true],
    ["WINE-1KG", "wine", "Marcelino's Royal Velvet Wine Cake", "1kg (circular)", 900, 585, 20, true],
  ]);

  ensureSheet_(ss, "Orders", [
    "order_id",
    "created_at",
    "status",
    "pickup_pin",
    "customer_name",
    "customer_phone",
    "customer_email",
    "notes",
    "subtotal",
    "discount_percent",
    "discount_amount",
    "total",
    "advance_percent",
    "advance_amount",
    "balance_amount",
    "upi_txn_id",
    "screenshot_url",
    "duplicate_flag",
    "approved_at",
    "rejected_at",
    "reject_reason",
    "completed_at",
    "completed_by",
    "reminder_sent_at",
  ], []);

  ensureSheet_(ss, "OrderItems", [
    "order_id",
    "sku",
    "product_name",
    "size_label",
    "qty",
    "unit_price",
    "cost_price",
    "line_total",
  ], []);

  ensureSheet_(ss, "Settings", ["key", "value"], [
    ["discount_percent", "10"],
    ["advance_percent", "20"],
    ["upi_id", "REPLACE_WITH_UPI_ID@bank"],
    ["payee_name", "La Isla Bonita"],
    ["event_name", "Jingle Rock 2026"],
    ["event_date", "18 December 2026"],
    ["event_location", "St. John's Medical College and Hospital"],
    ["preorders_open", "TRUE"],
    ["admin_email", "REPLACE_WITH_ADMIN_EMAIL@gmail.com"],
    ["admin_notifications_enabled", "TRUE"],
    ["support_phone", "+91 7829000325"],
    ["site_url", "https://REPLACE_WITH_YOUR_SITE_URL"],
    ["admin_password_hash", sha256_("admin1234")],
    ["pickup_password_hash", sha256_("pickup1234")],
    ["drive_screenshots_folder_id", ""],
    ["drive_backups_folder_id", ""],
  ]);

  ensureSheet_(ss, "StockLog", [
    "timestamp",
    "sku",
    "qty_change",
    "stock_after",
    "reason",
    "order_id",
    "actor",
  ], []);

  getTokenSecret_();
  Logger.log("Setup complete! Remember to update Settings tab and run setPasswords().");
}

/** Run this manually in Apps Script editor to set your real Admin & Pickup passwords */
function setPasswords(adminPassword, pickupPassword) {
  if (adminPassword) {
    setSetting_("admin_password_hash", sha256_(String(adminPassword).trim()));
  }
  if (pickupPassword) {
    setSetting_("pickup_password_hash", sha256_(String(pickupPassword).trim()));
  }
  Logger.log("Passwords updated and hashed in Settings tab.");
}

// ============================================================================
// 2. HTTP ENTRY POINTS
// ============================================================================

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || "publicConfig";
    if (action === "publicConfig") {
      return jsonOut_({ ok: true, data: getPublicConfig_() });
    }
    return jsonOut_({ ok: false, error: "Unsupported GET action." });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const action = String(body.action || "");

    // Public endpoints
    if (action === "publicConfig") {
      return jsonOut_({ ok: true, data: getPublicConfig_() });
    }
    if (action === "submitOrder") {
      return jsonOut_({ ok: true, data: handleSubmitOrder_(body) });
    }
    if (action === "login") {
      return jsonOut_({ ok: true, data: handleLogin_(body) });
    }

    // Authenticated endpoints (verify HMAC session token on server)
    const session = verifyToken_(body.token);
    if (!session) {
      return jsonOut_({ ok: false, error: "Unauthorized. Please log in again." });
    }

    // Pickup-only (staff) AND admin endpoints
    if (action === "staffApprovedList") {
      return jsonOut_({ ok: true, data: handleStaffApprovedList_(session) });
    }
    if (action === "pickupLookup") {
      return jsonOut_({ ok: true, data: handlePickupLookup_(session, body) });
    }
    if (action === "completePickup") {
      return jsonOut_({ ok: true, data: handleCompletePickup_(session, body) });
    }

    // Strictly Admin-only endpoints (server rejects staff tokens!)
    if (session.role !== "admin") {
      return jsonOut_({ ok: false, error: "Forbidden: Admin access required." });
    }

    switch (action) {
      case "adminDashboard":
        return jsonOut_({ ok: true, data: handleAdminDashboard_() });
      case "pendingOrders":
        return jsonOut_({ ok: true, data: getOrdersWithItems_("PENDING_VERIFICATION") });
      case "approvedOrders":
        return jsonOut_({ ok: true, data: getOrdersWithItems_("APPROVED") });
      case "searchOrders":
        return jsonOut_({ ok: true, data: handleSearchOrders_(body) });
      case "approveOrder":
        return jsonOut_({ ok: true, data: handleApproveOrder_(body) });
      case "rejectOrder":
        return jsonOut_({ ok: true, data: handleRejectOrder_(body) });
      case "sendReminders":
        return jsonOut_({ ok: true, data: handleSendReminders_() });
      case "analytics":
        return jsonOut_({ ok: true, data: handleAnalytics_() });
      case "getStock":
        return jsonOut_({ ok: true, data: handleGetStock_() });
      case "updateStock":
        return jsonOut_({ ok: true, data: handleUpdateStock_(session, body) });
      case "getSettings":
        return jsonOut_({ ok: true, data: handleGetAdminSettings_() });
      case "updateSettings":
        return jsonOut_({ ok: true, data: handleUpdateSettings_(body) });
      case "runBackup":
        return jsonOut_({ ok: true, data: runDailyBackup() });
      default:
        return jsonOut_({ ok: false, error: "Unknown action: " + action });
    }
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err.message || err) });
  }
}

// ============================================================================
// 3. PUBLIC CATALOG & ORDER SUBMISSION
// ============================================================================

function getPublicConfig_() {
  const settings = getSettingsMap_();
  const products = getProducts_().filter((p) => p.active);
  const discPct = Number(settings.discount_percent || 10);
  const advPct = Number(settings.advance_percent || 20);

  return {
    discount_percent: discPct,
    advance_percent: advPct,
    upi_id: settings.upi_id || "REPLACE_WITH_UPI_ID@bank",
    payee_name: settings.payee_name || "La Isla Bonita",
    event_name: settings.event_name || "Jingle Rock 2026",
    event_date: settings.event_date || "18 December 2026",
    event_location: settings.event_location || "St. John's Medical College and Hospital",
    preorders_open: String(settings.preorders_open || "TRUE").toUpperCase() === "TRUE",
    support_phone: settings.support_phone || "+91 7829000325",
    // NEVER return cost_price publicly!
    products: products.map((p) => ({
      sku: p.sku,
      cake_id: p.cake_id,
      name: p.name,
      size_label: p.size_label,
      original_price: p.original_price,
      discounted_price: round2_(p.original_price * (1 - discPct / 100)),
    })),
  };
}

function handleSubmitOrder_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const settings = getSettingsMap_();
    if (String(settings.preorders_open || "TRUE").toUpperCase() !== "TRUE") {
      throw new Error("Pre-orders are currently closed.");
    }

    const name = String(body.customer_name || "").trim();
    const phone = String(body.customer_phone || "").replace(/\D/g, "");
    const email = String(body.customer_email || "").trim().toLowerCase();
    const notes = String(body.notes || "").trim();
    const upiTxnId = String(body.upi_txn_id || "").trim();
    const screenshotBase64 = String(body.screenshot_base64 || "");
    const screenshotMime = String(body.screenshot_mime || "image/jpeg");
    const itemsIn = Array.isArray(body.items) ? body.items : [];

    if (!name || name.length < 2) throw new Error("Please enter your full name.");
    if (phone.length !== 10) throw new Error("Please enter a valid 10-digit phone number.");
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      throw new Error("Please enter a valid email address.");
    }
    if (itemsIn.length === 0) throw new Error("Your cart is empty.");
    if (!screenshotBase64) throw new Error("Payment screenshot is required.");

    // Authoritative server-side pricing
    const products = getProducts_();
    const prodBySku = {};
    products.forEach((p) => { prodBySku[p.sku] = p; });

    const discPct = Number(settings.discount_percent || 10);
    const advPct = Number(settings.advance_percent || 20);

    let subtotal = 0;
    const validatedItems = [];
    for (let i = 0; i < itemsIn.length; i++) {
      const sku = String(itemsIn[i].sku || "").trim();
      const qty = parseInt(itemsIn[i].qty, 10);
      const prod = prodBySku[sku];
      if (!prod || !prod.active) throw new Error("Invalid item in cart: " + sku);
      if (isNaN(qty) || qty < 1 || qty > 50) throw new Error("Invalid quantity for " + sku);
      const lineTotal = round2_(prod.original_price * qty);
      subtotal = round2_(subtotal + lineTotal);
      validatedItems.push({
        sku: prod.sku,
        product_name: prod.name,
        size_label: prod.size_label,
        qty: qty,
        unit_price: prod.original_price,
        cost_price: prod.cost_price,
        line_total: lineTotal,
      });
    }

    const discountAmount = round2_(subtotal * (discPct / 100));
    const total = round2_(subtotal - discountAmount);
    const advanceAmount = Math.ceil(total * (advPct / 100));
    const balanceAmount = round2_(total - advanceAmount);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const ordersSheet = ss.getSheetByName("Orders");
    const itemsSheet = ss.getSheetByName("OrderItems");
    const existingOrders = sheetToObjects_(ordersSheet);

    // Generate unique Order ID + unique 4-digit Pickup PIN across all non-completed orders
    const orderId = body.client_order_id && /^JR-\d{4,6}$/.test(String(body.client_order_id))
      ? String(body.client_order_id)
      : "JR-" + String(1001 + existingOrders.length);

    const usedPins = {};
    let duplicateFlag = "";
    existingOrders.forEach((o) => {
      if (String(o.status) !== "COMPLETED") {
        usedPins[String(o.pickup_pin)] = true;
      }
      if (upiTxnId && String(o.upi_txn_id || "").toLowerCase() === upiTxnId.toLowerCase()) {
        duplicateFlag = "DUPLICATE_UPI_TXN_ID";
      }
    });

    let pin = "";
    for (let tries = 0; tries < 50; tries++) {
      const candidate = String(Math.floor(1000 + Math.random() * 9000));
      if (!usedPins[candidate]) {
        pin = candidate;
        break;
      }
    }
    if (!pin) throw new Error("Could not generate unique PIN. Please retry.");

    // Upload payment screenshot to Google Drive
    const screenshotUrl = saveScreenshotToDrive_(
      orderId,
      screenshotBase64,
      screenshotMime,
      settings
    );

    const nowIso = new Date().toISOString();

    ordersSheet.appendRow([
      orderId,
      nowIso,
      "PENDING_VERIFICATION",
      pin,
      name,
      phone,
      email,
      notes,
      subtotal,
      discPct,
      discountAmount,
      total,
      advPct,
      advanceAmount,
      balanceAmount,
      upiTxnId,
      screenshotUrl,
      duplicateFlag,
      "",
      "",
      "",
      "",
      "",
      "",
    ]);

    validatedItems.forEach((it) => {
      itemsSheet.appendRow([
        orderId,
        it.sku,
        it.product_name,
        it.size_label,
        it.qty,
        it.unit_price,
        it.cost_price,
        it.line_total,
      ]);
    });

    const orderSummary = {
      order_id: orderId,
      created_at: nowIso,
      status: "PENDING_VERIFICATION",
      pickup_pin: pin,
      customer_name: name,
      customer_phone: phone,
      customer_email: email,
      notes: notes,
      subtotal: subtotal,
      discount_percent: discPct,
      discount_amount: discountAmount,
      total: total,
      advance_percent: advPct,
      advance_amount: advanceAmount,
      balance_amount: balanceAmount,
      upi_txn_id: upiTxnId,
      items: validatedItems.map((i) => ({
        sku: i.sku,
        product_name: i.product_name,
        size_label: i.size_label,
        qty: i.qty,
        unit_price: i.unit_price,
        line_total: i.line_total,
      })),
    };

    // Email 1: Pre-order invoice (reservation received)
    try {
      sendCustomerEmail_("RECEIVED", orderSummary, settings);
    } catch (mailErr) {
      Logger.log("Email 1 failed: " + mailErr);
    }

    // Admin Notification (Suggestion 12)
    if (
      String(settings.admin_notifications_enabled || "TRUE").toUpperCase() === "TRUE" &&
      settings.admin_email &&
      settings.admin_email.indexOf("REPLACE_WITH") === -1
    ) {
      try {
        sendAdminNewOrderAlert_(orderSummary, settings);
      } catch (admErr) {
        Logger.log("Admin alert failed: " + admErr);
      }
    }

    return orderSummary;
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 4. AUTHENTICATION (ADMIN & PICKUP-ONLY STAFF)
// ============================================================================

function handleLogin_(body) {
  const password = String(body.password || "").trim();
  const label = String(body.actor_name || "").trim();
  if (!password) throw new Error("Password or PIN is required.");

  const settings = getSettingsMap_();
  const hash = sha256_(password);

  if (hash === String(settings.admin_password_hash || "")) {
    const token = signToken_("admin", label || "Admin");
    return { token: token, role: "admin", actor_name: label || "Admin" };
  }
  if (hash === String(settings.pickup_password_hash || "")) {
    const token = signToken_("staff", label || "Pickup Team");
    return { token: token, role: "staff", actor_name: label || "Pickup Team" };
  }

  throw new Error("Incorrect password or PIN.");
}

// ============================================================================
// 5. PICKUP COUNTER (STRICT SERVER-SIDE ROLE ISOLATION FOR STAFF!)
// ============================================================================

function maskPhone_(phone) {
  const clean = String(phone || "").replace(/\D/g, "");
  if (clean.length < 4) return "******";
  return "******" + clean.slice(-4);
}

function handleStaffApprovedList_(session) {
  // Returns ONLY APPROVED orders; for staff, masks phone and strips screenshots/txn/costs!
  const approved = getOrdersWithItems_("APPROVED");
  return approved.map((o) => ({
    order_id: o.order_id,
    customer_name: o.customer_name,
    customer_phone: session.role === "admin" ? o.customer_phone : maskPhone_(o.customer_phone),
    total: o.total,
    advance_amount: o.advance_amount,
    balance_amount: o.balance_amount,
    items: o.items.map((it) => ({
      sku: it.sku,
      product_name: it.product_name,
      size_label: it.size_label,
      qty: it.qty,
    })),
  }));
}

function handlePickupLookup_(session, body) {
  // Rate-limit PIN lookups to prevent brute force
  const cache = CacheService.getScriptCache();
  const rateKey = "pin_rl_" + session.role + "_" + session.actor;
  const attempts = parseInt(cache.get(rateKey) || "0", 10);
  if (attempts >= 20) {
    throw new Error("Too many PIN attempts. Please wait a few minutes.");
  }
  cache.put(rateKey, String(attempts + 1), 300);

  const pin = String(body.pin || "").replace(/\D/g, "");
  if (pin.length !== 4) {
    return { found: false, message: "Enter a 4-digit pickup PIN." };
  }

  const all = getOrdersWithItems_(null);
  const match = all.find((o) => String(o.pickup_pin) === pin && String(o.status) !== "COMPLETED")
    || all.find((o) => String(o.pickup_pin) === pin);

  // CRITICAL SECURITY RULE: Staff can NEVER see non-approved orders!
  if (!match || (session.role !== "admin" && String(match.status) !== "APPROVED")) {
    return {
      found: false,
      message: "No approved order found for this PIN. Please check with admin.",
    };
  }

  // Strip sensitive fields for staff
  return {
    found: true,
    order: {
      order_id: match.order_id,
      status: match.status,
      pickup_pin: match.pickup_pin,
      customer_name: match.customer_name,
      customer_phone: session.role === "admin" ? match.customer_phone : maskPhone_(match.customer_phone),
      total: match.total,
      advance_amount: match.advance_amount,
      balance_amount: match.balance_amount,
      items: match.items.map((it) => ({
        sku: it.sku,
        product_name: it.product_name,
        size_label: it.size_label,
        qty: it.qty,
        unit_price: it.unit_price,
        line_total: it.line_total,
      })),
    },
  };
}

function handleCompletePickup_(session, body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const orderId = String(body.order_id || "").trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const ordersSheet = ss.getSheetByName("Orders");
    const rowIdx = findOrderRowIndex_(ordersSheet, orderId);
    if (rowIdx === -1) throw new Error("Order not found.");

    const order = getOrdersWithItems_(null).find((o) => o.order_id === orderId);
    if (!order) throw new Error("Order not found.");

    if (order.status === "COMPLETED") {
      throw new Error("This order was already collected and completed.");
    }
    if (session.role !== "admin" && order.status !== "APPROVED") {
      throw new Error("Only approved orders can be completed at pickup.");
    }

    // Deduct stock ONLY here at pickup + write StockLog rows
    const prodSheet = ss.getSheetByName("Products");
    const logSheet = ss.getSheetByName("StockLog");
    const prodData = prodSheet.getDataRange().getValues();
    const nowIso = new Date().toISOString();

    order.items.forEach((it) => {
      for (let r = 1; r < prodData.length; r++) {
        if (String(prodData[r][0]) === String(it.sku)) {
          const curStock = Number(prodData[r][6] || 0);
          const nextStock = Math.max(0, curStock - Number(it.qty));
          prodSheet.getRange(r + 1, 7).setValue(nextStock);
          prodData[r][6] = nextStock;
          logSheet.appendRow([
            nowIso,
            it.sku,
            -Number(it.qty),
            nextStock,
            "Pickup completed",
            orderId,
            session.actor + " (" + session.role + ")",
          ]);
          break;
        }
      }
    });

    // Mark COMPLETED (col 3 = status, col 22 = completed_at, col 23 = completed_by)
    ordersSheet.getRange(rowIdx, 3).setValue("COMPLETED");
    ordersSheet.getRange(rowIdx, 22).setValue(nowIso);
    ordersSheet.getRange(rowIdx, 23).setValue(session.actor + " (" + session.role + ")");

    // Email 4: Final PAID IN FULL invoice
    const settings = getSettingsMap_();
    order.status = "COMPLETED";
    order.completed_at = nowIso;
    try {
      sendCustomerEmail_("COMPLETED", order, settings);
    } catch (e) {
      Logger.log("Final invoice email failed: " + e);
    }

    return { ok: true, order_id: orderId, status: "COMPLETED" };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 6. ADMIN ENDPOINTS (DASHBOARD, APPROVALS, SEARCH, REMINDERS, ANALYTICS, STOCK, BACKUP)
// ============================================================================

function handleAdminDashboard_() {
  const orders = getOrdersWithItems_(null);
  const products = getProducts_();

  const counts = {
    total: orders.length,
    pending: 0,
    approved: 0,
    completed: 0,
    rejected: 0,
  };
  let advancesCollected = 0;
  let expectedBalance = 0;
  let totalExpected = 0;
  const committedBySku = {};

  orders.forEach((o) => {
    if (o.status === "PENDING_VERIFICATION") counts.pending++;
    else if (o.status === "APPROVED") {
      counts.approved++;
      advancesCollected = round2_(advancesCollected + Number(o.advance_amount || 0));
      expectedBalance = round2_(expectedBalance + Number(o.balance_amount || 0));
      totalExpected = round2_(totalExpected + Number(o.total || 0));
      o.items.forEach((it) => {
        committedBySku[it.sku] = (committedBySku[it.sku] || 0) + Number(it.qty);
      });
    } else if (o.status === "COMPLETED") {
      counts.completed++;
      advancesCollected = round2_(advancesCollected + Number(o.advance_amount || 0));
      totalExpected = round2_(totalExpected + Number(o.total || 0));
    } else if (o.status === "REJECTED") {
      counts.rejected++;
    }
  });

  const skuReadiness = products.map((p) => ({
    sku: p.sku,
    name: p.name,
    size_label: p.size_label,
    committed: committedBySku[p.sku] || 0,
    stock_qty: p.stock_qty,
    shortfall: Math.max(0, (committedBySku[p.sku] || 0) - p.stock_qty),
  }));

  return {
    counts: counts,
    revenue: {
      advances_collected: advancesCollected,
      expected_balance: expectedBalance,
      total_expected: totalExpected,
    },
    sku_readiness: skuReadiness,
  };
}

function handleApproveOrder_(body) {
  const orderId = String(body.order_id || "").trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Orders");
  const rowIdx = findOrderRowIndex_(sheet, orderId);
  if (rowIdx === -1) throw new Error("Order not found.");

  const nowIso = new Date().toISOString();
  sheet.getRange(rowIdx, 3).setValue("APPROVED");
  sheet.getRange(rowIdx, 19).setValue(nowIso);

  const order = getOrdersWithItems_(null).find((o) => o.order_id === orderId);
  if (order) {
    try {
      sendCustomerEmail_("APPROVED", order, getSettingsMap_());
    } catch (e) {
      Logger.log("Approval email failed: " + e);
    }
  }
  return { order_id: orderId, status: "APPROVED" };
}

function handleRejectOrder_(body) {
  const orderId = String(body.order_id || "").trim();
  const reason = String(body.reason || "Payment could not be verified").trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Orders");
  const rowIdx = findOrderRowIndex_(sheet, orderId);
  if (rowIdx === -1) throw new Error("Order not found.");

  const nowIso = new Date().toISOString();
  sheet.getRange(rowIdx, 3).setValue("REJECTED");
  sheet.getRange(rowIdx, 20).setValue(nowIso);
  sheet.getRange(rowIdx, 21).setValue(reason);

  const order = getOrdersWithItems_(null).find((o) => o.order_id === orderId);
  if (order) {
    order.reject_reason = reason;
    try {
      sendCustomerEmail_("REJECTED", order, getSettingsMap_());
    } catch (e) {
      Logger.log("Rejection email failed: " + e);
    }
  }
  return { order_id: orderId, status: "REJECTED" };
}

function handleSearchOrders_(body) {
  const q = String(body.query || "").trim().toLowerCase();
  const all = getOrdersWithItems_(null);
  if (!q) return all;
  return all.filter((o) => {
    return (
      String(o.order_id || "").toLowerCase().indexOf(q) >= 0 ||
      String(o.customer_name || "").toLowerCase().indexOf(q) >= 0 ||
      String(o.customer_phone || "").toLowerCase().indexOf(q) >= 0 ||
      String(o.pickup_pin || "").toLowerCase().indexOf(q) >= 0
    );
  });
}

function handleSendReminders_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Orders");
  const settings = getSettingsMap_();
  const approved = getOrdersWithItems_("APPROVED");
  let sent = 0;
  let skipped = 0;

  approved.forEach((o) => {
    if (o.reminder_sent_at) {
      skipped++;
      return;
    }
    const rowIdx = findOrderRowIndex_(sheet, o.order_id);
    if (rowIdx === -1) return;
    try {
      sendReminderEmail_(o, settings);
      sheet.getRange(rowIdx, 24).setValue(new Date().toISOString());
      sent++;
    } catch (e) {
      Logger.log("Reminder failed for " + o.order_id + ": " + e);
    }
  });

  return { sent: sent, skipped: skipped };
}

/** Optional 17 Dec Apps Script time trigger */
function sendScheduledReminders() {
  return handleSendReminders_();
}

function handleAnalytics_() {
  const orders = getOrdersWithItems_(null);
  const products = getProducts_();
  const prodBySku = {};
  products.forEach((p) => { prodBySku[p.sku] = p; });

  let approvedOrDone = 0;
  let rejected = 0;
  let totalRevenue = 0;
  let totalCost = 0;
  const byCake = { plum: { units: 0, revenue: 0 }, wine: { units: 0, revenue: 0 } };
  const bySize = { "250g": 0, "500g": 0, "1kg": 0 };
  const bySku = {};
  const byDay = {};

  products.forEach((p) => {
    bySku[p.sku] = {
      sku: p.sku,
      name: p.name,
      size_label: p.size_label,
      units: 0,
      revenue: 0,
      cost: 0,
      profit: 0,
    };
  });

  orders.forEach((o) => {
    if (o.status === "REJECTED") rejected++;
    if (o.status !== "APPROVED" && o.status !== "COMPLETED") return;

    approvedOrDone++;
    totalRevenue = round2_(totalRevenue + Number(o.total || 0));
    const dayKey = String(o.created_at || "").slice(0, 10) || "Unknown";
    byDay[dayKey] = (byDay[dayKey] || 0) + 1;

    const discFactor = 1 - Number(o.discount_percent || 10) / 100;

    o.items.forEach((it) => {
      const qty = Number(it.qty || 0);
      const netRev = round2_(Number(it.line_total || 0) * discFactor);
      const unitCost = Number(it.cost_price || (prodBySku[it.sku] ? prodBySku[it.sku].cost_price : 0));
      const cogs = round2_(unitCost * qty);
      totalCost = round2_(totalCost + cogs);

      if (bySku[it.sku]) {
        bySku[it.sku].units += qty;
        bySku[it.sku].revenue = round2_(bySku[it.sku].revenue + netRev);
        bySku[it.sku].cost = round2_(bySku[it.sku].cost + cogs);
        bySku[it.sku].profit = round2_(bySku[it.sku].revenue - bySku[it.sku].cost);
      }

      const cakeId = prodBySku[it.sku] ? prodBySku[it.sku].cake_id : (it.sku.indexOf("PLUM") === 0 ? "plum" : "wine");
      byCake[cakeId].units += qty;
      byCake[cakeId].revenue = round2_(byCake[cakeId].revenue + netRev);

      if (it.sku.indexOf("250") >= 0) bySize["250g"] += qty;
      else if (it.sku.indexOf("500") >= 0) bySize["500g"] += qty;
      else if (it.sku.indexOf("1KG") >= 0) bySize["1kg"] += qty;
    });
  });

  const decided = approvedOrDone + rejected;
  const totalProfit = round2_(totalRevenue - totalCost);

  return {
    total_orders: orders.length,
    approved_or_completed: approvedOrDone,
    rejected: rejected,
    approval_rate: decided > 0 ? round2_((approvedOrDone / decided) * 100) : 0,
    rejection_rate: decided > 0 ? round2_((rejected / decided) * 100) : 0,
    avg_order_value: approvedOrDone > 0 ? round2_(totalRevenue / approvedOrDone) : 0,
    total_revenue: totalRevenue,
    total_cost: totalCost,
    total_profit: totalProfit,
    by_cake: byCake,
    by_size: bySize,
    by_sku: Object.keys(bySku).map((k) => bySku[k]),
    orders_per_day: Object.keys(byDay).sort().map((d) => ({ date: d, count: byDay[d] })),
  };
}

function handleGetStock_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const logs = sheetToObjects_(ss.getSheetByName("StockLog")).reverse().slice(0, 100);
  return {
    products: getProducts_(),
    logs: logs,
  };
}

function handleUpdateStock_(session, body) {
  const sku = String(body.sku || "").trim();
  const newQty = parseInt(body.stock_qty, 10);
  const reason = String(body.reason || "Admin stock update").trim();
  if (!sku || isNaN(newQty) || newQty < 0) throw new Error("Invalid SKU or stock quantity.");

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const prodSheet = ss.getSheetByName("Products");
  const logSheet = ss.getSheetByName("StockLog");
  const rows = prodSheet.getDataRange().getValues();

  for (let r = 1; r < rows.length; r++) {
    if (String(rows[r][0]) === sku) {
      const oldQty = Number(rows[r][6] || 0);
      prodSheet.getRange(r + 1, 7).setValue(newQty);
      logSheet.appendRow([
        new Date().toISOString(),
        sku,
        newQty - oldQty,
        newQty,
        reason,
        "",
        session.actor,
      ]);
      return { sku: sku, stock_qty: newQty };
    }
  }
  throw new Error("SKU not found: " + sku);
}

function handleGetAdminSettings_() {
  const map = getSettingsMap_();
  delete map.admin_password_hash;
  delete map.pickup_password_hash;
  return map;
}

function handleUpdateSettings_(body) {
  const allowed = [
    "discount_percent",
    "advance_percent",
    "upi_id",
    "payee_name",
    "event_name",
    "event_date",
    "event_location",
    "preorders_open",
    "admin_email",
    "admin_notifications_enabled",
    "support_phone",
    "site_url",
  ];
  const patch = body.settings || {};
  allowed.forEach((k) => {
    if (patch[k] !== undefined) {
      setSetting_(k, String(patch[k]));
    }
  });
  return handleGetAdminSettings_();
}

/** Nightly trigger + manual Admin Backup Now button (Suggestion 14) */
function runDailyBackup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const settings = getSettingsMap_();
  const folder = getOrCreateDriveFolder_(
    settings.drive_backups_folder_id,
    "La Isla Bonita Backups",
    "drive_backups_folder_id"
  );

  const stamp = Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
  const tabs = ["Orders", "OrderItems", "StockLog"];
  const blobs = [];

  tabs.forEach((tabName) => {
    const sh = ss.getSheetByName(tabName);
    if (!sh) return;
    const csv = sheetToCsv_(sh);
    const filename = stamp + "_" + tabName + ".csv";
    const file = folder.createFile(filename, csv, MimeType.CSV);
    blobs.push(file.getBlob());
  });

  if (settings.admin_email && settings.admin_email.indexOf("REPLACE_WITH") === -1) {
    GmailApp.sendEmail(
      settings.admin_email,
      "La Isla Bonita Pre-Order Daily Backup — " + stamp,
      "Attached are today's Orders, OrderItems, and StockLog CSV backups.",
      { name: "La Isla Bonita", attachments: blobs }
    );
  }

  return { date: stamp, files_created: blobs.length, folder_url: folder.getUrl() };
}

// ============================================================================
// 7. EMAIL TEMPLATES (ALL 4 INVOICES + REMINDER + ADMIN ALERT)
// ============================================================================

function buildItemsTableHtml_(items) {
  return items
    .map(
      (i) =>
        '<tr><td style="padding:8px 0;border-bottom:1px solid #eee;"><strong>' +
        esc_(i.product_name) +
        '</strong><br/><span style="font-size:12px;color:#666;">' +
        esc_(i.size_label) +
        " × " +
        i.qty +
        '</span></td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;font-weight:bold;">₹' +
        Number(i.line_total).toLocaleString("en-IN") +
        "</td></tr>"
    )
    .join("");
}

function sendCustomerEmail_(type, order, settings) {
  const eventLine =
    (settings.event_date || "18 December 2026") +
    " • " +
    (settings.event_name || "Jingle Rock 2026") +
    " • " +
    (settings.event_location || "St. John's Medical College and Hospital");

  let subject = "";
  let badgeHtml = "";
  let intro = "";

  if (type === "RECEIVED") {
    subject = "Your La Isla Bonita pre-order #" + order.order_id + ", reservation received";
    badgeHtml =
      '<div style="display:inline-block;padding:6px 14px;border-radius:999px;background:#FEF3C7;color:#92400E;font-weight:bold;font-size:12px;">⏳ Payment Verification Pending</div>';
    intro =
      "Thank you for pre-ordering Marcelino's Festive Cakes! We've received your reservation screenshot. <strong>Your payment is subject to verification</strong> and you will get a confirmation email once approved.";
  } else if (type === "APPROVED") {
    subject = "✅ Your La Isla Bonita pre-order #" + order.order_id + " is confirmed!";
    badgeHtml =
      '<div style="display:inline-block;padding:6px 14px;border-radius:999px;background:#DCFCE7;color:#166534;font-weight:bold;font-size:12px;">✅ Confirmed & Reserved</div>';
    intro =
      "Great news! Your Festive Reservation Advance has been verified and your cakes are locked in. Bring your 4-digit Pickup PIN to our stall on <strong>" +
      esc_(eventLine) +
      "</strong>.";
  } else if (type === "REJECTED") {
    subject = "Action needed on your La Isla Bonita pre-order #" + order.order_id;
    badgeHtml =
      '<div style="display:inline-block;padding:6px 14px;border-radius:999px;background:#FEE2E2;color:#991B1B;font-weight:bold;font-size:12px;">❌ Payment Verification Issue</div>';
    intro =
      "We could not verify your payment screenshot for order <strong>" +
      esc_(order.order_id) +
      "</strong>.<br/><strong>Reason:</strong> " +
      esc_(order.reject_reason || "Screenshot unclear or amount mismatch") +
      "<br/><br/>Please reply to this email or WhatsApp us at <strong>" +
      esc_(settings.support_phone || "+91 7829000325") +
      "</strong> with the correct payment screenshot so we can confirm your cakes.";
  } else {
    subject = "PAID IN FULL — Your La Isla Bonita Invoice #" + order.order_id;
    badgeHtml =
      '<div style="display:inline-block;padding:6px 14px;border-radius:999px;background:#166534;color:#FFFFFF;font-weight:bold;font-size:12px;">✅ PAID IN FULL</div>';
    intro =
      "Merry Christmas! Thank you for picking up your order at our stall. Here is your final paid-in-full invoice.";
  }

  const pinBlock =
    type === "REJECTED"
      ? ""
      : '<div style="text-align:center;background:#5C1F24;color:#FDF9F3;border-radius:14px;padding:16px;margin:16px 0;"><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4A15A;">YOUR 4-DIGIT PICKUP PIN</div><div style="font-size:38px;font-weight:900;letter-spacing:10px;margin:6px 0;">' +
        esc_(order.pickup_pin) +
        '</div><div style="font-size:12px;color:#FDF9F3;">📍 ' +
        esc_(eventLine) +
        "</div></div>";

  const html =
    '<div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;padding:24px;background:#FDF9F3;border:1px solid #E5D6C1;border-radius:14px;color:#2C1810;">' +
    '<div style="text-align:center;border-bottom:1px solid #E5D6C1;padding-bottom:12px;margin-bottom:16px;">' +
    '<h2 style="margin:0;color:#5C1F24;">Marcelino\'s Festive Cakes</h2>' +
    '<div style="font-family:sans-serif;font-size:12px;color:#17594A;font-weight:bold;">by La Isla Bonita · A Dad\'s Love in Every Bite</div>' +
    '<div style="margin-top:10px;">' + badgeHtml + "</div></div>" +
    '<p style="font-family:sans-serif;font-size:14px;">Hi ' + esc_(order.customer_name) + ",</p>" +
    '<p style="font-family:sans-serif;font-size:14px;line-height:1.6;">' + intro + "</p>" +
    pinBlock +
    '<table style="width:100%;border-collapse:collapse;font-family:sans-serif;font-size:13px;margin-top:14px;">' +
    buildItemsTableHtml_(order.items) +
    "</table>" +
    '<table style="width:100%;font-family:sans-serif;font-size:13px;margin-top:12px;">' +
    '<tr><td>Original Total</td><td style="text-align:right;">₹' + Number(order.subtotal).toLocaleString("en-IN") + "</td></tr>" +
    '<tr style="color:#166534;"><td>Pre-Order Discount (' + order.discount_percent + '%)</td><td style="text-align:right;">-₹' + Number(order.discount_amount).toLocaleString("en-IN") + "</td></tr>" +
    '<tr style="font-weight:bold;font-size:15px;"><td>Order Total</td><td style="text-align:right;">₹' + Number(order.total).toLocaleString("en-IN") + "</td></tr>" +
    '<tr><td>Festive Reservation Advance (' + order.advance_percent + '%)</td><td style="text-align:right;">₹' + Number(order.advance_amount).toLocaleString("en-IN") + "</td></tr>" +
    '<tr style="font-weight:bold;color:#991B1B;"><td>' + (type === "COMPLETED" ? "Balance Paid at Pickup" : "Balance Due at Pickup") + '</td><td style="text-align:right;">₹' + Number(order.balance_amount).toLocaleString("en-IN") + "</td></tr>" +
    "</table>" +
    '<p style="font-family:sans-serif;font-size:12px;color:#666;text-align:center;margin-top:20px;">Merry Christmas from La Isla Bonita &amp; Marcelino\'s! 🎄</p>' +
    "</div>";

  GmailApp.sendEmail(order.customer_email, subject, "View this email in HTML.", {
    name: "La Isla Bonita",
    htmlBody: html,
  });
}

function sendReminderEmail_(order, settings) {
  const html =
    '<div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;padding:24px;background:#FDF9F3;border:1px solid #E5D6C1;border-radius:14px;color:#2C1810;">' +
    '<h2 style="margin:0 0 8px 0;color:#5C1F24;">🎄 Pickup Reminder — Tomorrow!</h2>' +
    '<p style="font-family:sans-serif;font-size:14px;">Hi ' + esc_(order.customer_name) + ",</p>" +
    '<p style="font-family:sans-serif;font-size:14px;">Your <strong>Marcelino\'s Festive Cakes</strong> pre-order (<strong>' + esc_(order.order_id) + "</strong>) will be waiting for you at:</p>" +
    '<p style="font-family:sans-serif;font-size:14px;font-weight:bold;color:#17594A;">📍 18 Dec • La Isla Bonita stall • Jingle Rock 2026 • St. John\'s Medical College and Hospital</p>' +
    '<div style="text-align:center;background:#5C1F24;color:#FDF9F3;border-radius:14px;padding:16px;margin:16px 0;"><div style="font-size:11px;letter-spacing:2px;color:#D4A15A;">PICKUP PIN</div><div style="font-size:36px;font-weight:900;letter-spacing:10px;">' + esc_(order.pickup_pin) + "</div></div>" +
    '<p style="font-family:sans-serif;font-size:14px;"><strong>Balance payable at stall:</strong> ₹' + Number(order.balance_amount).toLocaleString("en-IN") + "</p>" +
    "</div>";

  GmailApp.sendEmail(
    order.customer_email,
    "Reminder: Pick up your La Isla Bonita cake order tomorrow! (PIN: " + order.pickup_pin + ")",
    "Pickup PIN: " + order.pickup_pin + ", Balance: Rs." + order.balance_amount,
    { name: "La Isla Bonita", htmlBody: html }
  );
}

function sendAdminNewOrderAlert_(order, settings) {
  const adminUrl = (settings.site_url || "").replace(/\/$/, "") + "/admin";
  const html =
    '<div style="font-family:sans-serif;padding:16px;">' +
    "<h3>🎄 New Pre-Order: " + esc_(order.order_id) + "</h3>" +
    "<p><strong>Customer:</strong> " + esc_(order.customer_name) + " (" + esc_(order.customer_phone) + ")</p>" +
    "<p><strong>Total:</strong> ₹" + order.total + " · <strong>Advance Paid:</strong> ₹" + order.advance_amount + "</p>" +
    '<p><a href="' + esc_(adminUrl) + '" style="display:inline-block;padding:10px 16px;background:#5C1F24;color:#fff;border-radius:8px;text-decoration:none;font-weight:bold;">Open Pending Approvals →</a></p>' +
    "</div>";

  GmailApp.sendEmail(
    settings.admin_email,
    "New Pre-Order " + order.order_id + " — " + order.customer_name + " (₹" + order.advance_amount + " advance)",
    "New pre-order from " + order.customer_name,
    { name: "La Isla Bonita Alerts", htmlBody: html }
  );
}

// ============================================================================
// 8. INTERNAL UTILITIES (SHEETS, DRIVE, HMAC TOKENS, CRYPTO)
// ============================================================================

function ensureSheet_(ss, name, headers, seedRows) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    if (seedRows && seedRows.length > 0) {
      seedRows.forEach((r) => sh.appendRow(r));
    }
  }
  return sh;
}

function sheetToObjects_(sheet) {
  const vals = sheet.getDataRange().getValues();
  if (vals.length < 2) return [];
  const headers = vals[0].map((h) => String(h).trim());
  const out = [];
  for (let r = 1; r < vals.length; r++) {
    if (!vals[r][0] && vals[r][0] !== 0) continue;
    const obj = {};
    headers.forEach((h, c) => { obj[h] = vals[r][c]; });
    out.push(obj);
  }
  return out;
}

function getProducts_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return sheetToObjects_(ss.getSheetByName("Products")).map((p) => ({
    sku: String(p.sku),
    cake_id: String(p.cake_id),
    name: String(p.name),
    size_label: String(p.size_label),
    original_price: Number(p.original_price || 0),
    cost_price: Number(p.cost_price || 0),
    stock_qty: Number(p.stock_qty || 0),
    active: String(p.active).toUpperCase() !== "FALSE",
  }));
}

function getOrdersWithItems_(statusFilter) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orders = sheetToObjects_(ss.getSheetByName("Orders"));
  const items = sheetToObjects_(ss.getSheetByName("OrderItems"));
  const byOrder = {};
  items.forEach((it) => {
    const id = String(it.order_id);
    if (!byOrder[id]) byOrder[id] = [];
    byOrder[id].push(it);
  });

  return orders
    .filter((o) => !statusFilter || String(o.status) === statusFilter)
    .map((o) => {
      o.items = byOrder[String(o.order_id)] || [];
      return o;
    })
    .reverse();
}

function findOrderRowIndex_(sheet, orderId) {
  const vals = sheet.getDataRange().getValues();
  for (let r = 1; r < vals.length; r++) {
    if (String(vals[r][0]) === String(orderId)) return r + 1;
  }
  return -1;
}

function getSettingsMap_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = sheetToObjects_(ss.getSheetByName("Settings"));
  const map = {};
  rows.forEach((r) => { map[String(r.key)] = String(r.value); });
  return map;
}

function setSetting_(key, value) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Settings");
  const vals = sheet.getDataRange().getValues();
  for (let r = 1; r < vals.length; r++) {
    if (String(vals[r][0]) === key) {
      sheet.getRange(r + 1, 2).setValue(value);
      return;
    }
  }
  sheet.appendRow([key, value]);
}

function getOrCreateDriveFolder_(existingId, folderName, settingKey) {
  if (existingId) {
    try {
      return DriveApp.getFolderById(existingId);
    } catch (e) {
      // fall through
    }
  }
  const it = DriveApp.getFoldersByName(folderName);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(folderName);
  setSetting_(settingKey, folder.getId());
  return folder;
}

function saveScreenshotToDrive_(orderId, base64, mimeType, settings) {
  const cleanB64 = base64.indexOf(",") >= 0 ? base64.split(",")[1] : base64;
  const bytes = Utilities.base64Decode(cleanB64);
  const ext = mimeType.indexOf("png") >= 0 ? "png" : "jpg";
  const blob = Utilities.newBlob(bytes, mimeType, orderId + "_payment." + ext);
  const folder = getOrCreateDriveFolder_(
    settings.drive_screenshots_folder_id,
    "La Isla Bonita Pre-Order Screenshots",
    "drive_screenshots_folder_id"
  );
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return "https://drive.google.com/uc?export=view&id=" + file.getId();
}

function sheetToCsv_(sheet) {
  const vals = sheet.getDataRange().getValues();
  return vals
    .map((row) =>
      row
        .map((cell) => '"' + String(cell === null || cell === undefined ? "" : cell).replace(/"/g, '""') + '"')
        .join(",")
    )
    .join("\n");
}

function getTokenSecret_() {
  const props = PropertiesService.getScriptProperties();
  let sec = props.getProperty(TOKEN_SECRET_PROP);
  if (!sec) {
    sec = Utilities.getUuid() + "-" + Utilities.getUuid();
    props.setProperty(TOKEN_SECRET_PROP, sec);
  }
  return sec;
}

function signToken_(role, actor) {
  const payload = JSON.stringify({
    role: role,
    actor: actor,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  });
  const p64 = Utilities.base64EncodeWebSafe(payload);
  const sig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(p64, getTokenSecret_())
  );
  return p64 + "." + sig;
}

function verifyToken_(token) {
  if (!token || String(token).indexOf(".") === -1) return null;
  const parts = String(token).split(".");
  if (parts.length !== 2) return null;
  const expected = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(parts[0], getTokenSecret_())
  );
  if (parts[1] !== expected) return null;
  try {
    const parsed = JSON.parse(
      Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString()
    );
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function sha256_(str) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str);
  return bytes.map((b) => ("0" + (b & 0xff).toString(16)).slice(-2)).join("");
}

function round2_(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function esc_(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
