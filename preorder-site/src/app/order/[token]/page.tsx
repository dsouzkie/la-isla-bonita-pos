"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import QRCode from "qrcode";

interface PublicOrder {
  order_no: string;
  pickup_code: string;
  customer_name: string;
  pickup_date: string;
  pickup_slot: string | null;
  status: string;
  total: number;
  can_cancel: boolean;
  items: {
    product_name: string;
    weight_size: string;
    quantity: number;
    line_total: number;
  }[];
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

export default function PublicOrderStatusPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token || "";
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [qrUrl, setQrUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    if (!supabaseUrl || !supabaseAnon || !token) {
      setLoading(false);
      return;
    }
    const client = createClient(supabaseUrl, supabaseAnon);
    const { data } = await client.rpc("get_preorder_public", {
      p_token: token,
    });
    if (data) {
      const po = data as PublicOrder;
      setOrder(po);
      setQrUrl(await QRCode.toDataURL(po.pickup_code, { width: 200 }));
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleCancel = async () => {
    if (!window.confirm("Cancel this cake pre-order?")) return;
    const client = createClient(supabaseUrl, supabaseAnon);
    const { error } = await client.rpc("cancel_preorder_public", {
      p_token: token,
    });
    if (error) {
      setMsg(error.message);
    } else {
      setMsg("Your pre-order has been cancelled.");
      await load();
    }
  };

  if (loading) {
    return (
      <main className="max-w-md mx-auto p-6 text-center text-sm">
        Loading your order…
      </main>
    );
  }

  if (!order) {
    return (
      <main className="max-w-md mx-auto p-6 text-center">
        <h1 className="text-xl font-bold text-[#17594a]">Order not found</h1>
      </main>
    );
  }

  return (
    <main className="max-w-md mx-auto p-5 py-8">
      <div className="bg-white rounded-3xl border border-[#e5d9c8] p-6 shadow-md space-y-4 text-center">
        <div className="text-xs font-bold uppercase tracking-widest text-[#17594a]">
          Status: {order.status.replace("_", " ")}
        </div>
        <h1 className="text-3xl font-extrabold font-mono text-[#17594a]">
          {order.order_no}
        </h1>
        <p className="text-sm text-[#1e2421]/75">
          {order.customer_name} · Pickup {order.pickup_date}
          {order.pickup_slot ? ` (${order.pickup_slot})` : ""}
        </p>

        {qrUrl && (
          <img
            src={qrUrl}
            alt={order.pickup_code}
            className="w-44 h-44 mx-auto rounded-xl border border-[#e5d9c8] p-2"
          />
        )}
        <div className="font-mono text-lg font-extrabold text-[#c85549]">
          Code: {order.pickup_code}
        </div>

        <div className="text-left text-sm bg-[#fdf9f3] rounded-xl p-3 space-y-1">
          {order.items.map((it, idx) => (
            <div key={idx} className="flex justify-between">
              <span>
                {it.product_name}
                {it.weight_size ? ` (${it.weight_size})` : ""} × {it.quantity}
              </span>
              <strong>₹{it.line_total}</strong>
            </div>
          ))}
          <div className="flex justify-between font-extrabold pt-2 border-t border-[#e5d9c8]">
            <span>Payable at Stall</span>
            <span className="text-[#c85549]">₹{order.total}</span>
          </div>
        </div>

        {msg && <p className="text-xs font-bold text-[#c85549]">{msg}</p>}

        {order.can_cancel && (
          <button
            type="button"
            onClick={handleCancel}
            className="w-full py-3 rounded-xl bg-[#c85549]/10 text-[#c85549] font-bold text-sm cursor-pointer"
          >
            Cancel Pre-Order
          </button>
        )}
      </div>
    </main>
  );
}
