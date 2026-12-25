-- ==========================================================================
-- DOCTOR JOURNAL FRIENDS: ALL SOCIAL FEATURES IN ONE FILE
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run more than once. Needs the base tables (app_state etc.) you already made.
-- Order inside: friends, chat, voice, calls, calendar sharing, calendar access.
-- ==========================================================================

-- >>>>>>>>>> stage1_friends.sql <<<<<<<<<<
-- =====================================================================
-- STAGE 1: usernames, profile pictures, friend requests
-- Run once in Supabase -> SQL Editor. Safe to run again.
-- =====================================================================

-- ---------- Profiles (one per user, username must be unique) ----------
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  username     text not null,
  display_name text not null default '',
  avatar_url   text,
  created_at   timestamptz not null default now(),
  constraint username_format check (username ~ '^[a-z0-9_.]{3,20}$')
);
create unique index if not exists profiles_username_key on public.profiles (username);

-- ---------- Friend requests (accepted row = friendship) ----------
create table if not exists public.friend_requests (
  id             uuid primary key default gen_random_uuid(),
  from_user      uuid not null references auth.users(id) on delete cascade,
  to_user        uuid not null references auth.users(id) on delete cascade,
  status         text not null default 'pending' check (status in ('pending','accepted')),
  seen_by_sender boolean not null default false,
  created_at     timestamptz not null default now(),
  responded_at   timestamptz,
  constraint not_self check (from_user <> to_user)
);
-- Only one request/friendship per pair of people, whichever way round
create unique index if not exists friend_requests_pair_key
  on public.friend_requests (least(from_user, to_user), greatest(from_user, to_user));

-- ---------- Access rules ----------
alter table public.profiles        enable row level security;
alter table public.friend_requests enable row level security;

revoke all on public.profiles, public.friend_requests from anon, authenticated;
grant select, insert on public.profiles to authenticated;
grant update (display_name, avatar_url) on public.profiles to authenticated;
grant select, insert, delete on public.friend_requests to authenticated;

drop policy if exists "profiles read" on public.profiles;
drop policy if exists "profiles insert own" on public.profiles;
drop policy if exists "profiles update own" on public.profiles;
-- You can read your own profile and the profiles of people you share a request/friendship with
create policy "profiles read" on public.profiles for select to authenticated using (
  user_id = auth.uid()
  or exists (select 1 from public.friend_requests r
             where (r.from_user = auth.uid() and r.to_user = profiles.user_id)
                or (r.to_user = auth.uid() and r.from_user = profiles.user_id))
);
create policy "profiles insert own" on public.profiles for insert to authenticated with check (user_id = auth.uid());
create policy "profiles update own" on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "requests read" on public.friend_requests;
drop policy if exists "requests send" on public.friend_requests;
drop policy if exists "requests delete" on public.friend_requests;
create policy "requests read"   on public.friend_requests for select to authenticated
  using (from_user = auth.uid() or to_user = auth.uid());
create policy "requests send"   on public.friend_requests for insert to authenticated
  with check (from_user = auth.uid() and status = 'pending' and seen_by_sender = false);
-- Either person can delete: decline, cancel a sent request, or remove a friend
create policy "requests delete" on public.friend_requests for delete to authenticated
  using (from_user = auth.uid() or to_user = auth.uid());

-- ---------- Functions ----------
-- Find ONE person by exact username (people can't browse everyone)
create or replace function public.find_profile(p_username text)
returns table (user_id uuid, username text, display_name text, avatar_url text)
language sql stable security definer set search_path = public as $$
  select p.user_id, p.username, p.display_name, p.avatar_url
  from public.profiles p
  where p.username = ltrim(lower(trim(p_username)), '@')
  limit 1;
$$;

-- Only the person who RECEIVED a request can accept it
create or replace function public.accept_friend_request(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.friend_requests
     set status = 'accepted', responded_at = now()
   where id = p_id and to_user = auth.uid() and status = 'pending';
  if not found then raise exception 'Request not found'; end if;
end $$;

-- Clears the "X accepted your request" red dot for the sender
create or replace function public.mark_friend_accepts_seen()
returns void language sql security definer set search_path = public as $$
  update public.friend_requests set seen_by_sender = true
   where from_user = auth.uid() and status = 'accepted' and seen_by_sender = false;
$$;

revoke all on function public.find_profile(text)            from public, anon;
revoke all on function public.accept_friend_request(uuid)   from public, anon;
revoke all on function public.mark_friend_accepts_seen()    from public, anon;
grant execute on function public.find_profile(text)            to authenticated;
grant execute on function public.accept_friend_request(uuid)   to authenticated;
grant execute on function public.mark_friend_accepts_seen()    to authenticated;

-- ---------- Live updates (red dot appears without refreshing) ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'friend_requests') then
    alter publication supabase_realtime add table public.friend_requests;
  end if;
end $$;

-- ---------- Profile pictures (small, public to view) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 524288, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 524288,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "avatars insert own" on storage.objects;
drop policy if exists "avatars update own" on storage.objects;
drop policy if exists "avatars select own" on storage.objects;
drop policy if exists "avatars delete own" on storage.objects;
create policy "avatars insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "avatars update own" on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "avatars select own" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "avatars delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- >>>>>>>>>> stage2_chat.sql <<<<<<<<<<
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

-- >>>>>>>>>> stage3_voice.sql <<<<<<<<<<
-- =====================================================================
-- STAGE 3: voice messages (max 60 seconds, vanish after 12 hours like text)
-- Run AFTER stage1_friends.sql and stage2_chat.sql. Safe to run again.
-- =====================================================================

-- Voice messages are normal messages that also point to an audio file
alter table public.messages add column if not exists audio_path text;
alter table public.messages add column if not exists audio_secs int;
alter table public.messages drop constraint if exists msg_audio_ok;
alter table public.messages add constraint msg_audio_ok
  check (audio_path is null or (audio_secs between 1 and 61 and char_length(audio_path) < 200));

grant insert (receiver, body, audio_path, audio_secs) on public.messages to authenticated;

drop policy if exists "messages send" on public.messages;
create policy "messages send" on public.messages for insert to authenticated
  with check (
    sender = auth.uid()
    and public.are_friends(auth.uid(), receiver)
    -- a voice file must live in the sender's own folder
    and (audio_path is null or audio_path like (auth.uid()::text || '/%'))
  );

-- ---------- Clean-up queue: files whose message is gone ----------
create table if not exists public.voice_cleanup (
  path      text primary key,
  queued_at timestamptz not null default now()
);
alter table public.voice_cleanup enable row level security;
revoke all on public.voice_cleanup from anon, authenticated;   -- only the functions below can touch it

create or replace function public.queue_voice_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.audio_path is not null then
    insert into public.voice_cleanup(path) values (old.audio_path) on conflict do nothing;
  end if;
  return old;
end $$;
drop trigger if exists queue_voice_cleanup on public.messages;
create trigger queue_voice_cleanup after delete on public.messages
  for each row execute function public.queue_voice_cleanup();

create or replace function public.voice_cleanup_list()
returns setof text language sql security definer set search_path = public as $$
  select path from public.voice_cleanup order by queued_at limit 50;
$$;
-- Only forgets a path once the file is really gone from storage
create or replace function public.voice_cleanup_done(p_paths text[])
returns void language sql security definer set search_path = public, storage as $$
  delete from public.voice_cleanup c
   where c.path = any(p_paths)
     and not exists (select 1 from storage.objects o where o.bucket_id = 'voice-notes' and o.name = c.path);
$$;
create or replace function public.is_queued_voice(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.voice_cleanup where path = p_name);
$$;
revoke all on function public.voice_cleanup_list()        from public, anon;
revoke all on function public.voice_cleanup_done(text[])  from public, anon;
revoke all on function public.is_queued_voice(text)       from public, anon;
grant execute on function public.voice_cleanup_list()        to authenticated;
grant execute on function public.voice_cleanup_done(text[])  to authenticated;
grant execute on function public.is_queued_voice(text)       to authenticated;

-- ---------- Private storage bucket for the audio files ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice-notes', 'voice-notes', false, 3145728,
        array['audio/webm','audio/mp4','audio/ogg','audio/mpeg','audio/aac','audio/x-m4a'])
on conflict (id) do update set public = false, file_size_limit = 3145728,
  allowed_mime_types = array['audio/webm','audio/mp4','audio/ogg','audio/mpeg','audio/aac','audio/x-m4a'];

drop policy if exists "voice upload own folder" on storage.objects;
drop policy if exists "voice listen" on storage.objects;
drop policy if exists "voice delete" on storage.objects;

-- Upload only into your own folder, and only if you have at least one friend
create policy "voice upload own folder" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = auth.uid()::text
    and exists (select 1 from public.friend_requests r
                where r.status = 'accepted' and (r.from_user = auth.uid() or r.to_user = auth.uid()))
  );
-- Listen only if there is a live (not expired) message for that file that you are part of
create policy "voice listen" on storage.objects for select to authenticated
  using (
    bucket_id = 'voice-notes'
    and exists (select 1 from public.messages m where m.audio_path = name and m.expires_at > now())
  );
-- Delete: files queued for clean-up, or your own files that no live message uses (failed sends)
create policy "voice delete" on storage.objects for delete to authenticated
  using (
    bucket_id = 'voice-notes'
    and (
      public.is_queued_voice(name)
      or ((storage.foldername(name))[1] = auth.uid()::text
          and not exists (select 1 from public.messages m where m.audio_path = name))
    )
  );

-- >>>>>>>>>> stage4_calls.sql <<<<<<<<<<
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

-- >>>>>>>>>> stage5_calendar.sql <<<<<<<<<<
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

-- >>>>>>>>>> stage5b_calendar_access.sql <<<<<<<<<<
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
