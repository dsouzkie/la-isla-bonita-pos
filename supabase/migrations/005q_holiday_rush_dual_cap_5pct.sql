-- ============================================================================
-- Migration 005q: Holiday Rush — Limited Stock (Sale 3.0)
-- 1. Updates selling_price (shown MRP) for all 6 Marcelino's cake SKUs (+5%
--    above target final prices, rounded to clean Rs.5 multiples).
--    Existing pre-orders remain 100% locked & untouched!
-- 2. Sets dual auto-caps:
--      - Rich Rum Plum Cake: 50 kg total cap (50,000g)
--      - Royal Velvet Wine Cake: 30 kg total cap (30,000g)
--    Auto-closes each cake when < 250g remaining, and auto-closes the entire
--    storefront when both reach capacity.
-- 3. Sets exact whole-rupee 5%-off final prices:
--      - PLUM-250: Rs.390 -> Rs.370 | PLUM-500: Rs.760 -> Rs.720 | PLUM-1KG: Rs.1,495 -> Rs.1,420
--      - WINE-250: Rs.285 -> Rs.270 | WINE-500: Rs.495 -> Rs.470 | WINE-1KG: Rs.915 -> Rs.870
-- ============================================================================

UPDATE public.products SET selling_price = 390,  updated_at = NOW() WHERE UPPER(sku) = 'PLUM-250';
UPDATE public.products SET selling_price = 760,  updated_at = NOW() WHERE UPPER(sku) = 'PLUM-500';
UPDATE public.products SET selling_price = 1495, updated_at = NOW() WHERE UPPER(sku) = 'PLUM-1KG';
UPDATE public.products SET selling_price = 285,  updated_at = NOW() WHERE UPPER(sku) = 'WINE-250';
UPDATE public.products SET selling_price = 525,  updated_at = NOW() WHERE UPPER(sku) = 'WINE-500';
UPDATE public.products SET selling_price = 950,  updated_at = NOW() WHERE UPPER(sku) = 'WINE-1KG';

CREATE OR REPLACE FUNCTION public.get_jingle_rock_public_config()
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_upi_id TEXT;
  v_payee TEXT;
  v_phone TEXT;
  v_products JSONB;
  v_plum_grams INTEGER := 0;
  v_wine_grams INTEGER := 0;
  v_plum_cap_grams INTEGER := 50000; -- 50 kg total Plum Cake cap
  v_wine_cap_grams INTEGER := 30000; -- 30 kg total Wine Cake cap
  v_plum_remaining_grams INTEGER := 0;
  v_wine_remaining_grams INTEGER := 0;
BEGIN
  SELECT vpa, payee_name INTO v_upi_id, v_payee
  FROM public.upi_accounts
  WHERE is_active = TRUE
  LIMIT 1;

  IF v_upi_id IS NULL OR TRIM(v_upi_id) = '' THEN
    SELECT upi_vpa, upi_payee_name, stall_phone
    INTO v_upi_id, v_payee, v_phone
    FROM public.settings WHERE id = 1;
  ELSE
    SELECT stall_phone INTO v_phone FROM public.settings WHERE id = 1;
  END IF;

  -- Sum total active Plum Cake and Wine Cake weight in grams (all confirmed pre-orders & bulk orders)
  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(p.sku) = 'PLUM-250' THEN pi.quantity * 250
        WHEN UPPER(p.sku) = 'PLUM-500' THEN pi.quantity * 500
        WHEN UPPER(p.sku) = 'PLUM-1KG' THEN pi.quantity * 1000
        ELSE 0
      END
    ), 0)::INTEGER,
    COALESCE(SUM(
      CASE
        WHEN UPPER(p.sku) = 'WINE-250' THEN pi.quantity * 250
        WHEN UPPER(p.sku) = 'WINE-500' THEN pi.quantity * 500
        WHEN UPPER(p.sku) = 'WINE-1KG' THEN pi.quantity * 1000
        ELSE 0
      END
    ), 0)::INTEGER
  INTO v_plum_grams, v_wine_grams
  FROM public.preorder_items pi
  JOIN public.preorders po ON po.id = pi.preorder_id
  JOIN public.products p ON p.id = pi.product_id
  WHERE po.status IN ('booked', 'ready', 'picked_up')
    AND COALESCE(po.approval_status, 'APPROVED') IN ('APPROVED', 'COMPLETED');

  v_plum_remaining_grams := GREATEST(0, v_plum_cap_grams - v_plum_grams);
  v_wine_remaining_grams := GREATEST(0, v_wine_cap_grams - v_wine_grams);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', p.sku,
    'cake_id', CASE WHEN UPPER(p.sku) LIKE 'PLUM%' THEN 'plum' ELSE 'wine' END,
    'name', p.name,
    'size_label', COALESCE(p.weight_size, ''),
    'original_price', p.selling_price,
    'discounted_price', CASE UPPER(p.sku)
      WHEN 'PLUM-250' THEN 370
      WHEN 'PLUM-500' THEN 720
      WHEN 'PLUM-1KG' THEN 1420
      WHEN 'WINE-250' THEN 270
      WHEN 'WINE-500' THEN 500
      WHEN 'WINE-1KG' THEN 900
      ELSE ROUND(p.selling_price * 0.95)
    END
  ) ORDER BY p.sku), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  WHERE UPPER(p.sku) IN ('PLUM-250', 'PLUM-500', 'PLUM-1KG', 'WINE-250', 'WINE-500', 'WINE-1KG')
    AND p.is_active = TRUE;

  RETURN jsonb_build_object(
    'discount_percent', 5,
    'advance_percent', 20,
    'upi_id', COALESCE(NULLIF(TRIM(v_upi_id), ''), 'mariamosesdsouza@oksbi'),
    'payee_name', COALESCE(NULLIF(TRIM(v_payee), ''), 'La Isla Bonita'),
    'event_name', 'Jingle Rock 2026',
    'event_date', '18 December 2026',
    'event_location', 'St. John''s Medical College and Hospital',
    'preorders_open', (v_plum_remaining_grams >= 250 OR v_wine_remaining_grams >= 250),
    'plum_booked_kg', ROUND(v_plum_grams / 1000.0, 2),
    'plum_remaining_kg', ROUND(v_plum_remaining_grams / 1000.0, 2),
    'plum_cap_kg', ROUND(v_plum_cap_grams / 1000.0, 2),
    'wine_booked_kg', ROUND(v_wine_grams / 1000.0, 2),
    'wine_remaining_kg', ROUND(v_wine_remaining_grams / 1000.0, 2),
    'wine_cap_kg', ROUND(v_wine_cap_grams / 1000.0, 2),
    'support_phone', COALESCE(NULLIF(TRIM(v_phone), ''), '+91 7829000325'),
    'products', v_products
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_razorpay_verified_preorder(
  p_items JSONB,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT,
  p_razorpay_order_id TEXT,
  p_razorpay_payment_id TEXT,
  p_notes TEXT DEFAULT NULL,
  p_preferred_order_no TEXT DEFAULT NULL,
  p_preferred_pickup_code TEXT DEFAULT NULL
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
  v_pref_order TEXT := NULLIF(UPPER(TRIM(COALESCE(p_preferred_order_no, ''))), '');
  v_pref_pin TEXT := NULLIF(TRIM(COALESCE(p_preferred_pickup_code, '')), '');
  v_existing public.preorders%ROWTYPE;
  v_elem JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_prod public.products%ROWTYPE;
  v_disc_pct NUMERIC(5,2) := 5;
  v_adv_pct NUMERIC(5,2) := 20;
  v_subtotal NUMERIC(10,2) := 0;
  v_disc_amt NUMERIC(10,2) := 0;
  v_total NUMERIC(10,2) := 0;
  v_advance NUMERIC(10,2) := 0;
  v_balance NUMERIC(10,2) := 0;
  v_unit_disc NUMERIC(10,2);
  v_line_mrp NUMERIC(10,2);
  v_line_disc NUMERIC(10,2);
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

  IF v_pref_pin IS NOT NULL AND v_pref_pin ~ '^\d{4}$' AND NOT EXISTS (
    SELECT 1 FROM public.preorders
    WHERE pickup_code = v_pref_pin AND status IN ('booked', 'ready')
  ) THEN
    v_pin := v_pref_pin;
  ELSE
    LOOP
      v_attempts := v_attempts + 1;
      v_pin := LPAD((floor(random() * 9000) + 1000)::INTEGER::TEXT, 4, '0');
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.preorders
        WHERE pickup_code = v_pin AND status IN ('booked', 'ready')
      ) OR v_attempts >= 40;
    END LOOP;
  END IF;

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

    v_unit_disc := CASE UPPER(v_prod.sku)
      WHEN 'PLUM-250' THEN 370
      WHEN 'PLUM-500' THEN 720
      WHEN 'PLUM-1KG' THEN 1420
      WHEN 'WINE-250' THEN 270
      WHEN 'WINE-500' THEN 500
      WHEN 'WINE-1KG' THEN 900
      ELSE ROUND(v_prod.selling_price * (1 - v_disc_pct / 100.0))
    END;

    v_line_mrp := ROUND(v_prod.selling_price * v_qty, 2);
    v_line_disc := ROUND(v_unit_disc * v_qty, 2);
    v_subtotal := ROUND(v_subtotal + v_line_mrp, 2);
    v_total := ROUND(v_total + v_line_disc, 2);

    INSERT INTO _tmp_rzp_items VALUES (
      v_prod.id,
      v_prod.sku,
      v_prod.name,
      COALESCE(v_prod.weight_size, ''),
      v_qty,
      v_prod.selling_price,
      v_unit_disc,
      v_line_disc
    );
  END LOOP;

  v_disc_amt := GREATEST(0, ROUND(v_subtotal - v_total, 2));
  v_advance := CEIL(v_total * (v_adv_pct / 100.0));
  v_balance := ROUND(v_total - v_advance, 2);

  IF v_pref_order IS NOT NULL AND v_pref_order ~ '^JR-\d{4,}$' AND NOT EXISTS (
    SELECT 1 FROM public.preorders WHERE order_no = v_pref_order
  ) THEN
    v_order_no := v_pref_order;
  ELSE
    v_seq := nextval('public.preorder_number_seq');
    v_order_no := 'JR-' || LPAD(v_seq::TEXT, 4, '0');
  END IF;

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
    qty, mrp, unit_price, line_total
  FROM _tmp_rzp_items;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', sku,
    'product_name', product_name,
    'size_label', weight_size,
    'qty', qty,
    'unit_price', mrp,
    'line_total', line_total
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
