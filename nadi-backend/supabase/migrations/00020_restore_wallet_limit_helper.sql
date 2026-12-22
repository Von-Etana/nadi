-- Repair databases where the hardened transfer RPC was applied without its limit helper.
BEGIN;

CREATE OR REPLACE FUNCTION public.check_and_update_wallet_limit(
    p_wallet_id uuid,
    p_type text,
    p_amount numeric
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_limits jsonb;
    v_usage jsonb;
    v_today text := to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD');
    v_single_limit numeric;
    v_daily_limit numeric;
    v_current numeric;
    v_key text;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'Amount must be positive';
    END IF;

    SELECT limits, daily_usage INTO v_limits, v_usage
    FROM public.wallets WHERE id = p_wallet_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Wallet not found'; END IF;

    IF p_type = 'transfer' THEN
        v_key := 'transfers';
        v_single_limit := coalesce((v_limits->>'singleTransfer')::numeric, 200000);
        v_daily_limit := coalesce((v_limits->>'dailyTransfer')::numeric, 500000);
    ELSIF p_type = 'withdrawal' THEN
        v_key := 'withdrawals';
        v_single_limit := 9999999999;
        v_daily_limit := coalesce((v_limits->>'dailyWithdrawal')::numeric, 1000000);
    ELSE
        RAISE EXCEPTION 'Invalid transaction type for limit check';
    END IF;

    IF p_amount > v_single_limit THEN RAISE EXCEPTION 'Single % limit exceeded', p_type; END IF;
    IF v_usage IS NULL OR v_usage->>'date' IS DISTINCT FROM v_today THEN
        v_usage := jsonb_build_object('date', v_today, 'transfers', 0, 'withdrawals', 0, 'deposits', 0);
    END IF;
    v_current := coalesce((v_usage->>v_key)::numeric, 0);
    IF v_current + p_amount > v_daily_limit THEN RAISE EXCEPTION 'Daily % limit exceeded', p_type; END IF;

    UPDATE public.wallets
    SET daily_usage = jsonb_set(v_usage, ARRAY[v_key], to_jsonb(v_current + p_amount))
    WHERE id = p_wallet_id;
END;
$$;

REVOKE ALL ON FUNCTION public.check_and_update_wallet_limit(uuid,text,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_update_wallet_limit(uuid,text,numeric) TO service_role;

COMMIT;
