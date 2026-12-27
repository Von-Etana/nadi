-- Migration 00025: Virtual Debit Cards
-- Stores tokenized metadata for user virtual cards (never stores full PAN or CVV in plaintext).

BEGIN;

CREATE TABLE IF NOT EXISTS public.virtual_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'flutterwave',
  provider_card_id TEXT UNIQUE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')) DEFAULT 'USD',
  card_brand TEXT DEFAULT 'Mastercard',
  card_label TEXT DEFAULT 'Kerma Virtual Card',
  masked_pan TEXT,
  last4 TEXT,
  expiration TEXT,
  balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
  status TEXT NOT NULL CHECK (status IN ('active', 'frozen', 'terminated')) DEFAULT 'active',
  billing_name TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_virtual_cards_user_id ON public.virtual_cards(user_id);
CREATE INDEX IF NOT EXISTS idx_virtual_cards_status ON public.virtual_cards(status);

ALTER TABLE public.virtual_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.virtual_cards FROM anon, authenticated;
GRANT ALL ON public.virtual_cards TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'virtual_cards' AND policyname = 'Service role full access on virtual_cards'
  ) THEN
    CREATE POLICY "Service role full access on virtual_cards"
      ON public.virtual_cards FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

COMMIT;
