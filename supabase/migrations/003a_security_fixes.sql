-- ============================================================================
-- Migration 003a: Security Fixes, Money Integrity & No-Tax Enforcement (Phase 0)
-- Fixes: B-01, B-03, B-06, B-07, B-08, B-09, B-10, B-11, B-12, B-13,
--        B-15, B-16, B-17, B-20, B-21, B-22, Rule 10, Rule 11
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Rule 11: Force tax OFF permanently on settings; add discount_stacking (B-17)
-- ----------------------------------------------------------------------------
ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS discount_stacking TEXT NOT NULL DEFAULT 'best_of'
    CHECK (discount_stacking IN ('best_of', 'stack'));

UPDATE public.settings
SET enable_tax = FALSE,
    default_tax_rate = 0,
    gstin = ''
WHERE id = 1;

-- Clear fake default VPA if it was ever seeded (B-06)
UPDATE public.settings
SET upi_vpa = ''
WHERE id = 1 AND LOWER(TRIM(upi_vpa)) = 'marcelinos@upi';

-- ----------------------------------------------------------------------------
-- 2. B-10: Split Admin PIN into private table (bcrypt hashed, unreadable by client)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.settings_private (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  admin_pin_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.settings_private ENABLE ROW LEVEL SECURITY;
-- Intentionally NO SELECT/INSERT/UPDATE/DELETE policies on settings_private.
-- Only SECURITY DEFINER RPCs may read or update it.

INSERT INTO public.settings_private (id, admin_pin_hash)
SELECT
  1,
  crypt(
    COALESCE(NULLIF(TRIM(admin_pin_hash), ''), '1234'),
    gen_salt('bf')
  )
FROM public.settings
WHERE id = 1
ON CONFLICT (id) DO NOTHING;

-- Ensure a row always exists even if settings was empty
INSERT INTO public.settings_private (id, admin_pin_hash)
VALUES (1, crypt('1234', gen_salt('bf')))
ON CONFLICT (id) DO NOTHING;

-- Scrub plaintext PIN from public.settings
UPDATE public.settings SET admin_pin_hash = NULL WHERE id = 1;

-- Short-lived single-use admin approval tokens (discounts & voids)
CREATE TABLE IF NOT EXISTS public.discount_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  purpose TEXT NOT NULL DEFAULT 'discount' CHECK (purpose IN ('discount', 'void')),
  max_percent NUMERIC(5,2) NOT NULL DEFAULT 100 CHECK (max_percent >= 0 AND max_percent <= 100),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.discount_approvals ENABLE ROW LEVEL SECURITY;
-- No direct client policies; created and consumed via SECURITY DEFINER RPCs only.

-- ----------------------------------------------------------------------------
-- 3. B-15: Product uniqueness on (name, weight_size) so sizes don't collide
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.idx_products_name_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_name_size_unique
  ON public.products (LOWER(TRIM(name)), LOWER(TRIM(COALESCE(weight_size, ''))));

-- ----------------------------------------------------------------------------
-- 4. B-07: Payment Reference sequence & RPC (reconciles UPI statements to invoices)
-- ----------------------------------------------------------------------------
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS payment_ref TEXT UNIQUE;

CREATE SEQUENCE IF NOT EXISTS public.payment_ref_seq START 1;

-- ----------------------------------------------------------------------------
-- 5. B-20 & B-21: Active user helper & hardened handle_new_user trigger
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND is_active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'admin' AND is_active = TRUE
  );
$$;

-- Never trust raw_user_meta_data->>'role' and never auto-promote to admin
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.users (id, email, full_name, role, is_active)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), split_part(NEW.email, '@', 1)),
    'staff',
    FALSE
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. B-10 RPCs: set_admin_pin & approve_with_pin
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_admin_pin(p_new_pin TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_clean TEXT := TRIM(COALESCE(p_new_pin, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active admin can change the PIN.';
  END IF;

  IF LENGTH(v_clean) < 4 OR LENGTH(v_clean) > 12 THEN
    RAISE EXCEPTION 'PIN must be between 4 and 12 characters.';
  END IF;

  UPDATE public.settings_private
  SET admin_pin_hash = crypt(v_clean, gen_salt('bf')),
      updated_at = NOW()
  WHERE id = 1;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (auth.uid(), 'admin_pin_changed', 'settings_private', '1', jsonb_build_object('changed', TRUE));

  RETURN jsonb_build_object('updated', TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_with_pin(
  p_pin TEXT,
  p_max_percent NUMERIC DEFAULT 100,
  p_purpose TEXT DEFAULT 'discount'
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_hash TEXT;
  v_approver UUID;
  v_approval_id UUID;
  v_expires TIMESTAMPTZ := NOW() + INTERVAL '10 minutes';
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  IF p_purpose NOT IN ('discount', 'void') THEN
    RAISE EXCEPTION 'Invalid approval purpose.';
  END IF;

  SELECT admin_pin_hash INTO v_hash FROM public.settings_private WHERE id = 1;
  IF v_hash IS NULL OR crypt(COALESCE(p_pin, ''), v_hash) <> v_hash THEN
    RAISE EXCEPTION 'INVALID_PIN: Incorrect Admin PIN.';
  END IF;

  -- Record the current admin if caller is admin, else the primary active admin
  IF public.is_admin() THEN
    v_approver := auth.uid();
  ELSE
    SELECT id INTO v_approver
    FROM public.users
    WHERE role = 'admin' AND is_active = TRUE
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;

  INSERT INTO public.discount_approvals (
    requested_by, approved_by, purpose, max_percent, expires_at
  ) VALUES (
    auth.uid(), v_approver, p_purpose, LEAST(100, GREATEST(0, COALESCE(p_max_percent, 100))), v_expires
  )
  RETURNING id INTO v_approval_id;

  RETURN jsonb_build_object(
    'approval_id', v_approval_id,
    'approved_by', v_approver,
    'max_percent', LEAST(100, GREATEST(0, COALESCE(p_max_percent, 100))),
    'expires_at', v_expires
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_payment_ref()
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_seq BIGINT;
  v_date TEXT;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  v_seq := nextval('public.payment_ref_seq');
  v_date := TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYMMDD');
  RETURN 'LIB-' || v_date || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. B-21: Harden adjust_stock (active user + role restrictions + search_path)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.adjust_stock(
  p_product_id UUID,
  p_quantity_change INTEGER,
  p_movement_type TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prod RECORD;
  v_after INTEGER;
  v_is_admin BOOLEAN;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  v_is_admin := public.is_admin();

  IF NOT v_is_admin THEN
    IF p_movement_type NOT IN ('sample', 'gift', 'damaged', 'wastage') OR p_quantity_change >= 0 THEN
      RAISE EXCEPTION 'Staff may only record negative stock removals (sample, gift, damaged, wastage).';
    END IF;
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

-- ----------------------------------------------------------------------------
-- 8. B-22: Tighten RLS policies (only RPCs write invoices/movements/audit_log)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "invoices_auth_insert" ON public.invoices;
DROP POLICY IF EXISTS "invoices_admin_update" ON public.invoices;
DROP POLICY IF EXISTS "customers_auth" ON public.customers;
DROP POLICY IF EXISTS "email_queue_auth" ON public.email_queue;
DROP POLICY IF EXISTS "audit_log_auth_insert" ON public.audit_log;

-- Active users can read customers and update customer details (sales upsert via RPC)
CREATE POLICY "customers_active_read" ON public.customers
  FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY "customers_active_write" ON public.customers
  FOR INSERT TO authenticated WITH CHECK (public.is_active_user());
CREATE POLICY "customers_active_update" ON public.customers
  FOR UPDATE TO authenticated USING (public.is_active_user()) WITH CHECK (public.is_active_user());

-- Email queue readable by active users; writes happen via RPCs / service-role server routes
CREATE POLICY "email_queue_active_read" ON public.email_queue
  FOR SELECT TO authenticated USING (public.is_active_user());

-- ----------------------------------------------------------------------------
-- 9. B-01, B-08, B-09, B-10, B-11, B-12, B-16, Rule 10, Rule 11:
--    Hardened complete_sale RPC (server-authoritative totals, no tax, combos,
--    duplicate merging, approval token, customer upsert)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_sale(
  p_items JSONB,
  p_payment_mode TEXT,
  p_customer_id UUID DEFAULT NULL,
  p_customer_name TEXT DEFAULT '',
  p_customer_phone TEXT DEFAULT '',
  p_customer_email TEXT DEFAULT '',
  p_is_walk_in BOOLEAN DEFAULT FALSE,
  p_is_quick_pay BOOLEAN DEFAULT FALSE,
  p_quick_pay_amount NUMERIC DEFAULT 0,
  p_discount_amount NUMERIC DEFAULT 0,
  p_discount_reason TEXT DEFAULT NULL,
  p_coupon_id UUID DEFAULT NULL,
  p_coupon_code TEXT DEFAULT NULL,
  p_discount_approved_by UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_client_offline_id TEXT DEFAULT NULL,
  p_expected_total NUMERIC DEFAULT NULL,
  p_payment_ref TEXT DEFAULT NULL,
  p_approval_id UUID DEFAULT NULL,
  p_apply_customer_default BOOLEAN DEFAULT TRUE
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_invoice_id UUID;
  v_invoice_number TEXT;
  v_is_admin BOOLEAN;
  v_staff_limit NUMERIC(5,2);
  v_stacking TEXT;
  v_subtotal_gross NUMERIC(10,2) := 0;
  v_total_item_disc NUMERIC(10,2) := 0;
  v_subtotal_after_items NUMERIC(10,2) := 0;
  v_customer_id UUID := p_customer_id;
  v_clean_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_cust RECORD;
  v_cust_disc NUMERIC(10,2) := 0;
  v_coupon RECORD;
  v_coupon_disc NUMERIC(10,2) := 0;
  v_coupon_used_by_cust INTEGER := 0;
  v_manual_disc NUMERIC(10,2) := GREATEST(0, ROUND(COALESCE(p_discount_amount, 0), 2));
  v_bill_disc NUMERIC(10,2) := 0;
  v_total_disc_pct NUMERIC(8,4) := 0;
  v_final_total NUMERIC(10,2) := 0;
  v_approved_by UUID := NULL;
  v_approval RECORD;
  v_line RECORD;
  v_prod RECORD;
  v_comp RECORD;
  v_existing RECORD;
  v_unit_prices NUMERIC[];
  v_free_count INTEGER;
  v_group_size INTEGER;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  -- Idempotency check (both online retries & offline sync)
  IF p_client_offline_id IS NOT NULL THEN
    SELECT id, invoice_number, final_total INTO v_existing
    FROM public.invoices
    WHERE client_offline_id = p_client_offline_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'invoice_id', v_existing.id,
        'invoice_number', v_existing.invoice_number,
        'final_total', v_existing.final_total,
        'duplicate', TRUE
      );
    END IF;
  END IF;

  v_is_admin := public.is_admin();
  SELECT staff_max_discount_percent, discount_stacking
  INTO v_staff_limit, v_stacking
  FROM public.settings WHERE id = 1;

  v_staff_limit := COALESCE(v_staff_limit, 10);
  v_stacking := COALESCE(v_stacking, 'best_of');

  -- B-16: Upsert customer inside transaction when not walk-in and 10-digit phone given
  IF NOT p_is_walk_in AND LENGTH(v_clean_phone) = 10 THEN
    INSERT INTO public.customers (phone, name, email)
    VALUES (v_clean_phone, COALESCE(NULLIF(TRIM(p_customer_name), ''), 'Customer'), TRIM(COALESCE(p_customer_email, '')))
    ON CONFLICT (phone) DO UPDATE
      SET name = COALESCE(NULLIF(TRIM(EXCLUDED.name), ''), public.customers.name),
          email = COALESCE(NULLIF(TRIM(EXCLUDED.email), ''), public.customers.email)
    RETURNING * INTO v_cust;
    v_customer_id := v_cust.id;
  ELSIF NOT p_is_walk_in AND v_customer_id IS NOT NULL THEN
    SELECT * INTO v_cust FROM public.customers WHERE id = v_customer_id;
  END IF;

  v_invoice_number := public.next_invoice_number();

  IF p_is_quick_pay THEN
    IF COALESCE(p_quick_pay_amount, 0) <= 0 THEN
      RAISE EXCEPTION 'Quick Pay amount must be greater than 0.';
    END IF;
    v_subtotal_after_items := ROUND(p_quick_pay_amount, 2);
    v_final_total := v_subtotal_after_items;
  ELSE
    -- Aggregate duplicate product_ids in deterministic order (B-09)
    FOR v_line IN
      SELECT
        (elem->>'product_id')::UUID AS product_id,
        SUM((elem->>'quantity')::INTEGER) AS qty,
        ROUND(SUM(GREATEST(0, COALESCE((elem->>'item_discount_amount')::NUMERIC, 0))), 2) AS item_disc
      FROM jsonb_array_elements(p_items) AS elem
      GROUP BY (elem->>'product_id')::UUID
      ORDER BY (elem->>'product_id')::UUID
    LOOP
      IF v_line.qty <= 0 THEN
        RAISE EXCEPTION 'Quantity must be positive.';
      END IF;

      SELECT * INTO v_prod FROM public.products WHERE id = v_line.product_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', v_line.product_id;
      END IF;
      IF NOT v_prod.is_active THEN
        RAISE EXCEPTION 'Product "%" is archived.', v_prod.name;
      END IF;
      IF v_prod.stock_qty < v_line.qty THEN
        RAISE EXCEPTION 'Insufficient stock for "%" (available: %, requested: %).',
          v_prod.name, v_prod.stock_qty, v_line.qty;
      END IF;

      -- B-12: Lock and verify combo components too
      IF v_prod.is_combo THEN
        FOR v_comp IN
          SELECT pci.component_product_id, pci.quantity AS comp_qty, cp.name AS comp_name, cp.stock_qty AS comp_stock
          FROM public.product_combo_items pci
          JOIN public.products cp ON cp.id = pci.component_product_id
          WHERE pci.combo_product_id = v_prod.id
          ORDER BY pci.component_product_id
          FOR UPDATE OF cp
        LOOP
          IF v_comp.comp_stock < (v_comp.comp_qty * v_line.qty) THEN
            RAISE EXCEPTION 'Insufficient component stock for "%" (available: %, needed: %).',
              v_comp.comp_name, v_comp.comp_stock, (v_comp.comp_qty * v_line.qty);
          END IF;
        END LOOP;
      END IF;

      v_subtotal_gross := v_subtotal_gross + ROUND(v_prod.selling_price * v_line.qty, 2);
      v_total_item_disc := v_total_item_disc + LEAST(ROUND(v_prod.selling_price * v_line.qty, 2), v_line.item_disc);
    END LOOP;

    v_subtotal_after_items := GREATEST(0, ROUND(v_subtotal_gross - v_total_item_disc, 2));

    -- Server-side Customer Default Discount
    IF NOT p_is_walk_in AND p_apply_customer_default AND v_cust.id IS NOT NULL
       AND v_cust.default_discount_type <> 'none' AND v_cust.default_discount_value > 0 THEN
      IF v_cust.default_discount_type = 'percent' THEN
        v_cust_disc := LEAST(v_subtotal_after_items, ROUND(v_subtotal_after_items * v_cust.default_discount_value / 100.0, 2));
      ELSE
        v_cust_disc := LEAST(v_subtotal_after_items, ROUND(v_cust.default_discount_value, 2));
      END IF;
    END IF;

    -- Server-side Coupon Validation & Calculation (B-08)
    IF p_coupon_id IS NOT NULL THEN
      SELECT * INTO v_coupon FROM public.coupons WHERE id = p_coupon_id FOR UPDATE;
      IF NOT FOUND OR NOT v_coupon.is_active THEN
        RAISE EXCEPTION 'Coupon is invalid or inactive.';
      END IF;
      IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at < NOW() THEN
        RAISE EXCEPTION 'Coupon "%" has expired.', v_coupon.code;
      END IF;
      IF v_coupon.max_uses IS NOT NULL AND v_coupon.current_uses >= v_coupon.max_uses THEN
        RAISE EXCEPTION 'Coupon "%" usage limit reached.', v_coupon.code;
      END IF;
      IF v_coupon.per_customer_limit IS NOT NULL AND v_customer_id IS NOT NULL THEN
        SELECT COUNT(*) INTO v_coupon_used_by_cust
        FROM public.discounts_log
        WHERE coupon_id = v_coupon.id AND customer_id = v_customer_id;
        IF v_coupon_used_by_cust >= v_coupon.per_customer_limit THEN
          RAISE EXCEPTION 'Customer has already used coupon "%" the maximum number of times.', v_coupon.code;
        END IF;
      END IF;
      IF v_coupon.min_order_amount > 0 AND v_subtotal_after_items < v_coupon.min_order_amount THEN
        RAISE EXCEPTION 'Minimum order of Rs % required for coupon "%".', v_coupon.min_order_amount, v_coupon.code;
      END IF;

      IF v_coupon.discount_type IN ('percent', 'min_order_percent') THEN
        v_coupon_disc := LEAST(v_subtotal_after_items, ROUND(v_subtotal_after_items * v_coupon.discount_value / 100.0, 2));
      ELSIF v_coupon.discount_type = 'flat' THEN
        v_coupon_disc := LEAST(v_subtotal_after_items, ROUND(v_coupon.discount_value, 2));
      ELSIF v_coupon.discount_type = 'buy_x_get_y' THEN
        v_group_size := COALESCE(v_coupon.buy_qty, 2) + COALESCE(v_coupon.get_qty, 1);
        SELECT ARRAY_AGG(p.selling_price ORDER BY p.selling_price ASC)
        INTO v_unit_prices
        FROM jsonb_array_elements(p_items) AS elem
        JOIN public.products p ON p.id = (elem->>'product_id')::UUID
        CROSS JOIN generate_series(1, (elem->>'quantity')::INTEGER);

        IF COALESCE(array_length(v_unit_prices, 1), 0) < v_group_size THEN
          RAISE EXCEPTION 'Not enough items for Buy % Get % coupon.', COALESCE(v_coupon.buy_qty, 2), COALESCE(v_coupon.get_qty, 1);
        END IF;
        v_free_count := (array_length(v_unit_prices, 1) / v_group_size) * COALESCE(v_coupon.get_qty, 1);
        SELECT COALESCE(SUM(val), 0) INTO v_coupon_disc
        FROM unnest(v_unit_prices[1:v_free_count]) AS val;
        v_coupon_disc := LEAST(v_subtotal_after_items, ROUND(v_coupon_disc, 2));
      END IF;
    END IF;

    -- B-17: best_of vs stack
    IF v_stacking = 'stack' THEN
      v_bill_disc := LEAST(v_subtotal_after_items, ROUND(v_cust_disc + v_coupon_disc + v_manual_disc, 2));
    ELSE
      v_bill_disc := LEAST(v_subtotal_after_items, GREATEST(v_cust_disc, v_coupon_disc, v_manual_disc));
    END IF;

    -- B-08, B-10, B-11: Staff discount % cap (includes item discounts + manual/bill discounts)
    IF v_subtotal_gross > 0 THEN
      v_total_disc_pct := ((v_total_item_disc + v_bill_disc) / v_subtotal_gross) * 100.0;
    END IF;

    IF NOT v_is_admin AND (v_total_item_disc + v_bill_disc) > 0 AND v_total_disc_pct > v_staff_limit THEN
      IF p_approval_id IS NULL THEN
        RAISE EXCEPTION 'APPROVAL_REQUIRED: Discount (%%%) exceeds staff limit (%%%).',
          ROUND(v_total_disc_pct, 1), v_staff_limit;
      END IF;
      SELECT * INTO v_approval
      FROM public.discount_approvals
      WHERE id = p_approval_id
        AND purpose = 'discount'
        AND used_at IS NULL
        AND expires_at > NOW()
      FOR UPDATE;

      IF NOT FOUND OR v_total_disc_pct > v_approval.max_percent THEN
        RAISE EXCEPTION 'APPROVAL_INVALID: Admin approval is missing, expired, or too low for this discount.';
      END IF;

      UPDATE public.discount_approvals SET used_at = NOW() WHERE id = v_approval.id;
      v_approved_by := v_approval.approved_by;
    ELSIF v_is_admin AND (v_total_item_disc + v_bill_disc) > 0 THEN
      v_approved_by := auth.uid();
    END IF;

    -- Rule 11: NO TAX ever added
    v_final_total := GREATEST(0, ROUND(v_subtotal_after_items - v_bill_disc, 2));
  END IF;

  -- B-01: Reject on TOTAL_MISMATCH so QR & DB total are guaranteed identical
  IF p_expected_total IS NOT NULL AND ABS(ROUND(p_expected_total, 2) - v_final_total) > 0.01 THEN
    RAISE EXCEPTION 'TOTAL_MISMATCH: Expected %, server computed %.',
      ROUND(p_expected_total, 2), v_final_total;
  END IF;

  -- Create Invoice (tax_amount and tax_rate always 0)
  INSERT INTO public.invoices (
    invoice_number, payment_ref, customer_id, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    coupon_id, coupon_code, discount_approved_by, tax_amount, tax_rate,
    final_total, payment_mode, payment_status, notes, created_by, client_offline_id
  ) VALUES (
    v_invoice_number, p_payment_ref, v_customer_id,
    CASE WHEN p_is_walk_in THEN 'Walk-in Customer' ELSE COALESCE(p_customer_name, '') END,
    CASE WHEN p_is_walk_in THEN '' ELSE v_clean_phone END,
    CASE WHEN p_is_walk_in THEN '' ELSE TRIM(COALESCE(p_customer_email, '')) END,
    p_is_walk_in, p_is_quick_pay, v_subtotal_after_items, v_bill_disc, p_discount_reason,
    CASE WHEN v_coupon_disc > 0 THEN p_coupon_id ELSE NULL END,
    CASE WHEN v_coupon_disc > 0 THEN COALESCE(v_coupon.code, p_coupon_code) ELSE NULL END,
    v_approved_by, 0, 0,
    v_final_total, p_payment_mode, 'paid', p_notes, auth.uid(), p_client_offline_id
  )
  RETURNING id INTO v_invoice_id;

  -- Deduct stock, insert invoice_items & stock_movements (merged lines + combos)
  IF NOT p_is_quick_pay THEN
    FOR v_line IN
      SELECT
        (elem->>'product_id')::UUID AS product_id,
        SUM((elem->>'quantity')::INTEGER) AS qty,
        ROUND(SUM(GREATEST(0, COALESCE((elem->>'item_discount_amount')::NUMERIC, 0))), 2) AS item_disc
      FROM jsonb_array_elements(p_items) AS elem
      GROUP BY (elem->>'product_id')::UUID
      ORDER BY (elem->>'product_id')::UUID
    LOOP
      SELECT * INTO v_prod FROM public.products WHERE id = v_line.product_id;

      INSERT INTO public.invoice_items (
        invoice_id, product_id, product_name, sku, weight_size,
        unit_price, cost_price, quantity, item_discount_amount, line_total
      ) VALUES (
        v_invoice_id, v_prod.id, v_prod.name, v_prod.sku, v_prod.weight_size,
        v_prod.selling_price, v_prod.cost_price, v_line.qty,
        LEAST(ROUND(v_prod.selling_price * v_line.qty, 2), v_line.item_disc),
        GREATEST(0, ROUND(v_prod.selling_price * v_line.qty - v_line.item_disc, 2))
      );

      UPDATE public.products SET stock_qty = stock_qty - v_line.qty WHERE id = v_prod.id;

      INSERT INTO public.stock_movements (
        product_id, movement_type, quantity_change, quantity_before, quantity_after,
        reason, reference_id, performed_by
      ) VALUES (
        v_prod.id, 'sale', -v_line.qty, v_prod.stock_qty, v_prod.stock_qty - v_line.qty,
        'Sale ' || v_invoice_number, v_invoice_id, auth.uid()
      );

      -- B-12: Deduct combo components
      IF v_prod.is_combo THEN
        FOR v_comp IN
          SELECT pci.component_product_id, pci.quantity AS comp_qty, cp.stock_qty AS comp_stock
          FROM public.product_combo_items pci
          JOIN public.products cp ON cp.id = pci.component_product_id
          WHERE pci.combo_product_id = v_prod.id
        LOOP
          UPDATE public.products
          SET stock_qty = stock_qty - (v_comp.comp_qty * v_line.qty)
          WHERE id = v_comp.component_product_id;

          INSERT INTO public.stock_movements (
            product_id, movement_type, quantity_change, quantity_before, quantity_after,
            reason, reference_id, performed_by
          ) VALUES (
            v_comp.component_product_id, 'combo_deduction', -(v_comp.comp_qty * v_line.qty),
            v_comp.comp_stock, v_comp.comp_stock - (v_comp.comp_qty * v_line.qty),
            'Combo ' || v_prod.sku || ' on ' || v_invoice_number, v_invoice_id, auth.uid()
          );
        END LOOP;
      END IF;
    END LOOP;
  END IF;

  -- Log all discounts (item + bill)
  IF (v_total_item_disc + v_bill_disc) > 0 THEN
    INSERT INTO public.discounts_log (
      invoice_id, customer_id, coupon_id, discount_type, discount_amount,
      reason, applied_by, approved_by
    ) VALUES (
      v_invoice_id, v_customer_id,
      CASE WHEN v_coupon_disc > 0 THEN p_coupon_id ELSE NULL END,
      CASE
        WHEN v_coupon_disc > 0 THEN 'coupon'
        WHEN v_cust_disc > 0 AND v_manual_disc = 0 THEN 'customer_default'
        ELSE 'manual'
      END,
      ROUND(v_total_item_disc + v_bill_disc, 2),
      p_discount_reason, auth.uid(), v_approved_by
    );
  END IF;

  IF v_coupon_disc > 0 AND p_coupon_id IS NOT NULL THEN
    UPDATE public.coupons SET current_uses = current_uses + 1 WHERE id = p_coupon_id;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'payment_ref', p_payment_ref,
    'subtotal', v_subtotal_after_items,
    'discount_amount', v_bill_disc,
    'final_total', v_final_total
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. B-13: Hardened void_invoice (approval token, combo restore, coupon decrement)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.void_invoice(
  p_invoice_id UUID,
  p_status TEXT,
  p_reason TEXT,
  p_approval_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_inv RECORD;
  v_item RECORD;
  v_prod RECORD;
  v_comp RECORD;
  v_approval RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active Admin can void or refund invoices.';
  END IF;

  IF p_status NOT IN ('voided', 'refunded') THEN
    RAISE EXCEPTION 'Invalid status: %. Must be voided or refunded.', p_status;
  END IF;

  IF COALESCE(TRIM(p_reason), '') = '' THEN
    RAISE EXCEPTION 'A reason is required to void or refund an invoice.';
  END IF;

  -- Require valid PIN approval token
  IF p_approval_id IS NULL THEN
    RAISE EXCEPTION 'APPROVAL_REQUIRED: Admin PIN verification is required to void/refund.';
  END IF;

  SELECT * INTO v_approval
  FROM public.discount_approvals
  WHERE id = p_approval_id
    AND purpose = 'void'
    AND used_at IS NULL
    AND expires_at > NOW()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPROVAL_INVALID: PIN approval is missing or expired.';
  END IF;

  UPDATE public.discount_approvals SET used_at = NOW() WHERE id = v_approval.id;

  SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  IF v_inv.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'Invoice % is already %.', v_inv.invoice_number, v_inv.payment_status;
  END IF;

  IF NOT v_inv.is_quick_pay THEN
    FOR v_item IN
      SELECT * FROM public.invoice_items WHERE invoice_id = p_invoice_id
    LOOP
      SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id FOR UPDATE;
      IF FOUND THEN
        UPDATE public.products SET stock_qty = stock_qty + v_item.quantity WHERE id = v_prod.id;

        INSERT INTO public.stock_movements (
          product_id, movement_type, quantity_change, quantity_before, quantity_after,
          reason, reference_id, performed_by
        ) VALUES (
          v_prod.id, 'void_restore', v_item.quantity,
          v_prod.stock_qty, v_prod.stock_qty + v_item.quantity,
          UPPER(p_status) || ' ' || v_inv.invoice_number || ': ' || p_reason,
          v_inv.id, auth.uid()
        );

        -- Restore combo components too (B-13)
        IF v_prod.is_combo THEN
          FOR v_comp IN
            SELECT pci.component_product_id, pci.quantity AS comp_qty, cp.stock_qty AS comp_stock
            FROM public.product_combo_items pci
            JOIN public.products cp ON cp.id = pci.component_product_id
            WHERE pci.combo_product_id = v_prod.id
            FOR UPDATE OF cp
          LOOP
            UPDATE public.products
            SET stock_qty = stock_qty + (v_comp.comp_qty * v_item.quantity)
            WHERE id = v_comp.component_product_id;

            INSERT INTO public.stock_movements (
              product_id, movement_type, quantity_change, quantity_before, quantity_after,
              reason, reference_id, performed_by
            ) VALUES (
              v_comp.component_product_id, 'void_restore', (v_comp.comp_qty * v_item.quantity),
              v_comp.comp_stock, v_comp.comp_stock + (v_comp.comp_qty * v_item.quantity),
              'Combo restore ' || v_inv.invoice_number, v_inv.id, auth.uid()
            );
          END LOOP;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- Decrement coupon usage if a coupon was used (B-13)
  IF v_inv.coupon_id IS NOT NULL THEN
    UPDATE public.coupons
    SET current_uses = GREATEST(0, current_uses - 1)
    WHERE id = v_inv.coupon_id;
  END IF;

  UPDATE public.invoices
  SET payment_status = p_status,
      void_reason = p_reason,
      voided_by = auth.uid(),
      voided_at = NOW()
  WHERE id = p_invoice_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (
    auth.uid(), 'invoice_' || p_status, 'invoices', v_inv.invoice_number,
    jsonb_build_object('payment_status', v_inv.payment_status, 'final_total', v_inv.final_total),
    jsonb_build_object('payment_status', p_status, 'void_reason', p_reason)
  );

  RETURN jsonb_build_object(
    'invoice_id', v_inv.id,
    'invoice_number', v_inv.invoice_number,
    'payment_status', p_status
  );
END;
$$;
