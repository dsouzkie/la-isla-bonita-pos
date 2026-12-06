-- ============================================================================
-- Migration 005j: Move-Back (Undo) RPCs for WhatsApp Pipeline Stages
-- Allows moving an order back from:
--   2. WA Confirmed / T-1  ->  1. Send WhatsApp
--   3. Final Pickup (T-1)  ->  2. WA Confirmed / T-1
-- ============================================================================

CREATE OR REPLACE FUNCTION public.unmark_preorder_whatsapp_sent(p_preorder_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  UPDATE public.preorders
  SET whatsapp_confirmed_sent_at = NULL,
      reminder_sent_at = NULL,
      updated_at = NOW()
  WHERE id = p_preorder_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.unmark_preorder_whatsapp_sent(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.unmark_preorder_t1_sent(p_preorder_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  UPDATE public.preorders
  SET reminder_sent_at = NULL,
      updated_at = NOW()
  WHERE id = p_preorder_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.unmark_preorder_t1_sent(UUID) TO authenticated;
