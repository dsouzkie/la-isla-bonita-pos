-- ============================================================================
-- Migration 004g: Consistency Fixes (Step 9)
-- Ensures invoice_prefix is always 'LIB' and next_invoice_number() never
-- falls back to 'MRC'.
-- ============================================================================

UPDATE public.settings
SET invoice_prefix = 'LIB'
WHERE id = 1;

CREATE OR REPLACE FUNCTION public.next_invoice_number()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix TEXT;
  v_seq BIGINT;
  v_year TEXT;
BEGIN
  SELECT COALESCE(NULLIF(TRIM(invoice_prefix), ''), 'LIB')
  INTO v_prefix
  FROM public.settings
  WHERE id = 1;

  IF v_prefix IS NULL OR v_prefix = '' OR UPPER(v_prefix) = 'MRC' THEN
    v_prefix := 'LIB';
  END IF;

  v_seq := nextval('public.invoice_number_seq');
  v_year := TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY');
  RETURN v_prefix || '-' || v_year || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;
