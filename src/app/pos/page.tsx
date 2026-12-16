"use client";

import React, { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { BillingWizard } from "@/components/pos/BillingWizard";

function PosInner() {
  const searchParams = useSearchParams();
  const pickup = searchParams.get("pickup") || "";
  const mode = searchParams.get("mode") || "";
  return (
    <BillingWizard
      initialPickupQuery={pickup}
      initialMode={mode === "pickup" || Boolean(pickup) ? "pickup" : "scan"}
    />
  );
}

export default function PosPage() {
  return (
    <AppShell>
      <Suspense
        fallback={
          <div className="py-12 text-center text-sm text-espresso/60">
            Loading POS…
          </div>
        }
      >
        <PosInner />
      </Suspense>
    </AppShell>
  );
}
