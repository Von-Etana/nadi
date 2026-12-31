-- Ensure atomic wallet withdrawal & refund RPCs exist and are exposed to service_role
-- Also clears any stuck failed webhook idempotency key and reloads PostgREST schema cache.

BEGIN;

CREATE OR REPLACE FUNCTION public.execute_wallet_withdrawal(
    p_user_id UUID,
    p_amount NUMERIC,
    p_ref TEXT,
    p_account_name TEXT,
    p_account_number TEXT,
    p_bank_code TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_wallet_id UUID;
    v_balance NUMERIC;
    v_tx_id UUID;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'Invalid withdrawal amount';
    END IF;

    -- Lock wallet row and verify available balance
    SELECT id, naira_balance INTO v_wallet_id, v_balance
    FROM public.wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Wallet not found';
    END IF;

    IF v_balance < p_amount THEN
        RAISE EXCEPTION 'Insufficient balance';
    END IF;

    -- Enforce daily withdrawal limit if helper function is installed
    IF to_regprocedure('public.check_and_update_wallet_limit(uuid,text,numeric)') IS NOT NULL THEN
        PERFORM public.check_and_update_wallet_limit(v_wallet_id, 'withdrawal', p_amount);
    END IF;

    -- Deduct from wallet
    UPDATE public.wallets
    SET naira_balance = naira_balance - p_amount,
        updated_at = NOW()
    WHERE id = v_wallet_id;

    -- Create pending withdrawal transaction
    INSERT INTO public.transactions (
        reference, user_id, type, category, amount, currency, net_amount, status, direction,
        payment_method, description, metadata
    ) VALUES (
        p_ref, p_user_id, 'withdrawal', 'wallet', p_amount, 'NGN', p_amount, 'pending', 'debit',
        'bank_transfer',
        'Bank withdrawal to ' || p_account_name || ' (' || p_account_number || ')',
        jsonb_build_object(
            'accountName', p_account_name,
            'accountNumber', p_account_number,
            'bankCode', p_bank_code
        )
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'success', true,
        'tx_id', v_tx_id
    );
END;
$$;

-- 00012 installed a void-returning function; PostgreSQL cannot replace its return type in place.
DROP FUNCTION IF EXISTS public.refund_wallet_withdrawal(uuid, uuid, numeric, text);
CREATE FUNCTION public.refund_wallet_withdrawal(
    p_tx_id UUID,
    p_user_id UUID,
    p_amount NUMERIC,
    p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_tx RECORD;
BEGIN
    SELECT id, user_id, amount, status INTO v_tx
    FROM public.transactions
    WHERE id = p_tx_id AND user_id = p_user_id AND type = 'withdrawal'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Withdrawal transaction not found');
    END IF;

    IF v_tx.status = 'failed' THEN
        RETURN jsonb_build_object('success', true, 'already_refunded', true);
    END IF;

    IF v_tx.status NOT IN ('pending', 'processing') THEN
        RETURN jsonb_build_object('success', false, 'message', 'Withdrawal cannot be refunded in current state');
    END IF;

    UPDATE public.wallets
    SET naira_balance = naira_balance + v_tx.amount,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    UPDATE public.transactions
    SET status = 'failed',
        failure_reason = COALESCE(p_reason, 'Withdrawal failed'),
        failed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_tx_id;

    RETURN jsonb_build_object('success', true, 'already_refunded', false);
END;
$$;

REVOKE ALL ON FUNCTION public.execute_wallet_withdrawal(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_withdrawal(UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.refund_wallet_withdrawal(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_wallet_withdrawal(UUID, UUID, NUMERIC, TEXT) TO service_role;

-- Clear stuck idempotency key from failed virtual account webhook so it can be replayed cleanly
DELETE FROM public.idempotency_keys WHERE event_id = '2136543865';

-- Reload PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
COMMIT;
