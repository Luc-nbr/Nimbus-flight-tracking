-- Shared cabin announcements: pilots upload sounds from their cabin PA library
-- for everyone, and add other pilots' sounds to their own library.
-- Files live in the public storage bucket "cabin-sounds" at {user_id}/{uuid}.{ext}.
-- Safe to run again: it was first applied by hand in the SQL editor.

create table if not exists public.shared_sounds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  description text check (char_length(description) <= 500),
  -- The cabin PA phase it is meant for ("boarding", "cruise", …), or none.
  phase text check (char_length(phase) <= 40),
  -- Spoken language, like "en" or "nl".
  language text check (char_length(language) <= 12),
  -- Airline ICAO code, when it is an airline's announcement.
  airline text check (char_length(airline) <= 8),
  duration_s real check (duration_s >= 0 and duration_s <= 600),
  size_bytes integer check (size_bytes > 0 and size_bytes <= 10485760),
  storage_path text not null unique,
  downloads integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists shared_sounds_created_idx on public.shared_sounds (created_at desc);
create index if not exists shared_sounds_downloads_idx on public.shared_sounds (downloads desc);
create index if not exists shared_sounds_user_idx on public.shared_sounds (user_id);

alter table public.shared_sounds enable row level security;

drop policy if exists "Shared sounds can be read by everyone" on public.shared_sounds;
create policy "Shared sounds can be read by everyone"
  on public.shared_sounds for select
  using (true);

drop policy if exists "Pilots share their own sounds" on public.shared_sounds;
create policy "Pilots share their own sounds"
  on public.shared_sounds for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and split_part(storage_path, '/', 1) = (select auth.uid())::text
    and downloads = 0
  );

drop policy if exists "Pilots edit their own shared sounds" on public.shared_sounds;
create policy "Pilots edit their own shared sounds"
  on public.shared_sounds for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Pilots delete their own shared sounds" on public.shared_sounds;
create policy "Pilots delete their own shared sounds"
  on public.shared_sounds for delete to authenticated
  using (user_id = (select auth.uid()));

-- Only the description fields can be changed; the counter goes through the function below.
revoke update on public.shared_sounds from authenticated;
grant update (title, description, phase, language, airline) on public.shared_sounds to authenticated;

-- One more download of a shared sound (anyone may count one).
create or replace function public.count_shared_sound_download(sound_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.shared_sounds set downloads = downloads + 1 where id = sound_id;
$$;

revoke all on function public.count_shared_sound_download(uuid) from public;
grant execute on function public.count_shared_sound_download(uuid) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'cabin-sounds',
  'cabin-sounds',
  true,
  10485760,
  array['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/mp4', 'audio/x-m4a', 'audio/flac']
)
on conflict (id) do nothing;

drop policy if exists "Cabin sound files can be read by everyone" on storage.objects;
create policy "Cabin sound files can be read by everyone"
  on storage.objects for select
  using (bucket_id = 'cabin-sounds');

drop policy if exists "Pilots upload cabin sounds into their own folder" on storage.objects;
create policy "Pilots upload cabin sounds into their own folder"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'cabin-sounds' and split_part(name, '/', 1) = (select auth.uid())::text);

drop policy if exists "Pilots delete their own cabin sound files" on storage.objects;
create policy "Pilots delete their own cabin sound files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'cabin-sounds' and split_part(name, '/', 1) = (select auth.uid())::text);

-- Let the API see the new table and function at once.
notify pgrst, 'reload schema';
