-- ============================================================================
-- Migration 004d: Events (Start, Name, End, Resume) + Server-Side Event Tagging
-- ============================================================================

-- 1. Events table
CREATE TABLE IF NOT EXISTS public.events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  started_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ended_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Only ONE event can be active at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_event
  ON public.events ((1))
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_events_started_at
  ON public.events (started_at DESC);

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "events_active_read" ON public.events;
CREATE POLICY "events_active_read" ON public.events
  FOR SELECT TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS "events_admin_write" ON public.events;
CREATE POLICY "events_admin_write" ON public.events
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Enable Realtime on events so AppShell header chips update live
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.events;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

-- 2. Add event_id and occurred_at to invoices, and event_id to ledger_entries
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE public.invoices
SET occurred_at = created_at
WHERE occurred_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_event_id ON public.invoices (event_id);
CREATE INDEX IF NOT EXISTS idx_invoices_occurred_at ON public.invoices (occurred_at DESC);

ALTER TABLE public.ledger_entries
  ADD COLUMN IF NOT EXISTS event_id UUID REFERENCES public.events(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ledger_entries_event_id ON public.ledger_entries (event_id);

-- 3. Server-side timestamp -> event lookup (never trusts client-supplied event_id)
CREATE OR REPLACE FUNCTION public.find_event_for_timestamp(p_ts TIMESTAMPTZ)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id
  FROM public.events
  WHERE started_at <= p_ts
    AND (ended_at IS NULL OR p_ts <= ended_at)
  ORDER BY started_at DESC
  LIMIT 1;
$$;

-- 4. Automatic triggers so ALL invoices & ledger_entries (regular, quick pay, preorder, void)
--    receive the authoritative server-derived event_id from occurred_at
CREATE OR REPLACE FUNCTION public.trg_stamp_invoice_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.occurred_at := COALESCE(NEW.occurred_at, NEW.created_at, NOW());
  IF NEW.event_id IS NULL THEN
    NEW.event_id := public.find_event_for_timestamp(NEW.occurred_at);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoices_stamp_event ON public.invoices;
CREATE TRIGGER trg_invoices_stamp_event
  BEFORE INSERT ON public.invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_stamp_invoice_event();

CREATE OR REPLACE FUNCTION public.trg_stamp_ledger_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.event_id IS NULL AND NEW.invoice_id IS NOT NULL THEN
    SELECT event_id INTO NEW.event_id
    FROM public.invoices
    WHERE id = NEW.invoice_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_entries_stamp_event ON public.ledger_entries;
CREATE TRIGGER trg_ledger_entries_stamp_event
  BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_stamp_ledger_event();

-- 5. Admin-only Event lifecycle RPCs
CREATE OR REPLACE FUNCTION public.start_event(
  p_name TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean TEXT := TRIM(COALESCE(p_name, ''));
  v_existing RECORD;
  v_created public.events%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only admins can start an event.';
  END IF;

  IF LENGTH(v_clean) < 2 THEN
    RAISE EXCEPTION 'Event name must be at least 2 characters.';
  END IF;

  SELECT id, name INTO v_existing FROM public.events WHERE status = 'active' LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Event "%" is already active. End it before starting a new one.', v_existing.name;
  END IF;

  INSERT INTO public.events (name, status, started_at, started_by, notes)
  VALUES (v_clean, 'active', NOW(), auth.uid(), NULLIF(TRIM(COALESCE(p_notes, '')), ''))
  RETURNING * INTO v_created;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (
    auth.uid(), 'start_event', 'events', v_created.id::TEXT,
    jsonb_build_object('name', v_created.name, 'started_at', v_created.started_at)
  );

  RETURN to_jsonb(v_created);
END;
$$;

CREATE OR REPLACE FUNCTION public.end_event(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.events%ROWTYPE;
  v_rev NUMERIC(12,2) := 0;
  v_cnt INTEGER := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only admins can end an event.';
  END IF;

  SELECT * INTO v_ev FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found.';
  END IF;
  IF v_ev.status <> 'active' THEN
    RAISE EXCEPTION 'Event "%" is already ended.', v_ev.name;
  END IF;

  UPDATE public.events
  SET status = 'ended', ended_at = NOW(), ended_by = auth.uid()
  WHERE id = p_event_id
  RETURNING * INTO v_ev;

  SELECT COALESCE(SUM(final_total), 0), COUNT(*)
  INTO v_rev, v_cnt
  FROM public.invoices
  WHERE event_id = p_event_id AND payment_status = 'paid';

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (
    auth.uid(), 'end_event', 'events', v_ev.id::TEXT,
    jsonb_build_object(
      'name', v_ev.name,
      'ended_at', v_ev.ended_at,
      'revenue', v_rev,
      'invoice_count', v_cnt
    )
  );

  RETURN jsonb_build_object(
    'event', to_jsonb(v_ev),
    'revenue', v_rev,
    'invoice_count', v_cnt
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.resume_event(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.events%ROWTYPE;
  v_other RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only admins can resume an event.';
  END IF;

  SELECT id, name INTO v_other
  FROM public.events
  WHERE status = 'active' AND id <> p_event_id
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Cannot resume: event "%" is currently active.', v_other.name;
  END IF;

  SELECT * INTO v_ev FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found.';
  END IF;

  UPDATE public.events
  SET status = 'active', ended_at = NULL, ended_by = NULL
  WHERE id = p_event_id
  RETURNING * INTO v_ev;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (
    auth.uid(), 'resume_event', 'events', v_ev.id::TEXT,
    jsonb_build_object('name', v_ev.name, 'resumed_at', NOW())
  );

  RETURN to_jsonb(v_ev);
END;
$$;

CREATE OR REPLACE FUNCTION public.move_invoice_to_event(
  p_invoice_id UUID,
  p_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.invoices%ROWTYPE;
  v_ev public.events%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only admins can reassign invoice events.';
  END IF;

  SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  IF p_event_id IS NOT NULL THEN
    SELECT * INTO v_ev FROM public.events WHERE id = p_event_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target event not found.';
    END IF;
  END IF;

  UPDATE public.invoices
  SET event_id = p_event_id
  WHERE id = p_invoice_id;

  UPDATE public.ledger_entries
  SET event_id = p_event_id
  WHERE invoice_id = p_invoice_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (
    auth.uid(), 'move_invoice_to_event', 'invoices', p_invoice_id::TEXT,
    jsonb_build_object('event_id', v_inv.event_id),
    jsonb_build_object('event_id', p_event_id)
  );

  RETURN jsonb_build_object(
    'invoice_id', p_invoice_id,
    'event_id', p_event_id
  );
END;
$$;

-- 6. Helper RPC to stamp occurred_at + server-derived event_id on a newly created invoice
--    (used for offline-queued sales and admin-approved pending orders without breaking complete_sale overload)
CREATE OR REPLACE FUNCTION public.set_invoice_occurred_at(
  p_invoice_id UUID,
  p_occurred_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_id UUID;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  v_event_id := public.find_event_for_timestamp(COALESCE(p_occurred_at, NOW()));

  UPDATE public.invoices
  SET occurred_at = COALESCE(p_occurred_at, occurred_at),
      event_id = v_event_id
  WHERE id = p_invoice_id;

  UPDATE public.ledger_entries
  SET event_id = v_event_id
  WHERE invoice_id = p_invoice_id;

  RETURN v_event_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.start_event(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.end_event(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resume_event(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.move_invoice_to_event(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_invoice_occurred_at(UUID, TIMESTAMPTZ) TO authenticated;
