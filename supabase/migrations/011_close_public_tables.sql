-- 011: close the public tables (security fix, 2026-12-08).
--
-- Until now players / flags / interests / dismissed had "allow_all_*" rules
-- for the public role, so anyone with the site's public key could read every
-- row, add rows, and change anyone's profile or opt-ins. All reads and writes
-- now go through the tornder-api Edge Function (service role, which ignores
-- RLS), and it checks who is asking.
--
-- RUN THIS ONLY AFTER the new site and the tornder-api function are live,
-- or the old site will stop loading profiles in between.

-- 1. Drop every policy on the four tables (whatever its name).
do $$
declare pol record;
begin
  for pol in
    select tablename, policyname from pg_policies
    where schemaname = 'public' and tablename in ('players', 'flags', 'interests', 'dismissed')
  loop
    execute format('drop policy %I on public.%I', pol.policyname, pol.tablename);
  end loop;
end $$;

-- 2. RLS stays on with no rules = no access for anon / authenticated.
alter table public.players   enable row level security;
alter table public.flags     enable row level security;
alter table public.interests enable row level security;
alter table public.dismissed enable row level security;

revoke all on public.players, public.flags, public.interests, public.dismissed from anon, authenticated;
grant select, insert, update, delete on public.players, public.flags, public.interests, public.dismissed to service_role;

-- 3. Old plaintext key column (migration 003). Keys moved to the encrypted
-- player_secrets table long ago, but this column was world-readable.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'players' and column_name = 'api_key') then
    update public.players set api_key = null where api_key is not null;
    alter table public.players drop column api_key;
  end if;
end $$;

-- Check: should return no rows.
-- select tablename, policyname from pg_policies where schemaname = 'public'
--   and tablename in ('players', 'flags', 'interests', 'dismissed');
