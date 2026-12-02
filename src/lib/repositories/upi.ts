import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { isValidVpa } from "@/lib/totals";
import type { UpiAccount } from "@/types/database";

const DEMO_UPI_KEY = "marcelinos_demo_upi_accounts_v1";

function readDemoUpi(): UpiAccount[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(DEMO_UPI_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as UpiAccount[];
  } catch {
    return [];
  }
}

function writeDemoUpi(accounts: UpiAccount[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(DEMO_UPI_KEY, JSON.stringify(accounts));
}

export async function listUpiAccounts(): Promise<UpiAccount[]> {
  if (!isSupabaseConfigured()) {
    return readDemoUpi();
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("upi_accounts")
    .select("*")
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as UpiAccount[];
}

export async function getActiveUpiAccount(): Promise<UpiAccount | null> {
  if (!isSupabaseConfigured()) {
    return readDemoUpi().find((a) => a.is_active) ?? null;
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("upi_accounts")
    .select("*")
    .eq("is_active", true)
    .maybeSingle();
  if (error) return null;
  return (data as UpiAccount) ?? null;
}

export async function createUpiAccount(input: {
  label: string;
  vpa: string;
  payee_name: string;
  makeActive?: boolean;
}): Promise<UpiAccount> {
  const label = input.label.trim();
  const vpa = input.vpa.trim();
  const payeeName = input.payee_name.trim() || "La Isla Bonita";

  if (!label) throw new Error("Account label is required (e.g. Primary - HDFC).");
  if (!isValidVpa(vpa)) {
    throw new Error("Invalid UPI ID format (expected e.g. name@okicici).");
  }

  if (!isSupabaseConfigured()) {
    const existing = readDemoUpi();
    const shouldActivate = input.makeActive || existing.length === 0;
    const created: UpiAccount = {
      id: `upi-${crypto.randomUUID()}`,
      label,
      vpa,
      payee_name: payeeName,
      is_active: shouldActivate,
      created_at: new Date().toISOString(),
    };
    const next = shouldActivate
      ? [...existing.map((a) => ({ ...a, is_active: false })), created]
      : [...existing, created];
    writeDemoUpi(next);
    return created;
  }

  const supabase = getSupabaseBrowserClient()!;
  const existing = await listUpiAccounts();
  const { data, error } = await supabase
    .from("upi_accounts")
    .insert({
      label,
      vpa,
      payee_name: payeeName,
      is_active: false,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  const created = data as UpiAccount;

  if (input.makeActive || existing.length === 0) {
    await setActiveUpiAccount(created.id);
    return { ...created, is_active: true };
  }
  return created;
}

export async function updateUpiAccount(
  id: string,
  patch: { label: string; vpa: string; payee_name: string }
): Promise<void> {
  if (!patch.label.trim()) throw new Error("Label is required.");
  if (!isValidVpa(patch.vpa)) {
    throw new Error("Invalid UPI ID format.");
  }

  if (!isSupabaseConfigured()) {
    const existing = readDemoUpi();
    writeDemoUpi(
      existing.map((a) =>
        a.id === id
          ? {
              ...a,
              label: patch.label.trim(),
              vpa: patch.vpa.trim(),
              payee_name: patch.payee_name.trim() || a.payee_name,
            }
          : a
      )
    );
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase
    .from("upi_accounts")
    .update({
      label: patch.label.trim(),
      vpa: patch.vpa.trim(),
      payee_name: patch.payee_name.trim(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

export async function deleteUpiAccount(id: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    writeDemoUpi(readDemoUpi().filter((a) => a.id !== id));
    return;
  }
  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.from("upi_accounts").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export async function setActiveUpiAccount(id: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    const existing = readDemoUpi();
    writeDemoUpi(
      existing.map((a) => ({ ...a, is_active: a.id === id }))
    );
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("set_active_upi", {
    p_upi_account_id: id,
  });
  if (error) throw new Error(error.message);
}
