BEGIN;
ALTER TABLE public.transactions ALTER COLUMN amount TYPE numeric(30,18), ALTER COLUMN net_amount TYPE numeric(30,18);
CREATE TABLE public.verified_mfa_sessions (
 session_id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.verified_mfa_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.verified_mfa_sessions FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.verified_mfa_sessions TO service_role;

CREATE OR REPLACE FUNCTION public.consume_backup_code(p_user_id uuid,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE settings jsonb;
BEGIN
 SELECT two_factor_auth INTO settings FROM public.users WHERE id=p_user_id FOR UPDATE;
 IF NOT coalesce((settings->>'enabled')::boolean,false) OR NOT (coalesce(settings->'backupCodes','[]') ? p_hash) THEN RETURN false; END IF;
 UPDATE public.users SET two_factor_auth=jsonb_set(settings,'{backupCodes}',(settings->'backupCodes')-p_hash) WHERE id=p_user_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.consume_backup_code(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.consume_backup_code(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.execute_wallet_deposit(p_user_id uuid,p_amount numeric,p_ref text,p_provider_name text,p_provider_ref text,p_auth_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.transactions%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.transactions WHERE reference=p_ref FOR UPDATE;
 IF NOT FOUND OR t.user_id<>p_user_id OR t.type<>'deposit' OR t.direction<>'credit' OR t.currency<>'NGN'
 OR t.amount<>p_amount OR p_amount<=0 OR p_amount::text IN ('NaN','Infinity','-Infinity') OR p_provider_name<>'flutterwave' THEN
 RAISE EXCEPTION 'Payment does not match initialized deposit'; END IF;
 IF t.status='completed' THEN RETURN jsonb_build_object('success',true,'already_processed',true,'tx_id',t.id); END IF;
 IF t.status NOT IN ('pending','processing') THEN RAISE EXCEPTION 'Deposit state conflict'; END IF;
 UPDATE public.wallets SET naira_balance=naira_balance+t.amount,updated_at=now() WHERE user_id=t.user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Wallet missing'; END IF;
 UPDATE public.transactions SET status='completed',completed_at=now(),updated_at=now(),
 provider=jsonb_build_object('name',p_provider_name,'reference',p_provider_ref) WHERE id=t.id;
 RETURN jsonb_build_object('success',true,'already_processed',false,'tx_id',t.id);
END $$;
COMMIT;
