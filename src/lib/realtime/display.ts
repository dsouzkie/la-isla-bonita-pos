import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { PaymentMode } from "@/types/database";

export interface DisplayOrderItem {
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface DisplayStatePayload {
  status: "idle" | "order_confirmed" | "payment_done";
  customerFirstName?: string;
  items?: DisplayOrderItem[];
  subtotal?: number;
  discountTotal?: number;
  totalAmount?: number;
  upiAmount?: number;
  cashAmount?: number;
  paymentMode?: PaymentMode;
  paymentRef?: string;
  qrImageUrl?: string | null;
  invoiceNumber?: string;
  mergedHeader?: string;
  mergedBreakdown?: string;
  updatedAt: string;
}

export interface DisplaySession {
  id: string;
  code: string;
  label: string;
  expires_at?: string;
}

const HOST_SESSION_KEY = "lib_display_host_session_v1";
const PAIRED_SESSION_KEY = "lib_display_paired_session_v1";

function cleanupLegacyLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(HOST_SESSION_KEY);
    window.localStorage.removeItem(PAIRED_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

function isExpired(expiresAt?: string): boolean {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

function generateSixDigitCode(): string {
  const n = Math.floor(100000 + Math.random() * 900000);
  return String(n);
}

export function extractFirstName(fullName?: string | null): string {
  if (!fullName) return "";
  const cleaned = fullName.trim();
  if (!cleaned || cleaned.toLowerCase() === "walk-in customer") return "";
  return cleaned.split(/\s+/)[0] || "";
}

export function getPairedDisplay(): DisplaySession | null {
  if (typeof window === "undefined") return null;
  cleanupLegacyLocalStorage();
  const raw = window.sessionStorage.getItem(PAIRED_SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DisplaySession;
    if (parsed?.id && parsed?.code && !isExpired(parsed.expires_at)) {
      return parsed;
    }
    window.sessionStorage.removeItem(PAIRED_SESSION_KEY);
    return null;
  } catch {
    return null;
  }
}

export function setPairedDisplay(session: DisplaySession | null): void {
  if (typeof window === "undefined") return;
  cleanupLegacyLocalStorage();
  if (!session) {
    window.sessionStorage.removeItem(PAIRED_SESSION_KEY);
  } else {
    window.sessionStorage.setItem(PAIRED_SESSION_KEY, JSON.stringify(session));
  }
}

export function clearHostDisplaySession(): void {
  if (typeof window === "undefined") return;
  cleanupLegacyLocalStorage();
  window.sessionStorage.removeItem(HOST_SESSION_KEY);
}

export async function updateDisplaySessionLabel(
  session: DisplaySession,
  rawLabel: string
): Promise<DisplaySession> {
  const label = rawLabel.trim() || "Counter 1";
  const updated: DisplaySession = { ...session, label };
  if (typeof window !== "undefined") {
    window.sessionStorage.setItem(HOST_SESSION_KEY, JSON.stringify(updated));
  }
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseBrowserClient()!;
    await supabase
      .from("display_sessions")
      .update({ label, last_seen_at: new Date().toISOString() })
      .eq("id", session.id);
  }
  return updated;
}

export async function createOrReuseDisplaySession(
  forceNew = false,
  preferredLabel = "Counter 1"
): Promise<DisplaySession> {
  cleanupLegacyLocalStorage();
  if (typeof window !== "undefined" && !forceNew) {
    const raw = window.sessionStorage.getItem(HOST_SESSION_KEY);
    if (raw) {
      try {
        const cached = JSON.parse(raw) as DisplaySession;
        if (cached?.id && cached?.code && !isExpired(cached.expires_at)) {
          if (!isSupabaseConfigured()) return cached;
          const supabase = getSupabaseBrowserClient()!;
          const { data } = await supabase
            .from("display_sessions")
            .select("id, code, label, expires_at")
            .eq("id", cached.id)
            .maybeSingle();
          if (data && !isExpired((data as DisplaySession).expires_at)) {
            const nextExpiry = new Date(
              Date.now() + 24 * 60 * 60 * 1000
            ).toISOString();
            await supabase
              .from("display_sessions")
              .update({
                last_seen_at: new Date().toISOString(),
                expires_at: nextExpiry,
              })
              .eq("id", cached.id);
            const refreshed: DisplaySession = {
              ...(data as DisplaySession),
              expires_at: nextExpiry,
            };
            window.sessionStorage.setItem(
              HOST_SESSION_KEY,
              JSON.stringify(refreshed)
            );
            return refreshed;
          }
        }
      } catch {
        // fall through to create fresh
      }
    }
  }

  const code = generateSixDigitCode();

  if (!isSupabaseConfigured()) {
    const demoSession: DisplaySession = {
      id: `demo-disp-${code}`,
      code,
      label: preferredLabel,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(HOST_SESSION_KEY, JSON.stringify(demoSession));
    }
    return demoSession;
  }

  const supabase = getSupabaseBrowserClient()!;
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data, error } = await supabase
    .from("display_sessions")
    .insert({
      code,
      label: preferredLabel,
      created_by: user?.id ?? null,
    })
    .select("id, code, label, expires_at")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  const session = data as DisplaySession;

  await supabase.from("display_state").upsert({
    session_id: session.id,
    status: "idle",
    payload: { status: "idle", updatedAt: new Date().toISOString() },
    updated_at: new Date().toISOString(),
  });

  if (typeof window !== "undefined") {
    window.sessionStorage.setItem(HOST_SESSION_KEY, JSON.stringify(session));
  }

  return session;
}

export async function pairWithDisplayCode(
  rawCode: string
): Promise<DisplaySession> {
  const code = rawCode.replace(/\D/g, "").slice(0, 6);
  if (code.length !== 6) {
    throw new Error("Enter the 6-digit code shown on the counter screen.");
  }

  if (!isSupabaseConfigured()) {
    const demoSession: DisplaySession = {
      id: `demo-disp-${code}`,
      code,
      label: "Counter 1",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
    setPairedDisplay(demoSession);
    return demoSession;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("display_sessions")
    .select("id, code, label, expires_at")
    .eq("code", code)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) {
    throw new Error(
      `No active display found for code ${code}. Open /display on the counter screen first.`
    );
  }
  if (isExpired((data as DisplaySession).expires_at)) {
    throw new Error(
      `Display code ${code} has expired. Refresh /display for a new code.`
    );
  }

  const session = data as DisplaySession;
  setPairedDisplay(session);
  return session;
}

export async function fetchDisplayState(
  sessionId: string
): Promise<DisplayStatePayload | null> {
  if (!isSupabaseConfigured()) return null;
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("display_state")
    .select("status, payload, updated_at")
    .eq("session_id", sessionId)
    .maybeSingle();

  if (error || !data) return null;
  const payload = (data.payload ?? {}) as Partial<DisplayStatePayload>;
  return {
    ...payload,
    status: (data.status as DisplayStatePayload["status"]) || "idle",
    updatedAt: payload.updatedAt || data.updated_at || new Date().toISOString(),
  };
}

export async function pushDisplayState(
  session: DisplaySession,
  state: DisplayStatePayload
): Promise<void> {
  const stamped: DisplayStatePayload = {
    ...state,
    updatedAt: new Date().toISOString(),
  };

  // Demo mode local tab sync
  if (!isSupabaseConfigured()) {
    if (typeof window !== "undefined" && "BroadcastChannel" in window) {
      const bc = new BroadcastChannel(`lib_display_${session.code}`);
      bc.postMessage(stamped);
      bc.close();
    }
    return;
  }

  const supabase = getSupabaseBrowserClient()!;

  // 1. Persist to display_state (guarantees delivery + 2s fallback poll)
  await supabase.from("display_state").upsert({
    session_id: session.id,
    status: stamped.status,
    payload: stamped,
    updated_at: stamped.updatedAt,
  });

  // 2. Instant Realtime Broadcast for sub-100ms UI update
  try {
    const channel = supabase.channel(`display:${session.code}`);
    await channel.send({
      type: "broadcast",
      event: "display_state",
      payload: stamped,
    });
    supabase.removeChannel(channel);
  } catch {
    // DB upsert above already guarantees delivery
  }
}
