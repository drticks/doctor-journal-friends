-- =====================================================================
-- STAGE 5b: choose who can open my shared calendar (stop / allow a friend)
-- Run AFTER stage5_calendar.sql. Safe to run again.
-- By default every friend can view. A friend you "stop" can no longer open
-- your calendar. They are not told, they just see "no calendar shared".
-- =====================================================================
create table if not exists public.calendar_blocks (
  owner      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  friend     uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner, friend),
  constraint block_not_self check (owner <> friend)
);
alter table public.calendar_blocks enable row level security;
revoke all on public.calendar_blocks from anon, authenticated;
grant select, delete on public.calendar_blocks to authenticated;
grant insert (owner, friend) on public.calendar_blocks to authenticated;

drop policy if exists "blocks read"   on public.calendar_blocks;
drop policy if exists "blocks insert" on public.calendar_blocks;
drop policy if exists "blocks delete" on public.calendar_blocks;
-- Only the owner can see or change their own list (friends can't see they were stopped)
create policy "blocks read"   on public.calendar_blocks for select to authenticated using (owner = auth.uid());
create policy "blocks insert" on public.calendar_blocks for insert to authenticated with check (owner = auth.uid());
create policy "blocks delete" on public.calendar_blocks for delete to authenticated using (owner = auth.uid());

-- Helper that can look at the list even though the viewer can't
create or replace function public.calendar_allowed(p_owner uuid, p_viewer uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.calendar_blocks b where b.owner = p_owner and b.friend = p_viewer);
$$;
revoke all on function public.calendar_allowed(uuid, uuid) from public, anon;
grant execute on function public.calendar_allowed(uuid, uuid) to authenticated;

drop policy if exists "calendar read" on public.friend_calendars;
create policy "calendar read" on public.friend_calendars for select to authenticated
  using (owner = auth.uid()
         or (public.are_friends(auth.uid(), owner) and public.calendar_allowed(owner, auth.uid())));
