-- ============================================================================
-- Migration 005u: Team Member Day Deals + Live Admin Notifications + Unlimited Discounts
-- 1. Sets staff_max_discount_percent = 100 so Team Members can apply any
--    per-item or order-level discount during POS billing.
-- 2. Creates public.admin_notifications (with Realtime) so Admin is notified
--    immediately whenever a Team Member starts or stops a Day Deal.
-- 3. Updates create_deal() and stop_deal() to allow active Team Members
--    (strictly scoped to their assigned brand via has_brand()) and emit an
--    Admin notification whenever a non-admin creates/stops a deal.
-- ============================================================================

-- 1. Allow unlimited Team Member discounts (0% - 100%)
UPDATE public.settings
SET staff_max_discount_percent = 100.00
WHERE id = 1;

-- 2. Admin Notifications table
CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL DEFAULT 'deal',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT 'Team Member',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_notifications_admin_all ON public.admin_notifications;
CREATE POLICY admin_notifications_admin_all
  ON public.admin_notifications
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'admin_notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_notifications;
  END IF;
END $$;

-- 3. Allow active Team Members to create/stop Day Deals for their assigned brand + notify Admin
CREATE OR REPLACE FUNCTION public.create_deal(
  p_name text,
  p_scope text,
  p_discount_type text,
  p_discount_value numeric,
  p_product_id uuid DEFAULT NULL::uuid,
  p_category text DEFAULT NULL::text,
  p_brand_id text DEFAULT NULL::text,
  p_starts_at timestamp with time zone DEFAULT now(),
  p_ends_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_daily_start time without time zone DEFAULT NULL::time without time zone,
  p_daily_end time without time zone DEFAULT NULL::time without time zone,
  p_allow_extra_discount boolean DEFAULT true,
  p_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_target_brand TEXT;
  v_id UUID;
  v_actor_name TEXT;
  v_disc_label TEXT;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  IF p_discount_type = 'percent' AND (p_discount_value < 1 OR p_discount_value > 100) THEN
    RAISE EXCEPTION 'Percent deal must be between 1 and 100.';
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

  -- Notify Admin immediately whenever a Team Member creates a Day Deal
  IF NOT public.is_admin() THEN
    SELECT COALESCE(full_name, email, 'Team Member') INTO v_actor_name
    FROM public.users WHERE id = auth.uid();

    v_disc_label := CASE
      WHEN p_discount_type = 'percent' THEN p_discount_value::TEXT || '% OFF'
      ELSE 'Rs.' || p_discount_value::TEXT || ' OFF'
    END;

    INSERT INTO public.admin_notifications (kind, title, message, created_by, created_by_name)
    VALUES (
      'day_deal_created',
      'New Day Deal by ' || COALESCE(v_actor_name, 'Team Member'),
      COALESCE(v_actor_name, 'Team Member') || ' started "' || TRIM(p_name) || '" (' || v_disc_label || ').',
      auth.uid(),
      COALESCE(v_actor_name, 'Team Member')
    );
  END IF;

  RETURN jsonb_build_object('id', v_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.stop_deal(p_rule_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_rule RECORD;
  v_target_brand TEXT;
  v_actor_name TEXT;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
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

  IF NOT public.is_admin() THEN
    SELECT COALESCE(full_name, email, 'Team Member') INTO v_actor_name
    FROM public.users WHERE id = auth.uid();

    INSERT INTO public.admin_notifications (kind, title, message, created_by, created_by_name)
    VALUES (
      'day_deal_stopped',
      'Day Deal Stopped by ' || COALESCE(v_actor_name, 'Team Member'),
      COALESCE(v_actor_name, 'Team Member') || ' stopped "' || v_rule.name || '".',
      auth.uid(),
      COALESCE(v_actor_name, 'Team Member')
    );
  END IF;

  RETURN jsonb_build_object('id', p_rule_id, 'stopped', TRUE);
END;
$function$;
