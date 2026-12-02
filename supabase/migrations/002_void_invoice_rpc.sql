-- ============================================================================
-- Phase 4: Atomic Void / Refund Invoice RPC
-- Invoices are NEVER deleted. Voiding/Refunding restores stock atomically,
-- writes void_restore stock movements, and records an audit_log entry.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.void_invoice(
  p_invoice_id UUID,
  p_status TEXT, -- 'voided' or 'refunded'
  p_reason TEXT
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_inv RECORD;
  v_item RECORD;
  v_prod RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can void or refund invoices.';
  END IF;

  IF p_status NOT IN ('voided', 'refunded') THEN
    RAISE EXCEPTION 'Invalid status: %. Must be voided or refunded.', p_status;
  END IF;

  IF COALESCE(TRIM(p_reason), '') = '' THEN
    RAISE EXCEPTION 'A reason is required to void or refund an invoice.';
  END IF;

  SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  IF v_inv.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'Invoice % is already %.', v_inv.invoice_number, v_inv.payment_status;
  END IF;

  -- Restore stock for non-quick-pay line items
  IF NOT v_inv.is_quick_pay THEN
    FOR v_item IN
      SELECT * FROM public.invoice_items WHERE invoice_id = p_invoice_id
    LOOP
      SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id FOR UPDATE;
      IF FOUND THEN
        UPDATE public.products
        SET stock_qty = stock_qty + v_item.quantity
        WHERE id = v_prod.id;

        INSERT INTO public.stock_movements (
          product_id, movement_type, quantity_change, quantity_before, quantity_after,
          reason, reference_id, performed_by
        ) VALUES (
          v_prod.id,
          'void_restore',
          v_item.quantity,
          v_prod.stock_qty,
          v_prod.stock_qty + v_item.quantity,
          UPPER(p_status) || ' ' || v_inv.invoice_number || ': ' || p_reason,
          v_inv.id,
          auth.uid()
        );
      END IF;
    END LOOP;
  END IF;

  UPDATE public.invoices
  SET
    payment_status = p_status,
    void_reason = p_reason,
    voided_by = auth.uid(),
    voided_at = NOW()
  WHERE id = p_invoice_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (
    auth.uid(),
    'invoice_' || p_status,
    'invoices',
    v_inv.invoice_number,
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
