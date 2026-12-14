-- ============================================================================
-- Migration 005r: Close Pre-Order Storefront (Out of Stock)
-- Immediately flips preorders_open = FALSE and remaining_kg = 0 in
-- get_jingle_rock_public_config() so both the storefront UI and Cloudflare
-- Worker /api/razorpay/create-order close immediately with zero redeploy lag.
-- Existing confirmed pre-orders remain 100% intact.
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
  v_plum_grams INTEGER := 0;
  v_wine_grams INTEGER := 0;
  v_plum_cap_grams INTEGER := 50000;
  v_wine_cap_grams INTEGER := 30000;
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

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(p.sku) = 'PLUM-250' THEN pi.quantity * 250
        WHEN UPPER(p.sku) = 'PLUM-500' THEN pi.quantity * 500
        WHEN UPPER(p.sku) = 'PLUM-1KG' THEN pi.quantity * 1000
        ELSE 0
      END
    ), 0)::INTEGER,
    COALESCE(SUM(
      CASE
        WHEN UPPER(p.sku) = 'WINE-250' THEN pi.quantity * 250
        WHEN UPPER(p.sku) = 'WINE-500' THEN pi.quantity * 500
        WHEN UPPER(p.sku) = 'WINE-1KG' THEN pi.quantity * 1000
        ELSE 0
      END
    ), 0)::INTEGER
  INTO v_plum_grams, v_wine_grams
  FROM public.preorder_items pi
  JOIN public.preorders po ON po.id = pi.preorder_id
  JOIN public.products p ON p.id = pi.product_id
  WHERE po.status IN ('booked', 'ready', 'picked_up')
    AND COALESCE(po.approval_status, 'APPROVED') IN ('APPROVED', 'COMPLETED');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sku', p.sku,
    'cake_id', CASE WHEN UPPER(p.sku) LIKE 'PLUM%' THEN 'plum' ELSE 'wine' END,
    'name', p.name,
    'size_label', COALESCE(p.weight_size, ''),
    'original_price', p.selling_price,
    'discounted_price', CASE UPPER(p.sku)
      WHEN 'PLUM-250' THEN 370
      WHEN 'PLUM-500' THEN 720
      WHEN 'PLUM-1KG' THEN 1420
      WHEN 'WINE-250' THEN 270
      WHEN 'WINE-500' THEN 500
      WHEN 'WINE-1KG' THEN 900
      ELSE ROUND(p.selling_price * 0.95)
    END
  ) ORDER BY p.sku), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  WHERE UPPER(p.sku) IN ('PLUM-250', 'PLUM-500', 'PLUM-1KG', 'WINE-250', 'WINE-500', 'WINE-1KG')
    AND p.is_active = TRUE;

  RETURN jsonb_build_object(
    'discount_percent', 5,
    'advance_percent', 20,
    'upi_id', COALESCE(NULLIF(TRIM(v_upi_id), ''), 'mariamosesdsouza@oksbi'),
    'payee_name', COALESCE(NULLIF(TRIM(v_payee), ''), 'La Isla Bonita'),
    'event_name', 'Jingle Rock 2026',
    'event_date', '18 December 2026',
    'event_location', 'St. John''s Medical College and Hospital',
    'preorders_open', FALSE,
    'plum_booked_kg', ROUND(v_plum_grams / 1000.0, 2),
    'plum_remaining_kg', 0,
    'plum_cap_kg', ROUND(v_plum_cap_grams / 1000.0, 2),
    'wine_booked_kg', ROUND(v_wine_grams / 1000.0, 2),
    'wine_remaining_kg', 0,
    'wine_cap_kg', ROUND(v_wine_cap_grams / 1000.0, 2),
    'support_phone', COALESCE(NULLIF(TRIM(v_phone), ''), '+91 7829000325'),
    'products', v_products
  );
END;
$$;
