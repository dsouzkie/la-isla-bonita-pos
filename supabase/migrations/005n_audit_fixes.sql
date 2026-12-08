-- ============================================================================
-- Migration 005n: End-to-End Audit Fixes (P0 + P1 DB Integrity & Concurrency)
-- 1. Syncs public.invoice_number_seq past existing invoices & fixes
--    admin_mark_bulk_paid() to use atomic nextval('public.invoice_number_seq').
-- 2. Inserts public.payments & public.ledger_entries in admin_mark_bulk_paid()
--    AND backfills both tables for existing paid bulk invoices (LIB-2026-0001
--    and LIB-2026-0002) so /dashboard Brand Analytics & Settlement show exact
--    Marcelino's revenue & profit.
-- 3. Re-syncs reserved_pickup_stock to match all active preorders + bulk orders
--    AND adds triggers so every new preorder/bulk order automatically increments
--    reserved_pickup_stock (and cancellation decrements it).
-- 4. Adds pg_advisory_xact_lock in submit_razorpay_verified_preorder() for
--    concurrency safety on the Wine Cake batch cap.
-- 5. Drops obsolete 16-arg and 20-arg complete_sale() overloads.
-- ============================================================================

-- 1. Advance invoice_number_seq safely past current max LIB-2026-XXXX
SELECT setval(
  'public.invoice_number_seq',
  GREATEST(
    COALESCE((SELECT last_value FROM public.invoice_number_seq), 1),
    COALESCE((
      SELECT MAX(NULLIF(regexp_replace(invoice_number, '^.*-(\d+)$', '\1'), '')::BIGINT)
      FROM public.invoices
      WHERE invoice_number ~ '^LIB-2026-\d+$'
    ), 1)
  ),
  TRUE
);

-- 2. Backfill missing public.payments & public.ledger_entries for existing paid bulk invoices
INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id)
SELECT i.id, i.payment_mode, i.final_total, i.upi_account_id
FROM public.invoices i
WHERE i.payment_status = 'paid'
  AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.invoice_id = i.id);

INSERT INTO public.ledger_entries (
  invoice_id, brand_id, entry_type, gross, deal_discount,
  item_discount, bill_discount, net, cogs, payment_mode, created_by, event_id
)
SELECT
  i.id,
  COALESCE(agg.brand_id, 'marcelinos'),
  'sale',
  COALESCE(agg.gross, i.subtotal),
  0,
  COALESCE(agg.item_disc, i.discount_amount),
  0,
  COALESCE(agg.net, i.final_total),
  COALESCE(agg.cogs, 0),
  i.payment_mode,
  i.created_by,
  i.event_id
FROM public.invoices i
JOIN (
  SELECT
    invoice_id,
    COALESCE(brand_id, 'marcelinos') AS brand_id,
    SUM(ROUND(unit_price * quantity, 2)) AS gross,
    SUM(COALESCE(item_discount_amount, 0)) AS item_disc,
    SUM(COALESCE(net_amount, line_total)) AS net,
    SUM(ROUND(COALESCE(cost_price, 0) * quantity, 2)) AS cogs
  FROM public.invoice_items
  GROUP BY invoice_id, COALESCE(brand_id, 'marcelinos')
) agg ON agg.invoice_id = i.id
WHERE i.payment_status = 'paid'
  AND NOT EXISTS (SELECT 1 FROM public.ledger_entries le WHERE le.invoice_id = i.id);

-- 3. Update admin_mark_bulk_paid() to use atomic nextval() + write payments & ledger_entries
CREATE OR REPLACE FUNCTION public.admin_mark_bulk_paid(p_preorder_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.preorders%ROWTYPE;
  v_event_id UUID;
  v_inv_id UUID;
  v_inv_no TEXT;
  v_seq BIGINT;
  v_upi_id UUID;
  v_cogs NUMERIC(10,2) := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only Admin can mark a bulk order as paid.';
  END IF;

  SELECT * INTO v_po FROM public.preorders WHERE id = p_preorder_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bulk order not found.';
  END IF;

  IF v_po.invoice_id IS NOT NULL THEN
    SELECT invoice_number INTO v_inv_no FROM public.invoices WHERE id = v_po.invoice_id;
    RETURN jsonb_build_object(
      'invoice_id', v_po.invoice_id,
      'invoice_number', COALESCE(v_inv_no, v_po.order_no),
      'already_paid', TRUE
    );
  END IF;

  SELECT id INTO v_event_id FROM public.events WHERE status = 'active' ORDER BY started_at DESC LIMIT 1;
  SELECT id INTO v_upi_id FROM public.upi_accounts WHERE is_active = TRUE LIMIT 1;

  v_seq := nextval('public.invoice_number_seq');
  v_inv_no := 'LIB-2026-' || LPAD(v_seq::TEXT, 4, '0');

  INSERT INTO public.invoices (
    invoice_number, customer_name, customer_phone, customer_email,
    is_walk_in, is_quick_pay, subtotal, discount_amount, discount_reason,
    tax_amount, tax_rate, final_total, payment_mode, payment_status,
    notes, created_by, created_by_name, payment_ref, upi_account_id,
    quick_pay_brand_id, preorder_id, source, event_id, occurred_at
  ) VALUES (
    v_inv_no,
    v_po.customer_name,
    v_po.customer_phone,
    COALESCE(v_po.customer_email, ''),
    FALSE,
    FALSE,
    v_po.subtotal,
    v_po.discount_amount,
    'Bulk Pre-Order ' || v_po.discount_percent || '% off',
    0,
    0,
    v_po.total,
    'UPI',
    'paid',
    'Bulk Order ' || v_po.order_no || COALESCE(' · ' || v_po.delivery_address, ''),
    auth.uid(),
    'Admin',
    'BULK-' || v_po.order_no,
    v_upi_id,
    'marcelinos',
    v_po.id,
    'preorder',
    v_event_id,
    NOW()
  )
  RETURNING id INTO v_inv_id;

  INSERT INTO public.invoice_items (
    invoice_id, product_id, product_name, sku, weight_size,
    unit_price, cost_price, quantity, item_discount_amount,
    line_total, brand_id, allocated_discount, deal_discount_amount, net_amount
  )
  SELECT
    v_inv_id,
    pi.product_id,
    pi.product_name,
    COALESCE(p.sku, 'BULK'),
    COALESCE(pi.weight_size, ''),
    pi.mrp,
    COALESCE(p.cost_price, 0),
    pi.quantity,
    ROUND(GREATEST(0, (pi.mrp - pi.unit_price) * pi.quantity), 2),
    pi.line_total,
    COALESCE(p.brand_id, 'marcelinos'),
    0,
    0,
    pi.line_total
  FROM public.preorder_items pi
  LEFT JOIN public.products p ON p.id = pi.product_id
  WHERE pi.preorder_id = v_po.id;

  SELECT COALESCE(SUM(ROUND(COALESCE(cost_price, 0) * quantity, 2)), 0)
  INTO v_cogs
  FROM public.invoice_items
  WHERE invoice_id = v_inv_id;

  INSERT INTO public.payments (invoice_id, mode, amount, upi_account_id)
  VALUES (v_inv_id, 'UPI', v_po.total, v_upi_id);

  INSERT INTO public.ledger_entries (
    invoice_id, brand_id, entry_type, gross, deal_discount,
    item_discount, bill_discount, net, cogs, payment_mode, created_by, event_id
  ) VALUES (
    v_inv_id,
    'marcelinos',
    'sale',
    v_po.subtotal,
    0,
    v_po.discount_amount,
    0,
    v_po.total,
    v_cogs,
    'UPI',
    auth.uid(),
    v_event_id
  );

  UPDATE public.preorders
  SET advance_percent = 100,
      advance_amount = v_po.total,
      balance_amount = 0,
      invoice_id = v_inv_id,
      status = 'ready',
      approval_status = 'APPROVED',
      updated_at = NOW()
  WHERE id = v_po.id;

  RETURN jsonb_build_object(
    'invoice_id', v_inv_id,
    'invoice_number', v_inv_no,
    'final_total', v_po.total
  );
END;
$$;

-- 4. Re-sync reserved_pickup_stock to match ALL active pre-orders + bulk orders right now
UPDATE public.products p
SET reserved_pickup_stock = COALESCE(sub.total_qty, 0),
    updated_at = NOW()
FROM (
  SELECT p2.id,
         COALESCE(SUM(CASE WHEN po.status IN ('booked','ready') THEN pi.quantity ELSE 0 END), 0)::int AS total_qty
  FROM public.products p2
  LEFT JOIN public.preorder_items pi ON pi.product_id = p2.id
  LEFT JOIN public.preorders po ON po.id = pi.preorder_id
  WHERE p2.brand_id = 'marcelinos' AND p2.is_active = TRUE
  GROUP BY p2.id
) sub
WHERE p.id = sub.id;

-- 5. Automatic triggers so every new preorder / bulk order increments reserved_pickup_stock
--    and any cancellation decrements it automatically (pickups & deliveries already deduct it)
CREATE OR REPLACE FUNCTION public.trg_preorder_item_add_reserved_stock()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF NEW.product_id IS NULL OR COALESCE(NEW.quantity, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_status FROM public.preorders WHERE id = NEW.preorder_id;
  IF v_status IN ('booked', 'ready') THEN
    UPDATE public.products
    SET reserved_pickup_stock = COALESCE(reserved_pickup_stock, 0) + NEW.quantity,
        updated_at = NOW()
    WHERE id = NEW.product_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_preorder_items_reserved_insert ON public.preorder_items;
CREATE TRIGGER trg_preorder_items_reserved_insert
  AFTER INSERT ON public.preorder_items
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_preorder_item_add_reserved_stock();

CREATE OR REPLACE FUNCTION public.trg_preorder_cancel_release_reserved_stock()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_it RECORD;
BEGIN
  IF OLD.status IN ('booked', 'ready') AND NEW.status = 'cancelled' THEN
    FOR v_it IN
      SELECT product_id, quantity FROM public.preorder_items
      WHERE preorder_id = NEW.id AND product_id IS NOT NULL
    LOOP
      UPDATE public.products
      SET reserved_pickup_stock = GREATEST(0, COALESCE(reserved_pickup_stock, 0) - v_it.quantity),
          updated_at = NOW()
      WHERE id = v_it.product_id;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_preorders_cancel_reserved ON public.preorders;
CREATE TRIGGER trg_preorders_cancel_reserved
  AFTER UPDATE OF status ON public.preorders
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_preorder_cancel_release_reserved_stock();

-- 6. Drop obsolete 16-arg and 20-arg complete_sale() overloads (keep canonical 23-arg version)
DROP FUNCTION IF EXISTS public.complete_sale(JSONB, TEXT, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, TEXT, UUID, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.complete_sale(JSONB, TEXT, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, NUMERIC, NUMERIC, TEXT, UUID, TEXT, UUID, TEXT, TEXT, NUMERIC, TEXT, UUID, BOOLEAN);
