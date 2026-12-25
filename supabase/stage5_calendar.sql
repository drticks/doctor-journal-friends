-- =====================================================================
-- STAGE 5: share my trading calendar with my friends (read-only)
-- Run AFTER stages 1-4. Safe to run again.
-- A friend can only LOOK. Only the owner can change or remove the copy.
-- While sharing is on, the app keeps this copy up to date automatically.
-- Turning sharing off deletes the copy.
-- =====================================================================
create table if not exists public.friend_calendars (
  owner      uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  data       jsonb not null check (pg_column_size(data) < 6000000),
  updated_at timestamptz not null default now()
);
alter table public.friend_calendars enable row level security;
revoke all on public.friend_calendars from anon, authenticated;
grant select on public.friend_calendars to authenticated;
grant insert (owner, data, updated_at) on public.friend_calendars to authenticated;
grant update (owner, data, updated_at) on public.friend_calendars to authenticated;
grant delete                           on public.friend_calendars to authenticated;

drop policy if exists "calendar read"   on public.friend_calendars;
drop policy if exists "calendar insert" on public.friend_calendars;
drop policy if exists "calendar update" on public.friend_calendars;
drop policy if exists "calendar delete" on public.friend_calendars;
-- You see your own copy, and copies of people who are your accepted friends
create policy "calendar read" on public.friend_calendars for select to authenticated
  using (owner = auth.uid() or public.are_friends(auth.uid(), owner));
create policy "calendar insert" on public.friend_calendars for insert to authenticated
  with check (owner = auth.uid());
create policy "calendar update" on public.friend_calendars for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
create policy "calendar delete" on public.friend_calendars for delete to authenticated
  using (owner = auth.uid());
