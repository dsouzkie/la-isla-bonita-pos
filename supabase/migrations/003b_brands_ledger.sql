-- ============================================================================
-- Migration 003b: Brands, Brand Mapping & Append-Only Ledger (Phase 1)
-- Rule 2: Every new table enables RLS; user_brand_access & ledger_entries
--         remain deny-by-default until 003f_rls_brand_access.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.brands (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tagline TEXT DEFAULT '',
  logo_path TEXT NOT NULL,
  owner_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  address TEXT DEFAULT '',
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0
);

ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "brands_active_read" ON public.brands;
CREATE POLICY "brands_active_read" ON public.brands
  FOR SELECT TO authenticated USING (public.is_active_user());

DROP POLICY IF EXISTS "brands_admin_write" ON public.brands;
CREATE POLICY "brands_admin_write" ON public.brands
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

INSERT INTO public.brands (id, name, tagline, logo_path, is_primary, sort_order) VALUES
  ('la_isla_bonita', 'La Isla Bonita', '', '/assets/brands/la-isla-bonita.png', TRUE, 0),
  ('marcelinos', 'Marcelino''s', 'A Dad''s Love In Every Bite', '/assets/brands/marcelinos.png', FALSE, 1)
ON CONFLICT (id) DO NOTHING;

-- Brand visibility per user (RLS policies arrive in 003f)
CREATE TABLE IF NOT EXISTS public.user_brand_access (
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  brand_id TEXT REFERENCES public.brands(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, brand_id)
);
ALTER TABLE public.user_brand_access ENABLE ROW LEVEL SECURITY;

-- Partner profit-split configuration (default equal split for LIB; 100% Sheetal for Marcelino's)
CREATE TABLE IF NOT EXISTS public.partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  brand_id TEXT NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  partner_name TEXT NOT NULL,
  share_percent NUMERIC(5,2) NOT NULL CHECK (share_percent > 0 AND share_percent <= 100),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;

-- Category -> default brand mapping (admin editable)
CREATE TABLE IF NOT EXISTS public.category_brand_map (
  category TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL REFERENCES public.brands(id)
);
ALTER TABLE public.category_brand_map ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cat_brand_active_read" ON public.category_brand_map;
CREATE POLICY "cat_brand_active_read" ON public.category_brand_map
  FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS "cat_brand_admin_write" ON public.category_brand_map;
CREATE POLICY "cat_brand_admin_write" ON public.category_brand_map
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

INSERT INTO public.category_brand_map (category, brand_id)
VALUES ('Cakes', 'marcelinos')
ON CONFLICT (category) DO NOTHING;

-- Add brand_id to products & backfill Cakes -> marcelinos
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS brand_id TEXT NOT NULL DEFAULT 'la_isla_bonita' REFERENCES public.brands(id);

UPDATE public.products
SET brand_id = 'marcelinos'
WHERE category = 'Cakes';

CREATE INDEX IF NOT EXISTS idx_products_brand ON public.products (brand_id);

-- Optional brand-specific coupons (Q2)
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS brand_id TEXT REFERENCES public.brands(id);

-- Snapshot brand & discount allocation columns on invoice_items
ALTER TABLE public.invoice_items
  ADD COLUMN IF NOT EXISTS brand_id TEXT REFERENCES public.brands(id),
  ADD COLUMN IF NOT EXISTS allocated_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS deal_rule_id UUID,
  ADD COLUMN IF NOT EXISTS deal_discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_amount NUMERIC(10,2);

UPDATE public.invoice_items ii
SET brand_id = p.brand_id
FROM public.products p
WHERE p.id = ii.product_id AND ii.brand_id IS NULL;

UPDATE public.invoice_items
SET net_amount = line_total
WHERE net_amount IS NULL;

-- Invoice brand/biller/UPI metadata
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS upi_account_id UUID,
  ADD COLUMN IF NOT EXISTS quick_pay_brand_id TEXT REFERENCES public.brands(id),
  ADD COLUMN IF NOT EXISTS created_by_name TEXT;

-- Append-only ledger: one row per brand per invoice (+ negative reversing rows on void/refund)
-- Deny-by-default until 003f_rls_brand_access.sql adds has_brand() SELECT policy
CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  brand_id TEXT NOT NULL REFERENCES public.brands(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('sale', 'void', 'refund')),
  gross NUMERIC(10,2) NOT NULL,
  deal_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  item_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  bill_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  net NUMERIC(10,2) NOT NULL,
  cogs NUMERIC(10,2) NOT NULL DEFAULT 0,
  payment_mode TEXT NOT NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_brand_created
  ON public.ledger_entries (brand_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_invoice
  ON public.ledger_entries (invoice_id);

ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
