"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Users,
  UserPlus,
  ShieldCheck,
  User as UserIcon,
  KeyRound,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Settings,
  CalendarRange,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/lib/auth/auth-context";
import { getSupabaseAccessToken } from "@/lib/supabase/client";
import type { BrandId, UserRole } from "@/types/database";

interface ManagedUser {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
  last_sign_in_at: string | null;
  brands: BrandId[];
}

export default function AdminUsersPage() {
  const { user: currentUser, isAdmin, isDemoMode } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add user form
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [useInvite, setUseInvite] = useState(false);
  const [role, setRole] = useState<UserRole>("staff");
  const [brands, setBrands] = useState<BrandId[]>(["la_isla_bonita"]);
  const [creating, setCreating] = useState(false);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  const authFetch = useCallback(async (init?: RequestInit) => {
    const token = await getSupabaseAccessToken();
    return fetch("/api/admin/users", {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers || {}),
      },
    });
  }, []);

  const loadUsers = useCallback(async () => {
    if (!isAdmin || isDemoMode) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch({ method: "GET" });
      const data = (await res.json()) as {
        users?: ManagedUser[];
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || "Failed to load users.");
      } else {
        setUsers(data.users ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setLoading(false);
    }
  }, [authFetch, isAdmin, isDemoMode]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const toggleNewBrand = (b: BrandId) => {
    setBrands((prev) => {
      if (prev.includes(b)) {
        return prev.length > 1 ? prev.filter((x) => x !== b) : prev;
      }
      return [...prev, b];
    });
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      const res = await authFetch({
        method: "POST",
        body: JSON.stringify({
          full_name: fullName.trim(),
          email: email.trim(),
          password: useInvite ? undefined : password,
          invite: useInvite,
          role,
          brands,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Could not create user.");
      } else {
        setNotice(
          useInvite
            ? `Invite sent to ${email.trim()}.`
            : `Created ${role} account for ${fullName.trim()}.`
        );
        setFullName("");
        setEmail("");
        setPassword("");
        setRole("staff");
        setBrands(["la_isla_bonita"]);
        await loadUsers();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setCreating(false);
    }
  };

  const handlePatchUser = async (
    userId: string,
    patch: {
      role?: UserRole;
      is_active?: boolean;
      brands?: BrandId[];
      new_password?: string;
    },
    successMsg: string
  ) => {
    setSavingId(userId);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch({
        method: "PATCH",
        body: JSON.stringify({ user_id: userId, ...patch }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Update failed.");
      } else {
        setNotice(successMsg);
        await loadUsers();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setSavingId(null);
    }
  };

  const toggleExistingBrand = (u: ManagedUser, b: BrandId) => {
    const next = u.brands.includes(b)
      ? u.brands.filter((x) => x !== b)
      : [...u.brands, b];
    if (next.length === 0) return;
    handlePatchUser(u.id, { brands: next }, `Updated brand access for ${u.full_name}.`);
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || resetPasswordInput.trim().length < 6) return;
    await handlePatchUser(
      resetTarget.id,
      { new_password: resetPasswordInput.trim() },
      `Password updated for ${resetTarget.full_name}.`
    );
    setResetTarget(null);
    setResetPasswordInput("");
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
            Only administrators can manage team member accounts and roles.
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto px-3 sm:px-4 py-5 space-y-5">
        {/* Settings Tab Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-mahogany">
              User Management
            </h1>
            <p className="text-sm text-espresso/75 mt-0.5">
              Create team member &amp; admin logins, manage roles, brand access, and
              passwords
            </p>
          </div>
          <div className="inline-flex rounded-xl bg-white border border-border-warm p-1 shadow-xs">
            <Link
              href="/settings"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment"
            >
              <Settings className="w-4 h-4" />
              <span>General</span>
            </Link>
            <Link
              href="/settings/users"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold bg-mahogany text-parchment shadow-xs"
            >
              <Users className="w-4 h-4" />
              <span>Users</span>
            </Link>
            <Link
              href="/settings/events"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg text-xs font-bold text-espresso/75 hover:bg-parchment"
            >
              <CalendarRange className="w-4 h-4" />
              <span>Events</span>
            </Link>
          </div>
        </div>

        {isDemoMode && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-sm">
            User management is not available in local demo mode. Connect
            Supabase and set <code>SUPABASE_SERVICE_ROLE_KEY</code> to manage
            real accounts.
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

        {/* Add User Form */}
        {!isDemoMode && (
          <form
            onSubmit={handleCreateUser}
            className="bg-white rounded-2xl border border-border-warm p-4 sm:p-5 space-y-4 shadow-xs"
          >
            <div className="flex items-center gap-2 text-mahogany font-bold">
              <UserPlus className="w-5 h-5 text-cranberry" />
              <span>Add New User</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Rohan Fernandes"
                  className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Email *
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="member@example.com"
                  className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-bold text-mahogany mb-1">
                  Role
                </label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base font-semibold"
                >
                  <option value="staff">Team Member (POS &amp; read-only stock)</option>
                  <option value="admin">Admin (full access)</option>
                </select>
              </div>

              <div className="min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-mahogany">
                    {useInvite ? "Invite Link" : "Initial Password *"}
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-espresso/75 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useInvite}
                      onChange={(e) => setUseInvite(e.target.checked)}
                      className="w-4 h-4 accent-mahogany"
                    />
                    <span>Send invite email instead</span>
                  </label>
                </div>
                {useInvite ? (
                  <div className="px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/40 border border-dashed border-border-warm text-xs text-espresso/70 flex items-center">
                    User will receive a Supabase invite email to set their
                    password.
                  </div>
                ) : (
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min 6 characters"
                    className="w-full min-w-0 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment/60 border border-border-warm text-base"
                  />
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-bold text-mahogany">
                  Brand Access:
                </span>
                {(
                  [
                    { id: "la_isla_bonita", label: "La Isla Bonita" },
                    { id: "marcelinos", label: "Marcelino's" },
                  ] as const
                ).map((b) => (
                  <label
                    key={b.id}
                    className="inline-flex items-center gap-2 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-espresso cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={brands.includes(b.id)}
                      onChange={() => toggleNewBrand(b.id)}
                      className="w-4 h-4 accent-pine"
                    />
                    <span>{b.label}</span>
                  </label>
                ))}
              </div>

              <button
                type="submit"
                disabled={creating}
                className="w-full sm:w-auto px-5 py-2.5 min-h-[44px] rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-sm disabled:opacity-50 cursor-pointer"
              >
                {creating ? "Creating…" : "Create User"}
              </button>
            </div>
          </form>
        )}

        {/* Users List — Desktop Table + Mobile Cards */}
        {!isDemoMode && (
          <div className="bg-white rounded-2xl border border-border-warm shadow-xs overflow-hidden">
            <div className="px-4 py-3.5 border-b border-parchment-deep flex items-center justify-between">
              <h2 className="font-serif text-lg font-bold text-mahogany">
                All Users ({users.length})
              </h2>
            </div>

            {loading ? (
              <div className="p-8 text-center text-sm text-espresso/60">
                Loading users…
              </div>
            ) : users.length === 0 ? (
              <div className="p-8 text-center text-sm text-espresso/60">
                No users found.
              </div>
            ) : (
              <>
                {/* Desktop Table (>= 768px) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-parchment/70 text-left text-xs uppercase text-mahogany">
                      <tr>
                        <th className="px-4 py-3">User</th>
                        <th className="px-4 py-3">Role</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Brands</th>
                        <th className="px-4 py-3">Last Login</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-parchment-deep">
                      {users.map((u) => {
                        const isSelf = u.id === currentUser?.id;
                        const busy = savingId === u.id;
                        return (
                          <tr key={u.id} className="hover:bg-parchment/30">
                            <td className="px-4 py-3">
                              <div className="font-bold text-espresso flex items-center gap-1.5">
                                <span>{u.full_name || "Unnamed"}</span>
                                {isSelf && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gold/30 text-mahogany font-bold">
                                    You
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-espresso/65">
                                {u.email}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <select
                                disabled={busy}
                                value={u.role}
                                onChange={(e) =>
                                  handlePatchUser(
                                    u.id,
                                    { role: e.target.value as UserRole },
                                    `Role updated for ${u.full_name}.`
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-parchment border border-border-warm text-xs font-bold text-mahogany"
                              >
                                <option value="staff">Team Member</option>
                                <option value="admin">Admin</option>
                              </select>
                            </td>
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handlePatchUser(
                                    u.id,
                                    { is_active: !u.is_active },
                                    `${u.full_name} is now ${!u.is_active ? "active" : "inactive"}.`
                                  )
                                }
                                className={`px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer ${
                                  u.is_active
                                    ? "bg-pine/15 text-pine"
                                    : "bg-cranberry/15 text-cranberry"
                                }`}
                              >
                                {u.is_active ? "Active" : "Inactive"}
                              </button>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap gap-2">
                                {(
                                  [
                                    { id: "la_isla_bonita", label: "LIB" },
                                    { id: "marcelinos", label: "MRC" },
                                  ] as const
                                ).map((b) => (
                                  <label
                                    key={b.id}
                                    className="inline-flex items-center gap-1 text-xs font-semibold cursor-pointer"
                                  >
                                    <input
                                      type="checkbox"
                                      disabled={busy}
                                      checked={u.brands.includes(b.id)}
                                      onChange={() => toggleExistingBrand(u, b.id)}
                                      className="w-3.5 h-3.5 accent-pine"
                                    />
                                    <span>{b.label}</span>
                                  </label>
                                ))}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-xs text-espresso/70">
                              {u.last_sign_in_at
                                ? new Date(u.last_sign_in_at).toLocaleString(
                                    "en-IN",
                                    {
                                      dateStyle: "short",
                                      timeStyle: "short",
                                      timeZone: "Asia/Kolkata",
                                    }
                                  )
                                : "Never"}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setResetTarget(u);
                                  setResetPasswordInput("");
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-parchment hover:bg-parchment-deep border border-border-warm text-xs font-bold text-mahogany cursor-pointer"
                              >
                                <KeyRound className="w-3.5 h-3.5" />
                                <span>Reset PW</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards (< 768px, 360px safe) */}
                <div className="md:hidden divide-y divide-parchment-deep">
                  {users.map((u) => {
                    const isSelf = u.id === currentUser?.id;
                    const busy = savingId === u.id;
                    return (
                      <div key={u.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-espresso flex items-center gap-1.5 flex-wrap">
                              <span className="truncate">
                                {u.full_name || "Unnamed"}
                              </span>
                              {isSelf && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gold/30 text-mahogany font-bold">
                                  You
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-espresso/65 break-all">
                              {u.email}
                            </p>
                            <p className="text-[11px] text-espresso/55 mt-0.5">
                              Last login:{" "}
                              {u.last_sign_in_at
                                ? new Date(u.last_sign_in_at).toLocaleString(
                                    "en-IN",
                                    {
                                      dateStyle: "short",
                                      timeStyle: "short",
                                      timeZone: "Asia/Kolkata",
                                    }
                                  )
                                : "Never"}
                            </p>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
                              u.role === "admin"
                                ? "bg-mahogany text-parchment"
                                : "bg-parchment text-espresso border border-border-warm"
                            }`}
                          >
                            {u.role === "admin" ? (
                              <ShieldCheck className="w-3 h-3" />
                            ) : (
                              <UserIcon className="w-3 h-3" />
                            )}
                            {u.role === "admin" ? "Admin" : "Team Member"}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <select
                            disabled={busy}
                            value={u.role}
                            onChange={(e) =>
                              handlePatchUser(
                                u.id,
                                { role: e.target.value as UserRole },
                                `Role updated for ${u.full_name}.`
                              )
                            }
                            className="w-full min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany"
                          >
                            <option value="staff">Role: Team Member</option>
                            <option value="admin">Role: Admin</option>
                          </select>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handlePatchUser(
                                u.id,
                                { is_active: !u.is_active },
                                `${u.full_name} is now ${!u.is_active ? "active" : "inactive"}.`
                              )
                            }
                            className={`w-full px-3 py-2 min-h-[44px] rounded-xl text-xs font-bold cursor-pointer ${
                              u.is_active
                                ? "bg-pine/15 text-pine border border-pine/25"
                                : "bg-cranberry/15 text-cranberry border border-cranberry/25"
                            }`}
                          >
                            {u.is_active ? "Active (Tap to pause)" : "Inactive (Tap to activate)"}
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-2">
                            {(
                              [
                                { id: "la_isla_bonita", label: "La Isla Bonita" },
                                { id: "marcelinos", label: "Marcelino's" },
                              ] as const
                            ).map((b) => (
                              <label
                                key={b.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-semibold cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={u.brands.includes(b.id)}
                                  onChange={() => toggleExistingBrand(u, b.id)}
                                  className="w-4 h-4 accent-pine"
                                />
                                <span>{b.label}</span>
                              </label>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setResetTarget(u);
                              setResetPasswordInput("");
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Reset Password</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleResetPasswordSubmit}
            className="bg-white w-full max-w-sm rounded-3xl shadow-2xl border border-border-warm p-5 space-y-4"
          >
            <div>
              <h3 className="font-serif text-lg font-bold text-mahogany">
                Reset Password
              </h3>
              <p className="text-xs text-espresso/70 mt-0.5">
                Set a new password for <strong>{resetTarget.full_name}</strong>{" "}
                ({resetTarget.email})
              </p>
            </div>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={resetPasswordInput}
              onChange={(e) => setResetPasswordInput(e.target.value)}
              placeholder="New password (min 6 chars)"
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-base"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-parchment border border-border-warm text-xs font-bold text-espresso cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetPasswordInput.trim().length < 6}
                className="flex-1 py-2.5 min-h-[44px] rounded-xl bg-cranberry text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                Update Password
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
