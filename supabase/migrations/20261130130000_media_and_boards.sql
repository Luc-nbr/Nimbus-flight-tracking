-- Screenshots per flight, and the shared cache for real-world airport boards.

-- ---------------------------------------------------------------------------
-- Flight screenshots
-- Files live in the private storage bucket "flight-media" at
-- {user_id}/{flight_id}/{uuid}.webp. They are only readable when the flight
-- itself is visible to the reader (the same rule as the flight's track).
-- ---------------------------------------------------------------------------

create table public.flight_media (
  id uuid primary key default gen_random_uuid(),
  flight_id uuid not null references public.flights (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  storage_path text not null unique,
  caption text check (char_length(caption) <= 280),
  taken_at timestamptz,
  latitude double precision,
  longitude double precision,
  altitude_ft integer,
  width integer,
  height integer,
  created_at timestamptz not null default now()
);

create index flight_media_flight_idx on public.flight_media (flight_id, taken_at);

alter table public.flight_media enable row level security;

create policy "Media of visible flights can be read"
  on public.flight_media for select
  using (public.flight_is_visible(flight_id));

create policy "Pilots add media to their own flights"
  on public.flight_media for insert to authenticated
  with check (user_id = (select auth.uid()) and public.owns_flight(flight_id));

create policy "Pilots edit their own media"
  on public.flight_media for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Pilots delete their own media"
  on public.flight_media for delete to authenticated
  using (user_id = (select auth.uid()));

revoke update on public.flight_media from authenticated;
grant update (caption) on public.flight_media to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('flight-media', 'flight-media', false, 10485760, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

-- Folder layout: {user_id}/{flight_id}/file
create or replace function public.media_flight_id(object_name text)
returns uuid
language plpgsql immutable
set search_path = ''
as $$
declare
  part text := split_part(object_name, '/', 2);
begin
  return part::uuid;
exception when others then
  return null;
end;
$$;

create policy "Flight media files of visible flights can be read"
  on storage.objects for select
  using (bucket_id = 'flight-media' and public.flight_is_visible(public.media_flight_id(name)));

create policy "Pilots upload media for their own flights"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'flight-media'
    and split_part(name, '/', 1) = (select auth.uid())::text
    and public.owns_flight(public.media_flight_id(name))
  );

create policy "Pilots delete their own media files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'flight-media' and split_part(name, '/', 1) = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Airport boards (departures / arrivals from AeroDataBox and OpenSky)
-- Filled only by the airport-board edge function with the service role, so
-- every pilot shares the same upstream calls. Clients never touch it directly.
-- ---------------------------------------------------------------------------

create table public.airport_board_cache (
  icao text not null,
  source text not null check (source in ('aerodatabox', 'opensky')),
  window_start timestamptz not null,
  fetched_at timestamptz not null default now(),
  payload jsonb not null,
  primary key (icao, source, window_start)
);

alter table public.airport_board_cache enable row level security;
-- No policies: only the service role (edge function) reads and writes.

create index airport_board_cache_fetched_idx on public.airport_board_cache (fetched_at);

-- Keep the cache small.
select cron.schedule('nimbus-prune-airport-boards', '17 * * * *',
                     $$delete from public.airport_board_cache where fetched_at < now() - interval '2 days'$$);
