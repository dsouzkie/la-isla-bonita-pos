-- ============================================================================
-- Migration 003h: Cake Pre-orders (Pay-at-Pickup Only, Marcelino's Brand)
-- - Separate public_cake_catalog view + anon RPCs (create, get, cancel)
-- - Never deducts stock at booking; stock deducted ONLY at pickup payment
--   inside complete_sale(..., p_preorder_id).
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS public.preorder_no_seq START 1001;

CREATE TABLE IF NOT EXISTS public.preorders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no TEXT NOT NULL UNIQUE,
  pickup_code TEXT NOT NULL UNIQUE,
  public_token TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('web', 'staff')),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT,
  pickup_date DATE NOT NULL,
  pickup_slot TEXT,
  message_on_cake TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'ready', 'picked_up', 'cancelled', 'no_show')),
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 5,
  subtotal NUMERIC(10,2) NOT NULL,
  discount_amount NUMERIC(10,2) NOT NULL,
  total NUMERIC(10,2) NOT NULL,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_preorders_pickup_date ON public.preorders (pickup_date, status);
CREATE INDEX IF NOT EXISTS idx_preorders_phone ON public.preorders (customer_phone);

CREATE TABLE IF NOT EXISTS public.preorder_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  preorder_id UUID NOT NULL REFERENCES public.preorders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  weight_size TEXT,
  quantity INT NOT NULL CHECK (quantity > 0),
  mrp NUMERIC(10,2) NOT NULL,
  unit_price NUMERIC(10,2) NOT NULL,
  line_total NUMERIC(10,2) NOT NULL,
  item_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_preorder_items_preorder ON public.preorder_items (preorder_id);

ALTER TABLE public.preorders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preorder_items ENABLE ROW LEVEL SECURITY;

-- Staff/Admin authenticated read policies (anon NEVER reads raw tables!)
DROP POLICY IF EXISTS "preorders_active_read" ON public.preorders;
CREATE POLICY "preorders_active_read" ON public.preorders
  FOR SELECT TO authenticated USING (public.is_active_user());

DROP POLICY IF EXISTS "preorder_items_active_read" ON public.preorder_items;
CREATE POLICY "preorder_items_active_read" ON public.preorder_items
  FOR SELECT TO authenticated USING (public.is_active_user());

-- Product pre-order fields
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS preorder_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS preorder_daily_cap INT,
  ADD COLUMN IF NOT EXISTS preorder_mode TEXT NOT NULL DEFAULT 'from_stock'
    CHECK (preorder_mode IN ('from_stock', 'made_to_order'));

-- Enable pre-orders by default for active non-combo Marcelino's products
UPDATE public.products
SET preorder_enabled = TRUE
WHERE brand_id = 'marcelinos' AND is_combo = FALSE AND is_active = TRUE;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS preorder_id UUID REFERENCES public.preorders(id) ON DELETE SET NULL;

-- Pre-order settings
ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS preorder_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS preorder_cutoff_hours INT NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS preorder_min_lead_days INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS preorder_blackout_dates DATE[] DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS preorder_allow_extra_discount BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS preorder_notify_owner BOOLEAN NOT NULL DEFAULT TRUE;

-- Helper: generate human-friendly 6-char pickup code (no 0/O/1/I/L)
CREATE OR REPLACE FUNCTION public.generate_pickup_code()
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  v_chars TEXT := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code TEXT := '';
  v_i INT;
BEGIN
  FOR v_i IN 1..6 LOOP
    v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::INT, 1);
  END LOOP;
  RETURN v_code;
END;
$$;

-- Public catalog view (SECURITY CRITICAL: exposes NO cost_price and NO raw stock_qty!)
CREATE OR REPLACE VIEW public.public_cake_catalog AS
SELECT
  p.id,
  p.name,
  COALESCE(p.weight_size, '') AS weight_size,
  p.selling_price AS mrp,
  ROUND(p.selling_price * (1.0 - (COALESCE(s.preorder_discount_percent, 5) / 100.0)), 2) AS preorder_price,
  COALESCE(s.preorder_discount_percent, 5) AS discount_percent,
  p.image_url,
  p.preorder_mode,
  p.preorder_daily_cap,
  CASE
    WHEN p.preorder_mode = 'made_to_order' THEN TRUE
    ELSE (
      p.stock_qty - COALESCE((
        SELECT SUM(pi.quantity)
        FROM public.preorder_items pi
        JOIN public.preorders po ON po.id = pi.preorder_id
        WHERE pi.product_id = p.id AND po.status IN ('booked', 'ready')
      ), 0)
    ) > 0
  END AS is_available
FROM public.products p
CROSS JOIN (SELECT preorder_discount_percent FROM public.settings WHERE id = 1) s
WHERE p.brand_id = 'marcelinos'
  AND p.preorder_enabled = TRUE
  AND p.is_combo = FALSE
  AND p.is_active = TRUE;

GRANT SELECT ON public.public_cake_catalog TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- Public & Staff RPC: create_preorder() (recomputes prices server-side!)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_preorder(
  p_items JSONB,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT DEFAULT NULL,
  p_pickup_date DATE DEFAULT NULL,
  p_pickup_slot TEXT DEFAULT NULL,
  p_message_on_cake TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_source TEXT DEFAULT 'web',
  p_override_discount_percent NUMERIC DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_clean_name TEXT := TRIM(COALESCE(p_customer_name, ''));
  v_clean_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_clean_email TEXT := TRIM(COALESCE(p_customer_email, ''));
  v_settings RECORD;
  v_disc_pct NUMERIC(5,2);
  v_order_no TEXT;
  v_pickup_code TEXT;
  v_public_token TEXT;
  v_preorder_id UUID;
  v_subtotal NUMERIC(10,2) := 0;
  v_total NUMERIC(10,2) := 0;
  v_disc_amt NUMERIC(10,2) := 0;
  v_line RECORD;
  v_prod RECORD;
  v_reserved INT;
  v_day_booked INT;
  v_unit_price NUMERIC(10,2);
  v_line_total NUMERIC(10,2);
  v_open_for_phone INT;
BEGIN
  IF p_source NOT IN ('web', 'staff') THEN
    RAISE EXCEPTION 'Invalid pre-order source.';
  END IF;

  IF p_source = 'staff' AND NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Active staff login required.';
  END IF;

  IF LENGTH(v_clean_name) < 2 OR LENGTH(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'Please enter a valid customer name (2 to 80 characters).';
  END IF;

  IF LENGTH(v_clean_phone) <> 10 THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit mobile number.';
  END IF;

  IF p_source = 'web' AND (v_clean_email = '' OR v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$') THEN
    RAISE EXCEPTION 'A valid email address is required for confirmation.';
  END IF;

  IF p_pickup_date IS NULL THEN
    RAISE EXCEPTION 'Please choose a pickup date.';
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF p_source = 'web' THEN
    IF p_pickup_date < (CURRENT_DATE + COALESCE(v_settings.preorder_min_lead_days, 1)) THEN
      RAISE EXCEPTION 'Please choose a pickup date at least % day(s) from today.',
        COALESCE(v_settings.preorder_min_lead_days, 1);
    END IF;
    IF v_settings.preorder_blackout_dates IS NOT NULL AND p_pickup_date = ANY(v_settings.preorder_blackout_dates) THEN
      RAISE EXCEPTION 'Selected pickup date is unavailable. Please choose another date.';
    END IF;
    SELECT COUNT(*) INTO v_open_for_phone
    FROM public.preorders
    WHERE customer_phone = v_clean_phone AND status IN ('booked', 'ready');
    IF v_open_for_phone >= 5 THEN
      RAISE EXCEPTION 'Maximum open pre-orders reached for this phone number.';
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 20 THEN
    RAISE EXCEPTION 'Please select between 1 and 20 items.';
  END IF;

  v_disc_pct := COALESCE(v_settings.preorder_discount_percent, 5);
  IF p_source = 'staff' AND p_override_discount_percent IS NOT NULL AND public.is_admin() THEN
    v_disc_pct := GREATEST(0, LEAST(50, p_override_discount_percent));
  END IF;

  v_order_no := 'PO-' || nextval('public.preorder_no_seq')::TEXT;
  v_pickup_code := public.generate_pickup_code();
  WHILE EXISTS (SELECT 1 FROM public.preorders WHERE pickup_code = v_pickup_code) LOOP
    v_pickup_code := public.generate_pickup_code();
  END LOOP;
  v_public_token := encode(gen_random_bytes(24), 'hex');

  -- Pre-validate all lines (Marcelino's brand ONLY, non-combo, preorder_enabled)
  FOR v_line IN
    SELECT
      (elem->>'product_id')::UUID AS product_id,
      SUM((elem->>'quantity')::INT) AS qty,
      MAX(elem->>'item_note') AS item_note
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem->>'product_id')::UUID
  LOOP
    IF v_line.qty <= 0 OR (p_source = 'web' AND v_line.qty > 10) THEN
      RAISE EXCEPTION 'Quantity per item must be between 1 and 10.';
    END IF;

    SELECT * INTO v_prod FROM public.products WHERE id = v_line.product_id;
    IF NOT FOUND OR NOT v_prod.is_active THEN
      RAISE EXCEPTION 'Product is unavailable.';
    END IF;
    IF v_prod.brand_id <> 'marcelinos' OR NOT v_prod.preorder_enabled OR v_prod.is_combo THEN
      RAISE EXCEPTION 'Product "%" is not eligible for pre-order (Marcelino''s items only).', v_prod.name;
    END IF;

    IF v_prod.preorder_mode = 'from_stock' THEN
      SELECT COALESCE(SUM(pi.quantity), 0) INTO v_reserved
      FROM public.preorder_items pi
      JOIN public.preorders po ON po.id = pi.preorder_id
      WHERE pi.product_id = v_prod.id AND po.status IN ('booked', 'ready');

      IF (v_prod.stock_qty - v_reserved) < v_line.qty THEN
        RAISE EXCEPTION 'Only % unit(s) of "%" available for pre-order.',
          GREATEST(0, v_prod.stock_qty - v_reserved), v_prod.name;
      END IF;
    END IF;

    IF v_prod.preorder_daily_cap IS NOT NULL THEN
      SELECT COALESCE(SUM(pi.quantity), 0) INTO v_day_booked
      FROM public.preorder_items pi
      JOIN public.preorders po ON po.id = pi.preorder_id
      WHERE pi.product_id = v_prod.id
        AND po.pickup_date = p_pickup_date
        AND po.status IN ('booked', 'ready');

      IF (v_day_booked + v_line.qty) > v_prod.preorder_daily_cap THEN
        RAISE EXCEPTION 'Daily pre-order cap reached for "%" on %.', v_prod.name, p_pickup_date;
      END IF;
    END IF;

    v_unit_price := ROUND(v_prod.selling_price * (1.0 - v_disc_pct / 100.0), 2);
    v_line_total := ROUND(v_unit_price * v_line.qty, 2);
    v_subtotal := v_subtotal + ROUND(v_prod.selling_price * v_line.qty, 2);
    v_total := v_total + v_line_total;
  END LOOP;

  v_disc_amt := GREATEST(0, ROUND(v_subtotal - v_total, 2));

  INSERT INTO public.preorders (
    order_no, pickup_code, public_token, source,
    customer_name, customer_phone, customer_email,
    pickup_date, pickup_slot, message_on_cake, notes,
    status, discount_percent, subtotal, discount_amount, total, created_by
  ) VALUES (
    v_order_no, v_pickup_code, v_public_token, p_source,
    v_clean_name, v_clean_phone, NULLIF(v_clean_email, ''),
    p_pickup_date, p_pickup_slot, p_message_on_cake, p_notes,
    'booked', v_disc_pct, v_subtotal, v_disc_amt, v_total,
    CASE WHEN p_source = 'staff' THEN auth.uid() ELSE NULL END
  )
  RETURNING id INTO v_preorder_id;

  -- Insert preorder_items snapshots
  FOR v_line IN
    SELECT
      (elem->>'product_id')::UUID AS product_id,
      SUM((elem->>'quantity')::INT) AS qty,
      MAX(elem->>'item_note') AS item_note
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY (elem->>'product_id')::UUID
  LOOP
    SELECT * INTO v_prod FROM public.products WHERE id = v_line.product_id;
    v_unit_price := ROUND(v_prod.selling_price * (1.0 - v_disc_pct / 100.0), 2);
    v_line_total := ROUND(v_unit_price * v_line.qty, 2);

    INSERT INTO public.preorder_items (
      preorder_id, product_id, product_name, weight_size,
      quantity, mrp, unit_price, line_total, item_note
    ) VALUES (
      v_preorder_id, v_prod.id, v_prod.name, COALESCE(v_prod.weight_size, ''),
      v_line.qty, v_prod.selling_price, v_unit_price, v_line_total, v_line.item_note
    );
  END LOOP;

  -- Queue confirmation email immediately in the same transaction
  IF v_clean_email <> '' THEN
    INSERT INTO public.email_queue (email_type, recipient_email, subject, status)
    VALUES (
      'invoice',
      v_clean_email,
      'Your pre-order ' || v_order_no || ' - Marcelino''s by La Isla Bonita',
      'pending'
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_preorder_id,
    'order_no', v_order_no,
    'pickup_code', v_pickup_code,
    'public_token', v_public_token,
    'subtotal', v_subtotal,
    'discount_amount', v_disc_amt,
    'total', v_total
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_preorder TO anon, authenticated;

-- Public status lookup by public_token ONLY (never pickup_code!)
CREATE OR REPLACE FUNCTION public.get_preorder_public(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_po RECORD;
  v_items JSONB;
  v_cutoff_hours INT;
  v_can_cancel BOOLEAN;
BEGIN
  SELECT * INTO v_po FROM public.preorders WHERE public_token = TRIM(COALESCE(p_token, ''));
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(preorder_cutoff_hours, 24) INTO v_cutoff_hours FROM public.settings WHERE id = 1;
  v_can_cancel := v_po.status IN ('booked', 'ready')
    AND (v_po.pickup_date::TIMESTAMPTZ - (v_cutoff_hours || ' hours')::INTERVAL) > NOW();

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB) INTO v_items
  FROM (
    SELECT product_name, weight_size, quantity, mrp, unit_price, line_total, item_note
    FROM public.preorder_items
    WHERE preorder_id = v_po.id
  ) t;

  RETURN jsonb_build_object(
    'order_no', v_po.order_no,
    'pickup_code', v_po.pickup_code,
    'customer_name', v_po.customer_name,
    'pickup_date', v_po.pickup_date,
    'pickup_slot', v_po.pickup_slot,
    'message_on_cake', v_po.message_on_cake,
    'status', v_po.status,
    'discount_percent', v_po.discount_percent,
    'subtotal', v_po.subtotal,
    'discount_amount', v_po.discount_amount,
    'total', v_po.total,
    'can_cancel', v_can_cancel,
    'items', v_items
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_preorder_public TO anon, authenticated;

-- Public self-cancel before cutoff
CREATE OR REPLACE FUNCTION public.cancel_preorder_public(
  p_token TEXT,
  p_reason TEXT DEFAULT 'Cancelled by customer'
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_po RECORD;
  v_cutoff_hours INT;
BEGIN
  SELECT * INTO v_po FROM public.preorders WHERE public_token = TRIM(COALESCE(p_token, '')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;
  IF v_po.status NOT IN ('booked', 'ready') THEN
    RAISE EXCEPTION 'This order can no longer be cancelled (status: %).', v_po.status;
  END IF;

  SELECT COALESCE(preorder_cutoff_hours, 24) INTO v_cutoff_hours FROM public.settings WHERE id = 1;
  IF (v_po.pickup_date::TIMESTAMPTZ - (v_cutoff_hours || ' hours')::INTERVAL) <= NOW() THEN
    RAISE EXCEPTION 'Cancellation cutoff (% hours before pickup) has passed. Please contact the stall.', v_cutoff_hours;
  END IF;

  UPDATE public.preorders
  SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = p_reason
  WHERE id = v_po.id;

  RETURN jsonb_build_object('order_no', v_po.order_no, 'status', 'cancelled');
END;
$$;

GRANT EXECUTE ON FUNCTION public.cancel_preorder_public TO anon, authenticated;

-- Staff/Admin POS Pickup search RPC
CREATE OR REPLACE FUNCTION public.find_preorder(p_query TEXT DEFAULT '')
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_rows JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Active user login required.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB) INTO v_rows
  FROM (
    SELECT
      po.*,
      COALESCE((
        SELECT jsonb_agg(row_to_json(pi))
        FROM public.preorder_items pi
        WHERE pi.preorder_id = po.id
      ), '[]'::JSONB) AS items
    FROM public.preorders po
    WHERE v_q = ''
      OR LOWER(po.order_no) LIKE '%' || v_q || '%'
      OR LOWER(po.pickup_code) = v_q
      OR po.customer_phone LIKE '%' || v_q || '%'
      OR LOWER(po.customer_name) LIKE '%' || v_q || '%'
    ORDER BY
      CASE WHEN po.pickup_date = CURRENT_DATE THEN 0 ELSE 1 END,
      po.pickup_date ASC,
      po.created_at DESC
    LIMIT 40
  ) t;

  RETURN v_rows;
END;
$$;

-- Staff/Admin status update RPC (Q12: Admin-only Reopen for no_show)
CREATE OR REPLACE FUNCTION public.update_preorder_status(
  p_preorder_id UUID,
  p_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_po RECORD;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Active user login required.';
  END IF;

  IF p_status NOT IN ('booked', 'ready', 'cancelled', 'no_show') THEN
    RAISE EXCEPTION 'Invalid status.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;

  IF v_po.status = 'picked_up' THEN
    RAISE EXCEPTION 'Order % has already been picked up.', v_po.order_no;
  END IF;

  IF v_po.status = 'no_show' AND p_status = 'booked' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an Admin can reopen a no-show order.';
  END IF;

  UPDATE public.preorders
  SET
    status = p_status,
    cancelled_at = CASE WHEN p_status = 'cancelled' THEN NOW() ELSE cancelled_at END,
    cancel_reason = CASE WHEN p_status = 'cancelled' THEN COALESCE(p_reason, 'Cancelled by staff') ELSE cancel_reason END
  WHERE id = p_preorder_id;

  RETURN jsonb_build_object('id', p_preorder_id, 'order_no', v_po.order_no, 'status', p_status);
END;
$$;

-- Link pre-order completion cleanly: finalize_preorder_pickup() wraps complete_sale
-- so stock is deducted atomically ONLY when payment is done at pickup!
CREATE OR REPLACE FUNCTION public.complete_preorder_pickup(
  p_preorder_id UUID,
  p_payment_mode TEXT,
  p_payments JSONB DEFAULT NULL,
  p_upi_account_id UUID DEFAULT NULL,
  p_payment_ref TEXT DEFAULT NULL,
  p_client_offline_id TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_po RECORD;
  v_items_json JSONB;
  v_sale_res JSONB;
  v_invoice_id UUID;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Active user login required.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pre-order not found.';
  END IF;

  -- Idempotent if already picked up
  IF v_po.status = 'picked_up' AND v_po.invoice_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'invoice_id', v_po.invoice_id,
      'order_no', v_po.order_no,
      'duplicate', TRUE
    );
  END IF;

  IF v_po.status NOT IN ('booked', 'ready') THEN
    RAISE EXCEPTION 'Pre-order % cannot be collected (status: %).', v_po.order_no, v_po.status;
  END IF;

  -- Build items JSON with locked pre-order discount (mrp - unit_price per unit)
  SELECT jsonb_agg(
    jsonb_build_object(
      'product_id', pi.product_id,
      'quantity', pi.quantity,
      'item_discount_amount', ROUND((pi.mrp - pi.unit_price) * pi.quantity, 2)
    )
  )
  INTO v_items_json
  FROM public.preorder_items pi
  WHERE pi.preorder_id = v_po.id;

  v_sale_res := public.complete_sale(
    p_items := v_items_json,
    p_payment_mode := p_payment_mode,
    p_customer_name := v_po.customer_name,
    p_customer_phone := v_po.customer_phone,
    p_customer_email := COALESCE(v_po.customer_email, ''),
    p_is_walk_in := FALSE,
    p_is_quick_pay := FALSE,
    p_discount_amount := 0,
    p_discount_reason := 'Pre-order ' || v_po.order_no || ' (' || v_po.discount_percent || '% off)',
    p_notes := 'Pre-order ' || v_po.order_no || COALESCE(' · ' || v_po.message_on_cake, ''),
    p_client_offline_id := COALESCE(p_client_offline_id, 'preorder-' || v_po.id::TEXT),
    p_expected_total := v_po.total,
    p_payment_ref := p_payment_ref,
    p_apply_customer_default := FALSE,
    p_payments := p_payments,
    p_upi_account_id := p_upi_account_id
  );

  v_invoice_id := (v_sale_res->>'invoice_id')::UUID;

  UPDATE public.invoices SET preorder_id = v_po.id WHERE id = v_invoice_id;
  UPDATE public.preorders
  SET status = 'picked_up', invoice_id = v_invoice_id
  WHERE id = v_po.id;

  RETURN v_sale_res || jsonb_build_object('order_no', v_po.order_no);
END;
$$;
