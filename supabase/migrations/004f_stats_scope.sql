-- ============================================================================
-- Migration 004f: Stats Scope Filters (Lifetime / Event / Custom Range)
-- Enforces is_admin() in all analytics RPCs, adds optional p_event_id filter,
-- uses occurred_at for time-range filtering, and excludes voided/refunded
-- invoices consistently.
-- ============================================================================

DROP FUNCTION IF EXISTS public.brand_stats(TEXT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.brand_top_products(TEXT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.brand_hourly(TEXT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.brand_biller_stats(TEXT, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.settlement_report(TIMESTAMPTZ, TIMESTAMPTZ);

-- 1. Brand Stats RPC (supports Lifetime, Event, or Custom Time Range)
CREATE OR REPLACE FUNCTION public.brand_stats(
  p_brand TEXT,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_event_id UUID DEFAULT NULL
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
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

  IF p_brand = 'combined' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND';
    END IF;
  ELSIF NOT public.has_brand(p_brand) THEN
    RAISE EXCEPTION 'FORBIDDEN_BRAND';
  END IF;

  -- Ledger net metrics (sales + reversing voids/refunds net out cleanly; paid bills counted distinctly)
  SELECT
    COALESCE(SUM(CASE WHEN le.entry_type = 'sale' AND i.payment_status = 'paid' THEN le.gross ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN i.payment_status = 'paid' AND le.entry_type = 'sale' THEN le.net ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN le.entry_type = 'sale' AND i.payment_status = 'paid' THEN (le.deal_discount + le.item_discount + le.bill_discount) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN le.entry_type = 'sale' AND i.payment_status = 'paid' THEN le.cogs ELSE 0 END), 0),
    COUNT(DISTINCT CASE WHEN le.entry_type = 'sale' AND i.payment_status = 'paid' THEN le.invoice_id END),
    COUNT(DISTINCT CASE WHEN le.entry_type IN ('void', 'refund') THEN le.invoice_id END),
    COALESCE(SUM(CASE WHEN le.entry_type IN ('void', 'refund') THEN ABS(le.net) ELSE 0 END), 0)
  INTO v_gross, v_net, v_discounts, v_cogs, v_bills, v_void_count, v_void_amount
  FROM public.ledger_entries le
  JOIN public.invoices i ON i.id = le.invoice_id
  WHERE (p_brand = 'combined' OR le.brand_id = p_brand)
    AND (
      (p_event_id IS NOT NULL AND i.event_id = p_event_id)
      OR (
        p_event_id IS NULL
        AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
        AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
      )
    );

  -- Units sold (paid invoices only)
  SELECT COALESCE(SUM(ii.quantity), 0)
  INTO v_units
  FROM public.invoice_items ii
  JOIN public.invoices i ON i.id = ii.invoice_id
  WHERE i.payment_status = 'paid'
    AND (p_brand = 'combined' OR COALESCE(ii.brand_id, 'la_isla_bonita') = p_brand)
    AND (
      (p_event_id IS NOT NULL AND i.event_id = p_event_id)
      OR (
        p_event_id IS NULL
        AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
        AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
      )
    );

  -- Payment mix from public.payments (paid invoices only)
  SELECT
    COALESCE(SUM(CASE WHEN p.mode = 'UPI' THEN ROUND(p.amount * (le.net / NULLIF(i.final_total, 0)), 2) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN p.mode = 'Cash' THEN ROUND(p.amount * (le.net / NULLIF(i.final_total, 0)), 2) ELSE 0 END), 0)
  INTO v_upi, v_cash
  FROM public.payments p
  JOIN public.invoices i ON i.id = p.invoice_id
  JOIN public.ledger_entries le ON le.invoice_id = i.id AND le.entry_type = 'sale'
  WHERE i.payment_status = 'paid'
    AND (p_brand = 'combined' OR le.brand_id = p_brand)
    AND (
      (p_event_id IS NOT NULL AND i.event_id = p_event_id)
      OR (
        p_event_id IS NULL
        AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
        AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
      )
    );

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

-- 2. Top Products RPC
CREATE OR REPLACE FUNCTION public.brand_top_products(
  p_brand TEXT,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_event_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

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
      AND (p_brand = 'combined' OR COALESCE(ii.brand_id, 'la_isla_bonita') = p_brand)
      AND (
        (p_event_id IS NOT NULL AND i.event_id = p_event_id)
        OR (
          p_event_id IS NULL
          AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
          AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
        )
      )
    GROUP BY ii.product_id, ii.product_name, ii.sku, COALESCE(ii.brand_id, 'la_isla_bonita')
    ORDER BY units DESC, revenue DESC
    LIMIT 25
  ) t;

  RETURN v_rows;
END;
$$;

-- 3. Hourly Rush Times RPC (IST, paid invoices only)
CREATE OR REPLACE FUNCTION public.brand_hourly(
  p_brand TEXT,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_event_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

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
      EXTRACT(HOUR FROM (COALESCE(i.occurred_at, i.created_at) AT TIME ZONE 'Asia/Kolkata'))::INT AS hour,
      ROUND(SUM(le.net), 2) AS revenue,
      COUNT(DISTINCT le.invoice_id)::INT AS bills
    FROM public.ledger_entries le
    JOIN public.invoices i ON i.id = le.invoice_id
    WHERE le.entry_type = 'sale'
      AND i.payment_status = 'paid'
      AND (p_brand = 'combined' OR le.brand_id = p_brand)
      AND (
        (p_event_id IS NOT NULL AND i.event_id = p_event_id)
        OR (
          p_event_id IS NULL
          AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
          AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
        )
      )
    GROUP BY 1
    ORDER BY 1 ASC
  ) t;

  RETURN v_rows;
END;
$$;

-- 4. Sales by Biller RPC (paid invoices only)
CREATE OR REPLACE FUNCTION public.brand_biller_stats(
  p_brand TEXT,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_event_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only.';
  END IF;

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
      COALESCE(i.created_by_name, u.full_name, u.email, 'Team Member') AS biller_name,
      COUNT(DISTINCT le.invoice_id)::INT AS bills,
      ROUND(SUM(le.net), 2) AS revenue,
      ROUND(SUM(le.item_discount + le.bill_discount), 2) AS discounts
    FROM public.ledger_entries le
    JOIN public.invoices i ON i.id = le.invoice_id
    LEFT JOIN public.users u ON u.id = le.created_by
    WHERE le.entry_type = 'sale'
      AND i.payment_status = 'paid'
      AND (p_brand = 'combined' OR le.brand_id = p_brand)
      AND (
        (p_event_id IS NOT NULL AND i.event_id = p_event_id)
        OR (
          p_event_id IS NULL
          AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
          AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
        )
      )
    GROUP BY 1
    ORDER BY revenue DESC
  ) t;

  RETURN v_rows;
END;
$$;

-- 5. Settlement Report RPC (supports Lifetime, Event, or Time Range)
CREATE OR REPLACE FUNCTION public.settlement_report(
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_event_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by_brand JSONB;
  v_by_upi JSONB;
  v_cash_total NUMERIC(12,2) := 0;
  v_cross_sell_bills INTEGER := 0;
  v_total_bills INTEGER := 0;
BEGIN
  IF NOT public.is_admin() OR NOT public.is_dual_brand_owner() THEN
    RAISE EXCEPTION 'FORBIDDEN: Settlement report is available to dual-brand admin owners only.';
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
      COUNT(DISTINCT le.invoice_id)::INT AS bills
    FROM public.brands b
    LEFT JOIN (
      SELECT l.brand_id, l.net, l.cogs, l.invoice_id
      FROM public.ledger_entries l
      JOIN public.invoices i ON i.id = l.invoice_id
      WHERE l.entry_type = 'sale'
        AND i.payment_status = 'paid'
        AND (
          (p_event_id IS NOT NULL AND i.event_id = p_event_id)
          OR (
            p_event_id IS NULL
            AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
            AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
          )
        )
    ) le ON le.brand_id = b.id
    GROUP BY b.id, b.name
    ORDER BY b.id
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(u)), '[]'::JSONB)
  INTO v_by_upi
  FROM (
    SELECT
      COALESCE(ua.label, 'Default UPI') AS account_label,
      COALESCE(ua.vpa, '') AS vpa,
      ROUND(SUM(p.amount), 2) AS total_collected,
      COUNT(DISTINCT p.invoice_id)::INT AS tx_count
    FROM public.payments p
    JOIN public.invoices i ON i.id = p.invoice_id
    LEFT JOIN public.upi_accounts ua ON ua.id = COALESCE(p.upi_account_id, i.upi_account_id)
    WHERE p.mode = 'UPI'
      AND i.payment_status = 'paid'
      AND (
        (p_event_id IS NOT NULL AND i.event_id = p_event_id)
        OR (
          p_event_id IS NULL
          AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
          AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
        )
      )
    GROUP BY 1, 2
    ORDER BY total_collected DESC
  ) u;

  SELECT COALESCE(ROUND(SUM(p.amount), 2), 0)
  INTO v_cash_total
  FROM public.payments p
  JOIN public.invoices i ON i.id = p.invoice_id
  WHERE p.mode = 'Cash'
    AND i.payment_status = 'paid'
    AND (
      (p_event_id IS NOT NULL AND i.event_id = p_event_id)
      OR (
        p_event_id IS NULL
        AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
        AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
      )
    );

  SELECT
    COUNT(*)::INT,
    COUNT(*) FILTER (WHERE brand_cnt > 1)::INT
  INTO v_total_bills, v_cross_sell_bills
  FROM (
    SELECT le.invoice_id, COUNT(DISTINCT le.brand_id) AS brand_cnt
    FROM public.ledger_entries le
    JOIN public.invoices i ON i.id = le.invoice_id
    WHERE le.entry_type = 'sale'
      AND i.payment_status = 'paid'
      AND (
        (p_event_id IS NOT NULL AND i.event_id = p_event_id)
        OR (
          p_event_id IS NULL
          AND (p_from IS NULL OR COALESCE(i.occurred_at, i.created_at) >= p_from)
          AND (p_to IS NULL OR COALESCE(i.occurred_at, i.created_at) <= p_to)
        )
      )
    GROUP BY le.invoice_id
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

GRANT EXECUTE ON FUNCTION public.brand_stats(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brand_top_products(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brand_hourly(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brand_biller_stats(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.settlement_report(TIMESTAMPTZ, TIMESTAMPTZ, UUID) TO authenticated;
