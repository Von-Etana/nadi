-- Security hardening for legacy financial RPCs:
-- 1. Enforce positive, finite amounts (reject <= 0, NaN, Infinity)
-- 2. Enforce wallet active / unfrozen status
-- 3. Prevent self-transfer and deadlock-prone lock ordering in execute_wallet_transfer
-- 4. Explicitly lock down EXECUTE permissions and search_path

BEGIN;

DO $$
BEGIN
    IF to_regprocedure('public.execute_wallet_deposit(uuid,numeric,text,text,text,text)') IS NULL THEN
        RAISE EXCEPTION 'Apply migration 00015_verified_sessions_and_deposits.sql before 00018_security_hardening.sql';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.execute_wallet_transfer(
    p_sender_id UUID,
    p_recipient_id UUID,
    p_amount NUMERIC,
    p_sender_ref TEXT,
    p_recipient_ref TEXT,
    p_narration TEXT
) RETURNS JSONB AS $$
DECLARE
    v_sender_balance NUMERIC;
    v_sender_frozen BOOLEAN;
    v_sender_active BOOLEAN;
    v_recipient_active BOOLEAN;
    v_recipient_name TEXT;
    v_recipient_email TEXT;
    v_sender_name TEXT;
    v_sender_email TEXT;
    v_sender_tx_id UUID;
    v_recipient_tx_id UUID;
    v_sender_wallet_id UUID;
    v_first_id UUID;
    v_second_id UUID;
BEGIN
    IF p_sender_id = p_recipient_id THEN
        RAISE EXCEPTION 'Cannot transfer to yourself';
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 OR p_amount = 'NaN'::numeric OR p_amount = 'Infinity'::numeric THEN
        RAISE EXCEPTION 'Transfer amount must be a positive finite number';
    END IF;

    SELECT first_name || ' ' || last_name, email INTO v_sender_name, v_sender_email
    FROM public.users WHERE id = p_sender_id;

    SELECT first_name || ' ' || last_name, email INTO v_recipient_name, v_recipient_email
    FROM public.users WHERE id = p_recipient_id;

    -- Lock wallets in deterministic user_id order to avoid deadlocks
    v_first_id := LEAST(p_sender_id, p_recipient_id);
    v_second_id := GREATEST(p_sender_id, p_recipient_id);
    PERFORM 1 FROM public.wallets WHERE user_id = v_first_id FOR UPDATE;
    PERFORM 1 FROM public.wallets WHERE user_id = v_second_id FOR UPDATE;

    SELECT id, naira_balance, is_frozen, is_active
    INTO v_sender_wallet_id, v_sender_balance, v_sender_frozen, v_sender_active
    FROM public.wallets
    WHERE user_id = p_sender_id;

    IF v_sender_wallet_id IS NULL OR NOT COALESCE(v_sender_active, true) THEN
        RAISE EXCEPTION 'Sender wallet is inactive';
    END IF;

    IF COALESCE(v_sender_frozen, false) THEN
        RAISE EXCEPTION 'Sender wallet is frozen';
    END IF;

    SELECT is_active INTO v_recipient_active
    FROM public.wallets
    WHERE user_id = p_recipient_id;

    IF v_recipient_active IS NULL OR NOT COALESCE(v_recipient_active, true) THEN
        RAISE EXCEPTION 'Recipient wallet is unavailable';
    END IF;

    IF v_sender_balance < p_amount THEN
        RAISE EXCEPTION 'Insufficient balance';
    END IF;

    PERFORM public.check_and_update_wallet_limit(v_sender_wallet_id, 'transfer', p_amount);

    UPDATE public.wallets
    SET naira_balance = naira_balance - p_amount,
        updated_at = NOW()
    WHERE id = v_sender_wallet_id;

    UPDATE public.wallets
    SET naira_balance = naira_balance + p_amount,
        updated_at = NOW()
    WHERE user_id = p_recipient_id;

    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        counterparty, description, processed_at, completed_at
    ) VALUES (
        p_sender_ref, p_sender_id, 'transfer', 'wallet', p_amount, 'NGN', p_amount, 'completed', 'debit',
        jsonb_build_object('user', p_recipient_id, 'name', v_recipient_name, 'email', v_recipient_email),
        COALESCE(p_narration, 'Transfer to ' || v_recipient_name),
        NOW(), NOW()
    ) RETURNING id INTO v_sender_tx_id;

    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        counterparty, description, processed_at, completed_at
    ) VALUES (
        p_recipient_ref, p_recipient_id, 'transfer', 'wallet', p_amount, 'NGN', p_amount, 'completed', 'credit',
        jsonb_build_object('user', p_sender_id, 'name', v_sender_name, 'email', v_sender_email),
        COALESCE(p_narration, 'Transfer from ' || v_sender_name),
        NOW(), NOW()
    ) RETURNING id INTO v_recipient_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'sender_tx_id', v_sender_tx_id,
        'recipient_tx_id', v_recipient_tx_id
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.execute_wallet_debit(
    p_user_id UUID,
    p_amount NUMERIC,
    p_ref TEXT,
    p_type TEXT,
    p_category TEXT,
    p_description TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb,
    p_details JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB AS $$
DECLARE
    v_balance NUMERIC;
    v_frozen BOOLEAN;
    v_active BOOLEAN;
    v_tx_id UUID;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount = 'NaN'::numeric OR p_amount = 'Infinity'::numeric THEN
        RAISE EXCEPTION 'Debit amount must be a positive finite number';
    END IF;

    SELECT naira_balance, is_frozen, is_active
    INTO v_balance, v_frozen, v_active
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF v_balance IS NULL OR NOT COALESCE(v_active, true) THEN
        RAISE EXCEPTION 'Wallet is inactive';
    END IF;

    IF COALESCE(v_frozen, false) THEN
        RAISE EXCEPTION 'Wallet is frozen';
    END IF;

    IF v_balance < p_amount THEN
        RAISE EXCEPTION 'Insufficient balance';
    END IF;

    UPDATE public.wallets
    SET naira_balance = naira_balance - p_amount,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        description, metadata, utility_details, giftcard_details, crypto_details, logistics_details, fuel_details
    ) VALUES (
        p_ref, p_user_id, p_type, p_category, p_amount, 'NGN', p_amount, 'pending', 'debit',
        p_description, p_metadata,
        CASE WHEN p_category = 'utility' THEN p_details ELSE NULL END,
        CASE WHEN p_category = 'giftcard' THEN p_details ELSE NULL END,
        CASE WHEN p_category = 'crypto' THEN p_details ELSE NULL END,
        CASE WHEN p_category = 'logistics' THEN p_details ELSE NULL END,
        CASE WHEN p_category = 'fuel' THEN p_details ELSE NULL END
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'tx_id', v_tx_id
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.execute_crypto_purchase(
    p_user_id UUID,
    p_symbol TEXT,
    p_amount_naira NUMERIC,
    p_crypto_qty NUMERIC,
    p_ref TEXT
) RETURNS JSONB AS $$
DECLARE
    v_naira_balance NUMERIC;
    v_frozen BOOLEAN;
    v_active BOOLEAN;
    v_crypto_balances JSONB;
    v_tx_id UUID;
    v_symbol TEXT;
BEGIN
    IF p_amount_naira IS NULL OR p_amount_naira <= 0 OR p_amount_naira = 'NaN'::numeric OR p_amount_naira = 'Infinity'::numeric
       OR p_crypto_qty IS NULL OR p_crypto_qty <= 0 OR p_crypto_qty = 'NaN'::numeric OR p_crypto_qty = 'Infinity'::numeric THEN
        RAISE EXCEPTION 'Purchase amounts must be positive finite numbers';
    END IF;

    v_symbol := LOWER(p_symbol);

    SELECT naira_balance, crypto_balances, is_frozen, is_active
    INTO v_naira_balance, v_crypto_balances, v_frozen, v_active
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF v_naira_balance IS NULL OR NOT COALESCE(v_active, true) THEN
        RAISE EXCEPTION 'Wallet is inactive';
    END IF;

    IF COALESCE(v_frozen, false) THEN
        RAISE EXCEPTION 'Wallet is frozen';
    END IF;

    IF v_naira_balance < p_amount_naira THEN
        RAISE EXCEPTION 'Insufficient Naira balance';
    END IF;

    UPDATE public.wallets
    SET naira_balance = naira_balance - p_amount_naira,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem
        WHERE elem->>'symbol' = v_symbol
    ) THEN
        SELECT jsonb_agg(
            CASE WHEN elem->>'symbol' = v_symbol
                THEN jsonb_set(elem, '{balance}', to_jsonb((elem->>'balance')::NUMERIC + p_crypto_qty))
                ELSE elem
            END
        ) INTO v_crypto_balances
        FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem;
    ELSE
        v_crypto_balances := COALESCE(v_crypto_balances, '[]'::jsonb) || jsonb_build_array(
            jsonb_build_object('symbol', v_symbol, 'balance', p_crypto_qty)
        );
    END IF;

    UPDATE public.wallets
    SET crypto_balances = v_crypto_balances,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        description, crypto_details, completed_at
    ) VALUES (
        p_ref, p_user_id, 'buy', 'crypto', p_amount_naira, 'NGN', p_amount_naira, 'completed', 'debit',
        'Bought ' || p_crypto_qty || ' ' || UPPER(p_symbol),
        jsonb_build_object(
            'symbol', v_symbol,
            'quantity', p_crypto_qty,
            'rate', p_amount_naira / p_crypto_qty,
            'currency', 'NGN'
        ),
        NOW()
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'tx_id', v_tx_id
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.execute_crypto_sale(
    p_user_id UUID,
    p_symbol TEXT,
    p_crypto_qty NUMERIC,
    p_naira_credit NUMERIC,
    p_ref TEXT
) RETURNS JSONB AS $$
DECLARE
    v_crypto_balances JSONB;
    v_frozen BOOLEAN;
    v_active BOOLEAN;
    v_current_balance NUMERIC := 0;
    v_tx_id UUID;
    v_symbol TEXT;
BEGIN
    IF p_crypto_qty IS NULL OR p_crypto_qty <= 0 OR p_crypto_qty = 'NaN'::numeric OR p_crypto_qty = 'Infinity'::numeric
       OR p_naira_credit IS NULL OR p_naira_credit <= 0 OR p_naira_credit = 'NaN'::numeric OR p_naira_credit = 'Infinity'::numeric THEN
        RAISE EXCEPTION 'Sale amounts must be positive finite numbers';
    END IF;

    v_symbol := LOWER(p_symbol);

    SELECT crypto_balances, is_frozen, is_active
    INTO v_crypto_balances, v_frozen, v_active
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT COALESCE(v_active, true) THEN
        RAISE EXCEPTION 'Wallet is inactive';
    END IF;

    IF COALESCE(v_frozen, false) THEN
        RAISE EXCEPTION 'Wallet is frozen';
    END IF;

    SELECT (elem->>'balance')::NUMERIC INTO v_current_balance
    FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem
    WHERE elem->>'symbol' = v_symbol;

    IF v_current_balance IS NULL OR v_current_balance < p_crypto_qty THEN
        RAISE EXCEPTION 'Insufficient crypto balance for %', UPPER(p_symbol);
    END IF;

    SELECT jsonb_agg(
        CASE WHEN elem->>'symbol' = v_symbol
            THEN jsonb_set(elem, '{balance}', to_jsonb((elem->>'balance')::NUMERIC - p_crypto_qty))
            ELSE elem
        END
    ) INTO v_crypto_balances
    FROM jsonb_array_elements(COALESCE(v_crypto_balances, '[]'::jsonb)) elem;

    UPDATE public.wallets
    SET crypto_balances = v_crypto_balances,
        naira_balance = naira_balance + p_naira_credit,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        description, crypto_details, completed_at
    ) VALUES (
        p_ref, p_user_id, 'sell', 'crypto', p_naira_credit, 'NGN', p_naira_credit, 'completed', 'credit',
        'Sold ' || p_crypto_qty || ' ' || UPPER(p_symbol),
        jsonb_build_object(
            'symbol', v_symbol,
            'quantity', p_crypto_qty,
            'rate', p_naira_credit / p_crypto_qty,
            'currency', 'NGN'
        ),
        NOW()
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'tx_id', v_tx_id
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.execute_wallet_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_transfer(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.execute_wallet_debit(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_debit(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.execute_crypto_purchase(UUID, TEXT, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_crypto_purchase(UUID, TEXT, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.execute_crypto_sale(UUID, TEXT, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_crypto_sale(UUID, TEXT, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.execute_wallet_deposit(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_deposit(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO service_role;

COMMIT;
