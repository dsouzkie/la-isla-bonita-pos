-- ============================================================================
-- Migration 005c: Hard-Protect Verified & Completed Pre-Orders from Deletion
-- Database-level triggers that permanently block DELETE on any APPROVED or
-- COMPLETED pre-order (and its preorder_items) so verified customer orders
-- can NEVER be accidentally deleted from UI, API, or SQL.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_verified_preorder_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.approval_status IN ('APPROVED', 'COMPLETED') THEN
    RAISE EXCEPTION 'PROTECTED: Verified or completed pre-order % (%) cannot be deleted.', OLD.order_no, OLD.approval_status;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_verified_preorder_delete ON public.preorders;
CREATE TRIGGER trg_prevent_verified_preorder_delete
  BEFORE DELETE ON public.preorders
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_verified_preorder_delete();

CREATE OR REPLACE FUNCTION public.prevent_verified_preorder_item_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
  v_order_no TEXT;
BEGIN
  SELECT approval_status, order_no INTO v_status, v_order_no
  FROM public.preorders
  WHERE id = OLD.preorder_id;

  IF v_status IN ('APPROVED', 'COMPLETED') THEN
    RAISE EXCEPTION 'PROTECTED: Items of verified/completed pre-order % cannot be deleted.', v_order_no;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_verified_preorder_item_delete ON public.preorder_items;
CREATE TRIGGER trg_prevent_verified_preorder_item_delete
  BEFORE DELETE ON public.preorder_items
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_verified_preorder_item_delete();

CREATE OR REPLACE FUNCTION public.prevent_preorder_truncate()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.preorders WHERE approval_status IN ('APPROVED', 'COMPLETED')
  ) THEN
    RAISE EXCEPTION 'PROTECTED: Cannot TRUNCATE while verified or completed pre-orders exist.';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_preorder_truncate ON public.preorders;
CREATE TRIGGER trg_prevent_preorder_truncate
  BEFORE TRUNCATE ON public.preorders
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_preorder_truncate();

DROP TRIGGER IF EXISTS trg_prevent_preorder_items_truncate ON public.preorder_items;
CREATE TRIGGER trg_prevent_preorder_items_truncate
  BEFORE TRUNCATE ON public.preorder_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_preorder_truncate();
