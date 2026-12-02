-- ============================================================================
-- Migration 003i: Allow active staff to insert & update email_queue
-- Fixes RLS error when POS logs sent/queued invoice emails after checkout
-- ============================================================================

DROP POLICY IF EXISTS "email_queue_active_insert" ON public.email_queue;
CREATE POLICY "email_queue_active_insert" ON public.email_queue
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_user());

DROP POLICY IF EXISTS "email_queue_active_update" ON public.email_queue;
CREATE POLICY "email_queue_active_update" ON public.email_queue
  FOR UPDATE TO authenticated
  USING (public.is_active_user())
  WITH CHECK (public.is_active_user());
