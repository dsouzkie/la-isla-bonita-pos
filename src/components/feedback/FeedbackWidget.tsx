"use client";

import React, { useState } from "react";
import { usePathname } from "next/navigation";
import {
  MessageSquarePlus,
  X,
  Upload,
  CheckCircle2,
  Send,
} from "lucide-react";
import { useAuth } from "@/lib/auth/auth-context";
import {
  submitFeedback,
  type FeedbackCategory,
} from "@/lib/repositories/feedback";

export function FeedbackWidget() {
  const { user } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>("feature");
  const [message, setMessage] = useState("");
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const maxDim = 800;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setScreenshot(canvas.toDataURL("image/jpeg", 0.78));
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim()) return;
    setSubmitting(true);
    try {
      await submitFeedback({
        userId: user?.id ?? null,
        category,
        message,
        pagePath: pathname || "/",
        screenshotUrl: screenshot,
      });
      setDone(true);
      setMessage("");
      setScreenshot(null);
      setTimeout(() => {
        setDone(false);
        setOpen(false);
      }, 1200);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {/* Floating Button (avoids overlapping mobile bottom bar) */}
      <button
        type="button"
        onClick={() => {
          setDone(false);
          setOpen(true);
        }}
        className="no-print fixed right-4 bottom-24 md:bottom-6 z-40 inline-flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-mahogany hover:bg-mahogany-dark text-parchment font-bold text-xs shadow-lg border border-gold/50 cursor-pointer transition-transform active:scale-95"
        aria-label="Suggest a change"
      >
        <MessageSquarePlus className="w-4 h-4 text-gold" />
        <span className="hidden sm:inline">Suggest a change</span>
      </button>

      {open && (
        <div className="no-print fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl shadow-2xl border border-border-warm overflow-hidden">
            <div className="px-5 py-4 bg-mahogany text-parchment flex items-center justify-between">
              <div>
                <h2 className="font-serif text-lg font-bold">
                  Suggest a Change
                </h2>
                <p className="text-[11px] text-gold">
                  Page: <span className="font-mono">{pathname}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 rounded-lg bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {done ? (
              <div className="p-8 text-center space-y-2">
                <CheckCircle2 className="w-12 h-12 text-pine mx-auto" />
                <p className="font-serif text-xl font-bold text-mahogany">
                  Thank you!
                </p>
                <p className="text-xs text-espresso/70">
                  Your note has been logged for the admin team.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="p-5 space-y-3.5">
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "bug", label: "Bug" },
                      { id: "feature", label: "Feature" },
                      { id: "other", label: "Other" },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCategory(c.id)}
                      className={`py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                        category === c.id
                          ? "bg-cranberry text-white border-cranberry"
                          : "bg-parchment text-espresso border-border-warm"
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>

                <textarea
                  required
                  rows={4}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Describe what happened or what would make the stall faster…"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base focus:outline-none focus:ring-2 focus:ring-cranberry"
                />

                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {screenshot ? "Change Screenshot" : "Attach Screenshot"}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleFile}
                      className="hidden"
                    />
                  </label>
                  {screenshot && (
                    <button
                      type="button"
                      onClick={() => setScreenshot(null)}
                      className="text-xs font-bold text-cranberry cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <Send className="w-4 h-4" />
                  <span>{submitting ? "Sending…" : "Submit Feedback"}</span>
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
