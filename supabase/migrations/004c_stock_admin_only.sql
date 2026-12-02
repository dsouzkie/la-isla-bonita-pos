-- ============================================================================
-- Migration 004c: Stock & Products Strictly Admin-Only Writes (Step 3)
-- Staff have read-only access to stock levels, movements, and catalog.
-- complete_sale(), void_invoice(), and complete_preorder_pickup() remain
-- SECURITY DEFINER so normal POS checkout/voids continue to update stock.
-- ============================================================================

-- 1. Replace adjust_stock() to reject ALL non-admins (no staff exception)
CREATE OR REPLACE FUNCTION public.adjust_stock(
  p_product_id UUID,
  p_quantity_change INTEGER,
  p_movement_type TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prod public.products%ROWTYPE;
  v_after INTEGER;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: staff cannot modify stock.';
  END IF;

  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found.';
  END IF;

  v_after := v_prod.stock_qty + p_quantity_change;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'Stock cannot go below 0 (current: %, change: %).', v_prod.stock_qty, p_quantity_change;
  END IF;

  UPDATE public.products SET stock_qty = v_after WHERE id = p_product_id;

  INSERT INTO public.stock_movements (
    product_id, movement_type, quantity_change, quantity_before, quantity_after,
    reason, performed_by
  ) VALUES (
    p_product_id, p_movement_type, p_quantity_change, v_prod.stock_qty, v_after,
    p_reason, auth.uid()
  );

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (
    auth.uid(), 'stock_' || p_movement_type, 'products', p_product_id::TEXT,
    jsonb_build_object('stock_qty', v_prod.stock_qty),
    jsonb_build_object('stock_qty', v_after, 'change', p_quantity_change, 'reason', p_reason)
  );

  RETURN jsonb_build_object('product_id', p_product_id, 'stock_qty', v_after);
END;
$$;

-- 2. Enforce strict RLS on products: SELECT for active users, writes ADMIN ONLY
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "products_read" ON public.products;
DROP POLICY IF EXISTS "products_active_read" ON public.products;
CREATE POLICY "products_active_read" ON public.products
  FOR SELECT TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS "products_admin_write" ON public.products;
DROP POLICY IF EXISTS "products_admin_insert" ON public.products;
DROP POLICY IF EXISTS "products_admin_update" ON public.products;
DROP POLICY IF EXISTS "products_admin_delete" ON public.products;

CREATE POLICY "products_admin_insert" ON public.products
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "products_admin_update" ON public.products
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "products_admin_delete" ON public.products
  FOR DELETE TO authenticated
  USING (public.is_admin());

-- 3. Enforce strict RLS on product_combo_items: SELECT for active users, writes ADMIN ONLY
ALTER TABLE public.product_combo_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "combo_items_read" ON public.product_combo_items;
DROP POLICY IF EXISTS "combo_items_active_read" ON public.product_combo_items;
CREATE POLICY "combo_items_active_read" ON public.product_combo_items
  FOR SELECT TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS "combo_items_admin_write" ON public.product_combo_items;
DROP POLICY IF EXISTS "combo_items_admin_insert" ON public.product_combo_items;
DROP POLICY IF EXISTS "combo_items_admin_update" ON public.product_combo_items;
DROP POLICY IF EXISTS "combo_items_admin_delete" ON public.product_combo_items;

CREATE POLICY "combo_items_admin_insert" ON public.product_combo_items
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "combo_items_admin_update" ON public.product_combo_items
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "combo_items_admin_delete" ON public.product_combo_items
  FOR DELETE TO authenticated
  USING (public.is_admin());

-- 4. Enforce strict RLS on stock_movements: SELECT for active users, direct writes ADMIN ONLY
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stock_movements_read" ON public.stock_movements;
DROP POLICY IF EXISTS "stock_movements_active_read" ON public.stock_movements;
CREATE POLICY "stock_movements_active_read" ON public.stock_movements
  FOR SELECT TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS "stock_movements_auth_insert" ON public.stock_movements;
DROP POLICY IF EXISTS "stock_movements_admin_insert" ON public.stock_movements;
DROP POLICY IF EXISTS "stock_movements_admin_update" ON public.stock_movements;
DROP POLICY IF EXISTS "stock_movements_admin_delete" ON public.stock_movements;

CREATE POLICY "stock_movements_admin_insert" ON public.stock_movements
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY "stock_movements_admin_update" ON public.stock_movements
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "stock_movements_admin_delete" ON public.stock_movements
  FOR DELETE TO authenticated
  USING (public.is_admin());
