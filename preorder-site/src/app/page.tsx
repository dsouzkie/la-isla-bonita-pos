"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@supabase/supabase-js";
import QRCode from "qrcode";

interface CatalogItem {
  id: string;
  name: string;
  weight_size: string;
  mrp: number;
  preorder_price: number;
  discount_percent: number;
  image_url: string | null;
  is_available: boolean;
}

interface ConfirmationData {
  order_no: string;
  pickup_code: string;
  public_token: string;
  total: number;
  qrUrl: string;
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

function getPublicClient() {
  if (!supabaseUrl || !supabaseAnon) return null;
  return createClient(supabaseUrl, supabaseAnon);
}

function inr(n: number) {
  return `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export default function PublicPreorderPage() {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [cart, setCart] = useState<Record<string, number>>({});

  // Customer details
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [pickupDate, setPickupDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [pickupSlot, setPickupSlot] = useState("11:00-13:00");
  const [messageOnCake, setMessageOnCake] = useState("");
  const [payAtStallAgreed, setPayAtStallAgreed] = useState(false);
  const [honeypot, setHoneypot] = useState(""); // Anti-bot trap

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationData | null>(
    null
  );

  useEffect(() => {
    const client = getPublicClient();
    if (!client) {
      setLoading(false);
      return;
    }
    client
      .from("public_cake_catalog")
      .select("*")
      .then(({ data }) => {
        setCatalog((data as CatalogItem[]) ?? []);
        setLoading(false);
      });
  }, []);

  const setQty = (id: string, qty: number) => {
    setCart((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[id];
      else next[id] = Math.min(10, qty);
      return next;
    });
  };

  const summary = useMemo(() => {
    let mrpTotal = 0;
    let total = 0;
    let count = 0;
    for (const item of catalog) {
      const q = cart[item.id] || 0;
      if (q > 0) {
        mrpTotal += item.mrp * q;
        total += item.preorder_price * q;
        count += q;
      }
    }
    return {
      mrpTotal: Math.round(mrpTotal * 100) / 100,
      total: Math.round(total * 100) / 100,
      saving: Math.max(0, Math.round((mrpTotal - total) * 100) / 100),
      count,
    };
  }, [catalog, cart]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (honeypot) return; // Bot ignored silently
    setError(null);

    if (summary.count === 0) {
      setError("Please add at least one cake to your pre-order.");
      return;
    }
    if (!payAtStallAgreed) {
      setError("Please tick the box confirming you will pay at the stall at pickup.");
      return;
    }

    const client = getPublicClient();
    if (!client) {
      setError("Pre-order site is not connected to Supabase yet.");
      return;
    }

    setSubmitting(true);
    try {
      const items = Object.entries(cart).map(([product_id, quantity]) => ({
        product_id,
        quantity,
      }));
      const { data, error: rpcErr } = await client.rpc("create_preorder", {
        p_items: items,
        p_customer_name: name.trim(),
        p_customer_phone: phone.trim(),
        p_customer_email: email.trim(),
        p_pickup_date: pickupDate,
        p_pickup_slot: pickupSlot,
        p_message_on_cake: messageOnCake.trim() || null,
        p_source: "web",
      });

      if (rpcErr || !data) {
        throw new Error(rpcErr?.message || "Could not place pre-order.");
      }

      const res = data as {
        order_no: string;
        pickup_code: string;
        public_token: string;
        total: number;
      };
      const qrUrl = await QRCode.toDataURL(res.pickup_code, { width: 220 });
      setConfirmation({ ...res, qrUrl });
      setCart({});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to place pre-order.");
    } finally {
      setSubmitting(false);
    }
  };

  if (confirmation) {
    return (
      <main className="max-w-md mx-auto p-5 py-8 space-y-5 text-center">
        <div className="bg-white rounded-3xl border border-[#e5d9c8] p-6 shadow-md space-y-4">
          <div className="text-xs font-bold uppercase tracking-widest text-[#267354]">
            Pre-Order Confirmed!
          </div>
          <h1 className="text-3xl font-extrabold text-[#17594a] font-mono">
            {confirmation.order_no}
          </h1>
          <p className="text-sm text-[#1e2421]/75">
            Show this QR or pickup code at the stall when collecting.{" "}
            <strong>Take a screenshot!</strong>
          </p>

          <img
            src={confirmation.qrUrl}
            alt={confirmation.pickup_code}
            className="w-48 h-48 mx-auto rounded-xl border border-[#e5d9c8] p-2 bg-white"
          />

          <div className="font-mono text-xl font-extrabold tracking-widest text-[#c85549]">
            {confirmation.pickup_code}
          </div>

          <div className="p-3.5 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-sm">
            Payable at stall on pickup:{" "}
            <strong className="text-[#c85549] text-base">
              {inr(confirmation.total)}
            </strong>
          </div>

          <Link
            href={`/order/${confirmation.public_token}`}
            className="block w-full py-3 rounded-xl bg-[#17594a] text-white font-bold text-sm"
          >
            View Order Status / Cancel Link
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="max-w-2xl mx-auto p-4 pb-24 space-y-6">
      {/* Hero */}
      <header className="bg-[#17594a] text-[#fdf9f3] rounded-3xl p-6 text-center space-y-2 shadow-lg">
        <div className="text-xs uppercase tracking-[0.2em] text-[#d4a15a] font-bold">
          Marcelino&apos;s by La Isla Bonita
        </div>
        <p className="text-xs italic text-[#fdf9f3]/85">
          A Dad&apos;s Love in Every Bite
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold font-serif">
          Pre-Order Your Christmas Cakes
        </h1>
        <p className="text-sm text-[#fdf9f3]/90">
          5% off pre-orders · Pay at the stall when you collect · No advance
          payment needed
        </p>
      </header>

      {/* Catalog Grid */}
      <section className="space-y-3">
        <h2 className="text-lg font-bold text-[#17594a]">1. Choose Your Cakes</h2>
        {loading ? (
          <p className="text-sm text-[#1e2421]/60 py-6 text-center">
            Loading Christmas cake menu…
          </p>
        ) : catalog.length === 0 ? (
          <p className="text-sm text-[#1e2421]/60 py-6 text-center bg-white rounded-2xl border border-[#e5d9c8]">
            Pre-order menu is opening soon!
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {catalog.map((item) => {
              const qty = cart[item.id] || 0;
              return (
                <div
                  key={item.id}
                  className="bg-white rounded-2xl border border-[#e5d9c8] p-4 flex flex-col justify-between gap-3 shadow-xs"
                >
                  <div className="flex items-start gap-3">
                    {item.image_url && (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="w-16 h-16 rounded-xl object-cover shrink-0 border border-[#e5d9c8]"
                      />
                    )}
                    <div className="min-w-0">
                      <h3 className="font-bold text-base text-[#1e2421] leading-snug">
                        {item.name}
                      </h3>
                      {item.weight_size && (
                        <p className="text-xs text-[#1e2421]/65">
                          {item.weight_size}
                        </p>
                      )}
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-xs line-through text-[#1e2421]/45">
                          {inr(item.mrp)}
                        </span>
                        <span className="font-extrabold text-base text-[#c85549]">
                          {inr(item.preorder_price)}
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#267354]/15 text-[#267354]">
                          -{item.discount_percent}%
                        </span>
                      </div>
                    </div>
                  </div>

                  {!item.is_available ? (
                    <div className="text-xs font-bold text-[#c85549] text-center py-2 rounded-xl bg-[#c85549]/10">
                      Sold Out
                    </div>
                  ) : qty === 0 ? (
                    <button
                      type="button"
                      onClick={() => setQty(item.id, 1)}
                      className="w-full py-2.5 rounded-xl bg-[#17594a] text-white font-bold text-sm cursor-pointer"
                    >
                      Add to Pre-Order
                    </button>
                  ) : (
                    <div className="flex items-center justify-between bg-[#fdf9f3] rounded-xl border border-[#e5d9c8] p-1">
                      <button
                        type="button"
                        onClick={() => setQty(item.id, qty - 1)}
                        className="w-10 h-9 rounded-lg bg-white border border-[#e5d9c8] font-bold cursor-pointer"
                      >
                        −
                      </button>
                      <span className="font-extrabold text-sm">{qty}</span>
                      <button
                        type="button"
                        onClick={() => setQty(item.id, qty + 1)}
                        className="w-10 h-9 rounded-lg bg-[#17594a] text-white font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Details & Submit */}
      {summary.count > 0 && (
        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-3xl border border-[#e5d9c8] p-5 space-y-4 shadow-sm"
        >
          <h2 className="text-lg font-bold text-[#17594a]">
            2. Your Pickup Details
          </h2>

          {/* Honeypot */}
          <input
            type="text"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
            className="hidden"
            tabIndex={-1}
            autoComplete="off"
          />

          {error && (
            <div className="p-3 rounded-xl bg-[#c85549]/10 border border-[#c85549]/30 text-[#c85549] text-xs font-bold">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your full name *"
              className="px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
            />
            <input
              type="tel"
              required
              maxLength={10}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="10-digit mobile number *"
              className="px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
            />
          </div>

          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address (for Order ID & QR) *"
            className="w-full px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
          />

          <div className="grid grid-cols-2 gap-3">
            <input
              type="date"
              required
              value={pickupDate}
              onChange={(e) => setPickupDate(e.target.value)}
              className="px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
            />
            <select
              value={pickupSlot}
              onChange={(e) => setPickupSlot(e.target.value)}
              className="px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
            >
              <option value="10:00-12:00">10:00 – 12:00</option>
              <option value="12:00-15:00">12:00 – 15:00</option>
              <option value="15:00-18:00">15:00 – 18:00</option>
              <option value="18:00-21:00">18:00 – 21:00</option>
            </select>
          </div>

          <input
            type="text"
            value={messageOnCake}
            onChange={(e) => setMessageOnCake(e.target.value)}
            placeholder="Message on cake (optional)"
            className="w-full px-4 py-3 rounded-xl bg-[#fdf9f3] border border-[#e5d9c8] text-base"
          />

          <div className="p-4 rounded-2xl bg-[#fdf9f3] border border-[#e5d9c8] space-y-1 text-sm">
            <div className="flex justify-between">
              <span>MRP Total ({summary.count} items)</span>
              <span>{inr(summary.mrpTotal)}</span>
            </div>
            <div className="flex justify-between text-[#267354] font-semibold">
              <span>Pre-Order Savings (5% off)</span>
              <span>-{inr(summary.saving)}</span>
            </div>
            <div className="flex justify-between text-lg font-extrabold text-[#17594a] pt-1.5 border-t border-[#e5d9c8]">
              <span>Pay at Stall on Pickup</span>
              <span className="text-[#c85549]">{inr(summary.total)}</span>
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={payAtStallAgreed}
              onChange={(e) => setPayAtStallAgreed(e.target.checked)}
              className="mt-1 w-4 h-4 accent-[#17594a]"
            />
            <span>
              I will collect my order on <strong>{pickupDate}</strong> and pay{" "}
              <strong>{inr(summary.total)}</strong> at the stall.
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-4 rounded-2xl bg-[#c85549] text-white font-extrabold text-base shadow-lg disabled:opacity-50 cursor-pointer"
          >
            {submitting
              ? "Placing Pre-Order…"
              : `Place Pre-Order · ${inr(summary.total)}`}
          </button>
        </form>
      )}
    </main>
  );
}
