"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth/auth-context";

export default function HomePage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (user) {
      router.replace("/products");
    } else {
      router.replace("/login");
    }
  }, [user, loading, router]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-parchment gap-4">
      <img
        src="/assets/brands/la-isla-bonita.png"
        alt="La Isla Bonita"
        className="w-24 h-24 rounded-full shadow-md border-2 border-gold/60 bg-parchment object-cover"
      />
      <p className="font-serif text-xl text-mahogany">La Isla Bonita</p>
    </div>
  );
}
