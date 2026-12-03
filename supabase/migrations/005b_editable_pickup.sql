-- ============================================================================
-- Migration 005b: Editable Pre-Order at Pickup (Add/Remove Items + Discounts)
-- Extends complete_preorder_pickup() with optional edited items & extra bill
-- discount while automatically adjusting against the 20% advance already paid.
-- ============================================================================

DROP FUNCTION IF EXISTS public.complete_preorder_pickup(UUID, TEXT, JSONB, UUID, TEXT, TEXT);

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
  v_items_net NUMERIC(10,2) := 0;
  v_extra_disc NUMERIC(10,2) := GREATEST(0, ROUND(COALESCE(p_extra_discount_amount, 0), 2));
  v_final_total NUMERIC(10,2) := 0;
  v_advance NUMERIC(10,2) := 0;
  v_balance_due NUMERIC(10,2) := 0;
  v_note TEXT;
  v_pay_sum NUMERIC(10,2) := 0;
  v_full_payments JSONB;
  v_elem JSONB;
  v_prod public.products%ROWTYPE;
  v_qty INTEGER;
  v_item_disc NUMERIC(10,2);
  v_disc_reason TEXT;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;

  IF v_po.approval_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Pre-order % is not approved for pickup (status: %).', v_po.order_no, v_po.approval_status;
  END IF;

  IF v_po.status = 'picked_up' THEN
    RAISE EXCEPTION 'Pre-order % has already been picked up.', v_po.order_no;
  END IF;

  IF p_edited_items IS NOT NULL AND jsonb_array_length(p_edited_items) > 0 THEN
    v_items_json := '[]'::jsonb;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_edited_items)
    LOOP
      v_qty := COALESCE((v_elem->>'quantity')::INTEGER, 0);
      IF v_qty <= 0 THEN
        CONTINUE;
      END IF;
      SELECT * INTO v_prod
      FROM public.products
      WHERE id = (v_elem->>'product_id')::UUID;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found for pickup item.';
      END IF;
      v_item_disc := GREATEST(0, ROUND(COALESCE((v_elem->>'item_discount_amount')::NUMERIC, 0), 2));
      v_item_disc := LEAST(v_item_disc, ROUND(v_prod.selling_price * v_qty, 2));
      v_items_net := ROUND(v_items_net + (v_prod.selling_price * v_qty - v_item_disc), 2);
      v_items_json := v_items_json || jsonb_build_array(jsonb_build_object(
        'product_id', v_prod.id,
        'quantity', v_qty,
        'item_discount_amount', v_item_disc
      ));
    END LOOP;

    IF jsonb_array_length(v_items_json) = 0 THEN
      RAISE EXCEPTION 'At least one item is required to complete pickup.';
    END IF;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id', pi.product_id,
      'quantity', pi.quantity,
      'item_discount_amount', ROUND((pi.mrp - pi.unit_price) * pi.quantity, 2)
    )), '[]'::jsonb)
    INTO v_items_json
    FROM public.preorder_items pi
    WHERE pi.preorder_id = v_po.id;

    v_items_net := v_po.total;
  END IF;

  v_extra_disc := LEAST(v_extra_disc, v_items_net);
  v_final_total := GREATEST(0, ROUND(v_items_net - v_extra_disc, 2));
  v_advance := GREATEST(0, ROUND(COALESCE(v_po.advance_amount, 0), 2));
  v_balance_due := GREATEST(0, ROUND(v_final_total - v_advance, 2));

  -- Build full payments array: include advance already received via UPI + balance collected now
  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    SELECT COALESCE(SUM(ROUND((elem->>'amount')::NUMERIC, 2)), 0)
    INTO v_pay_sum
    FROM jsonb_array_elements(p_payments) AS elem;

    IF ABS(v_pay_sum - v_balance_due) > 0.01 AND ABS(v_pay_sum - v_final_total) > 0.01 THEN
      RAISE EXCEPTION 'PAYMENT_MISMATCH: Expected balance Rs.% (got Rs.%).', v_balance_due, v_pay_sum;
    END IF;

    IF v_advance > 0 AND ABS(v_pay_sum - v_balance_due) <= 0.01 THEN
      v_full_payments := p_payments || jsonb_build_array(
        jsonb_build_object('mode', 'UPI', 'amount', LEAST(v_advance, v_final_total))
      );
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

GRANT EXECUTE ON FUNCTION public.complete_preorder_pickup(UUID, TEXT, JSONB, UUID, TEXT, TEXT, JSONB, NUMERIC, TEXT) TO authenticated;
