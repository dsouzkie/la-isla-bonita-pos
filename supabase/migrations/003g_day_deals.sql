-- ============================================================================
-- Migration 003g: Day Deals / Featured Discounts (Phase 10)
-- Precedence: product -> category -> brand -> all (largest Rs discount wins)
-- Enforces is_admin() + has_brand() so LIB-only admins cannot touch Marcelino's
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.price_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('product', 'category', 'brand', 'all')),
  product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  category TEXT,
  brand_id TEXT REFERENCES public.brands(id) ON DELETE CASCADE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'flat')),
  discount_value NUMERIC(10,2) NOT NULL CHECK (discount_value > 0),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ,
  daily_start TIME,
  daily_end TIME,
  days_of_week INT[],
  allow_extra_discount BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  stopped_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  stopped_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (scope = 'product' AND product_id IS NOT NULL)
    OR (scope = 'category' AND category IS NOT NULL)
    OR (scope = 'brand' AND brand_id IS NOT NULL)
    OR scope = 'all'
  )
);

CREATE INDEX IF NOT EXISTS idx_price_rules_active
  ON public.price_rules (is_active, starts_at, ends_at);

ALTER TABLE public.price_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "price_rules_active_read" ON public.price_rules;
CREATE POLICY "price_rules_active_read" ON public.price_rules
  FOR SELECT TO authenticated USING (public.is_active_user());

-- Returns the single best active deal for a product at p_at (evaluated in Asia/Kolkata)
CREATE OR REPLACE FUNCTION public.active_deal(
  p_product_id UUID,
  p_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS public.price_rules LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prod RECORD;
  v_ist TIMESTAMP := p_at AT TIME ZONE 'Asia/Kolkata';
  v_ist_time TIME := v_ist::TIME;
  v_dow INT := EXTRACT(DOW FROM v_ist)::INT;
  v_rule public.price_rules;
BEGIN
  SELECT id, category, brand_id, selling_price INTO v_prod
  FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT r.* INTO v_rule
  FROM public.price_rules r
  WHERE r.is_active = TRUE
    AND r.starts_at <= p_at
    AND (r.ends_at IS NULL OR r.ends_at >= p_at)
    AND (r.daily_start IS NULL OR r.daily_end IS NULL OR (v_ist_time >= r.daily_start AND v_ist_time <= r.daily_end))
    AND (r.days_of_week IS NULL OR array_length(r.days_of_week, 1) IS NULL OR v_dow = ANY(r.days_of_week))
    AND (
      (r.scope = 'product' AND r.product_id = v_prod.id)
      OR (r.scope = 'category' AND r.category = v_prod.category)
      OR (r.scope = 'brand' AND r.brand_id = v_prod.brand_id)
      OR r.scope = 'all'
    )
  ORDER BY
    CASE r.scope
      WHEN 'product' THEN 1
      WHEN 'category' THEN 2
      WHEN 'brand' THEN 3
      ELSE 4
    END ASC,
    CASE r.discount_type
      WHEN 'percent' THEN ROUND(v_prod.selling_price * LEAST(90, r.discount_value) / 100.0, 2)
      ELSE LEAST(v_prod.selling_price, r.discount_value)
    END DESC
  LIMIT 1;

  RETURN v_rule;
END;
$$;

-- Admin + Brand-checked RPC: create_deal
CREATE OR REPLACE FUNCTION public.create_deal(
  p_name TEXT,
  p_scope TEXT,
  p_discount_type TEXT,
  p_discount_value NUMERIC,
  p_product_id UUID DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_brand_id TEXT DEFAULT NULL,
  p_starts_at TIMESTAMPTZ DEFAULT NOW(),
  p_ends_at TIMESTAMPTZ DEFAULT NULL,
  p_daily_start TIME DEFAULT NULL,
  p_daily_end TIME DEFAULT NULL,
  p_allow_extra_discount BOOLEAN DEFAULT TRUE,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_target_brand TEXT;
  v_id UUID;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active Admin can create Day Deals.';
  END IF;

  IF p_discount_type = 'percent' AND (p_discount_value < 1 OR p_discount_value > 90) THEN
    RAISE EXCEPTION 'Percent deal must be between 1 and 90.';
  END IF;
  IF p_discount_value <= 0 THEN
    RAISE EXCEPTION 'Discount value must be positive.';
  END IF;

  IF p_scope = 'product' THEN
    SELECT brand_id INTO v_target_brand FROM public.products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found.'; END IF;
    IF NOT public.has_brand(v_target_brand) THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: You do not have access to this product''s brand.';
    END IF;
  ELSIF p_scope = 'brand' THEN
    IF NOT public.has_brand(p_brand_id) THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: You do not have access to brand %.', p_brand_id;
    END IF;
  ELSIF p_scope = 'all' THEN
    IF NOT public.is_dual_brand_owner() THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: All-stall deals require access to both brands.';
    END IF;
  END IF;

  INSERT INTO public.price_rules (
    name, scope, product_id, category, brand_id,
    discount_type, discount_value, starts_at, ends_at,
    daily_start, daily_end, allow_extra_discount, note, created_by
  ) VALUES (
    TRIM(p_name), p_scope, p_product_id, p_category, p_brand_id,
    p_discount_type, p_discount_value, COALESCE(p_starts_at, NOW()), p_ends_at,
    p_daily_start, p_daily_end, COALESCE(p_allow_extra_discount, TRUE), p_note, auth.uid()
  )
  RETURNING id INTO v_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (
    auth.uid(), 'deal_created', 'price_rules', v_id::TEXT,
    jsonb_build_object('name', p_name, 'scope', p_scope, 'discount_type', p_discount_type, 'discount_value', p_discount_value)
  );

  RETURN jsonb_build_object('id', v_id);
END;
$$;

-- Admin + Brand-checked RPC: stop_deal
CREATE OR REPLACE FUNCTION public.stop_deal(p_rule_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rule RECORD;
  v_target_brand TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active Admin can stop Day Deals.';
  END IF;

  SELECT * INTO v_rule FROM public.price_rules WHERE id = p_rule_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deal not found.';
  END IF;

  IF v_rule.scope = 'product' THEN
    SELECT brand_id INTO v_target_brand FROM public.products WHERE id = v_rule.product_id;
    IF v_target_brand IS NOT NULL AND NOT public.has_brand(v_target_brand) THEN
      RAISE EXCEPTION 'FORBIDDEN_BRAND: Cannot stop a deal for a brand you do not manage.';
    END IF;
  ELSIF v_rule.scope = 'brand' AND NOT public.has_brand(v_rule.brand_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_BRAND: Cannot stop a deal for a brand you do not manage.';
  END IF;

  UPDATE public.price_rules
  SET is_active = FALSE, stopped_by = auth.uid(), stopped_at = NOW()
  WHERE id = p_rule_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (auth.uid(), 'deal_stopped', 'price_rules', p_rule_id::TEXT, jsonb_build_object('name', v_rule.name));

  RETURN jsonb_build_object('id', p_rule_id, 'stopped', TRUE);
END;
$$;
