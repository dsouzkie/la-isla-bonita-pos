-- ============================================================================
-- Migration 004e: Pending Orders & Admin Approval Flow (Step 5)
-- A pending order is NOT a sale until approved by an Admin via RPC.
-- On approval: atomic invoice creation, stock deduction, ledger entries,
-- original timestamp event tagging, and idempotent double-approval protection.
-- ============================================================================

-- 1. Add source & approved_by columns to invoices
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'staff'
    CHECK (source IN ('staff', 'admin_approved', 'offline_sync', 'preorder')),
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- 2. Pending Orders table
CREATE TABLE IF NOT EXISTS public.pending_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'approved', 'rejected', 'completed')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  reject_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_pending_orders_status_updated
  ON public.pending_orders (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_pending_orders_created_by
  ON public.pending_orders (created_by, created_at DESC);

ALTER TABLE public.pending_orders ENABLE ROW LEVEL SECURITY;

-- Strict RLS: team members only see/create/update their own open rows; admins see/update all
DROP POLICY IF EXISTS "pending_orders_insert_own" ON public.pending_orders;
CREATE POLICY "pending_orders_insert_own" ON public.pending_orders
  FOR INSERT TO authenticated
  WITH CHECK (public.is_active_user() AND created_by = auth.uid());

DROP POLICY IF EXISTS "pending_orders_select_own_or_admin" ON public.pending_orders;
CREATE POLICY "pending_orders_select_own_or_admin" ON public.pending_orders
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (public.is_active_user() AND created_by = auth.uid())
  );

DROP POLICY IF EXISTS "pending_orders_update_own_open_or_admin" ON public.pending_orders;
CREATE POLICY "pending_orders_update_own_open_or_admin" ON public.pending_orders
  FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR (public.is_active_user() AND created_by = auth.uid() AND status = 'open')
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_active_user()
      AND created_by = auth.uid()
      AND status IN ('open', 'completed', 'rejected')
    )
  );

-- Enable Realtime on pending_orders for live Admin badge
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.pending_orders;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

-- 3. Admin-only Approve Pending Order RPC (idempotent, atomic, original timestamp event tag)
CREATE OR REPLACE FUNCTION public.admin_approve_pending_order(
  p_id UUID,
  p_customer_email TEXT DEFAULT NULL,
  p_payment_mode TEXT DEFAULT NULL,
  p_payment_ref TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.pending_orders%ROWTYPE;
  v_sale JSONB;
  v_res JSONB;
  v_invoice_id UUID;
  v_invoice_number TEXT;
  v_eff_email TEXT;
  v_eff_mode TEXT;
  v_eff_ref TEXT;
  v_payments JSONB;
  v_expected NUMERIC(10,2);
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only administrators can approve pending orders.';
  END IF;

  SELECT * INTO v_po
  FROM public.pending_orders
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending order not found.';
  END IF;

  IF v_po.status <> 'open' THEN
    RAISE EXCEPTION 'Already processed (current status: %).', v_po.status;
  END IF;

  v_sale := COALESCE(v_po.payload->'saleInput', v_po.payload);

  v_eff_email := COALESCE(
    NULLIF(TRIM(COALESCE(p_customer_email, '')), ''),
    NULLIF(TRIM(COALESCE(v_sale->>'customer_email', '')), ''),
    ''
  );
  v_eff_mode := COALESCE(
    NULLIF(TRIM(COALESCE(p_payment_mode, '')), ''),
    NULLIF(TRIM(COALESCE(v_sale->>'payment_mode', '')), ''),
    'UPI'
  );
  v_eff_ref := COALESCE(
    NULLIF(TRIM(COALESCE(p_payment_ref, '')), ''),
    NULLIF(TRIM(COALESCE(v_sale->>'payment_ref', '')), '')
  );

  v_expected := NULLIF(v_sale->>'expected_total', '')::NUMERIC;

  -- Reconcile payments array if admin switched payment mode (e.g. UPI -> Cash)
  IF p_payment_mode IS NOT NULL AND p_payment_mode IN ('UPI', 'Cash') AND COALESCE(v_expected, 0) > 0 THEN
    v_payments := jsonb_build_array(
      jsonb_build_object('mode', p_payment_mode, 'amount', v_expected)
    );
  ELSE
    v_payments := v_sale->'payments';
  END IF;

  -- Execute authoritative complete_sale() with idempotent key 'pending-' || id
  v_res := public.complete_sale(
    p_items => COALESCE(v_sale->'items', '[]'::jsonb),
    p_payment_mode => v_eff_mode,
    p_customer_id => NULLIF(v_sale->>'customer_id', '')::UUID,
    p_customer_name => COALESCE(v_sale->>'customer_name', ''),
    p_customer_phone => COALESCE(v_sale->>'customer_phone', ''),
    p_customer_email => v_eff_email,
    p_is_walk_in => COALESCE((v_sale->>'is_walk_in')::BOOLEAN, FALSE),
    p_is_quick_pay => COALESCE((v_sale->>'is_quick_pay')::BOOLEAN, FALSE),
    p_quick_pay_amount => COALESCE(NULLIF(v_sale->>'quick_pay_amount', '')::NUMERIC, 0),
    p_discount_amount => COALESCE(NULLIF(v_sale->>'discount_amount', '')::NUMERIC, 0),
    p_discount_reason => NULLIF(v_sale->>'discount_reason', ''),
    p_coupon_id => NULLIF(v_sale->>'coupon_id', '')::UUID,
    p_coupon_code => NULLIF(v_sale->>'coupon_code', ''),
    p_discount_approved_by => auth.uid(),
    p_notes => NULLIF(v_sale->>'notes', ''),
    p_client_offline_id => 'pending-' || v_po.id::TEXT,
    p_expected_total => v_expected,
    p_payment_ref => v_eff_ref,
    p_approval_id => NULL,
    p_apply_customer_default => COALESCE((v_sale->>'apply_customer_default')::BOOLEAN, TRUE),
    p_payments => v_payments,
    p_upi_account_id => CASE
      WHEN v_eff_mode = 'Cash' THEN NULL
      ELSE NULLIF(v_sale->>'upi_account_id', '')::UUID
    END,
    p_quick_pay_brand_id => COALESCE(NULLIF(v_sale->>'quick_pay_brand_id', ''), 'la_isla_bonita')
  );

  v_invoice_id := (v_res->>'invoice_id')::UUID;
  v_invoice_number := v_res->>'invoice_number';

  -- Stamp original created_at so event & day stats reflect when the customer actually paid
  PERFORM public.set_invoice_occurred_at(v_invoice_id, v_po.created_at);

  UPDATE public.invoices
  SET
    source = 'admin_approved',
    approved_by = auth.uid(),
    created_by = COALESCE(v_po.created_by, created_by),
    created_by_name = COALESCE(NULLIF(v_po.created_by_name, ''), created_by_name)
  WHERE id = v_invoice_id;

  UPDATE public.pending_orders
  SET
    status = 'approved',
    approved_by = auth.uid(),
    approved_at = NOW(),
    invoice_id = v_invoice_id,
    updated_at = NOW()
  WHERE id = v_po.id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (
    auth.uid(), 'admin_approve_pending_order', 'pending_orders', v_po.id::TEXT,
    jsonb_build_object(
      'invoice_id', v_invoice_id,
      'invoice_number', v_invoice_number,
      'original_created_by', v_po.created_by
    )
  );

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number
  );
END;
$$;

-- 4. Admin-only Reject Pending Order RPC
CREATE OR REPLACE FUNCTION public.admin_reject_pending_order(
  p_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.pending_orders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only: only administrators can reject pending orders.';
  END IF;

  SELECT * INTO v_po FROM public.pending_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending order not found.';
  END IF;
  IF v_po.status <> 'open' THEN
    RAISE EXCEPTION 'Already processed (current status: %).', v_po.status;
  END IF;

  UPDATE public.pending_orders
  SET
    status = 'rejected',
    reject_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Rejected by admin'),
    updated_at = NOW()
  WHERE id = p_id;

  RETURN jsonb_build_object('id', p_id, 'status', 'rejected');
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_approve_pending_order(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_pending_order(UUID, TEXT) TO authenticated;
