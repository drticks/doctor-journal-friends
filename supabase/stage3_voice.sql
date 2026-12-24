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
