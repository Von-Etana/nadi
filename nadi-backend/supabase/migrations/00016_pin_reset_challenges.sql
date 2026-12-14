BEGIN;
UPDATE public.users SET preferences=jsonb_set(preferences,'{security}',
  coalesce(preferences->'security','{}'::jsonb)-'pinResetOtp'-'pinResetExpiry')
WHERE preferences->'security' ? 'pinResetOtp' OR preferences->'security' ? 'pinResetExpiry';
CREATE TABLE public.pin_reset_challenges (
 user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
 code_hash text NOT NULL,
 expires_at timestamptz NOT NULL,
 requested_at timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0
);
ALTER TABLE public.pin_reset_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pin_reset_challenges FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.pin_reset_challenges TO service_role;

CREATE FUNCTION public.request_pin_reset(p_user_id uuid,p_code_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE existing public.pin_reset_challenges%ROWTYPE;
BEGIN
 SELECT * INTO existing FROM public.pin_reset_challenges WHERE user_id=p_user_id FOR UPDATE;
 IF FOUND AND existing.requested_at > now()-interval '2 minutes' THEN RETURN false; END IF;
 INSERT INTO public.pin_reset_challenges(user_id,code_hash,expires_at,requested_at,attempts)
 VALUES(p_user_id,p_code_hash,now()+interval '10 minutes',now(),0)
 ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,
 requested_at=excluded.requested_at,attempts=0;
 RETURN true;
END $$;

CREATE FUNCTION public.confirm_pin_reset(p_user_id uuid,p_code_hash text,p_pin_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE challenge public.pin_reset_challenges%ROWTYPE;
BEGIN
 SELECT * INTO challenge FROM public.pin_reset_challenges WHERE user_id=p_user_id FOR UPDATE;
 IF NOT FOUND OR challenge.expires_at<=now() OR challenge.attempts>=5 THEN RETURN false; END IF;
 IF challenge.code_hash<>p_code_hash THEN
   UPDATE public.pin_reset_challenges SET attempts=attempts+1 WHERE user_id=p_user_id;
   RETURN false;
 END IF;
 UPDATE public.users SET transaction_pin=p_pin_hash,updated_at=now() WHERE id=p_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'User missing'; END IF;
 DELETE FROM public.pin_reset_challenges WHERE user_id=p_user_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.request_pin_reset(uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.confirm_pin_reset(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_pin_reset(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_pin_reset(uuid,text,text) TO service_role;
COMMIT;
