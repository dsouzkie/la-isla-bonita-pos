"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Smartphone,
  Plus,
  CheckCircle2,
  Trash2,
  QrCode,
  AlertTriangle,
  X,
  Edit3,
} from "lucide-react";
import {
  createUpiAccount,
  deleteUpiAccount,
  listUpiAccounts,
  setActiveUpiAccount,
  updateUpiAccount,
} from "@/lib/repositories/upi";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import type { UpiAccount } from "@/types/database";

export function UpiAccountsManager() {
  const [accounts, setAccounts] = useState<UpiAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add / Edit form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [vpa, setVpa] = useState("");
  const [payeeName, setPayeeName] = useState("La Isla Bonita");
  const [saving, setSaving] = useState(false);

  // ₹1 Test QR modal
  const [testAccount, setTestAccount] = useState<UpiAccount | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setAccounts(await listUpiAccounts());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load UPI accounts."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const activeAccount = accounts.find((a) => a.is_active) ?? null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      if (editingId) {
        await updateUpiAccount(editingId, {
          label,
          vpa,
          payee_name: payeeName,
        });
        setNotice("UPI account updated.");
      } else {
        await createUpiAccount({
          label,
          vpa,
          payee_name: payeeName,
        });
        setNotice("UPI account added.");
      }
      setEditingId(null);
      setLabel("");
      setVpa("");
      setPayeeName("La Isla Bonita");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save account.");
    } finally {
      setSaving(false);
    }
  };

  const handleActivate = async (acc: UpiAccount) => {
    if (acc.is_active) return;
    const ok = window.confirm(
      `Switch all POS phones to collect UPI payments on "${acc.label}" (${acc.vpa})?`
    );
    if (!ok) return;
    setError(null);
    setNotice(null);
    try {
      await setActiveUpiAccount(acc.id);
      setNotice(`Now collecting on "${acc.label}" (${acc.vpa}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch UPI.");
    }
  };

  const handleDelete = async (acc: UpiAccount) => {
    const ok = window.confirm(
      `Delete UPI account "${acc.label}" (${acc.vpa})?${
        acc.is_active
          ? " Warning: this is currently active — UPI QRs will be blocked until you activate another account."
          : ""
      }`
    );
    if (!ok) return;
    setError(null);
    try {
      await deleteUpiAccount(acc.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete account.");
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-border-warm p-5 space-y-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-mahogany font-bold">
          <Smartphone className="w-5 h-5 text-cranberry" />
          <span>Primary &amp; Backup UPI Accounts</span>
        </div>
      </div>

      {/* Prominent Active Account Banner */}
      {activeAccount ? (
        <div className="p-3.5 rounded-xl bg-pine/10 border border-pine/30 text-pine flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Currently collecting on:{" "}
              <strong>{activeAccount.label}</strong> (
              <span className="font-mono">{activeAccount.vpa}</span>)
            </span>
          </div>
          <button
            type="button"
            onClick={() => setTestAccount(activeAccount)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-pine/30 text-pine text-xs font-bold cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Send ₹1 Test QR</span>
          </button>
        </div>
      ) : (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 flex items-center gap-2 text-xs sm:text-sm font-semibold">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            No active UPI account! Add and activate a UPI account below — POS
            UPI QRs are blocked until one is active.
          </span>
        </div>
      )}

      {error && (
        <p className="text-xs font-semibold text-cranberry">{error}</p>
      )}
      {notice && (
        <p className="text-xs font-semibold text-pine">{notice}</p>
      )}

      {/* Existing Accounts List */}
      {!loading && accounts.length > 0 && (
        <div className="divide-y divide-parchment-deep">
          {accounts.map((acc) => (
            <div
              key={acc.id}
              className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sm text-espresso">
                    {acc.label}
                  </span>
                  {acc.is_active && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-pine text-white">
                      Active
                    </span>
                  )}
                </div>
                <div className="text-xs text-espresso/70 font-mono truncate">
                  {acc.vpa} · {acc.payee_name}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {!acc.is_active && (
                  <button
                    type="button"
                    onClick={() => handleActivate(acc)}
                    className="px-3 py-2 rounded-xl bg-mahogany text-parchment font-bold text-xs cursor-pointer"
                  >
                    Use this account
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTestAccount(acc)}
                  className="px-2.5 py-2 rounded-xl bg-parchment border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
                  title="Test ₹1 QR"
                >
                  ₹1 QR
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(acc.id);
                    setLabel(acc.label);
                    setVpa(acc.vpa);
                    setPayeeName(acc.payee_name);
                  }}
                  className="p-2 rounded-xl bg-parchment border border-border-warm text-mahogany cursor-pointer"
                  aria-label="Edit"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(acc)}
                  className="p-2 rounded-xl bg-cranberry/10 text-cranberry cursor-pointer"
                  aria-label="Delete"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Form */}
      <form
        onSubmit={handleSubmit}
        className="p-3.5 rounded-xl bg-parchment border border-border-warm space-y-2.5"
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-mahogany">
            {editingId ? "Edit UPI Account" : "Add Primary / Backup UPI Account"}
          </span>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setLabel("");
                setVpa("");
                setPayeeName("La Isla Bonita");
              }}
              className="text-xs font-bold text-cranberry cursor-pointer"
            >
              Cancel edit
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            required
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (e.g. Primary - HDFC)"
            className="px-3 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
          />
          <input
            type="text"
            required
            value={vpa}
            onChange={(e) => setVpa(e.target.value)}
            placeholder="UPI ID (e.g. stall@okhdfcbank)"
            className="px-3 py-2.5 rounded-xl bg-white border border-border-warm font-mono text-sm"
          />
          <input
            type="text"
            required
            value={payeeName}
            onChange={(e) => setPayeeName(e.target.value)}
            placeholder="Payee name"
            className="px-3 py-2.5 rounded-xl bg-white border border-border-warm text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-xs cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-4 h-4" />
          <span>
            {saving
              ? "Saving…"
              : editingId
                ? "Save UPI Account"
                : "Add UPI Account"}
          </span>
        </button>
      </form>

      {/* ₹1 Test QR Modal */}
      {testAccount && (
        <div className="fixed inset-0 z-50 bg-espresso/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-parchment w-full max-w-md rounded-2xl border border-border-warm shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-mahogany text-parchment flex items-center justify-between">
              <span className="font-serif font-bold">
                ₹1 Test QR — {testAccount.label}
              </span>
              <button
                type="button"
                onClick={() => setTestAccount(null)}
                className="p-1.5 rounded-lg bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4">
              <UpiQrCard
                vpa={testAccount.vpa}
                payeeName={testAccount.payee_name}
                accountLabel={testAccount.label}
                amount={1}
                reference="TEST-1RS"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
