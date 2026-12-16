-- ============================================================================
-- Migration 005s: Pre-Order & Bulk Packing Checker
-- Adds persistent is_packed and scroll_put_in booleans to public.preorders
-- + Admin RPC admin_toggle_preorder_packing() so packing progress persists
-- permanently across browser closes, reloads, and devices.
-- ============================================================================

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS is_packed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS scroll_put_in BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.admin_toggle_preorder_packing(
  p_preorder_id UUID,
  p_is_packed BOOLEAN DEFAULT NULL,
  p_scroll_put_in BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.preorders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can update packing checklist.';
  END IF;

  UPDATE public.preorders
  SET is_packed = COALESCE(p_is_packed, is_packed),
      scroll_put_in = COALESCE(p_scroll_put_in, scroll_put_in),
      updated_at = NOW()
  WHERE id = p_preorder_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'order_no', v_row.order_no,
    'is_packed', v_row.is_packed,
    'scroll_put_in', v_row.scroll_put_in
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_toggle_preorder_packing(UUID, BOOLEAN, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.find_preorder(p_query text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_q TEXT := LOWER(TRIM(COALESCE(p_query, '')));
  v_out JSONB;
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  SELECT COALESCE(jsonb_agg(row_json ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_out
  FROM (
    SELECT
      po.created_at,
      jsonb_build_object(
        'id', po.id,
        'order_no', po.order_no,
        'pickup_code', po.pickup_code,
        'public_token', po.public_token,
        'source', po.source,
        'customer_name', po.customer_name,
        'customer_phone', po.customer_phone,
        'customer_email', po.customer_email,
        'delivery_address', po.delivery_address,
        'is_bulk_order', COALESCE(po.is_bulk_order, FALSE),
        'pickup_date', po.pickup_date,
        'pickup_slot', po.pickup_slot,
        'message_on_cake', po.message_on_cake,
        'notes', po.notes,
        'status', po.status,
        'approval_status', po.approval_status,
        'discount_percent', po.discount_percent,
        'subtotal', po.subtotal,
        'discount_amount', po.discount_amount,
        'total', po.total,
        'advance_percent', COALESCE(po.advance_percent, 0),
        'advance_amount', COALESCE(po.advance_amount, 0),
        'balance_amount', COALESCE(po.balance_amount, po.total),
        'whatsapp_confirmed_sent_at', po.whatsapp_confirmed_sent_at,
        'reminder_sent_at', po.reminder_sent_at,
        'delivered_at', po.delivered_at,
        'is_packed', COALESCE(po.is_packed, FALSE),
        'scroll_put_in', COALESCE(po.scroll_put_in, FALSE),
        'invoice_id', po.invoice_id,
        'created_at', po.created_at,
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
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
          ))
          FROM public.preorder_items pi
          WHERE pi.preorder_id = po.id
        ), '[]'::jsonb)
      ) AS row_json
    FROM public.preorders po
    WHERE po.approval_status IN ('APPROVED', 'COMPLETED')
      AND (
        v_q = ''
        OR LOWER(po.order_no) LIKE '%' || v_q || '%'
        OR LOWER(po.pickup_code) LIKE '%' || v_q || '%'
        OR LOWER(po.customer_name) LIKE '%' || v_q || '%'
        OR LOWER(po.customer_phone) LIKE '%' || v_q || '%'
      )
  ) sub;

  RETURN v_out;
END;
$function$;
