-- ============================================================================
-- Migration 003e: Customer Display Sessions & Live State (Phase 5)
-- Idempotent, RLS-protected, Realtime-enabled
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.display_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT 'Counter Laptop',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.display_state (
  session_id UUID PRIMARY KEY REFERENCES public.display_sessions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'idle'
    CHECK (status IN ('idle', 'order_confirmed', 'payment_done')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_display_sessions_code
  ON public.display_sessions (code);

ALTER TABLE public.display_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.display_state ENABLE ROW LEVEL SECURITY;

-- Active authenticated stall staff can pair and update customer displays
DROP POLICY IF EXISTS "Active users can manage display sessions" ON public.display_sessions;
CREATE POLICY "Active users can manage display sessions"
  ON public.display_sessions
  FOR ALL
  TO authenticated
  USING (public.is_active_user())
  WITH CHECK (public.is_active_user());

DROP POLICY IF EXISTS "Active users can manage display state" ON public.display_state;
CREATE POLICY "Active users can manage display state"
  ON public.display_state
  FOR ALL
  TO authenticated
  USING (public.is_active_user())
  WITH CHECK (public.is_active_user());

-- Ensure Realtime streams display_state and upi_accounts updates
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.display_state;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.upi_accounts;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;
