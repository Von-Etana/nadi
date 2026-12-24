-- Migration 00021: Crypto-Backed Loan System
-- Adds locked_crypto_balances to wallets, crypto_loans & crypto_loan_repayments tables,
-- RLS policies, and SECURITY DEFINER atomic RPCs for collateral locking, approval,
-- rejection/cancellation, partial/full repayment, and liquidation.

BEGIN;

-- 1. Add locked_crypto_balances column to wallets
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS locked_crypto_balances JSONB DEFAULT '[]'::jsonb;

-- 2. Create crypto_loans table
CREATE TABLE IF NOT EXISTS public.crypto_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT UNIQUE NOT NULL,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  collateral_symbol TEXT NOT NULL CHECK (collateral_symbol IN ('btc', 'eth', 'usdt')),
  collateral_amount NUMERIC(24, 10) NOT NULL CHECK (collateral_amount > 0),
  collateral_price_ngn NUMERIC(18, 2) NOT NULL CHECK (collateral_price_ngn > 0),
  collateral_value_ngn NUMERIC(18, 2) NOT NULL CHECK (collateral_value_ngn > 0),
  principal_ngn NUMERIC(15, 2) NOT NULL CHECK (principal_ngn > 0),
  interest_rate_monthly NUMERIC(6, 3) NOT NULL CHECK (interest_rate_monthly >= 0),
  tenure_days INT NOT NULL CHECK (tenure_days > 0),
  interest_ngn NUMERIC(15, 2) NOT NULL CHECK (interest_ngn >= 0),
  total_repayable_ngn NUMERIC(15, 2) NOT NULL CHECK (total_repayable_ngn > 0),
  amount_repaid_ngn NUMERIC(15, 2) NOT NULL DEFAULT 0.00 CHECK (amount_repaid_ngn >= 0),
  initial_ltv_percent NUMERIC(6, 2) NOT NULL CHECK (initial_ltv_percent > 0 AND initial_ltv_percent <= 100),
  approval_mode TEXT NOT NULL CHECK (approval_mode IN ('automatic', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('pending_approval', 'active', 'repaid', 'rejected', 'cancelled', 'liquidated')) DEFAULT 'pending_approval',
  disbursement_tx_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  reviewed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  disbursed_at TIMESTAMPTZ,
  due_date TIMESTAMPTZ,
  repaid_at TIMESTAMPTZ,
  liquidated_at TIMESTAMPTZ,
  liquidation_price_ngn NUMERIC(18, 2),
  liquidation_reason TEXT,
  last_margin_call_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crypto_loans_user_id ON public.crypto_loans(user_id);
CREATE INDEX IF NOT EXISTS idx_crypto_loans_status ON public.crypto_loans(status);
CREATE INDEX IF NOT EXISTS idx_crypto_loans_created_at ON public.crypto_loans(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crypto_loans_due_date ON public.crypto_loans(due_date) WHERE status = 'active';

-- 3. Create crypto_loan_repayments table
CREATE TABLE IF NOT EXISTS public.crypto_loan_repayments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES public.crypto_loans(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  amount_ngn NUMERIC(15, 2) NOT NULL CHECK (amount_ngn > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crypto_loan_repayments_loan_id ON public.crypto_loan_repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_crypto_loan_repayments_user_id ON public.crypto_loan_repayments(user_id);

-- 4. Enable RLS & restrict direct browser access (all mutations go through backend service_role)
ALTER TABLE public.crypto_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_loan_repayments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.crypto_loans FROM anon, authenticated;
GRANT ALL ON public.crypto_loans TO service_role;
REVOKE ALL ON public.crypto_loan_repayments FROM anon, authenticated;
GRANT ALL ON public.crypto_loan_repayments TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'crypto_loans' AND policyname = 'Service role full access on crypto_loans'
  ) THEN
    CREATE POLICY "Service role full access on crypto_loans"
      ON public.crypto_loans FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'crypto_loan_repayments' AND policyname = 'Service role full access on crypto_loan_repayments'
  ) THEN
    CREATE POLICY "Service role full access on crypto_loan_repayments"
      ON public.crypto_loan_repayments FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

-- 5. Internal helper to adjust a JSONB balance array [{ symbol, balance }]
CREATE OR REPLACE FUNCTION public._adjust_jsonb_crypto_balance(
  p_balances JSONB,
  p_symbol TEXT,
  p_delta NUMERIC
) RETURNS JSONB AS $$
DECLARE
  v_symbol TEXT := LOWER(p_symbol);
  v_list JSONB := COALESCE(p_balances, '[]'::jsonb);
  v_current NUMERIC := 0;
  v_new NUMERIC;
BEGIN
  SELECT COALESCE((elem->>'balance')::NUMERIC, 0)
  INTO v_current
  FROM jsonb_array_elements(v_list) elem
  WHERE LOWER(elem->>'symbol') = v_symbol
  LIMIT 1;

  v_new := COALESCE(v_current, 0) + p_delta;
  IF v_new < -0.0000000001 THEN
    RAISE EXCEPTION 'Insufficient % balance', UPPER(v_symbol);
  END IF;
  IF v_new < 0 THEN
    v_new := 0;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_list) elem
    WHERE LOWER(elem->>'symbol') = v_symbol
  ) THEN
    SELECT COALESCE(jsonb_agg(
      CASE WHEN LOWER(elem->>'symbol') = v_symbol
        THEN jsonb_set(elem, '{balance}', to_jsonb(v_new))
        ELSE elem
      END
    ), '[]'::jsonb)
    INTO v_list
    FROM jsonb_array_elements(v_list) elem;
  ELSE
    v_list := v_list || jsonb_build_array(
      jsonb_build_object('symbol', v_symbol, 'balance', v_new)
    );
  END IF;

  RETURN v_list;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 6. RPC: Request Crypto Loan (locks collateral immediately; optionally auto-approves & disburses NGN)
CREATE OR REPLACE FUNCTION public.request_crypto_loan(
  p_user_id UUID,
  p_reference TEXT,
  p_collateral_symbol TEXT,
  p_collateral_amount NUMERIC,
  p_collateral_price_ngn NUMERIC,
  p_principal_ngn NUMERIC,
  p_interest_rate_monthly NUMERIC,
  p_tenure_days INT,
  p_interest_ngn NUMERIC,
  p_total_repayable_ngn NUMERIC,
  p_initial_ltv_percent NUMERIC,
  p_auto_approve BOOLEAN,
  p_tx_ref TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_symbol TEXT := LOWER(p_collateral_symbol);
  v_wallet public.wallets%ROWTYPE;
  v_available NUMERIC := 0;
  v_new_crypto JSONB;
  v_new_locked JSONB;
  v_collateral_value_ngn NUMERIC;
  v_loan public.crypto_loans%ROWTYPE;
  v_tx_id UUID := NULL;
  v_status TEXT;
  v_approval_mode TEXT;
BEGIN
  IF v_symbol NOT IN ('btc', 'eth', 'usdt') THEN
    RAISE EXCEPTION 'Unsupported collateral asset';
  END IF;

  IF p_collateral_amount IS NULL OR p_collateral_amount <= 0
     OR p_collateral_amount = 'NaN'::numeric OR p_collateral_amount = 'Infinity'::numeric
     OR p_collateral_price_ngn IS NULL OR p_collateral_price_ngn <= 0
     OR p_collateral_price_ngn = 'NaN'::numeric OR p_collateral_price_ngn = 'Infinity'::numeric
     OR p_principal_ngn IS NULL OR p_principal_ngn <= 0
     OR p_principal_ngn = 'NaN'::numeric OR p_principal_ngn = 'Infinity'::numeric
     OR p_interest_rate_monthly IS NULL OR p_interest_rate_monthly < 0
     OR p_tenure_days IS NULL OR p_tenure_days <= 0
     OR p_total_repayable_ngn IS NULL OR p_total_repayable_ngn < p_principal_ngn THEN
    RAISE EXCEPTION 'Invalid loan parameters';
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
  WHERE LOWER(elem->>'symbol') = v_symbol
  LIMIT 1;

  IF COALESCE(v_available, 0) < p_collateral_amount THEN
    RAISE EXCEPTION 'Insufficient available % balance for collateral', UPPER(v_symbol);
  END IF;

  -- Move collateral from available crypto_balances to locked_crypto_balances
  v_new_crypto := public._adjust_jsonb_crypto_balance(v_wallet.crypto_balances, v_symbol, -p_collateral_amount);
  v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_symbol, p_collateral_amount);

  v_collateral_value_ngn := ROUND(p_collateral_amount * p_collateral_price_ngn, 2);
  v_approval_mode := CASE WHEN p_auto_approve THEN 'automatic' ELSE 'manual' END;
  v_status := CASE WHEN p_auto_approve THEN 'active' ELSE 'pending_approval' END;

  IF p_auto_approve THEN
    UPDATE public.wallets
    SET crypto_balances = v_new_crypto,
        locked_crypto_balances = v_new_locked,
        naira_balance = naira_balance + p_principal_ngn,
        updated_at = NOW()
    WHERE id = v_wallet.id;

    INSERT INTO public.transactions (
      reference, user_id, type, category, amount, currency, net_amount, status, direction,
      description, metadata, processed_at, completed_at
    ) VALUES (
      COALESCE(p_tx_ref, p_reference || '-DISB'),
      p_user_id, 'loan_disbursement', 'loan', p_principal_ngn, 'NGN', p_principal_ngn, 'completed', 'credit',
      'Crypto loan disbursed (' || p_reference || ') backed by ' || p_collateral_amount || ' ' || UPPER(v_symbol),
      jsonb_build_object('loanReference', p_reference, 'collateralSymbol', v_symbol, 'collateralAmount', p_collateral_amount),
      NOW(), NOW()
    ) RETURNING id INTO v_tx_id;
  ELSE
    UPDATE public.wallets
    SET crypto_balances = v_new_crypto,
        locked_crypto_balances = v_new_locked,
        updated_at = NOW()
    WHERE id = v_wallet.id;
  END IF;

  INSERT INTO public.crypto_loans (
    reference, user_id, collateral_symbol, collateral_amount, collateral_price_ngn,
    collateral_value_ngn, principal_ngn, interest_rate_monthly, tenure_days,
    interest_ngn, total_repayable_ngn, initial_ltv_percent, approval_mode, status,
    disbursement_tx_id, disbursed_at, due_date
  ) VALUES (
    p_reference, p_user_id, v_symbol, p_collateral_amount, p_collateral_price_ngn,
    v_collateral_value_ngn, p_principal_ngn, p_interest_rate_monthly, p_tenure_days,
    p_interest_ngn, p_total_repayable_ngn, p_initial_ltv_percent, v_approval_mode, v_status,
    v_tx_id,
    CASE WHEN p_auto_approve THEN NOW() ELSE NULL END,
    CASE WHEN p_auto_approve THEN NOW() + make_interval(days => p_tenure_days) ELSE NULL END
  ) RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'tx_id', v_tx_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 7. RPC: Admin Approve Pending Crypto Loan (disburses NGN)
CREATE OR REPLACE FUNCTION public.approve_crypto_loan(
  p_loan_id UUID,
  p_admin_id UUID,
  p_note TEXT DEFAULT NULL,
  p_tx_ref TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_tx_id UUID;
BEGIN
  SELECT * INTO v_loan
  FROM public.crypto_loans
  WHERE id = p_loan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  IF v_loan.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Only pending loans can be approved';
  END IF;

  SELECT * INTO v_wallet
  FROM public.wallets
  WHERE user_id = v_loan.user_id
  FOR UPDATE;

  IF NOT FOUND OR NOT COALESCE(v_wallet.is_active, true) THEN
    RAISE EXCEPTION 'User wallet is inactive';
  END IF;

  UPDATE public.wallets
  SET naira_balance = naira_balance + v_loan.principal_ngn,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  INSERT INTO public.transactions (
    reference, user_id, type, category, amount, currency, net_amount, status, direction,
    description, metadata, processed_at, completed_at
  ) VALUES (
    COALESCE(p_tx_ref, v_loan.reference || '-DISB'),
    v_loan.user_id, 'loan_disbursement', 'loan', v_loan.principal_ngn, 'NGN', v_loan.principal_ngn, 'completed', 'credit',
    'Crypto loan approved & disbursed (' || v_loan.reference || ')',
    jsonb_build_object('loanId', v_loan.id, 'loanReference', v_loan.reference, 'approvedBy', p_admin_id),
    NOW(), NOW()
  ) RETURNING id INTO v_tx_id;

  UPDATE public.crypto_loans
  SET status = 'active',
      disbursement_tx_id = v_tx_id,
      reviewed_by = p_admin_id,
      reviewed_at = NOW(),
      review_note = p_note,
      disbursed_at = NOW(),
      due_date = NOW() + make_interval(days => v_loan.tenure_days),
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'tx_id', v_tx_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 8. RPC: Reject (Admin) or Cancel (User) Pending Crypto Loan & Unlock Collateral
CREATE OR REPLACE FUNCTION public.reject_or_cancel_crypto_loan(
  p_loan_id UUID,
  p_actor_id UUID,
  p_target_status TEXT,
  p_reason TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_new_crypto JSONB;
  v_new_locked JSONB;
BEGIN
  IF p_target_status NOT IN ('rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid target status';
  END IF;

  SELECT * INTO v_loan
  FROM public.crypto_loans
  WHERE id = p_loan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loan not found';
  END IF;

  IF p_target_status = 'cancelled' AND v_loan.user_id <> p_actor_id THEN
    RAISE EXCEPTION 'You can only cancel your own loan';
  END IF;

  IF v_loan.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'Only pending loans can be %', p_target_status;
  END IF;

  SELECT * INTO v_wallet
  FROM public.wallets
  WHERE user_id = v_loan.user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User wallet not found';
  END IF;

  v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_loan.collateral_symbol, -v_loan.collateral_amount);
  v_new_crypto := public._adjust_jsonb_crypto_balance(v_wallet.crypto_balances, v_loan.collateral_symbol, v_loan.collateral_amount);

  UPDATE public.wallets
  SET crypto_balances = v_new_crypto,
      locked_crypto_balances = v_new_locked,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  UPDATE public.crypto_loans
  SET status = p_target_status,
      reviewed_by = CASE WHEN p_target_status = 'rejected' THEN p_actor_id ELSE reviewed_by END,
      reviewed_at = CASE WHEN p_target_status = 'rejected' THEN NOW() ELSE reviewed_at END,
      review_note = COALESCE(p_reason, review_note),
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 9. RPC: Repay Crypto Loan (partial or full; unlocks collateral automatically when paid off)
CREATE OR REPLACE FUNCTION public.repay_crypto_loan(
  p_loan_id UUID,
  p_user_id UUID,
  p_amount_ngn NUMERIC,
  p_tx_ref TEXT
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_remaining NUMERIC;
  v_pay_amount NUMERIC;
  v_new_repaid NUMERIC;
  v_tx_id UUID;
  v_unlocked BOOLEAN := false;
  v_new_crypto JSONB;
  v_new_locked JSONB;
BEGIN
  IF p_amount_ngn IS NULL OR p_amount_ngn <= 0
     OR p_amount_ngn = 'NaN'::numeric OR p_amount_ngn = 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Repayment amount must be a positive finite number';
  END IF;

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

  v_remaining := ROUND(v_loan.total_repayable_ngn - v_loan.amount_repaid_ngn, 2);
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

  IF v_new_repaid >= v_loan.total_repayable_ngn THEN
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
    jsonb_build_object('loanId', v_loan.id, 'loanReference', v_loan.reference, 'fullyRepaid', v_unlocked),
    NOW(), NOW()
  ) RETURNING id INTO v_tx_id;

  INSERT INTO public.crypto_loan_repayments (loan_id, user_id, transaction_id, amount_ngn)
  VALUES (v_loan.id, p_user_id, v_tx_id, v_pay_amount);

  UPDATE public.crypto_loans
  SET amount_repaid_ngn = v_new_repaid,
      status = CASE WHEN v_unlocked THEN 'repaid' ELSE 'active' END,
      repaid_at = CASE WHEN v_unlocked THEN NOW() ELSE repaid_at END,
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'paid_amount_ngn', v_pay_amount,
    'collateral_unlocked', v_unlocked,
    'tx_id', v_tx_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 10. RPC: Admin Liquidate Active Crypto Loan (seizes locked collateral)
CREATE OR REPLACE FUNCTION public.liquidate_crypto_loan(
  p_loan_id UUID,
  p_admin_id UUID,
  p_reason TEXT,
  p_liquidation_price_ngn NUMERIC,
  p_tx_ref TEXT
) RETURNS JSONB AS $$
DECLARE
  v_loan public.crypto_loans%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_new_locked JSONB;
  v_tx_id UUID;
BEGIN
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

  v_new_locked := public._adjust_jsonb_crypto_balance(v_wallet.locked_crypto_balances, v_loan.collateral_symbol, -v_loan.collateral_amount);

  UPDATE public.wallets
  SET locked_crypto_balances = v_new_locked,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  INSERT INTO public.transactions (
    reference, user_id, type, category, amount, currency, net_amount, status, direction,
    description, metadata, processed_at, completed_at
  ) VALUES (
    p_tx_ref,
    v_loan.user_id, 'loan_liquidation', 'loan',
    ROUND(v_loan.collateral_amount * p_liquidation_price_ngn, 2),
    'NGN',
    ROUND(v_loan.collateral_amount * p_liquidation_price_ngn, 2),
    'completed', 'debit',
    'Collateral liquidated for loan ' || v_loan.reference || ' (' || v_loan.collateral_amount || ' ' || UPPER(v_loan.collateral_symbol) || ')',
    jsonb_build_object('loanId', v_loan.id, 'loanReference', v_loan.reference, 'reason', p_reason, 'liquidatedBy', p_admin_id),
    NOW(), NOW()
  ) RETURNING id INTO v_tx_id;

  UPDATE public.crypto_loans
  SET status = 'liquidated',
      liquidated_at = NOW(),
      liquidation_price_ngn = p_liquidation_price_ngn,
      liquidation_reason = p_reason,
      reviewed_by = p_admin_id,
      reviewed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_loan.id
  RETURNING * INTO v_loan;

  RETURN jsonb_build_object(
    'success', true,
    'loan', to_jsonb(v_loan),
    'tx_id', v_tx_id
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 11. Lock down EXECUTE permissions
REVOKE ALL ON FUNCTION public._adjust_jsonb_crypto_balance(JSONB, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._adjust_jsonb_crypto_balance(JSONB, TEXT, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.request_crypto_loan(UUID, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_crypto_loan(UUID, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, INT, NUMERIC, NUMERIC, NUMERIC, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.approve_crypto_loan(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_crypto_loan(UUID, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.reject_or_cancel_crypto_loan(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_or_cancel_crypto_loan(UUID, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.repay_crypto_loan(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.repay_crypto_loan(UUID, UUID, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.liquidate_crypto_loan(UUID, UUID, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.liquidate_crypto_loan(UUID, UUID, TEXT, NUMERIC, TEXT) TO service_role;

COMMIT;
