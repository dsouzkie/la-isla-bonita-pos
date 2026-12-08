-- ============================================================================
-- Migration 005o: Read-Only Stats Viewer Role Flag (for Sheetal Dsouza)
-- Adds public.users.can_view_stats BOOLEAN DEFAULT FALSE and public.can_view_stats()
-- so designated non-admin owners can view read-only Brand Analytics, Settlement,
-- and Pre-Order Stats (cost/profit) + bill orders on POS day, WITHOUT admin
-- write access to stock, products, settings, or pre-order/bulk actions.
-- ============================================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS can_view_stats BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.can_view_stats()
RETURNS BOOLEAN
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid()
      AND is_active = TRUE
      AND (role = 'admin' OR can_view_stats = TRUE)
  );
$$;

GRANT EXECUTE ON FUNCTION public.can_view_stats() TO authenticated;

-- Update the 5 read-only analytics RPCs to allow public.can_view_stats()
DO $$
DECLARE
  v_fn RECORD;
  v_def TEXT;
BEGIN
  FOR v_fn IN
    SELECT oid, proname
    FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('brand_stats', 'brand_top_products', 'brand_hourly', 'brand_biller_stats', 'settlement_report')
  LOOP
    v_def := pg_get_functiondef(v_fn.oid);
    v_def := replace(v_def, 'IF NOT public.is_admin() THEN', 'IF NOT public.can_view_stats() THEN');
    v_def := replace(v_def, 'IF NOT public.is_admin() OR NOT public.is_dual_brand_owner() THEN', 'IF NOT public.can_view_stats() OR NOT public.is_dual_brand_owner() THEN');
    EXECUTE v_def;
  END LOOP;
END $$;
