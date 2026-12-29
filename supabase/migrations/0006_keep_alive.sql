-- A question anyone may ask, so the free project isn't paused in a quiet week.
--
-- Run once, after 0005; safe to run again. Supabase pauses a free project that
-- sees too few queries for seven days. The app asks this a few times a day
-- (src/app/api/keep-alive), without being signed in - and since 0002 nobody can
-- read a table without that, so it needs a function of its own.
--
-- It reads a real table but only answers true or false, and it is "stable", so
-- the API runs it in a read-only transaction.

begin;

create or replace function public.keep_alive() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.rooms);
$$;

revoke execute on function public.keep_alive() from public, anon, authenticated;
grant execute on function public.keep_alive() to anon;

commit;

notify pgrst, 'reload schema';
