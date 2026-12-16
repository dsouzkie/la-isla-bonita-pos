"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CalendarCheck,
  Plus,
  Search,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Share2,
  ArrowLeft,
  ArrowRight,
  ChefHat,
  X,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  ExternalLink,
  Printer,
  BarChart3,
  Copy,
  Check,
} from "lucide-react";
import { jsPDF } from "jspdf";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import { useIsLaptop } from "@/lib/use-device";
import { listProducts } from "@/lib/repositories/products";
import {
  adminApprovePreorder,
  adminCreateBulkPreorder,
  adminListPreorders,
  adminMarkBulkDelivered,
  adminMarkBulkPaid,
  adminRejectPreorder,
  adminTogglePreorderPacking,
  findPreorders,
  isOffDayPreorder,
  markPreorderT1Sent,
  markPreorderWhatsAppSent,
  sendPreorderVerifiedEmail,
  unmarkPreorderT1Sent,
  unmarkPreorderWhatsAppSent,
  updatePreorderStatus,
  type AdminPreorderRecord,
  type PreorderRecord,
} from "@/lib/repositories/preorders";
import { formatINR } from "@/lib/sku";
import type { Product } from "@/types/database";

type ViewTab =
  | "review"
  | "packing"
  | "wa_pending"
  | "wa_confirmed"
  | "t1_sent"
  | "bulk"
  | "delivery"
  | "closed";

type PackingFilter =
  | "all"
  | "unpacked"
  | "no_scroll"
  | "done"
  | "on_day"
  | "off_day";

const OFF_DAY_ORDER_NOS = new Set([
  "BLK-0020",
  "BLK-0021",
  "BLK-0033",
  "BLK-0051",
  "JR-0011",
  "JR-0063",
  "JR-0032",
  "JR-0044",
  "JR-0046",
  "JR-0019",
  "JR-0050",
]);

function buildDeliveredWhatsAppUrl(params: {
  phone: string;
  customerName: string;
  orderNo: string;
  itemsSummary: string;
}): string {
  const digits = params.phone.replace(/\D/g, "").slice(-10);
  const msg = [
    `Hi ${params.customerName}! 🎄✨`,
    ``,
    `Your *Marcelino's Festive Cakes* order (*${params.orderNo}*) has been *successfully delivered*! 🍰`,
    `• Items: ${params.itemsSummary}`,
    ``,
    `Thank you so much for ordering with *La Isla Bonita × Marcelino's*. Wishing you and your family a very Merry Christmas! 🎅✨`,
    `— La Isla Bonita (+91 7829000325)`,
  ].join("\n");
  return `https://wa.me/91${digits}?text=${encodeURIComponent(msg)}`;
}

function parseWeightGrams(weightSize: string | null | undefined, name: string): number {
  const src = `${weightSize || ""} ${name || ""}`.toLowerCase();
  const kgMatch = src.match(/(\d+(?:\.\d+)?)\s*k(?:g|ilo)/);
  if (kgMatch) return Math.round(parseFloat(kgMatch[1]) * 1000);
  const gMatch = src.match(/(\d+(?:\.\d+)?)\s*g(?:m|ms|rams?)?\b/);
  if (gMatch) return Math.round(parseFloat(gMatch[1]));
  return 0;
}

function formatWeightKg(grams: number): string {
  if (grams <= 0) return "—";
  if (grams >= 1000) {
    const kg = grams / 1000;
    return `${Number.isInteger(kg) ? kg : Number(kg.toFixed(2))} kg`;
  }
  return `${grams} g`;
}

function baseCakeName(name: string): string {
  return name.replace(/\s*\((250g|500g|1kg|[\d.]+\s*k?g)\)\s*$/i, "").trim();
}

const EVENT_MAPS_URL = "https://maps.app.goo.gl/6bUSPSguM8XtSvRW7";

function buildT1ReminderWhatsAppUrl(params: {
  phone: string;
  customerName: string;
  orderNo: string;
  pickupPin: string;
  itemsSummary: string;
  balanceDue: number;
  breakdownText?: string;
}): string {
  const digits = params.phone.replace(/\D/g, "").slice(-10);
  const balLine = params.breakdownText
    ? `💳 *Balance Due at Pickup:* *${formatINR(params.balanceDue)}* (${params.breakdownText})`
    : `💳 *Balance Due at Pickup:* *${formatINR(params.balanceDue)}*`;
  const msg = [
    `Hi ${params.customerName}! 🎄✨`,
    ``,
    `Friendly reminder to pick up your *Marcelino's Festive Cakes by La Isla Bonita* order *TOMORROW (18 December 2026)*! 🍰`,
    ``,
    `🔑 *Your 4-Digit Pickup PIN:* *${params.pickupPin}*`,
    `🧾 *Order ID:* ${params.orderNo}`,
    `🍰 *Items:* ${params.itemsSummary}`,
    balLine,
    ``,
    `📍 *Pickup Details:*`,
    `• Stall: *La Isla Bonita Stall*`,
    `• Event: *Jingle Rock 2026*`,
    `• Venue: *St. John's Medical College and Hospital*`,
    `• Google Maps: ${EVENT_MAPS_URL}`,
    ``,
    `Just tell us your 4-digit PIN at our stall tomorrow!`,
    `See you soon & Merry Christmas! 🎅✨`,
    `— La Isla Bonita (+91 7829000325)`,
  ].join("\n");
  return `https://wa.me/91${digits}?text=${encodeURIComponent(msg)}`;
}

function buildVerifiedWhatsAppUrl(params: {
  phone: string;
  customerName: string;
  orderNo: string;
  pickupPin: string;
  itemsSummary: string;
  subtotal?: number;
  discountPercent?: number;
  discountAmount?: number;
  total?: number;
  advancePaid: number;
  balanceDue: number;
}): string {
  const digits = params.phone.replace(/\D/g, "").slice(-10);
  const discPct = Number(params.discountPercent ?? 0);
  const discAmt = Number(params.discountAmount ?? 0);
  const subtotal = Number(params.subtotal ?? 0);
  const total = Number(params.total ?? 0);
  const saleTag =
    discPct === 5
      ? "⚡ *Christmas Rush Hour · Flat 5% OFF*"
      : discPct > 0
        ? `🎄 *Festive Pre-Order · ${discPct}% OFF*`
        : "";
  const msg = [
    `Hi ${params.customerName}! 🎄`,
    ``,
    ...(saleTag ? [saleTag] : []),
    `Your cake pre-order *${params.orderNo}* with *La Isla Bonita × Marcelino's* has been *successfully verified*! ✅`,
    ``,
    `🔑 *Your 4-Digit Pickup PIN:* *${params.pickupPin}*`,
    ``,
    `📍 *Pickup Details:*`,
    `• Stall: La Isla Bonita Stall`,
    `• Event: Jingle Rock 2026`,
    `• Date: 18 December 2026`,
    `• Venue: St. John's Medical College and Hospital`,
    `• Google Maps: ${EVENT_MAPS_URL}`,
    ``,
    `🍰 *Order:* ${params.itemsSummary}`,
    ...(subtotal > 0 && discAmt > 0 && total > 0
      ? [
          `🏷️ MRP Subtotal: ${formatINR(subtotal)} (${discPct}% OFF: -${formatINR(discAmt)})`,
          `🧾 Order Total: *${formatINR(total)}*`,
        ]
      : total > 0
        ? [`🧾 Order Total: *${formatINR(total)}*`]
        : []),
    ...(params.advancePaid > 0
      ? [
          `✅ 20% Advance Paid: ${formatINR(params.advancePaid)}`,
          `💳 Balance Due at Pickup: *${formatINR(params.balanceDue)}*`,
        ]
      : [`💳 Amount Payable at Pickup: *${formatINR(params.balanceDue)}*`]),
    ``,
    `Just tell us your 4-digit PIN at our stall to collect your order!`,
    `Wishing you a joyful Merry Christmas! ✨`,
    `— La Isla Bonita (+91 7829000325)`,
  ].join("\n");
  return `https://wa.me/91${digits}?text=${encodeURIComponent(msg)}`;
}

const REJECT_REASONS = [
  "Payment not received",
  "Amount mismatch",
  "Unclear / invalid screenshot",
  "Duplicate order",
  "Other",
];

function isoDateOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export default function PreordersPage() {
  const { isAdmin, canViewStats, hasBrand } = useAuth();
  const canSeeMarcelinoStats =
    isAdmin || (canViewStats && hasBrand("marcelinos"));
  // Admin (Christy), Sheetal, and all Team Members can jump from Lookup -> POS Pickup to collect balance payment
  const canCollectFromLookup = true;

  // Build merged WhatsApp payload (Order Nos, PINs, merged item quantities, combined balance + breakdown)
  const getMergedWaPayload = (po: PreorderRecord) => {
    const phoneKey = (po.customer_phone || "").replace(/\D/g, "").slice(-10);
    const isRegular = !(po.is_bulk_order || po.delivery_address);
    const siblings =
      isRegular && phoneKey.length === 10
        ? orders
            .filter(
              (o) =>
                ["booked", "ready"].includes(o.status) &&
                !(o.is_bulk_order || o.delivery_address) &&
                (o.customer_phone || "").replace(/\D/g, "").slice(-10) === phoneKey
            )
            .sort((a, b) => a.order_no.localeCompare(b.order_no))
        : [po];
    const group = siblings.length > 1 ? siblings : [po];

    const qtyMap = new Map<string, number>();
    for (const o of group) {
      for (const it of o.items || []) {
        const key = it.product_name;
        qtyMap.set(key, (qtyMap.get(key) || 0) + Number(it.quantity || 0));
      }
    }
    const itemsSummary = Array.from(qtyMap.entries())
      .map(([name, qty]) => `${name} × ${qty}`)
      .join(", ");
    const subtotal =
      Math.round(group.reduce((s, o) => s + Number(o.subtotal || 0), 0) * 100) / 100;
    const discountAmount =
      Math.round(group.reduce((s, o) => s + Number(o.discount_amount || 0), 0) * 100) /
      100;
    const total =
      Math.round(group.reduce((s, o) => s + Number(o.total || 0), 0) * 100) / 100;
    const advancePaid =
      Math.round(group.reduce((s, o) => s + Number(o.advance_amount || 0), 0) * 100) / 100;
    const balanceDue =
      Math.round(
        group.reduce((s, o) => s + Number(o.balance_amount ?? o.total ?? 0), 0) * 100
      ) / 100;
    const breakdownText =
      group.length > 1
        ? group.map((o) => formatINR(Number(o.balance_amount ?? o.total ?? 0))).join(" + ")
        : undefined;

    return {
      phone: po.customer_phone,
      customerName: group[0].customer_name,
      orderNo: group.map((o) => o.order_no).join(" / "),
      pickupPin: group.map((o) => o.pickup_code).join(" / "),
      itemsSummary,
      subtotal,
      discountPercent: Number(group[0].discount_percent ?? 0),
      discountAmount,
      total,
      advancePaid,
      balanceDue,
      breakdownText,
    };
  };
  const { isLaptop } = useIsLaptop();

  const [orders, setOrders] = useState<PreorderRecord[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<AdminPreorderRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ViewTab>("review");
  const [reviewSearch, setReviewSearch] = useState("");
  const [packingSearch, setPackingSearch] = useState("");
  const [packingFilter, setPackingFilter] = useState<PackingFilter>("all");
  const [savingPackKey, setSavingPackKey] = useState<string | null>(null);
  const [didAutoSelectVerify, setDidAutoSelectVerify] = useState(false);
  const [search, setSearch] = useState("");
  const [busyVerifyId, setBusyVerifyId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminPreorderRecord | null>(null);
  const [rejectReason, setRejectReason] = useState(REJECT_REASONS[0]);
  const [justApprovedOrder, setJustApprovedOrder] =
    useState<AdminPreorderRecord | null>(null);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Create Special / Bulk Pre-Order 3-Step Wizard
  const [createOpen, setCreateOpen] = useState(false);
  const [createStep, setCreateStep] = useState<1 | 2 | 3>(1);
  const [cName, setCName] = useState("");
  const [cPhone, setCPhone] = useState("");
  const [cEmail, setCEmail] = useState("");
  const [cAddress, setCAddress] = useState("");
  const [cDate, setCDate] = useState("2026-12-18");
  const [cDiscPct, setCDiscPct] = useState("10");
  const [cPayType, setCPayType] = useState<"advance" | "full">("advance");
  const [cPayMethod, setCPayMethod] = useState<"Cash" | "Direct UPI" | "Bank Transfer / Other">("Cash");
  const [cAdvancePaid, setCAdvancePaid] = useState("");
  const [cPaymentNote, setCPaymentNote] = useState("");
  const [cNotes, setCNotes] = useState("");
  const [cItems, setCItems] = useState<{ product_id: string; quantity: number }[]>(
    []
  );
  const [saving, setSaving] = useState(false);
  const [completingSpecialId, setCompletingSpecialId] = useState<string | null>(null);
  const [createErr, setCreateErr] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [po, prods, pending] = await Promise.all([
        findPreorders(""),
        listProducts(false),
        isAdmin ? adminListPreorders("PENDING_VERIFICATION", "") : Promise.resolve([]),
      ]);
      setOrders(po);
      setProducts(prods);
      setPendingApprovals(pending);
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not load pre-orders.",
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin, didAutoSelectVerify]);

  const handleTogglePacking = async (
    po: PreorderRecord,
    field: "is_packed" | "scroll_put_in"
  ) => {
    const nextVal = !Boolean(po[field]);
    const key = `${po.id}:${field}`;
    setSavingPackKey(key);
    setOrders((prev) =>
      prev.map((o) => (o.id === po.id ? { ...o, [field]: nextVal } : o))
    );
    try {
      await adminTogglePreorderPacking(po.id, { [field]: nextVal });
    } catch (err) {
      setOrders((prev) =>
        prev.map((o) => (o.id === po.id ? { ...o, [field]: !nextVal } : o))
      );
      setToast({
        type: "err",
        text:
          err instanceof Error
            ? err.message
            : "Could not save packing status. Please try again.",
      });
    } finally {
      setSavingPackKey(null);
    }
  };

  const packingOrders = useMemo(() => {
    return orders
      .filter((o) => o.status !== "cancelled" && o.status !== "no_show")
      .sort((a, b) => {
        const aBulk = a.is_bulk_order ? 1 : 0;
        const bBulk = b.is_bulk_order ? 1 : 0;
        if (aBulk !== bBulk) return aBulk - bBulk;
        return a.order_no.localeCompare(b.order_no);
      });
  }, [orders]);

  const packingStats = useMemo(() => {
    const total = packingOrders.length;
    const packed = packingOrders.filter((o) => Boolean(o.is_packed)).length;
    const scroll = packingOrders.filter((o) => Boolean(o.scroll_put_in)).length;
    const both = packingOrders.filter(
      (o) => Boolean(o.is_packed) && Boolean(o.scroll_put_in)
    ).length;
    return { total, packed, scroll, both };
  }, [packingOrders]);

  const filteredPackingOrders = useMemo(() => {
    const q = packingSearch.trim().toLowerCase();
    return packingOrders.filter((o) => {
      const isOffDay = Boolean(o.is_bulk_order) || OFF_DAY_ORDER_NOS.has(o.order_no);
      const isPacked = Boolean(o.is_packed);
      const hasScroll = Boolean(o.scroll_put_in);
      if (packingFilter === "unpacked" && isPacked) return false;
      if (packingFilter === "no_scroll" && hasScroll) return false;
      if (packingFilter === "done" && !(isPacked && hasScroll)) return false;
      if (packingFilter === "on_day" && isOffDay) return false;
      if (packingFilter === "off_day" && !isOffDay) return false;
      if (!q) return true;
      return (
        o.order_no.toLowerCase().includes(q) ||
        o.pickup_code.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.customer_phone.toLowerCase().includes(q) ||
        o.items.some((it) => it.product_name.toLowerCase().includes(q))
      );
    });
  }, [packingOrders, packingSearch, packingFilter]);

  const handleApprovePreorder = async (order: AdminPreorderRecord) => {
    setBusyVerifyId(order.id);
    setToast(null);
    try {
      await adminApprovePreorder(order.id);
      sendPreorderVerifiedEmail(order).catch(() => {});
      setJustApprovedOrder(order);
      setToast({
        type: "ok",
        text: `Verified ${order.order_id} (PIN ${order.pickup_pin}) — confirmation email sent & now live in POS Pickup tab!`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to approve pre-order.",
      });
    } finally {
      setBusyVerifyId(null);
    }
  };

  const handleConfirmRejectPreorder = async () => {
    if (!rejectTarget) return;
    setBusyVerifyId(rejectTarget.id);
    setToast(null);
    try {
      await adminRejectPreorder(rejectTarget.id, rejectReason);
      setToast({
        type: "ok",
        text: `Rejected ${rejectTarget.order_id} (${rejectReason}).`,
      });
      setRejectTarget(null);
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to reject pre-order.",
      });
    } finally {
      setBusyVerifyId(null);
    }
  };

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const marcelinosProducts = useMemo(
    () =>
      products.filter(
        (p) => p.is_active && !p.is_combo && p.brand_id === "marcelinos"
      ),
    [products]
  );

  const todayStr = isoDateOffset(0);

  const waCounts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let t1Sent = 0;
    let bulk = 0;
    let delivery = 0;
    for (const o of orders) {
      if (!["booked", "ready"].includes(o.status)) continue;
      if (o.is_bulk_order || o.delivery_address) {
        if (o.invoice_id) delivery++;
        else bulk++;
        continue; // Keep Bulk / Special Orders completely separate from regular stall Pre-Orders
      }
      if (!o.whatsapp_confirmed_sent_at) pending++;
      else if (!o.reminder_sent_at) confirmed++;
      else t1Sent++;
    }
    return { pending, confirmed, t1Sent, bulk, delivery };
  }, [orders]);

  const handleMarkWaSent = async (po: PreorderRecord) => {
    try {
      await markPreorderWhatsAppSent(po.id);
      setOrders((prev) =>
        prev.map((o) =>
          o.id === po.id
            ? { ...o, whatsapp_confirmed_sent_at: new Date().toISOString() }
            : o
        )
      );
      setToast({
        type: "ok",
        text: `${po.order_no} moved to "WA Confirmed / T-1 Reminder"!`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not update WhatsApp status.",
      });
    }
  };

  const handleMarkT1Sent = async (po: PreorderRecord) => {
    try {
      await markPreorderT1Sent(po.id);
      setOrders((prev) =>
        prev.map((o) =>
          o.id === po.id
            ? {
                ...o,
                whatsapp_confirmed_sent_at:
                  o.whatsapp_confirmed_sent_at || new Date().toISOString(),
                reminder_sent_at: new Date().toISOString(),
              }
            : o
        )
      );
      setToast({
        type: "ok",
        text: `${po.order_no} moved to "Final Pickup (T-1 Sent)"!`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not update T-1 reminder status.",
      });
    }
  };

  const handleUnmarkWaSent = async (po: PreorderRecord) => {
    try {
      await unmarkPreorderWhatsAppSent(po.id);
      setOrders((prev) =>
        prev.map((o) =>
          o.id === po.id
            ? { ...o, whatsapp_confirmed_sent_at: null, reminder_sent_at: null }
            : o
        )
      );
      setToast({
        type: "ok",
        text: `${po.order_no} moved back to "1. Send WhatsApp".`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not move order back.",
      });
    }
  };

  const handleUnmarkT1Sent = async (po: PreorderRecord) => {
    try {
      await unmarkPreorderT1Sent(po.id);
      setOrders((prev) =>
        prev.map((o) =>
          o.id === po.id ? { ...o, reminder_sent_at: null } : o
        )
      );
      setToast({
        type: "ok",
        text: `${po.order_no} moved back to "2. WA Confirmed / T-1".`,
      });
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Could not move order back.",
      });
    }
  };

  const handleReceiveSpecialFullPayment = async (po: PreorderRecord) => {
    const isPayAndDeliver = po.order_no === "BLK-0033";
    const ok = window.confirm(
      isPayAndDeliver
        ? `Confirm FULL PAYMENT received & DELIVERED for ${po.order_no} (${po.customer_name}) — ${formatINR(po.total)}?\n\nThis will generate the Final Invoice under Jingle Rock Pre Orders, add ${formatINR(po.total)} to Marcelino's revenue & profit, deduct Reserved Pickup Stock immediately, and move the order to Completed.`
        : `Mark FULL PAYMENT received for ${po.order_no} (${po.customer_name}) — ${formatINR(po.total)}?\n\nThis will generate the Final Invoice under Jingle Rock Pre Orders, add ${formatINR(po.total)} to Marcelino's revenue & profit, and move the order to the Delivery tab (stock deducts when marked Delivered).`
    );
    if (!ok) return;
    setCompletingSpecialId(po.id);
    setToast(null);
    try {
      const inv = await adminMarkBulkPaid(po.id);
      if (isPayAndDeliver) {
        await adminMarkBulkDelivered(po.id);
        setToast({
          type: "ok",
          text: `${po.order_no} marked Paid & Delivered! Final Invoice ${inv.invoice_number} created, added to Marcelino's stats & reserved stock deducted.`,
        });
      } else {
        setToast({
          type: "ok",
          text: `${po.order_no} marked Paid! Final Invoice ${inv.invoice_number} created & moved to Delivery tab.`,
        });
      }
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text:
          err instanceof Error
            ? err.message
            : "Could not mark full payment for this bulk order.",
      });
    } finally {
      setCompletingSpecialId(null);
    }
  };

  const handleMarkBulkDelivered = async (po: PreorderRecord) => {
    const ok = window.confirm(
      `Mark ${po.order_no} (${po.customer_name}) as DELIVERED?\n\nThis will deduct its cakes from Reserved Pickup Stock and move the order to Completed.`
    );
    if (!ok) return;
    setCompletingSpecialId(po.id);
    setToast(null);
    try {
      await adminMarkBulkDelivered(po.id);
      setToast({
        type: "ok",
        text: `${po.order_no} marked Delivered & deducted from Reserved Pickup Stock!`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text:
          err instanceof Error
            ? err.message
            : "Could not mark order as delivered.",
      });
    } finally {
      setCompletingSpecialId(null);
    }
  };

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      const isBulk = Boolean(o.is_bulk_order || o.delivery_address);
      if (tab === "wa_pending") {
        if (isBulk || !["booked", "ready"].includes(o.status) || o.whatsapp_confirmed_sent_at)
          return false;
      } else if (tab === "wa_confirmed") {
        if (
          isBulk ||
          !["booked", "ready"].includes(o.status) ||
          !o.whatsapp_confirmed_sent_at ||
          o.reminder_sent_at
        )
          return false;
      } else if (tab === "t1_sent") {
        if (isBulk || !["booked", "ready"].includes(o.status) || !o.reminder_sent_at)
          return false;
      } else if (tab === "bulk") {
        if (!["booked", "ready"].includes(o.status) || !isBulk || Boolean(o.invoice_id))
          return false;
      } else if (tab === "delivery") {
        if (!["booked", "ready"].includes(o.status) || !isBulk || !o.invoice_id)
          return false;
      } else if (tab === "closed") {
        if (["booked", "ready"].includes(o.status)) return false;
      }

      if (!q) return true;
      return (
        o.order_no.toLowerCase().includes(q) ||
        o.pickup_code.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.customer_phone.includes(q)
      );
    });
  }, [orders, tab, search]);

  // Production / Bake Sheet grouped by pickup_date -> product
  const bakeSheet = useMemo(() => {
    const map = new Map<
      string,
      Map<string, { name: string; size: string; qty: number }>
    >();
    for (const o of orders) {
      if (!["booked", "ready"].includes(o.status)) continue;
      if (!map.has(o.pickup_date)) map.set(o.pickup_date, new Map());
      const dateMap = map.get(o.pickup_date)!;
      for (const item of o.items) {
        const key = `${item.product_name}||${item.weight_size || ""}`;
        const prev = dateMap.get(key) || {
          name: item.product_name,
          size: item.weight_size || "",
          qty: 0,
        };
        prev.qty += item.quantity;
        dateMap.set(key, prev);
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, itemsMap]) => ({
        date,
        items: Array.from(itemsMap.values()).sort((a, b) => b.qty - a.qty),
      }));
  }, [orders]);

  // Comprehensive Pre-Orders Review Analytics (Product × Weight, Revenue, Cost, Profit)
  const reviewStats = useMemo(() => {
    const prodById = new Map<string, Product>();
    const prodByName = new Map<string, Product>();
    for (const p of products) {
      prodById.set(p.id, p);
      prodByName.set(p.name.trim().toLowerCase(), p);
    }

    // Include ALL verified/active/completed pre-orders AND bulk orders in Pre-Order Stats
    const included = orders.filter(
      (o) =>
        o.status === "booked" ||
        o.status === "ready" ||
        o.status === "picked_up"
    );

    let totalOrders = included.length;
    let openOrders = 0;
    let pickedUpOrders = 0;
    let bulkOrders = 0;
    let totalPieces = 0;
    let totalGrams = 0;
    let totalMrp = 0;
    let totalDiscount = 0;
    let totalRevenue = 0;
    let totalAdvance = 0;
    let totalBalance = 0;
    let totalCost = 0;

    type SkuRow = {
      key: string;
      family: string;
      productName: string;
      weightLabel: string;
      unitGrams: number;
      qty: number;
      orderCount: number;
      totalGrams: number;
      revenue: number;
      cost: number;
      profit: number;
    };

    const skuMap = new Map<string, SkuRow>();
    const skuOrdersSeen = new Map<string, Set<string>>();

    for (const o of included) {
      if (o.status === "picked_up") pickedUpOrders++;
      else openOrders++;
      if (o.is_bulk_order || o.delivery_address) bulkOrders++;

      const orderTotal = Number(o.total || 0);
      const orderAdv = Number(o.advance_amount || 0);
      const orderBal = Number(
        o.balance_amount ?? Math.max(0, orderTotal - orderAdv)
      );

      totalMrp += Number(o.subtotal || 0);
      totalDiscount += Number(o.discount_amount || 0);
      totalRevenue += orderTotal;
      totalAdvance += orderAdv;
      totalBalance += orderBal;

      for (const it of o.items) {
        const qty = Number(it.quantity || 0);
        if (qty <= 0) continue;
        const prod =
          prodById.get(it.product_id) ||
          prodByName.get((it.product_name || "").trim().toLowerCase());
        const unitCost = Number(prod?.cost_price ?? 0);
        const unitGrams = parseWeightGrams(
          it.weight_size || prod?.weight_size,
          it.product_name
        );
        const weightLabel =
          (it.weight_size || prod?.weight_size || "").trim() ||
          (unitGrams > 0 ? formatWeightKg(unitGrams) : "Standard");
        const family = baseCakeName(it.product_name || prod?.name || "Cake");
        const key = `${family.toLowerCase()}||${weightLabel.toLowerCase()}`;

        const lineRev = Number(it.line_total || Number(it.unit_price || 0) * qty);
        const lineCost = unitCost * qty;
        const lineGrams = unitGrams * qty;

        totalPieces += qty;
        totalGrams += lineGrams;
        totalCost += lineCost;

        if (!skuOrdersSeen.has(key)) skuOrdersSeen.set(key, new Set());
        skuOrdersSeen.get(key)!.add(o.id);

        const prev = skuMap.get(key) || {
          key,
          family,
          productName: it.product_name,
          weightLabel,
          unitGrams,
          qty: 0,
          orderCount: 0,
          totalGrams: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
        };
        prev.qty += qty;
        prev.totalGrams += lineGrams;
        prev.revenue += lineRev;
        prev.cost += lineCost;
        prev.profit = prev.revenue - prev.cost;
        prev.orderCount = skuOrdersSeen.get(key)!.size;
        skuMap.set(key, prev);
      }
    }

    // Group SKU rows by cake family
    const familyMap = new Map<
      string,
      {
        family: string;
        totalQty: number;
        totalGrams: number;
        revenue: number;
        cost: number;
        profit: number;
        variants: SkuRow[];
      }
    >();

    for (const row of skuMap.values()) {
      const f = familyMap.get(row.family) || {
        family: row.family,
        totalQty: 0,
        totalGrams: 0,
        revenue: 0,
        cost: 0,
        profit: 0,
        variants: [],
      };
      f.totalQty += row.qty;
      f.totalGrams += row.totalGrams;
      f.revenue += row.revenue;
      f.cost += row.cost;
      f.profit += row.profit;
      f.variants.push(row);
      familyMap.set(row.family, f);
    }

    const families = Array.from(familyMap.values())
      .map((f) => ({
        ...f,
        variants: f.variants.sort(
          (a, b) => a.unitGrams - b.unitGrams || a.weightLabel.localeCompare(b.weightLabel)
        ),
      }))
      .sort((a, b) => b.totalQty - a.totalQty);

    const netProfit = totalRevenue - totalCost;
    const netMarginPct =
      totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0;

    return {
      included,
      totalOrders,
      openOrders,
      pickedUpOrders,
      bulkOrders,
      pendingCount: pendingApprovals.length,
      totalPieces,
      totalGrams,
      totalMrp,
      totalDiscount,
      totalRevenue,
      totalAdvance,
      totalBalance,
      totalCost,
      netProfit,
      netMarginPct,
      families,
      allVariants: Array.from(skuMap.values()).sort(
        (a, b) =>
          a.family.localeCompare(b.family) ||
          a.unitGrams - b.unitGrams
      ),
    };
  }, [orders, products, pendingApprovals.length]);

  const filteredReviewOrders = useMemo(() => {
    const q = reviewSearch.trim().toLowerCase();
    if (!q) return reviewStats.included;
    return reviewStats.included.filter(
      (o) =>
        o.order_no.toLowerCase().includes(q) ||
        o.pickup_code.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.customer_phone.toLowerCase().includes(q)
    );
  }, [reviewStats.included, reviewSearch]);

  const handlePrintBakePdf = () => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.setFillColor(23, 89, 74);
    doc.rect(0, 0, 210, 8, "F");
    doc.setFont("times", "bold");
    doc.setFontSize(18);
    doc.setTextColor(23, 89, 74);
    doc.text("Marcelino's — Pre-Order Bake Sheet", 16, 20);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(90, 90, 90);
    doc.text(`Generated ${new Date().toLocaleString("en-IN")}`, 16, 26);

    let y = 36;
    for (const day of bakeSheet) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.setTextColor(200, 85, 73);
      doc.text(`Pickup Date: ${day.date}`, 16, y);
      y += 6;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10.5);
      doc.setTextColor(30, 36, 33);
      for (const it of day.items) {
        doc.text(
          `• ${it.name}${it.size ? ` (${it.size})` : ""}`,
          20,
          y
        );
        doc.setFont("helvetica", "bold");
        doc.text(`${it.qty} pcs`, 190, y, { align: "right" });
        doc.setFont("helvetica", "normal");
        y += 6;
      }
      y += 4;
    }
    doc.save(`marcelinos-bake-sheet-${todayStr}.pdf`);
  };

  const handleStatusChange = async (
    po: PreorderRecord,
    next: "ready" | "cancelled" | "booked"
  ) => {
    setToast(null);
    let reason: string | undefined;
    if (next === "cancelled") {
      const r = window.prompt(`Reason for cancelling ${po.order_no}:`);
      if (r === null) return;
      reason = r || "Cancelled by team member";
    }
    try {
      await updatePreorderStatus(po.id, next, reason);
      setToast({
        type: "ok",
        text: `${po.order_no} updated to ${next.toUpperCase()}.`,
      });
      await loadAll();
    } catch (err) {
      setToast({
        type: "err",
        text: err instanceof Error ? err.message : "Status update failed.",
      });
    }
  };

  const bulkDraftSubtotal = useMemo(() => {
    return cItems.reduce((sum, row) => {
      const prod = products.find((p) => p.id === row.product_id);
      return sum + (prod ? Number(prod.selling_price) * row.quantity : 0);
    }, 0);
  }, [cItems, products]);

  const bulkDraftDiscPct = Math.max(
    0,
    Math.min(100, parseFloat(cDiscPct || "0") || 0)
  );
  const bulkDraftTotal = Math.max(
    0,
    Math.round(bulkDraftSubtotal * (1 - bulkDraftDiscPct / 100) * 100) / 100
  );
  const bulkDraftAdvance =
    cPayType === "full"
      ? bulkDraftTotal
      : Math.min(
          bulkDraftTotal,
          Math.max(
            0,
            cAdvancePaid.trim() === ""
              ? Math.ceil(bulkDraftTotal * 0.2)
              : parseFloat(cAdvancePaid) || 0
          )
        );
  const bulkDraftBalance = Math.max(
    0,
    Math.round((bulkDraftTotal - bulkDraftAdvance) * 100) / 100
  );

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    if (cItems.length === 0) {
      setCreateErr("Add at least one product.");
      return;
    }
    const cleanPhone = cPhone.replace(/\D/g, "").slice(-10);
    if (cleanPhone.length !== 10) {
      setCreateErr("Please enter a valid 10-digit phone number.");
      return;
    }
    setSaving(true);
    try {
      const combinedPaymentNote = [
        `${cPayType === "full" ? "Full Payment" : "Advance"} via ${cPayMethod}`,
        cPaymentNote.trim(),
      ]
        .filter(Boolean)
        .join(" · ");
      const res = await adminCreateBulkPreorder({
        items: cItems,
        customer_name: cName,
        customer_phone: cleanPhone,
        customer_email: cEmail || undefined,
        delivery_address: cAddress || undefined,
        pickup_date: cDate,
        discount_percent: bulkDraftDiscPct,
        advance_paid: bulkDraftAdvance,
        payment_note: combinedPaymentNote,
        notes: cNotes || undefined,
        is_bulk: true,
      });
      setCreateOpen(false);
      setCreateStep(1);
      setCName("");
      setCPhone("");
      setCEmail("");
      setCAddress("");
      setCDiscPct("10");
      setCPayType("advance");
      setCPayMethod("Cash");
      setCAdvancePaid("");
      setCPaymentNote("");
      setCNotes("");
      setCItems([]);
      setTab("bulk");
      setToast({
        type: "ok",
        text: `Created Special Pre-Order ${res.order_no} (PIN ${res.pickup_code}) in Special Pre-Orders tab! Tap "Received Full Payment" when paid in full to add to revenue.`,
      });
      await loadAll();
    } catch (err) {
      setCreateErr(
        err instanceof Error ? err.message : "Could not create bulk/special order."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany flex items-center gap-2">
              <CalendarCheck className="w-7 h-7 text-cranberry" />
              <span>Pre-Order Stats &amp; Orders</span>
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Live pre-order totals, product weights &amp; pickup tracking
            </p>
          </div>

            <div className="flex items-center gap-2">
            {canCollectFromLookup && (
              <Link
                href="/pos?mode=pickup"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-pine hover:bg-pine/90 text-white font-bold text-xs sm:text-sm shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Collect Pre-Order Pickup</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setCreateErr(null);
                  setCreateStep(1);
                  setCPayType("advance");
                  setCPayMethod("Cash");
                  setCDiscPct("10");
                  setCAdvancePaid("");
                  setCItems(
                    marcelinosProducts[0]
                      ? [{ product_id: marcelinosProducts[0].id, quantity: 1 }]
                      : []
                  );
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-xs sm:text-sm shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add Special / Bulk Pre-Order</span>
              </button>
            )}
          </div>
        </div>

        {justApprovedOrder && (
          <div className="p-4 rounded-2xl bg-[#25D366]/10 border-2 border-[#25D366]/50 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="space-y-0.5">
              <div className="text-sm font-extrabold text-pine flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {justApprovedOrder.order_id} verified! Send confirmation to{" "}
                  {justApprovedOrder.customer_name}
                </span>
              </div>
              <p className="text-xs text-espresso/75">
                PIN <strong className="font-mono">{justApprovedOrder.pickup_pin}</strong> ·{" "}
                {justApprovedOrder.customer_phone} · Balance:{" "}
                <strong>{formatINR(justApprovedOrder.balance_due)}</strong>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={buildVerifiedWhatsAppUrl({
                  phone: justApprovedOrder.customer_phone,
                  customerName: justApprovedOrder.customer_name,
                  orderNo: justApprovedOrder.order_id,
                  pickupPin: justApprovedOrder.pickup_pin,
                  itemsSummary: justApprovedOrder.items
                    .map((it) => `${it.name} × ${it.qty}`)
                    .join(", "),
                  advancePaid: justApprovedOrder.advance_paid,
                  balanceDue: justApprovedOrder.balance_due,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-extrabold text-xs sm:text-sm shadow-sm"
              >
                <Share2 className="w-4 h-4" />
                <span>Send Verified on WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => setJustApprovedOrder(null)}
                className="p-2 rounded-xl border border-border-warm bg-white text-espresso/60 hover:text-espresso cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {toast && (
          <div
            className={`p-3.5 rounded-xl border text-sm font-medium flex items-center gap-2 ${
              toast.type === "ok"
                ? "bg-pine/10 border-pine/30 text-pine"
                : "bg-cranberry/10 border-cranberry/30 text-cranberry"
            }`}
          >
            {toast.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}

        {/* Filter Tabs (Team Members see Pre-Order Stats only; Admin sees all tabs) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            isAdmin
              ? ([
                  { id: "review", label: "Pre-Order Stats", count: reviewStats.totalOrders },
                  { id: "packing", label: "Packing Checker", count: packingStats.both },
                  { id: "wa_pending", label: "1. Send WhatsApp", count: waCounts.pending },
                  { id: "wa_confirmed", label: "2. WA Confirmed / T-1", count: waCounts.confirmed },
                  { id: "t1_sent", label: "3. Final Pickup (T-1 Sent)", count: waCounts.t1Sent },
                  { id: "bulk", label: "Bulk / Special Orders", count: waCounts.bulk },
                  { id: "delivery", label: "Delivery", count: waCounts.delivery },
                  { id: "closed", label: "Completed / Cancelled", count: null },
                ] as const)
              : ([
                  {
                    id: "review",
                    label: canSeeMarcelinoStats
                      ? "Pre-Order Stats"
                      : "Pre-Order Lookup",
                    count: reviewStats.totalOrders,
                  },
                ] as const)
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap cursor-pointer ${
                tab === t.id
                  ? "bg-mahogany text-parchment shadow-xs"
                  : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
              }`}
            >
              <span>{t.label}</span>
              {t.count !== null && t.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                    tab === t.id
                      ? "bg-gold text-mahogany"
                      : "bg-mahogany/10 text-mahogany"
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {tab === "review" ? (
          <div className="space-y-5">
            {loading ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/60">
                Loading pre-order stats…
              </div>
            ) : (
              <>
                {canSeeMarcelinoStats && (
                  <>
                {/* Top KPI Cards */}
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
                  <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                      Total Pre-Orders
                    </div>
                    <div className="font-mono text-2xl sm:text-3xl font-black text-mahogany mt-1">
                      {reviewStats.totalOrders}
                    </div>
                    <div className="text-[11px] text-espresso/65 mt-1 space-x-2">
                      <span>{reviewStats.openOrders} open</span>
                      {reviewStats.pickedUpOrders > 0 && (
                        <span>· {reviewStats.pickedUpOrders} picked up</span>
                      )}
                      {reviewStats.bulkOrders > 0 && (
                        <span>· {reviewStats.bulkOrders} bulk</span>
                      )}
                      {reviewStats.pendingCount > 0 && (
                        <span className="text-cranberry font-bold">
                          · {reviewStats.pendingCount} pending
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                      Total Cakes &amp; Weight
                    </div>
                    <div className="font-mono text-2xl sm:text-3xl font-black text-mahogany mt-1">
                      {reviewStats.totalPieces}{" "}
                      <span className="text-sm font-bold text-espresso/65">pcs</span>
                    </div>
                    <div className="text-xs font-extrabold text-pine mt-1">
                      Total Weight: {formatWeightKg(reviewStats.totalGrams)}
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                      Total Revenue (100%)
                    </div>
                    <div className="font-mono text-2xl sm:text-3xl font-black text-mahogany mt-1">
                      {formatINR(reviewStats.totalRevenue)}
                    </div>
                    <div className="text-[11px] text-espresso/65 mt-1">
                      MRP {formatINR(reviewStats.totalMrp)} · Disc −
                      {formatINR(reviewStats.totalDiscount)}
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                      Advance vs Balance Due
                    </div>
                    <div className="font-mono text-xl sm:text-2xl font-black text-pine mt-1">
                      {formatINR(reviewStats.totalAdvance)}{" "}
                      <span className="text-xs font-bold text-espresso/60">paid</span>
                    </div>
                    <div className="text-xs font-extrabold text-cranberry mt-1">
                      Balance Due (18 Dec): {formatINR(reviewStats.totalBalance)}
                    </div>
                  </div>

                  {canViewStats && (
                    <>
                      <div className="bg-white rounded-2xl border border-border-warm p-4 shadow-xs">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                          Total Making Cost
                        </div>
                        <div className="font-mono text-2xl sm:text-3xl font-black text-espresso mt-1">
                          {formatINR(reviewStats.totalCost)}
                        </div>
                        <div className="text-[11px] text-espresso/65 mt-1">
                          Based on live product cost prices
                        </div>
                      </div>

                      <div className="bg-pine/10 rounded-2xl border border-pine/30 p-4 shadow-xs">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-pine">
                          Net Profit &amp; Margin
                        </div>
                        <div className="font-mono text-2xl sm:text-3xl font-black text-pine mt-1">
                          {formatINR(reviewStats.netProfit)}
                        </div>
                        <div className="text-[11px] font-bold text-pine/90 mt-1">
                          {reviewStats.netMarginPct.toFixed(1)}% net margin · 0% platform fee
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Product & Weight Breakdown (Whole List: 250g × X, 500g × Y, 1kg × Z) */}
                <div className="bg-white rounded-2xl border border-border-warm p-4 sm:p-5 space-y-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-serif text-lg sm:text-xl font-bold text-mahogany flex items-center gap-2">
                      <BarChart3 className="w-5 h-5 text-cranberry" />
                      <span>Product &amp; Weight Breakdown</span>
                    </h2>
                    <span className="text-xs font-bold text-espresso/65">
                      {reviewStats.allVariants.length} SKUs ·{" "}
                      {formatWeightKg(reviewStats.totalGrams)}
                    </span>
                  </div>

                  {reviewStats.families.length === 0 ? (
                    <div className="text-sm text-espresso/60 py-6 text-center">
                      No verified pre-orders yet.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {reviewStats.families.map((fam) => (
                        <div
                          key={fam.family}
                          className="rounded-2xl border border-border-warm bg-parchment/40 overflow-hidden"
                        >
                          <div className="px-4 py-3 bg-mahogany/5 border-b border-border-warm flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-serif text-base sm:text-lg font-bold text-mahogany">
                                {fam.family}
                              </div>
                              <div className="text-xs font-bold text-espresso/75 mt-0.5">
                                {fam.variants
                                  .map((v) => `${v.weightLabel} ×${v.qty}`)
                                  .join("  ·  ")}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-mono text-sm sm:text-base font-black text-mahogany">
                                {fam.totalQty} pcs · {formatWeightKg(fam.totalGrams)}
                              </div>
                              <div className="text-[11px] font-bold text-pine">
                                Rev {formatINR(fam.revenue)}
                                {canViewStats
                                  ? ` · Cost ${formatINR(fam.cost)} · Profit ${formatINR(fam.profit)}`
                                  : ""}
                              </div>
                            </div>
                          </div>

                          <div className="divide-y divide-border-warm/60">
                            {fam.variants.map((v) => (
                              <div
                                key={v.key}
                                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white/80 text-xs sm:text-sm"
                              >
                                <div className="flex items-center gap-2.5">
                                  <span className="px-2.5 py-1 rounded-lg bg-mahogany text-parchment font-mono font-extrabold text-xs">
                                    {v.weightLabel} × {v.qty}
                                  </span>
                                  <div>
                                    <div className="font-bold text-espresso">
                                      {formatWeightKg(v.totalGrams)} total
                                    </div>
                                    <div className="text-[11px] text-espresso/60">
                                      Across {v.orderCount}{" "}
                                      {v.orderCount === 1 ? "order" : "orders"}
                                    </div>
                                  </div>
                                </div>
                                <div className="text-right font-mono">
                                  <div className="font-extrabold text-mahogany">
                                    {formatINR(v.revenue)}
                                  </div>
                                  {canViewStats && (
                                    <div className="text-[11px] text-pine font-bold">
                                      Cost {formatINR(v.cost)} · Profit{" "}
                                      {formatINR(v.profit)}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                  </>
                )}

                {/* Whole Orders List Table with Instant Search */}
                <div className="bg-white rounded-2xl border border-border-warm p-4 sm:p-5 space-y-3 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <h2 className="font-serif text-lg font-bold text-mahogany">
                      All Included Pre-Orders ({filteredReviewOrders.length}
                      {reviewSearch.trim() ? ` of ${reviewStats.included.length}` : ""})
                    </h2>
                    <div className="relative w-full sm:w-72">
                      <Search className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={reviewSearch}
                        onChange={(e) => setReviewSearch(e.target.value)}
                        placeholder="Search name, PIN, order ID, phone…"
                        className="w-full pl-9 pr-3 py-2 rounded-xl bg-parchment border border-border-warm text-xs sm:text-sm"
                      />
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm border-collapse">
                      <thead>
                        <tr className="border-b border-border-warm text-[11px] uppercase tracking-wider text-espresso/60">
                          <th className="py-2 pr-3">Order / PIN</th>
                          <th className="py-2 pr-3">Customer</th>
                          <th className="py-2 pr-3">Items (Weight × Qty)</th>
                          <th className="py-2 pr-3 text-right">Total</th>
                          <th className="py-2 pr-3 text-right">Advance</th>
                          <th className="py-2 text-right">Balance</th>
                          {canCollectFromLookup && (
                            <th className="py-2 pl-3 text-right">Pickup</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-warm/60">
                        {filteredReviewOrders.length === 0 ? (
                          <tr>
                            <td
                              colSpan={canCollectFromLookup ? 7 : 6}
                              className="py-6 text-center text-xs text-espresso/60"
                            >
                              No matching pre-orders found.
                            </td>
                          </tr>
                        ) : (
                          filteredReviewOrders.map((o) => (
                          <tr key={o.id} className="hover:bg-parchment/40">
                            <td className="py-2.5 pr-3 font-mono whitespace-nowrap">
                              <div className="font-extrabold text-mahogany">
                                {o.order_no}
                              </div>
                              <div className="text-[11px] text-espresso/65">
                                PIN {o.pickup_code}
                              </div>
                              {o.created_at && (
                                <div className="text-[10px] text-espresso/55 font-sans mt-0.5">
                                  {new Date(o.created_at).toLocaleString("en-IN", {
                                    day: "2-digit",
                                    month: "short",
                                    hour: "numeric",
                                    minute: "2-digit",
                                    hour12: true,
                                  })}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-bold text-espresso">
                                {o.customer_name}
                              </div>
                              <div className="text-[11px] text-espresso/65 font-mono">
                                {o.customer_phone}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="space-y-0.5">
                                {o.items.map((it) => (
                                  <div key={it.id} className="text-xs">
                                    <span className="font-semibold">
                                      {baseCakeName(it.product_name)}
                                    </span>{" "}
                                    <span className="font-mono font-extrabold text-mahogany">
                                      {it.weight_size || ""} ×{it.quantity}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono font-bold whitespace-nowrap">
                              {formatINR(o.total)}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono text-pine font-bold whitespace-nowrap">
                              {formatINR(o.advance_amount || 0)}
                            </td>
                            <td className="py-2.5 text-right font-mono text-cranberry font-bold whitespace-nowrap">
                              {formatINR(
                                o.balance_amount ??
                                  Math.max(0, o.total - (o.advance_amount || 0))
                              )}
                            </td>
                            {canCollectFromLookup && (
                              <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                                {["booked", "ready"].includes(o.status) &&
                                isOffDayPreorder(o) ? (
                                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-parchment border border-border-warm text-espresso/55 text-[11px] font-bold cursor-not-allowed">
                                    Off Day (Disabled)
                                  </span>
                                ) : ["booked", "ready"].includes(o.status) ? (
                                  <Link
                                    href={`/pos?pickup=${encodeURIComponent(o.order_no)}`}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-pine hover:bg-pine/90 text-white font-bold text-xs shadow-xs"
                                  >
                                    <span>Collect &amp; Pay</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </Link>
                                ) : o.status === "picked_up" ? (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-pine/15 text-pine text-[10px] font-bold uppercase">
                                    Picked Up
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-espresso/50">
                                    {o.status.replace("_", " ")}
                                  </span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : tab === "packing" ? (
          <div className="space-y-4">
            {/* Live Packing Progress Cards */}
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              <div className="bg-white rounded-2xl border border-border-warm p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                  Order Packed
                </div>
                <div className="font-mono text-2xl sm:text-3xl font-black text-mahogany mt-1">
                  {packingStats.packed}
                  <span className="text-sm font-bold text-espresso/50">
                    /{packingStats.total}
                  </span>
                </div>
              </div>
              <div className="bg-white rounded-2xl border border-border-warm p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-espresso/60">
                  Scroll Put In
                </div>
                <div className="font-mono text-2xl sm:text-3xl font-black text-mahogany mt-1">
                  {packingStats.scroll}
                  <span className="text-sm font-bold text-espresso/50">
                    /{packingStats.total}
                  </span>
                </div>
              </div>
              <div className="bg-pine/10 rounded-2xl border border-pine/30 p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-pine">
                  100% Ready
                </div>
                <div className="font-mono text-2xl sm:text-3xl font-black text-pine mt-1">
                  {packingStats.both}
                  <span className="text-sm font-bold text-pine/70">
                    /{packingStats.total}
                  </span>
                </div>
              </div>
            </div>

            {/* Search & Quick Filters */}
            <div className="bg-white rounded-2xl border border-border-warm p-3.5 space-y-3 shadow-xs">
              <div className="relative">
                <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={packingSearch}
                  onChange={(e) => setPackingSearch(e.target.value)}
                  placeholder="Search order no, pickup PIN, customer name, cake…"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-parchment border border-border-warm text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "all", label: `All (${packingStats.total})` },
                    {
                      id: "unpacked",
                      label: `Needs Packing (${packingStats.total - packingStats.packed})`,
                    },
                    {
                      id: "no_scroll",
                      label: `Needs Scroll (${packingStats.total - packingStats.scroll})`,
                    },
                    { id: "done", label: `All Done (${packingStats.both})` },
                    { id: "on_day", label: "On Day" },
                    { id: "off_day", label: "Off Day" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPackingFilter(f.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer ${
                      packingFilter === f.id
                        ? "bg-mahogany text-parchment"
                        : "bg-parchment text-espresso/80 border border-border-warm"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Packing Checklist Cards (All Pre-Orders + Bulk Orders) */}
            {loading ? (
              <div className="py-10 text-center text-sm text-espresso/60">
                Loading packing checklist…
              </div>
            ) : filteredPackingOrders.length === 0 ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/65">
                No matching orders in this filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredPackingOrders.map((po) => {
                  const isPacked = Boolean(po.is_packed);
                  const hasScroll = Boolean(po.scroll_put_in);
                  const isFullyReady = isPacked && hasScroll;
                  const isOffDay =
                    Boolean(po.is_bulk_order) || OFF_DAY_ORDER_NOS.has(po.order_no);

                  return (
                    <div
                      key={po.id}
                      className={`rounded-2xl border p-3.5 sm:p-4 shadow-xs transition-colors ${
                        isFullyReady
                          ? "bg-pine/8 border-pine/35"
                          : "bg-white border-border-warm"
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-extrabold px-2 py-0.5 rounded-md bg-mahogany text-parchment">
                              {po.order_no}
                            </span>
                            <span className="font-mono text-xs font-black px-2 py-0.5 rounded-md bg-gold/25 border border-gold/60 text-mahogany">
                              PIN {po.pickup_code}
                            </span>
                            <span
                              className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                                isOffDay
                                  ? "bg-amber-100 text-amber-900 border border-amber-300"
                                  : "bg-pine/15 text-pine border border-pine/30"
                              }`}
                            >
                              {isOffDay ? "Off Day" : "On Day"}
                            </span>
                            {po.is_bulk_order && (
                              <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-cranberry/15 text-cranberry">
                                Bulk
                              </span>
                            )}
                          </div>

                          <div className="font-bold text-base text-espresso">
                            {po.customer_name}{" "}
                            <span className="font-mono text-xs font-medium text-espresso/60">
                              · {po.customer_phone}
                            </span>
                          </div>

                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {po.items.map((it) => (
                              <span
                                key={it.id}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-parchment border border-border-warm text-xs font-semibold text-espresso"
                              >
                                <span>{baseCakeName(it.product_name)}</span>
                                <span className="font-mono font-black text-mahogany">
                                  {it.weight_size ? `(${it.weight_size.split(" ")[0]})` : ""} ×
                                  {it.quantity}
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* Two Persistent Digital Checkboxes */}
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={savingPackKey === `${po.id}:is_packed`}
                            onClick={() => handleTogglePacking(po, "is_packed")}
                            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border-2 font-extrabold text-xs cursor-pointer transition-all ${
                              isPacked
                                ? "bg-pine border-pine text-white shadow-xs"
                                : "bg-parchment border-border-warm text-espresso hover:border-mahogany"
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border ${
                                isPacked
                                  ? "bg-white text-pine border-white"
                                  : "bg-white border-espresso/40"
                              }`}
                            >
                              {isPacked && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <span>Order Packed</span>
                          </button>

                          <button
                            type="button"
                            disabled={savingPackKey === `${po.id}:scroll_put_in`}
                            onClick={() => handleTogglePacking(po, "scroll_put_in")}
                            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border-2 font-extrabold text-xs cursor-pointer transition-all ${
                              hasScroll
                                ? "bg-mahogany border-mahogany text-parchment shadow-xs"
                                : "bg-parchment border-border-warm text-espresso hover:border-mahogany"
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border ${
                                hasScroll
                                  ? "bg-gold text-mahogany border-gold"
                                  : "bg-white border-espresso/40"
                              }`}
                            >
                              {hasScroll && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <span>Scroll Put In</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order ID (PO-1001), pickup code, customer name or phone…"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-white border border-border-warm text-base"
              />
            </div>

            {loading ? (
              <div className="py-10 text-center text-sm text-espresso/60">
                Loading pre-orders…
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="bg-white rounded-2xl border border-border-warm p-10 text-center text-sm text-espresso/65">
                No pre-orders in this view.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredOrders.map((po) => {
                  const isOverdue =
                    ["booked", "ready"].includes(po.status) &&
                    po.pickup_date < todayStr;
                  return (
                    <div
                      key={po.id}
                      className={`bg-white rounded-2xl border p-4 space-y-3 shadow-xs ${
                        isOverdue ? "border-cranberry/50" : "border-border-warm"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-extrabold text-base text-mahogany">
                              {po.order_no}
                            </span>
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-parchment border border-border-warm text-espresso">
                              Code: {po.pickup_code}
                            </span>
                            <span
                              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                po.status === "ready"
                                  ? "bg-pine text-white"
                                  : po.status === "booked"
                                    ? "bg-amber-100 text-amber-900"
                                    : po.status === "picked_up"
                                      ? "bg-pine/15 text-pine"
                                      : "bg-cranberry/15 text-cranberry"
                              }`}
                            >
                              {po.status.replace("_", " ")}
                            </span>
                            {isOverdue && (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-cranberry text-white">
                                Overdue
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-espresso/75 mt-1">
                            <strong>{po.customer_name}</strong> ·{" "}
                            {po.customer_phone} · Pickup:{" "}
                            <strong>{po.pickup_date}</strong>
                            {po.pickup_slot ? ` (${po.pickup_slot})` : ""}
                          </div>
                          {po.message_on_cake && (
                            <div className="text-xs text-mahogany italic mt-0.5">
                              Cake message: &ldquo;{po.message_on_cake}&rdquo;
                            </div>
                          )}
                        </div>

                        <div className="text-right">
                          <div className="text-lg font-extrabold text-cranberry">
                            {formatINR(po.total)}
                          </div>
                          <div className="text-[11px] text-pine font-semibold">
                            {po.discount_percent}% pre-order off
                          </div>
                        </div>
                      </div>

                      <div className="text-xs bg-parchment/70 rounded-xl px-3 py-2 space-y-1">
                        {po.items.map((it) => (
                          <div key={it.id} className="flex justify-between">
                            <span>
                              {it.product_name}
                              {it.weight_size ? ` (${it.weight_size})` : ""} ×{" "}
                              {it.quantity}
                            </span>
                            <span className="font-bold">
                              {formatINR(it.line_total)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {["booked", "ready"].includes(po.status) &&
                          !(po.is_bulk_order || po.delivery_address) && (
                            <Link
                              href={`/pos?pickup=${encodeURIComponent(po.order_no)}`}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine text-white font-bold text-xs"
                            >
                              <span>Collect in POS</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          )}
                        {po.status === "booked" &&
                          !(po.is_bulk_order || po.delivery_address) && (
                            <button
                              type="button"
                              onClick={() => handleStatusChange(po, "ready")}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-mahogany text-parchment font-bold text-xs cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Mark Ready</span>
                            </button>
                          )}
                        {["booked", "ready"].includes(po.status) &&
                          !(po.is_bulk_order || po.delivery_address) &&
                          !po.whatsapp_confirmed_sent_at && (
                            <>
                              <a
                                href={buildVerifiedWhatsAppUrl(getMergedWaPayload(po))}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => handleMarkWaSent(po)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-xs shadow-xs"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                <span>Send Verified on WhatsApp</span>
                              </a>
                              <button
                                type="button"
                                onClick={() => handleMarkWaSent(po)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-mahogany hover:bg-mahogany/90 text-parchment font-bold text-xs shadow-xs cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Done ✓</span>
                              </button>
                            </>
                          )}
                        {/* Bulk / Special Orders: Unpaid -> Received Full Payment (generates invoice + moves to Delivery) */}
                        {["booked", "ready"].includes(po.status) &&
                          (po.is_bulk_order || po.delivery_address) &&
                          !po.invoice_id &&
                          isAdmin && (
                            <button
                              type="button"
                              disabled={completingSpecialId === po.id}
                              onClick={() => handleReceiveSpecialFullPayment(po)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine hover:bg-pine/90 text-white font-extrabold text-xs shadow-xs cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {completingSpecialId === po.id
                                  ? "Completing…"
                                  : po.order_no === "BLK-0033"
                                    ? "Received Payment & Delivered"
                                    : "Received Full Payment"}
                              </span>
                            </button>
                          )}
                        {/* Delivery Tab (Paid Bulk Orders): Mark Delivered (deducts reserved stock) + Send Delivered WhatsApp */}
                        {["booked", "ready"].includes(po.status) &&
                          (po.is_bulk_order || po.delivery_address) &&
                          Boolean(po.invoice_id) &&
                          isAdmin && (
                            <>
                              <button
                                type="button"
                                disabled={completingSpecialId === po.id}
                                onClick={() => handleMarkBulkDelivered(po)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine hover:bg-pine/90 text-white font-extrabold text-xs shadow-xs cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>
                                  {completingSpecialId === po.id
                                    ? "Updating…"
                                    : "Mark Delivered (Deduct Stock)"}
                                </span>
                              </button>
                              <a
                                href={buildDeliveredWhatsAppUrl({
                                  phone: po.customer_phone,
                                  customerName: po.customer_name,
                                  orderNo: po.order_no,
                                  itemsSummary: po.items
                                    .map((it) => `${it.product_name} × ${it.quantity}`)
                                    .join(", "),
                                })}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-xs shadow-xs"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                <span>Send Delivered WhatsApp</span>
                              </a>
                            </>
                          )}
                        {["booked", "ready"].includes(po.status) &&
                          !(po.is_bulk_order || po.delivery_address) &&
                          po.whatsapp_confirmed_sent_at &&
                          !po.reminder_sent_at && (
                            <>
                              <a
                                href={buildT1ReminderWhatsAppUrl(getMergedWaPayload(po))}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => handleMarkT1Sent(po)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                <span>Send T-1 Day Reminder (17 Dec)</span>
                              </a>
                              <button
                                type="button"
                                onClick={() => handleMarkT1Sent(po)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-mahogany hover:bg-mahogany/90 text-parchment font-bold text-xs shadow-xs cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Done ✓</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUnmarkWaSent(po)}
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-parchment border border-border-warm text-espresso/80 hover:text-mahogany font-bold text-xs cursor-pointer"
                              >
                                <ArrowLeft className="w-3.5 h-3.5" />
                                <span>Send Back to Send WhatsApp</span>
                              </button>
                            </>
                          )}
                        {["booked", "ready"].includes(po.status) && po.reminder_sent_at && (
                          <>
                            <a
                              href={buildT1ReminderWhatsAppUrl(getMergedWaPayload(po))}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-pine/12 text-pine font-bold text-xs"
                            >
                              <Share2 className="w-3.5 h-3.5" />
                              <span>Resend T-1 WhatsApp</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => handleUnmarkT1Sent(po)}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-parchment border border-border-warm text-espresso/80 hover:text-mahogany font-bold text-xs cursor-pointer"
                            >
                              <ArrowLeft className="w-3.5 h-3.5" />
                              <span>Send Back to WA Confirmed</span>
                            </button>
                          </>
                        )}
                        {["booked", "ready"].includes(po.status) && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(po, "cancelled")}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-cranberry/10 text-cranberry font-bold text-xs cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Cancel</span>
                          </button>
                        )}
                        {po.status === "no_show" && isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleStatusChange(po, "booked")}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-amber-100 text-amber-900 font-bold text-xs cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Reopen (Admin)</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Write Staff Pre-order Modal (Laptop) */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="bg-parchment w-full max-w-lg max-h-[92vh] rounded-2xl shadow-2xl border border-border-warm flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 bg-mahogany text-parchment flex items-center justify-between">
              <div>
                <h2 className="font-serif text-lg font-bold">
                  Add Special / Bulk Pre-Order
                </h2>
                <p className="text-xs text-gold">
                  Step {createStep} of 3 ·{" "}
                  {createStep === 1
                    ? "Select Products"
                    : createStep === 2
                      ? "Customer & Delivery Details"
                      : "Discount & Non-Razorpay Payment"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded-lg bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 3-Step Progress Bar */}
            <div className="grid grid-cols-3 gap-1 px-5 pt-3 bg-parchment">
              {(
                [
                  { n: 1, label: "1. Products" },
                  { n: 2, label: "2. Details" },
                  { n: 3, label: "3. Payment" },
                ] as const
              ).map((s) => (
                <button
                  key={s.n}
                  type="button"
                  onClick={() => setCreateStep(s.n)}
                  className={`py-1.5 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                    createStep === s.n
                      ? "bg-mahogany text-parchment"
                      : createStep > s.n
                        ? "bg-pine/15 text-pine"
                        : "bg-white border border-border-warm text-espresso/60"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="p-5 space-y-3.5 overflow-y-auto flex-1">
              {createErr && (
                <div className="p-3 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-xs font-semibold">
                  {createErr}
                </div>
              )}

              {/* STEP 1: SELECT PRODUCTS */}
              {createStep === 1 && (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-white border border-border-warm space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-mahogany">
                        Marcelino&apos;s Cakes &amp; Products *
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (marcelinosProducts[0]) {
                            setCItems((prev) => [
                              ...prev,
                              { product_id: marcelinosProducts[0].id, quantity: 1 },
                            ]);
                          }
                        }}
                        className="text-xs font-bold text-cranberry cursor-pointer"
                      >
                        + Add item
                      </button>
                    </div>

                    {marcelinosProducts.length === 0 ? (
                      <p className="text-xs text-cranberry">
                        No active Marcelino&apos;s products found.
                      </p>
                    ) : (
                      cItems.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <select
                            value={row.product_id}
                            onChange={(e) =>
                              setCItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? { ...r, product_id: e.target.value }
                                    : r
                                )
                              )
                            }
                            className="min-w-0 flex-1 h-11 px-2.5 rounded-lg bg-parchment border border-border-warm text-sm"
                          >
                            {marcelinosProducts.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                                {p.weight_size ? ` (${p.weight_size})` : ""} —{" "}
                                {formatINR(p.selling_price)}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={row.quantity}
                            onChange={(e) =>
                              setCItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        quantity: Math.max(
                                          1,
                                          parseInt(e.target.value || "1", 10)
                                        ),
                                      }
                                    : r
                                )
                              )
                            }
                            className="w-16 px-2 py-2 rounded-lg bg-parchment border border-border-warm text-xs text-center font-bold"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setCItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-cranberry p-1 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="p-3 rounded-xl bg-pine/10 border border-pine/25 text-xs flex items-center justify-between font-bold text-mahogany">
                    <span>MRP Subtotal ({cItems.reduce((s, r) => s + r.quantity, 0)} pcs)</span>
                    <span className="font-mono text-base">{formatINR(bulkDraftSubtotal)}</span>
                  </div>
                </div>
              )}

              {/* STEP 2: CUSTOMER & DELIVERY DETAILS */}
              {createStep === 2 && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Customer Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={cName}
                      onChange={(e) => setCName(e.target.value)}
                      placeholder="Full name"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Mobile Number (10 digits) *
                    </label>
                    <div className="flex items-stretch rounded-xl overflow-hidden bg-white border border-border-warm">
                      <span className="px-3 flex items-center bg-parchment-deep border-r border-border-warm font-mono font-bold text-xs text-mahogany">
                        +91
                      </span>
                      <input
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        required
                        value={cPhone}
                        onChange={(e) => {
                          let d = e.target.value.replace(/\D/g, "");
                          if (d.length > 10 && d.startsWith("91")) d = d.slice(2);
                          setCPhone(d.slice(0, 10));
                        }}
                        placeholder="10-digit mobile number"
                        className="w-full px-3 py-2.5 text-sm font-mono focus:outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Email (optional)
                    </label>
                    <input
                      type="email"
                      value={cEmail}
                      onChange={(e) => setCEmail(e.target.value)}
                      placeholder="customer@example.com (optional)"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Delivery Address / Pickup Location
                    </label>
                    <textarea
                      rows={2}
                      value={cAddress}
                      onChange={(e) => setCAddress(e.target.value)}
                      placeholder="Delivery address or special pickup note"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Pickup / Delivery Date
                    </label>
                    <input
                      type="date"
                      required
                      value={cDate}
                      onChange={(e) => setCDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </div>
                </div>
              )}

              {/* STEP 3: DISCOUNT & PAYMENT (NON-RAZORPAY) */}
              {createStep === 3 && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-bold text-mahogany mb-1">
                        Discount (%) — default 10%
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="any"
                        value={cDiscPct}
                        onChange={(e) => setCDiscPct(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-xl bg-white border border-border-warm text-sm font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-mahogany mb-1">
                        Payment Status
                      </label>
                      <div className="grid grid-cols-2 gap-1 bg-white p-1 rounded-xl border border-border-warm">
                        <button
                          type="button"
                          onClick={() => setCPayType("advance")}
                          className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                            cPayType === "advance"
                              ? "bg-mahogany text-parchment"
                              : "text-espresso/75"
                          }`}
                        >
                          Advance
                        </button>
                        <button
                          type="button"
                          onClick={() => setCPayType("full")}
                          className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                            cPayType === "full"
                              ? "bg-pine text-white"
                              : "text-espresso/75"
                          }`}
                        >
                          Full (100%)
                        </button>
                      </div>
                    </div>
                  </div>

                  {cPayType === "advance" && (
                    <div>
                      <label className="block text-xs font-bold text-pine mb-1">
                        Advance Amount Received (₹) — auto-defaults to 20% ({formatINR(Math.ceil(bulkDraftTotal * 0.2))})
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={cAdvancePaid}
                        onChange={(e) => setCAdvancePaid(e.target.value)}
                        placeholder={String(Math.ceil(bulkDraftTotal * 0.2))}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm font-mono font-bold"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Payment Method (Non-Razorpay)
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["Cash", "Direct UPI", "Bank Transfer / Other"] as const).map(
                        (m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setCPayMethod(m)}
                            className={`py-2 px-2 rounded-xl border text-[11px] font-bold cursor-pointer ${
                              cPayMethod === m
                                ? "bg-mahogany text-parchment border-mahogany"
                                : "bg-white text-espresso border-border-warm"
                            }`}
                          >
                            {m}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-pine/10 border border-pine/25 text-xs flex flex-wrap items-center justify-between gap-2 font-bold">
                    <span className="text-mahogany">
                      Total: {formatINR(bulkDraftTotal)}
                    </span>
                    <span className="text-pine">
                      Paid Now: {formatINR(bulkDraftAdvance)}
                    </span>
                    <span className="text-cranberry">
                      Balance: {formatINR(bulkDraftBalance)}
                    </span>
                  </div>

                  <input
                    type="text"
                    value={cPaymentNote}
                    onChange={(e) => setCPaymentNote(e.target.value)}
                    placeholder="Payment note (how / where received, e.g. GPay to Sheetal)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                  />
                  <input
                    type="text"
                    value={cNotes}
                    onChange={(e) => setCNotes(e.target.value)}
                    placeholder="Order notes (optional)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                  />
                </div>
              )}
            </div>

            <div className="p-4 bg-white border-t border-border-warm flex gap-2.5">
              {createStep === 1 ? (
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="flex-1 py-3 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreateStep((s) => (s === 3 ? 2 : 1))}
                  className="flex-1 py-3 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  ← Back
                </button>
              )}

              {createStep < 3 ? (
                <button
                  type="button"
                  onClick={() => {
                    setCreateErr(null);
                    if (createStep === 1 && cItems.length === 0) {
                      setCreateErr("Please add at least one product first.");
                      return;
                    }
                    if (createStep === 2) {
                      if (!cName.trim()) {
                        setCreateErr("Please enter customer name.");
                        return;
                      }
                      if (cPhone.replace(/\D/g, "").slice(-10).length !== 10) {
                        setCreateErr("Please enter a valid 10-digit phone number.");
                        return;
                      }
                    }
                    setCreateStep((s) => (s === 1 ? 2 : 3));
                  }}
                  className="flex-1 py-3 rounded-xl bg-mahogany text-parchment font-bold text-sm cursor-pointer"
                >
                  Next →
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 py-3 rounded-xl bg-cranberry text-white font-bold text-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save to Special Pre-Orders"}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Full-Screen Payment Screenshot Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="w-6 h-6" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxUrl}
            alt="Payment screenshot full screen"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[95vw] rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}

      {/* Reject Pre-Order Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-parchment w-full max-w-md rounded-2xl border border-border-warm shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-cranberry text-white flex items-center justify-between">
              <h3 className="font-serif text-lg font-bold">
                Reject {rejectTarget.order_id}
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="p-1.5 rounded-lg bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-espresso/75">
                Rejecting <strong>{rejectTarget.customer_name}</strong>&apos;s
                order keeps it out of the POS Pickup tab. Select a reason:
              </p>
              <select
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-sm font-medium"
              >
                {REJECT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="flex-1 py-2.5 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyVerifyId === rejectTarget.id}
                  onClick={handleConfirmRejectPreorder}
                  className="flex-1 py-2.5 rounded-xl bg-cranberry text-white font-bold text-sm disabled:opacity-50 cursor-pointer"
                >
                  Confirm Reject
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
