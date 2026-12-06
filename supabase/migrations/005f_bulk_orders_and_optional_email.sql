-- ============================================================================
-- Migration 005f: Optional Email Everywhere + Bulk / Special Home-Delivery Orders
-- 1. Adds delivery_address & is_bulk_order columns to public.preorders
-- 2. Makes customer_email optional in submit_jingle_rock_preorder() and
--    submit_razorpay_verified_preorder()
-- 3. Adds admin_create_bulk_preorder() RPC (auto-calculates prices, saves
--    address, marks verified/APPROVED directly for cash/direct UPI payments)
-- 4. Exposes delivery_address & is_bulk_order in find_preorder()
-- ============================================================================

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS delivery_address TEXT,
  ADD COLUMN IF NOT EXISTS is_bulk_order BOOLEAN NOT NULL DEFAULT FALSE;

-- Admin RPC: Create Bulk / Special / Home Delivery Order (verified directly by Admin)
CREATE OR REPLACE FUNCTION public.admin_create_bulk_preorder(
  p_items JSONB,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT DEFAULT NULL,
  p_delivery_address TEXT DEFAULT NULL,
  p_pickup_date DATE DEFAULT DATE '2026-12-18',
  p_discount_percent NUMERIC DEFAULT 10,
  p_advance_paid NUMERIC DEFAULT 0,
  p_payment_note TEXT DEFAULT 'Direct Payment (Verified by Admin)',
  p_notes TEXT DEFAULT NULL,
  p_is_bulk BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := TRIM(COALESCE(p_customer_name, ''));
  v_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '\D', '', 'g');
  v_email TEXT := NULLIF(LOWER(TRIM(COALESCE(p_customer_email, ''))), '');
  v_addr TEXT := NULLIF(TRIM(COALESCE(p_delivery_address, '')), '');
  v_elem JSONB;
  v_prod public.products%ROWTYPE;
  v_qty INTEGER;
  v_disc_pct NUMERIC(5,2) := GREATEST(0, LEAST(100, COALESCE(p_discount_percent, 0)));
  v_subtotal NUMERIC(10,2) := 0;
  v_disc_amt NUMERIC(10,2) := 0;
  v_total NUMERIC(10,2) := 0;
  v_advance NUMERIC(10,2) := GREATEST(0, ROUND(COALESCE(p_advance_paid, 0), 2));
  v_balance NUMERIC(10,2) := 0;
  v_adv_pct NUMERIC(5,2) := 0;
  v_line_total NUMERIC(10,2);
  v_seq BIGINT;
  v_order_no TEXT;
  v_pin TEXT;
  v_token TEXT := encode(extensions.gen_random_bytes(16), 'hex');
  v_po_id UUID;
  v_attempts INTEGER := 0;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;
  IF LENGTH(v_name) < 2 THEN
    RAISE EXCEPTION 'Please enter customer name.';
  END IF;
  IF LENGTH(v_phone) <> 10 THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit mobile number.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Please add at least one item.';
  END IF;

  LOOP
    v_attempts := v_attempts + 1;
    v_pin := LPAD((floor(random() * 9000) + 1000)::INTEGER::TEXT, 4, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.preorders
      WHERE pickup_code = v_pin AND status IN ('booked', 'ready')
    ) OR v_attempts >= 40;
  END LOOP;

  CREATE TEMP TABLE IF NOT EXISTS _tmp_bulk_items (
    product_id UUID,
    product_name TEXT,
    weight_size TEXT,
    qty INTEGER,
    mrp NUMERIC(10,2),
    unit_price NUMERIC(10,2),
    line_total NUMERIC(10,2)
  ) ON COMMIT DROP;
  TRUNCATE _tmp_bulk_items;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := COALESCE((v_elem->>'quantity')::INTEGER, 0);
    IF v_qty < 1 THEN CONTINUE; END IF;
    SELECT * INTO v_prod
    FROM public.products
    WHERE id = (v_elem->>'product_id')::UUID;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected product not found.';
    END IF;

    v_line_total := ROUND(v_prod.selling_price * v_qty, 2);
    v_subtotal := ROUND(v_subtotal + v_line_total, 2);

    INSERT INTO _tmp_bulk_items VALUES (
      v_prod.id,
      v_prod.name,
      COALESCE(v_prod.weight_size, ''),
      v_qty,
      v_prod.selling_price,
      ROUND(v_prod.selling_price * (1 - v_disc_pct / 100.0), 2),
      ROUND(ROUND(v_prod.selling_price * (1 - v_disc_pct / 100.0), 2) * v_qty, 2)
    );
  END LOOP;

  v_disc_amt := ROUND(v_subtotal * (v_disc_pct / 100.0), 2);
  v_total := ROUND(v_subtotal - v_disc_amt, 2);
  v_advance := LEAST(v_advance, v_total);
  v_balance := GREATEST(0, ROUND(v_total - v_advance, 2));
  IF v_total > 0 THEN
    v_adv_pct := ROUND((v_advance / v_total) * 100.0, 2);
  END IF;

  v_seq := nextval('public.preorder_number_seq');
  v_order_no := (CASE WHEN p_is_bulk THEN 'BLK-' ELSE 'JR-' END) || LPAD(v_seq::TEXT, 4, '0');

  INSERT INTO public.preorders (
    order_no, pickup_code, public_token, source,
    customer_name, customer_phone, customer_email,
    delivery_address, is_bulk_order,
    pickup_date, pickup_slot, notes,
    status, approval_status, approved_at, approved_by,
    discount_percent, subtotal, discount_amount, total,
    advance_percent, advance_amount, balance_amount,
    upi_txn_id
  ) VALUES (
    v_order_no, v_pin, v_token, 'staff',
    v_name, v_phone, v_email,
    v_addr, COALESCE(p_is_bulk, TRUE),
    COALESCE(p_pickup_date, DATE '2026-12-18'),
    CASE WHEN v_addr IS NOT NULL THEN 'Home Delivery / Bulk' ELSE 'Jingle Rock 2026 (St. John''s)' END,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    'ready', 'APPROVED', NOW(), auth.uid(),
    v_disc_pct, v_subtotal, v_disc_amt, v_total,
    v_adv_pct, v_advance, v_balance,
    NULLIF(TRIM(COALESCE(p_payment_note, '')), '')
  )
  RETURNING id INTO v_po_id;

  INSERT INTO public.preorder_items (
    preorder_id, product_id, product_name, weight_size,
    quantity, mrp, unit_price, line_total
  )
  SELECT
    v_po_id, product_id, product_name, weight_size,
    qty, mrp, unit_price, line_total
  FROM _tmp_bulk_items;

  RETURN jsonb_build_object(
    'id', v_po_id,
    'order_no', v_order_no,
    'pickup_code', v_pin,
    'total', v_total,
    'advance_amount', v_advance,
    'balance_amount', v_balance
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_create_bulk_preorder(JSONB, TEXT, TEXT, TEXT, TEXT, DATE, NUMERIC, NUMERIC, TEXT, TEXT, BOOLEAN) TO authenticated;

-- Make email optional in submit_razorpay_verified_preorder()
CREATE OR REPLACE FUNCTION public.submit_razorpay_verified_preorder(
  p_items JSONB,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT,
  p_razorpay_order_id TEXT,
  p_razorpay_payment_id TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := TRIM(COALESCE(p_customer_name, ''));
  v_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '\D', '', 'g');
  v_email TEXT := NULLIF(LOWER(TRIM(COALESCE(p_customer_email, ''))), '');
  v_rzp_order TEXT := TRIM(COALESCE(p_razorpay_order_id, ''));
  v_rzp_pay TEXT := TRIM(COALESCE(p_razorpay_payment_id, ''));
  v_existing public.preorders%ROWTYPE;
  v_elem JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_prod public.products%ROWTYPE;
  v_disc_pct NUMERIC(5,2) := 10;
  v_adv_pct NUMERIC(5,2) := 20;
  v_subtotal NUMERIC(10,2) := 0;
  v_disc_amt NUMERIC(10,2) := 0;
  v_total NUMERIC(10,2) := 0;
  v_advance NUMERIC(10,2) := 0;
  v_balance NUMERIC(10,2) := 0;
  v_line_total NUMERIC(10,2);
  v_seq BIGINT;
  v_order_no TEXT;
  v_pin TEXT;
  v_token TEXT := encode(extensions.gen_random_bytes(16), 'hex');
  v_po_id UUID;
  v_attempts INTEGER := 0;
  v_items_out JSONB := '[]'::jsonb;
BEGIN
  IF v_rzp_order = '' OR v_rzp_pay = '' THEN
    RAISE EXCEPTION 'Missing Razorpay payment verification details.';
  END IF;

  SELECT * INTO v_existing
  FROM public.preorders
  WHERE razorpay_payment_id = v_rzp_pay
  LIMIT 1;

  IF FOUND THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'sku', COALESCE(pr.sku, ''),
      'product_name', pi.product_name,
      'size_label', COALESCE(pi.weight_size, ''),
      'qty', pi.quantity,
      'unit_price', pi.mrp,
      'line_total', pi.line_total
    )), '[]'::jsonb)
    INTO v_items_out
    FROM public.preorder_items pi
    LEFT JOIN public.products pr ON pr.id = pi.product_id
    WHERE pi.preorder_id = v_existing.id;

    RETURN jsonb_build_object(
      'id', v_existing.id,
      'order_id', v_existing.order_no,
      'pickup_pin', v_existing.pickup_code,
      'customer_name', v_existing.customer_name,
      'customer_phone', v_existing.customer_phone,
      'customer_email', COALESCE(v_existing.customer_email, ''),
      'subtotal', v_existing.subtotal,
      'discount_percent', v_existing.discount_percent,
      'discount_amount', v_existing.discount_amount,
      'total', v_existing.total,
      'advance_percent', v_existing.advance_percent,
      'advance_amount', v_existing.advance_amount,
      'balance_amount', COALESCE(v_existing.balance_amount, v_existing.total),
      'approval_status', v_existing.approval_status,
      'razorpay_payment_id', v_existing.razorpay_payment_id,
      'items', v_items_out
    );
  END IF;

  IF LENGTH(v_name) < 2 THEN
    RAISE EXCEPTION 'Please enter your full name.';
  END IF;
  IF LENGTH(v_phone) <> 10 THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit mobile number.';
  END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN
    RAISE EXCEPTION 'Please enter a valid email address (or leave it blank).';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Cart cannot be empty.';
  END IF;

  LOOP
    v_attempts := v_attempts + 1;
    v_pin := LPAD((floor(random() * 9000) + 1000)::INTEGER::TEXT, 4, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.preorders
      WHERE pickup_code = v_pin AND status IN ('booked', 'ready')
    ) OR v_attempts >= 40;
  END LOOP;

  CREATE TEMP TABLE IF NOT EXISTS _tmp_rzp_items (
    product_id UUID,
    sku TEXT,
    product_name TEXT,
    weight_size TEXT,
    qty INTEGER,
    mrp NUMERIC(10,2),
    unit_price NUMERIC(10,2),
    line_total NUMERIC(10,2)
  ) ON COMMIT DROP;
  TRUNCATE _tmp_rzp_items;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_sku := UPPER(TRIM(COALESCE(v_elem->>'sku', '')));
    v_qty := COALESCE((v_elem->>'qty')::INTEGER, 0);
    IF v_qty < 1 OR v_qty > 50 THEN
      RAISE EXCEPTION 'Invalid quantity for %.', v_sku;
    END IF;

    SELECT * INTO v_prod FROM public.products WHERE UPPER(sku) = v_sku AND is_active = TRUE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product % is unavailable.', v_sku;
    END IF;

    v_line_total := ROUND(v_prod.selling_price * v_qty, 2);
    v_subtotal := ROUND(v_subtotal + v_line_total, 2);

    INSERT INTO _tmp_rzp_items VALUES (
      v_prod.id,
      v_prod.sku,
      v_prod.name,
      COALESCE(v_prod.weight_size, ''),
      v_qty,
      v_prod.selling_price,
      ROUND(v_prod.selling_price * (1 - v_disc_pct / 100.0), 2),
      v_line_total
    );
  END LOOP;

  v_disc_amt := ROUND(v_subtotal * (v_disc_pct / 100.0), 2);
  v_total := ROUND(v_subtotal - v_disc_amt, 2);
  v_advance := CEIL(v_total * (v_adv_pct / 100.0));
  v_balance := ROUND(v_total - v_advance, 2);

  v_seq := nextval('public.preorder_number_seq');
  v_order_no := 'JR-' || LPAD(v_seq::TEXT, 4, '0');

  INSERT INTO public.preorders (
    order_no, pickup_code, public_token, source,
    customer_name, customer_phone, customer_email,
    pickup_date, pickup_slot, notes,
    status, approval_status, approved_at,
    discount_percent, subtotal, discount_amount, total,
    advance_percent, advance_amount, balance_amount,
    upi_txn_id, razorpay_order_id, razorpay_payment_id
  ) VALUES (
    v_order_no, v_pin, v_token, 'web',
    v_name, v_phone, v_email,
    DATE '2026-12-18', 'Jingle Rock 2026 (St. John''s)', NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    'ready', 'APPROVED', NOW(),
    v_disc_pct, v_subtotal, v_disc_amt, v_total,
    v_adv_pct, v_advance, v_balance,
    v_rzp_pay, v_rzp_order, v_rzp_pay
  )
  RETURNING id INTO v_po_id;

  INSERT INTO public.preorder_items (
    preorder_id, product_id, product_name, weight_size,
    quantity, mrp, unit_price, line_total
  )
  SELECT
    v_po_id, product_id, product_name, weight_size,
    qty, mrp, unit_price, ROUND(unit_price * qty, 2)
  FROM _tmp_rzp_items;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', sku,
    'product_name', product_name,
    'size_label', weight_size,
    'qty', qty,
    'unit_price', mrp,
    'line_total', ROUND(unit_price * qty, 2)
  )), '[]'::jsonb)
  INTO v_items_out
  FROM _tmp_rzp_items;

  RETURN jsonb_build_object(
    'id', v_po_id,
    'order_id', v_order_no,
    'pickup_pin', v_pin,
    'customer_name', v_name,
    'customer_phone', v_phone,
    'customer_email', COALESCE(v_email, ''),
    'subtotal', v_subtotal,
    'discount_percent', v_disc_pct,
    'discount_amount', v_disc_amt,
    'total', v_total,
    'advance_percent', v_adv_pct,
    'advance_amount', v_advance,
    'balance_amount', v_balance,
    'approval_status', 'APPROVED',
    'razorpay_payment_id', v_rzp_pay,
    'items', v_items_out
  );
END;
$$;

-- Expose delivery_address & is_bulk_order in find_preorder()
CREATE OR REPLACE FUNCTION public.find_preorder(p_query TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_admin BOOLEAN := public.is_admin();
  v_rows JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id, p.order_no, p.pickup_code, p.public_token, p.source,
      p.customer_name,
      CASE
        WHEN v_admin THEN p.customer_phone
        WHEN LENGTH(p.customer_phone) >= 4 THEN 'XXXXXX' || RIGHT(p.customer_phone, 4)
        ELSE 'XXXX'
      END AS customer_phone,
      CASE WHEN v_admin THEN p.customer_email ELSE NULL END AS customer_email,
      p.delivery_address,
      p.is_bulk_order,
      p.pickup_date, p.pickup_slot, p.message_on_cake, p.notes,
      p.status, p.approval_status,
      p.discount_percent, p.subtotal, p.discount_amount, p.total,
      p.advance_percent, p.advance_amount,
      COALESCE(p.balance_amount, p.total) AS balance_amount,
      p.whatsapp_confirmed_sent_at,
      p.reminder_sent_at,
      p.invoice_id, p.created_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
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
        )), '[]'::jsonb)
        FROM public.preorder_items pi
        WHERE pi.preorder_id = p.id
      ) AS items
    FROM public.preorders p
    WHERE p.approval_status = 'APPROVED'
      AND (
        v_q = ''
        OR LOWER(p.order_no) LIKE '%' || v_q || '%'
        OR LOWER(p.pickup_code) = v_q
        OR LOWER(p.pickup_code) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_name) LIKE '%' || v_q || '%'
        OR (v_admin AND p.customer_phone LIKE '%' || v_q || '%')
        OR p.public_token = v_q
      )
    ORDER BY
      CASE WHEN p.status IN ('booked', 'ready') THEN 0 ELSE 1 END,
      p.pickup_date ASC,
      p.created_at DESC
    LIMIT 100
  ) t;

  RETURN v_rows;
END;
$$;
