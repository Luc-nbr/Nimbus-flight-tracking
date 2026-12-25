-- Shared cabin PA profiles: complete sets of announcements for an airline and
-- its aircraft. The files live in the public bucket "cabin-sounds" (see
-- 20261219120000_shared_cabin_sounds.sql) at {user_id}/{profile uuid}/{n}.{ext}.
-- Safe to run again.

create table if not exists public.shared_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text check (char_length(description) <= 500),
  -- Airline ICAO code ("TRA") and name ("Transavia").
  airline text check (char_length(airline) <= 8),
  airline_name text check (char_length(airline_name) <= 60),
  -- Aircraft families or ICAO types; empty for every aircraft.
  aircraft text[] not null default '{}' check (cardinality(aircraft) <= 40),
  language text check (char_length(language) <= 12),
  sounds integer not null check (sounds between 1 and 200),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 104857600),
  -- Where the files are: {user_id}/{profile uuid}.
  folder text not null unique check (folder ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'),
  -- Which sound plays when, and the PA sound.
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 200000),
  downloads integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists shared_profiles_created_idx on public.shared_profiles (created_at desc);
create index if not exists shared_profiles_downloads_idx on public.shared_profiles (downloads desc);
create index if not exists shared_profiles_user_idx on public.shared_profiles (user_id);

alter table public.shared_profiles enable row level security;

drop policy if exists "Shared profiles can be read by everyone" on public.shared_profiles;
create policy "Shared profiles can be read by everyone"
  on public.shared_profiles for select
  using (true);

drop policy if exists "Pilots share their own profiles" on public.shared_profiles;
create policy "Pilots share their own profiles"
  on public.shared_profiles for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and split_part(folder, '/', 1) = (select auth.uid())::text
    and downloads = 0
  );

drop policy if exists "Pilots delete their own shared profiles" on public.shared_profiles;
create policy "Pilots delete their own shared profiles"
  on public.shared_profiles for delete to authenticated
  using (user_id = (select auth.uid()));

grant select on public.shared_profiles to anon, authenticated;
grant insert, delete on public.shared_profiles to authenticated;
-- A shared profile is not changed afterwards; the counter goes through the function below.
revoke update on public.shared_profiles from anon, authenticated;

-- One more download of a shared profile (anyone may count one).
create or replace function public.count_shared_profile_download(profile_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.shared_profiles set downloads = downloads + 1 where id = profile_id;
$$;

revoke all on function public.count_shared_profile_download(uuid) from public;
grant execute on function public.count_shared_profile_download(uuid) to anon, authenticated;

-- Let the API see the new table and function at once.
notify pgrst, 'reload schema';
