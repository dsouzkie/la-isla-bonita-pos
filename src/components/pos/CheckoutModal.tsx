"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  X,
  UserCheck,
  Smartphone,
  Banknote,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Phone,
  Mail,
  User,
  Tag,
  Percent,
  Lock,
} from "lucide-react";
import {
  findCustomerByPhone,
  normalizePhone,
} from "@/lib/repositories/customers";
import { findCouponByCode, listCoupons } from "@/lib/repositories/coupons";
import {
  approveWithPin,
  DEFAULT_SETTINGS,
  getSettings,
} from "@/lib/repositories/settings";
import { reservePaymentRef } from "@/lib/repositories/sales";
import { getActiveUpiAccount } from "@/lib/repositories/upi";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { evaluateCoupon } from "@/lib/discounts";
import { computeTotals, isValidVpa } from "@/lib/totals";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import { formatINR } from "@/lib/sku";
import type {
  CartItem,
  Coupon,
  Customer,
  PaymentMode,
  StallSettings,
  UpiAccount,
} from "@/types/database";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface CheckoutModalProps {
  open: boolean;
  items: CartItem[];
  initialBillDiscount: number;
  notes: string;
  isAdmin: boolean;
  onClose: () => void;
  onConfirmPayment: (details: {
    paymentMode: PaymentMode;
    isWalkIn: boolean;
    customer: Customer | null;
    customerName: string;
    customerPhone: string;
    customerEmail: string;
    manualDiscount: number;
    discountReason: string | null;
    couponId: string | null;
    couponCode: string | null;
    approvalId: string | null;
    applyCustomerDefault: boolean;
    expectedTotal: number;
    paymentRef: string;
    upiAccountId: string | null;
  }) => Promise<void>;
}

export function CheckoutModal({
  open,
  items,
  initialBillDiscount,
  notes,
  isAdmin,
  onClose,
  onConfirmPayment,
}: CheckoutModalProps) {
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [activeUpi, setActiveUpi] = useState<UpiAccount | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [activeCoupons, setActiveCoupons] = useState<Coupon[]>([]);

  // Customer fields (reset completely every time modal opens — B-02)
  const [isWalkIn, setIsWalkIn] = useState(false);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailConfirmed, setEmailConfirmed] = useState(false);
  const [matchedCustomer, setMatchedCustomer] = useState<Customer | null>(null);
  const [applyCustomerDefault, setApplyCustomerDefault] = useState(true);
  const [lookingUp, setLookingUp] = useState(false);

  // Discounts & Coupons
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<Coupon | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);

  const [manualMode, setManualMode] = useState<"flat" | "percent">("flat");
  const [manualValue, setManualValue] = useState<string>("");
  const [manualReason, setManualReason] = useState<string>("");

  // Server-side Admin PIN approval token (B-10)
  const [adminPinInput, setAdminPinInput] = useState("");
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [approvedMaxPercent, setApprovedMaxPercent] = useState<number>(0);
  const [verifyingPin, setVerifyingPin] = useState(false);

  // Payment (UPI / Cash only — no Card)
  const [paymentMode, setPaymentMode] = useState<Exclude<PaymentMode, "Split">>("UPI");
  const [billRef, setBillRef] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // B-02: Reset ALL per-order state every time modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSettingsError(null);
    setSubmitting(false);
    setIsWalkIn(false);
    setPhone("");
    setName("");
    setEmail("");
    setEmailConfirmed(false);
    setMatchedCustomer(null);
    setApplyCustomerDefault(true);
    setCouponInput("");
    setAppliedCoupon(null);
    setCouponError(null);
    setManualMode("flat");
    setManualValue(initialBillDiscount > 0 ? String(initialBillDiscount) : "");
    setManualReason("");
    setAdminPinInput("");
    setApprovalId(null);
    setApprovedMaxPercent(0);
    setPaymentMode("UPI");

    getSettings()
      .then(setSettings)
      .catch((err) => {
        setSettingsError(
          err instanceof Error ? err.message : "Could not load stall settings."
        );
      });
    listCoupons(true).then(setActiveCoupons).catch(() => {});
    reservePaymentRef().then(setBillRef);
    getActiveUpiAccount().then(setActiveUpi).catch(() => setActiveUpi(null));
  }, [open, initialBillDiscount]);

  // Phase 4: Live Realtime subscription so QR updates immediately if Admin switches UPI mid-day
  useEffect(() => {
    if (!open || !isSupabaseConfigured()) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const channel = supabase
      .channel("checkout-active-upi")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "upi_accounts" },
        () => {
          getActiveUpiAccount().then(setActiveUpi).catch(() => {});
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [open]);

  // Phone lookup auto-fill (10 digits — B-16)
  useEffect(() => {
    if (!open || isWalkIn) {
      setMatchedCustomer(null);
      return;
    }
    const clean = normalizePhone(phone);
    if (clean.length !== 10) {
      setMatchedCustomer(null);
      return;
    }

    let cancelled = false;
    setLookingUp(true);
    findCustomerByPhone(clean)
      .then((found) => {
        if (cancelled) return;
        setMatchedCustomer(found);
        if (found) {
          setApplyCustomerDefault(true);
          if (!name.trim() && found.name) setName(found.name);
          if (!email.trim() && found.email) {
            setEmail(found.email);
            setEmailConfirmed(true);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLookingUp(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, isWalkIn, open]);

  // Shared authoritative totals calculation (B-01, B-11, B-17, Rule 11)
  const totals = useMemo(
    () =>
      computeTotals({
        items,
        customer: matchedCustomer,
        applyCustomerDefault,
        isWalkIn,
        appliedCoupon,
        manualMode,
        manualValue: parseFloat(manualValue || "0"),
        discountStacking: settings.discount_stacking || "best_of",
      }),
    [
      items,
      matchedCustomer,
      applyCustomerDefault,
      isWalkIn,
      appliedCoupon,
      manualMode,
      manualValue,
      settings.discount_stacking,
    ]
  );

  const needsAdminPin =
    !isAdmin &&
    totals.totalAllDiscounts > 0 &&
    totals.totalDiscountPercent > settings.staff_max_discount_percent;

  // B-10: Approval becomes invalid if discount % is raised above approvedMaxPercent
  const approvalStillValid =
    Boolean(approvalId) && totals.totalDiscountPercent <= approvedMaxPercent;

  const effectiveVpa = activeUpi?.vpa || settings.upi_vpa;
  const effectivePayee =
    activeUpi?.payee_name || settings.upi_payee_name || settings.stall_name;
  const hasValidUpi = isValidVpa(effectiveVpa);

  if (!open) return null;

  const trimmedEmail = email.trim();
  const hasEmail = !isWalkIn && trimmedEmail.length > 0;
  const isEmailValid = !hasEmail || EMAIL_REGEX.test(trimmedEmail);
  const cleanPhoneDigits = normalizePhone(phone);
  const phoneInvalid =
    !isWalkIn && cleanPhoneDigits.length > 0 && cleanPhoneDigits.length !== 10;

  const handleApplyCoupon = async (codeToTry?: string) => {
    const code = (codeToTry ?? couponInput).trim().toUpperCase();
    setCouponError(null);
    if (!code) return;

    const found = await findCouponByCode(code);
    if (!found) {
      setCouponError(`Coupon "${code}" not found.`);
      return;
    }
    const result = evaluateCoupon(found, items, totals.subtotalAfterItems);
    if (!result.valid) {
      setCouponError(result.error || "Coupon cannot be applied.");
      return;
    }
    setAppliedCoupon(found);
    setCouponInput(found.code);
  };

  const handleVerifyPin = async () => {
    setError(null);
    setVerifyingPin(true);
    try {
      const res = await approveWithPin(
        adminPinInput,
        totals.totalDiscountPercent,
        "discount"
      );
      setApprovalId(res.approval_id);
      setApprovedMaxPercent(res.max_percent);
      setAdminPinInput("");
    } catch (err) {
      setApprovalId(null);
      setApprovedMaxPercent(0);
      setError(err instanceof Error ? err.message : "Incorrect Admin PIN.");
    } finally {
      setVerifyingPin(false);
    }
  };

  const handleConfirm = async () => {
    setError(null);

    if (!isWalkIn) {
      if (phoneInvalid) {
        setError("Phone number must be exactly 10 digits (or leave blank).");
        return;
      }
      if (hasEmail && !isEmailValid) {
        setError("Please enter a valid email address.");
        return;
      }
      if (hasEmail && !emailConfirmed) {
        setError(
          "Please confirm the customer's email spelling before completing the sale."
        );
        return;
      }
    }

    // Rule 10: Discount reason is NEVER compulsory

    if (needsAdminPin && !approvalStillValid) {
      setError(
        `Discounts above ${settings.staff_max_discount_percent}% require Admin PIN approval.`
      );
      return;
    }

    if (paymentMode === "UPI" && totals.finalTotal > 0 && !hasValidUpi) {
      setError(
        "No valid UPI ID configured. Configure a valid UPI ID in Settings or collect Cash."
      );
      return;
    }

    const reasonParts: string[] = [];
    if (totals.customerDiscount > 0 && matchedCustomer) {
      reasonParts.push(`Customer default (${matchedCustomer.name})`);
    }
    if (totals.couponDiscount > 0 && appliedCoupon) {
      reasonParts.push(`Coupon ${appliedCoupon.code}`);
    }
    if (manualReason.trim()) {
      reasonParts.push(manualReason.trim());
    }

    setSubmitting(true);
    try {
      // B-16: Do NOT upsert customer before complete_sale; RPC upserts atomically
      await onConfirmPayment({
        paymentMode,
        isWalkIn,
        customer: matchedCustomer,
        customerName: isWalkIn ? "Walk-in Customer" : name.trim(),
        customerPhone: isWalkIn ? "" : cleanPhoneDigits,
        customerEmail: isWalkIn ? "" : trimmedEmail,
        manualDiscount: totals.manualDiscount,
        discountReason: reasonParts.length > 0 ? reasonParts.join(" + ") : null,
        couponId:
          totals.couponDiscount > 0 && appliedCoupon ? appliedCoupon.id : null,
        couponCode:
          totals.couponDiscount > 0 && appliedCoupon
            ? appliedCoupon.code
            : null,
        approvalId: needsAdminPin && approvalStillValid ? approvalId : null,
        applyCustomerDefault,
        expectedTotal: totals.finalTotal,
        paymentRef: billRef,
        upiAccountId: paymentMode === "UPI" ? (activeUpi?.id ?? null) : null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete sale.");
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-parchment w-full sm:max-w-xl max-h-[95vh] rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border-warm flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-mahogany text-parchment flex items-center justify-between shrink-0">
          <div>
            <h2 className="font-serif text-xl font-bold">
              Checkout · Discounts &amp; Payment
            </h2>
            <p className="text-xs text-gold">
              {items.reduce((s, i) => s + i.quantity, 0)} items · Final{" "}
              {formatINR(totals.finalTotal)}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 cursor-pointer"
            aria-label="Cancel checkout"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          {(error || settingsError) && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{error || settingsError}</span>
            </div>
          )}

          {/* 1. Walk-in & Customer Details */}
          <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-mahogany" />
                <span className="text-sm font-bold text-mahogany">
                  Customer
                </span>
                {lookingUp && (
                  <span className="text-xs text-espresso/55">Looking up…</span>
                )}
                {matchedCustomer && !isWalkIn && (
                  <span className="text-[11px] font-bold text-pine bg-pine/10 px-2 py-0.5 rounded-full">
                    Returning
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsWalkIn((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                  isWalkIn
                    ? "bg-mahogany text-parchment"
                    : "bg-parchment border border-border-warm text-espresso"
                }`}
              >
                {isWalkIn ? "Walk-in ON" : "Walk-in"}
              </button>
            </div>

            {!isWalkIn && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="relative">
                    <Phone className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="10-digit phone"
                      className={`w-full pl-9 pr-3 py-2.5 rounded-xl bg-parchment/60 border text-base ${
                        phoneInvalid ? "border-cranberry" : "border-border-warm"
                      }`}
                    />
                  </div>
                  <div className="relative">
                    <User className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Customer name"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                    />
                  </div>
                </div>

                {matchedCustomer &&
                  matchedCustomer.default_discount_type !== "none" &&
                  matchedCustomer.default_discount_value > 0 && (
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-pine/10 border border-pine/25 text-xs text-pine">
                      <span>
                        <strong>{matchedCustomer.name}</strong> has a default{" "}
                        <strong>
                          {matchedCustomer.default_discount_type === "percent"
                            ? `${matchedCustomer.default_discount_value}%`
                            : formatINR(matchedCustomer.default_discount_value)}
                        </strong>{" "}
                        discount
                      </span>
                      <button
                        type="button"
                        onClick={() => setApplyCustomerDefault((v) => !v)}
                        className="font-bold underline shrink-0 cursor-pointer"
                      >
                        {applyCustomerDefault ? "Remove" : "Apply"}
                      </button>
                    </div>
                  )}

                <div className="relative">
                  <Mail className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailConfirmed(false);
                    }}
                    placeholder="Email the invoice (recommended)"
                    className={`w-full pl-9 pr-3 py-2.5 rounded-xl bg-parchment/60 border text-base ${
                      hasEmail && !isEmailValid
                        ? "border-cranberry"
                        : "border-border-warm"
                    }`}
                  />
                </div>

                {hasEmail && isEmailValid && (
                  <label className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={emailConfirmed}
                      onChange={(e) => setEmailConfirmed(e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-pine rounded shrink-0"
                    />
                    <span>
                      Confirmed email:{" "}
                      <strong className="font-mono">{trimmedEmail}</strong>
                    </span>
                  </label>
                )}
              </div>
            )}
          </div>

          {/* 2. Coupons & Manual Discount */}
          <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-mahogany flex items-center gap-1.5">
                <Tag className="w-4 h-4 text-cranberry" />
                Discounts &amp; Offers
              </h3>
              <span className="text-[11px] font-semibold text-espresso/60">
                {settings.discount_stacking === "stack" ? "Stackable" : "Best-of"}
                {!isAdmin ? ` · Team limit ${settings.staff_max_discount_percent}%` : ""}
              </span>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={couponInput}
                onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                placeholder="Coupon code (e.g. XMAS10)"
                className="min-w-0 flex-1 h-11 px-3.5 rounded-xl bg-parchment/60 border border-border-warm font-mono text-base uppercase"
              />
              {appliedCoupon ? (
                <button
                  type="button"
                  onClick={() => {
                    setAppliedCoupon(null);
                    setCouponInput("");
                    setCouponError(null);
                  }}
                  className="h-11 px-4 rounded-xl bg-parchment border border-border-warm text-xs font-bold text-cranberry cursor-pointer shrink-0"
                >
                  Remove
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleApplyCoupon()}
                  className="h-11 px-4 rounded-xl bg-mahogany text-parchment text-xs font-bold cursor-pointer shrink-0"
                >
                  Apply
                </button>
              )}
            </div>

            {activeCoupons.length > 0 && !appliedCoupon && (
              <div className="flex flex-wrap gap-1.5">
                {activeCoupons.slice(0, 4).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleApplyCoupon(c.code)}
                    className="px-2.5 py-1.5 rounded-lg bg-parchment hover:bg-parchment-deep border border-border-warm text-[11px] font-bold text-mahogany cursor-pointer"
                  >
                    {c.code}
                  </button>
                ))}
              </div>
            )}

            {couponError && (
              <p className="text-xs text-cranberry font-medium">{couponError}</p>
            )}

            {/* Manual Discount (% or ₹) + OPTIONAL Reason (Rule 10) */}
            <div className="pt-2 border-t border-parchment-deep space-y-2">
              <div className="flex flex-wrap items-stretch gap-2">
                <div className="inline-flex h-11 rounded-xl border border-border-warm overflow-hidden shrink-0">
                  <button
                    type="button"
                    onClick={() => setManualMode("flat")}
                    className={`px-3 h-full text-xs font-bold cursor-pointer whitespace-nowrap ${
                      manualMode === "flat"
                        ? "bg-mahogany text-parchment"
                        : "bg-parchment text-espresso"
                    }`}
                  >
                    ₹ Flat
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualMode("percent")}
                    className={`px-3 h-full text-xs font-bold cursor-pointer flex items-center gap-0.5 whitespace-nowrap ${
                      manualMode === "percent"
                        ? "bg-mahogany text-parchment"
                        : "bg-parchment text-espresso"
                    }`}
                  >
                    <Percent className="w-3 h-3" />%
                  </button>
                </div>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  value={manualValue}
                  onChange={(e) => setManualValue(e.target.value)}
                  placeholder={
                    manualMode === "percent" ? "Manual % off" : "Manual ₹ off"
                  }
                  className="min-w-0 flex-1 basis-32 h-11 px-3 rounded-xl bg-parchment/60 border border-border-warm text-base font-semibold"
                />
              </div>

              {totals.manualDiscount > 0 && (
                <input
                  type="text"
                  value={manualReason}
                  onChange={(e) => setManualReason(e.target.value)}
                  placeholder="Discount reason (optional)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-sm"
                />
              )}
            </div>

            {/* B-10: Server-side Admin PIN Gate */}
            {needsAdminPin && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-950">
                  <Lock className="w-4 h-4 text-amber-700" />
                  <span>
                    Total discount ({totals.totalDiscountPercent.toFixed(1)}%)
                    exceeds team member limit ({settings.staff_max_discount_percent}%)
                    — Admin PIN required
                  </span>
                </div>
                {approvalStillValid ? (
                  <div className="text-xs font-bold text-pine flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Admin PIN approved (up to {approvedMaxPercent.toFixed(1)}%)
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      value={adminPinInput}
                      onChange={(e) => setAdminPinInput(e.target.value)}
                      placeholder="Enter Admin PIN"
                      className="min-w-0 flex-1 h-11 px-3 rounded-xl bg-white border border-amber-300 text-base tracking-widest"
                    />
                    <button
                      type="button"
                      disabled={verifyingPin || !adminPinInput.trim()}
                      onClick={handleVerifyPin}
                      className="h-11 px-4 rounded-xl bg-amber-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {verifyingPin ? "Checking…" : "Approve"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3. Clear Calculation Breakdown (Rule 11: zero tax) */}
          <div className="p-4 rounded-2xl bg-white border border-border-warm space-y-1.5 text-sm">
            <div className="flex justify-between text-espresso/75">
              <span>Subtotal</span>
              <span className="font-semibold">
                {formatINR(totals.subtotalAfterItems)}
              </span>
            </div>
            {totals.billDiscount > 0 && (
              <div className="flex justify-between text-pine text-xs font-semibold">
                <span>
                  Bill Discount ({totals.appliedDiscountSource})
                </span>
                <span>-{formatINR(totals.billDiscount)}</span>
              </div>
            )}
            {notes.trim() && (
              <div className="text-xs text-espresso/60 italic">
                Note: {notes}
              </div>
            )}
            <div className="flex justify-between text-xl font-extrabold text-mahogany pt-2 border-t border-border-warm">
              <span>Final Total</span>
              <span className="text-cranberry">
                {formatINR(totals.finalTotal)}
              </span>
            </div>
          </div>

          {/* 4. Payment Mode Selector (UPI & Cash only — no Card) */}
          <div className="grid grid-cols-2 gap-2.5">
            {(
              [
                { id: "UPI", label: "UPI QR", icon: Smartphone },
                { id: "Cash", label: "Cash", icon: Banknote },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              const active = paymentMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMode(m.id)}
                  className={`flex flex-col items-center justify-center gap-1 py-3.5 rounded-xl border font-bold text-sm cursor-pointer transition-all ${
                    active
                      ? "bg-mahogany text-parchment border-mahogany shadow-md"
                      : "bg-white text-espresso border-border-warm hover:bg-parchment-deep"
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* 5. Dynamic UPI QR (blocked if no valid VPA — B-06) */}
          {paymentMode === "UPI" && totals.finalTotal > 0 && (
            <UpiQrCard
              vpa={effectiveVpa}
              payeeName={effectivePayee}
              accountLabel={activeUpi?.label}
              amount={totals.finalTotal}
              reference={billRef}
              compact
            />
          )}

          <div className="flex items-start gap-2 p-3 rounded-xl bg-pine/10 border border-pine/25 text-pine text-xs">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Stock is deducted <strong>only</strong> when you tap{" "}
              <strong>Payment Received</strong> below. Cancel anytime with 0
              stock deducted.
            </span>
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="p-4 bg-white border-t border-border-warm flex gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="w-1/3 py-3.5 rounded-xl border border-border-warm bg-parchment font-bold text-sm text-espresso cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={
              submitting ||
              (paymentMode === "UPI" && totals.finalTotal > 0 && !hasValidUpi)
            }
            className="flex-1 py-4 px-4 rounded-xl bg-pine hover:bg-pine/90 text-white font-extrabold text-sm sm:text-base shadow-lg disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>
              {submitting
                ? "Confirming…"
                : `Payment Received · ${formatINR(totals.finalTotal)}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
