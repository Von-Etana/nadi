-- Migration 00023: Crypto Loans Phase 3
-- Tracks late penalties collected on repayment and upgrades repay_crypto_loan RPC.

BEGIN;

ALTER TABLE public.crypto_loans
  ADD COLUMN IF NOT EXISTS late_penalty_paid_ngn NUMERIC(15, 2) NOT NULL DEFAULT 0.00;

CREATE OR REPLACE FUNCTION public.repay_crypto_loan(
  p_loan_id UUID,
  p_user_id UUID,
  p_amount_ngn NUMERIC,
  p_tx_ref TEXT,
  p_late_penalty_ngn NUMERIC DEFAULT 0
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_penalty NUMERIC;
  v_total_due NUMERIC;
  v_remaining NUMERIC;
  v_pay_amount NUMERIC;
  v_new_repaid NUMERIC;
  v_new_penalty_paid NUMERIC;
  v_penalty_portion NUMERIC;
  v_tx_id UUID;
  v_unlocked BOOLEAN := false;
  v_new_crypto JSONB;
  v_new_locked JSONB;
BEGIN
  IF p_amount_ngn IS NULL OR p_amount_ngn <= 0
     OR p_amount_ngn = 'NaN'::numeric OR p_amount_ngn = 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Repayment amount must be a positive finite number';
  END IF;

  v_penalty := GREATEST(0, ROUND(COALESCE(p_late_penalty_ngn, 0), 2));

  SELECT * INTO v_loan
  FROM public.crypto_loans
  WHERE id = p_loan_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  IF v_loan.status <> 'active' THEN
    RAISE EXCEPTION 'Only active loans can be repaid';
  END IF;

  v_total_due := ROUND(v_loan.total_repayable_ngn + GREATEST(v_loan.late_penalty_paid_ngn, v_penalty), 2);
  v_remaining := ROUND(v_total_due - v_loan.amount_repaid_ngn, 2);

  IF v_remaining <= 0 THEN
    RAISE EXCEPTION 'Loan is already fully repaid';
  END IF;

  v_pay_amount := LEAST(ROUND(p_amount_ngn, 2), v_remaining);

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

  IF v_wallet.naira_balance < v_pay_amount THEN
    RAISE EXCEPTION 'Insufficient Naira balance';
  END IF;

  v_new_repaid := ROUND(v_loan.amount_repaid_ngn + v_pay_amount, 2);
  v_penalty_portion := GREATEST(0, ROUND(LEAST(v_penalty, GREATEST(0, v_new_repaid - v_loan.total_repayable_ngn)), 2));
  v_new_penalty_paid := GREATEST(v_loan.late_penalty_paid_ngn, v_penalty_portion);

  IF v_new_repaid >= v_total_due THEN
    v_unlocked := true;
    v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_loan.collateral_symbol, -v_loan.collateral_amount);
    v_new_crypto := public._adjust_jsonb_crypto_balance(v_wallet.crypto_balances, v_loan.collateral_symbol, v_loan.collateral_amount);

    UPDATE public.wallets
    SET naira_balance = naira_balance - v_pay_amount,
        crypto_balances = v_new_crypto,
        locked_crypto_balances = v_new_locked,
        updated_at = NOW()
    WHERE id = v_wallet.id;
  ELSE
    UPDATE public.wallets
    SET naira_balance = naira_balance - v_pay_amount,
        updated_at = NOW()
    WHERE id = v_wallet.id;
  END IF;

  INSERT INTO public.transactions (
    reference, user_id, type, category, amount, currency, net_amount, status, direction,
    description, metadata, processed_at, completed_at
  ) VALUES (
    p_tx_ref,
    p_user_id, 'loan_repayment', 'loan', v_pay_amount, 'NGN', v_pay_amount, 'completed', 'debit',
    CASE WHEN v_unlocked
      THEN 'Final repayment for loan ' || v_loan.reference || ' (collateral unlocked)'
      ELSE 'Partial repayment for loan ' || v_loan.reference
    END,
    jsonb_build_object(
      'loanId', v_loan.id,
      'loanReference', v_loan.reference,
      'fullyRepaid', v_unlocked,
      'latePenaltyNgn', v_penalty_portion
    ),
    NOW(), NOW()
  ) RETURNING id INTO v_tx_id;

  INSERT INTO public.crypto_loan_repayments (loan_id, user_id, transaction_id, amount_ngn)
  VALUES (v_loan.id, p_user_id, v_tx_id, v_pay_amount);

  UPDATE public.crypto_loans
  SET amount_repaid_ngn = v_new_repaid,
      late_penalty_paid_ngn = v_new_penalty_paid,
      status = CASE WHEN v_unlocked THEN 'repaid' ELSE 'active' END,
      repaid_at = CASE WHEN v_unlocked THEN NOW() ELSE repaid_at END,
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'paid_amount_ngn', v_pay_amount,
    'late_penalty_ngn', v_penalty_portion,
    'collateral_unlocked', v_unlocked,
    'tx_id', v_tx_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.repay_crypto_loan(UUID, UUID, NUMERIC, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.repay_crypto_loan(UUID, UUID, NUMERIC, TEXT, NUMERIC) TO service_role;

COMMIT;
