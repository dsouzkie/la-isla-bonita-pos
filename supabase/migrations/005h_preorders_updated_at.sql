-- ============================================================================
-- Migration 005h: Add updated_at column to public.preorders
-- Fixes "column updated_at of relation preorders does not exist" in
-- mark_preorder_whatsapp_sent(), mark_preorder_t1_sent(), and
-- complete_preorder_pickup().
-- ============================================================================

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
