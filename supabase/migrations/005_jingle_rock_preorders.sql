-- ============================================================================
-- Migration 005: Unified Supabase Jingle Rock 2026 Pre-Orders
-- Connects jingle-rock-preorder/ directly to your existing Supabase POS!
--   - 6 Marcelino's cake SKUs (Plum & Wine x 250g / 500g / 1kg)
--   - Storage bucket `preorder-screenshots` for payment proofs
--   - 10% flat pre-order discount + 20% Festive Reservation Advance (CEIL)
--   - 4-digit unique Pickup PIN
--   - Pending orders stay strictly Admin-only; ONLY APPROVED orders appear
--     in POS -> Pickup Tab (find_preorder)
--   - At Pickup: Team Member enters 4-digit PIN -> balance shows on Customer
--     Display (/display) -> Payment Done deducts live POS stock & creates invoice
-- ============================================================================

-- 1. Extend public.preorders with approval, advance, balance, screenshot & reminder fields
ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'APPROVED'
    CHECK (approval_status IN ('PENDING_VERIFICATION', 'APPROVED', 'REJECTED', 'COMPLETED')),
  ADD COLUMN IF NOT EXISTS advance_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS advance_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS screenshot_url TEXT,
  ADD COLUMN IF NOT EXISTS upi_txn_id TEXT,
  ADD COLUMN IF NOT EXISTS duplicate_flag TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reject_reason TEXT,
  ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;

UPDATE public.preorders
SET balance_amount = GREATEST(0, ROUND(total - COALESCE(advance_amount, 0), 2))
WHERE balance_amount IS NULL;

CREATE SEQUENCE IF NOT EXISTS public.preorder_number_seq START 1;

CREATE INDEX IF NOT EXISTS idx_preorders_approval_status
  ON public.preorders (approval_status, created_at DESC);

-- 2. Ensure the 6 Jingle Rock Marcelino's cake SKUs exist in public.products
--    (products has expression unique indexes on UPPER(TRIM(sku)) and LOWER(TRIM(name)),
--     so each size has a distinct name and uses plain ON CONFLICT DO NOTHING)
INSERT INTO public.products (
  name, sku, category, brand_id, weight_size,
  selling_price, cost_price, stock_qty, low_stock_threshold,
  is_combo, is_active, preorder_enabled
) VALUES
  ('Marcelino''s Signature Rich Rum Plum Cake (250g)', 'PLUM-250', 'Cakes', 'marcelinos', '250g (rectangular loaf/slice)', 350, 171, 0, 5, FALSE, TRUE, TRUE),
  ('Marcelino''s Signature Rich Rum Plum Cake (500g)', 'PLUM-500', 'Cakes', 'marcelinos', '500g (circular)', 700, 326, 0, 5, FALSE, TRUE, TRUE),
  ('Marcelino''s Signature Rich Rum Plum Cake (1kg)', 'PLUM-1KG', 'Cakes', 'marcelinos', '1kg (circular)', 1400, 636, 0, 3, FALSE, TRUE, TRUE),
  ('Marcelino''s Royal Velvet Wine Cake (250g)', 'WINE-250', 'Cakes', 'marcelinos', '250g (rectangular loaf/slice)', 250, 155, 0, 5, FALSE, TRUE, TRUE),
  ('Marcelino''s Royal Velvet Wine Cake (500g)', 'WINE-500', 'Cakes', 'marcelinos', '500g (circular)', 450, 295, 0, 5, FALSE, TRUE, TRUE),
  ('Marcelino''s Royal Velvet Wine Cake (1kg)', 'WINE-1KG', 'Cakes', 'marcelinos', '1kg (circular)', 850, 585, 0, 3, FALSE, TRUE, TRUE)
ON CONFLICT DO NOTHING;

-- 2b. Set mariamosesdsouza@oksbi as the active primary UPI account
UPDATE public.upi_accounts SET is_active = FALSE WHERE is_active = TRUE;

INSERT INTO public.upi_accounts (label, vpa, payee_name, is_active)
SELECT 'La Isla Bonita Primary', 'mariamosesdsouza@oksbi', 'La Isla Bonita', TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.upi_accounts WHERE LOWER(TRIM(vpa)) = 'mariamosesdsouza@oksbi'
);

UPDATE public.upi_accounts
SET is_active = TRUE, payee_name = 'La Isla Bonita'
WHERE LOWER(TRIM(vpa)) = 'mariamosesdsouza@oksbi';

UPDATE public.settings
SET upi_vpa = 'mariamosesdsouza@oksbi', upi_payee_name = 'La Isla Bonita'
WHERE id = 1;

-- 3. Create Supabase Storage bucket for payment screenshots
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'preorder-screenshots',
  'preorder-screenshots',
  TRUE,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "preorder_screenshots_public_read" ON storage.objects;
CREATE POLICY "preorder_screenshots_public_read"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'preorder-screenshots');

DROP POLICY IF EXISTS "preorder_screenshots_public_upload" ON storage.objects;
CREATE POLICY "preorder_screenshots_public_upload"
  ON storage.objects FOR INSERT
  TO anon, authenticated
  WITH CHECK (bucket_id = 'preorder-screenshots');

-- 4. Public config RPC (anon-safe: NEVER returns cost_price or admin data!)
CREATE OR REPLACE FUNCTION public.get_jingle_rock_public_config()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_upi_id TEXT;
  v_payee TEXT;
  v_phone TEXT;
  v_products JSONB;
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

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', p.sku,
    'cake_id', CASE WHEN p.sku LIKE 'PLUM%' THEN 'plum' ELSE 'wine' END,
    'name', p.name,
    'size_label', COALESCE(p.weight_size, ''),
    'original_price', p.selling_price,
    'discounted_price', ROUND(p.selling_price * 0.90, 2)
  ) ORDER BY p.sku), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  WHERE p.sku IN ('PLUM-250', 'PLUM-500', 'PLUM-1KG', 'WINE-250', 'WINE-500', 'WINE-1KG')
    AND p.is_active = TRUE;

  RETURN jsonb_build_object(
    'discount_percent', 10,
    'advance_percent', 20,
    'upi_id', COALESCE(NULLIF(TRIM(v_upi_id), ''), 'mariamosesdsouza@oksbi'),
    'payee_name', COALESCE(NULLIF(TRIM(v_payee), ''), 'La Isla Bonita'),
    'event_name', 'Jingle Rock 2026',
    'event_date', '18 December 2026',
    'event_location', 'St. John''s Medical College and Hospital',
    'preorders_open', TRUE,
    'support_phone', COALESCE(NULLIF(TRIM(v_phone), ''), '+91 7829000325'),
    'products', v_products
  );
END;
$$;

-- 5. Public submission RPC (anon-callable, authoritative 10% off + 20% advance CEIL, 0 stock deduction)
CREATE OR REPLACE FUNCTION public.submit_jingle_rock_preorder(
  p_items JSONB,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT,
  p_notes TEXT DEFAULT NULL,
  p_upi_txn_id TEXT DEFAULT NULL,
  p_screenshot_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := TRIM(COALESCE(p_customer_name, ''));
  v_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_email TEXT := LOWER(TRIM(COALESCE(p_customer_email, '')));
  v_txn TEXT := NULLIF(TRIM(COALESCE(p_upi_txn_id, '')), '');
  v_shot TEXT := NULLIF(TRIM(COALESCE(p_screenshot_url, '')), '');
  v_disc_pct NUMERIC(5,2) := 10;
  v_adv_pct NUMERIC(5,2) := 20;
  v_subtotal NUMERIC(10,2) := 0;
  v_disc_amt NUMERIC(10,2) := 0;
  v_total NUMERIC(10,2) := 0;
  v_advance NUMERIC(10,2) := 0;
  v_balance NUMERIC(10,2) := 0;
  v_item JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_prod public.products%ROWTYPE;
  v_line_total NUMERIC(10,2);
  v_pin TEXT;
  v_try INTEGER := 0;
  v_seq BIGINT;
  v_order_no TEXT;
  v_token TEXT := encode(extensions.gen_random_bytes(16), 'hex');
  v_dup_flag TEXT := NULL;
  v_po_id UUID;
  v_items_out JSONB := '[]'::jsonb;
BEGIN
  IF LENGTH(v_name) < 2 THEN
    RAISE EXCEPTION 'Please enter your full name.';
  END IF;
  IF LENGTH(v_phone) <> 10 THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit phone number.';
  END IF;
  IF v_email = '' OR v_email NOT LIKE '%@%.%' THEN
    RAISE EXCEPTION 'Please enter a valid email address.';
  END IF;
  IF v_shot IS NULL THEN
    RAISE EXCEPTION 'Payment screenshot is required.';
  END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Your cart is empty.';
  END IF;

  -- Check duplicate UTR flag
  IF v_txn IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.preorders
      WHERE LOWER(COALESCE(upi_txn_id, '')) = LOWER(v_txn)
        AND approval_status <> 'REJECTED'
    ) THEN
      v_dup_flag := 'DUPLICATE_UPI_TXN_ID';
    END IF;
  END IF;

  -- Unique 4-digit Pickup PIN across all non-completed orders
  LOOP
    v_try := v_try + 1;
    v_pin := LPAD((FLOOR(1000 + RANDOM() * 9000))::INT::TEXT, 4, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.preorders
      WHERE pickup_code = v_pin
        AND approval_status <> 'COMPLETED'
        AND status NOT IN ('picked_up', 'cancelled')
    );
    IF v_try > 50 THEN
      RAISE EXCEPTION 'Could not generate unique pickup PIN. Please retry.';
    END IF;
  END LOOP;

  -- Validate items & compute authoritative totals
  CREATE TEMP TABLE IF NOT EXISTS _tmp_jr_items (
    product_id UUID,
    sku TEXT,
    product_name TEXT,
    weight_size TEXT,
    qty INTEGER,
    mrp NUMERIC(10,2),
    unit_price NUMERIC(10,2),
    line_total NUMERIC(10,2)
  ) ON COMMIT DROP;
  TRUNCATE _tmp_jr_items;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_sku := UPPER(TRIM(COALESCE(v_item->>'sku', '')));
    v_qty := COALESCE((v_item->>'qty')::INTEGER, 0);
    IF v_qty < 1 OR v_qty > 50 THEN
      RAISE EXCEPTION 'Invalid quantity for %.', v_sku;
    END IF;

    SELECT * INTO v_prod FROM public.products WHERE UPPER(sku) = v_sku AND is_active = TRUE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product % is unavailable.', v_sku;
    END IF;

    v_line_total := ROUND(v_prod.selling_price * v_qty, 2);
    v_subtotal := ROUND(v_subtotal + v_line_total, 2);

    INSERT INTO _tmp_jr_items VALUES (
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
    status, approval_status,
    discount_percent, subtotal, discount_amount, total,
    advance_percent, advance_amount, balance_amount,
    screenshot_url, upi_txn_id, duplicate_flag
  ) VALUES (
    v_order_no, v_pin, v_token, 'web',
    v_name, v_phone, v_email,
    DATE '2026-12-18', 'Jingle Rock 2026', NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    'booked', 'PENDING_VERIFICATION',
    v_disc_pct, v_subtotal, v_disc_amt, v_total,
    v_adv_pct, v_advance, v_balance,
    v_shot, v_txn, v_dup_flag
  )
  RETURNING id INTO v_po_id;

  INSERT INTO public.preorder_items (
    preorder_id, product_id, product_name, weight_size,
    quantity, mrp, unit_price, line_total
  )
  SELECT
    v_po_id, product_id, product_name, weight_size,
    qty, mrp, unit_price, ROUND(unit_price * qty, 2)
  FROM _tmp_jr_items;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', sku,
    'product_name', product_name,
    'size_label', weight_size,
    'qty', qty,
    'unit_price', mrp,
    'line_total', line_total
  )), '[]'::jsonb)
  INTO v_items_out
  FROM _tmp_jr_items;

  RETURN jsonb_build_object(
    'id', v_po_id,
    'order_id', v_order_no,
    'pickup_pin', v_pin,
    'customer_name', v_name,
    'customer_phone', v_phone,
    'customer_email', v_email,
    'subtotal', v_subtotal,
    'discount_percent', v_disc_pct,
    'discount_amount', v_disc_amt,
    'total', v_total,
    'advance_percent', v_adv_pct,
    'advance_amount', v_advance,
    'balance_amount', v_balance,
    'items', v_items_out
  );
END;
$$;

-- 6. Admin-Only Pre-Order Management RPCs
CREATE OR REPLACE FUNCTION public.admin_list_jingle_rock_preorders(
  p_approval_status TEXT DEFAULT NULL,
  p_query TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id,
      p.order_no AS order_id,
      p.created_at,
      p.approval_status AS status,
      p.status AS pickup_status,
      p.pickup_code AS pickup_pin,
      p.customer_name,
      p.customer_phone,
      p.customer_email,
      p.notes,
      p.subtotal,
      p.discount_percent,
      p.discount_amount,
      p.total,
      p.advance_percent,
      p.advance_amount,
      COALESCE(p.balance_amount, p.total) AS balance_amount,
      p.upi_txn_id,
      p.screenshot_url,
      p.duplicate_flag,
      p.reject_reason,
      p.reminder_sent_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'sku', COALESCE(pr.sku, ''),
          'product_id', pi.product_id,
          'product_name', pi.product_name,
          'size_label', COALESCE(pi.weight_size, ''),
          'qty', pi.quantity,
          'unit_price', pi.mrp,
          'line_total', pi.line_total
        )), '[]'::jsonb)
        FROM public.preorder_items pi
        LEFT JOIN public.products pr ON pr.id = pi.product_id
        WHERE pi.preorder_id = p.id
      ) AS items
    FROM public.preorders p
    WHERE (p_approval_status IS NULL OR p.approval_status = p_approval_status)
      AND (
        v_q = ''
        OR LOWER(p.order_no) LIKE '%' || v_q || '%'
        OR LOWER(p.pickup_code) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_name) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_phone) LIKE '%' || v_q || '%'
      )
    ORDER BY p.created_at DESC
    LIMIT 250
  ) t;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_approve_preorder(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;

  UPDATE public.preorders
  SET
    approval_status = 'APPROVED',
    status = 'ready',
    approved_at = NOW(),
    approved_by = auth.uid()
  WHERE id = p_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (auth.uid(), 'approve_preorder', 'preorders', p_id::TEXT, jsonb_build_object('order_no', v_po.order_no));

  RETURN jsonb_build_object('id', p_id, 'order_no', v_po.order_no, 'approval_status', 'APPROVED');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reject_preorder(p_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;

  UPDATE public.preorders
  SET
    approval_status = 'REJECTED',
    status = 'cancelled',
    rejected_at = NOW(),
    reject_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'Payment could not be verified')
  WHERE id = p_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (auth.uid(), 'reject_preorder', 'preorders', p_id::TEXT, jsonb_build_object('order_no', v_po.order_no, 'reason', p_reason));

  RETURN jsonb_build_object('id', p_id, 'order_no', v_po.order_no, 'approval_status', 'REJECTED');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_mark_preorder_reminded(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;
  UPDATE public.preorders SET reminder_sent_at = NOW() WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_preorder_analytics()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_counts JSONB;
  v_rev JSONB;
  v_by_sku JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

  SELECT jsonb_build_object(
    'total', COUNT(*)::INT,
    'pending', COUNT(*) FILTER (WHERE approval_status = 'PENDING_VERIFICATION')::INT,
    'approved', COUNT(*) FILTER (WHERE approval_status = 'APPROVED')::INT,
    'completed', COUNT(*) FILTER (WHERE approval_status = 'COMPLETED' OR status = 'picked_up')::INT,
    'rejected', COUNT(*) FILTER (WHERE approval_status = 'REJECTED')::INT
  ) INTO v_counts
  FROM public.preorders;

  SELECT jsonb_build_object(
    'advances_collected', COALESCE(ROUND(SUM(advance_amount) FILTER (WHERE approval_status IN ('APPROVED', 'COMPLETED')), 2), 0),
    'expected_balance', COALESCE(ROUND(SUM(COALESCE(balance_amount, total)) FILTER (WHERE approval_status = 'APPROVED'), 2), 0),
    'total_expected', COALESCE(ROUND(SUM(total) FILTER (WHERE approval_status IN ('APPROVED', 'COMPLETED')), 2), 0)
  ) INTO v_rev
  FROM public.preorders;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_by_sku
  FROM (
    SELECT
      pr.sku,
      pr.name,
      COALESCE(pr.weight_size, '') AS size_label,
      pr.stock_qty,
      COALESCE(SUM(pi.quantity) FILTER (WHERE po.approval_status = 'APPROVED'), 0)::INT AS committed,
      COALESCE(SUM(pi.quantity) FILTER (WHERE po.approval_status IN ('APPROVED', 'COMPLETED')), 0)::INT AS units,
      COALESCE(ROUND(SUM(pi.line_total) FILTER (WHERE po.approval_status IN ('APPROVED', 'COMPLETED')), 2), 0) AS revenue,
      COALESCE(ROUND(SUM(pi.quantity * COALESCE(pr.cost_price, 0)) FILTER (WHERE po.approval_status IN ('APPROVED', 'COMPLETED')), 2), 0) AS cost,
      COALESCE(ROUND(SUM(pi.line_total - pi.quantity * COALESCE(pr.cost_price, 0)) FILTER (WHERE po.approval_status IN ('APPROVED', 'COMPLETED')), 2), 0) AS profit
    FROM public.products pr
    LEFT JOIN public.preorder_items pi ON pi.product_id = pr.id
    LEFT JOIN public.preorders po ON po.id = pi.preorder_id
    WHERE pr.sku IN ('PLUM-250', 'PLUM-500', 'PLUM-1KG', 'WINE-250', 'WINE-500', 'WINE-1KG')
    GROUP BY pr.sku, pr.name, pr.weight_size, pr.stock_qty, pr.cost_price
    ORDER BY pr.sku
  ) t;

  RETURN jsonb_build_object(
    'counts', v_counts,
    'revenue', v_rev,
    'by_sku', v_by_sku
  );
END;
$$;

-- 7. Update find_preorder(): STRICTLY APPROVED orders ONLY for POS Pickup Tab!
--    Masks customer_phone for non-admin team members.
CREATE OR REPLACE FUNCTION public.find_preorder(p_query TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_is_admin BOOLEAN := public.is_admin();
  v_rows JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id,
      p.order_no,
      p.pickup_code,
      p.public_token,
      p.source,
      p.customer_name,
      CASE
        WHEN v_is_admin THEN p.customer_phone
        WHEN LENGTH(regexp_replace(COALESCE(p.customer_phone, ''), '[^0-9]', '', 'g')) >= 4
          THEN '******' || RIGHT(regexp_replace(p.customer_phone, '[^0-9]', '', 'g'), 4)
        ELSE '******'
      END AS customer_phone,
      p.customer_email,
      p.pickup_date,
      p.pickup_slot,
      p.message_on_cake,
      p.notes,
      p.status,
      p.approval_status,
      p.discount_percent,
      p.subtotal,
      p.discount_amount,
      p.total,
      p.advance_percent,
      p.advance_amount,
      COALESCE(p.balance_amount, p.total) AS balance_amount,
      p.invoice_id,
      p.created_at,
      (
        SELECT COALESCE(jsonb_agg(row_to_json(pi)), '[]'::jsonb)
        FROM public.preorder_items pi
        WHERE pi.preorder_id = p.id
      ) AS items
    FROM public.preorders p
    WHERE p.approval_status = 'APPROVED'
      AND p.status IN ('booked', 'ready')
      AND (
        v_q = ''
        OR LOWER(p.pickup_code) = v_q
        OR LOWER(p.order_no) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_name) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_phone) LIKE '%' || v_q || '%'
      )
    ORDER BY p.pickup_date ASC, p.created_at ASC
    LIMIT 60
  ) t;

  RETURN v_rows;
END;
$$;

-- 8. Update complete_preorder_pickup(): requires APPROVED, collects remaining balance,
--    deducts live POS stock, writes invoice + payments + ledger + marks COMPLETED!
CREATE OR REPLACE FUNCTION public.complete_preorder_pickup(
  p_preorder_id UUID,
  p_payment_mode TEXT,
  p_payments JSONB DEFAULT NULL,
  p_upi_account_id UUID DEFAULT NULL,
  p_payment_ref TEXT DEFAULT NULL,
  p_client_offline_id TEXT DEFAULT NULL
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
  v_balance_due NUMERIC(10,2);
  v_note TEXT;
  v_pay_sum NUMERIC(10,2) := 0;
  v_full_payments JSONB;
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

  v_balance_due := COALESCE(v_po.balance_amount, v_po.total);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id', pi.product_id,
    'quantity', pi.quantity,
    'item_discount_amount', ROUND((pi.mrp - pi.unit_price) * pi.quantity, 2)
  )), '[]'::jsonb)
  INTO v_items_json
  FROM public.preorder_items pi
  WHERE pi.preorder_id = v_po.id;

  -- Build full payments array: include advance already received via UPI + balance collected now
  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    SELECT COALESCE(SUM(ROUND((elem->>'amount')::NUMERIC, 2)), 0)
    INTO v_pay_sum
    FROM jsonb_array_elements(p_payments) AS elem;

    IF ABS(v_pay_sum - v_balance_due) > 0.01 AND ABS(v_pay_sum - v_po.total) > 0.01 THEN
      RAISE EXCEPTION 'PAYMENT_MISMATCH: Expected balance Rs.% (got Rs.%).', v_balance_due, v_pay_sum;
    END IF;

    IF COALESCE(v_po.advance_amount, 0) > 0 AND ABS(v_pay_sum - v_balance_due) <= 0.01 THEN
      v_full_payments := p_payments || jsonb_build_array(
        jsonb_build_object('mode', 'UPI', 'amount', v_po.advance_amount)
      );
    ELSE
      v_full_payments := p_payments;
    END IF;
  ELSE
    v_full_payments := NULL;
  END IF;

  v_note := 'Pre-Order ' || v_po.order_no || ' (PIN ' || v_po.pickup_code || ')';
  IF COALESCE(v_po.advance_amount, 0) > 0 THEN
    v_note := v_note || ' · Advance Paid: Rs.' || v_po.advance_amount || ' · Balance Collected: Rs.' || v_balance_due;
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
    p_discount_amount => 0,
    p_discount_reason => 'Pre-order ' || v_po.discount_percent || '% off',
    p_coupon_id => NULL,
    p_coupon_code => NULL,
    p_discount_approved_by => NULL,
    p_notes => v_note,
    p_client_offline_id => COALESCE(p_client_offline_id, 'preorder-' || v_po.id::TEXT),
    p_expected_total => v_po.total,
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
  SET
    status = 'picked_up',
    approval_status = 'COMPLETED',
    invoice_id = v_invoice_id
  WHERE id = v_po.id;

  RETURN v_sale_res;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_jingle_rock_public_config() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_jingle_rock_preorder(JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_jingle_rock_preorders(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_approve_preorder(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_preorder(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_preorder_reminded(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_preorder_analytics() TO authenticated;
GRANT EXECUTE ON FUNCTION public.find_preorder(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_preorder_pickup(UUID, TEXT, JSONB, UUID, TEXT, TEXT) TO authenticated;
