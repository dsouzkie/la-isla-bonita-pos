"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, User, Sparkles, AlertCircle } from "lucide-react";
import { useAuth } from "@/lib/auth/auth-context";

export default function LoginPage() {
  const {
    user,
    loading,
    isDemoMode,
    inactiveError,
    signInWithPassword,
    signInDemo,
  } = useAuth();
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      router.replace("/pos");
    }
  }, [loading, user, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await signInWithPassword(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = error || inactiveError;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-gradient-to-b from-parchment via-parchment-deep/60 to-parchment">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-border-warm overflow-hidden">
        <div className="bg-mahogany text-parchment px-6 pt-7 pb-6 text-center relative">
          <div className="mx-auto w-32 h-32 rounded-full overflow-hidden border-2 border-gold shadow-lg bg-parchment">
            <img
              src="/assets/brands/la-isla-bonita.png"
              alt="La Isla Bonita — Cakes & Gifts"
              className="w-full h-full object-cover"
            />
          </div>
          <h1 className="font-serif text-3xl font-bold mt-4 tracking-wide">
            La Isla Bonita
          </h1>
          <p className="text-xs uppercase tracking-[0.18em] text-gold mt-1">
            Cakes &amp; Gifts · Stall POS
          </p>
        </div>

        <div className="p-6 space-y-5">
          {isDemoMode && (
            <div className="p-4 rounded-2xl bg-parchment border border-gold/50 space-y-3">
              <div className="flex items-center gap-2 text-mahogany font-bold text-sm">
                <Sparkles className="w-4 h-4 text-gold shrink-0" />
                <span>Local Dev Demo Mode</span>
              </div>
              <p className="text-xs text-espresso/75 leading-relaxed">
                Local development only (disabled in production).
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => signInDemo("admin")}
                  className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm shadow-sm cursor-pointer transition-colors"
                >
                  <ShieldCheck className="w-5 h-5" />
                  <span>Enter as Admin</span>
                </button>
                <button
                  type="button"
                  onClick={() => signInDemo("staff")}
                  className="flex flex-col items-center justify-center gap-1.5 py-3.5 px-3 rounded-xl bg-mahogany hover:bg-mahogany-dark text-parchment font-bold text-sm shadow-sm cursor-pointer transition-colors"
                >
                  <User className="w-5 h-5" />
                  <span>Enter as Team Member</span>
                </button>
              </div>
            </div>
          )}

          {displayError && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full px-4 py-3 rounded-xl bg-parchment/60 border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-mahogany mb-1">
                Password
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-4 py-3 rounded-xl bg-parchment/60 border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 rounded-xl bg-mahogany hover:bg-mahogany-dark text-parchment font-bold text-base shadow-md disabled:opacity-60 cursor-pointer transition-colors"
            >
              {submitting ? "Signing in…" : "Sign In"}
            </button>
          </form>

          {!isDemoMode && (
            <p className="text-center text-xs text-espresso/60">
              Accounts are invite-only. Ask an Admin to invite or activate your
              account.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
