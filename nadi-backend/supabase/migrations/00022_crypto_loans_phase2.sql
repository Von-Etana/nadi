-- Migration 00022: Crypto Loans Phase 2
-- Adds:
-- 1. Due-date reminder deduplication & liquidation fee/surplus tracking columns
-- 2. top_up_crypto_loan_collateral RPC (move extra crypto from available -> locked)
-- 3. Upgraded liquidate_crypto_loan RPC with liquidation fee & NGN surplus refund

BEGIN;

ALTER TABLE public.crypto_loans
  ADD COLUMN IF NOT EXISTS last_due_reminder_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS liquidation_fee_ngn NUMERIC(15, 2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS liquidation_surplus_ngn NUMERIC(15, 2) DEFAULT 0.00;

-- RPC: User tops up collateral on an active loan to lower LTV
CREATE OR REPLACE FUNCTION public.top_up_crypto_loan_collateral(
  p_loan_id UUID,
  p_user_id UUID,
  p_add_amount NUMERIC,
  p_current_price_ngn NUMERIC
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_available NUMERIC := 0;
  v_new_crypto JSONB;
  v_new_locked JSONB;
  v_new_collateral NUMERIC;
  v_new_collateral_value NUMERIC;
BEGIN
  IF p_add_amount IS NULL OR p_add_amount <= 0
     OR p_add_amount = 'NaN'::numeric OR p_add_amount = 'Infinity'::numeric
     OR p_current_price_ngn IS NULL OR p_current_price_ngn <= 0
     OR p_current_price_ngn = 'NaN'::numeric OR p_current_price_ngn = 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Top-up amount must be a positive finite number';
  END IF;

  SELECT * INTO v_loan
  FROM public.crypto_loans
  WHERE id = p_loan_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  IF v_loan.status <> 'active' THEN
    RAISE EXCEPTION 'Collateral can only be topped up on active loans';
  END IF;

  SELECT * INTO v_wallet
  FROM public.wallets
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR NOT COALESCE(v_wallet.is_active, true) THEN
    RAISE EXCEPTION 'Wallet is inactive';
  END IF;

  IF COALESCE(v_wallet.is_frozen, false) THEN
    RAISE EXCEPTION 'Wallet is frozen';
  END IF;

  SELECT COALESCE((elem->>'balance')::NUMERIC, 0)
  INTO v_available
  FROM jsonb_array_elements(COALESCE(v_wallet.crypto_balances, '[]'::jsonb)) elem
  WHERE LOWER(elem->>'symbol') = LOWER(v_loan.collateral_symbol)
  LIMIT 1;

  IF COALESCE(v_available, 0) < p_add_amount THEN
    RAISE EXCEPTION 'Insufficient available % balance to top up collateral', UPPER(v_loan.collateral_symbol);
  END IF;

  v_new_crypto := public._adjust_jsonb_crypto_balance(v_wallet.crypto_balances, v_loan.collateral_symbol, -p_add_amount);
  v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_loan.collateral_symbol, p_add_amount);

  UPDATE public.wallets
  SET crypto_balances = v_new_crypto,
      locked_crypto_balances = v_new_locked,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  v_new_collateral := v_loan.collateral_amount + p_add_amount;
  v_new_collateral_value := ROUND(v_new_collateral * p_current_price_ngn, 2);

  UPDATE public.crypto_loans
  SET collateral_amount = v_new_collateral,
      collateral_value_ngn = v_new_collateral_value,
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'added_amount', p_add_amount
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Upgraded RPC: Liquidate with optional liquidation fee % and automatic NGN surplus refund
CREATE OR REPLACE FUNCTION public.liquidate_crypto_loan(
  p_loan_id UUID,
  p_admin_id UUID,
  p_reason TEXT,
  p_liquidation_price_ngn NUMERIC,
  p_tx_ref TEXT,
  p_liquidation_fee_percent NUMERIC DEFAULT 0
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_new_locked JSONB;
  v_tx_id UUID;
  v_collateral_value NUMERIC;
  v_remaining_debt NUMERIC;
  v_fee_ngn NUMERIC;
  v_surplus_ngn NUMERIC;
  v_fee_pct NUMERIC;
BEGIN
  v_fee_pct := LEAST(GREATEST(COALESCE(p_liquidation_fee_percent, 0), 0), 25);

  SELECT * INTO v_loan
  FROM public.crypto_loans
  WHERE id = p_loan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  IF v_loan.status <> 'active' THEN
    RAISE EXCEPTION 'Only active loans can be liquidated';
  END IF;

  SELECT * INTO v_wallet
  FROM public.wallets
  WHERE user_id = v_loan.user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User wallet not found';
  END IF;

  v_collateral_value := ROUND(v_loan.collateral_amount * p_liquidation_price_ngn, 2);
  v_remaining_debt := GREATEST(0, ROUND(v_loan.total_repayable_ngn - v_loan.amount_repaid_ngn, 2));
  v_fee_ngn := ROUND(v_collateral_value * (v_fee_pct / 100), 2);
  v_surplus_ngn := GREATEST(0, ROUND(v_collateral_value - v_remaining_debt - v_fee_ngn, 2));

  v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_loan.collateral_symbol, -v_loan.collateral_amount);

  IF v_surplus_ngn > 0 THEN
    UPDATE public.wallets
    SET locked_crypto_balances = v_new_locked,
        naira_balance = naira_balance + v_surplus_ngn,
        updated_at = NOW()
    WHERE id = v_wallet.id;
  ELSE
    UPDATE public.wallets
    SET locked_crypto_balances = v_new_locked,
        updated_at = NOW()
    WHERE id = v_wallet.id;
  END IF;

  INSERT INTO public.transactions (
    reference, user_id, type, category, amount, currency, net_amount, status, direction,
    description, metadata, processed_at, completed_at
  ) VALUES (
    p_tx_ref,
    v_loan.user_id, 'loan_liquidation', 'loan',
    v_collateral_value,
    'NGN',
    v_collateral_value,
    'completed', 'debit',
    'Collateral liquidated for loan ' || v_loan.reference || ' (' || v_loan.collateral_amount || ' ' || UPPER(v_loan.collateral_symbol) || ')',
    jsonb_build_object(
      'loanId', v_loan.id,
      'loanReference', v_loan.reference,
      'reason', p_reason,
      'liquidatedBy', p_admin_id,
      'liquidationFeeNgn', v_fee_ngn,
      'surplusRefundedNgn', v_surplus_ngn
    ),
    NOW(), NOW()
  ) RETURNING id INTO v_tx_id;

  IF v_surplus_ngn > 0 THEN
    INSERT INTO public.transactions (
      reference, user_id, type, category, amount, currency, net_amount, status, direction,
      description, metadata, processed_at, completed_at
    ) VALUES (
      p_tx_ref || '-SURPLUS',
      v_loan.user_id, 'loan_liquidation_surplus', 'loan',
      v_surplus_ngn, 'NGN', v_surplus_ngn, 'completed', 'credit',
      'Liquidation surplus refunded for loan ' || v_loan.reference,
      jsonb_build_object('loanId', v_loan.id, 'loanReference', v_loan.reference, 'feeNgn', v_fee_ngn),
      NOW(), NOW()
    );
  END IF;

  UPDATE public.crypto_loans
  SET status = 'liquidated',
      liquidated_at = NOW(),
      liquidation_price_ngn = p_liquidation_price_ngn,
      liquidation_reason = p_reason,
      liquidation_fee_ngn = v_fee_ngn,
      liquidation_surplus_ngn = v_surplus_ngn,
      reviewed_by = p_admin_id,
      reviewed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'tx_id', v_tx_id,
    'liquidation_fee_ngn', v_fee_ngn,
    'surplus_refunded_ngn', v_surplus_ngn
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.top_up_crypto_loan_collateral(UUID, UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.top_up_crypto_loan_collateral(UUID, UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.liquidate_crypto_loan(UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.liquidate_crypto_loan(UUID, UUID, TEXT, NUMERIC, TEXT, NUMERIC) TO service_role;

COMMIT;
