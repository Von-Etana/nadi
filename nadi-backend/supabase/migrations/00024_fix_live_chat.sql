-- Migration 00024: Fix Live Chat Support Tickets
-- 1. Allow 'chat' and 'loan' categories on public.support_tickets
-- 2. Add admin/super_admin SELECT RLS policy so Supabase Realtime delivers customer messages to admins
-- 3. Add public.support_tickets to supabase_realtime publication

BEGIN;

-- Drop any existing category check constraint on support_tickets
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT con.conname INTO constraint_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'support_tickets'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%category%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.support_tickets DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE public.support_tickets
  ADD CONSTRAINT support_tickets_category_check
  CHECK (category IN (
    'chat', 'loan', 'account', 'payment', 'transaction',
    'technical', 'security', 'delivery', 'giftcard', 'fuel', 'utilities', 'crypto', 'other'
  ));

-- Allow admins & super_admins to read all support tickets for Realtime subscriptions
DROP POLICY IF EXISTS "Admins can read all support tickets" ON public.support_tickets;
CREATE POLICY "Admins can read all support tickets"
  ON public.support_tickets
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role IN ('admin', 'super_admin')
    )
  );

-- Ensure support_tickets is in the supabase_realtime publication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'support_tickets'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.support_tickets;
  END IF;
END $$;

COMMIT;
