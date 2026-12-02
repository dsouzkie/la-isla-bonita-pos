"use client";

import React, { useCallback, useEffect, useState } from "react";
import { WifiOff, RefreshCw, AlertTriangle, Trash2, ChevronDown, ChevronUp } from "lucide-react";
import {
  listQueuedOfflineSales,
  removeQueuedOfflineSale,
  type QueuedOfflineSale,
} from "@/lib/offline-queue";
import { syncQueuedOfflineSales } from "@/lib/repositories/sales";
import { useAuth } from "@/lib/auth/auth-context";
import { formatINR } from "@/lib/sku";

export function OfflineSyncManager() {
  const { isAdmin } = useAuth();
  const [online, setOnline] = useState(true);
  const [queuedItems, setQueuedItems] = useState<QueuedOfflineSale[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const refreshQueue = useCallback(async () => {
    const items = await listQueuedOfflineSales();
    setQueuedItems(items);
  }, []);

  const runSync = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    try {
      await syncQueuedOfflineSales();
      await refreshQueue();
    } finally {
      setSyncing(false);
    }
  }, [refreshQueue]);

  const handleDiscard = async (id: string) => {
    if (!isAdmin) return;
    if (!window.confirm("Discard this failed offline sale permanently?")) return;
    await removeQueuedOfflineSale(id);
    await refreshQueue();
  };

  useEffect(() => {
    setOnline(navigator.onLine);
    refreshQueue();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    const onOnline = () => {
      setOnline(true);
      runSync();
    };
    const onOffline = () => setOnline(false);
    const onQueueChange = () => refreshQueue();

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("marcelinos:offline-queue-changed", onQueueChange);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(
        "marcelinos:offline-queue-changed",
        onQueueChange
      );
    };
  }, [refreshQueue, runSync]);

  const pendingCount = queuedItems.length;
  const failedItems = queuedItems.filter((q) => Boolean(q.lastError));

  if (online && pendingCount === 0) return null;

  return (
    <div className="no-print bg-amber-600 text-white px-4 py-2 text-xs font-bold">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {failedItems.length > 0 ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <WifiOff className="w-4 h-4 shrink-0" />
          )}
          <span className="truncate">
            {!online
              ? `Offline Mode${pendingCount > 0 ? ` · ${pendingCount} sale(s) queued` : ""}`
              : failedItems.length > 0
                ? `${failedItems.length} offline sale(s) failed to sync`
                : `${pendingCount} offline sale(s) ready to sync`}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/20 text-white font-bold text-xs cursor-pointer"
            >
              <span>Details</span>
              {expanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          {online && pendingCount > 0 && (
            <button
              type="button"
              onClick={runSync}
              disabled={syncing}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white text-amber-900 font-bold text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              <span>{syncing ? "Syncing…" : "Retry Sync"}</span>
            </button>
          )}
        </div>
      </div>

      {/* B-05: Failed & pending offline sales details with Retry / Discard (Admin) */}
      {expanded && queuedItems.length > 0 && (
        <div className="mt-2 pt-2 border-t border-white/25 space-y-1.5">
          {queuedItems.map((q) => (
            <div
              key={q.id}
              className="flex items-center justify-between gap-2 bg-black/15 rounded-lg px-2.5 py-1.5"
            >
              <div className="min-w-0">
                <div className="font-mono text-[11px]">
                  OFFLINE-{q.id.slice(-4).toUpperCase()} ·{" "}
                  {q.payload.expected_total !== undefined
                    ? formatINR(q.payload.expected_total)
                    : `${q.payload.items.length} item(s)`}{" "}
                  · {q.payload.payment_mode}
                </div>
                {q.lastError && (
                  <div className="text-[11px] text-amber-100 truncate">
                    Error: {q.lastError}
                  </div>
                )}
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => handleDiscard(q.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-cranberry text-white text-[11px] shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Discard</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
