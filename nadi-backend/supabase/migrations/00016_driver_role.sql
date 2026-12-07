-- Migration 00016: Add 'driver' role to public.users
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
  CHECK (role IN ('user', 'driver', 'admin', 'super_admin'));
