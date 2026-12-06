import React, { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  ShoppingBag,
  Plus,
  Minus,
  ArrowRight,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  Upload,
  Sparkles,
  Download,
  MapPin,
  Moon,
  Sun,
  AlertTriangle,
} from "lucide-react";
import {
  ALL_VARIANTS,
  buildUpiLink,
  CAKES_CATALOG,
  calculatePricing,
  formatINR,
  round2,
  type CakeProduct,
} from "../config/catalog";
import { callApi, type PublicConfig } from "../lib/api";

const EVENT_MAPS_URL = "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7";
const WHATSAPP_SUPPORT_NUMBER = "917829000325";

type Step = "catalog" | "cart" | "checkout" | "pay" | "done";

interface ConfirmedOrder {
  order_id: string;
  pickup_pin: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  subtotal: number;
  discount_percent: number;
  discount_amount: number;
  total: number;
  advance_percent: number;
  advance_amount: number;
  balance_amount: number;
  approval_status?: string;
  razorpay_payment_id?: string;
  items: {
    sku: string;
    product_name: string;
    size_label: string;
    qty: number;
    unit_price: number;
    line_total: number;
  }[];
}

interface RazorpayCheckoutResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window !== "undefined" && window.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

const CART_KEY = "lib_jr2026_cart_v1";

function compressImageToDataUrl(file: File): Promise<{ base64: string; mime: string }> {
  return new Promise((resolve, reject) => {
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error("Image is too large (max 12 MB)."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const maxDim = 1200;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas unavailable."));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        resolve({ base64: dataUrl, mime: "image/jpeg" });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function downloadPrintableInvoice(order: ConfirmedOrder, config: PublicConfig) {
  const win = window.open("", "_blank", "width=720,height=900");
  if (!win) return;
  const rows = order.items
    .map(
      (i) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;"><strong>${i.product_name}</strong><br/><small style="color:#666;">${i.size_label} × ${i.qty}</small></td><td style="text-align:right;padding:8px 0;border-bottom:1px solid #eee;">${formatINR(i.line_total)}</td></tr>`
    )
    .join("");
  win.document.write(`<!doctype html><html><head><title>Invoice ${order.order_id}</title></head>
  <body style="font-family:Georgia,serif;max-width:600px;margin:24px auto;padding:24px;color:#261614;background:#fff;">
    <div style="text-align:center;border-bottom:2px solid #5c1f24;padding-bottom:12px;">
      <h1 style="margin:0;color:#5c1f24;">Marcelino's Festive Cakes</h1>
      <div style="font-family:sans-serif;font-size:12px;color:#1e5945;font-weight:bold;">by La Isla Bonita · A Dad's Love in Every Bite</div>
      <div style="font-family:sans-serif;font-size:12px;margin-top:6px;">Pre-Order Invoice #${order.order_id}</div>
    </div>
    <div style="text-align:center;background:#5c1f24;color:#fdf8f0;padding:14px;border-radius:12px;margin:16px 0;">
      <div style="font-family:sans-serif;font-size:11px;letter-spacing:2px;color:#c9963b;">4-DIGIT PICKUP PIN</div>
      <div style="font-family:monospace;font-size:36px;font-weight:900;letter-spacing:10px;">${order.pickup_pin}</div>
      <div style="font-family:sans-serif;font-size:12px;">📍 ${config.event_date} • ${config.event_name} • ${config.event_location}</div>
    </div>
    <p style="font-family:sans-serif;font-size:13px;"><strong>Customer:</strong> ${order.customer_name} (${order.customer_phone}) · ${order.customer_email}</p>
    <table style="width:100%;border-collapse:collapse;font-family:sans-serif;font-size:13px;">${rows}</table>
    <table style="width:100%;font-family:sans-serif;font-size:13px;margin-top:14px;">
      <tr><td>Original Total</td><td style="text-align:right;">${formatINR(order.subtotal)}</td></tr>
      <tr style="color:#1e5945;"><td>${order.discount_percent}% Pre-Order Discount</td><td style="text-align:right;">-${formatINR(order.discount_amount)}</td></tr>
      <tr style="font-weight:bold;font-size:15px;"><td>Total</td><td style="text-align:right;">${formatINR(order.total)}</td></tr>
      <tr><td>Festive Reservation Advance (${order.advance_percent}%)</td><td style="text-align:right;">${formatINR(order.advance_amount)}</td></tr>
      <tr style="font-weight:bold;color:#7d1e2b;"><td>Balance Due at Pickup</td><td style="text-align:right;">${formatINR(order.balance_amount)}</td></tr>
    </table>
    <p style="font-family:sans-serif;font-size:11px;color:#666;text-align:center;margin-top:20px;">Bring your PIN on 18 Dec to collect your order at Jingle Rock 2026.</p>
    <script>window.onload=function(){window.print();};</script>
  </body></html>`);
  win.document.close();
}

export function CustomerFlow({
  config,
  darkMode,
  onToggleDark,
}: {
  config: PublicConfig;
  darkMode: boolean;
  onToggleDark: () => void;
}) {
  const [step, setStep] = useState<Step>("catalog");
  const [cart, setCart] = useState<Record<string, number>>(() => {
    try {
      const raw = window.localStorage.getItem(CART_KEY);
      return raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      return {};
    }
  });

  // Persist cart in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore
    }
  }, [cart]);

  // Cake card photo index & expanded description state
  const [photoIdx, setPhotoIdx] = useState<Record<string, number>>({
    plum: 0,
    wine: 0,
  });
  const [expandedDesc, setExpandedDesc] = useState<Record<string, boolean>>({});

  // Checkout details
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  // Payment step
  const [draftOrderId] = useState(
    () => `JR-${Math.floor(1000 + Math.random() * 9000)}`
  );
  const [qrUrl, setQrUrl] = useState("");
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [upiTxnId, setUpiTxnId] = useState("");
  const [screenshotPreview, setScreenshotPreview] = useState<string>("");
  const [screenshotMime, setScreenshotMime] = useState<string>("image/jpeg");
  const [pickupAgreed, setPickupAgreed] = useState(false);
  const [showManualUpi, setShowManualUpi] = useState(false);
  const [rzpLoading, setRzpLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Confirmation
  const [confirmed, setConfirmed] = useState<ConfirmedOrder | null>(null);
  const [activePolicy, setActivePolicy] = useState<
    null | "contact" | "terms" | "privacy" | "refund" | "shipping"
  >(null);
  const cakeRefs = useRef<Record<string, HTMLElement | null>>({});

  // Dynamic price override from Google Sheet config if loaded
  const priceBySku = useMemo(() => {
    const map: Record<string, number> = {};
    ALL_VARIANTS.forEach((v) => {
      map[v.sku] = v.originalPrice;
    });
    config.products.forEach((p) => {
      if (p.original_price > 0) map[p.sku] = p.original_price;
    });
    return map;
  }, [config.products]);

  const cartLines = useMemo(() => {
    return ALL_VARIANTS.filter((v) => (cart[v.sku] || 0) > 0).map((v) => {
      const qty = cart[v.sku] || 0;
      const origUnit = priceBySku[v.sku] ?? v.originalPrice;
      const discUnit = round2(origUnit * (1 - config.discount_percent / 100));
      return {
        ...v,
        qty,
        origUnit,
        discUnit,
        origLine: round2(origUnit * qty),
        discLine: round2(discUnit * qty),
      };
    });
  }, [cart, priceBySku, config.discount_percent]);

  const totalItems = cartLines.reduce((s, l) => s + l.qty, 0);
  const rawSubtotal = cartLines.reduce((s, l) => s + l.origLine, 0);
  const pricing = useMemo(
    () =>
      calculatePricing(
        rawSubtotal,
        config.discount_percent,
        config.advance_percent
      ),
    [rawSubtotal, config.discount_percent, config.advance_percent]
  );

  const upiDeepLink = useMemo(
    () =>
      buildUpiLink({
        upiId: config.upi_id,
        payeeName: config.payee_name,
        amount: pricing.advance,
        orderId: draftOrderId,
      }),
    [config.upi_id, config.payee_name, pricing.advance, draftOrderId]
  );

  useEffect(() => {
    if (step !== "pay" || pricing.advance <= 0) return;
    let active = true;
    QRCode.toDataURL(upiDeepLink, {
      width: 300,
      margin: 2,
      errorCorrectionLevel: "M",
    })
      .then((u) => {
        if (active) setQrUrl(u);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [step, upiDeepLink, pricing.advance]);

  const setQty = (sku: string, nextQty: number) => {
    setCart((prev) => {
      const next = { ...prev };
      if (nextQty <= 0) delete next[sku];
      else next[sku] = Math.min(20, nextQty);
      return next;
    });
  };

  const handleCheckoutNext = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanPhone = phone.replace(/\D/g, "");
    if (name.trim().length < 2) {
      setFormError("Please enter your full name.");
      return;
    }
    if (cleanPhone.length !== 10) {
      setFormError("Please enter a valid 10-digit phone number.");
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      setFormError("Please enter a valid email address (or leave it blank).");
      return;
    }
    setStep("pay");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSubmitError(null);
    try {
      const compressed = await compressImageToDataUrl(file);
      setScreenshotPreview(compressed.base64);
      setScreenshotMime(compressed.mime);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Could not process image."
      );
    }
  };

  const handleRazorpayPay = async () => {
    if (!pickupAgreed || rzpLoading || submitting) return;
    setRzpLoading(true);
    setSubmitError(null);
    try {
      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        throw new Error(
          "Could not load Razorpay Checkout. Please check your internet or use Manual UPI below."
        );
      }

      const cleanPhone = phone.replace(/\D/g, "").slice(-10);
      const createRes = await fetch("/api/razorpay/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cartLines.map((l) => ({ sku: l.sku, qty: l.qty })),
          customer_name: name.trim(),
          customer_phone: cleanPhone,
        }),
      });
      const orderData = (await createRes.json()) as {
        order_id?: string;
        amount_paise?: number;
        key_id?: string;
        error?: string;
      };
      if (!createRes.ok || !orderData.order_id || !orderData.key_id) {
        throw new Error(
          orderData.error ||
            "Online Razorpay checkout is temporarily unavailable. Please use Manual UPI below."
        );
      }

      const rzp = new window.Razorpay({
        key: orderData.key_id,
        amount: orderData.amount_paise,
        currency: "INR",
        name: "La Isla Bonita",
        description: "Jingle Rock 2026 Cake Pre-Order (20% Advance)",
        image: `${window.location.origin}/images/la-isla-bonita.png`,
        order_id: orderData.order_id,
        prefill: {
          name: name.trim(),
          email: email.trim().toLowerCase(),
          contact: `+91${cleanPhone}`,
        },
        notes: {
          event: "Jingle Rock 2026",
          pickup_date: "18 Dec 2026",
        },
        theme: { color: "#5C1F24" },
        modal: {
          ondismiss: () => {
            setRzpLoading(false);
          },
        },
        handler: async (resp: RazorpayCheckoutResponse) => {
          setSubmitting(true);
          setSubmitError(null);
          try {
            const verifyRes = await fetch("/api/razorpay/verify-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id,
                razorpay_signature: resp.razorpay_signature,
                items: cartLines.map((l) => ({ sku: l.sku, qty: l.qty })),
                customer_name: name.trim(),
                customer_phone: cleanPhone,
                customer_email: email.trim().toLowerCase(),
                notes: notes.trim(),
              }),
            });
            const verified = (await verifyRes.json()) as ConfirmedOrder & {
              error?: string;
            };
            if (!verifyRes.ok || !verified.order_id) {
              throw new Error(
                verified.error ||
                  "Payment received! Please contact +91 7829000325 with your payment ID: " +
                    resp.razorpay_payment_id
              );
            }
            setConfirmed(verified);
            setCart({});
            setStep("done");
            window.scrollTo({ top: 0, behavior: "smooth" });
          } catch (err) {
            setSubmitError(
              err instanceof Error
                ? err.message
                : "Could not verify Razorpay payment."
            );
          } finally {
            setSubmitting(false);
            setRzpLoading(false);
          }
        },
      });

      rzp.on("payment.failed", (failResp: Record<string, unknown>) => {
        const errObj = failResp.error as { description?: string } | undefined;
        setSubmitError(
          errObj?.description ||
            "Payment failed or cancelled. Please try again or use Manual UPI below."
        );
        setRzpLoading(false);
      });

      rzp.open();
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Could not start Razorpay checkout."
      );
      setRzpLoading(false);
    }
  };

  const handleSubmitOrder = async () => {
    if (!screenshotPreview || !pickupAgreed || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await callApi<ConfirmedOrder>("submitOrder", {
        client_order_id: draftOrderId,
        customer_name: name.trim(),
        customer_phone: phone.replace(/\D/g, ""),
        customer_email: email.trim().toLowerCase(),
        notes: notes.trim(),
        upi_txn_id: upiTxnId.trim(),
        screenshot_base64: screenshotPreview,
        screenshot_mime: screenshotMime,
        items: cartLines.map((l) => ({ sku: l.sku, qty: l.qty })),
      });
      setConfirmed(res);
      setCart({});
      setStep("done");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Could not submit pre-order."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const stepIndex =
    step === "cart" ? 1 : step === "checkout" ? 2 : step === "pay" ? 3 : step === "done" ? 4 : 0;

  return (
    <div className="min-h-screen overflow-x-hidden bg-cream dark:bg-[#16100f] text-espresso dark:text-[#f7efe6] pb-28">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-mahogany text-cream px-3 py-2.5 shadow-md">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setStep("catalog")}
            className="flex items-center gap-2.5 text-left cursor-pointer min-w-0"
          >
            <img
              src="/images/la-isla-bonita.png"
              alt="La Isla Bonita"
              className="w-10 h-10 rounded-full object-cover border border-gold/80 shrink-0 bg-cream"
            />
            <div className="min-w-0">
              <div className="font-serif font-bold text-base sm:text-lg leading-tight truncate">
                La Isla Bonita
              </div>
              <div className="text-[10px] text-gold uppercase tracking-wider truncate">
                Marcelino&apos;s · A Dad&apos;s Love in Every Bite
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle theme"
            className="w-11 h-11 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer"
          >
            {darkMode ? <Sun className="w-5 h-5 text-gold" /> : <Moon className="w-5 h-5" />}
          </button>
        </div>
      </header>

      {/* Progress Stepper (Cart -> Details -> Pay -> Done) */}
      {stepIndex > 0 && (
        <div className="bg-white dark:bg-[#221716] border-b border-border-warm dark:border-white/10 px-3 py-2.5">
          <div className="max-w-xl mx-auto grid grid-cols-4 gap-1.5 text-center">
            {(
              [
                { n: 1, label: "1. Cart" },
                { n: 2, label: "2. Details" },
                { n: 3, label: "3. Pay" },
                { n: 4, label: "4. Done" },
              ] as const
            ).map((s) => (
              <div
                key={s.n}
                className={`py-1.5 px-1 rounded-lg text-[11px] font-bold ${
                  stepIndex === s.n
                    ? "bg-wine text-white shadow-xs"
                    : stepIndex > s.n
                      ? "bg-pine/15 text-pine dark:text-emerald-300"
                      : "text-espresso/45 dark:text-white/40"
                }`}
              >
                {s.label}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pre-orders Closed Banner */}
      {!config.preorders_open && (
        <div className="max-w-3xl mx-auto px-3 pt-4">
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <span>Pre-orders are currently closed. Visit our stall directly at Jingle Rock 2026!</span>
          </div>
        </div>
      )}

      {/* ================================================================
          PAGE 1: HERO + CATALOG
          ================================================================ */}
      {step === "catalog" && (
        <main className="max-w-3xl mx-auto px-3 sm:px-4 pt-3 space-y-4">
          {/* Compact Festive Hero Banner */}
          <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-mahogany via-wine to-mahogany-dark text-cream px-4 py-4 sm:px-6 sm:py-5 shadow-lg text-center space-y-2">
            {/* Subtle Snowfall */}
            {[10, 32, 55, 76, 91].map((left, i) => (
              <span
                key={left}
                className="snowflake text-xs"
                style={{
                  left: `${left}%`,
                  animationDuration: `${7 + (i % 4) * 2.5}s`,
                  animationDelay: `${i * 0.9}s`,
                }}
                aria-hidden="true"
              >
                ❄
              </span>
            ))}

            <div className="relative z-10 flex items-center justify-center gap-2">
              <img
                src="/images/la-isla-bonita.png"
                alt="La Isla Bonita"
                className="w-10 h-10 rounded-full object-cover border-2 border-gold shadow-sm bg-cream"
              />
              <img
                src="/images/marcelinos.png"
                alt="Marcelino's"
                className="h-8 w-auto object-contain rounded-md bg-cream/95 p-0.5 shadow-xs"
              />
            </div>

            <div className="relative z-10 flex flex-col items-center gap-1">
              <div className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-gold/25 border border-gold/60 text-gold text-[11px] font-extrabold">
                <span>
                  🎄 Flat {config.discount_percent}% OFF · Limited Time Only · Closes 17 Dec
                </span>
              </div>
              <p className="text-[11px] font-semibold text-gold/95">
                Pre-order exclusive · Offer won&apos;t be available at the stall
              </p>
            </div>

            <h1 className="relative z-10 font-serif text-xl sm:text-2xl font-bold leading-snug">
              Marcelino&apos;s Festive Cakes by La Isla Bonita
            </h1>

            <p className="relative z-10 text-[11px] sm:text-xs text-cream/90 flex items-center justify-center gap-1 flex-wrap">
              <MapPin className="w-3.5 h-3.5 text-gold shrink-0" />
              <span>
                Pick up at our stall · <strong>{config.event_name}</strong> ·{" "}
                <strong>18 Dec</strong> · {config.event_location}
              </span>
            </p>
          </section>

          {/* 2-Cake Quick Selector Cell */}
          <section className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-3.5 shadow-xs space-y-2.5">
            <div className="text-center space-y-1">
              <div className="inline-flex items-center justify-center gap-1.5 flex-wrap">
                <p className="text-xs font-extrabold uppercase tracking-wider text-wine dark:text-gold">
                  We Have 2 Cakes This Season
                </p>
                <span className="px-2 py-0.5 rounded-full bg-gold/25 border border-gold/60 text-mahogany dark:text-gold text-[10px] font-extrabold">
                  {config.discount_percent}% OFF
                </span>
              </div>
              <p className="text-[11px] text-espresso/70 dark:text-cream/70">
                Tap a cake to order
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {CAKES_CATALOG.map((cake: CakeProduct) => (
                <button
                  key={cake.id}
                  type="button"
                  onClick={() =>
                    cakeRefs.current[cake.id]?.scrollIntoView({
                      behavior: "smooth",
                      block: "start",
                    })
                  }
                  className="flex items-center justify-center px-3 py-3 rounded-xl bg-wine hover:bg-wine-hover text-white shadow-sm text-center transition-colors cursor-pointer"
                >
                  <span className="font-serif text-xs sm:text-sm font-bold text-white leading-snug">
                    {cake.name}
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Catalog Cards (2 Cakes x 3 Sizes) */}
          <section className="space-y-4">
            {CAKES_CATALOG.map((cake: CakeProduct) => {
              const curIdx = photoIdx[cake.id] ?? 0;
              const isExpanded = Boolean(expandedDesc[cake.id]);
              return (
                <article
                  key={cake.id}
                  ref={(el) => {
                    cakeRefs.current[cake.id] = el;
                  }}
                  className="scroll-mt-20 bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 overflow-hidden shadow-sm"
                >
                  {/* Photo Carousel */}
                  <div className="relative bg-cream-deep dark:bg-black/30 aspect-[16/10] overflow-hidden">
                    <img
                      src={cake.images[curIdx]}
                      alt={cake.name}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-gold text-espresso text-[11px] font-extrabold shadow-sm">
                      {config.discount_percent}% OFF
                    </div>
                    <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full bg-espresso/75 text-cream text-[10px] font-semibold">
                      {curIdx + 1} / {cake.images.length}
                    </div>
                    <button
                      type="button"
                      aria-label="Previous photo"
                      onClick={() =>
                        setPhotoIdx((prev) => ({
                          ...prev,
                          [cake.id]:
                            (curIdx - 1 + cake.images.length) %
                            cake.images.length,
                        }))
                      }
                      className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/85 text-espresso flex items-center justify-center shadow-sm cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next photo"
                      onClick={() =>
                        setPhotoIdx((prev) => ({
                          ...prev,
                          [cake.id]: (curIdx + 1) % cake.images.length,
                        }))
                      }
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/85 text-espresso flex items-center justify-center shadow-sm cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Details + Read More */}
                  <div className="p-3.5 sm:p-5 space-y-2.5">
                    <div className="space-y-0.5">
                      <h2 className="font-serif text-xl sm:text-2xl font-bold text-mahogany dark:text-gold leading-snug">
                        {cake.name}
                      </h2>
                      <p className="text-xs font-medium text-pine dark:text-emerald-300">
                        {cake.subLabel}
                      </p>
                    </div>

                    {/* Read More Expander */}
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDesc((prev) => ({
                            ...prev,
                            [cake.id]: !isExpanded,
                          }))
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-wine dark:text-gold py-1 cursor-pointer"
                      >
                        <span>
                          {isExpanded
                            ? "Hide details"
                            : "Read story & key highlights"}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>

                      {isExpanded && (
                        <div className="mt-2 p-3.5 rounded-2xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/10 text-xs sm:text-sm space-y-2.5 leading-relaxed">
                          <p>{cake.description}</p>
                          <div className="space-y-1">
                            <p className="font-bold text-mahogany dark:text-gold">
                              Key highlights:
                            </p>
                            <ul className="list-disc pl-5 space-y-1">
                              {cake.highlights.map((h) => (
                                <li key={h}>{h}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 3 Size Rows */}
                    <div className="divide-y divide-border-warm dark:divide-white/10 border-t border-border-warm dark:border-white/10">
                      {cake.variants.map((v) => {
                        const orig = priceBySku[v.sku] ?? v.originalPrice;
                        const disc = round2(
                          orig * (1 - config.discount_percent / 100)
                        );
                        const save = round2(orig - disc);
                        const qty = cart[v.sku] || 0;

                        return (
                          <div
                            key={v.sku}
                            className="py-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-bold text-sm">
                                {v.shortSize}
                              </div>
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="text-[11px] line-through text-espresso/50 dark:text-white/45">
                                  {formatINR(orig)}
                                </span>
                                <span className="text-base font-extrabold text-wine dark:text-gold">
                                  {formatINR(disc)}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-pine/15 text-pine dark:text-emerald-300 text-[10px] font-extrabold">
                                  Save {formatINR(save)}
                                </span>
                              </div>
                            </div>

                            {qty === 0 ? (
                              <button
                                type="button"
                                disabled={!config.preorders_open}
                                onClick={() => setQty(v.sku, 1)}
                                className="min-w-[78px] min-h-[38px] px-3 rounded-lg bg-mahogany hover:bg-wine text-cream font-bold text-xs shadow-xs disabled:opacity-40 cursor-pointer shrink-0"
                              >
                                + Add
                              </button>
                            ) : (
                              <div className="inline-flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setQty(v.sku, qty - 1)}
                                  className="w-9 h-9 rounded-lg border border-border-warm dark:border-white/20 bg-cream dark:bg-white/10 flex items-center justify-center cursor-pointer"
                                  aria-label="Decrease quantity"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="w-6 text-center font-extrabold text-sm">
                                  {qty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setQty(v.sku, qty + 1)}
                                  className="w-9 h-9 rounded-lg bg-wine text-white flex items-center justify-center cursor-pointer"
                                  aria-label="Increase quantity"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        </main>
      )}

      {/* ================================================================
          PAGE 2: CART / REVIEW
          ================================================================ */}
      {step === "cart" && (
        <main className="max-w-xl mx-auto px-3 sm:px-4 pt-5 space-y-4">
          <div className="flex items-center justify-between">
            <h1 className="font-serif text-2xl font-bold text-mahogany dark:text-gold">
              Your Pre-Order Cart
            </h1>
            <button
              type="button"
              onClick={() => setStep("catalog")}
              className="text-xs font-bold text-wine dark:text-gold underline cursor-pointer"
            >
              + Add more cakes
            </button>
          </div>

          {cartLines.length === 0 ? (
            <div className="p-8 bg-white dark:bg-[#221716] rounded-3xl border border-border-warm dark:border-white/10 text-center space-y-3">
              <p className="text-sm opacity-75">Your cart is empty.</p>
              <button
                type="button"
                onClick={() => setStep("catalog")}
                className="px-5 py-3 min-h-[48px] rounded-xl bg-mahogany text-cream font-bold text-sm cursor-pointer"
              >
                Browse Cakes
              </button>
            </div>
          ) : (
            <>
              <div className="p-3 rounded-2xl bg-pine/12 border border-pine/30 text-pine dark:text-emerald-300 text-sm font-bold text-center">
                🎉 You&apos;re saving {formatINR(pricing.discount)} with{" "}
                {config.discount_percent}% pre-order off!
              </div>

              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 divide-y divide-border-warm dark:divide-white/10">
                {cartLines.map((l) => (
                  <div key={l.sku} className="p-3.5 flex items-center gap-3">
                    <img
                      src={l.image}
                      alt={l.cakeName}
                      className="w-16 h-16 rounded-xl object-cover border border-border-warm shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="font-bold text-sm leading-snug break-words">
                        {l.cakeName}
                      </div>
                      <div className="text-xs opacity-70">{l.shortSize}</div>
                      <div className="flex items-baseline gap-1.5 mt-1">
                        <span className="text-xs line-through opacity-50">
                          {formatINR(l.origLine)}
                        </span>
                        <span className="font-extrabold text-wine dark:text-gold">
                          {formatINR(l.discLine)}
                        </span>
                      </div>
                    </div>
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setQty(l.sku, l.qty - 1)}
                        className="w-10 h-10 rounded-xl border border-border-warm dark:border-white/20 flex items-center justify-center cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="w-6 text-center font-bold text-sm">
                        {l.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setQty(l.sku, l.qty + 1)}
                        className="w-10 h-10 rounded-xl bg-mahogany text-cream flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Price Breakdown Card */}
              <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-4 space-y-2 text-sm shadow-xs">
                <div className="flex justify-between">
                  <span className="opacity-75">Total at original prices</span>
                  <span className="font-semibold">
                    {formatINR(pricing.subtotal)}
                  </span>
                </div>
                <div className="flex justify-between text-pine dark:text-emerald-300 font-bold">
                  <span>{config.discount_percent}% pre-order discount</span>
                  <span>−{formatINR(pricing.discount)}</span>
                </div>
                <div className="flex justify-between text-base font-extrabold pt-2 border-t border-border-warm dark:border-white/10">
                  <span>Your Total</span>
                  <span>{formatINR(pricing.total)}</span>
                </div>
                <div className="flex justify-between text-base font-extrabold text-wine dark:text-gold pt-2 border-t border-dashed border-border-warm dark:border-white/15">
                  <span>
                    Pay now ({config.advance_percent}% Festive Reservation Advance)
                  </span>
                  <span>{formatINR(pricing.advance)}</span>
                </div>
                <div className="flex justify-between text-xs opacity-75">
                  <span>Pay at pickup (balance on 18 Dec)</span>
                  <span className="font-bold">
                    {formatINR(pricing.balance)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setStep("checkout");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="w-full py-4 min-h-[52px] rounded-2xl bg-wine hover:bg-wine-hover text-white font-extrabold text-base shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Continue to Details</span>
                <ArrowRight className="w-5 h-5" />
              </button>
            </>
          )}
        </main>
      )}

      {/* ================================================================
          PAGE 3: CHECKOUT DETAILS
          ================================================================ */}
      {step === "checkout" && (
        <main className="max-w-xl mx-auto px-3 sm:px-4 pt-5 space-y-4">
          <button
            type="button"
            onClick={() => setStep("cart")}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-mahogany dark:text-gold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Cart</span>
          </button>

          <form
            onSubmit={handleCheckoutNext}
            className="bg-white dark:bg-[#221716] rounded-3xl border border-border-warm dark:border-white/10 p-5 space-y-4 shadow-sm"
          >
            <h1 className="font-serif text-2xl font-bold text-mahogany dark:text-gold">
              Your Pickup Details
            </h1>

            {formError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold">
                {formError}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-base"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold">
                    Phone Number * (enter only 10 digits)
                  </label>
                  <span
                    className={`text-[11px] font-bold ${
                      phone.length === 10
                        ? "text-pine dark:text-emerald-300"
                        : "opacity-60"
                    }`}
                  >
                    {phone.length === 10 ? "✓ 10/10" : `${phone.length}/10`}
                  </span>
                </div>
                <div className="flex items-stretch rounded-xl overflow-hidden border border-border-warm dark:border-white/15 bg-cream dark:bg-white/5 focus-within:ring-2 focus-within:ring-wine/40">
                  <span className="px-3.5 flex items-center justify-center bg-cream-deep dark:bg-white/10 border-r border-border-warm dark:border-white/15 font-mono font-bold text-sm text-mahogany dark:text-gold select-none shrink-0">
                    +91
                  </span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]{10}"
                    required
                    maxLength={10}
                    value={phone}
                    onChange={(e) => {
                      let digits = e.target.value.replace(/\D/g, "");
                      if (digits.length > 10 && digits.startsWith("91")) {
                        digits = digits.slice(2);
                      }
                      setPhone(digits.slice(0, 10));
                    }}
                    placeholder="Enter 10-digit mobile number"
                    className="w-full min-h-[48px] px-3.5 bg-transparent text-base font-mono focus:outline-none"
                  />
                </div>
                {phone.length > 0 && phone.length < 10 && (
                  <p className="text-[11px] text-wine dark:text-rose-300 font-semibold mt-1">
                    Please enter all 10 digits ({10 - phone.length} more to go).
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">
                  Email Address (optional — invoice &amp; 4-digit PIN sent here if provided)
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com (optional)"
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-base"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">
                  Notes (optional)
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Any special note for pickup"
                  className="w-full p-3 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-base"
                />
              </div>
            </div>

            {/* Read-only Order Summary */}
            <div className="p-3.5 rounded-2xl bg-cream-deep/60 dark:bg-white/5 border border-border-warm dark:border-white/10 text-xs space-y-1">
              <div className="font-bold text-mahogany dark:text-gold mb-1">
                Order Summary ({totalItems} items)
              </div>
              {cartLines.map((l) => (
                <div key={l.sku} className="flex items-start justify-between gap-2">
                  <span className="break-words leading-snug">
                    {l.cakeName} ({l.shortSize}) × {l.qty}
                  </span>
                  <span className="font-bold shrink-0">
                    {formatINR(l.discLine)}
                  </span>
                </div>
              ))}
              <div className="flex justify-between font-extrabold text-sm pt-2 border-t border-border-warm dark:border-white/15 text-wine dark:text-gold">
                <span>Festive Reservation Advance ({config.advance_percent}%)</span>
                <span>{formatINR(pricing.advance)}</span>
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-4 min-h-[52px] rounded-2xl bg-wine hover:bg-wine-hover text-white font-extrabold text-base shadow-lg cursor-pointer"
            >
              Proceed to Reserve {formatINR(pricing.advance)} →
            </button>
          </form>
        </main>
      )}

      {/* ================================================================
          PAGE 4: PAY FESTIVE RESERVATION ADVANCE + SCREENSHOT UPLOAD
          ================================================================ */}
      {step === "pay" && (
        <main className="max-w-xl mx-auto px-3 sm:px-4 pt-5 space-y-4">
          <button
            type="button"
            disabled={submitting}
            onClick={() => setStep("checkout")}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-mahogany dark:text-gold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Details</span>
          </button>

          <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-3.5 sm:p-5 space-y-3.5 shadow-sm">
            <div className="text-center space-y-1">
              <span className="inline-block px-2.5 py-0.5 rounded-full bg-gold/25 text-mahogany dark:text-gold text-[11px] font-extrabold">
                Festive Reservation Advance ({config.advance_percent}%)
              </span>
              <h1 className="font-serif text-xl sm:text-2xl font-bold text-mahogany dark:text-gold">
                Pay {formatINR(pricing.advance)} to lock your order
              </h1>
              <p className="text-xs opacity-75">
                Remaining balance of <strong>{formatINR(pricing.balance)}</strong>{" "}
                is payable at pickup on 18 Dec.
              </p>
            </div>

            {/* Pickup Agreement Checkbox (Required for both Instant Razorpay & Manual UPI) */}
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 text-xs sm:text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={pickupAgreed}
                onChange={(e) => setPickupAgreed(e.target.checked)}
                className="mt-0.5 w-5 h-5 accent-wine shrink-0"
              />
              <span>
                I agree to pick up my order from the stall on{" "}
                <strong>18 December</strong> at <strong>{config.event_name}</strong>{" "}
                ({config.event_location}) and pay the remaining balance of{" "}
                <strong>{formatINR(pricing.balance)}</strong> at pickup.
              </span>
            </label>

            {submitError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold">
                {submitError}
              </div>
            )}

            {/* Primary Option: Instant 1-Tap Razorpay Checkout (Auto-Verified!) */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-mahogany to-wine text-cream space-y-3 shadow-md">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] uppercase tracking-[0.16em] text-gold font-extrabold">
                    Recommended · Instant Confirmation
                  </div>
                  <div className="text-sm font-bold">
                    Pay with GPay, PhonePe, Paytm, UPI or Cards
                  </div>
                </div>
                <div className="font-mono text-2xl font-black text-white shrink-0">
                  {formatINR(pricing.advance)}
                </div>
              </div>
              <button
                type="button"
                disabled={!pickupAgreed || rzpLoading || submitting}
                onClick={handleRazorpayPay}
                className="w-full py-3.5 min-h-[50px] rounded-xl bg-gold hover:bg-amber-400 text-espresso font-extrabold text-sm sm:text-base shadow-md disabled:opacity-45 cursor-pointer"
              >
                {submitting
                  ? "Confirming Your Order…"
                  : rzpLoading
                    ? "Opening Razorpay…"
                    : `⚡ Pay ${formatINR(pricing.advance)} Instantly`}
              </button>
              <p className="text-[11px] text-cream/85 text-center">
                No screenshot needed · Instant 4-digit Pickup PIN &amp; confirmed email
              </p>
            </div>

            {/* Secondary Collapsible Option: Manual UPI QR + Screenshot */}
            <div className="border-t border-border-warm dark:border-white/10 pt-2">
              <button
                type="button"
                onClick={() => setShowManualUpi((v) => !v)}
                className="w-full py-2 text-xs font-bold text-espresso/75 dark:text-cream/75 hover:text-wine dark:hover:text-gold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>
                  {showManualUpi
                    ? "Hide Manual UPI QR option"
                    : "Or pay manually via UPI QR + Screenshot"}
                </span>
                {showManualUpi ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>
            </div>

            {showManualUpi && (
              <>
            {/* Plain Personal UPI QR + Big Clear Amount Box */}
            <div className="flex flex-col items-center gap-3 p-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/10">
              {/* Huge Amount to Pay Box */}
              <div className="w-full py-3 px-4 rounded-xl bg-mahogany text-cream text-center shadow-sm space-y-0.5">
                <div className="text-[10px] uppercase tracking-[0.18em] text-gold font-extrabold">
                  Exact Amount to Enter &amp; Pay Now
                </div>
                <div className="font-mono text-3xl sm:text-4xl font-black tracking-tight text-white">
                  {formatINR(pricing.advance)}
                </div>
                <div className="text-[11px] text-cream/80">
                  Scan QR or copy UPI ID, then enter <strong>{formatINR(pricing.advance)}</strong>
                </div>
              </div>

              {qrUrl ? (
                <img
                  src={qrUrl}
                  alt={`UPI QR for ${config.payee_name}`}
                  className="w-44 h-44 sm:w-52 sm:h-52 rounded-xl bg-white p-1.5 border border-border-warm shadow-xs"
                />
              ) : (
                <div className="w-44 h-44 sm:w-52 sm:h-52 rounded-xl bg-white/50 flex items-center justify-center text-xs">
                  Generating QR…
                </div>
              )}

              <div className="text-center text-xs space-y-1">
                <div className="font-bold text-mahogany dark:text-gold">
                  Payee: {config.payee_name}
                </div>
                <div className="text-[11px] opacity-70">
                  UPI app may show banking name: <strong>Maria Sheetal</strong>
                </div>
                <div className="inline-flex items-center gap-1.5 max-w-full px-3 py-1.5 rounded-xl bg-white dark:bg-black/30 border border-border-warm dark:border-white/15 font-mono text-xs break-all">
                  <span>{config.upi_id}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(config.upi_id);
                      setCopiedUpi(true);
                      setTimeout(() => setCopiedUpi(false), 2000);
                    }}
                    className="p-1 text-wine dark:text-gold cursor-pointer"
                    aria-label="Copy UPI ID"
                  >
                    {copiedUpi ? (
                      <Check className="w-4 h-4 text-pine" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(config.upi_id);
                  setCopiedUpi(true);
                  setTimeout(() => setCopiedUpi(false), 3000);
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[46px] rounded-xl bg-pine hover:bg-pine/90 text-white font-extrabold text-sm shadow-sm cursor-pointer"
              >
                {copiedUpi ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Copied! Now paste in GPay / PhonePe / Paytm</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    <span>Copy UPI ID ({config.upi_id})</span>
                  </>
                )}
              </button>

              <div className="w-full text-left p-2.5 rounded-xl bg-white/80 dark:bg-black/25 border border-border-warm dark:border-white/10 text-[11px] leading-relaxed space-y-1">
                <div>
                  <strong>Paying on this phone?</strong> Tap <strong>Copy UPI ID</strong> above → open <strong>GPay / PhonePe / Paytm</strong> → tap <strong>Pay UPI ID</strong> → paste <strong className="font-mono">{config.upi_id}</strong> &amp; pay <strong>{formatINR(pricing.advance)}</strong>.
                </div>
                <div className="opacity-75">
                  <strong>Using another phone?</strong> Simply scan the QR code above.
                </div>
              </div>
            </div>

            {/* Screenshot Upload (Mandatory) */}
            <div className="space-y-2.5">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-mahogany dark:text-gold">
                  Upload Payment Screenshot * (required to submit)
                </label>
                <p className="text-[11px] font-semibold text-wine dark:text-rose-300 bg-wine/8 dark:bg-wine/20 border border-wine/20 rounded-lg px-2.5 py-1.5">
                  Note: Your order will not be valid if a clear payment screenshot is not uploaded.
                </p>
              </div>

              <label className="flex flex-col items-center justify-center gap-2 p-5 rounded-2xl border-2 border-dashed border-wine/40 bg-cream/60 dark:bg-white/5 cursor-pointer hover:bg-cream">
                <Upload className="w-6 h-6 text-wine dark:text-gold" />
                <span className="text-xs font-bold text-center">
                  {screenshotPreview
                    ? "Tap to change payment screenshot"
                    : "Tap to upload screenshot from gallery or camera"}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>

              {screenshotPreview && (
                <div className="rounded-2xl overflow-hidden border border-pine/40 bg-black/5 p-2 text-center">
                  <img
                    src={screenshotPreview}
                    alt="Payment screenshot preview"
                    className="max-h-60 mx-auto rounded-xl object-contain"
                  />
                  <span className="inline-block mt-1.5 text-[11px] font-bold text-pine dark:text-emerald-300">
                    ✓ Screenshot attached
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold mb-1">
                  UPI Transaction ID / UTR (optional)
                </label>
                <input
                  type="text"
                  value={upiTxnId}
                  onChange={(e) => setUpiTxnId(e.target.value)}
                  placeholder="e.g. 432198765432"
                  className="w-full min-h-[48px] px-3.5 rounded-xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 font-mono text-base"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={!screenshotPreview || !pickupAgreed || submitting}
              onClick={handleSubmitOrder}
              className="w-full py-3.5 min-h-[48px] rounded-2xl bg-wine hover:bg-wine-hover text-white font-extrabold text-base shadow-lg disabled:opacity-45 cursor-pointer"
            >
              {submitting
                ? "Submitting Pre-Order…"
                : "Submit Manual UPI Pre-Order"}
            </button>
              </>
            )}
          </div>
        </main>
      )}

      {/* ================================================================
          PAGE 5: CONFIRMATION (BIG 4-DIGIT PICKUP PIN)
          ================================================================ */}
      {step === "done" && confirmed && (
        <main className="max-w-xl mx-auto px-3 sm:px-4 pt-6 space-y-5">
          <div className="bg-white dark:bg-[#221716] rounded-2xl border border-border-warm dark:border-white/10 p-4 sm:p-6 text-center space-y-4 shadow-lg">
            <div className="space-y-1">
              <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany dark:text-gold flex items-center justify-center gap-2">
                <Sparkles className="w-5 h-5 sm:w-6 sm:h-6 text-gold shrink-0" />
                <span>Pre-order received!</span>
              </h1>
              <p className="text-xs opacity-75 break-words">
                Order ID: <strong className="font-mono">{confirmed.order_id}</strong>{" "}
                ·{" "}
                {confirmed.approval_status === "APPROVED"
                  ? "Official confirmation emailed to "
                  : "Provisional receipt emailed to "}
                <strong>{confirmed.customer_email}</strong>
              </p>
            </div>

            {/* Verified vs Provisional Status Banner */}
            {confirmed.approval_status === "APPROVED" ? (
              <div className="text-left p-3.5 rounded-xl bg-pine/15 border border-pine/40 text-pine dark:text-emerald-300 text-xs leading-relaxed space-y-1.5">
                <div>
                  <strong>✅ Payment Verified &amp; Order Confirmed!</strong>{" "}
                  Your cakes are officially locked in for pickup on{" "}
                  <strong>18 December 2026</strong> at the{" "}
                  <strong>La Isla Bonita Stall</strong>.
                </div>
                <div className="font-semibold">
                  📩 Tip: Check your <strong>Spam / Junk</strong> folder too if
                  you don&apos;t see the confirmation email in your Inbox.
                </div>
              </div>
            ) : (
              <div className="text-left p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-600/50 text-amber-950 dark:text-amber-200 text-xs leading-relaxed space-y-1.5">
                <div>
                  <strong>Provisional Acknowledgment:</strong> Your payment
                  screenshot will be reviewed by our team and an{" "}
                  <strong>official confirmation email</strong> will be sent
                  within <strong>24 hours</strong>. This pre-order is valid for
                  pickup once verified.
                </div>
                <div className="font-semibold">
                  📩 Tip: Please check your <strong>Spam / Junk</strong> folder
                  too — both this email and your verification email may land in
                  Spam.
                </div>
              </div>
            )}

            {/* Huge 4-Digit Pickup PIN Card */}
            <div className="p-4 sm:p-6 rounded-2xl bg-mahogany text-cream shadow-xl space-y-2">
              <div className="text-[11px] uppercase tracking-[0.2em] text-gold font-bold">
                Your 4-Digit Pickup PIN
              </div>
              <div className="font-mono text-4xl sm:text-6xl font-black tracking-[0.2em] sm:tracking-[0.28em] pl-2">
                {confirmed.pickup_pin}
              </div>
              <div className="inline-block px-3 py-1 rounded-full bg-gold text-espresso text-xs font-extrabold">
                📸 Screenshot this!
              </div>
            </div>

            {/* Event & Stall Pickup Details Cell */}
            <div className="text-left p-4 rounded-2xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/15 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-wine dark:text-gold">
                <MapPin className="w-4 h-4 shrink-0" />
                <span>Pickup &amp; Event Details</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 text-xs sm:text-sm">
                <div className="flex justify-between gap-2">
                  <span className="opacity-70">Stall</span>
                  <strong className="text-right text-mahogany dark:text-gold">
                    La Isla Bonita Stall
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="opacity-70">Event</span>
                  <strong className="text-right">{config.event_name}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="opacity-70">Pickup Date</span>
                  <strong className="text-right text-wine dark:text-gold">
                    {config.event_date}
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="opacity-70">Venue</span>
                  <strong className="text-right">{config.event_location}</strong>
                </div>
              </div>
              <div className="pt-1 flex flex-col sm:flex-row gap-2">
                <a
                  href={EVENT_MAPS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 py-2.5 px-3 rounded-xl bg-mahogany hover:bg-wine text-cream font-bold text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <MapPin className="w-3.5 h-3.5 text-gold shrink-0" />
                  <span>Open Location in Google Maps</span>
                </a>
                <a
                  href={`https://wa.me/${WHATSAPP_SUPPORT_NUMBER}?text=${encodeURIComponent(
                    `Hi La Isla Bonita! I just placed pre-order ${confirmed.order_id} (PIN ${confirmed.pickup_pin}) for Jingle Rock 2026.`
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 py-2.5 px-3 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <span>💬 WhatsApp for Questions</span>
                </a>
              </div>
            </div>

            {/* Summary */}
            <div className="text-left p-4 rounded-2xl bg-cream dark:bg-white/5 border border-border-warm dark:border-white/10 space-y-2 text-sm">
              {confirmed.items.map((it) => (
                <div key={it.sku} className="flex items-start justify-between gap-2">
                  <span className="break-words leading-snug">
                    {it.product_name} × {it.qty}
                  </span>
                  <span className="font-bold shrink-0">
                    {formatINR(it.line_total)}
                  </span>
                </div>
              ))}
              <div className="pt-2 border-t border-border-warm dark:border-white/15 space-y-1 text-xs">
                <div className="flex justify-between text-pine dark:text-emerald-300 font-bold">
                  <span>{confirmed.discount_percent}% Pre-Order Discount</span>
                  <span>−{formatINR(confirmed.discount_amount)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Advance Paid Now</span>
                  <span>{formatINR(confirmed.advance_amount)}</span>
                </div>
                <div className="flex justify-between text-base font-extrabold text-wine dark:text-gold pt-1">
                  <span>Balance to Pay at Pickup</span>
                  <span>{formatINR(confirmed.balance_amount)}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => downloadPrintableInvoice(confirmed, config)}
                className="flex-1 py-3.5 min-h-[48px] rounded-xl bg-mahogany text-cream font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download Invoice</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmed(null);
                  setScreenshotPreview("");
                  setUpiTxnId("");
                  setStep("catalog");
                }}
                className="flex-1 py-3.5 min-h-[48px] rounded-xl bg-cream-deep dark:bg-white/10 font-bold text-sm cursor-pointer"
              >
                Order More Cakes
              </button>
            </div>
          </div>
        </main>
      )}

      {/* Policy Footer (Razorpay & Customer Transparency) */}
      <footer className="max-w-3xl mx-auto px-4 pt-8 pb-6 mt-6 border-t border-border-warm/60 dark:border-white/10 text-center space-y-2.5 text-[11px] text-espresso/70 dark:text-cream/65">
        <div className="font-bold text-mahogany dark:text-gold">
          La Isla Bonita × Marcelino&apos;s · Bengaluru, Karnataka
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 font-semibold">
          <button
            type="button"
            onClick={() => setActivePolicy("contact")}
            className="hover:underline cursor-pointer"
          >
            Contact Us
          </button>
          <button
            type="button"
            onClick={() => setActivePolicy("terms")}
            className="hover:underline cursor-pointer"
          >
            Terms &amp; Conditions
          </button>
          <button
            type="button"
            onClick={() => setActivePolicy("privacy")}
            className="hover:underline cursor-pointer"
          >
            Privacy Policy
          </button>
          <button
            type="button"
            onClick={() => setActivePolicy("refund")}
            className="hover:underline cursor-pointer"
          >
            Cancellation &amp; Refund Policy
          </button>
          <button
            type="button"
            onClick={() => setActivePolicy("shipping")}
            className="hover:underline cursor-pointer"
          >
            Pickup &amp; Delivery Policy
          </button>
        </div>
        <div className="opacity-70">
          Operated by Maria Sheetal M D&apos;Souza · Support: {config.support_phone}
        </div>
      </footer>

      {/* Policy Detail Modal */}
      {activePolicy && (
        <div
          onClick={() => setActivePolicy(null)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#221716] text-espresso dark:text-[#f7efe6] w-full max-w-lg max-h-[85vh] rounded-2xl border border-border-warm dark:border-white/15 shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="px-5 py-3.5 bg-mahogany text-cream flex items-center justify-between">
              <h2 className="font-serif text-lg font-bold">
                {activePolicy === "contact" && "Contact Us"}
                {activePolicy === "terms" && "Terms & Conditions"}
                {activePolicy === "privacy" && "Privacy Policy"}
                {activePolicy === "refund" && "Cancellation & Refund Policy"}
                {activePolicy === "shipping" && "Pickup & Delivery Policy"}
              </h2>
              <button
                type="button"
                onClick={() => setActivePolicy(null)}
                className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3 text-xs sm:text-sm leading-relaxed">
              {activePolicy === "contact" && (
                <>
                  <p>
                    <strong>Business Name:</strong> La Isla Bonita (featuring
                    Marcelino&apos;s Festive Cakes)
                  </p>
                  <p>
                    <strong>Proprietor:</strong> Maria Sheetal M D&apos;Souza
                  </p>
                  <p>
                    <strong>Phone / WhatsApp:</strong> {config.support_phone}
                  </p>
                  <p>
                    <strong>Event Pickup Location:</strong> La Isla Bonita Stall,
                    Jingle Rock 2026, St. John&apos;s Medical College and
                    Hospital, Koramangala, Bengaluru, Karnataka 560034, India.
                  </p>
                </>
              )}
              {activePolicy === "terms" && (
                <>
                  <p>
                    By placing a pre-order on this website, you agree to reserve
                    handcrafted festive cakes from La Isla Bonita × Marcelino&apos;s
                    by paying a 20% Festive Reservation Advance.
                  </p>
                  <p>
                    All prices are listed in Indian Rupees (INR). Pre-order
                    discounts (10% off) apply exclusively to advance online
                    bookings placed before pre-orders close on 17 December 2026.
                  </p>
                  <p>
                    The remaining 80% balance is payable at the La Isla Bonita
                    Stall on 18 December 2026 upon presenting your 4-digit Pickup
                    PIN.
                  </p>
                </>
              )}
              {activePolicy === "privacy" && (
                <>
                  <p>
                    We collect only your name, 10-digit mobile number, email
                    address, and order details strictly to confirm your cake
                    pre-order, issue your 4-digit Pickup PIN, and coordinate
                    pickup on 18 December 2026.
                  </p>
                  <p>
                    We never sell, rent, or share your personal information with
                    third parties for marketing. For data removal requests,
                    contact us at {config.support_phone}.
                  </p>
                </>
              )}
              {activePolicy === "refund" && (
                <>
                  <p>
                    <strong>Cancellations:</strong> Because all festive cakes are
                    freshly baked in small batches to order, cancellation requests
                    must be made at least 48 hours before the pickup date (on or
                    before 16 December 2026) by calling or WhatsApping{" "}
                    {config.support_phone}.
                  </p>
                  <p>
                    <strong>Refunds:</strong> Approved cancellation refunds or
                    duplicate payment refunds are processed back to the original
                    payment method within 5–7 business days.
                  </p>
                  <p>
                    <strong>No-shows:</strong> Orders not collected on 18 December
                    2026 without prior notice are non-refundable due to the
                    perishable nature of bakery items.
                  </p>
                </>
              )}
              {activePolicy === "shipping" && (
                <>
                  <p>
                    <strong>In-Person Stall Pickup Only:</strong> All pre-orders
                    are for in-person collection at the{" "}
                    <strong>La Isla Bonita Stall</strong> during{" "}
                    <strong>Jingle Rock 2026</strong> on{" "}
                    <strong>18 December 2026</strong> at St. John&apos;s Medical
                    College and Hospital, Bengaluru.
                  </p>
                  <p>
                    No courier shipping is involved. Please present your 4-digit
                    Pickup PIN at the stall to collect your freshly packed order.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sticky Bottom Cart Bar (Catalog only, appears once cart has items) */}
      {step === "catalog" && totalItems > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 bg-white/95 dark:bg-[#221716]/95 backdrop-blur-sm border-t border-border-warm dark:border-white/10 shadow-[0_-4px_20px_rgba(0,0,0,0.12)]">
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-extrabold flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-wine dark:text-gold shrink-0" />
                <span>
                  {totalItems} {totalItems === 1 ? "item" : "items"} •{" "}
                  {formatINR(pricing.total)}
                </span>
              </div>
              <div className="text-[11px] font-bold text-pine dark:text-emerald-300 truncate">
                You&apos;ve saved {formatINR(pricing.discount)}!
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setStep("cart");
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="px-5 py-3 min-h-[48px] rounded-2xl bg-wine hover:bg-wine-hover text-white font-extrabold text-sm shadow-md inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <span>View Cart</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
