-- ============================================================================
-- Migration 005e: Pre-Order WhatsApp Confirmation & T-1 Day Reminder Tracking
-- Tracks:
--   - whatsapp_confirmed_sent_at (Stage 1 -> Stage 2: WA Confirmed)
--   - reminder_sent_at           (Stage 2 -> Stage 3: T-1 Sent / Final Pickup)
-- Updates find_preorder() to expose both timestamps to POS /preorders.
-- ============================================================================

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS whatsapp_confirmed_sent_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.mark_preorder_whatsapp_sent(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;
  UPDATE public.preorders
  SET whatsapp_confirmed_sent_at = COALESCE(whatsapp_confirmed_sent_at, NOW()),
      updated_at = NOW()
  WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_preorder_t1_sent(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;
  UPDATE public.preorders
  SET whatsapp_confirmed_sent_at = COALESCE(whatsapp_confirmed_sent_at, NOW()),
      reminder_sent_at = COALESCE(reminder_sent_at, NOW()),
      updated_at = NOW()
  WHERE id = p_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.mark_preorder_whatsapp_sent(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_preorder_t1_sent(UUID) TO authenticated;

-- Update find_preorder() to also return whatsapp_confirmed_sent_at & reminder_sent_at
CREATE OR REPLACE FUNCTION public.find_preorder(p_query TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_admin BOOLEAN := public.is_admin();
  v_rows JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      p.id, p.order_no, p.pickup_code, p.public_token, p.source,
      p.customer_name,
      CASE
        WHEN v_admin THEN p.customer_phone
        WHEN LENGTH(p.customer_phone) >= 4 THEN 'XXXXXX' || RIGHT(p.customer_phone, 4)
        ELSE 'XXXX'
      END AS customer_phone,
      CASE WHEN v_admin THEN p.customer_email ELSE NULL END AS customer_email,
      p.pickup_date, p.pickup_slot, p.message_on_cake, p.notes,
      p.status, p.approval_status,
      p.discount_percent, p.subtotal, p.discount_amount, p.total,
      p.advance_percent, p.advance_amount,
      COALESCE(p.balance_amount, p.total) AS balance_amount,
      p.whatsapp_confirmed_sent_at,
      p.reminder_sent_at,
      p.invoice_id, p.created_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', pi.id,
          'preorder_id', pi.preorder_id,
          'product_id', pi.product_id,
          'product_name', pi.product_name,
          'weight_size', pi.weight_size,
          'quantity', pi.quantity,
          'mrp', pi.mrp,
          'unit_price', pi.unit_price,
          'line_total', pi.line_total,
          'item_note', pi.item_note
        )), '[]'::jsonb)
        FROM public.preorder_items pi
        WHERE pi.preorder_id = p.id
      ) AS items
    FROM public.preorders p
    WHERE p.approval_status = 'APPROVED'
      AND (
        v_q = ''
        OR LOWER(p.order_no) LIKE '%' || v_q || '%'
        OR LOWER(p.pickup_code) = v_q
        OR LOWER(p.pickup_code) LIKE '%' || v_q || '%'
        OR LOWER(p.customer_name) LIKE '%' || v_q || '%'
        OR (v_admin AND p.customer_phone LIKE '%' || v_q || '%')
        OR p.public_token = v_q
      )
    ORDER BY
      CASE WHEN p.status IN ('booked', 'ready') THEN 0 ELSE 1 END,
      p.pickup_date ASC,
      p.created_at DESC
    LIMIT 100
  ) t;

  RETURN v_rows;
END;
$$;
