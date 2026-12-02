import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

export interface StallEvent {
  id: string;
  name: string;
  status: "active" | "ended";
  started_at: string;
  ended_at: string | null;
  started_by: string | null;
  ended_by: string | null;
  notes: string | null;
  created_at: string;
}

export interface EventSummary {
  revenue: number;
  invoiceCount: number;
  libRevenue: number;
  mrcRevenue: number;
}

export async function listEvents(): Promise<StallEvent[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("events")
    .select("*")
    .order("started_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as StallEvent[];
}

export async function getActiveEvent(): Promise<StallEvent | null> {
  if (!isSupabaseConfigured()) return null;
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("events")
    .select("*")
    .eq("status", "active")
    .maybeSingle();
  if (error) return null;
  return (data as StallEvent) ?? null;
}

export async function getEventSummary(eventId: string): Promise<EventSummary> {
  if (!isSupabaseConfigured()) {
    return { revenue: 0, invoiceCount: 0, libRevenue: 0, mrcRevenue: 0 };
  }
  const supabase = getSupabaseBrowserClient()!;
  const [{ data: invs }, { data: ledger }] = await Promise.all([
    supabase
      .from("invoices")
      .select("final_total")
      .eq("event_id", eventId)
      .eq("payment_status", "paid"),
    supabase
      .from("ledger_entries")
      .select("brand_id, net")
      .eq("event_id", eventId),
  ]);

  const paidInvs = invs ?? [];
  const revenue = paidInvs.reduce(
    (s, r) => s + Number(r.final_total || 0),
    0
  );

  let libRevenue = 0;
  let mrcRevenue = 0;
  for (const row of ledger ?? []) {
    if (row.brand_id === "marcelinos") mrcRevenue += Number(row.net || 0);
    else libRevenue += Number(row.net || 0);
  }

  return {
    revenue: Math.round(revenue * 100) / 100,
    invoiceCount: paidInvs.length,
    libRevenue: Math.round(libRevenue * 100) / 100,
    mrcRevenue: Math.round(mrcRevenue * 100) / 100,
  };
}

export async function startEvent(
  name: string,
  notes?: string
): Promise<StallEvent> {
  if (!isSupabaseConfigured()) {
    throw new Error("Events are not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("start_event", {
    p_name: name.trim(),
    p_notes: notes?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return data as StallEvent;
}

export async function endEvent(eventId: string): Promise<{
  event: StallEvent;
  revenue: number;
  invoice_count: number;
}> {
  if (!isSupabaseConfigured()) {
    throw new Error("Events are not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("end_event", {
    p_event_id: eventId,
  });
  if (error) throw new Error(error.message);
  return data as {
    event: StallEvent;
    revenue: number;
    invoice_count: number;
  };
}

export async function resumeEvent(eventId: string): Promise<StallEvent> {
  if (!isSupabaseConfigured()) {
    throw new Error("Events are not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("resume_event", {
    p_event_id: eventId,
  });
  if (error) throw new Error(error.message);
  return data as StallEvent;
}

export async function moveInvoiceToEvent(
  invoiceId: string,
  eventId: string | null
): Promise<void> {
  if (!isSupabaseConfigured()) {
    throw new Error("Events are not available in demo mode.");
  }
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("move_invoice_to_event", {
    p_invoice_id: invoiceId,
    p_event_id: eventId,
  });
  if (error) throw new Error(error.message);
}
