-- ============================================================================
-- Migration 005t: La Isla Bonita Final Stock Snapshot & One-Click Restore RPC
-- Saves the exact current La Isla Bonita inventory (49 SKUs, 64 units) into
-- public.final_stock_snapshots and provides admin_restore_final_stock()
-- to reset La Isla Bonita stock_qty cleanly if a mistake happens.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.final_stock_snapshots (
  brand_id TEXT NOT NULL,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  stock_qty INTEGER NOT NULL,
  cost_price NUMERIC(10,2),
  selling_price NUMERIC(10,2) NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (brand_id, product_id)
);

ALTER TABLE public.final_stock_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS final_stock_snapshots_admin_read ON public.final_stock_snapshots;
CREATE POLICY final_stock_snapshots_admin_read
  ON public.final_stock_snapshots
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Snapshot all current active La Isla Bonita products
DELETE FROM public.final_stock_snapshots WHERE brand_id = 'la_isla_bonita';

INSERT INTO public.final_stock_snapshots (
  brand_id, product_id, sku, name, stock_qty, cost_price, selling_price, saved_at
)
SELECT
  'la_isla_bonita', id, sku, name, stock_qty, cost_price, selling_price, NOW()
FROM public.products
WHERE brand_id = 'la_isla_bonita' AND is_active = TRUE;

-- Admin-only restore RPC: resets stock_qty for all snapshotted products of a brand
CREATE OR REPLACE FUNCTION public.admin_restore_final_stock(
  p_brand_id TEXT DEFAULT 'la_isla_bonita'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_restored INTEGER := 0;
  v_total_units INTEGER := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can restore Final Stock snapshot.';
  END IF;

  FOR v_rec IN
    SELECT s.product_id, s.sku, s.stock_qty AS target_qty, p.stock_qty AS current_qty
    FROM public.final_stock_snapshots s
    JOIN public.products p ON p.id = s.product_id
    WHERE s.brand_id = p_brand_id
  LOOP
    IF v_rec.current_qty <> v_rec.target_qty THEN
      UPDATE public.products
      SET stock_qty = v_rec.target_qty,
          updated_at = NOW()
      WHERE id = v_rec.product_id;

      INSERT INTO public.stock_movements (
        product_id, quantity_change, quantity_before, quantity_after,
        movement_type, reason, performed_by
      ) VALUES (
        v_rec.product_id,
        v_rec.target_qty - v_rec.current_qty,
        v_rec.current_qty,
        v_rec.target_qty,
        'correction',
        'Restored to saved Final Stock snapshot (' || p_brand_id || ')',
        auth.uid()
      );
      v_restored := v_restored + 1;
    END IF;
    v_total_units := v_total_units + v_rec.target_qty;
  END LOOP;

  RETURN jsonb_build_object(
    'brand_id', p_brand_id,
    'skus_adjusted', v_restored,
    'total_units', v_total_units
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_restore_final_stock(TEXT) TO authenticated;
