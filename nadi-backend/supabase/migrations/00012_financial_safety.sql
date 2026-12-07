BEGIN;

-- Refund the recorded debit, never an amount supplied by a caller.
CREATE OR REPLACE FUNCTION public.refund_wallet_debit(p_tx_id uuid, p_user_id uuid, p_amount numeric, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t public.transactions%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.transactions WHERE id=p_tx_id AND user_id=p_user_id FOR UPDATE;
 IF NOT FOUND OR t.direction <> 'debit' OR t.currency <> 'NGN' OR t.amount <= 0 OR t.amount <> p_amount THEN
   RAISE EXCEPTION 'Invalid refund transaction';
 END IF;
 IF t.status IN ('failed','refunded','cancelled') THEN
   RETURN jsonb_build_object('success',true,'already_refunded',true);
 END IF;
 UPDATE public.wallets SET naira_balance=naira_balance+t.amount, updated_at=now() WHERE user_id=t.user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
 UPDATE public.transactions SET status='refunded',failure_reason=p_reason,updated_at=now(),
 refund_info=jsonb_build_object('amount',t.amount,'at',now()) WHERE id=t.id;
 RETURN jsonb_build_object('success',true,'already_refunded',false,'tx_id',t.id);
END $$;

CREATE OR REPLACE FUNCTION public.refund_crypto_debit(p_tx_id uuid,p_user_id uuid,p_symbol text,p_amount_crypto numeric,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.transactions%ROWTYPE; balances jsonb; qty numeric;
BEGIN
 SELECT * INTO t FROM public.transactions WHERE id=p_tx_id AND user_id=p_user_id FOR UPDATE;
 qty := (t.crypto_details->>'quantity')::numeric;
 IF NOT FOUND OR t.direction <> 'debit' OR qty IS NULL OR qty <= 0 OR qty <> p_amount_crypto
 OR lower(t.crypto_details->>'symbol') IS DISTINCT FROM lower(p_symbol) THEN
   RAISE EXCEPTION 'Invalid crypto refund transaction';
 END IF;
 IF t.status IN ('failed','refunded','cancelled') THEN RETURN; END IF;
 SELECT crypto_balances INTO balances FROM public.wallets WHERE user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(balances) e WHERE e->>'symbol'=lower(p_symbol)) THEN
   balances := coalesce(balances,'[]') || jsonb_build_array(jsonb_build_object('symbol',lower(p_symbol),'balance',0));
 END IF;
 UPDATE public.wallets SET crypto_balances=(
 SELECT jsonb_agg(CASE WHEN e->>'symbol'=lower(p_symbol)
 THEN jsonb_set(e,'{balance}',to_jsonb((e->>'balance')::numeric+qty)) ELSE e END)
 FROM jsonb_array_elements(balances) e),updated_at=now() WHERE user_id=p_user_id;
 UPDATE public.transactions SET status='refunded',failure_reason=p_reason,updated_at=now(),
 refund_info=jsonb_build_object('quantity',qty,'at',now()) WHERE id=t.id;
END $$;

CREATE OR REPLACE FUNCTION public.refund_wallet_withdrawal(p_tx_id uuid,p_user_id uuid,p_amount numeric,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM public.transactions WHERE id=p_tx_id AND type='withdrawal' AND status IN ('pending','processing','failed','refunded') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal is not refundable'; END IF;
 PERFORM public.refund_wallet_debit(p_tx_id,p_user_id,p_amount,p_reason);
END $$;
CREATE OR REPLACE FUNCTION public.refund_crypto_withdrawal(p_tx_id uuid,p_user_id uuid,p_symbol text,p_amount numeric,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM public.transactions WHERE id=p_tx_id AND type='withdrawal' AND status IN ('pending','processing','failed','refunded') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal is not refundable'; END IF;
 PERFORM public.refund_crypto_debit(p_tx_id,p_user_id,p_symbol,p_amount,p_reason);
END $$;

CREATE OR REPLACE FUNCTION public.cancel_fulfillment_order(p_kind text,p_order_id uuid,p_actor_id uuid,p_reason text DEFAULT 'Order cancelled')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o record; actor_role text; t public.transactions%ROWTYPE; tracking jsonb; table_name text; admin boolean;
BEGIN
 IF p_kind NOT IN ('logistics','fuel') THEN RAISE EXCEPTION 'Invalid order kind'; END IF;
 table_name := CASE p_kind WHEN 'fuel' THEN 'fuel_orders' ELSE 'logistics_orders' END;
 SELECT role INTO actor_role FROM public.users WHERE id=p_actor_id AND is_active=true;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor unavailable'; END IF;
 admin := actor_role IN ('admin','super_admin');
 EXECUTE format('SELECT * FROM public.%I WHERE id=$1 FOR UPDATE',table_name) INTO o USING p_order_id;
 IF o.id IS NULL OR (NOT admin AND o.user_id<>p_actor_id) THEN RAISE EXCEPTION 'Order not found'; END IF;
 IF o.status='cancelled' THEN RETURN jsonb_build_object('success',true,'order',to_jsonb(o),'already_cancelled',true); END IF;
 IF (NOT admin AND o.status NOT IN ('pending','order_created','created')) OR
 (admin AND o.status NOT IN ('pending','order_created','created','accepted')) THEN
   RAISE EXCEPTION 'Order cannot be cancelled after dispatch';
 END IF;
 SELECT * INTO t FROM public.transactions WHERE id=o.transaction_id AND user_id=o.user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Payment transaction missing'; END IF;
 IF t.crypto_details->>'quantity' IS NOT NULL AND o.pricing->>'paymentMethod'='crypto' THEN
   PERFORM public.refund_crypto_debit(t.id,t.user_id,t.crypto_details->>'symbol',(t.crypto_details->>'quantity')::numeric,p_reason);
 ELSE
   PERFORM public.refund_wallet_debit(t.id,t.user_id,t.amount,p_reason);
 END IF;
 tracking := coalesce(o.tracking,'{}') || jsonb_build_object('status','cancelled','logs',
   coalesce(o.tracking->'logs','[]') || jsonb_build_array(jsonb_build_object('status','cancelled','message',p_reason,'actorId',p_actor_id,'timestamp',now())));
 EXECUTE format('UPDATE public.%I SET status=''cancelled'',tracking=$2,cancellation=$3,updated_at=now() WHERE id=$1 RETURNING *',table_name)
 INTO o USING p_order_id,tracking,jsonb_build_object('cancelledBy',p_actor_id,'reason',p_reason,'cancelledAt',now());
 RETURN jsonb_build_object('success',true,'order',to_jsonb(o),'refund',jsonb_build_object('success',true,'tx_id',t.id));
END $$;

CREATE OR REPLACE FUNCTION public.process_crypto_deposit(p_provider_user_id text,p_deposit_id text,p_symbol text,p_amount numeric,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid; result jsonb; event_key text := 'quidax_deposit_' || p_deposit_id;
BEGIN
 IF p_amount IS NULL OR p_amount<=0 OR p_amount::text IN ('NaN','Infinity','-Infinity') OR p_symbol NOT IN ('btc','eth','usdt')
 OR nullif(p_deposit_id,'') IS NULL THEN RAISE EXCEPTION 'Invalid deposit'; END IF;
 SELECT id INTO STRICT uid FROM public.users WHERE preferences->>'quidaxUserId'=p_provider_user_id;
 INSERT INTO public.idempotency_keys(event_id,event_type,reference) VALUES(event_key,'crypto_deposit',p_deposit_id)
 ON CONFLICT(event_id) DO NOTHING;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'already_processed',true); END IF;
 PERFORM 1 FROM public.wallets WHERE user_id=uid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
 result := public.execute_crypto_credit(uid,p_symbol,p_amount,0,event_key,'crypto_deposit','crypto','Crypto deposit',
 jsonb_build_object('txHash',p_hash,'provider','quidax'), '{}'::jsonb);
 RETURN result;
END $$;

-- Separate internal vouchers from external gift card credentials.
CREATE TABLE public.nadi_vouchers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_hash text NOT NULL UNIQUE,
 amount numeric(15,2) NOT NULL CHECK(amount>0), recipient_id uuid REFERENCES public.users(id),
 expires_at timestamptz, redeemed_by uuid REFERENCES public.users(id), redeemed_at timestamptz
);
ALTER TABLE public.nadi_vouchers ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.redeem_nadi_voucher(p_code_hash text,p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v public.nadi_vouchers%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO v FROM public.nadi_vouchers WHERE code_hash=p_code_hash FOR UPDATE;
 IF NOT FOUND OR v.redeemed_at IS NOT NULL OR v.expires_at<=now() OR (v.recipient_id IS NOT NULL AND v.recipient_id<>p_user_id) THEN
 RAISE EXCEPTION 'Invalid, expired or already redeemed voucher'; END IF;
 PERFORM 1 FROM public.wallets WHERE user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
 result := public.execute_wallet_credit(p_user_id,v.amount,'VOUCHER-'||v.id,'giftcard_redemption','giftcard','Nadi voucher redemption');
 UPDATE public.nadi_vouchers SET redeemed_by=p_user_id,redeemed_at=now() WHERE id=v.id;
 RETURN result || jsonb_build_object('amount',v.amount);
END $$;

-- No browser role may invoke privileged financial functions directly.
DO $$
DECLARE fn record;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
 WHERE n.nspname='public' AND p.prosecdef
 LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',fn.signature);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',fn.signature);
 EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp',fn.signature);
 END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.nadi_vouchers FROM anon,authenticated;
GRANT ALL ON public.nadi_vouchers TO service_role;
-- A row policy does not hide PIN hashes or TOTP secrets.
REVOKE SELECT ON public.users FROM anon,authenticated;
GRANT SELECT(id,first_name,last_name,email,phone,role,is_active) ON public.users TO authenticated;
COMMIT;
