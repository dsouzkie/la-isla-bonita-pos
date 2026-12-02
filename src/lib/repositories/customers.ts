import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import type { Customer } from "@/types/database";

const DEMO_CUSTOMERS_KEY = "marcelinos_demo_customers_v1";

const SEED_DEMO_CUSTOMERS: Customer[] = [
  {
    id: "demo-cust-1",
    phone: "9876543210",
    name: "Anita Fernandes",
    email: "anita.fernandes@example.com",
    default_discount_type: "percent",
    default_discount_value: 5,
    marketing_opt_in: true,
    notes: "Regular Christmas plum cake customer",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
];

function readDemoCustomers(): Customer[] {
  if (typeof window === "undefined") return SEED_DEMO_CUSTOMERS;
  const raw = window.localStorage.getItem(DEMO_CUSTOMERS_KEY);
  if (!raw) {
    window.localStorage.setItem(
      DEMO_CUSTOMERS_KEY,
      JSON.stringify(SEED_DEMO_CUSTOMERS)
    );
    return SEED_DEMO_CUSTOMERS;
  }
  try {
    return JSON.parse(raw) as Customer[];
  } catch {
    return SEED_DEMO_CUSTOMERS;
  }
}

function writeDemoCustomers(customers: Customer[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(DEMO_CUSTOMERS_KEY, JSON.stringify(customers));
}

export function normalizePhone(phone: string): string {
  return phone.replace(/[^\d+]/g, "").trim();
}

export async function listCustomers(): Promise<Customer[]> {
  if (!isSupabaseConfigured()) {
    return readDemoCustomers();
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("customers")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Customer[];
}

export async function findCustomerByPhone(
  phone: string
): Promise<Customer | null> {
  const clean = normalizePhone(phone);
  if (clean.length < 7) return null;

  if (!isSupabaseConfigured()) {
    const all = readDemoCustomers();
    return all.find((c) => normalizePhone(c.phone) === clean) ?? null;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("customers")
    .select("*")
    .eq("phone", clean)
    .maybeSingle();

  if (error) return null;
  return (data as Customer) ?? null;
}

export async function upsertCustomer(input: {
  phone: string;
  name: string;
  email: string;
}): Promise<Customer | null> {
  const cleanPhone = normalizePhone(input.phone);
  if (!cleanPhone) return null;

  if (!isSupabaseConfigured()) {
    const all = readDemoCustomers();
    const existing = all.find((c) => normalizePhone(c.phone) === cleanPhone);
    const now = new Date().toISOString();

    if (existing) {
      const updated: Customer = {
        ...existing,
        name: input.name.trim() || existing.name,
        email: input.email.trim() || existing.email,
        updated_at: now,
      };
      writeDemoCustomers(
        all.map((c) => (c.id === existing.id ? updated : c))
      );
      return updated;
    }

    const created: Customer = {
      id: `cust-${crypto.randomUUID()}`,
      phone: cleanPhone,
      name: input.name.trim(),
      email: input.email.trim(),
      default_discount_type: "none",
      default_discount_value: 0,
      marketing_opt_in: false,
      notes: "",
      created_at: now,
      updated_at: now,
    };
    writeDemoCustomers([created, ...all]);
    return created;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("customers")
    .upsert(
      {
        phone: cleanPhone,
        name: input.name.trim(),
        email: input.email.trim(),
      },
      { onConflict: "phone" }
    )
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as Customer;
}
