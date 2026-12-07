BEGIN;
CREATE TABLE public.giftcard_quotes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.users(id),
 product_id text NOT NULL, product_name text NOT NULL, amount numeric NOT NULL CHECK(amount>0),
 currency text NOT NULL, total numeric(15,2) NOT NULL CHECK(total>0), expires_at timestamptz NOT NULL,
 card_id uuid REFERENCES public.user_giftcards(id), created_at timestamptz DEFAULT now()
);
ALTER TABLE public.giftcard_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.giftcard_quotes FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.giftcard_quotes TO service_role;

CREATE OR REPLACE FUNCTION public.start_giftcard_purchase(p_quote_id uuid,p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q public.giftcard_quotes%ROWTYPE; c public.user_giftcards%ROWTYPE; payment jsonb; ref text;
BEGIN
 SELECT * INTO q FROM public.giftcard_quotes WHERE id=p_quote_id AND user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;
 IF q.card_id IS NOT NULL THEN
   SELECT * INTO c FROM public.user_giftcards WHERE id=q.card_id;
   RETURN jsonb_build_object('success',true,'started',false,'card',to_jsonb(c));
 END IF;
 IF q.expires_at<=now() THEN RAISE EXCEPTION 'Quote expired. Refresh the price.'; END IF;
 ref := 'GFT-BUY-' || q.id;
 payment := public.execute_wallet_debit(p_user_id,q.total,ref,'giftcard_purchase','giftcard','Gift card purchase',
 '{}'::jsonb,jsonb_build_object('productId',q.product_id));
 IF NOT coalesce((payment->>'success')::boolean,false) THEN RAISE EXCEPTION 'Wallet debit failed'; END IF;
 INSERT INTO public.user_giftcards(user_id,transaction_id,type,card_type,card_value,card_currency,rate,payout_amount,payout_currency,status,review)
 VALUES(p_user_id,(payment->>'tx_id')::uuid,'buy',q.product_name,q.amount,q.currency,q.total/q.amount,q.total,'NGN','processing',
 jsonb_build_object('provider','reloadly','reference',ref,'productId',q.product_id)) RETURNING * INTO c;
 UPDATE public.giftcard_quotes SET card_id=c.id WHERE id=q.id;
 RETURN jsonb_build_object('success',true,'started',true,'card',to_jsonb(c));
END $$;

CREATE OR REPLACE FUNCTION public.settle_giftcard_purchase(p_card_id uuid,p_status text,p_provider_id text,p_credentials jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c public.user_giftcards%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO c FROM public.user_giftcards WHERE id=p_card_id AND type='buy' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Purchase missing'; END IF;
 IF c.status IN ('completed','failed') THEN RETURN jsonb_build_object('success',true,'card',to_jsonb(c)); END IF;
 IF p_status='completed' THEN
   IF coalesce(nullif(p_credentials->>'cardNumber',''),nullif(p_credentials->>'pinCode',''),nullif(p_credentials->>'redemptionUrl','')) IS NULL THEN
     RAISE EXCEPTION 'Redemption credentials missing';
   END IF;
   UPDATE public.transactions SET status='completed',completed_at=now(),provider=jsonb_build_object('name','reloadly','reference',p_provider_id)
   WHERE id=c.transaction_id AND status IN ('pending','processing');
   IF NOT FOUND THEN RAISE EXCEPTION 'Payment state conflict'; END IF;
 ELSIF p_status='failed' THEN
   result := public.refund_wallet_debit(c.transaction_id,c.user_id,c.payout_amount,'Provider confirmed gift card rejection');
 ELSE RAISE EXCEPTION 'Invalid settlement'; END IF;
 UPDATE public.user_giftcards SET status=p_status,card_code=p_credentials->>'cardNumber',card_pin=p_credentials->>'pinCode',
 delivered_card=p_credentials,review=coalesce(review,'{}') || jsonb_build_object('providerOrderId',p_provider_id)
 WHERE id=c.id RETURNING * INTO c;
 RETURN jsonb_build_object('success',true,'card',to_jsonb(c),'refund',result);
END $$;

CREATE OR REPLACE FUNCTION public.review_giftcard_sale(p_card_id uuid,p_actor_id uuid,p_approve boolean,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c public.user_giftcards%ROWTYPE; result jsonb;
BEGIN
 PERFORM 1 FROM public.users WHERE id=p_actor_id AND is_active=true AND role IN ('admin','super_admin');
 IF NOT FOUND THEN RAISE EXCEPTION 'Access denied'; END IF;
 SELECT * INTO c FROM public.user_giftcards WHERE id=p_card_id AND type='sell' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found'; END IF;
 IF c.status<>'pending_review' THEN RAISE EXCEPTION 'Sale already reviewed'; END IF;
 IF p_approve THEN
   IF c.payout_amount<=0 THEN RAISE EXCEPTION 'Invalid payout'; END IF;
   PERFORM 1 FROM public.wallets WHERE user_id=c.user_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
   result := public.execute_wallet_credit(c.user_id,c.payout_amount,'GFT-SALE-'||c.id,'giftcard_sale','giftcard','Approved gift card sale');
 END IF;
 UPDATE public.user_giftcards SET status=CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
 transaction_id=CASE WHEN p_approve THEN (result->>'tx_id')::uuid ELSE transaction_id END,
 review=coalesce(review,'{}') || jsonb_build_object('reviewedBy',p_actor_id,'reviewedAt',now(),'note',p_note)
 WHERE id=c.id RETURNING * INTO c;
 RETURN jsonb_build_object('success',true,'sale',to_jsonb(c));
END $$;
DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.prosecdef LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
 END LOOP;
END $$;
COMMIT;
