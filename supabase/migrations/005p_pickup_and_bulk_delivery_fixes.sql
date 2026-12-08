-- ============================================================================
-- Migration 005p: P0/P1 Pickup & Bulk Delivery Fixes
-- 1. Fix complete_preorder_pickup for old-MRP (10%-off) pre-orders so
--    complete_sale computes the exact locked total against current selling_price.
-- 2. Fix admin_mark_bulk_delivered to populate NOT NULL quantity_before and
--    quantity_after in public.stock_movements.
-- 3. Drop obsolete 3-arg void_invoice(uuid,text,text) overload.
-- 4. Update admin_mark_bulk_paid to accept optional p_payment_mode ('UPI'/'Cash')
--    without creating an overload.
-- ============================================================================

-- 1. Fix complete_preorder_pickup
CREATE OR REPLACE FUNCTION public.complete_preorder_pickup(
  p_preorder_id uuid,
  p_payment_mode text,
  p_payments jsonb DEFAULT NULL::jsonb,
  p_upi_account_id uuid DEFAULT NULL::uuid,
  p_payment_ref text DEFAULT NULL::text,
  p_client_offline_id text DEFAULT NULL::text,
  p_edited_items jsonb DEFAULT NULL::jsonb,
  p_extra_discount_amount numeric DEFAULT 0,
  p_extra_discount_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
    -- Compute item_discount_amount against LIVE products.selling_price so old-MRP
    -- pre-orders settle at their exact locked unit_price inside complete_sale().
    SELECT
      jsonb_agg(jsonb_build_object(
        'product_id', pi.product_id,
        'quantity', pi.quantity,
        'item_discount_amount', ROUND(GREATEST(0, (COALESCE(pr.selling_price, pi.mrp) - pi.unit_price) * pi.quantity), 2)
      )),
      COALESCE(SUM(ROUND(pi.unit_price * pi.quantity, 2)), 0)
    INTO v_items_json, v_base_subtotal
    FROM public.preorder_items pi
    LEFT JOIN public.products pr ON pr.id = pi.product_id
    WHERE pi.preorder_id = v_po.id;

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
$function$;

-- 2. Fix admin_mark_bulk_delivered (populate NOT NULL quantity_before & quantity_after)
CREATE OR REPLACE FUNCTION public.admin_mark_bulk_delivered(p_preorder_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_item RECORD;
  v_prod public.products%ROWTYPE;
  v_from_reserved INTEGER;
  v_from_normal INTEGER;
  v_qty_before INTEGER;
  v_qty_after INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can mark a bulk order as delivered.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bulk order not found.';
  END IF;
  IF v_po.status = 'picked_up' THEN
    RETURN jsonb_build_object('order_no', v_po.order_no, 'already_delivered', TRUE);
  END IF;

  -- Deduct from reserved_pickup_stock first (spilling to stock_qty only if needed)
  FOR v_item IN
    SELECT product_id, product_name, quantity
    FROM public.preorder_items
    WHERE preorder_id = v_po.id AND product_id IS NOT NULL
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id FOR UPDATE;
    IF FOUND THEN
      v_qty_before := COALESCE(v_prod.stock_qty, 0) + COALESCE(v_prod.reserved_pickup_stock, 0);
      v_from_reserved := LEAST(COALESCE(v_prod.reserved_pickup_stock, 0), v_item.quantity);
      v_from_normal := GREATEST(0, v_item.quantity - v_from_reserved);
      v_qty_after := GREATEST(0, v_qty_before - v_item.quantity);

      UPDATE public.products
      SET reserved_pickup_stock = GREATEST(0, COALESCE(reserved_pickup_stock, 0) - v_from_reserved),
          stock_qty = GREATEST(0, stock_qty - v_from_normal),
          updated_at = NOW()
      WHERE id = v_item.product_id;

      INSERT INTO public.stock_movements (
        product_id, quantity_change, quantity_before, quantity_after, movement_type, reason, performed_by
      ) VALUES (
        v_item.product_id,
        -v_item.quantity,
        v_qty_before,
        v_qty_after,
        'sale',
        'Bulk Order Delivered: ' || v_po.order_no || ' (' || v_po.customer_name || ')',
        auth.uid()
      );
    END IF;
  END LOOP;

  UPDATE public.preorders
  SET status = 'picked_up',
      approval_status = 'COMPLETED',
      delivered_at = NOW(),
      updated_at = NOW()
  WHERE id = v_po.id;

  RETURN jsonb_build_object(
    'order_no', v_po.order_no,
    'delivered', TRUE
  );
END;
$function$;

-- 3. Drop obsolete 3-arg void_invoice overload (keep canonical 4-arg with DEFAULT NULL)
DROP FUNCTION IF EXISTS public.void_invoice(uuid, text, text);

-- 4. Update admin_mark_bulk_paid to support optional p_payment_mode ('UPI' | 'Cash')
DROP FUNCTION IF EXISTS public.admin_mark_bulk_paid(uuid);

CREATE OR REPLACE FUNCTION public.admin_mark_bulk_paid(
  p_preorder_id uuid,
  p_payment_mode text DEFAULT 'UPI'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_event_id UUID;
  v_inv_id UUID;
  v_inv_no TEXT;
  v_seq BIGINT;
  v_upi_id UUID;
  v_cogs NUMERIC(10,2) := 0;
  v_mode TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can mark a bulk order as paid.';
  END IF;

  v_mode := CASE WHEN LOWER(COALESCE(p_payment_mode, 'UPI')) = 'cash' THEN 'Cash' ELSE 'UPI' END;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bulk order not found.';
  END IF;

  IF v_po.invoice_id IS NOT NULL THEN
    SELECT invoice_number INTO v_inv_no FROM public.invoices WHERE id = v_po.invoice_id;
    RETURN jsonb_build_object(
      'invoice_id', v_po.invoice_id,
      'invoice_number', COALESCE(v_inv_no, v_po.order_no),
      'already_paid', TRUE
    );
  END IF;

  SELECT id INTO v_event_id FROM public.events WHERE status = 'active' ORDER BY started_at DESC LIMIT 1;
  IF v_mode = 'UPI' THEN
    SELECT id INTO v_upi_id FROM public.upi_accounts WHERE is_active = TRUE LIMIT 1;
  ELSE
    v_upi_id := NULL;
  END IF;

  v_seq := nextval('public.invoice_number_seq');
  v_inv_no := 'LIB-2026-' || LPAD(v_seq::TEXT, 4, '0');

  INSERT INTO public.invoices (
    invoice_number, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    tax_amount, tax_rate, final_total, payment_mode, payment_status,
    notes, created_by, created_by_name, payment_ref, upi_account_id,
    quick_pay_brand_id, preorder_id, source, event_id, occurred_at
  ) VALUES (
    v_inv_no,
    v_po.customer_name,
    v_po.customer_phone,
    COALESCE(v_po.customer_email, ''),
    FALSE,
    FALSE,
    v_po.subtotal,
    v_po.discount_amount,
    'Bulk Pre-Order ' || v_po.discount_percent || '% off',
    0,
    0,
    v_po.total,
    v_mode,
    'paid',
    'Bulk Order ' || v_po.order_no || COALESCE(' · ' || v_po.delivery_address, ''),
    auth.uid(),
    'Admin',
    'BULK-' || v_po.order_no,
    v_upi_id,
    'marcelinos',
    v_po.id,
    'preorder',
    v_event_id,
    NOW()
  )
  RETURNING id INTO v_inv_id;

  INSERT INTO public.invoice_items (
    invoice_id, product_id, product_name, sku, weight_size,
    unit_price, cost_price, quantity, item_discount_amount,
    line_total, brand_id, allocated_discount, deal_discount_amount, net_amount
  )
  SELECT
    v_inv_id,
    pi.product_id,
    pi.product_name,
    COALESCE(p.sku, 'BULK'),
    COALESCE(pi.weight_size, ''),
    pi.mrp,
    COALESCE(p.cost_price, 0),
    pi.quantity,
    ROUND(GREATEST(0, (pi.mrp - pi.unit_price) * pi.quantity), 2),
    pi.line_total,
    COALESCE(p.brand_id, 'marcelinos'),
    0,
    0,
    pi.line_total
  FROM public.preorder_items pi
  LEFT JOIN public.products p ON p.id = pi.product_id
  WHERE pi.preorder_id = v_po.id;

  SELECT COALESCE(SUM(ROUND(COALESCE(cost_price, 0) * quantity, 2)), 0)
  INTO v_cogs
  FROM public.invoice_items
  WHERE invoice_id = v_inv_id;

  INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id)
  VALUES (v_inv_id, v_mode, v_po.total, v_upi_id);

  INSERT INTO public.ledger_entries (
    invoice_id, brand_id, entry_type, gross, deal_discount,
    item_discount, bill_discount, net, cogs, payment_mode, created_by, event_id
  ) VALUES (
    v_inv_id,
    'marcelinos',
    'sale',
    v_po.subtotal,
    0,
    v_po.discount_amount,
    0,
    v_po.total,
    v_cogs,
    v_mode,
    auth.uid(),
    v_event_id
  );

  UPDATE public.preorders
  SET advance_percent = 100,
      advance_amount = v_po.total,
      balance_amount = 0,
      invoice_id = v_inv_id,
      status = 'ready',
      approval_status = 'APPROVED',
      updated_at = NOW()
  WHERE id = v_po.id;

  RETURN jsonb_build_object(
    'invoice_id', v_inv_id,
    'invoice_number', v_inv_no,
    'final_total', v_po.total,
    'payment_mode', v_mode
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.admin_mark_bulk_paid(uuid, text) TO authenticated;
