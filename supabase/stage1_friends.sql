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
