import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { BrandId, UserRole } from "@/types/database";

const VALID_BRANDS: BrandId[] = ["la_isla_bonita", "marcelinos"];

function getEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { url, anonKey, serviceKey };
}

async function requireActiveAdmin(req: Request): Promise<
  | {
      ok: true;
      callerId: string;
      adminClient: SupabaseClient;
    }
  | { ok: false; status: number; error: string }
> {
  const { url, anonKey, serviceKey } = getEnv();
  if (!url || !anonKey) {
    return {
      ok: false,
      status: 503,
      error: "Supabase is not configured on this server.",
    };
  }
  if (!serviceKey) {
    return {
      ok: false,
      status: 503,
      error:
        "SUPABASE_SERVICE_ROLE_KEY is missing in server environment variables. Add it in .env.local / Netlify (secret) to manage users.",
    };
  }

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!token) {
    return { ok: false, status: 401, error: "Authentication required." };
  }

  const anonClient = createClient(url, anonKey);
  const { data: authData, error: authErr } = await anonClient.auth.getUser(token);
  if (authErr || !authData.user) {
    return { ok: false, status: 401, error: "Invalid or expired session." };
  }

  const adminClient = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: profile, error: profErr } = await adminClient
    .from("users")
    .select("id, role, is_active")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (profErr || !profile || profile.role !== "admin" || !profile.is_active) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden. Active Admin role required.",
    };
  }

  return { ok: true, callerId: authData.user.id, adminClient };
}

function sanitizeBrands(input: unknown): BrandId[] {
  if (!Array.isArray(input)) return ["la_isla_bonita"];
  const filtered = input.filter((b): b is BrandId =>
    VALID_BRANDS.includes(b as BrandId)
  );
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ["la_isla_bonita"];
}

export async function GET(req: Request) {
  const gate = await requireActiveAdmin(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const { adminClient } = gate;
  try {
    const [{ data: profiles, error: profErr }, { data: accessRows }, authList] =
      await Promise.all([
        adminClient
          .from("users")
          .select("id, full_name, email, role, is_active, created_at")
          .order("created_at", { ascending: true }),
        adminClient.from("user_brand_access").select("user_id, brand_id"),
        adminClient.auth.admin.listUsers({ page: 1, perPage: 200 }),
      ]);

    if (profErr) {
      return NextResponse.json({ error: profErr.message }, { status: 500 });
    }

    const brandMap = new Map<string, BrandId[]>();
    for (const row of accessRows ?? []) {
      const uid = row.user_id as string;
      const bid = row.brand_id as BrandId;
      const cur = brandMap.get(uid) ?? [];
      if (!cur.includes(bid)) cur.push(bid);
      brandMap.set(uid, cur);
    }

    const lastSignInMap = new Map<string, string | null>();
    for (const u of authList.data?.users ?? []) {
      lastSignInMap.set(u.id, u.last_sign_in_at ?? null);
    }

    const users = (profiles ?? []).map((p) => ({
      id: p.id as string,
      full_name: (p.full_name as string) || "",
      email: (p.email as string) || "",
      role: (p.role as UserRole) || "staff",
      is_active: Boolean(p.is_active),
      created_at: p.created_at as string,
      last_sign_in_at: lastSignInMap.get(p.id as string) ?? null,
      brands: brandMap.get(p.id as string) ?? [],
    }));

    return NextResponse.json({ users });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load users." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const gate = await requireActiveAdmin(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const { adminClient, callerId } = gate;
  try {
    const body = (await req.json()) as {
      email?: string;
      password?: string;
      invite?: boolean;
      full_name?: string;
      role?: UserRole;
      brands?: BrandId[];
    };

    const email = (body.email || "").trim().toLowerCase();
    const fullName = (body.full_name || "").trim();
    const role: UserRole = body.role === "admin" ? "admin" : "staff";
    const brands = sanitizeBrands(body.brands);
    const useInvite = Boolean(body.invite);
    const password = (body.password || "").trim();

    if (!email || !email.includes("@")) {
      return NextResponse.json(
        { error: "Valid email address is required." },
        { status: 400 }
      );
    }
    if (!fullName) {
      return NextResponse.json(
        { error: "Full name is required." },
        { status: 400 }
      );
    }
    if (!useInvite && password.length < 6) {
      return NextResponse.json(
        { error: "Password must be at least 6 characters (or choose Invite link)." },
        { status: 400 }
      );
    }

    let createdUserId: string;
    if (useInvite) {
      const { data, error } = await adminClient.auth.admin.inviteUserByEmail(
        email,
        {
          data: { full_name: fullName },
        }
      );
      if (error || !data.user) {
        return NextResponse.json(
          { error: error?.message || "Could not send invite." },
          { status: 400 }
        );
      }
      createdUserId = data.user.id;
    } else {
      const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
      if (error || !data.user) {
        return NextResponse.json(
          { error: error?.message || "Could not create user." },
          { status: 400 }
        );
      }
      createdUserId = data.user.id;
    }

    // Explicitly upsert public.users with chosen role and is_active = true
    const { error: upsertErr } = await adminClient.from("users").upsert(
      {
        id: createdUserId,
        email,
        full_name: fullName,
        role,
        is_active: true,
      },
      { onConflict: "id" }
    );
    if (upsertErr) {
      return NextResponse.json({ error: upsertErr.message }, { status: 500 });
    }

    // Set brand access
    await adminClient
      .from("user_brand_access")
      .delete()
      .eq("user_id", createdUserId);
    if (brands.length > 0) {
      await adminClient.from("user_brand_access").insert(
        brands.map((brand_id) => ({
          user_id: createdUserId,
          brand_id,
        }))
      );
    }

    // Audit log
    await adminClient.from("audit_log").insert({
      user_id: callerId,
      action: "admin_create_user",
      entity_type: "users",
      entity_id: createdUserId,
      new_data: { email, full_name: fullName, role, brands, invite: useInvite },
    });

    return NextResponse.json(
      {
        id: createdUserId,
        email,
        full_name: fullName,
        role,
        is_active: true,
        brands,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create user." },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request) {
  const gate = await requireActiveAdmin(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const { adminClient, callerId } = gate;
  try {
    const body = (await req.json()) as {
      user_id?: string;
      role?: UserRole;
      is_active?: boolean;
      full_name?: string;
      brands?: BrandId[];
      new_password?: string;
    };

    const targetId = (body.user_id || "").trim();
    if (!targetId) {
      return NextResponse.json(
        { error: "user_id is required." },
        { status: 400 }
      );
    }

    const { data: current, error: fetchErr } = await adminClient
      .from("users")
      .select("id, email, full_name, role, is_active")
      .eq("id", targetId)
      .maybeSingle();

    if (fetchErr || !current) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const nextRole: UserRole =
      body.role !== undefined
        ? body.role === "admin"
          ? "admin"
          : "staff"
        : (current.role as UserRole);
    const nextActive =
      body.is_active !== undefined ? Boolean(body.is_active) : Boolean(current.is_active);

    // Prevent demoting or deactivating the last active admin (especially self)
    if (
      current.role === "admin" &&
      current.is_active &&
      (nextRole !== "admin" || !nextActive)
    ) {
      const { count } = await adminClient
        .from("users")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin")
        .eq("is_active", true)
        .neq("id", targetId);

      if (!count || count < 1) {
        return NextResponse.json(
          { error: "Cannot demote or deactivate the last active admin." },
          { status: 400 }
        );
      }
    }

    const userPatch: Record<string, unknown> = {};
    if (body.role !== undefined) userPatch.role = nextRole;
    if (body.is_active !== undefined) userPatch.is_active = nextActive;
    if (body.full_name !== undefined && body.full_name.trim()) {
      userPatch.full_name = body.full_name.trim();
    }

    if (Object.keys(userPatch).length > 0) {
      const { error: updErr } = await adminClient
        .from("users")
        .update(userPatch)
        .eq("id", targetId);
      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 400 });
      }
    }

    if (body.brands !== undefined) {
      const brands = sanitizeBrands(body.brands);
      await adminClient
        .from("user_brand_access")
        .delete()
        .eq("user_id", targetId);
      await adminClient.from("user_brand_access").insert(
        brands.map((brand_id) => ({ user_id: targetId, brand_id }))
      );
    }

    if (body.new_password !== undefined && body.new_password.trim()) {
      const pw = body.new_password.trim();
      if (pw.length < 6) {
        return NextResponse.json(
          { error: "New password must be at least 6 characters." },
          { status: 400 }
        );
      }
      const { error: pwErr } = await adminClient.auth.admin.updateUserById(
        targetId,
        { password: pw }
      );
      if (pwErr) {
        return NextResponse.json({ error: pwErr.message }, { status: 400 });
      }
    }

    await adminClient.from("audit_log").insert({
      user_id: callerId,
      action: "admin_update_user",
      entity_type: "users",
      entity_id: targetId,
      old_data: { role: current.role, is_active: current.is_active },
      new_data: {
        ...userPatch,
        brands: body.brands,
        password_reset: Boolean(body.new_password),
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update user." },
      { status: 500 }
    );
  }
}
