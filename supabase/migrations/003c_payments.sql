-- ============================================================================
-- Migration 003c: Split Payments Table + Exact Brand Ledger Allocation
-- Updates complete_sale() and void_invoice() for:
--   - UPI / Cash / Split payments (stored in public.payments)
--   - Exact pro-rata bill discount allocation + rounding remainder on largest line
--   - Brand-scoped coupons (100% borne by coupon.brand_id)
--   - Cross-brand combo attribution by component selling_price * qty
--   - Append-only ledger_entries on sale and reversing rows on void/refund
-- ============================================================================

ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_payment_mode_check;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_payment_mode_check
  CHECK (payment_mode IN ('UPI', 'Cash', 'Split', 'Card'));

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  mode TEXT NOT NULL CHECK (mode IN ('UPI', 'Cash')),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  upi_account_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_invoice ON public.payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_created ON public.payments (created_at DESC);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payments_active_read" ON public.payments;
CREATE POLICY "payments_active_read" ON public.payments
  FOR SELECT TO authenticated USING (public.is_active_user());

-- Backfill one payment row for any historical paid invoice missing a payments row
INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id, created_at)
SELECT
  i.id,
  CASE WHEN i.payment_mode = 'Cash' THEN 'Cash' ELSE 'UPI' END,
  i.final_total,
  i.upi_account_id,
  i.created_at
FROM public.invoices i
WHERE i.final_total > 0
  AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.invoice_id = i.id);

-- ----------------------------------------------------------------------------
-- Updated complete_sale() with exact brand ledger + Split payments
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
  p_apply_customer_default BOOLEAN DEFAULT TRUE,
  p_payments JSONB DEFAULT NULL,
  p_upi_account_id UUID DEFAULT NULL,
  p_quick_pay_brand_id TEXT DEFAULT 'la_isla_bonita'
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_invoice_id UUID;
  v_invoice_number TEXT;
  v_is_admin BOOLEAN;
  v_biller_name TEXT;
  v_staff_limit NUMERIC(5,2);
  v_stacking TEXT;
  v_subtotal_gross NUMERIC(10,2) := 0;
  v_total_item_disc NUMERIC(10,2) := 0;
  v_subtotal_after_items NUMERIC(10,2) := 0;
  v_customer_id UUID := p_customer_id;
  v_clean_phone TEXT := regexp_replace(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_cust public.customers%ROWTYPE;
  v_cust_disc NUMERIC(10,2) := 0;
  v_coupon public.coupons%ROWTYPE;
  v_coupon_disc NUMERIC(10,2) := 0;
  v_coupon_brand_base NUMERIC(10,2) := 0;
  v_coupon_used_by_cust INTEGER := 0;
  v_manual_disc NUMERIC(10,2) := GREATEST(0, ROUND(COALESCE(p_discount_amount, 0), 2));
  v_bill_disc NUMERIC(10,2) := 0;
  v_shared_bill_disc NUMERIC(10,2) := 0;
  v_brand_coupon_disc NUMERIC(10,2) := 0;
  v_total_disc_pct NUMERIC(8,4) := 0;
  v_final_total NUMERIC(10,2) := 0;
  v_approved_by UUID := NULL;
  v_approval public.discount_approvals%ROWTYPE;
  v_line RECORD;
  v_prod RECORD;
  v_comp RECORD;
  v_existing RECORD;
  v_unit_prices NUMERIC[];
  v_free_count INTEGER;
  v_group_size INTEGER;
  v_effective_payment_mode TEXT := p_payment_mode;
  v_payments_sum NUMERIC(10,2) := 0;
  v_distinct_modes INTEGER := 0;
  v_pay RECORD;
  v_alloc_sum NUMERIC(10,2) := 0;
  v_remainder NUMERIC(10,2) := 0;
  v_largest_item_id UUID;
  v_net_check NUMERIC(10,2) := 0;
  v_comp_total_weight NUMERIC(12,2);
  v_comp_share NUMERIC(10,2);
  v_qp_brand TEXT := COALESCE(NULLIF(TRIM(p_quick_pay_brand_id), ''), 'la_isla_bonita');
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  -- Idempotency check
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
  SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) INTO v_biller_name
  FROM public.users WHERE id = auth.uid();

  SELECT staff_max_discount_percent, discount_stacking
  INTO v_staff_limit, v_stacking
  FROM public.settings WHERE id = 1;
  v_staff_limit := COALESCE(v_staff_limit, 10);
  v_stacking := COALESCE(v_stacking, 'best_of');

  -- Upsert customer inside transaction when 10-digit phone provided
  IF NOT p_is_walk_in AND LENGTH(v_clean_phone) = 10 THEN
    INSERT INTO public.customers (phone, name, email)
    VALUES (
      v_clean_phone,
      COALESCE(NULLIF(TRIM(p_customer_name), ''), 'Customer'),
      TRIM(COALESCE(p_customer_email, ''))
    )
    ON CONFLICT (phone) DO UPDATE
      SET name = COALESCE(NULLIF(TRIM(EXCLUDED.name), ''), public.customers.name),
          email = COALESCE(NULLIF(TRIM(EXCLUDED.email), ''), public.customers.email)
    RETURNING * INTO v_cust;
    v_customer_id := v_cust.id;
  ELSIF NOT p_is_walk_in AND v_customer_id IS NOT NULL THEN
    SELECT * INTO v_cust FROM public.customers WHERE id = v_customer_id;
  END IF;

  v_invoice_number := public.next_invoice_number();

  -- Temp table for merged cart lines + exact allocation (transaction-local)
  CREATE TEMP TABLE IF NOT EXISTS _tmp_sale_lines (
    product_id UUID,
    brand_id TEXT,
    product_name TEXT,
    sku TEXT,
    weight_size TEXT,
    unit_price NUMERIC(10,2),
    cost_price NUMERIC(10,2),
    is_combo BOOLEAN,
    qty INTEGER,
    line_gross NUMERIC(10,2),
    item_disc NUMERIC(10,2),
    line_after_item NUMERIC(10,2),
    alloc_disc NUMERIC(10,2) DEFAULT 0,
    net_amount NUMERIC(10,2) DEFAULT 0
  ) ON COMMIT DROP;
  TRUNCATE _tmp_sale_lines;

  IF p_is_quick_pay THEN
    IF COALESCE(p_quick_pay_amount, 0) <= 0 THEN
      RAISE EXCEPTION 'Quick Pay amount must be greater than 0.';
    END IF;
    v_subtotal_after_items := ROUND(p_quick_pay_amount, 2);
    v_final_total := v_subtotal_after_items;
  ELSE
    -- Pass 1: Merge duplicates, lock products & combo components, validate stock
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

      INSERT INTO _tmp_sale_lines (
        product_id, brand_id, product_name, sku, weight_size,
        unit_price, cost_price, is_combo, qty,
        line_gross, item_disc, line_after_item
      ) VALUES (
        v_prod.id,
        v_prod.brand_id,
        v_prod.name,
        v_prod.sku,
        COALESCE(v_prod.weight_size, ''),
        v_prod.selling_price,
        v_prod.cost_price,
        v_prod.is_combo,
        v_line.qty,
        ROUND(v_prod.selling_price * v_line.qty, 2),
        LEAST(ROUND(v_prod.selling_price * v_line.qty, 2), v_line.item_disc),
        GREATEST(0, ROUND(v_prod.selling_price * v_line.qty - LEAST(ROUND(v_prod.selling_price * v_line.qty, 2), v_line.item_disc), 2))
      );
    END LOOP;

    SELECT
      COALESCE(SUM(line_gross), 0),
      COALESCE(SUM(item_disc), 0),
      COALESCE(SUM(line_after_item), 0)
    INTO v_subtotal_gross, v_total_item_disc, v_subtotal_after_items
    FROM _tmp_sale_lines;

    -- Customer Default Discount
    IF NOT p_is_walk_in AND p_apply_customer_default AND v_cust.id IS NOT NULL
       AND v_cust.default_discount_type <> 'none' AND v_cust.default_discount_value > 0 THEN
      IF v_cust.default_discount_type = 'percent' THEN
        v_cust_disc := LEAST(v_subtotal_after_items, ROUND(v_subtotal_after_items * v_cust.default_discount_value / 100.0, 2));
      ELSE
        v_cust_disc := LEAST(v_subtotal_after_items, ROUND(v_cust.default_discount_value, 2));
      END IF;
    END IF;

    -- Server-side Coupon Validation (respecting optional coupons.brand_id)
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

      -- Coupon eligible base: brand-specific lines if coupon.brand_id is set, else full cart
      SELECT COALESCE(SUM(line_after_item), 0)
      INTO v_coupon_brand_base
      FROM _tmp_sale_lines
      WHERE v_coupon.brand_id IS NULL OR brand_id = v_coupon.brand_id;

      IF v_coupon.min_order_amount > 0 AND v_coupon_brand_base < v_coupon.min_order_amount THEN
        RAISE EXCEPTION 'Minimum order of Rs % required for coupon "%".', v_coupon.min_order_amount, v_coupon.code;
      END IF;

      IF v_coupon.discount_type IN ('percent', 'min_order_percent') THEN
        v_coupon_disc := LEAST(v_coupon_brand_base, ROUND(v_coupon_brand_base * v_coupon.discount_value / 100.0, 2));
      ELSIF v_coupon.discount_type = 'flat' THEN
        v_coupon_disc := LEAST(v_coupon_brand_base, ROUND(v_coupon.discount_value, 2));
      ELSIF v_coupon.discount_type = 'buy_x_get_y' THEN
        v_group_size := COALESCE(v_coupon.buy_qty, 2) + COALESCE(v_coupon.get_qty, 1);
        SELECT ARRAY_AGG(t.unit_price ORDER BY t.unit_price ASC)
        INTO v_unit_prices
        FROM _tmp_sale_lines t
        CROSS JOIN generate_series(1, t.qty)
        WHERE v_coupon.brand_id IS NULL OR t.brand_id = v_coupon.brand_id;

        IF COALESCE(array_length(v_unit_prices, 1), 0) < v_group_size THEN
          RAISE EXCEPTION 'Not enough eligible items for Buy % Get % coupon.', COALESCE(v_coupon.buy_qty, 2), COALESCE(v_coupon.get_qty, 1);
        END IF;
        v_free_count := (array_length(v_unit_prices, 1) / v_group_size) * COALESCE(v_coupon.get_qty, 1);
        SELECT COALESCE(SUM(val), 0) INTO v_coupon_disc
        FROM unnest(v_unit_prices[1:v_free_count]) AS val;
        v_coupon_disc := LEAST(v_coupon_brand_base, ROUND(v_coupon_disc, 2));
      END IF;
    END IF;

    -- Apply best_of vs stack
    IF v_stacking = 'stack' THEN
      v_bill_disc := LEAST(v_subtotal_after_items, ROUND(v_cust_disc + v_coupon_disc + v_manual_disc, 2));
      IF p_coupon_id IS NOT NULL AND v_coupon.id IS NOT NULL AND v_coupon.brand_id IS NOT NULL AND v_coupon_disc > 0 THEN
        v_brand_coupon_disc := v_coupon_disc;
        v_shared_bill_disc := GREATEST(0, ROUND(v_bill_disc - v_brand_coupon_disc, 2));
      ELSE
        v_shared_bill_disc := v_bill_disc;
      END IF;
    ELSE
      v_bill_disc := LEAST(v_subtotal_after_items, GREATEST(v_cust_disc, v_coupon_disc, v_manual_disc));
      IF p_coupon_id IS NOT NULL AND v_coupon.id IS NOT NULL AND v_coupon.brand_id IS NOT NULL AND v_coupon_disc = v_bill_disc AND v_coupon_disc > 0 THEN
        v_brand_coupon_disc := v_coupon_disc;
        v_shared_bill_disc := 0;
      ELSE
        v_shared_bill_disc := v_bill_disc;
      END IF;
    END IF;

    -- Staff discount cap + approval token verification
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

    v_final_total := GREATEST(0, ROUND(v_subtotal_after_items - v_bill_disc, 2));

    -- Section 4.2: Allocate brand-specific coupon discount first
    IF v_brand_coupon_disc > 0 AND v_coupon_brand_base > 0 THEN
      UPDATE _tmp_sale_lines
      SET alloc_disc = ROUND(v_brand_coupon_disc * line_after_item / v_coupon_brand_base, 2)
      WHERE brand_id = v_coupon.brand_id;

      SELECT COALESCE(SUM(alloc_disc), 0) INTO v_alloc_sum
      FROM _tmp_sale_lines WHERE brand_id = v_coupon.brand_id;
      v_remainder := ROUND(v_brand_coupon_disc - v_alloc_sum, 2);
      IF v_remainder <> 0 THEN
        SELECT product_id INTO v_largest_item_id
        FROM _tmp_sale_lines
        WHERE brand_id = v_coupon.brand_id
        ORDER BY line_after_item DESC, product_id ASC LIMIT 1;
        UPDATE _tmp_sale_lines SET alloc_disc = alloc_disc + v_remainder WHERE product_id = v_largest_item_id;
      END IF;
    END IF;

    -- Section 4.2: Allocate shared bill discount pro-rata across all lines
    IF v_shared_bill_disc > 0 AND v_subtotal_after_items > 0 THEN
      UPDATE _tmp_sale_lines
      SET alloc_disc = alloc_disc + ROUND(v_shared_bill_disc * line_after_item / v_subtotal_after_items, 2)
      WHERE TRUE;

      SELECT COALESCE(SUM(alloc_disc), 0) INTO v_alloc_sum FROM _tmp_sale_lines;
      v_remainder := ROUND(v_bill_disc - v_alloc_sum, 2);
      IF v_remainder <> 0 THEN
        SELECT product_id INTO v_largest_item_id
        FROM _tmp_sale_lines
        ORDER BY line_after_item DESC, product_id ASC LIMIT 1;
        UPDATE _tmp_sale_lines SET alloc_disc = alloc_disc + v_remainder WHERE product_id = v_largest_item_id;
      END IF;
    END IF;

    UPDATE _tmp_sale_lines
    SET net_amount = ROUND(line_after_item - alloc_disc, 2)
    WHERE TRUE;

    -- Invariant check: sum(net_amount) MUST equal final_total
    SELECT COALESCE(SUM(net_amount), 0) INTO v_net_check FROM _tmp_sale_lines;
    IF ABS(v_net_check - v_final_total) > 0.01 THEN
      RAISE EXCEPTION 'ALLOCATION_INVARIANT_FAILED: sum(net_amount)=% <> final_total=%', v_net_check, v_final_total;
    END IF;
  END IF;

  -- Expected total check (B-01)
  IF p_expected_total IS NOT NULL AND ABS(ROUND(p_expected_total, 2) - v_final_total) > 0.01 THEN
    RAISE EXCEPTION 'TOTAL_MISMATCH: Expected %, server computed %.',
      ROUND(p_expected_total, 2), v_final_total;
  END IF;

  -- Section 3.4: Validate p_payments if supplied
  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    SELECT
      COALESCE(SUM(ROUND((elem->>'amount')::NUMERIC, 2)), 0),
      COUNT(DISTINCT (elem->>'mode'))
    INTO v_payments_sum, v_distinct_modes
    FROM jsonb_array_elements(p_payments) AS elem;

    IF v_final_total > 0 AND ABS(v_payments_sum - v_final_total) > 0.01 THEN
      RAISE EXCEPTION 'PAYMENT_MISMATCH: Payments sum (%) does not equal final total (%).',
        v_payments_sum, v_final_total;
    END IF;

    IF v_distinct_modes > 1 THEN
      v_effective_payment_mode := 'Split';
    ELSE
      SELECT (elem->>'mode') INTO v_effective_payment_mode
      FROM jsonb_array_elements(p_payments) AS elem LIMIT 1;
    END IF;
  END IF;

  -- Create Invoice
  INSERT INTO public.invoices (
    invoice_number, payment_ref, upi_account_id, quick_pay_brand_id, created_by_name,
    customer_id, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    coupon_id, coupon_code, discount_approved_by, tax_amount, tax_rate,
    final_total, payment_mode, payment_status, notes, created_by, client_offline_id
  ) VALUES (
    v_invoice_number, p_payment_ref, p_upi_account_id,
    CASE WHEN p_is_quick_pay THEN v_qp_brand ELSE NULL END,
    v_biller_name,
    v_customer_id,
    CASE WHEN p_is_walk_in THEN 'Walk-in Customer' ELSE COALESCE(p_customer_name, '') END,
    CASE WHEN p_is_walk_in THEN '' ELSE v_clean_phone END,
    CASE WHEN p_is_walk_in THEN '' ELSE TRIM(COALESCE(p_customer_email, '')) END,
    p_is_walk_in, p_is_quick_pay, v_subtotal_after_items, v_bill_disc, p_discount_reason,
    CASE WHEN v_coupon_disc > 0 THEN p_coupon_id ELSE NULL END,
    CASE WHEN v_coupon_disc > 0 THEN COALESCE(v_coupon.code, p_coupon_code) ELSE NULL END,
    v_approved_by, 0, 0,
    v_final_total, v_effective_payment_mode, 'paid', p_notes, auth.uid(), p_client_offline_id
  )
  RETURNING id INTO v_invoice_id;

  -- Insert payments rows
  IF v_final_total > 0 THEN
    IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
      FOR v_pay IN
        SELECT
          (elem->>'mode') AS mode,
          ROUND((elem->>'amount')::NUMERIC, 2) AS amount
        FROM jsonb_array_elements(p_payments) AS elem
      LOOP
        IF v_pay.mode NOT IN ('UPI', 'Cash') OR v_pay.amount <= 0 THEN
          RAISE EXCEPTION 'Invalid payment entry: mode=%, amount=%', v_pay.mode, v_pay.amount;
        END IF;
        INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id)
        VALUES (
          v_invoice_id, v_pay.mode, v_pay.amount,
          CASE WHEN v_pay.mode = 'UPI' THEN p_upi_account_id ELSE NULL END
        );
      END LOOP;
    ELSE
      INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id)
      VALUES (
        v_invoice_id,
        CASE WHEN v_effective_payment_mode = 'Cash' THEN 'Cash' ELSE 'UPI' END,
        v_final_total,
        CASE WHEN v_effective_payment_mode = 'Cash' THEN NULL ELSE p_upi_account_id END
      );
    END IF;
  END IF;

  -- Write invoice_items, deduct stock, write stock_movements & append-only ledger_entries
  IF p_is_quick_pay THEN
    INSERT INTO public.ledger_entries (
      invoice_id, brand_id, entry_type, gross, deal_discount, item_discount,
      bill_discount, net, cogs, payment_mode, created_by
    ) VALUES (
      v_invoice_id, v_qp_brand, 'sale', v_final_total, 0, 0,
      0, v_final_total, 0, v_effective_payment_mode, auth.uid()
    );
  ELSE
    -- Temp accumulator for brand ledger (handles cross-brand combos cleanly)
    CREATE TEMP TABLE IF NOT EXISTS _tmp_brand_ledger (
      brand_id TEXT,
      gross NUMERIC(10,2),
      item_disc NUMERIC(10,2),
      bill_disc NUMERIC(10,2),
      net NUMERIC(10,2),
      cogs NUMERIC(10,2)
    ) ON COMMIT DROP;
    TRUNCATE _tmp_brand_ledger;

    FOR v_line IN SELECT * FROM _tmp_sale_lines LOOP
      SELECT * INTO v_prod FROM public.products WHERE id = v_line.product_id;

      INSERT INTO public.invoice_items (
        invoice_id, product_id, brand_id, product_name, sku, weight_size,
        unit_price, cost_price, quantity, item_discount_amount,
        allocated_discount, deal_discount_amount, line_total, net_amount
      ) VALUES (
        v_invoice_id, v_line.product_id, v_line.brand_id, v_line.product_name, v_line.sku, v_line.weight_size,
        v_line.unit_price, v_line.cost_price, v_line.qty, v_line.item_disc,
        v_line.alloc_disc, 0, v_line.line_after_item, v_line.net_amount
      );

      UPDATE public.products SET stock_qty = stock_qty - v_line.qty WHERE id = v_line.product_id;

      INSERT INTO public.stock_movements (
        product_id, movement_type, quantity_change, quantity_before, quantity_after,
        reason, reference_id, performed_by
      ) VALUES (
        v_line.product_id, 'sale', -v_line.qty, v_prod.stock_qty, v_prod.stock_qty - v_line.qty,
        'Sale ' || v_invoice_number, v_invoice_id, auth.uid()
      );

      -- Section 4.3: Combo component deduction + cross-brand ledger split
      v_comp_total_weight := 0;
      IF v_line.is_combo THEN
        SELECT COALESCE(SUM(cp.selling_price * pci.quantity), 0)
        INTO v_comp_total_weight
        FROM public.product_combo_items pci
        JOIN public.products cp ON cp.id = pci.component_product_id
        WHERE pci.combo_product_id = v_line.product_id;

        FOR v_comp IN
          SELECT pci.component_product_id, pci.quantity AS comp_qty, cp.stock_qty AS comp_stock,
                 cp.brand_id AS comp_brand, cp.selling_price AS comp_price, cp.cost_price AS comp_cost
          FROM public.product_combo_items pci
          JOIN public.products cp ON cp.id = pci.component_product_id
          WHERE pci.combo_product_id = v_line.product_id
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
            'Combo ' || v_line.sku || ' on ' || v_invoice_number, v_invoice_id, auth.uid()
          );

          IF v_comp_total_weight > 0 THEN
            v_comp_share := (v_comp.comp_price * v_comp.comp_qty) / v_comp_total_weight;
            INSERT INTO _tmp_brand_ledger (brand_id, gross, item_disc, bill_disc, net, cogs)
            VALUES (
              v_comp.comp_brand,
              ROUND(v_line.line_gross * v_comp_share, 2),
              ROUND(v_line.item_disc * v_comp_share, 2),
              ROUND(v_line.alloc_disc * v_comp_share, 2),
              ROUND(v_line.net_amount * v_comp_share, 2),
              ROUND(COALESCE(v_comp.comp_cost, 0) * v_comp.comp_qty * v_line.qty, 2)
            );
          END IF;
        END LOOP;
      END IF;

      -- Regular product (or combo with no defined components yet)
      IF NOT v_line.is_combo OR v_comp_total_weight <= 0 THEN
        INSERT INTO _tmp_brand_ledger (brand_id, gross, item_disc, bill_disc, net, cogs)
        VALUES (
          v_line.brand_id,
          v_line.line_gross,
          v_line.item_disc,
          v_line.alloc_disc,
          v_line.net_amount,
          ROUND(COALESCE(v_line.cost_price, 0) * v_line.qty, 2)
        );
      END IF;
    END LOOP;

    -- Insert one consolidated ledger_entries row per brand
    INSERT INTO public.ledger_entries (
      invoice_id, brand_id, entry_type, gross, deal_discount, item_discount,
      bill_discount, net, cogs, payment_mode, created_by
    )
    SELECT
      v_invoice_id,
      brand_id,
      'sale',
      SUM(gross),
      0,
      SUM(item_disc),
      SUM(bill_disc),
      SUM(net),
      SUM(cogs),
      v_effective_payment_mode,
      auth.uid()
    FROM _tmp_brand_ledger
    GROUP BY brand_id;
  END IF;

  -- Log discounts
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
    'payment_mode', v_effective_payment_mode,
    'subtotal', v_subtotal_after_items,
    'discount_amount', v_bill_disc,
    'final_total', v_final_total
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- Updated void_invoice(): append reversing negative ledger_entries rows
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

  -- Append reversing negative ledger rows (never edit/delete original rows)
  INSERT INTO public.ledger_entries (
    invoice_id, brand_id, entry_type, gross, deal_discount, item_discount,
    bill_discount, net, cogs, payment_mode, created_by
  )
  SELECT
    invoice_id,
    brand_id,
    CASE WHEN p_status = 'refunded' THEN 'refund' ELSE 'void' END,
    -gross,
    -deal_discount,
    -item_discount,
    -bill_discount,
    -net,
    -cogs,
    payment_mode,
    auth.uid()
  FROM public.ledger_entries
  WHERE invoice_id = p_invoice_id AND entry_type = 'sale';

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
