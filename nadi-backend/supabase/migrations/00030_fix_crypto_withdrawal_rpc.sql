-- Ensure execute_crypto_withdrawal and refund_crypto_withdrawal exist in the PostgREST schema cache
-- and support all 6 Kerma cryptocurrencies (BTC, ETH, USDT, USDC, SOL, BNB).

CREATE OR REPLACE FUNCTION public.execute_crypto_withdrawal(
    p_user_id UUID,
    p_symbol TEXT,
    p_amount NUMERIC,
    p_ref TEXT,
    p_address TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_crypto_balances JSONB;
    v_current_balance NUMERIC := 0;
    v_tx_id UUID;
    v_symbol TEXT := LOWER(TRIM(COALESCE(p_symbol, '')));
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'Invalid withdrawal amount';
    END IF;

    IF v_symbol NOT IN ('btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb') THEN
        RAISE EXCEPTION 'Unsupported cryptocurrency: %', p_symbol;
    END IF;

    -- Lock wallet
    SELECT crypto_balances INTO v_crypto_balances
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Wallet not found';
    END IF;

    -- Check crypto balance
    SELECT (elem->>'balance')::NUMERIC INTO v_current_balance
    FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem
    WHERE LOWER(elem->>'symbol') = v_symbol;

    IF v_current_balance IS NULL OR v_current_balance < p_amount THEN
        RAISE EXCEPTION 'Insufficient crypto balance for %', UPPER(v_symbol);
    END IF;

    -- Deduct crypto balance
    SELECT jsonb_agg(
        CASE WHEN LOWER(elem->>'symbol') = v_symbol
            THEN jsonb_set(elem, '{balance}', to_jsonb((elem->>'balance')::NUMERIC - p_amount))
            ELSE elem
        END
    ) INTO v_crypto_balances
    FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem;

    UPDATE public.wallets
    SET crypto_balances = v_crypto_balances,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    -- Create pending transaction
    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        description, crypto_details
    ) VALUES (
        p_ref, p_user_id, 'withdrawal', 'crypto', p_amount, UPPER(v_symbol), p_amount, 'pending', 'debit',
        'Crypto withdrawal of ' || p_amount || ' ' || UPPER(v_symbol) || ' to ' || p_address,
        jsonb_build_object(
            'symbol', v_symbol,
            'quantity', p_amount,
            'address', p_address
        )
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'tx_id', v_tx_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_crypto_withdrawal(
    p_tx_id UUID,
    p_user_id UUID,
    p_symbol TEXT,
    p_amount NUMERIC,
    p_reason TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_crypto_balances JSONB;
    v_symbol TEXT := LOWER(TRIM(COALESCE(p_symbol, '')));
    v_status TEXT;
BEGIN
    SELECT status INTO v_status
    FROM public.transactions
    WHERE id = p_tx_id AND user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND OR v_status IN ('failed', 'refunded', 'completed') THEN
        RETURN;
    END IF;

    SELECT crypto_balances INTO v_crypto_balances
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem
        WHERE LOWER(elem->>'symbol') = v_symbol
    ) THEN
        SELECT jsonb_agg(
            CASE WHEN LOWER(elem->>'symbol') = v_symbol
                THEN jsonb_set(elem, '{balance}', to_jsonb((elem->>'balance')::NUMERIC + p_amount))
                ELSE elem
            END
        ) INTO v_crypto_balances
        FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem;
    ELSE
        v_crypto_balances := COALESCE(v_crypto_balances, '[]'::jsonb) || jsonb_build_array(
            jsonb_build_object('symbol', v_symbol, 'balance', p_amount)
        );
    END IF;

    UPDATE public.wallets
    SET crypto_balances = v_crypto_balances,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    UPDATE public.transactions
    SET status = 'failed',
        failure_reason = p_reason,
        failed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_tx_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.execute_crypto_withdrawal(UUID, TEXT, NUMERIC, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_crypto_withdrawal(UUID, UUID, TEXT, NUMERIC, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
