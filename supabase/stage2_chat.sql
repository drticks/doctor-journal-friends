-- =====================================================================
-- STAGE 2: chat (messages vanish 12 hours after sending), online status
-- Run AFTER stage1_friends.sql. Safe to run again.
-- =====================================================================

-- Helper: are these two people accepted friends?
create or replace function public.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.friend_requests r
    where r.status = 'accepted'
      and ((r.from_user = a and r.to_user = b) or (r.from_user = b and r.to_user = a))
  );
$$;
revoke all on function public.are_friends(uuid, uuid) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;

-- ---------- Messages ----------
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  sender     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  receiver   uuid not null references auth.users(id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '12 hours'),
  read_at    timestamptz,
  constraint msg_not_self check (sender <> receiver)
);
create index if not exists messages_receiver_idx on public.messages (receiver, created_at desc);
create index if not exists messages_sender_idx   on public.messages (sender, created_at desc);
create index if not exists messages_expires_idx  on public.messages (expires_at);

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;
-- Users can only fill in WHO and WHAT. Sender, time and the 12-hour expiry are set by the database.
grant insert (receiver, body) on public.messages to authenticated;

drop policy if exists "messages read" on public.messages;
drop policy if exists "messages send" on public.messages;
-- Only the two people in the chat can see a message, and only until it expires
create policy "messages read" on public.messages for select to authenticated
  using ((sender = auth.uid() or receiver = auth.uid()) and expires_at > now());
-- You can only message accepted friends
create policy "messages send" on public.messages for insert to authenticated
  with check (sender = auth.uid() and public.are_friends(auth.uid(), receiver));

-- Mark everything a friend sent you as read
create or replace function public.mark_chat_read(p_friend uuid)
returns void language sql security definer set search_path = public as $$
  update public.messages set read_at = now()
   where receiver = auth.uid() and sender = p_friend and read_at is null and expires_at > now();
$$;

-- Deletes expired messages (the app calls this now and then; the scheduled job below also does)
create or replace function public.purge_expired_messages()
returns void language sql security definer set search_path = public as $$
  delete from public.messages where expires_at <= now();
$$;

revoke all on function public.mark_chat_read(uuid)        from public, anon;
revoke all on function public.purge_expired_messages()    from public, anon;
grant execute on function public.mark_chat_read(uuid)     to authenticated;
grant execute on function public.purge_expired_messages() to authenticated;

-- Removing a friend also wipes the chat between you
create or replace function public.wipe_chat_on_unfriend()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.messages
   where (sender = old.from_user and receiver = old.to_user)
      or (sender = old.to_user   and receiver = old.from_user);
  return old;
end $$;
drop trigger if exists wipe_chat_on_unfriend on public.friend_requests;
create trigger wipe_chat_on_unfriend after delete on public.friend_requests
  for each row execute function public.wipe_chat_on_unfriend();

-- ---------- Online status / last seen ----------
create table if not exists public.user_status (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  last_seen_at timestamptz,
  show_status  boolean not null default true
);
alter table public.user_status enable row level security;
revoke all on public.user_status from anon, authenticated;
grant select, insert, update on public.user_status to authenticated;
drop policy if exists "status read" on public.user_status;
drop policy if exists "status insert own" on public.user_status;
drop policy if exists "status update own" on public.user_status;
-- Yourself, or an accepted friend IF the person has not hidden their status
create policy "status read" on public.user_status for select to authenticated
  using (user_id = auth.uid() or (show_status and public.are_friends(auth.uid(), user_id)));
create policy "status insert own" on public.user_status for insert to authenticated with check (user_id = auth.uid());
create policy "status update own" on public.user_status for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- Live updates ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- ---------- Automatic clean-up every minute (needs the pg_cron extension) ----------
do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('delete-expired-messages', '* * * * *',
                        $job$delete from public.messages where expires_at <= now()$job$);
exception when others then
  raise notice 'pg_cron is not enabled. Expired messages are still hidden right away and the app clears them. To also clear them on a schedule, turn on pg_cron in Dashboard > Database > Extensions and run this script again.';
end $$;
