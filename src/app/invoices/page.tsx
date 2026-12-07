"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Receipt,
  Search,
  FileDown,
  Printer,
  Share2,
  Mail,
  RefreshCw,
  Ban,
  AlertCircle,
  CheckCircle2,
  X,
  Lock,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import {
  listEmailQueue,
  listInvoices,
  sendAndTrackInvoiceEmail,
  voidOrRefundInvoice,
  type EmailQueueRecord,
} from "@/lib/repositories/invoices";
import { findPreorders, type PreorderRecord } from "@/lib/repositories/preorders";
import {
  approveWithPin,
  DEFAULT_SETTINGS,
  getSettings,
} from "@/lib/repositories/settings";
import {
  buildWhatsAppShareUrl,
  downloadInvoicePdf,
  printThermalReceipt,
} from "@/lib/invoice-pdf";
import { formatINR } from "@/lib/sku";
import type { Invoice, StallSettings } from "@/types/database";

export default function InvoicesPage() {
  const { user, isAdmin } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [advancePreorders, setAdvancePreorders] = useState<PreorderRecord[]>([]);
  const [emailQueue, setEmailQueue] = useState<EmailQueueRecord[]>([]);
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);

  const [invoiceTab, setInvoiceTab] = useState<"final" | "advance">("final");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "paid" | "voided">(
    "all"
  );
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  // Void / Refund Modal
  const [voidTarget, setVoidTarget] = useState<Invoice | null>(null);
  const [voidMode, setVoidMode] = useState<"voided" | "refunded">("voided");
  const [voidReason, setVoidReason] = useState("");
  const [voidPin, setVoidPin] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [inv, eq, setts, pos] = await Promise.all([
        listInvoices(),
        listEmailQueue(),
        getSettings(),
        findPreorders("").catch(() => [] as PreorderRecord[]),
      ]);
      setInvoices(inv);
      setEmailQueue(eq);
      setSettings(setts);
      setAdvancePreorders(
        pos.filter(
          (p) =>
            !p.is_bulk_order &&
            !p.delivery_address &&
            (p.status === "booked" || p.status === "ready")
        )
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const emailByInvoice = useMemo(
    () => new Map(emailQueue.map((e) => [e.invoice_id, e])),
    [emailQueue]
  );

  const failedEmailsCount = useMemo(
    () => emailQueue.filter((e) => e.status === "failed").length,
    [emailQueue]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter === "paid" && inv.payment_status !== "paid") return false;
      if (statusFilter === "voided" && inv.payment_status === "paid")
        return false;
      if (!q) return true;
      return (
        inv.invoice_number.toLowerCase().includes(q) ||
        (inv.customer_name || "").toLowerCase().includes(q) ||
        (inv.customer_phone || "").toLowerCase().includes(q) ||
        (inv.customer_email || "").toLowerCase().includes(q)
      );
    });
  }, [invoices, search, statusFilter]);

  const filteredAdvances = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return advancePreorders;
    return advancePreorders.filter(
      (p) =>
        p.order_no.toLowerCase().includes(q) ||
        p.pickup_code.toLowerCase().includes(q) ||
        p.customer_name.toLowerCase().includes(q) ||
        p.customer_phone.toLowerCase().includes(q) ||
        (p.customer_email || "").toLowerCase().includes(q)
    );
  }, [advancePreorders, search]);

  const handleResendEmail = async (invoice: Invoice) => {
    setResendingId(invoice.id);
    setToast(null);
    try {
      const res = await sendAndTrackInvoiceEmail(invoice, settings);
      await loadAll();
      if (res.sent) {
        setToast({
          type: "ok",
          text: `Invoice ${invoice.invoice_number} emailed to ${invoice.customer_email}.`,
        });
      } else {
        setToast({
          type: "err",
          text: res.error || "Email queued for retry.",
        });
      }
    } finally {
      setResendingId(null);
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setVoidError(null);

    if (!voidReason.trim()) {
      setVoidError("Please enter a reason for voiding/refunding.");
      return;
    }

    setVoiding(true);
    try {
      // B-10 / B-13: Server-side PIN verification returning single-use void approval token
      const approval = await approveWithPin(voidPin, 100, "void");
      await voidOrRefundInvoice({
        invoiceId: voidTarget.id,
        status: voidMode,
        reason: voidReason.trim(),
        approvalId: approval.approval_id,
        performedBy: user?.id ?? null,
      });
      setToast({
        type: "ok",
        text: `Invoice ${voidTarget.invoice_number} marked ${voidMode.toUpperCase()} and stock restored.`,
      });
      setVoidTarget(null);
      setVoidReason("");
      setVoidPin("");
      await loadAll();
    } catch (err) {
      setVoidError(
        err instanceof Error ? err.message : "Could not void invoice."
      );
    } finally {
      setVoiding(false);
    }
  };

  return (
    <AppShell>
      <div className="max-w-5xl mx-auto px-4 py-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              Invoices &amp; Receipts
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Download PDF, thermal print, share on WhatsApp, resend emails, or
              void/refund
            </p>
          </div>
          {failedEmailsCount > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-100 text-amber-900 text-xs font-bold self-start sm:self-auto">
              <Mail className="w-3.5 h-3.5" />
              {failedEmailsCount} email(s) pending retry
            </span>
          )}
        </div>

        {toast && (
          <div
            className={`p-3.5 rounded-xl border text-sm font-medium flex items-center gap-2 ${
              toast.type === "ok"
                ? "bg-pine/10 border-pine/30 text-pine"
                : "bg-amber-50 border-amber-300 text-amber-950"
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

        {/* Tabs: Final Invoices vs Pre-Order Advance Invoices (Visible to Admin & Team Members) */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setInvoiceTab("final")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs sm:text-sm font-bold whitespace-nowrap cursor-pointer ${
              invoiceTab === "final"
                ? "bg-mahogany text-parchment shadow-xs"
                : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
            }`}
          >
            <span>Final Invoices</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                invoiceTab === "final"
                  ? "bg-gold text-mahogany"
                  : "bg-mahogany/10 text-mahogany"
              }`}
            >
              {invoices.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setInvoiceTab("advance")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs sm:text-sm font-bold whitespace-nowrap cursor-pointer ${
              invoiceTab === "advance"
                ? "bg-mahogany text-parchment shadow-xs"
                : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
            }`}
          >
            <span>Pre-Order Advance Invoices</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                invoiceTab === "advance"
                  ? "bg-gold text-mahogany"
                  : "bg-mahogany/10 text-mahogany"
              }`}
            >
              {advancePreorders.length}
            </span>
          </button>
        </div>

        {/* Search & Filter */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                invoiceTab === "advance"
                  ? "Search Order ID, PIN, customer name, phone…"
                  : "Search invoice #, customer name, phone, email…"
              }
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-white border border-border-warm text-base"
            />
          </div>
          {invoiceTab === "final" && (
            <div className="inline-flex rounded-xl border border-border-warm bg-white overflow-hidden shrink-0">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "paid", label: "Paid" },
                  { id: "voided", label: "Void / Refund" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-4 py-2.5 text-xs font-bold cursor-pointer ${
                    statusFilter === f.id
                      ? "bg-mahogany text-parchment"
                      : "text-espresso hover:bg-parchment"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Invoice List */}
        {loading ? (
          <div className="py-12 text-center text-sm text-espresso/60">
            Loading invoices…
          </div>
        ) : invoiceTab === "advance" ? (
          filteredAdvances.length === 0 ? (
            <div className="py-14 text-center bg-white rounded-2xl border border-border-warm space-y-2">
              <Receipt className="w-10 h-10 text-mahogany/30 mx-auto" />
              <h3 className="font-serif text-xl font-bold text-mahogany">
                No open pre-order advance invoices
              </h3>
              <p className="text-sm text-espresso/65">
                Once a pre-order is picked up and paid in full, its advance and
                balance combine automatically into Final Invoices.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {filteredAdvances.map((po) => {
                const adv = Number(po.advance_amount || 0);
                const bal = Number(
                  po.balance_amount ?? Math.max(0, Number(po.total || 0) - adv)
                );
                return (
                  <div
                    key={po.id}
                    className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-extrabold text-base text-mahogany">
                            {po.order_no}
                          </span>
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-parchment border border-border-warm text-espresso">
                            PIN {po.pickup_code}
                          </span>
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-pine/15 text-pine">
                            20% Advance Paid
                          </span>
                        </div>
                        <div className="text-sm font-bold text-espresso mt-1">
                          {po.customer_name} ·{" "}
                          <span className="font-mono text-xs text-espresso/75">
                            {po.customer_phone}
                          </span>
                        </div>
                        <div className="text-[11px] text-espresso/60 mt-0.5">
                          Placed{" "}
                          {new Date(po.created_at).toLocaleString("en-IN", {
                            day: "2-digit",
                            month: "short",
                            hour: "numeric",
                            minute: "2-digit",
                            hour12: true,
                          })}{" "}
                          · Pickup {po.pickup_date}
                        </div>
                      </div>
                      <div className="text-right font-mono">
                        <div className="text-[11px] text-espresso/60 font-sans">
                          Advance Paid
                        </div>
                        <div className="text-lg font-extrabold text-pine">
                          {formatINR(adv)}
                        </div>
                        <div className="text-xs font-bold text-cranberry">
                          Balance Due: {formatINR(bal)}
                        </div>
                        <div className="text-[11px] text-espresso/65">
                          Full Total: {formatINR(po.total)}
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
                  </div>
                );
              })}
            </div>
          )
        ) : filtered.length === 0 ? (
          <div className="py-14 text-center bg-white rounded-2xl border border-border-warm space-y-2">
            <Receipt className="w-10 h-10 text-mahogany/30 mx-auto" />
            <h3 className="font-serif text-xl font-bold text-mahogany">
              No invoices yet
            </h3>
            <p className="text-sm text-espresso/65">
              Completed POS sales and Quick Pay transactions will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {filtered.map((inv) => {
              const emailRec = emailByInvoice.get(inv.id);
              const isVoid = inv.payment_status !== "paid";
              return (
                <div
                  key={inv.id}
                  className={`bg-white rounded-2xl border p-4 space-y-3 shadow-xs ${
                    isVoid
                      ? "border-cranberry/30 bg-cranberry/[0.02]"
                      : "border-border-warm"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-extrabold text-base text-mahogany">
                          {inv.invoice_number}
                        </span>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-parchment-deep text-mahogany">
                          {inv.payment_mode}
                        </span>
                        {inv.is_quick_pay && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gold/25 text-mahogany">
                            Quick Pay
                          </span>
                        )}
                        {isVoid && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-cranberry text-white uppercase">
                            {inv.payment_status}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-espresso/70 mt-1">
                        {new Date(inv.created_at).toLocaleString("en-IN", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}{" "}
                        ·{" "}
                        <strong className="text-espresso">
                          {inv.is_walk_in
                            ? "Walk-in Customer"
                            : inv.customer_name || "Customer"}
                        </strong>
                        {inv.customer_phone ? ` (${inv.customer_phone})` : ""}
                      </div>
                      {inv.customer_email && (
                        <div className="text-xs text-espresso/65 mt-0.5 flex items-center gap-1.5">
                          <Mail className="w-3.5 h-3.5" />
                          <span>{inv.customer_email}</span>
                          {emailRec && (
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                emailRec.status === "sent"
                                  ? "bg-pine/15 text-pine"
                                  : "bg-amber-100 text-amber-800"
                              }`}
                            >
                              {emailRec.status === "sent"
                                ? "Sent"
                                : "Retry Needed"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="text-right">
                      <div
                        className={`text-xl font-extrabold ${
                          isVoid
                            ? "line-through text-espresso/45"
                            : "text-cranberry"
                        }`}
                      >
                        {formatINR(inv.final_total)}
                      </div>
                      {inv.discount_amount > 0 && (
                        <div className="text-[11px] text-pine font-semibold">
                          Saved {formatINR(inv.discount_amount)}
                          {inv.coupon_code ? ` (${inv.coupon_code})` : ""}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Items Summary */}
                  {inv.items && inv.items.length > 0 && (
                    <div className="text-xs text-espresso/75 bg-parchment/60 rounded-xl px-3 py-2 space-y-1">
                      {inv.items.map((item) => (
                        <div
                          key={item.id}
                          className="flex justify-between gap-2"
                        >
                          <span>
                            {item.product_name} × {item.quantity}
                          </span>
                          <span className="font-semibold">
                            {formatINR(item.line_total)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => downloadInvoicePdf(inv, settings)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-parchment hover:bg-parchment-deep border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
                    >
                      <FileDown className="w-3.5 h-3.5 text-cranberry" />
                      <span>PDF</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => printThermalReceipt(inv, settings)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-parchment hover:bg-parchment-deep border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-mahogany" />
                      <span>Receipt</span>
                    </button>

                    <a
                      href={buildWhatsAppShareUrl(inv, settings)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pine/12 hover:bg-pine/20 text-pine font-bold text-xs"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </a>

                    {inv.customer_email && (
                      <button
                        type="button"
                        disabled={resendingId === inv.id}
                        onClick={() => handleResendEmail(inv)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-parchment border border-border-warm text-mahogany font-bold text-xs cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            resendingId === inv.id ? "animate-spin" : ""
                          }`}
                        />
                        <span>
                          {resendingId === inv.id ? "Sending…" : "Resend Email"}
                        </span>
                      </button>
                    )}

                    {isAdmin && !isVoid && (
                      <button
                        type="button"
                        onClick={() => {
                          setVoidTarget(inv);
                          setVoidMode("voided");
                          setVoidReason("");
                          setVoidPin("");
                          setVoidError(null);
                        }}
                        className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cranberry/10 hover:bg-cranberry/20 text-cranberry font-bold text-xs cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>Void / Refund</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Admin Void / Refund Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmVoid}
            className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-border-warm overflow-hidden"
          >
            <div className="px-5 py-4 bg-cranberry text-white flex items-center justify-between">
              <div>
                <h2 className="font-serif text-lg font-bold">
                  Void / Refund {voidTarget.invoice_number}
                </h2>
                <p className="text-xs text-white/85">
                  Invoices are never deleted · Stock will be restored
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1.5 rounded-lg bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {voidError && (
                <div className="p-3 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-xs font-semibold">
                  {voidError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                {(["voided", "refunded"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setVoidMode(m)}
                    className={`py-2.5 rounded-xl font-bold text-xs uppercase border cursor-pointer ${
                      voidMode === m
                        ? "bg-mahogany text-parchment border-mahogany"
                        : "bg-parchment text-espresso border-border-warm"
                    }`}
                  >
                    Mark {m}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Reason (required) *
                </label>
                <input
                  type="text"
                  required
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Wrong item scanned, customer returned"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs font-bold text-mahogany mb-1">
                  <Lock className="w-3.5 h-3.5 text-gold" />
                  Admin Approval PIN *
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  value={voidPin}
                  onChange={(e) => setVoidPin(e.target.value)}
                  placeholder="Enter Admin PIN"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base tracking-widest"
                />
              </div>

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setVoidTarget(null)}
                  className="flex-1 py-3 rounded-xl border border-border-warm font-bold text-sm cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={voiding}
                  className="flex-1 py-3 rounded-xl bg-cranberry text-white font-bold text-sm cursor-pointer disabled:opacity-60"
                >
                  {voiding ? "Processing…" : "Confirm & Restore Stock"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
