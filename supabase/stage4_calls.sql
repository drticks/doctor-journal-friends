-- =====================================================================
-- STAGE 4: audio / video calls (the "ringing" messages between friends)
-- Run AFTER stage1, stage2 and stage3. Safe to run again.
-- The call itself (voice, video, screen) goes directly between the two
-- browsers. This table only carries the short "hello, I'm calling you"
-- notes, and they are deleted after a few minutes.
-- =====================================================================
create table if not exists public.call_signals (
  id         bigint generated always as identity primary key,
  call_id    uuid not null,
  from_user  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  to_user    uuid not null references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('invite','accept','decline','busy','cancel','end','offer','answer','ice','media')),
  payload    jsonb not null default '{}'::jsonb check (pg_column_size(payload) < 20000),
  created_at timestamptz not null default now(),
  constraint signal_not_self check (from_user <> to_user)
);
create index if not exists call_signals_to_idx   on public.call_signals (to_user, created_at desc);
create index if not exists call_signals_time_idx on public.call_signals (created_at);

alter table public.call_signals enable row level security;
revoke all on public.call_signals from anon, authenticated;
grant select on public.call_signals to authenticated;
grant insert (call_id, to_user, kind, payload) on public.call_signals to authenticated;

drop policy if exists "signals read" on public.call_signals;
drop policy if exists "signals send" on public.call_signals;
-- Only the person being called can read a note, and only for a couple of minutes
create policy "signals read" on public.call_signals for select to authenticated
  using (to_user = auth.uid() and created_at > now() - interval '2 minutes');
-- You can only call accepted friends
create policy "signals send" on public.call_signals for insert to authenticated
  with check (from_user = auth.uid() and public.are_friends(auth.uid(), to_user));

create or replace function public.purge_call_signals()
returns void language sql security definer set search_path = public as $$
  delete from public.call_signals where created_at < now() - interval '5 minutes';
$$;
revoke all on function public.purge_call_signals() from public, anon;
grant execute on function public.purge_call_signals() to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'call_signals') then
    alter publication supabase_realtime add table public.call_signals;
  end if;
end $$;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('delete-old-call-signals', '*/5 * * * *',
                        $job$delete from public.call_signals where created_at < now() - interval '5 minutes'$job$);
exception when others then
  raise notice 'pg_cron is not enabled. The app clears old call notes itself. You can enable pg_cron in Dashboard > Database > Extensions and run this script again.';
end $$;
