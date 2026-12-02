"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ClipboardCheck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Lock,
  Mail,
  Printer,
  Share2,
  Clock,
  RefreshCw,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import {
  approvePendingOrder,
  listPendingOrders,
  rejectPendingOrder,
  type PendingOrderRecord,
} from "@/lib/repositories/pending-orders";
import {
  getInvoiceById,
  listInvoices,
  sendAndTrackInvoiceEmail,
} from "@/lib/repositories/invoices";
import { DEFAULT_SETTINGS, getSettings } from "@/lib/repositories/settings";
import {
  buildWhatsAppShareUrl,
  printThermalReceipt,
} from "@/lib/invoice-pdf";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { formatINR } from "@/lib/sku";
import type { Invoice, PaymentMode, StallSettings } from "@/types/database";

type FilterTab = "review" | "approved" | "rejected" | "all";

interface ApprovalOutcome {
  invoice: Invoice | null;
  invoiceNumber: string;
  emailState: "sent" | "failed" | "no_email" | "sending";
  emailText: string;
}

export default function TeamTransactionsPage() {
  const { isAdmin, isDemoMode } = useAuth();
  const [tab, setTab] = useState<FilterTab>("review");
  const [orders, setOrders] = useState<PendingOrderRecord[]>([]);
  const [recentPaidInvoices, setRecentPaidInvoices] = useState<Invoice[]>([]);
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Per-card editable overrides before approval
  const [edits, setEdits] = useState<
    Record<
      string,
      { email: string; paymentMode: PaymentMode; paymentRef: string }
    >
  >({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, ApprovalOutcome>>({});

  const loadAll = useCallback(async () => {
    if (!isAdmin || isDemoMode) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [poList, invList, s] = await Promise.all([
        listPendingOrders(),
        listInvoices(),
        getSettings(),
      ]);
      setOrders(poList);
      setRecentPaidInvoices(invList.filter((i) => i.payment_status === "paid"));
      setSettings(s);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load pending transactions. Ensure migration 004e_pending_orders.sql is applied."
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isDemoMode]);

  useEffect(() => {
    loadAll();
    if (!isAdmin || isDemoMode || !isSupabaseConfigured()) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const ch = supabase
      .channel("team-tx-pending-orders")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pending_orders" },
        () => loadAll()
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [isAdmin, isDemoMode, loadAll]);

  const getEditState = (po: PendingOrderRecord) => {
    const existing = edits[po.id];
    if (existing) return existing;
    const sale = po.payload?.saleInput;
    return {
      email: sale?.customer_email || "",
      paymentMode: (sale?.payment_mode as PaymentMode) || "UPI",
      paymentRef: sale?.payment_ref || "",
    };
  };

  const setEditField = (
    po: PendingOrderRecord,
    patch: Partial<{ email: string; paymentMode: PaymentMode; paymentRef: string }>
  ) => {
    setEdits((prev) => ({
      ...prev,
      [po.id]: { ...getEditState(po), ...patch },
    }));
  };

  const hasPossibleDuplicate = useCallback(
    (po: PendingOrderRecord): boolean => {
      const total = Number(po.payload?.finalTotal ?? 0);
      const phone = (po.payload?.saleInput?.customer_phone || "").replace(
        /\D/g,
        ""
      );
      const poTime = new Date(po.created_at).getTime();
      return recentPaidInvoices.some((inv) => {
        if (Math.abs(inv.final_total - total) > 0.01) return false;
        const invTime = new Date(inv.created_at).getTime();
        if (Math.abs(invTime - poTime) > 5 * 60 * 1000) return false;
        if (!phone) return true;
        const invPhone = (inv.customer_phone || "").replace(/\D/g, "");
        return invPhone === phone;
      });
    },
    [recentPaidInvoices]
  );

  const twoMinAgoMs = Date.now() - 2 * 60 * 1000;

  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      if (tab === "review") {
        return (
          o.status === "open" &&
          new Date(o.updated_at).getTime() <= twoMinAgoMs
        );
      }
      if (tab === "approved") return o.status === "approved";
      if (tab === "rejected") return o.status === "rejected";
      return o.status !== "completed";
    });
  }, [orders, tab, twoMinAgoMs]);

  const reviewCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === "open" &&
          new Date(o.updated_at).getTime() <= twoMinAgoMs
      ).length,
    [orders, twoMinAgoMs]
  );

  const approveOne = async (po: PendingOrderRecord) => {
    setBusyId(po.id);
    setError(null);
    const edit = getEditState(po);
    try {
      const res = await approvePendingOrder(po.id, {
        customerEmail: edit.email,
        paymentMode: edit.paymentMode,
        paymentRef: edit.paymentRef,
      });

      const createdInvoice = await getInvoiceById(res.invoice_id);
      const currentSettings = await getSettings();
      setSettings(currentSettings);

      if (createdInvoice && createdInvoice.customer_email) {
        setOutcomes((prev) => ({
          ...prev,
          [po.id]: {
            invoice: createdInvoice,
            invoiceNumber: res.invoice_number,
            emailState: "sending",
            emailText: `Invoice ${res.invoice_number} created, stock updated — emailing ${createdInvoice.customer_email}…`,
          },
        }));

        const mailRes = await sendAndTrackInvoiceEmail(
          createdInvoice,
          currentSettings
        );
        setOutcomes((prev) => ({
          ...prev,
          [po.id]: {
            invoice: createdInvoice,
            invoiceNumber: res.invoice_number,
            emailState: mailRes.sent ? "sent" : "failed",
            emailText: mailRes.sent
              ? `Invoice ${res.invoice_number} created, stock updated, email sent to ${createdInvoice.customer_email}`
              : `Invoice ${res.invoice_number} created, stock updated — email failed: ${mailRes.error || "queued for retry"}`,
          },
        }));
      } else {
        setOutcomes((prev) => ({
          ...prev,
          [po.id]: {
            invoice: createdInvoice,
            invoiceNumber: res.invoice_number,
            emailState: "no_email",
            emailText: `Invoice ${res.invoice_number} created, stock updated · No email on file`,
          },
        }));
      }

      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(po.id);
        return next;
      });
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not approve order."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (po: PendingOrderRecord) => {
    const reason = window.prompt(
      "Reason for rejecting this pending order?",
      "Payment not received"
    );
    if (reason === null) return;
    setBusyId(po.id);
    setError(null);
    try {
      await rejectPendingOrder(po.id, reason);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reject order.");
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveSelected = async () => {
    const targets = filteredOrders.filter(
      (o) => o.status === "open" && selectedIds.has(o.id)
    );
    if (targets.length === 0) return;
    setBulkBusy(true);
    for (const po of targets) {
      await approveOne(po);
    }
    setBulkBusy(false);
  };

  const handleResendEmail = async (poId: string, invoice: Invoice) => {
    setOutcomes((prev) => ({
      ...prev,
      [poId]: {
        ...prev[poId],
        emailState: "sending",
        emailText: `Resending ${invoice.invoice_number} to ${invoice.customer_email}…`,
      },
    }));
    const res = await sendAndTrackInvoiceEmail(invoice, settings);
    setOutcomes((prev) => ({
      ...prev,
      [poId]: {
        invoice,
        invoiceNumber: invoice.invoice_number,
        emailState: res.sent ? "sent" : "failed",
        emailText: res.sent
          ? `Invoice ${invoice.invoice_number} email sent to ${invoice.customer_email}`
          : `Email failed: ${res.error || "retry later"}`,
      },
    }));
  };

  if (!isAdmin) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto px-5 py-16 text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-cranberry/10 text-cranberry flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-mahogany">
            Admin Access Only
          </h1>
          <p className="text-sm text-espresso/75">
            Only administrators can review and approve pending team
            transactions.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto px-3 sm:px-4 py-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany flex items-center gap-2">
              <ClipboardCheck className="w-6 h-6 text-cranberry" />
              <span>Team Transactions</span>
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Recover &amp; approve missed payment confirmations — creates the
              invoice, deducts stock, and emails the customer automatically
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadAll()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-white border border-border-warm text-xs font-bold text-mahogany cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Refresh</span>
          </button>
        </div>

        {isDemoMode && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-sm">
            Team Transactions are not available in local demo mode.
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-2xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Recent Approval Results Banner */}
        {Object.entries(outcomes).map(([poId, out]) => (
          <div
            key={poId}
            className={`p-3.5 rounded-2xl border text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2 ${
              out.emailState === "failed"
                ? "bg-amber-50 border-amber-300 text-amber-950"
                : "bg-pine/10 border-pine/30 text-pine"
            }`}
          >
            <span className="font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{out.emailText}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {out.emailState === "failed" && out.invoice && (
                <button
                  type="button"
                  onClick={() => handleResendEmail(poId, out.invoice!)}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-amber-700 text-white font-bold text-xs cursor-pointer"
                >
                  Resend Email
                </button>
              )}
              {out.invoice && (
                <>
                  <button
                    type="button"
                    onClick={() => printThermalReceipt(out.invoice!, settings)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] rounded-lg bg-white border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print</span>
                  </button>
                  <a
                    href={buildWhatsAppShareUrl(out.invoice, settings)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] rounded-lg bg-pine text-white font-bold text-xs"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>WhatsApp</span>
                  </a>
                </>
              )}
            </div>
          </div>
        ))}

        {/* Filter Tabs */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: "review", label: `Needs review (${reviewCount})` },
                { id: "approved", label: "Approved" },
                { id: "rejected", label: "Rejected" },
                { id: "all", label: "All" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3.5 py-2 min-h-[44px] rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer ${
                  tab === t.id
                    ? "bg-mahogany text-parchment shadow-xs"
                    : "bg-white border border-border-warm text-espresso/80 hover:bg-parchment-deep"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === "review" && selectedIds.size > 0 && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleApproveSelected}
              className="px-4 py-2 min-h-[44px] rounded-xl bg-pine text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-50"
            >
              {bulkBusy
                ? "Approving…"
                : `Approve selected (${selectedIds.size})`}
            </button>
          )}
        </div>

        {/* Orders List */}
        {loading ? (
          <div className="p-8 bg-white rounded-2xl border border-border-warm text-center text-sm text-espresso/60">
            Loading transactions…
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="p-10 bg-white rounded-2xl border border-border-warm text-center space-y-2">
            <CheckCircle2 className="w-10 h-10 text-pine/50 mx-auto" />
            <p className="font-serif text-lg font-bold text-mahogany">
              All caught up!
            </p>
            <p className="text-xs text-espresso/65">
              {tab === "review"
                ? "No missed payment confirmations older than 2 minutes."
                : "No records in this view."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredOrders.map((po) => {
              const edit = getEditState(po);
              const items = po.payload?.displayItems || [];
              const libItems = items.filter((i) => i.brand_id !== "marcelinos");
              const mrcItems = items.filter((i) => i.brand_id === "marcelinos");
              const dup = po.status === "open" && hasPossibleDuplicate(po);
              const busy = busyId === po.id || bulkBusy;

              return (
                <div
                  key={po.id}
                  className="bg-white rounded-2xl border border-border-warm p-4 space-y-3.5 shadow-xs"
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {po.status === "open" && (
                        <input
                          type="checkbox"
                          checked={selectedIds.has(po.id)}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(po.id);
                              else next.delete(po.id);
                              return next;
                            });
                          }}
                          className="mt-1 w-5 h-5 accent-pine rounded shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-mahogany">
                            {po.created_by_name || "Team Member"}
                          </span>
                          <span className="text-xs text-espresso/60 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {new Date(po.created_at).toLocaleString("en-IN", {
                              dateStyle: "short",
                              timeStyle: "short",
                              timeZone: "Asia/Kolkata",
                            })}
                          </span>
                          {po.payload?.eventName && (
                            <span className="px-2 py-0.5 rounded-full bg-pine/10 text-pine text-[11px] font-bold">
                              {po.payload.eventName}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-espresso/75 mt-0.5">
                          Customer:{" "}
                          <strong>
                            {po.payload?.saleInput?.is_walk_in
                              ? "Walk-in"
                              : po.payload?.saleInput?.customer_name ||
                                "Customer"}
                          </strong>
                          {po.payload?.saleInput?.customer_phone
                            ? ` · ${po.payload.saleInput.customer_phone}`
                            : ""}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-xl font-extrabold text-cranberry">
                        {formatINR(Number(po.payload?.finalTotal ?? 0))}
                      </div>
                      <span
                        className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          po.status === "approved"
                            ? "bg-pine/15 text-pine"
                            : po.status === "rejected"
                              ? "bg-cranberry/15 text-cranberry"
                              : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {po.status}
                      </span>
                    </div>
                  </div>

                  {dup && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>
                        Possible duplicate: a paid invoice with the same total
                        exists within 5 minutes. Verify before approving.
                      </span>
                    </div>
                  )}

                  {/* Items Grouped by Brand */}
                  <div className="bg-parchment/60 rounded-xl border border-border-warm p-3 space-y-2 text-xs">
                    {libItems.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-bold text-pine uppercase text-[10px] tracking-wider">
                          La Isla Bonita
                        </div>
                        {libItems.map((it, idx) => (
                          <div
                            key={`lib-${idx}`}
                            className="flex justify-between gap-2"
                          >
                            <span className="truncate">
                              {it.name} × {it.qty}
                            </span>
                            <span className="font-bold shrink-0">
                              {formatINR(it.line_total)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {mrcItems.length > 0 && (
                      <div className="space-y-1 pt-1">
                        <div className="font-bold text-mahogany uppercase text-[10px] tracking-wider">
                          Marcelino&apos;s
                        </div>
                        {mrcItems.map((it, idx) => (
                          <div
                            key={`mrc-${idx}`}
                            className="flex justify-between gap-2"
                          >
                            <span className="truncate">
                              {it.name} × {it.qty}
                            </span>
                            <span className="font-bold shrink-0">
                              {formatINR(it.line_total)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {Number(po.payload?.discountTotal ?? 0) > 0 && (
                      <div className="flex justify-between text-pine font-bold pt-1 border-t border-border-warm">
                        <span>Discount</span>
                        <span>
                          -{formatINR(Number(po.payload?.discountTotal ?? 0))}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Editable Fields & Actions for Open Orders */}
                  {po.status === "open" ? (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div className="min-w-0">
                          <label className="block text-[11px] font-bold text-mahogany mb-1">
                            Customer Email (auto-sent)
                          </label>
                          <div className="relative">
                            <Mail className="w-3.5 h-3.5 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="email"
                              value={edit.email}
                              onChange={(e) =>
                                setEditField(po, { email: e.target.value })
                              }
                              placeholder="Optional email"
                              className="w-full min-w-0 pl-8 pr-2.5 py-2 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-sm"
                            />
                          </div>
                        </div>

                        <div className="min-w-0">
                          <label className="block text-[11px] font-bold text-mahogany mb-1">
                            Payment Mode
                          </label>
                          <select
                            value={edit.paymentMode}
                            onChange={(e) =>
                              setEditField(po, {
                                paymentMode: e.target.value as PaymentMode,
                              })
                            }
                            className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-sm font-bold"
                          >
                            <option value="UPI">UPI</option>
                            <option value="Cash">Cash</option>
                            <option value="Split">Split</option>
                          </select>
                        </div>

                        <div className="min-w-0">
                          <label className="block text-[11px] font-bold text-mahogany mb-1">
                            Payment Ref
                          </label>
                          <input
                            type="text"
                            value={edit.paymentRef}
                            onChange={(e) =>
                              setEditField(po, { paymentRef: e.target.value })
                            }
                            placeholder="UPI / Ref"
                            className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm font-mono text-sm"
                          />
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => approveOne(po)}
                          className="flex-1 py-3 px-4 min-h-[44px] rounded-xl bg-pine hover:bg-pine/90 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {busy
                              ? "Approving…"
                              : "Approve (Payment Received)"}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReject(po)}
                          className="sm:w-36 py-3 px-4 min-h-[44px] rounded-xl bg-cranberry/10 border border-cranberry/25 text-cranberry font-bold text-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-4 h-4" />
                          <span>Reject</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    po.reject_reason && (
                      <p className="text-xs text-espresso/70">
                        Reason: {po.reject_reason}
                      </p>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
