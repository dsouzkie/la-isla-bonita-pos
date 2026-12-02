"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ShieldCheck,
  Database,
  Sparkles,
  User,
  Users,
  Smartphone,
  Tag,
  Plus,
  CheckCircle2,
  Save,
  Lock,
  Download,
  Settings,
  CalendarRange,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { UpiAccountsManager } from "@/components/settings/UpiAccountsManager";
import { useAuth } from "@/lib/auth/auth-context";
import {
  DEFAULT_SETTINGS,
  getSettings,
  setAdminPin,
  updateSettings,
} from "@/lib/repositories/settings";
import { isValidVpa } from "@/lib/totals";
import {
  createCoupon,
  listCoupons,
  toggleCouponActive,
} from "@/lib/repositories/coupons";
import { listProducts } from "@/lib/repositories/products";
import { listInvoices } from "@/lib/repositories/invoices";
import { listCustomers } from "@/lib/repositories/customers";
import { listStockMovements } from "@/lib/repositories/inventory";
import type { Coupon, CouponType, StallSettings } from "@/types/database";

export default function SettingsPage() {
  const { user, isDemoMode, isAdmin, signInDemo } = useAuth();
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  // B-10: Write-only PIN form
  const [newPin, setNewPin] = useState("");
  const [pinSaving, setPinSaving] = useState(false);
  const [pinMsg, setPinMsg] = useState<string | null>(null);

  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [newCode, setNewCode] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newType, setNewType] = useState<CouponType>("min_order_percent");
  const [newValue, setNewValue] = useState("10");
  const [newMinOrder, setNewMinOrder] = useState("1000");
  const [newBuyQty, setNewBuyQty] = useState("2");
  const [newGetQty, setNewGetQty] = useState("1");
  const [couponErr, setCouponErr] = useState<string | null>(null);

  useEffect(() => {
    getSettings().then(setSettings);
    listCoupons(false).then(setCoupons);
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsErr(null);
    setSavedNotice(null);

    if (settings.upi_vpa.trim() && !isValidVpa(settings.upi_vpa)) {
      setSettingsErr(
        "Invalid UPI ID format (expected something like name@okicici or stall@hdfcbank)."
      );
      return;
    }

    setSavingSettings(true);
    try {
      const updated = await updateSettings({
        upi_vpa: settings.upi_vpa.trim(),
        upi_payee_name: settings.upi_payee_name.trim(),
        staff_max_discount_percent: settings.staff_max_discount_percent,
        discount_stacking: settings.discount_stacking,
        stall_address: settings.stall_address.trim(),
        stall_phone: settings.stall_phone.trim(),
        owner_email: settings.owner_email.trim(),
        invoice_footer: settings.invoice_footer.trim(),
      });
      setSettings(updated);
      setSavedNotice("Settings saved successfully!");
    } catch (err) {
      setSettingsErr(
        err instanceof Error ? err.message : "Could not save settings."
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg(null);
    setPinSaving(true);
    try {
      await setAdminPin(newPin);
      setNewPin("");
      setPinMsg("Admin PIN updated securely (bcrypt hashed).");
    } catch (err) {
      setPinMsg(err instanceof Error ? err.message : "Could not update PIN.");
    } finally {
      setPinSaving(false);
    }
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    setCouponErr(null);
    try {
      await createCoupon({
        code: newCode,
        description: newDesc || `${newCode.toUpperCase()} festive offer`,
        discount_type: newType,
        discount_value: parseFloat(newValue || "0"),
        min_order_amount: parseFloat(newMinOrder || "0"),
        buy_qty: newType === "buy_x_get_y" ? parseInt(newBuyQty || "2", 10) : null,
        get_qty: newType === "buy_x_get_y" ? parseInt(newGetQty || "1", 10) : null,
      });
      setNewCode("");
      setNewDesc("");
      setCoupons(await listCoupons(false));
    } catch (err) {
      setCouponErr(
        err instanceof Error ? err.message : "Could not create coupon."
      );
    }
  };

  const handleToggleCoupon = async (coupon: Coupon) => {
    await toggleCouponActive(coupon.id, !coupon.is_active);
    setCoupons(await listCoupons(false));
  };

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto px-4 py-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              Settings, UPI &amp; Discounts
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Configure stall UPI QR, discount limits, admin PIN, and festive
              coupons
            </p>
          </div>
          {isAdmin && (
            <div className="inline-flex rounded-xl bg-white border border-border-warm p-1 shadow-xs">
              <Link
                href="/settings"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold bg-mahogany text-parchment shadow-xs"
              >
                <Settings className="w-4 h-4" />
                <span>General</span>
              </Link>
              <Link
                href="/settings/users"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment"
              >
                <Users className="w-4 h-4" />
                <span>Users</span>
              </Link>
              <Link
                href="/settings/events"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment"
              >
                <CalendarRange className="w-4 h-4" />
                <span>Events</span>
              </Link>
            </div>
          )}
        </div>

        {/* Phase 4: Primary & Backup UPI Accounts */}
        {isAdmin && <UpiAccountsManager />}

        {/* Stall & Discount Controls Form */}
        {isAdmin && (
          <form
            onSubmit={handleSaveSettings}
            className="bg-white rounded-2xl border border-border-warm p-5 space-y-4 shadow-xs"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-mahogany font-bold">
                <Smartphone className="w-5 h-5 text-cranberry" />
                <span>Stall Details &amp; Discount Controls</span>
              </div>
              {savedNotice && (
                <span className="inline-flex items-center gap-1 text-xs font-bold text-pine">
                  <CheckCircle2 className="w-4 h-4" />
                  {savedNotice}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Team Member Max Discount Limit (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={settings.staff_max_discount_percent}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      staff_max_discount_percent: parseFloat(
                        e.target.value || "0"
                      ),
                    })
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base font-semibold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Discount Stacking Rule
                </label>
                <select
                  value={settings.discount_stacking || "best_of"}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      discount_stacking: e.target.value as "best_of" | "stack",
                    })
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                >
                  <option value="best_of">
                    Best of (apply single largest discount)
                  </option>
                  <option value="stack">
                    Stack (combine customer + coupon + manual)
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Stall Address (shown on invoices)
                </label>
                <input
                  type="text"
                  value={settings.stall_address}
                  onChange={(e) =>
                    setSettings({ ...settings, stall_address: e.target.value })
                  }
                  placeholder="Christmas Bazaar Stall #4"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Stall Phone
                </label>
                <input
                  type="tel"
                  value={settings.stall_phone}
                  onChange={(e) =>
                    setSettings({ ...settings, stall_phone: e.target.value })
                  }
                  placeholder="+91 98765 43210"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Owner Email (for End-of-Day Closing Reports)
                </label>
                <input
                  type="email"
                  value={settings.owner_email}
                  onChange={(e) =>
                    setSettings({ ...settings, owner_email: e.target.value })
                  }
                  placeholder="owner@example.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Invoice Thank-You Footer
                </label>
                <input
                  type="text"
                  value={settings.invoice_footer}
                  onChange={(e) =>
                    setSettings({ ...settings, invoice_footer: e.target.value })
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>
            </div>

            {settingsErr && (
              <p className="text-xs font-semibold text-cranberry">
                {settingsErr}
              </p>
            )}

            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-sm cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{savingSettings ? "Saving…" : "Save Settings"}</span>
            </button>
          </form>
        )}

        {/* B-10: Write-only Admin PIN update */}
        {isAdmin && (
          <form
            onSubmit={handleSavePin}
            className="bg-white rounded-2xl border border-border-warm p-5 space-y-3 shadow-xs"
          >
            <div className="flex items-center gap-2 text-mahogany font-bold">
              <Lock className="w-5 h-5 text-gold" />
              <span>Set New Admin Approval PIN</span>
            </div>
            <p className="text-xs text-espresso/70">
              PINs are bcrypt-hashed in a private table and never sent back to
              browsers. Used for approving over-limit team member discounts and voids.
            </p>
            <div className="flex gap-2.5">
              <input
                type="password"
                inputMode="numeric"
                minLength={4}
                maxLength={12}
                required
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Enter new 4–12 digit PIN"
                className="min-w-0 flex-1 h-11 px-3.5 rounded-xl bg-parchment/60 border border-border-warm text-base tracking-widest"
              />
              <button
                type="submit"
                disabled={pinSaving || newPin.trim().length < 4}
                className="px-5 py-2.5 rounded-xl bg-mahogany text-parchment font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {pinSaving ? "Updating…" : "Update PIN"}
              </button>
            </div>
            {pinMsg && (
              <p className="text-xs font-semibold text-pine">{pinMsg}</p>
            )}
          </form>
        )}

        {/* Coupons & Festive Offers Management */}
        {isAdmin && (
          <div className="bg-white rounded-2xl border border-border-warm p-5 space-y-4 shadow-xs">
            <div className="flex items-center gap-2 text-mahogany font-bold">
              <Tag className="w-5 h-5 text-cranberry" />
              <span>Coupons &amp; Festive Offers</span>
            </div>

            <form
              onSubmit={handleCreateCoupon}
              className="p-3.5 rounded-xl bg-parchment border border-border-warm space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  required
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                  placeholder="Code (e.g. SANTA15)"
                  className="px-3 py-2.5 rounded-xl bg-white border border-border-warm font-mono text-sm uppercase"
                />
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as CouponType)}
                  className="px-3 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                >
                  <option value="min_order_percent">% off above min order</option>
                  <option value="percent">Flat % off</option>
                  <option value="flat">Flat ₹ off</option>
                  <option value="buy_x_get_y">Buy X Get Y Free</option>
                </select>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Short description"
                  className="px-3 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {newType === "buy_x_get_y" ? (
                  <>
                    <input
                      type="number"
                      min={1}
                      value={newBuyQty}
                      onChange={(e) => setNewBuyQty(e.target.value)}
                      placeholder="Buy qty (e.g. 2)"
                      className="px-3 py-2 rounded-xl bg-white border border-border-warm text-sm"
                    />
                    <input
                      type="number"
                      min={1}
                      value={newGetQty}
                      onChange={(e) => setNewGetQty(e.target.value)}
                      placeholder="Get free (e.g. 1)"
                      className="px-3 py-2 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </>
                ) : (
                  <>
                    <input
                      type="number"
                      min={0}
                      value={newValue}
                      onChange={(e) => setNewValue(e.target.value)}
                      placeholder={newType === "flat" ? "₹ off" : "% off"}
                      className="px-3 py-2 rounded-xl bg-white border border-border-warm text-sm"
                    />
                    <input
                      type="number"
                      min={0}
                      value={newMinOrder}
                      onChange={(e) => setNewMinOrder(e.target.value)}
                      placeholder="Min order ₹"
                      className="px-3 py-2 rounded-xl bg-white border border-border-warm text-sm"
                    />
                  </>
                )}
                <button
                  type="submit"
                  className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-mahogany text-parchment font-bold text-xs cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Offer</span>
                </button>
              </div>
              {couponErr && (
                <p className="text-xs text-cranberry font-medium">{couponErr}</p>
              )}
            </form>

            <div className="divide-y divide-parchment-deep">
              {coupons.map((c) => (
                <div
                  key={c.id}
                  className="py-3 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-sm text-mahogany">
                        {c.code}
                      </span>
                      <span className="text-[11px] text-espresso/60">
                        Used {c.current_uses}
                        {c.max_uses ? ` / ${c.max_uses}` : ""}
                      </span>
                    </div>
                    <p className="text-xs text-espresso/75 truncate">
                      {c.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleCoupon(c)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 cursor-pointer ${
                      c.is_active
                        ? "bg-pine/15 text-pine"
                        : "bg-espresso/10 text-espresso/60"
                    }`}
                  >
                    {c.is_active ? "Active" : "Paused"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Account & Role Card */}
        <div className="bg-white rounded-2xl border border-border-warm p-5 space-y-3 shadow-xs">
          <div className="flex items-center gap-2 text-mahogany font-bold">
            <ShieldCheck className="w-5 h-5 text-cranberry" />
            <span>Current Session</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div className="p-3 rounded-xl bg-parchment border border-border-warm">
              <div className="text-xs text-espresso/60">Signed in as</div>
              <div className="font-bold text-espresso mt-0.5 truncate">
                {user?.full_name} ({user?.email})
              </div>
            </div>
            <div className="p-3 rounded-xl bg-parchment border border-border-warm">
              <div className="text-xs text-espresso/60">Role</div>
              <div className="font-bold text-mahogany uppercase mt-0.5">
                {user?.role}
              </div>
            </div>
          </div>

          {isDemoMode && (
            <div className="pt-2 flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-semibold text-espresso/70">
                Switch Demo Role:
              </span>
              <button
                onClick={() => signInDemo("admin")}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                  isAdmin
                    ? "bg-cranberry text-white"
                    : "bg-parchment border border-border-warm text-mahogany"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Admin
              </button>
              <button
                onClick={() => signInDemo("staff")}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                  !isAdmin
                    ? "bg-mahogany text-parchment"
                    : "bg-parchment border border-border-warm text-mahogany"
                }`}
              >
                <User className="w-3.5 h-3.5" />
                Team Member
              </button>
            </div>
          )}
        </div>

        {/* Database Status */}
        <div className="bg-white rounded-2xl border border-border-warm p-5 space-y-2 shadow-xs">
          <div className="flex items-center gap-2 text-mahogany font-bold">
            {isDemoMode ? (
              <Sparkles className="w-5 h-5 text-gold" />
            ) : (
              <Database className="w-5 h-5 text-pine" />
            )}
            <span>
              Backend: {isDemoMode ? "Local Demo Mode" : "Supabase Connected"}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-espresso/75 leading-relaxed">
            {isDemoMode
              ? "Running in browser localStorage Demo Mode. Add NEXT_PUBLIC_SUPABASE_URL & NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local and run supabase/migrations/001_initial_schema.sql to switch to live Postgres & Auth."
              : "Connected to your live Supabase Postgres & Auth instance."}
          </p>
          {isAdmin && (
            <button
              type="button"
              onClick={async () => {
                const [products, invoices, customers, movements, allCoupons] =
                  await Promise.all([
                    listProducts(true),
                    listInvoices(),
                    listCustomers(),
                    listStockMovements(),
                    listCoupons(false),
                  ]);
                const backup = {
                  exported_at: new Date().toISOString(),
                  settings,
                  products,
                  invoices,
                  customers,
                  stock_movements: movements,
                  coupons: allCoupons,
                };
                const blob = new Blob([JSON.stringify(backup, null, 2)], {
                  type: "application/json",
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `marcelinos-backup-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="mt-2 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-parchment hover:bg-parchment-deep border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
            >
              <Download className="w-4 h-4 text-cranberry" />
              <span>Export Full Stall Backup (JSON)</span>
            </button>
          )}
        </div>
      </div>
    </AppShell>
  );
}
