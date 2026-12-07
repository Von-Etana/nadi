BEGIN;
CREATE OR REPLACE FUNCTION public.admin_report_overview(p_since timestamptz,p_until timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE tx jsonb; users_report jsonb; grain text; series jsonb; users_series jsonb; dimension text; counts jsonb;
BEGIN
 IF p_since IS NULL OR p_until IS NULL OR p_until<=p_since THEN RAISE EXCEPTION 'Invalid report dates'; END IF;
 SELECT jsonb_build_object('summary',jsonb_build_object(
 'total',count(*),'completed',count(*) FILTER(WHERE status='completed'),
 'failed',count(*) FILTER(WHERE status='failed'),'pending',count(*) FILTER(WHERE status IN ('pending','processing')),
 'volume',coalesce(sum(amount) FILTER(WHERE currency='NGN'),0),
 'completedVolume',coalesce(sum(amount) FILTER(WHERE currency='NGN' AND status='completed'),0),
 'refundedVolume',coalesce(sum(amount) FILTER(WHERE currency='NGN' AND status='refunded'),0),
 'revenue',coalesce(sum(CASE WHEN type='fee' THEN amount ELSE coalesce((fees->>'platform')::numeric,0) END) FILTER(WHERE currency='NGN' AND status='completed'),0),
 'averageAmount',coalesce(avg(amount) FILTER(WHERE currency='NGN'),0),'currency','NGN'))
 INTO tx FROM public.transactions WHERE created_at>=p_since AND created_at<p_until;
 SELECT jsonb_build_object('summary',jsonb_build_object('newUsers',count(*),'active',count(*) FILTER(WHERE is_active),
 'verified',count(*) FILTER(WHERE kyc_status='verified'),'admins',count(*) FILTER(WHERE role IN ('admin','super_admin'))))
 INTO users_report FROM public.users WHERE created_at>=p_since AND created_at<p_until;
 FOREACH grain IN ARRAY ARRAY['day','week','month'] LOOP
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY label),'[]') INTO series FROM (
 SELECT to_char(date_trunc(grain,created_at AT TIME ZONE 'Africa/Lagos'),'YYYY-MM-DD') label,
 count(*) count,coalesce(sum(amount) FILTER(WHERE currency='NGN'),0) volume,
 count(*) FILTER(WHERE status='completed') completed,count(*) FILTER(WHERE status='failed') failed,
 coalesce(sum(CASE WHEN type='fee' THEN amount ELSE coalesce((fees->>'platform')::numeric,0) END)
 FILTER(WHERE currency='NGN' AND status='completed'),0) revenue,
 coalesce(sum(amount) FILTER(WHERE currency='NGN' AND status='refunded'),0) refunds
 FROM public.transactions WHERE created_at>=p_since AND created_at<p_until GROUP BY 1) b;
 SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY label),'[]') INTO users_series FROM (
 SELECT to_char(date_trunc(grain,created_at AT TIME ZONE 'Africa/Lagos'),'YYYY-MM-DD') label,count(*) registrations,
 count(*) FILTER(WHERE is_active) active,count(*) FILTER(WHERE kyc_status='verified') verified
 FROM public.users WHERE created_at>=p_since AND created_at<p_until GROUP BY 1) b;
 tx := tx || jsonb_build_object(CASE grain WHEN 'day' THEN 'daily' WHEN 'week' THEN 'weekly' ELSE 'monthly' END,series);
 users_report := users_report || jsonb_build_object(CASE grain WHEN 'day' THEN 'daily' WHEN 'week' THEN 'weekly' ELSE 'monthly' END,users_series);
 END LOOP;
 FOREACH dimension IN ARRAY ARRAY['status','category','type'] LOOP
 SELECT coalesce(jsonb_object_agg(key,n),'{}') INTO counts FROM (
 SELECT coalesce(to_jsonb(t)->>dimension,'unknown') key,count(*) n FROM public.transactions t
 WHERE created_at>=p_since AND created_at<p_until GROUP BY 1) b;
 tx:=tx || jsonb_build_object('by'||initcap(dimension),counts);
 END LOOP;
 FOREACH dimension IN ARRAY ARRAY['kyc_status','role','account_type'] LOOP
 SELECT coalesce(jsonb_object_agg(key,n),'{}') INTO counts FROM (
 SELECT coalesce(to_jsonb(u)->>dimension,'unknown') key,count(*) n FROM public.users u
 WHERE created_at>=p_since AND created_at<p_until GROUP BY 1) b;
 users_report:=users_report || jsonb_build_object(CASE dimension WHEN 'kyc_status' THEN 'byKyc' WHEN 'role' THEN 'byRole' ELSE 'byAccountType' END,counts);
 END LOOP;
 RETURN jsonb_build_object('transactions',tx,'users',users_report,'range',jsonb_build_object('since',p_since,'until',p_until,'generatedAt',now(),'timezone','Africa/Lagos'));
END $$;
REVOKE ALL ON FUNCTION public.admin_report_overview(timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_report_overview(timestamptz,timestamptz) TO service_role;
COMMIT;
