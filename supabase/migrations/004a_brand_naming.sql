-- ============================================================================
-- Migration 004a: Fix default stall_name & tagline in public.settings
-- ============================================================================

UPDATE public.settings
SET
  stall_name = 'La Isla Bonita',
  tagline = 'Cakes & Gifts'
WHERE id = 1;
