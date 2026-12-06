-- ============================================================================
-- Migration 005i: Reserved Pickup Stock (Marcelino's, Admin-only) & Fast Orders
-- 1. Adds reserved_pickup_stock & is_fast_pickup columns to public.products.
-- 2. Adds Admin-only RPCs:
--    - admin_set_reserved_pickup_stock(p_product_id, p_qty)
--    - admin_transfer_reserved_to_normal(p_product_id, p_qty)
--    - admin_toggle_fast_pickup(p_product_id, p_enabled)
-- 3. Updates complete_preorder_pickup() so pickups automatically consume from
--    reserved_pickup_stock first (protecting walk-in stock_qty).
-- ============================================================================

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS reserved_pickup_stock INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_fast_pickup BOOLEAN NOT NULL DEFAULT FALSE;

-- Admin-only: set reserved pickup stock for a product
CREATE OR REPLACE FUNCTION public.admin_set_reserved_pickup_stock(
  p_product_id UUID,
  p_qty INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_qty INTEGER := GREATEST(0, COALESCE(p_qty, 0));
  v_prod public.products%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can update reserved pickup stock.';
  END IF;

  UPDATE public.products
  SET reserved_pickup_stock = v_qty,
      updated_at = NOW()
  WHERE id = p_product_id
  RETURNING * INTO v_prod;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_prod.id,
    'name', v_prod.name,
    'stock_qty', v_prod.stock_qty,
    'reserved_pickup_stock', v_prod.reserved_pickup_stock
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_set_reserved_pickup_stock(UUID, INTEGER) TO authenticated;

-- Admin-only: transfer reserved pickup stock -> normal sellable stock (e.g. no-show)
CREATE OR REPLACE FUNCTION public.admin_transfer_reserved_to_normal(
  p_product_id UUID,
  p_qty INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_qty INTEGER := COALESCE(p_qty, 0);
  v_prod public.products%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can transfer reserved pickup stock.';
  END IF;
  IF v_qty <= 0 THEN
    RAISE EXCEPTION 'Transfer quantity must be greater than 0.';
  END IF;

  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found.';
  END IF;
  IF v_prod.reserved_pickup_stock < v_qty THEN
    RAISE EXCEPTION 'Only % reserved pickup units available to transfer.', v_prod.reserved_pickup_stock;
  END IF;

  UPDATE public.products
  SET reserved_pickup_stock = reserved_pickup_stock - v_qty,
      stock_qty = stock_qty + v_qty,
      updated_at = NOW()
  WHERE id = p_product_id
  RETURNING * INTO v_prod;

  INSERT INTO public.stock_movements (
    product_id, quantity_change, movement_type, reason, performed_by
  ) VALUES (
    p_product_id,
    v_qty,
    'adjustment',
    'Transferred from Reserved Pickup Stock to Normal Stock',
    auth.uid()
  );

  RETURN jsonb_build_object(
    'id', v_prod.id,
    'name', v_prod.name,
    'stock_qty', v_prod.stock_qty,
    'reserved_pickup_stock', v_prod.reserved_pickup_stock
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_transfer_reserved_to_normal(UUID, INTEGER) TO authenticated;

-- Admin-only: toggle whether a product appears in Bestsellers / Fast Orders
CREATE OR REPLACE FUNCTION public.admin_toggle_fast_pickup(
  p_product_id UUID,
  p_enabled BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prod public.products%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can configure Bestsellers / Fast Orders.';
  END IF;

  UPDATE public.products
  SET is_fast_pickup = COALESCE(p_enabled, FALSE),
      updated_at = NOW()
  WHERE id = p_product_id
  RETURNING * INTO v_prod;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_prod.id,
    'name', v_prod.name,
    'is_fast_pickup', v_prod.is_fast_pickup
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_toggle_fast_pickup(UUID, BOOLEAN) TO authenticated;

-- Update complete_preorder_pickup() to consume reserved_pickup_stock first
CREATE OR REPLACE FUNCTION public.complete_preorder_pickup(
  p_preorder_id UUID,
  p_payment_mode TEXT,
  p_payments JSONB DEFAULT NULL,
  p_upi_account_id UUID DEFAULT NULL,
  p_payment_ref TEXT DEFAULT NULL,
  p_client_offline_id TEXT DEFAULT NULL,
  p_edited_items JSONB DEFAULT NULL,
  p_extra_discount_amount NUMERIC DEFAULT 0,
  p_extra_discount_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_items_json JSONB;
  v_sale_res JSONB;
  v_invoice_id UUID;
  v_advance NUMERIC(10,2);
  v_base_subtotal NUMERIC(10,2) := 0;
  v_extra_disc NUMERIC(10,2) := GREATEST(0, ROUND(COALESCE(p_extra_discount_amount, 0), 2));
  v_final_total NUMERIC(10,2) := 0;
  v_balance_due NUMERIC(10,2) := 0;
  v_full_payments JSONB;
  v_elem JSONB;
  v_upi_sum NUMERIC(10,2) := 0;
  v_cash_sum NUMERIC(10,2) := 0;
  v_note TEXT;
  v_disc_reason TEXT;
  v_prod_id UUID;
  v_prod_qty INTEGER;
  v_prod_disc NUMERIC(10,2);
  v_prod_rec public.products%ROWTYPE;
  v_from_reserved INTEGER;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;
  IF v_po.status = 'picked_up' THEN
    RAISE EXCEPTION 'Pre-order % has already been picked up.', v_po.order_no;
  END IF;
  IF v_po.status = 'cancelled' THEN
    RAISE EXCEPTION 'Pre-order % is cancelled.', v_po.order_no;
  END IF;

  -- If items were edited at pickup, validate against live catalog and compute new subtotal
  IF p_edited_items IS NOT NULL AND jsonb_typeof(p_edited_items) = 'array' AND jsonb_array_length(p_edited_items) > 0 THEN
    v_items_json := '[]'::jsonb;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_edited_items)
    LOOP
      v_prod_id := (v_elem->>'product_id')::UUID;
      v_prod_qty := COALESCE((v_elem->>'quantity')::INTEGER, 0);
      v_prod_disc := GREATEST(0, ROUND(COALESCE((v_elem->>'item_discount_amount')::NUMERIC, 0), 2));
      IF v_prod_qty <= 0 THEN CONTINUE; END IF;

      SELECT * INTO v_prod_rec FROM public.products WHERE id = v_prod_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Edited product not found.';
      END IF;

      v_prod_disc := LEAST(v_prod_disc, ROUND(v_prod_rec.selling_price * v_prod_qty, 2));
      v_base_subtotal := v_base_subtotal + ROUND(v_prod_rec.selling_price * v_prod_qty - v_prod_disc, 2);
      v_items_json := v_items_json || jsonb_build_array(jsonb_build_object(
        'product_id', v_prod_id,
        'quantity', v_prod_qty,
        'item_discount_amount', v_prod_disc
      ));
    END LOOP;

    IF jsonb_array_length(v_items_json) = 0 THEN
      RAISE EXCEPTION 'Pre-order must have at least one item.';
    END IF;
  ELSE
    SELECT
      jsonb_agg(jsonb_build_object(
        'product_id', product_id,
        'quantity', quantity,
        'item_discount_amount', ROUND(GREATEST(0, (mrp - unit_price) * quantity), 2)
      )),
      COALESCE(SUM(ROUND(unit_price * quantity, 2)), 0)
    INTO v_items_json, v_base_subtotal
    FROM public.preorder_items
    WHERE preorder_id = v_po.id;

    IF v_items_json IS NULL OR jsonb_array_length(v_items_json) = 0 THEN
      RAISE EXCEPTION 'Pre-order has no items.';
    END IF;
  END IF;

  -- Consume from reserved_pickup_stock first so normal walk-in stock_qty is protected
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_items_json)
  LOOP
    v_prod_id := (v_elem->>'product_id')::UUID;
    v_prod_qty := COALESCE((v_elem->>'quantity')::INTEGER, 0);
    IF v_prod_qty <= 0 THEN CONTINUE; END IF;

    SELECT * INTO v_prod_rec FROM public.products WHERE id = v_prod_id FOR UPDATE;
    IF FOUND AND COALESCE(v_prod_rec.reserved_pickup_stock, 0) > 0 THEN
      v_from_reserved := LEAST(v_prod_rec.reserved_pickup_stock, v_prod_qty);
      UPDATE public.products
      SET reserved_pickup_stock = reserved_pickup_stock - v_from_reserved,
          stock_qty = stock_qty + v_from_reserved,
          updated_at = NOW()
      WHERE id = v_prod_id;
    END IF;
  END LOOP;

  v_extra_disc := LEAST(v_extra_disc, v_base_subtotal);
  v_final_total := GREATEST(0, ROUND(v_base_subtotal - v_extra_disc, 2));
  v_advance := GREATEST(0, COALESCE(v_po.advance_amount, 0));
  v_balance_due := GREATEST(0, ROUND(v_final_total - v_advance, 2));

  -- Combine 20% advance (UPI) + pickup balance so full 100% revenue is recorded cleanly
  IF p_payments IS NOT NULL AND jsonb_typeof(p_payments) = 'array' AND jsonb_array_length(p_payments) > 0 THEN
    IF v_advance > 0 THEN
      FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payments)
      LOOP
        IF (v_elem->>'mode') = 'UPI' THEN
          v_upi_sum := v_upi_sum + COALESCE((v_elem->>'amount')::NUMERIC, 0);
        ELSIF (v_elem->>'mode') = 'Cash' THEN
          v_cash_sum := v_cash_sum + COALESCE((v_elem->>'amount')::NUMERIC, 0);
        END IF;
      END LOOP;
      v_upi_sum := ROUND(v_upi_sum + v_advance, 2);
      v_cash_sum := ROUND(v_cash_sum, 2);
      IF v_cash_sum > 0 THEN
        v_full_payments := jsonb_build_array(
          jsonb_build_object('mode', 'UPI', 'amount', v_upi_sum),
          jsonb_build_object('mode', 'Cash', 'amount', v_cash_sum)
        );
      ELSE
        v_full_payments := jsonb_build_array(
          jsonb_build_object('mode', 'UPI', 'amount', v_upi_sum)
        );
      END IF;
    ELSE
      v_full_payments := p_payments;
    END IF;
  ELSIF v_balance_due <= 0 AND v_final_total > 0 AND v_advance > 0 THEN
    v_full_payments := jsonb_build_array(
      jsonb_build_object('mode', 'UPI', 'amount', v_final_total)
    );
  ELSE
    v_full_payments := NULL;
  END IF;

  v_note := 'Pre-Order ' || v_po.order_no || ' (PIN ' || v_po.pickup_code || ')';
  IF p_edited_items IS NOT NULL OR v_extra_disc > 0 THEN
    v_note := v_note || ' [Edited at Pickup]';
  END IF;
  IF v_advance > 0 THEN
    v_note := v_note || ' · Advance Paid: Rs.' || v_advance || ' · Balance Collected: Rs.' || v_balance_due;
  END IF;

  v_disc_reason := 'Pre-order ' || v_po.discount_percent || '% off';
  IF v_extra_disc > 0 AND NULLIF(TRIM(COALESCE(p_extra_discount_reason, '')), '') IS NOT NULL THEN
    v_disc_reason := v_disc_reason || ' + ' || TRIM(p_extra_discount_reason);
  ELSIF v_extra_disc > 0 THEN
    v_disc_reason := v_disc_reason || ' + Pickup Discount';
  END IF;

  v_sale_res := public.complete_sale(
    p_items => v_items_json,
    p_payment_mode => p_payment_mode,
    p_customer_id => NULL,
    p_customer_name => v_po.customer_name,
    p_customer_phone => v_po.customer_phone,
    p_customer_email => COALESCE(v_po.customer_email, ''),
    p_is_walk_in => FALSE,
    p_is_quick_pay => FALSE,
    p_quick_pay_amount => 0,
    p_discount_amount => v_extra_disc,
    p_discount_reason => v_disc_reason,
    p_coupon_id => NULL,
    p_coupon_code => NULL,
    p_discount_approved_by => NULL,
    p_notes => v_note,
    p_client_offline_id => COALESCE(p_client_offline_id, 'preorder-' || v_po.id::TEXT),
    p_expected_total => v_final_total,
    p_payment_ref => p_payment_ref,
    p_approval_id => NULL,
    p_apply_customer_default => FALSE,
    p_payments => v_full_payments,
    p_upi_account_id => p_upi_account_id,
    p_quick_pay_brand_id => 'marcelinos'
  );

  v_invoice_id := (v_sale_res->>'invoice_id')::UUID;

  UPDATE public.invoices
  SET preorder_id = v_po.id, source = 'preorder'
  WHERE id = v_invoice_id;

  UPDATE public.preorders
  SET status = 'picked_up',
      approval_status = 'COMPLETED',
      invoice_id = v_invoice_id,
      total = v_final_total,
      balance_amount = v_balance_due,
      updated_at = NOW()
  WHERE id = v_po.id;

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_sale_res->>'invoice_number',
    'preorder_id', v_po.id,
    'order_no', v_po.order_no,
    'final_total', v_final_total,
    'advance_paid', v_advance,
    'balance_collected', v_balance_due
  );
END;
$$;
