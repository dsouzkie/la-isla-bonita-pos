-- ============================================================================
-- Migration 003f: Brand Access Control, Safe Views & Analytics RPCs (Phase 2)
-- Security is enforced in Postgres (RLS + RPCs). Admin does NOT bypass has_brand().
-- ============================================================================

-- 1. Brand access helpers
CREATE OR REPLACE FUNCTION public.has_brand(b TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_brand_access uba
    JOIN public.users u ON u.id = uba.user_id
    WHERE uba.user_id = auth.uid()
      AND u.is_active = TRUE
      AND uba.brand_id = b
  );
$$;

CREATE OR REPLACE FUNCTION public.is_dual_brand_owner()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_brand('la_isla_bonita') AND public.has_brand('marcelinos');
$$;

-- Bootstrap: grant all currently active admins access to both brands if not yet assigned
INSERT INTO public.user_brand_access (user_id, brand_id)
SELECT u.id, b.id
FROM public.users u
CROSS JOIN public.brands b
WHERE u.role = 'admin' AND u.is_active = TRUE
ON CONFLICT (user_id, brand_id) DO NOTHING;

-- Grant currently active staff access to la_isla_bonita by default if not yet assigned
INSERT INTO public.user_brand_access (user_id, brand_id)
SELECT u.id, 'la_isla_bonita'
FROM public.users u
WHERE u.role = 'staff' AND u.is_active = TRUE
ON CONFLICT (user_id, brand_id) DO NOTHING;

-- 2. RLS policies on user_brand_access, ledger_entries, partners
DROP POLICY IF EXISTS "uba_read_own_or_owner" ON public.user_brand_access;
CREATE POLICY "uba_read_own_or_owner" ON public.user_brand_access
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR (public.is_admin() AND public.is_dual_brand_owner()));

DROP POLICY IF EXISTS "uba_owner_manage" ON public.user_brand_access;
CREATE POLICY "uba_owner_manage" ON public.user_brand_access
  FOR ALL TO authenticated
  USING (public.is_admin() AND public.is_dual_brand_owner())
  WITH CHECK (public.is_admin() AND public.is_dual_brand_owner());

DROP POLICY IF EXISTS "ledger_brand_read" ON public.ledger_entries;
CREATE POLICY "ledger_brand_read" ON public.ledger_entries
  FOR SELECT TO authenticated
  USING (public.has_brand(brand_id));

DROP POLICY IF EXISTS "partners_brand_read" ON public.partners;
CREATE POLICY "partners_brand_read" ON public.partners
  FOR SELECT TO authenticated
  USING (public.has_brand(brand_id));

DROP POLICY IF EXISTS "partners_admin_manage" ON public.partners;
CREATE POLICY "partners_admin_manage" ON public.partners
  FOR ALL TO authenticated
  USING (public.is_admin() AND public.has_brand(brand_id))
  WITH CHECK (public.is_admin() AND public.has_brand(brand_id));

-- 3. Safe views masking cost_price for users without brand access or non-admins
CREATE OR REPLACE VIEW public.products_safe AS
SELECT
  id, sku, name, category, brand_id, weight_size, selling_price,
  CASE WHEN public.is_admin() AND public.has_brand(brand_id) THEN cost_price ELSE NULL END AS cost_price,
  stock_qty, low_stock_threshold, image_url, shelf_life_days, expiry_date,
  is_combo, is_active, created_at, updated_at
FROM public.products;

CREATE OR REPLACE VIEW public.invoice_items_safe AS
SELECT
  id, invoice_id, product_id, brand_id, product_name, sku, weight_size,
  unit_price,
  CASE WHEN public.is_admin() AND public.has_brand(COALESCE(brand_id, 'la_isla_bonita')) THEN cost_price ELSE NULL END AS cost_price,
  quantity, item_discount_amount, allocated_discount, deal_discount_amount,
  line_total, net_amount
FROM public.invoice_items;

-- 4. Authoritative Brand Stats RPC (enforces has_brand server-side!)
CREATE OR REPLACE FUNCTION public.brand_stats(
  p_brand TEXT,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_gross NUMERIC(12,2) := 0;
  v_net NUMERIC(12,2) := 0;
  v_discounts NUMERIC(12,2) := 0;
  v_cogs NUMERIC(12,2) := 0;
  v_bills INTEGER := 0;
  v_units INTEGER := 0;
  v_void_count INTEGER := 0;
  v_void_amount NUMERIC(12,2) := 0;
  v_upi NUMERIC(12,2) := 0;
  v_cash NUMERIC(12,2) := 0;
  v_profit NUMERIC(12,2) := 0;
  v_margin NUMERIC(6,2) := NULL;
BEGIN
  IF p_brand = 'combined' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: Combined portal requires access to both brands.';
    END IF;
  ELSE
    IF NOT public.has_brand(p_brand) THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: You do not have access to brand %.', p_brand;
    END IF;
  END IF;

  -- Ledger net metrics (sales + voids/refunds net out cleanly)
  SELECT
    COALESCE(SUM(CASE WHEN entry_type = 'sale' THEN gross ELSE 0 END), 0),
    COALESCE(SUM(net), 0),
    COALESCE(SUM(CASE WHEN entry_type = 'sale' THEN (deal_discount + item_discount + bill_discount) ELSE 0 END), 0),
    COALESCE(SUM(cogs), 0),
    COUNT(DISTINCT CASE WHEN entry_type = 'sale' THEN invoice_id END),
    COUNT(DISTINCT CASE WHEN entry_type IN ('void', 'refund') THEN invoice_id END),
    COALESCE(SUM(CASE WHEN entry_type IN ('void', 'refund') THEN ABS(net) ELSE 0 END), 0)
  INTO v_gross, v_net, v_discounts, v_cogs, v_bills, v_void_count, v_void_amount
  FROM public.ledger_entries
  WHERE created_at >= p_from AND created_at <= p_to
    AND (p_brand = 'combined' OR brand_id = p_brand);

  -- Units sold (paid invoices only)
  SELECT COALESCE(SUM(ii.quantity), 0)
  INTO v_units
  FROM public.invoice_items ii
  JOIN public.invoices i ON i.id = ii.invoice_id
  WHERE i.payment_status = 'paid'
    AND i.created_at >= p_from AND i.created_at <= p_to
    AND (p_brand = 'combined' OR COALESCE(ii.brand_id, 'la_isla_bonita') = p_brand);

  -- Payment mix from public.payments (proportional to brand share on mixed bills)
  SELECT
    COALESCE(SUM(CASE WHEN p.mode = 'UPI' THEN ROUND(p.amount * (le.net / NULLIF(i.final_total, 0)), 2) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN p.mode = 'Cash' THEN ROUND(p.amount * (le.net / NULLIF(i.final_total, 0)), 2) ELSE 0 END), 0)
  INTO v_upi, v_cash
  FROM public.payments p
  JOIN public.invoices i ON i.id = p.invoice_id
  JOIN public.ledger_entries le ON le.invoice_id = i.id AND le.entry_type = 'sale'
  WHERE i.payment_status = 'paid'
    AND i.created_at >= p_from AND i.created_at <= p_to
    AND (p_brand = 'combined' OR le.brand_id = p_brand);

  v_profit := ROUND(v_net - v_cogs, 2);
  IF v_net > 0 THEN
    v_margin := ROUND((v_profit / v_net) * 100.0, 2);
  END IF;

  RETURN jsonb_build_object(
    'brand', p_brand,
    'gross_revenue', v_gross,
    'net_revenue', v_net,
    'bill_count', v_bills,
    'units_sold', v_units,
    'avg_bill', CASE WHEN v_bills > 0 THEN ROUND(v_net / v_bills, 2) ELSE 0 END,
    'total_discounts', v_discounts,
    'cogs', v_cogs,
    'gross_profit', v_profit,
    'margin_percent', v_margin,
    'void_count', v_void_count,
    'void_amount', v_void_amount,
    'upi_collected', v_upi,
    'cash_collected', v_cash
  );
END;
$$;

-- 5. Top Products RPC per brand
CREATE OR REPLACE FUNCTION public.brand_top_products(
  p_brand TEXT,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_brand = 'combined' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND';
    END IF;
  ELSIF NOT public.has_brand(p_brand) THEN
    RAISE EXCEPTION 'FORBIDDEN_BRAND';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB)
  INTO v_rows
  FROM (
    SELECT
      ii.product_id,
      ii.product_name AS name,
      ii.sku,
      COALESCE(ii.brand_id, 'la_isla_bonita') AS brand_id,
      SUM(ii.quantity)::INT AS units,
      ROUND(SUM(COALESCE(ii.net_amount, ii.line_total)), 2) AS revenue,
      ROUND(SUM(COALESCE(ii.net_amount, ii.line_total) - (COALESCE(ii.cost_price, 0) * ii.quantity)), 2) AS profit
    FROM public.invoice_items ii
    JOIN public.invoices i ON i.id = ii.invoice_id
    WHERE i.payment_status = 'paid'
      AND i.created_at >= p_from AND i.created_at <= p_to
      AND (p_brand = 'combined' OR COALESCE(ii.brand_id, 'la_isla_bonita') = p_brand)
    GROUP BY ii.product_id, ii.product_name, ii.sku, COALESCE(ii.brand_id, 'la_isla_bonita')
    ORDER BY units DESC, revenue DESC
    LIMIT 25
  ) t;

  RETURN v_rows;
END;
$$;

-- 6. Hourly Rush Times RPC (explicit Asia/Kolkata IST)
CREATE OR REPLACE FUNCTION public.brand_hourly(
  p_brand TEXT,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_brand = 'combined' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND';
    END IF;
  ELSIF NOT public.has_brand(p_brand) THEN
    RAISE EXCEPTION 'FORBIDDEN_BRAND';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB)
  INTO v_rows
  FROM (
    SELECT
      EXTRACT(HOUR FROM (le.created_at AT TIME ZONE 'Asia/Kolkata'))::INT AS hour,
      ROUND(SUM(le.net), 2) AS revenue,
      COUNT(DISTINCT le.invoice_id)::INT AS bills
    FROM public.ledger_entries le
    WHERE le.entry_type = 'sale'
      AND le.created_at >= p_from AND le.created_at <= p_to
      AND (p_brand = 'combined' OR le.brand_id = p_brand)
    GROUP BY 1
    ORDER BY 1 ASC
  ) t;

  RETURN v_rows;
END;
$$;

-- 7. Sales by Biller RPC
CREATE OR REPLACE FUNCTION public.brand_biller_stats(
  p_brand TEXT,
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_brand = 'combined' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND';
    END IF;
  ELSIF NOT public.has_brand(p_brand) THEN
    RAISE EXCEPTION 'FORBIDDEN_BRAND';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB)
  INTO v_rows
  FROM (
    SELECT
      COALESCE(i.created_by_name, u.full_name, u.email, 'Staff') AS biller_name,
      COUNT(DISTINCT le.invoice_id)::INT AS bills,
      ROUND(SUM(le.net), 2) AS revenue,
      ROUND(SUM(le.item_discount + le.bill_discount), 2) AS discounts
    FROM public.ledger_entries le
    JOIN public.invoices i ON i.id = le.invoice_id
    LEFT JOIN public.users u ON u.id = le.created_by
    WHERE le.entry_type = 'sale'
      AND le.created_at >= p_from AND le.created_at <= p_to
      AND (p_brand = 'combined' OR le.brand_id = p_brand)
    GROUP BY 1
    ORDER BY revenue DESC
  ) t;

  RETURN v_rows;
END;
$$;

-- 8. Settlement Report RPC (Dual-brand owners only: Earned per Brand vs Collected per UPI / Cash)
CREATE OR REPLACE FUNCTION public.settlement_report(
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by_brand JSONB;
  v_by_upi JSONB;
  v_cash_total NUMERIC(12,2) := 0;
  v_cross_sell_bills INTEGER := 0;
  v_total_bills INTEGER := 0;
BEGIN
  IF NOT public.is_dual_brand_owner() THEN
    RAISE EXCEPTION 'FORBIDDEN: Settlement report is available to dual-brand owners only.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB)
  INTO v_by_brand
  FROM (
    SELECT
      b.id AS brand_id,
      b.name AS brand_name,
      COALESCE(ROUND(SUM(le.net), 2), 0) AS net_earned,
      COALESCE(ROUND(SUM(le.cogs), 2), 0) AS cogs,
      COALESCE(ROUND(SUM(le.net - le.cogs), 2), 0) AS gross_profit,
      COUNT(DISTINCT CASE WHEN le.entry_type = 'sale' THEN le.invoice_id END)::INT AS bills
    FROM public.brands b
    LEFT JOIN public.ledger_entries le
      ON le.brand_id = b.id AND le.created_at >= p_from AND le.created_at <= p_to
    GROUP BY b.id, b.name, b.sort_order
    ORDER BY b.sort_order ASC
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB)
  INTO v_by_upi
  FROM (
    SELECT
      COALESCE(ua.label, 'Unassigned UPI') AS account_label,
      COALESCE(ua.vpa, '') AS vpa,
      ROUND(SUM(p.amount), 2) AS total_collected,
      COUNT(*)::INT AS tx_count
    FROM public.payments p
    JOIN public.invoices i ON i.id = p.invoice_id
    LEFT JOIN public.upi_accounts ua ON ua.id = p.upi_account_id
    WHERE i.payment_status = 'paid'
      AND p.mode = 'UPI'
      AND i.created_at >= p_from AND i.created_at <= p_to
    GROUP BY COALESCE(ua.label, 'Unassigned UPI'), COALESCE(ua.vpa, '')
    ORDER BY total_collected DESC
  ) t;

  SELECT COALESCE(ROUND(SUM(p.amount), 2), 0)
  INTO v_cash_total
  FROM public.payments p
  JOIN public.invoices i ON i.id = p.invoice_id
  WHERE i.payment_status = 'paid'
    AND p.mode = 'Cash'
    AND i.created_at >= p_from AND i.created_at <= p_to;

  -- Cross-sell: bills containing items from BOTH brands
  SELECT
    COUNT(*) FILTER (WHERE brand_cnt >= 2),
    COUNT(*)
  INTO v_cross_sell_bills, v_total_bills
  FROM (
    SELECT invoice_id, COUNT(DISTINCT brand_id) AS brand_cnt
    FROM public.ledger_entries
    WHERE entry_type = 'sale' AND created_at >= p_from AND created_at <= p_to
    GROUP BY invoice_id
  ) sub;

  RETURN jsonb_build_object(
    'by_brand', v_by_brand,
    'by_upi_account', v_by_upi,
    'cash_collected', v_cash_total,
    'cross_sell_bills', v_cross_sell_bills,
    'total_bills', v_total_bills
  );
END;
$$;
