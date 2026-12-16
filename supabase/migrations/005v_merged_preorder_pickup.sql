-- 005v: Atomic merged pre-order pickup RPC for customers with 2+ pre-orders
-- Combines items across all provided preorder IDs, deducts reserved_pickup_stock once,
-- creates a single consolidated invoice with breakdown notes, and marks all merged
-- pre-orders as picked_up / COMPLETED linked to that invoice.

CREATE OR REPLACE FUNCTION public.complete_merged_preorder_pickup(
  p_preorder_ids UUID[],
  p_payment_mode TEXT,
  p_payments JSONB DEFAULT NULL::JSONB,
  p_upi_account_id UUID DEFAULT NULL::UUID,
  p_payment_ref TEXT DEFAULT NULL::TEXT,
  p_client_offline_id TEXT DEFAULT NULL::TEXT,
  p_edited_items JSONB DEFAULT NULL::JSONB,
  p_extra_discount_amount NUMERIC DEFAULT 0,
  p_extra_discount_reason TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_po RECORD;
  v_first_po public.preorders%ROWTYPE;
  v_count INTEGER := 0;
  v_order_nos TEXT[] := ARRAY[]::TEXT[];
  v_pins TEXT[] := ARRAY[]::TEXT[];
  v_breakdown_parts TEXT[] := ARRAY[]::TEXT[];
  v_combined_order_no TEXT;
  v_combined_pin TEXT;
  v_breakdown_str TEXT;
  v_items_json JSONB;
  v_sale_res JSONB;
  v_invoice_id UUID;
  v_advance NUMERIC(10,2) := 0;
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

  IF p_preorder_ids IS NULL OR array_length(p_preorder_ids, 1) IS NULL OR array_length(p_preorder_ids, 1) = 0 THEN
    RAISE EXCEPTION 'No pre-orders provided.';
  END IF;

  -- Single order? Delegate directly to complete_preorder_pickup
  IF array_length(p_preorder_ids, 1) = 1 THEN
    RETURN public.complete_preorder_pickup(
      p_preorder_id => p_preorder_ids[1],
      p_payment_mode => p_payment_mode,
      p_payments => p_payments,
      p_upi_account_id => p_upi_account_id,
      p_payment_ref => p_payment_ref,
      p_client_offline_id => p_client_offline_id,
      p_edited_items => p_edited_items,
      p_extra_discount_amount => p_extra_discount_amount,
      p_extra_discount_reason => p_extra_discount_reason
    );
  END IF;

  -- Lock all target pre-orders in deterministic order_no order
  FOR v_po IN
    SELECT * FROM public.preorders
    WHERE id = ANY(p_preorder_ids)
    ORDER BY order_no ASC
    FOR UPDATE
  LOOP
    IF v_po.status = 'picked_up' THEN
      RAISE EXCEPTION 'Pre-order % has already been picked up.', v_po.order_no;
    END IF;
    IF v_po.status = 'cancelled' THEN
      RAISE EXCEPTION 'Pre-order % is cancelled.', v_po.order_no;
    END IF;

    IF v_count = 0 THEN
      v_first_po := v_po;
    END IF;
    v_count := v_count + 1;
    v_order_nos := array_append(v_order_nos, v_po.order_no);
    v_pins := array_append(v_pins, v_po.pickup_code);
    v_advance := v_advance + GREATEST(0, COALESCE(v_po.advance_amount, 0));
    v_breakdown_parts := array_append(
      v_breakdown_parts,
      v_po.order_no || ': Rs.' || ROUND(COALESCE(v_po.balance_amount, v_po.total), 2)
    );
  END LOOP;

  IF v_count <> array_length(p_preorder_ids, 1) THEN
    RAISE EXCEPTION 'One or more pre-orders were not found.';
  END IF;

  v_combined_order_no := array_to_string(v_order_nos, ' / ');
  v_combined_pin := array_to_string(v_pins, ' / ');

  -- Build consolidated item list (aggregated by product_id against live selling_price)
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
      RAISE EXCEPTION 'Merged pre-order must have at least one item.';
    END IF;
  ELSE
    WITH grouped AS (
      SELECT
        pi.product_id,
        SUM(pi.quantity)::INTEGER AS total_qty,
        ROUND(SUM(GREATEST(0, (COALESCE(pr.selling_price, pi.mrp) - pi.unit_price) * pi.quantity)), 2) AS total_disc,
        ROUND(SUM(pi.unit_price * pi.quantity), 2) AS total_net
      FROM public.preorder_items pi
      LEFT JOIN public.products pr ON pr.id = pi.product_id
      WHERE pi.preorder_id = ANY(p_preorder_ids)
      GROUP BY pi.product_id
    )
    SELECT
      jsonb_agg(jsonb_build_object(
        'product_id', product_id,
        'quantity', total_qty,
        'item_discount_amount', total_disc
      )),
      COALESCE(SUM(total_net), 0)
    INTO v_items_json, v_base_subtotal
    FROM grouped;

    IF v_items_json IS NULL OR jsonb_array_length(v_items_json) = 0 THEN
      RAISE EXCEPTION 'Merged pre-orders have no items.';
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
  v_advance := ROUND(v_advance, 2);
  v_balance_due := GREATEST(0, ROUND(v_final_total - v_advance, 2));

  -- Combine total advance (UPI) + pickup balance so full 100% revenue is recorded cleanly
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

  v_breakdown_str := array_to_string(v_breakdown_parts, ' + ') || ' = Rs.' || v_balance_due;
  v_note := 'Merged Pre-Orders ' || v_combined_order_no || ' (PIN ' || v_combined_pin || ')';
  IF p_edited_items IS NOT NULL OR v_extra_disc > 0 THEN
    v_note := v_note || ' [Edited at Pickup]';
  END IF;
  v_note := v_note || ' · Breakdown: ' || v_breakdown_str;
  IF v_advance > 0 THEN
    v_note := v_note || ' · Total Advance Paid: Rs.' || v_advance;
  END IF;

  v_disc_reason := 'Merged Pre-Orders (' || v_combined_order_no || ')';
  IF v_extra_disc > 0 AND NULLIF(TRIM(COALESCE(p_extra_discount_reason, '')), '') IS NOT NULL THEN
    v_disc_reason := v_disc_reason || ' + ' || TRIM(p_extra_discount_reason);
  ELSIF v_extra_disc > 0 THEN
    v_disc_reason := v_disc_reason || ' + Pickup Discount';
  END IF;

  v_sale_res := public.complete_sale(
    p_items => v_items_json,
    p_payment_mode => p_payment_mode,
    p_customer_id => NULL,
    p_customer_name => v_first_po.customer_name,
    p_customer_phone => v_first_po.customer_phone,
    p_customer_email => COALESCE(v_first_po.customer_email, ''),
    p_is_walk_in => FALSE,
    p_is_quick_pay => FALSE,
    p_quick_pay_amount => 0,
    p_discount_amount => v_extra_disc,
    p_discount_reason => v_disc_reason,
    p_coupon_id => NULL,
    p_coupon_code => NULL,
    p_discount_approved_by => NULL,
    p_notes => v_note,
    p_client_offline_id => COALESCE(p_client_offline_id, 'merged-preorder-' || v_first_po.id::TEXT),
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
  SET preorder_id = v_first_po.id, source = 'preorder'
  WHERE id = v_invoice_id;

  UPDATE public.preorders
  SET status = 'picked_up',
      approval_status = 'COMPLETED',
      invoice_id = v_invoice_id,
      updated_at = NOW()
  WHERE id = ANY(p_preorder_ids);

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_sale_res->>'invoice_number',
    'preorder_id', v_first_po.id,
    'order_no', v_combined_order_no,
    'pickup_code', v_combined_pin,
    'final_total', v_final_total,
    'advance_paid', v_advance,
    'balance_collected', v_balance_due
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.complete_merged_preorder_pickup(
  UUID[], TEXT, JSONB, UUID, TEXT, TEXT, JSONB, NUMERIC, TEXT
) TO authenticated;
