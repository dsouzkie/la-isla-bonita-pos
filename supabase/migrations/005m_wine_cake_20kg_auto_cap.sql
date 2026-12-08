-- ============================================================================
-- Migration 005m: Auto-Cap Wine Cake Christmas Encore Batch at +11kg (20kg Total)
-- Currently 9kg of Wine Cake is booked. Once total active Wine Cake reaches
-- 20kg (9kg existing + 11kg extra), get_jingle_rock_public_config()
-- automatically flips preorders_open = FALSE and closes the storefront!
-- ============================================================================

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
  v_wine_grams INTEGER := 0;
  v_cap_grams INTEGER := 20000; -- 9kg existing + 11kg extra = 20kg total cap
  v_remaining_grams INTEGER := 0;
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

  -- Sum total booked/ready/picked_up Wine Cake weight in grams
  SELECT COALESCE(SUM(
    CASE
      WHEN UPPER(p.sku) = 'WINE-250' THEN pi.quantity * 250
      WHEN UPPER(p.sku) = 'WINE-500' THEN pi.quantity * 500
      WHEN UPPER(p.sku) = 'WINE-1KG' THEN pi.quantity * 1000
      ELSE 0
    END
  ), 0)::INTEGER
  INTO v_wine_grams
  FROM public.preorder_items pi
  JOIN public.preorders po ON po.id = pi.preorder_id
  JOIN public.products p ON p.id = pi.product_id
  WHERE po.status IN ('booked', 'ready', 'picked_up')
    AND po.approval_status IN ('APPROVED', 'COMPLETED')
    AND UPPER(p.sku) LIKE 'WINE%';

  v_remaining_grams := GREATEST(0, v_cap_grams - v_wine_grams);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', p.sku,
    'cake_id', CASE WHEN p.sku LIKE 'PLUM%' THEN 'plum' ELSE 'wine' END,
    'name', p.name,
    'size_label', COALESCE(p.weight_size, ''),
    'original_price', p.selling_price,
    'discounted_price', ROUND(p.selling_price * 0.95, 2)
  ) ORDER BY p.sku), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  WHERE p.sku IN ('WINE-250', 'WINE-500', 'WINE-1KG')
    AND p.is_active = TRUE;

  RETURN jsonb_build_object(
    'discount_percent', 5,
    'advance_percent', 20,
    'upi_id', COALESCE(NULLIF(TRIM(v_upi_id), ''), 'mariamosesdsouza@oksbi'),
    'payee_name', COALESCE(NULLIF(TRIM(v_payee), ''), 'La Isla Bonita'),
    'event_name', 'Jingle Rock 2026',
    'event_date', '18 December 2026',
    'event_location', 'St. John''s Medical College and Hospital',
    'preorders_open', (v_remaining_grams >= 250),
    'wine_booked_kg', ROUND(v_wine_grams / 1000.0, 2),
    'wine_remaining_kg', ROUND(v_remaining_grams / 1000.0, 2),
    'wine_cap_kg', ROUND(v_cap_grams / 1000.0, 2),
    'support_phone', COALESCE(NULLIF(TRIM(v_phone), ''), '+91 7829000325'),
    'products', v_products
  );
END;
$$;
