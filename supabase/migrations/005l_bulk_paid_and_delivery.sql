-- ============================================================================
-- Migration 005l: Bulk Paid Invoice Generation (No Stock Deduct Yet) + Delivery Tab
-- 1. Adds delivered_at TIMESTAMPTZ to public.preorders.
-- 2. Adds admin_mark_bulk_paid(p_preorder_id): marks bulk order 100% paid and
--    creates its Final Invoice under the active event immediately (adding to
--    Marcelino's revenue & profit) WITHOUT deducting stock yet.
-- 3. Adds admin_mark_bulk_delivered(p_preorder_id): deducts reserved_pickup_stock
--    (spilling to stock_qty only if needed) and marks the bulk order delivered.
-- 4. Exposes delivered_at in find_preorder().
-- ============================================================================

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.admin_mark_bulk_paid(p_preorder_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_event_id UUID;
  v_inv_id UUID;
  v_inv_no TEXT;
  v_seq INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can mark a bulk order as paid.';
  END IF;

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

  SELECT COALESCE(MAX(
    NULLIF(regexp_replace(invoice_number, '^.*-(\d+)$', '\1'), '')::INTEGER
  ), 0) + 1
  INTO v_seq
  FROM public.invoices
  WHERE invoice_number ~ '^LIB-2026-\d+$';

  v_inv_no := 'LIB-2026-' || LPAD(v_seq::TEXT, 4, '0');

  INSERT INTO public.invoices (
    invoice_number, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    tax_amount, tax_rate, final_total, payment_mode, payment_status,
    notes, created_by, created_by_name, payment_ref, quick_pay_brand_id,
    preorder_id, source, event_id, occurred_at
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
    'UPI',
    'paid',
    'Bulk Order ' || v_po.order_no || COALESCE(' · ' || v_po.delivery_address, ''),
    auth.uid(),
    'Admin',
    'BULK-' || v_po.order_no,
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
    'final_total', v_po.total
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_mark_bulk_paid(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_mark_bulk_delivered(p_preorder_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_item RECORD;
  v_prod public.products%ROWTYPE;
  v_from_reserved INTEGER;
  v_from_normal INTEGER;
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
      v_from_reserved := LEAST(COALESCE(v_prod.reserved_pickup_stock, 0), v_item.quantity);
      v_from_normal := GREATEST(0, v_item.quantity - v_from_reserved);

      UPDATE public.products
      SET reserved_pickup_stock = GREATEST(0, COALESCE(reserved_pickup_stock, 0) - v_from_reserved),
          stock_qty = GREATEST(0, stock_qty - v_from_normal),
          updated_at = NOW()
      WHERE id = v_item.product_id;

      INSERT INTO public.stock_movements (
        product_id, quantity_change, movement_type, reason, performed_by
      ) VALUES (
        v_item.product_id,
        -v_item.quantity,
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
$$;

GRANT EXECUTE ON FUNCTION public.admin_mark_bulk_delivered(UUID) TO authenticated;

-- Expose delivered_at in find_preorder()
CREATE OR REPLACE FUNCTION public.find_preorder(p_query TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_out JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_json ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_out
  FROM (
    SELECT
      po.created_at,
      jsonb_build_object(
        'id', po.id,
        'order_no', po.order_no,
        'pickup_code', po.pickup_code,
        'public_token', po.public_token,
        'source', po.source,
        'customer_name', po.customer_name,
        'customer_phone', po.customer_phone,
        'customer_email', po.customer_email,
        'delivery_address', po.delivery_address,
        'is_bulk_order', COALESCE(po.is_bulk_order, FALSE),
        'pickup_date', po.pickup_date,
        'pickup_slot', po.pickup_slot,
        'message_on_cake', po.message_on_cake,
        'notes', po.notes,
        'status', po.status,
        'approval_status', po.approval_status,
        'discount_percent', po.discount_percent,
        'subtotal', po.subtotal,
        'discount_amount', po.discount_amount,
        'total', po.total,
        'advance_percent', COALESCE(po.advance_percent, 0),
        'advance_amount', COALESCE(po.advance_amount, 0),
        'balance_amount', COALESCE(po.balance_amount, po.total),
        'whatsapp_confirmed_sent_at', po.whatsapp_confirmed_sent_at,
        'reminder_sent_at', po.reminder_sent_at,
        'delivered_at', po.delivered_at,
        'invoice_id', po.invoice_id,
        'created_at', po.created_at,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', pi.id,
            'preorder_id', pi.preorder_id,
            'product_id', pi.product_id,
            'product_name', pi.product_name,
            'weight_size', pi.weight_size,
            'quantity', pi.quantity,
            'mrp', pi.mrp,
            'unit_price', pi.unit_price,
            'line_total', pi.line_total,
            'item_note', pi.item_note
          ))
          FROM public.preorder_items pi
          WHERE pi.preorder_id = po.id
        ), '[]'::jsonb)
      ) AS row_json
    FROM public.preorders po
    WHERE po.approval_status IN ('APPROVED', 'COMPLETED')
      AND (
        v_q = ''
        OR LOWER(po.order_no) LIKE '%' || v_q || '%'
        OR LOWER(po.pickup_code) LIKE '%' || v_q || '%'
        OR LOWER(po.customer_name) LIKE '%' || v_q || '%'
        OR LOWER(po.customer_phone) LIKE '%' || v_q || '%'
      )
  ) sub;

  RETURN v_out;
END;
$$;
