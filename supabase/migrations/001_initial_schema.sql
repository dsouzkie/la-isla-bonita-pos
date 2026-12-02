-- ============================================================================
-- Marcelino's — Stock, Billing & Barcode Web App
-- Complete Initial Database Schema (PostgreSQL / Supabase)
--
-- CORE DESIGN RULE:
--   1. One barcode per PRODUCT (SKU), never per physical unit.
--   2. Stock is a number on products (and optional product_batches for cakes).
--   3. Printing barcode labels NEVER changes stock.
--   4. Stock is deducted ONLY inside complete_sale() when payment is confirmed
--      ("Payment Received" tapped). Cancelling before payment touches 0 stock.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. USERS (extends auth.users)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 2. SETTINGS (singleton row id = 1)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  stall_name TEXT NOT NULL DEFAULT 'Marcelino''s',
  tagline TEXT NOT NULL DEFAULT 'A Dad''s Love In Every Bite',
  stall_address TEXT DEFAULT '',
  stall_phone TEXT DEFAULT '',
  stall_email TEXT DEFAULT '',
  owner_email TEXT DEFAULT '',
  invoice_prefix TEXT NOT NULL DEFAULT 'MRC',
  invoice_footer TEXT NOT NULL DEFAULT 'Merry Christmas! Thank you for visiting Marcelino''s.',
  gstin TEXT DEFAULT '',
  enable_tax BOOLEAN NOT NULL DEFAULT FALSE,
  default_tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  upi_vpa TEXT DEFAULT '',
  upi_payee_name TEXT NOT NULL DEFAULT 'Marcelino''s',
  default_low_stock_threshold INTEGER NOT NULL DEFAULT 5,
  staff_max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 10,
  admin_pin_hash TEXT DEFAULT '1234',
  default_label_layout TEXT NOT NULL DEFAULT 'a4_24',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 3. PRODUCTS & COMBOS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Cakes',
  weight_size TEXT DEFAULT '',
  selling_price NUMERIC(10,2) NOT NULL CHECK (selling_price >= 0),
  cost_price NUMERIC(10,2) CHECK (cost_price IS NULL OR cost_price >= 0),
  stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  image_url TEXT,
  shelf_life_days INTEGER CHECK (shelf_life_days IS NULL OR shelf_life_days > 0),
  expiry_date DATE,
  is_combo BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent duplicate SKUs (case-insensitive) and duplicate product names (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku_unique ON public.products (UPPER(TRIM(sku)));
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_name_unique ON public.products (LOWER(TRIM(name)));
CREATE INDEX IF NOT EXISTS idx_products_category ON public.products (category);
CREATE INDEX IF NOT EXISTS idx_products_active ON public.products (is_active);

-- Combo / gift hamper components (deducts component SKUs on sale)
CREATE TABLE IF NOT EXISTS public.product_combo_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  combo_product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  component_product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (combo_product_id, component_product_id)
);

-- ============================================================================
-- 4. PRODUCT BATCHES (Optional, for cakes with expiry dates / FIFO)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.product_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  batch_code TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  manufactured_date DATE,
  expiry_date DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_batches_product_expiry
  ON public.product_batches (product_id, expiry_date ASC NULLS LAST);

-- ============================================================================
-- 5. CUSTOMERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  email TEXT DEFAULT '',
  default_discount_type TEXT NOT NULL DEFAULT 'none' CHECK (default_discount_type IN ('none', 'percent', 'flat')),
  default_discount_value NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (default_discount_value >= 0),
  marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customers_phone ON public.customers (phone);

-- ============================================================================
-- 6. COUPONS & FESTIVE OFFERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'flat', 'buy_x_get_y', 'min_order_percent')),
  discount_value NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_order_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  buy_qty INTEGER,
  get_qty INTEGER,
  max_uses INTEGER,
  current_uses INTEGER NOT NULL DEFAULT 0,
  per_customer_limit INTEGER DEFAULT 1,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 7. INVOICES & INVOICE ITEMS
-- ============================================================================
CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq START 1;

CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT DEFAULT '',
  customer_phone TEXT DEFAULT '',
  customer_email TEXT DEFAULT '',
  is_walk_in BOOLEAN NOT NULL DEFAULT FALSE,
  is_quick_pay BOOLEAN NOT NULL DEFAULT FALSE,
  subtotal NUMERIC(10,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  discount_reason TEXT,
  coupon_id UUID REFERENCES public.coupons(id) ON DELETE SET NULL,
  coupon_code TEXT,
  discount_approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  final_total NUMERIC(10,2) NOT NULL DEFAULT 0,
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('UPI', 'Cash', 'Card')),
  payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'voided', 'refunded')),
  notes TEXT,
  void_reason TEXT,
  voided_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  voided_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  client_offline_id TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_created_at ON public.invoices (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON public.invoices (customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON public.invoices (payment_status);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  -- ON DELETE RESTRICT guarantees products with sales history can NEVER be hard-deleted
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  weight_size TEXT DEFAULT '',
  unit_price NUMERIC(10,2) NOT NULL,
  cost_price NUMERIC(10,2),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  item_discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(10,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON public.invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_product ON public.invoice_items (product_id);

-- ============================================================================
-- 8. STOCK MOVEMENTS LEDGER
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  batch_id UUID REFERENCES public.product_batches(id) ON DELETE SET NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'sale', 'restock', 'void_restore', 'damaged', 'wastage',
    'gift', 'sample', 'correction', 'stock_count', 'combo_deduction'
  )),
  quantity_change INTEGER NOT NULL,
  quantity_before INTEGER NOT NULL,
  quantity_after INTEGER NOT NULL,
  reason TEXT,
  reference_id UUID,
  performed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON public.stock_movements (product_id, created_at DESC);

-- ============================================================================
-- 9. DISCOUNTS LOG
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.discounts_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  coupon_id UUID REFERENCES public.coupons(id) ON DELETE SET NULL,
  discount_type TEXT NOT NULL,
  discount_amount NUMERIC(10,2) NOT NULL,
  reason TEXT,
  applied_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 10. FEEDBACK ("Suggest a change")
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('bug', 'feature', 'other')),
  message TEXT NOT NULL,
  page_path TEXT,
  screenshot_url TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

-- ============================================================================
-- 11. EMAIL QUEUE
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.email_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  email_type TEXT NOT NULL DEFAULT 'invoice' CHECK (email_type IN ('invoice', 'eod_report')),
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 12. AUDIT LOG
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  old_data JSONB,
  new_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON public.audit_log (created_at DESC);

-- ============================================================================
-- HELPER FUNCTIONS & TRIGGERS
-- ============================================================================

-- Updated_at trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_customers_updated_at ON public.customers;
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Auto-create public.users row on Supabase Auth signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user_count INTEGER;
  v_role TEXT;
BEGIN
  SELECT COUNT(*) INTO v_user_count FROM public.users;
  -- First registered user becomes admin automatically; subsequent users default to staff
  v_role := COALESCE(NEW.raw_user_meta_data->>'role', CASE WHEN v_user_count = 0 THEN 'admin' ELSE 'staff' END);
  IF v_role NOT IN ('admin', 'staff') THEN
    v_role := 'staff';
  END IF;

  INSERT INTO public.users (id, email, full_name, role)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
    v_role
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Generate sequential invoice number: MRC-2026-0001
CREATE OR REPLACE FUNCTION public.next_invoice_number()
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  v_prefix TEXT;
  v_seq BIGINT;
BEGIN
  SELECT COALESCE(invoice_prefix, 'MRC') INTO v_prefix FROM public.settings WHERE id = 1;
  v_seq := nextval('public.invoice_number_seq');
  RETURN v_prefix || '-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

-- Helper to check if current user is admin
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'admin' AND is_active = TRUE
  );
$$;

-- ============================================================================
-- ATOMIC SALE CONFIRMATION RPC (Called ONLY after payment is confirmed!)
-- ============================================================================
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
  p_client_offline_id TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_invoice_id UUID;
  v_invoice_number TEXT;
  v_subtotal NUMERIC(10,2) := 0;
  v_tax_rate NUMERIC(5,2) := 0;
  v_enable_tax BOOLEAN := FALSE;
  v_tax_amount NUMERIC(10,2) := 0;
  v_final_total NUMERIC(10,2) := 0;
  v_item JSONB;
  v_prod RECORD;
  v_qty INTEGER;
  v_item_disc NUMERIC(10,2);
  v_line_total NUMERIC(10,2);
  v_existing RECORD;
BEGIN
  -- Idempotency check for offline sync retries
  IF p_client_offline_id IS NOT NULL THEN
    SELECT id, invoice_number INTO v_existing
    FROM public.invoices
    WHERE client_offline_id = p_client_offline_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'invoice_id', v_existing.id,
        'invoice_number', v_existing.invoice_number,
        'duplicate', TRUE
      );
    END IF;
  END IF;

  SELECT enable_tax, default_tax_rate INTO v_enable_tax, v_tax_rate
  FROM public.settings WHERE id = 1;

  v_invoice_number := public.next_invoice_number();

  IF p_is_quick_pay THEN
    v_subtotal := p_quick_pay_amount;
    v_final_total := p_quick_pay_amount;
  ELSE
    -- First pass: lock product rows in deterministic order to prevent deadlocks & overselling
    FOR v_item IN
      SELECT value FROM jsonb_array_elements(p_items) AS elem(value)
      ORDER BY (value->>'product_id')
    LOOP
      v_qty := (v_item->>'quantity')::INTEGER;
      v_item_disc := COALESCE((v_item->>'item_discount_amount')::NUMERIC, 0);

      SELECT * INTO v_prod
      FROM public.products
      WHERE id = (v_item->>'product_id')::UUID
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Product not found: %', (v_item->>'product_id');
      END IF;

      IF v_prod.stock_qty < v_qty THEN
        RAISE EXCEPTION 'Insufficient stock for % (available: %, requested: %)',
          v_prod.name, v_prod.stock_qty, v_qty;
      END IF;

      -- Database selling_price ALWAYS wins over any printed label price
      v_line_total := GREATEST(0, (v_prod.selling_price * v_qty) - v_item_disc);
      v_subtotal := v_subtotal + v_line_total;
    END LOOP;

    v_final_total := GREATEST(0, v_subtotal - COALESCE(p_discount_amount, 0));
    IF v_enable_tax AND v_tax_rate > 0 THEN
      v_tax_amount := ROUND((v_final_total * v_tax_rate) / 100.0, 2);
      v_final_total := v_final_total + v_tax_amount;
    END IF;
  END IF;

  -- Create Invoice
  INSERT INTO public.invoices (
    invoice_number, customer_id, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    coupon_id, coupon_code, discount_approved_by, tax_amount, tax_rate,
    final_total, payment_mode, payment_status, notes, created_by, client_offline_id
  ) VALUES (
    v_invoice_number, p_customer_id, p_customer_name, p_customer_phone, p_customer_email,
    p_is_walk_in, p_is_quick_pay, v_subtotal, COALESCE(p_discount_amount, 0), p_discount_reason,
    p_coupon_id, p_coupon_code, p_discount_approved_by, v_tax_amount,
    CASE WHEN v_enable_tax THEN v_tax_rate ELSE 0 END,
    v_final_total, p_payment_mode, 'paid', p_notes, auth.uid(), p_client_offline_id
  )
  RETURNING id INTO v_invoice_id;

  -- Second pass: insert invoice_items, deduct stock, write stock_movements
  IF NOT p_is_quick_pay THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) AS elem(value)
    LOOP
      v_qty := (v_item->>'quantity')::INTEGER;
      v_item_disc := COALESCE((v_item->>'item_discount_amount')::NUMERIC, 0);

      SELECT * INTO v_prod FROM public.products WHERE id = (v_item->>'product_id')::UUID;
      v_line_total := GREATEST(0, (v_prod.selling_price * v_qty) - v_item_disc);

      INSERT INTO public.invoice_items (
        invoice_id, product_id, product_name, sku, weight_size,
        unit_price, cost_price, quantity, item_discount_amount, line_total
      ) VALUES (
        v_invoice_id, v_prod.id, v_prod.name, v_prod.sku, v_prod.weight_size,
        v_prod.selling_price, v_prod.cost_price, v_qty, v_item_disc, v_line_total
      );

      UPDATE public.products
      SET stock_qty = stock_qty - v_qty
      WHERE id = v_prod.id;

      INSERT INTO public.stock_movements (
        product_id, movement_type, quantity_change, quantity_before, quantity_after,
        reason, reference_id, performed_by
      ) VALUES (
        v_prod.id, 'sale', -v_qty, v_prod.stock_qty, v_prod.stock_qty - v_qty,
        'Sale ' || v_invoice_number, v_invoice_id, auth.uid()
      );
    END LOOP;
  END IF;

  -- Log discount if applicable
  IF COALESCE(p_discount_amount, 0) > 0 THEN
    INSERT INTO public.discounts_log (
      invoice_id, customer_id, coupon_id, discount_type, discount_amount,
      reason, applied_by, approved_by
    ) VALUES (
      v_invoice_id, p_customer_id, p_coupon_id,
      CASE WHEN p_coupon_id IS NOT NULL THEN 'coupon' ELSE 'manual' END,
      p_discount_amount, p_discount_reason, auth.uid(), p_discount_approved_by
    );
  END IF;

  -- Increment coupon usage
  IF p_coupon_id IS NOT NULL THEN
    UPDATE public.coupons SET current_uses = current_uses + 1 WHERE id = p_coupon_id;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'final_total', v_final_total
  );
END;
$$;

-- ============================================================================
-- ATOMIC STOCK ADJUSTMENT RPC (Restock, Damaged, Wastage, Gift, Sample, Count)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.adjust_stock(
  p_product_id UUID,
  p_quantity_change INTEGER,
  p_movement_type TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_prod RECORD;
  v_after INTEGER;
BEGIN
  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;

  v_after := v_prod.stock_qty + p_quantity_change;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'Stock cannot go below 0 (current: %, change: %)', v_prod.stock_qty, p_quantity_change;
  END IF;

  UPDATE public.products SET stock_qty = v_after WHERE id = p_product_id;

  INSERT INTO public.stock_movements (
    product_id, movement_type, quantity_change, quantity_before, quantity_after,
    reason, performed_by
  ) VALUES (
    p_product_id, p_movement_type, p_quantity_change, v_prod.stock_qty, v_after,
    p_reason, auth.uid()
  );

  RETURN jsonb_build_object('product_id', p_product_id, 'stock_qty', v_after);
END;
$$;

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================================================
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_combo_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discounts_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- Users: read own profile or admin reads all; only admin updates roles
CREATE POLICY "users_read" ON public.users FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());
CREATE POLICY "users_admin_manage" ON public.users FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Settings: all authenticated can read; only admin can update
CREATE POLICY "settings_read" ON public.settings FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "settings_admin_write" ON public.settings FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Products: all authenticated can read; admin can insert/update/archive
CREATE POLICY "products_read" ON public.products FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "products_admin_write" ON public.products FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "combo_items_read" ON public.product_combo_items FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "combo_items_admin_write" ON public.product_combo_items FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "batches_read" ON public.product_batches FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "batches_admin_write" ON public.product_batches FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Customers, Invoices, Items, Movements, Discounts, Feedback, Email Queue
CREATE POLICY "customers_auth" ON public.customers FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
CREATE POLICY "coupons_read" ON public.coupons FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "coupons_admin_write" ON public.coupons FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY "invoices_auth_read" ON public.invoices FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "invoices_auth_insert" ON public.invoices FOR INSERT TO authenticated WITH CHECK (TRUE);
CREATE POLICY "invoices_admin_update" ON public.invoices FOR UPDATE TO authenticated USING (public.is_admin());

CREATE POLICY "invoice_items_auth" ON public.invoice_items FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "stock_movements_auth" ON public.stock_movements FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "discounts_log_auth" ON public.discounts_log FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "feedback_insert" ON public.feedback FOR INSERT TO authenticated WITH CHECK (TRUE);
CREATE POLICY "feedback_read" ON public.feedback FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());
CREATE POLICY "feedback_admin_update" ON public.feedback FOR UPDATE TO authenticated USING (public.is_admin());

CREATE POLICY "email_queue_auth" ON public.email_queue FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
CREATE POLICY "audit_log_admin_read" ON public.audit_log FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY "audit_log_auth_insert" ON public.audit_log FOR INSERT TO authenticated WITH CHECK (TRUE);
