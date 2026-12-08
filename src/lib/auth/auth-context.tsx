"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import {
  getSupabaseBrowserClient,
  isDemoModeAllowed,
  isMissingProductionConfig,
} from "@/lib/supabase/client";
import type { BrandId, UserProfile, UserRole } from "@/types/database";

const DEMO_USER_KEY = "marcelinos_demo_user_v1";

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  isDemoMode: boolean;
  isAdmin: boolean;
  canViewStats: boolean;
  accessibleBrands: BrandId[];
  hasBrand: (brand: BrandId) => boolean;
  isDualBrandOwner: boolean;
  inactiveError: string | null;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signInDemo: (role: UserRole) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [accessibleBrands, setAccessibleBrands] = useState<BrandId[]>([]);
  const [loading, setLoading] = useState(true);
  const [inactiveError, setInactiveError] = useState<string | null>(null);

  const missingProdConfig = isMissingProductionConfig();
  const isDemoMode = isDemoModeAllowed();

  useEffect(() => {
    if (missingProdConfig) {
      setLoading(false);
      return;
    }

    if (isDemoMode) {
      const saved = window.localStorage.getItem(DEMO_USER_KEY);
      if (saved) {
        try {
          const parsed = JSON.parse(saved) as UserProfile;
          setUser(parsed);
          setAccessibleBrands(
            parsed.role === "admin"
              ? ["la_isla_bonita", "marcelinos"]
              : ["la_isla_bonita"]
          );
        } catch {
          setUser(null);
          setAccessibleBrands([]);
        }
      }
      setLoading(false);
      return;
    }

    const supabase = getSupabaseBrowserClient()!;
    let active = true;

    async function loadSession() {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!active) return;

      if (!session?.user) {
        setUser(null);
        setInactiveError(null);
        setLoading(false);
        return;
      }

      // B-20: NEVER read role from user_metadata; always read from public.users
      const { data: profile, error } = await supabase
        .from("users")
        .select("*")
        .eq("id", session.user.id)
        .maybeSingle();

      if (!active) return;

      if (error || !profile) {
        setUser(null);
        setInactiveError(
          "Your user profile is not set up yet. Ask an admin to activate your account."
        );
        setLoading(false);
        return;
      }

      const typed = profile as UserProfile;
      if (!typed.is_active) {
        setUser(null);
        setInactiveError(
          "Your account is pending admin activation. Please ask an admin to activate it."
        );
        await supabase.auth.signOut();
        setLoading(false);
        return;
      }

      setInactiveError(null);
      setUser(typed);

      // Phase 2: Load brand visibility from user_brand_access
      const { data: brandRows } = await supabase
        .from("user_brand_access")
        .select("brand_id")
        .eq("user_id", typed.id);

      if (!active) return;
      const brands = ((brandRows ?? []) as { brand_id: BrandId }[]).map(
        (r) => r.brand_id
      );
      setAccessibleBrands(brands.length > 0 ? brands : ["la_isla_bonita"]);
      setLoading(false);
    }

    loadSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(() => {
      loadSession();
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [isDemoMode, missingProdConfig]);

  const signInWithPassword = async (email: string, password: string) => {
    setInactiveError(null);
    if (isDemoMode) {
      const role: UserRole = email.toLowerCase().includes("staff")
        ? "staff"
        : "admin";
      signInDemo(role);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      throw new Error("Supabase is not configured.");
    }
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) throw new Error(error.message);
  };

  const signInDemo = (role: UserRole) => {
    if (!isDemoMode) return;
    const demoUser: UserProfile =
      role === "admin"
        ? {
            id: "demo-admin",
            email: "owner@marcelinos.shop",
            full_name: "Admin (Demo)",
            role: "admin",
            is_active: true,
          }
        : {
            id: "demo-staff",
            email: "stall-staff@marcelinos.shop",
            full_name: "Staff (Demo)",
            role: "staff",
            is_active: true,
          };
    window.localStorage.setItem(DEMO_USER_KEY, JSON.stringify(demoUser));
    setUser(demoUser);
    setAccessibleBrands(
      role === "admin" ? ["la_isla_bonita", "marcelinos"] : ["la_isla_bonita"]
    );
  };

  const signOut = async () => {
    if (isDemoMode) {
      window.localStorage.removeItem(DEMO_USER_KEY);
      setUser(null);
      setAccessibleBrands([]);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (supabase) await supabase.auth.signOut();
    setUser(null);
    setAccessibleBrands([]);
  };

  // B-24: Hard block in production if Supabase env vars are missing
  if (missingProdConfig) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-parchment text-espresso">
        <div className="max-w-md w-full bg-white rounded-2xl border-2 border-cranberry/40 p-6 shadow-lg space-y-3 text-center">
          <h1 className="font-serif text-2xl font-bold text-cranberry">
            Configuration Error
          </h1>
          <p className="text-sm text-espresso/80 leading-relaxed">
            Supabase environment variables (
            <code className="font-mono text-xs">NEXT_PUBLIC_SUPABASE_URL</code>{" "}
            and{" "}
            <code className="font-mono text-xs">
              NEXT_PUBLIC_SUPABASE_ANON_KEY
            </code>
            ) are missing in this production deployment.
          </p>
          <p className="text-xs text-espresso/65">
            Add them in your hosting environment variables and trigger a fresh
            redeploy. Demo mode is disabled in production.
          </p>
        </div>
      </div>
    );
  }

  const hasBrand = (b: BrandId) => accessibleBrands.includes(b);
  const isDualBrandOwner =
    hasBrand("la_isla_bonita") && hasBrand("marcelinos");

  const isAdmin = user?.role === "admin";
  const canViewStats = isAdmin || Boolean(user?.can_view_stats);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isDemoMode,
        isAdmin,
        canViewStats,
        accessibleBrands,
        hasBrand,
        isDualBrandOwner,
        inactiveError,
        signInWithPassword,
        signInDemo,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
