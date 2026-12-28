-- Expand process_crypto_deposit to support USDC, Solana (SOL), and BNB in addition to BTC, ETH, USDT.
-- Safe to run multiple times (CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION public.process_crypto_deposit(
  p_provider_user_id text,
  p_deposit_id text,
  p_symbol text,
  p_amount numeric,
  p_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  uid uuid;
  result jsonb;
  v_symbol text := lower(trim(coalesce(p_symbol, '')));
  event_key text := 'quidax_deposit_' || p_deposit_id;
BEGIN
  IF p_amount IS NULL
     OR p_amount <= 0
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR v_symbol NOT IN ('btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb')
     OR nullif(p_deposit_id, '') IS NULL
  THEN
    RAISE EXCEPTION 'Invalid deposit';
  END IF;

  SELECT id INTO STRICT uid
  FROM public.users
  WHERE preferences->>'quidaxUserId' = p_provider_user_id;

  INSERT INTO public.idempotency_keys(event_id, event_type, reference)
  VALUES (event_key, 'crypto_deposit', p_deposit_id)
  ON CONFLICT (event_id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'already_processed', true);
  END IF;

  PERFORM 1 FROM public.wallets WHERE user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet missing';
  END IF;

  result := public.execute_crypto_credit(
    uid,
    v_symbol,
    p_amount,
    0,
    event_key,
    'crypto_deposit',
    'crypto',
    'Crypto deposit (' || upper(v_symbol) || ')',
    jsonb_build_object('txHash', p_hash, 'provider', 'quidax', 'symbol', v_symbol),
    jsonb_build_object('hash', p_hash, 'symbol', v_symbol)
  );

  RETURN result;
END $$;
