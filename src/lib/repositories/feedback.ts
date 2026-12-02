import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";

const DEMO_FEEDBACK_KEY = "marcelinos_demo_feedback_v1";

export type FeedbackCategory = "bug" | "feature" | "other";
export type FeedbackStatus = "open" | "in_progress" | "done";

export interface FeedbackItem {
  id: string;
  user_id: string | null;
  category: FeedbackCategory;
  message: string;
  page_path: string;
  screenshot_url: string | null;
  status: FeedbackStatus;
  created_at: string;
  resolved_at: string | null;
}

function readDemoFeedback(): FeedbackItem[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(DEMO_FEEDBACK_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as FeedbackItem[];
  } catch {
    return [];
  }
}

export async function listFeedback(): Promise<FeedbackItem[]> {
  if (!isSupabaseConfigured()) {
    return readDemoFeedback();
  }
  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("feedback")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as FeedbackItem[];
}

export async function submitFeedback(input: {
  userId: string | null;
  category: FeedbackCategory;
  message: string;
  pagePath: string;
  screenshotUrl: string | null;
}): Promise<FeedbackItem> {
  if (!input.message.trim()) {
    throw new Error("Please enter your suggestion or issue.");
  }

  if (!isSupabaseConfigured()) {
    const item: FeedbackItem = {
      id: `fb-${crypto.randomUUID()}`,
      user_id: input.userId,
      category: input.category,
      message: input.message.trim(),
      page_path: input.pagePath,
      screenshot_url: input.screenshotUrl,
      status: "open",
      created_at: new Date().toISOString(),
      resolved_at: null,
    };
    const all = readDemoFeedback();
    window.localStorage.setItem(
      DEMO_FEEDBACK_KEY,
      JSON.stringify([item, ...all])
    );
    return item;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { data, error } = await supabase
    .from("feedback")
    .insert({
      user_id: input.userId,
      category: input.category,
      message: input.message.trim(),
      page_path: input.pagePath,
      screenshot_url: input.screenshotUrl,
      status: "open",
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as FeedbackItem;
}

export async function updateFeedbackStatus(
  id: string,
  status: FeedbackStatus
): Promise<void> {
  const resolvedAt = status === "done" ? new Date().toISOString() : null;

  if (!isSupabaseConfigured()) {
    const all = readDemoFeedback();
    window.localStorage.setItem(
      DEMO_FEEDBACK_KEY,
      JSON.stringify(
        all.map((f) =>
          f.id === id ? { ...f, status, resolved_at: resolvedAt } : f
        )
      )
    );
    return;
  }

  const supabase = getSupabaseBrowserClient()!;
  const { error } = await supabase
    .from("feedback")
    .update({ status, resolved_at: resolvedAt })
    .eq("id", id);
  if (error) throw new Error(error.message);
}
