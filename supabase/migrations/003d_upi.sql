-- ============================================================================
-- Migration 003d: Primary & Backup UPI Accounts (Phase 4)
-- Guarantees at most one active UPI account via partial unique index.
-- Switching accounts is Admin-only via set_active_upi() RPC + audit_log.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.upi_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL,
  vpa TEXT NOT NULL,
  payee_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_upi
  ON public.upi_accounts (is_active)
  WHERE is_active;

ALTER TABLE public.upi_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "upi_accounts_active_read" ON public.upi_accounts;
CREATE POLICY "upi_accounts_active_read" ON public.upi_accounts
  FOR SELECT TO authenticated USING (public.is_active_user());

DROP POLICY IF EXISTS "upi_accounts_admin_write" ON public.upi_accounts;
CREATE POLICY "upi_accounts_admin_write" ON public.upi_accounts
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Migrate existing valid settings.upi_vpa into upi_accounts if table is empty
INSERT INTO public.upi_accounts (label, vpa, payee_name, is_active)
SELECT
  'Primary UPI',
  TRIM(s.upi_vpa),
  COALESCE(NULLIF(TRIM(s.upi_payee_name), ''), s.stall_name, 'La Isla Bonita'),
  TRUE
FROM public.settings s
WHERE s.id = 1
  AND TRIM(COALESCE(s.upi_vpa, '')) ~ '^[A-Za-z0-9_.\-]{2,128}@[A-Za-z]{2,64}$'
  AND LOWER(TRIM(s.upi_vpa)) <> 'marcelinos@upi'
  AND NOT EXISTS (SELECT 1 FROM public.upi_accounts);

-- Foreign keys from invoices & payments to upi_accounts
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invoices_upi_account_id_fkey'
  ) THEN
    ALTER TABLE public.invoices
      ADD CONSTRAINT invoices_upi_account_id_fkey
      FOREIGN KEY (upi_account_id) REFERENCES public.upi_accounts(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_upi_account_id_fkey'
  ) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_upi_account_id_fkey
      FOREIGN KEY (upi_account_id) REFERENCES public.upi_accounts(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Admin-only atomic switch RPC
CREATE OR REPLACE FUNCTION public.set_active_upi(p_upi_account_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prev RECORD;
  v_next RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active Admin can switch the collecting UPI account.';
  END IF;

  SELECT * INTO v_next FROM public.upi_accounts WHERE id = p_upi_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UPI account not found.';
  END IF;

  SELECT id, label, vpa INTO v_prev FROM public.upi_accounts WHERE is_active = TRUE LIMIT 1;

  UPDATE public.upi_accounts SET is_active = FALSE WHERE is_active = TRUE;
  UPDATE public.upi_accounts SET is_active = TRUE WHERE id = p_upi_account_id;

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (
    auth.uid(),
    'upi_account_switched',
    'upi_accounts',
    p_upi_account_id::TEXT,
    CASE WHEN v_prev.id IS NOT NULL
      THEN jsonb_build_object('id', v_prev.id, 'label', v_prev.label, 'vpa', v_prev.vpa)
      ELSE NULL END,
    jsonb_build_object('id', v_next.id, 'label', v_next.label, 'vpa', v_next.vpa)
  );

  RETURN jsonb_build_object(
    'id', v_next.id,
    'label', v_next.label,
    'vpa', v_next.vpa,
    'payee_name', v_next.payee_name,
    'is_active', TRUE
  );
END;
$$;
