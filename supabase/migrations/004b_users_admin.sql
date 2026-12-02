-- ============================================================================
-- Migration 004b: Lock Down User Creation & Protect Last Active Admin (Step 2)
-- ============================================================================

-- 1. Replace handle_new_user(): NEVER auto-promote first user to admin;
--    always default to inactive staff unless explicitly promoted by Admin API.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, full_name, email, role, is_active)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), split_part(COALESCE(NEW.email, ''), '@', 1)),
    COALESCE(NEW.email, ''),
    'staff',
    FALSE
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email;

  RETURN NEW;
END;
$$;

-- 2. Database-level guard: never allow demoting or deactivating the last active admin
CREATE OR REPLACE FUNCTION public.prevent_last_admin_removal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_remaining_admins INTEGER;
BEGIN
  IF OLD.role = 'admin' AND OLD.is_active = TRUE
     AND (NEW.role <> 'admin' OR NEW.is_active = FALSE) THEN
    SELECT COUNT(*) INTO v_remaining_admins
    FROM public.users
    WHERE role = 'admin'
      AND is_active = TRUE
      AND id <> OLD.id;

    IF v_remaining_admins = 0 THEN
      RAISE EXCEPTION 'Cannot demote or deactivate the last active admin.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_last_admin_removal ON public.users;
CREATE TRIGGER trg_prevent_last_admin_removal
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_last_admin_removal();

-- 3. Ensure only active admins can update public.users directly
DROP POLICY IF EXISTS "users_admin_update" ON public.users;
CREATE POLICY "users_admin_update" ON public.users
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());
