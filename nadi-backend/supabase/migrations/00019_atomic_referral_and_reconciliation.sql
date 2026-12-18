-- Atomic referral bonus claim: prevents concurrent deposits from double-crediting the referrer.
CREATE OR REPLACE FUNCTION public.claim_referral_bonus(
    p_referred_user_id UUID,
    p_bonus_amount NUMERIC,
    p_ref TEXT
) RETURNS JSONB AS $$
DECLARE
    v_referrer_id UUID;
    v_first_name TEXT;
    v_prefs JSONB;
    v_credit_result JSONB;
BEGIN
    IF p_bonus_amount IS NULL OR p_bonus_amount <= 0 OR p_bonus_amount = 'NaN'::numeric OR p_bonus_amount = 'Infinity'::numeric THEN
        RAISE EXCEPTION 'Bonus amount must be a positive finite number';
    END IF;

    SELECT referred_by, first_name, COALESCE(preferences, '{}'::jsonb)
    INTO v_referrer_id, v_first_name, v_prefs
    FROM public.users
    WHERE id = p_referred_user_id
    FOR UPDATE;

    IF v_referrer_id IS NULL OR COALESCE((v_prefs->>'referralRewarded')::boolean, false) THEN
        RETURN jsonb_build_object('claimed', false);
    END IF;

    UPDATE public.users
    SET preferences = jsonb_set(v_prefs, '{referralRewarded}', 'true'::jsonb, true),
        updated_at = NOW()
    WHERE id = p_referred_user_id;

    v_credit_result := public.execute_wallet_credit(
        v_referrer_id,
        p_bonus_amount,
        p_ref,
        'referral_bonus',
        'wallet',
        'Referral Bonus for ' || COALESCE(NULLIF(TRIM(v_first_name), ''), 'invited user'),
        jsonb_build_object('referredUserId', p_referred_user_id)
    );

    RETURN jsonb_build_object(
        'claimed', true,
        'referrer_id', v_referrer_id,
        'tx_id', v_credit_result->>'tx_id'
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.claim_referral_bonus(UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_referral_bonus(UUID, NUMERIC, TEXT) TO service_role;
