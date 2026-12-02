"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  CalendarRange,
  Play,
  Square,
  RotateCcw,
  Lock,
  Settings,
  Users,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Receipt,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import {
  endEvent,
  getEventSummary,
  listEvents,
  resumeEvent,
  startEvent,
  type EventSummary,
  type StallEvent,
} from "@/lib/repositories/events";
import { formatINR } from "@/lib/sku";
import { getSettings } from "@/lib/repositories/settings";
import { getSupabaseAccessToken } from "@/lib/supabase/client";

export default function AdminEventsPage() {
  const { isAdmin, isDemoMode } = useAuth();
  const [events, setEvents] = useState<StallEvent[]>([]);
  const [activeSummary, setActiveSummary] = useState<EventSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Start event form
  const [eventName, setEventName] = useState("");
  const [eventNotes, setEventNotes] = useState("");
  const [busy, setBusy] = useState(false);

  // Confirm dialogs
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [confirmResumeEvent, setConfirmResumeEvent] =
    useState<StallEvent | null>(null);

  const loadAll = useCallback(async () => {
    if (!isAdmin || isDemoMode) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await listEvents();
      setEvents(list);
      const active = list.find((e) => e.status === "active");
      if (active) {
        const sum = await getEventSummary(active.id);
        setActiveSummary(sum);
      } else {
        setActiveSummary(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load events. Ensure migration 004d_events.sql is applied."
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isDemoMode]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const activeEvent = events.find((e) => e.status === "active") ?? null;
  const pastEvents = events.filter((e) => e.status === "ended");

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await startEvent(eventName.trim(), eventNotes.trim());
      setEventName("");
      setEventNotes("");
      setNotice(`Event "${created.name}" started! All sales are now tagged.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start event.");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEnd = async () => {
    if (!activeEvent) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await endEvent(activeEvent.id);
      setConfirmEndOpen(false);
      let emailNote = "";
      try {
        const s = await getSettings();
        if (s.owner_email) {
          const token = await getSupabaseAccessToken();
          const eodRes = await fetch("/api/reports/send-eod", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              to: s.owner_email,
              stallName: `La Isla Bonita & Marcelino's — ${res.event.name}`,
              dateLabel: `Event Ended: ${res.event.name}`,
              revenue: res.revenue,
              billCount: res.invoice_count,
              itemsSold: 0,
              discountsGiven: 0,
              estimatedProfit: 0,
              byPaymentMode: {
                UPI: activeSummary?.libRevenue ?? 0,
                Cash: activeSummary?.mrcRevenue ?? 0,
              },
              lowStockCount: 0,
              topProducts: [],
            }),
          });
          if (eodRes.ok) emailNote = ` · Closing report emailed to ${s.owner_email}`;
        }
      } catch {
        // non-fatal
      }
      setNotice(
        `Ended "${res.event.name}" — ${res.invoice_count} paid bills totaling ${formatINR(res.revenue)}${emailNote}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not end event.");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmResume = async () => {
    if (!confirmResumeEvent) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const resumed = await resumeEvent(confirmResumeEvent.id);
      setConfirmResumeEvent(null);
      setNotice(`Resumed event "${resumed.name}". New sales will attach to it.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resume event.");
    } finally {
      setBusy(false);
    }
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
            Only administrators can start, end, or resume stall events.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto px-3 sm:px-4 py-5 space-y-5">
        {/* Settings Tab Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              Stall Events
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Tag every sale to an active pop-up / Christmas stall event for
              clean reporting
            </p>
          </div>
          <div className="inline-flex rounded-xl bg-white border border-border-warm p-1 shadow-xs overflow-x-auto max-w-full">
            <Link
              href="/settings"
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment whitespace-nowrap"
            >
              <Settings className="w-4 h-4" />
              <span>General</span>
            </Link>
            <Link
              href="/settings/users"
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment whitespace-nowrap"
            >
              <Users className="w-4 h-4" />
              <span>Users</span>
            </Link>
            <Link
              href="/settings/events"
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg text-xs font-bold bg-mahogany text-parchment shadow-xs whitespace-nowrap"
            >
              <CalendarRange className="w-4 h-4" />
              <span>Events</span>
            </Link>
          </div>
        </div>

        {isDemoMode && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-sm">
            Events are not available in local demo mode.
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-2xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {notice && (
          <div className="p-3.5 rounded-2xl bg-pine/10 border border-pine/30 text-pine text-sm font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {!isDemoMode && (
          <>
            {/* Active Event Card OR Start Event Form */}
            {loading ? (
              <div className="p-8 bg-white rounded-2xl border border-border-warm text-center text-sm text-espresso/60">
                Loading events…
              </div>
            ) : activeEvent ? (
              <div className="bg-white rounded-2xl border-2 border-pine/40 p-5 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-pine/15 text-pine text-xs font-bold uppercase tracking-wide">
                      <span className="w-2 h-2 rounded-full bg-pine animate-pulse" />
                      Active Event
                    </span>
                    <h2 className="font-serif text-2xl font-bold text-mahogany mt-2">
                      {activeEvent.name}
                    </h2>
                    <p className="text-xs text-espresso/70 flex items-center gap-1.5 mt-1">
                      <Clock className="w-3.5 h-3.5" />
                      Started{" "}
                      {new Date(activeEvent.started_at).toLocaleString("en-IN", {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: "Asia/Kolkata",
                      })}
                    </p>
                    {activeEvent.notes && (
                      <p className="text-xs text-espresso/75 mt-1">
                        {activeEvent.notes}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmEndOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-sm cursor-pointer disabled:opacity-50"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    <span>End Event</span>
                  </button>
                </div>

                {activeSummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-parchment-deep">
                    <div className="p-3 rounded-xl bg-parchment border border-border-warm">
                      <div className="text-[11px] font-bold text-espresso/65 uppercase">
                        Live Revenue
                      </div>
                      <div className="text-lg font-extrabold text-cranberry mt-0.5">
                        {formatINR(activeSummary.revenue)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-parchment border border-border-warm">
                      <div className="text-[11px] font-bold text-espresso/65 uppercase">
                        Paid Bills
                      </div>
                      <div className="text-lg font-extrabold text-mahogany mt-0.5 flex items-center gap-1">
                        <Receipt className="w-4 h-4 text-pine" />
                        {activeSummary.invoiceCount}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-parchment border border-border-warm">
                      <div className="text-[11px] font-bold text-espresso/65 uppercase">
                        La Isla Bonita
                      </div>
                      <div className="text-base font-extrabold text-pine mt-0.5">
                        {formatINR(activeSummary.libRevenue)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-parchment border border-border-warm">
                      <div className="text-[11px] font-bold text-espresso/65 uppercase">
                        Marcelino&apos;s
                      </div>
                      <div className="text-base font-extrabold text-mahogany mt-0.5">
                        {formatINR(activeSummary.mrcRevenue)}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <form
                onSubmit={handleStart}
                className="bg-white rounded-2xl border border-border-warm p-5 space-y-4 shadow-xs"
              >
                <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>No active event.</strong> Sales made right now will
                    not be tagged to an event.
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Event Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={eventName}
                      onChange={(e) => setEventName(e.target.value)}
                      placeholder="e.g. Christmas Market Day 1"
                      className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-bold text-mahogany mb-1">
                      Notes (optional)
                    </label>
                    <input
                      type="text"
                      value={eventNotes}
                      onChange={(e) => setEventNotes(e.target.value)}
                      placeholder="Location or stall notes"
                      className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy || !eventName.trim()}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[44px] rounded-xl bg-pine hover:bg-pine/90 text-white font-bold text-sm shadow-sm cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{busy ? "Starting…" : "Start Event"}</span>
                </button>
              </form>
            )}

            {/* Past Events List */}
            <div className="bg-white rounded-2xl border border-border-warm shadow-xs overflow-hidden">
              <div className="px-4 py-3.5 border-b border-parchment-deep">
                <h2 className="font-serif text-lg font-bold text-mahogany">
                  Past Events ({pastEvents.length})
                </h2>
              </div>

              {pastEvents.length === 0 ? (
                <div className="p-8 text-center text-sm text-espresso/60">
                  No ended events yet.
                </div>
              ) : (
                <div className="divide-y divide-parchment-deep">
                  {pastEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-base text-espresso truncate">
                          {ev.name}
                        </div>
                        <div className="text-xs text-espresso/65 mt-0.5">
                          {new Date(ev.started_at).toLocaleString("en-IN", {
                            dateStyle: "medium",
                            timeStyle: "short",
                            timeZone: "Asia/Kolkata",
                          })}
                          {" → "}
                          {ev.ended_at
                            ? new Date(ev.ended_at).toLocaleString("en-IN", {
                                dateStyle: "medium",
                                timeStyle: "short",
                                timeZone: "Asia/Kolkata",
                              })
                            : "—"}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={busy || Boolean(activeEvent)}
                        onClick={() => setConfirmResumeEvent(ev)}
                        title={
                          activeEvent
                            ? "End the active event before resuming another"
                            : "Resume this event"
                        }
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment hover:bg-parchment-deep border border-border-warm text-xs font-bold text-mahogany cursor-pointer disabled:opacity-45 shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Resume</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Confirm End Event Dialog */}
      {confirmEndOpen && activeEvent && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl border border-border-warm p-5 space-y-4">
            <div>
              <h3 className="font-serif text-xl font-bold text-mahogany">
                End &ldquo;{activeEvent.name}&rdquo;?
              </h3>
              <p className="text-xs text-espresso/75 mt-1">
                Final sales summary for this event so far:
              </p>
            </div>
            {activeSummary && (
              <div className="p-3.5 rounded-2xl bg-parchment border border-border-warm space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-espresso/75">Paid Bills</span>
                  <strong>{activeSummary.invoiceCount}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-espresso/75">La Isla Bonita</span>
                  <strong>{formatINR(activeSummary.libRevenue)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-espresso/75">Marcelino&apos;s</span>
                  <strong>{formatINR(activeSummary.mrcRevenue)}</strong>
                </div>
                <div className="flex justify-between pt-2 border-t border-border-warm text-base font-extrabold text-cranberry">
                  <span>Total Revenue</span>
                  <span>{formatINR(activeSummary.revenue)}</span>
                </div>
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmEndOpen(false)}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-espresso cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmEnd}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-cranberry text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {busy ? "Ending…" : "Yes, End Event"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Resume Event Dialog */}
      {confirmResumeEvent && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl border border-border-warm p-5 space-y-4">
            <div>
              <h3 className="font-serif text-xl font-bold text-mahogany">
                Resume &ldquo;{confirmResumeEvent.name}&rdquo;?
              </h3>
              <p className="text-xs text-espresso/75 mt-1">
                Use this if you ended it by mistake. All new sales will attach
                back to this event.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmResumeEvent(null)}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-espresso cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmResume}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-pine text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {busy ? "Resuming…" : "Resume Event"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
