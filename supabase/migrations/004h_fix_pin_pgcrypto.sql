-- ============================================================================
-- Migration 004h: Fix pgcrypto search_path for set_admin_pin & approve_with_pin
-- On Supabase, pgcrypto lives in the `extensions` schema, so functions with
-- `SET search_path = public` need `public, extensions` to find gen_salt/crypt.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.set_admin_pin(p_new_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean TEXT := TRIM(COALESCE(p_new_pin, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active admin can change the PIN.';
  END IF;

  IF LENGTH(v_clean) < 4 OR LENGTH(v_clean) > 12 THEN
    RAISE EXCEPTION 'PIN must be between 4 and 12 characters.';
  END IF;

  INSERT INTO public.settings_private (id, admin_pin_hash, updated_at)
  VALUES (1, crypt(v_clean, gen_salt('bf')), NOW())
  ON CONFLICT (id) DO UPDATE
    SET admin_pin_hash = EXCLUDED.admin_pin_hash,
        updated_at = NOW();

  INSERT INTO public.audit_log (user_id, action, entity_type, entity_id, new_data)
  VALUES (auth.uid(), 'admin_pin_changed', 'settings_private', '1', jsonb_build_object('changed', TRUE));

  RETURN jsonb_build_object('updated', TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_with_pin(
  p_pin TEXT,
  p_max_percent NUMERIC DEFAULT 100,
  p_purpose TEXT DEFAULT 'discount'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hash TEXT;
  v_approver UUID;
  v_approval_id UUID;
  v_expires TIMESTAMPTZ := NOW() + INTERVAL '10 minutes';
BEGIN
  IF NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Account is not active.';
  END IF;

  IF p_purpose NOT IN ('discount', 'void') THEN
    RAISE EXCEPTION 'Invalid approval purpose.';
  END IF;

  SELECT admin_pin_hash INTO v_hash FROM public.settings_private WHERE id = 1;
  IF v_hash IS NULL OR crypt(COALESCE(p_pin, ''), v_hash) <> v_hash THEN
    RAISE EXCEPTION 'INVALID_PIN: Incorrect Admin PIN.';
  END IF;

  IF public.is_admin() THEN
    v_approver := auth.uid();
  ELSE
    SELECT id INTO v_approver
    FROM public.users
    WHERE role = 'admin' AND is_active = TRUE
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;

  INSERT INTO public.discount_approvals (
    requested_by, approved_by, purpose, max_percent, expires_at
  ) VALUES (
    auth.uid(), v_approver, p_purpose, LEAST(100, GREATEST(0, COALESCE(p_max_percent, 100))), v_expires
  )
  RETURNING id INTO v_approval_id;

  RETURN jsonb_build_object(
    'approval_id', v_approval_id,
    'approved_by', v_approver,
    'max_percent', LEAST(100, GREATEST(0, COALESCE(p_max_percent, 100))),
    'expires_at', v_expires
  );
END;
$$;
