import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { StallSettings } from "@/types/database";

const DEMO_SETTINGS_KEY = "marcelinos_demo_settings_v1";
const DEMO_PIN_KEY = "marcelinos_demo_pin_v1";

export const DEFAULT_SETTINGS: StallSettings = {
  id: 1,
  stall_name: "La Isla Bonita",
  tagline: "Cakes & Gifts",
  stall_address: "Christmas Bazaar Stall",
  stall_phone: "",
  stall_email: "",
  owner_email: "",
  invoice_prefix: "LIB",
  invoice_footer: "Merry Christmas! Thank you for visiting La Isla Bonita.",
  gstin: "",
  enable_tax: false,
  default_tax_rate: 0,
  upi_vpa: "", // B-06: NEVER default to a fake VPA
  upi_payee_name: "La Isla Bonita",
  default_low_stock_threshold: 5,
  staff_max_discount_percent: 10,
  discount_stacking: "best_of",
  default_label_layout: "a4_24",
};

export async function getSettings(): Promise<StallSettings> {
  if (!isSupabaseConfigured()) {
    if (typeof window === "undefined") return DEFAULT_SETTINGS;
    const raw = window.localStorage.getItem(DEMO_SETTINGS_KEY);
    if (!raw) {
      window.localStorage.setItem(
        DEMO_SETTINGS_KEY,
        JSON.stringify(DEFAULT_SETTINGS)
      );
      return DEFAULT_SETTINGS;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StallSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        enable_tax: false,
        default_tax_rate: 0,
        gstin: "",
      };
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("settings")
    .select(
      "id, stall_name, tagline, stall_address, stall_phone, stall_email, owner_email, invoice_prefix, invoice_footer, upi_vpa, upi_payee_name, default_low_stock_threshold, staff_max_discount_percent, discount_stacking, default_label_layout"
    )
    .eq("id", 1)
    .maybeSingle();

  if (error || !data) {
    throw new Error(error?.message || "Could not load stall settings.");
  }

  return {
    ...DEFAULT_SETTINGS,
    ...(data as Partial<StallSettings>),
    enable_tax: false,
    default_tax_rate: 0,
    gstin: "",
  };
}

/** B-26: Patch only changed fields so concurrent admin tabs don't overwrite each other */
export async function updateSettings(
  patch: Partial<StallSettings>
): Promise<StallSettings> {
  const safePatch: Record<string, unknown> = { ...patch };
  delete safePatch.id;
  delete safePatch.admin_pin_hash;
  // Rule 11: Tax is permanently disabled
  safePatch.enable_tax = false;
  safePatch.default_tax_rate = 0;
  safePatch.gstin = "";

  if (!isSupabaseConfigured()) {
    const current = await getSettings();
    const merged: StallSettings = {
      ...current,
      ...(safePatch as Partial<StallSettings>),
      id: 1,
      enable_tax: false,
      default_tax_rate: 0,
      gstin: "",
    };
    if (typeof window !== "undefined") {
      window.localStorage.setItem(DEMO_SETTINGS_KEY, JSON.stringify(merged));
    }
    return merged;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase
    .from("settings")
    .update(safePatch)
    .eq("id", 1);

  if (error) throw new Error(error.message);
  return getSettings();
}

/** B-10: Write-only Admin PIN update via bcrypt RPC */
export async function setAdminPin(newPin: string): Promise<void> {
  const clean = newPin.trim();
  if (clean.length < 4 || clean.length > 12) {
    throw new Error("PIN must be between 4 and 12 characters.");
  }

  if (!isSupabaseConfigured()) {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(DEMO_PIN_KEY, clean);
    }
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase.rpc("set_admin_pin", { p_new_pin: clean });
  if (error) throw new Error(error.message);
}

/** B-10: Verify Admin PIN server-side and obtain a single-use approval token */
export async function approveWithPin(
  pin: string,
  maxPercent = 100,
  purpose: "discount" | "void" = "discount"
): Promise<{ approval_id: string; approved_by: string | null; max_percent: number }> {
  if (!isSupabaseConfigured()) {
    const expected =
      (typeof window !== "undefined"
        ? window.localStorage.getItem(DEMO_PIN_KEY)
        : null) || "1234";
    if (pin.trim() !== expected) {
      throw new Error("Incorrect Admin PIN.");
    }
    return {
      approval_id: `demo-appr-${crypto.randomUUID()}`,
      approved_by: "demo-admin",
      max_percent: maxPercent,
    };
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase.rpc("approve_with_pin", {
    p_pin: pin.trim(),
    p_max_percent: maxPercent,
    p_purpose: purpose,
  });

  if (error) throw new Error(error.message.replace(/^INVALID_PIN:\s*/i, ""));
  return data as {
    approval_id: string;
    approved_by: string | null;
    max_percent: number;
  };
}
