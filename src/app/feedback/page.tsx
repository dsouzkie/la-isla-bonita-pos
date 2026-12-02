"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  MessageSquare,
  CheckCircle2,
  Clock,
  ShieldAlert,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import {
  listFeedback,
  updateFeedbackStatus,
  type FeedbackItem,
  type FeedbackStatus,
} from "@/lib/repositories/feedback";

export default function FeedbackAdminPage() {
  const { isAdmin } = useAuth();
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | FeedbackStatus>(
    "all"
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await listFeedback());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(
    () =>
      statusFilter === "all"
        ? items
        : items.filter((i) => i.status === statusFilter),
    [items, statusFilter]
  );

  const handleStatus = async (id: string, status: FeedbackStatus) => {
    await updateFeedbackStatus(id, status);
    await load();
  };

  if (!isAdmin) {
    return (
      <AppShell>
        <div className="max-w-md mx-auto px-4 py-16 text-center space-y-3">
          <ShieldAlert className="w-12 h-12 text-cranberry mx-auto" />
          <h1 className="font-serif text-2xl font-bold text-mahogany">
            Admin Access Only
          </h1>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto px-4 py-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              Suggestions &amp; Feedback
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Team member bug reports and stall improvement ideas
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-border-warm bg-white overflow-hidden self-start">
            {(["all", "open", "in_progress", "done"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={`px-3 py-2 text-xs font-bold capitalize cursor-pointer ${
                  statusFilter === s
                    ? "bg-mahogany text-parchment"
                    : "text-espresso hover:bg-parchment"
                }`}
              >
                {s.replace("_", " ")}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-10 text-center text-sm text-espresso/60">
            Loading feedback…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-14 text-center bg-white rounded-2xl border border-border-warm space-y-2">
            <MessageSquare className="w-10 h-10 text-mahogany/30 mx-auto" />
            <p className="font-serif text-lg font-bold text-mahogany">
              No feedback items
            </p>
            <p className="text-xs text-espresso/65">
              Use the floating &ldquo;Suggest a change&rdquo; button on any page
              to log ideas or bugs.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((item) => (
              <div
                key={item.id}
                className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-parchment-deep text-mahogany">
                      {item.category}
                    </span>
                    <span className="font-mono text-xs text-espresso/65">
                      {item.page_path}
                    </span>
                    <span className="text-xs text-espresso/55">
                      ·{" "}
                      {new Date(item.created_at).toLocaleString("en-IN", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </span>
                  </div>

                  <span
                    className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full ${
                      item.status === "done"
                        ? "bg-pine/15 text-pine"
                        : item.status === "in_progress"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-cranberry/12 text-cranberry"
                    }`}
                  >
                    {item.status.replace("_", " ")}
                  </span>
                </div>

                <p className="text-sm text-espresso whitespace-pre-wrap">
                  {item.message}
                </p>

                {item.screenshot_url && (
                  <img
                    src={item.screenshot_url}
                    alt="Attached screenshot"
                    className="max-h-56 rounded-xl border border-border-warm object-contain"
                  />
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {item.status !== "in_progress" && item.status !== "done" && (
                    <button
                      type="button"
                      onClick={() => handleStatus(item.id, "in_progress")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-100 text-amber-900 font-bold text-xs cursor-pointer"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>In Progress</span>
                    </button>
                  )}
                  {item.status !== "done" && (
                    <button
                      type="button"
                      onClick={() => handleStatus(item.id, "done")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-pine text-white font-bold text-xs cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Mark Done</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
