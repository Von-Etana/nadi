-- Ensure staff assignment, internal notes, and close timestamp columns exist on public.support_tickets
ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS assigned_to TEXT,
  ADD COLUMN IF NOT EXISTS admin_notes TEXT,
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned_to ON public.support_tickets(assigned_to);

-- Reload PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
