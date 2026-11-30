-- Nimbus: core schema for pilots, flights and live tracking.
-- Every table has row level security; the desktop tracker writes with the
-- signed-in pilot's own session, never with a service key.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Great-circle distance in nautical miles.
create or replace function public.distance_nm(lat1 double precision, lon1 double precision,
                                              lat2 double precision, lon2 double precision)
returns double precision
language sql immutable parallel safe
set search_path = ''
as $$
  select 3440.065 * 2 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)
  ));
$$;

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique
    check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text check (char_length(display_name) <= 60),
  bio text check (char_length(bio) <= 500),
  avatar_url text,
  home_airport text check (home_airport ~ '^[A-Z0-9]{3,7}$'),
  simbrief_username text check (char_length(simbrief_username) <= 64),
  is_public boolean not null default true,
  created_at timestamptz not null default now()
);

comment on table public.profiles is 'One row per pilot account; created automatically on sign-up.';

-- Create a profile when somebody signs up. The username comes from the sign-up
-- metadata; if it is missing or taken, a unique fallback is generated.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  wanted text := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  candidate text;
begin
  wanted := regexp_replace(wanted, '[^a-z0-9_]', '', 'g');
  if char_length(wanted) between 3 and 24
     and not exists (select 1 from public.profiles where username = wanted) then
    candidate := wanted;
  else
    candidate := 'pilot_' || substr(replace(new.id::text, '-', ''), 1, 10);
  end if;

  insert into public.profiles (id, username, display_name)
  values (new.id, candidate, nullif(new.raw_user_meta_data ->> 'display_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Lets the sign-up form check a name, including names of private profiles.
create or replace function public.username_available(name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not exists (select 1 from public.profiles where username = lower(name));
$$;

grant execute on function public.username_available(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Airports (reference data, seeded from OurAirports - public domain)
-- ---------------------------------------------------------------------------

create table public.airports (
  ident text primary key,
  type text not null,
  name text not null,
  latitude double precision not null,
  longitude double precision not null,
  elevation_ft integer,
  iso_country text,
  municipality text,
  iata_code text
);

create index airports_lat_lon_idx on public.airports (latitude, longitude);

-- Nearest airport to a position, within max_nm. Big airports cover a large
-- area (a remote stand can be 1.5 nm from the reference point), so smaller
-- fields get a distance penalty: they win only when you are clearly at them.
create or replace function public.nearest_airport(lat double precision, lon double precision,
                                                  max_nm double precision default 5)
returns table (ident text, name text, type text, distance_nm double precision)
language sql stable
set search_path = ''
as $$
  select a.ident, a.name, a.type,
         public.distance_nm(lat, lon, a.latitude, a.longitude) as distance_nm
  from public.airports a
  where a.latitude between lat - max_nm / 60.0 and lat + max_nm / 60.0
    and a.longitude between lon - max_nm / (60.0 * greatest(cos(radians(lat)), 0.01))
                        and lon + max_nm / (60.0 * greatest(cos(radians(lat)), 0.01))
    and public.distance_nm(lat, lon, a.latitude, a.longitude) <= max_nm
  order by public.distance_nm(lat, lon, a.latitude, a.longitude)
           + case a.type
               when 'large_airport' then 0
               when 'medium_airport' then 0.5
               when 'small_airport' then 1.2
               else 2.0
             end
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Flights
-- ---------------------------------------------------------------------------

create type public.flight_status as enum ('active', 'completed', 'aborted');

create type public.flight_phase as enum (
  'preflight', 'taxi_out', 'takeoff', 'climb', 'cruise', 'descent',
  'approach', 'landing', 'taxi_in', 'arrived'
);

create table public.flights (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  status public.flight_status not null default 'active',
  is_public boolean not null default true,

  sim text not null check (sim in ('msfs', 'xplane', 'replay', 'other')),
  aircraft_title text check (char_length(aircraft_title) <= 128),
  aircraft_icao text check (char_length(aircraft_icao) <= 8),
  callsign text check (char_length(callsign) <= 16),
  flight_number text check (char_length(flight_number) <= 16),
  registration text check (char_length(registration) <= 16),

  departure_icao text,
  arrival_icao text,
  planned_departure_icao text,
  planned_arrival_icao text,
  planned_route text,
  planned_distance_nm double precision,
  -- [[lon, lat], ...] of the filed route, from SimBrief
  planned_path jsonb,
  -- Scheduled block times from the flight plan, for early/late.
  scheduled_out_at timestamptz,
  scheduled_in_at timestamptz,

  started_at timestamptz not null default now(),
  block_off_at timestamptz,
  takeoff_at timestamptz,
  landing_at timestamptz,
  block_on_at timestamptz,
  ended_at timestamptz,

  distance_nm double precision not null default 0,
  max_altitude_ft integer not null default 0,
  fuel_used_kg double precision,

  landing_rate_fpm integer,
  landing_g double precision,
  landing_pitch_deg double precision,
  landing_bank_deg double precision,
  landing_speed_kt double precision,
  bounces integer not null default 0,

  -- Latest known state, for the live map.
  phase public.flight_phase not null default 'preflight',
  latitude double precision,
  longitude double precision,
  altitude_ft integer,
  heading_deg double precision,
  ground_speed_kt double precision,
  vertical_speed_fpm integer,
  last_update_at timestamptz not null default now(),

  notes text check (char_length(notes) <= 2000),
  created_at timestamptz not null default now()
);

-- The live map decides what is "live" by server time, so a wrong PC clock
-- (or a replayed flight) can never hide or ghost an aircraft.
create or replace function public.touch_flight()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.last_update_at := now();
  return new;
end;
$$;

create trigger flights_touch
  before insert or update on public.flights
  for each row execute function public.touch_flight();

create index flights_user_started_idx on public.flights (user_id, started_at desc);
create index flights_active_idx on public.flights (last_update_at desc) where status = 'active';
create index flights_public_started_idx on public.flights (started_at desc) where is_public;

create table public.flight_positions (
  id bigint generated always as identity primary key,
  flight_id uuid not null references public.flights (id) on delete cascade,
  recorded_at timestamptz not null,
  latitude double precision not null,
  longitude double precision not null,
  altitude_ft integer not null,
  altitude_agl_ft integer,
  ground_speed_kt double precision,
  indicated_airspeed_kt double precision,
  vertical_speed_fpm integer,
  heading_deg double precision,
  on_ground boolean not null default false,
  phase public.flight_phase
);

create index flight_positions_flight_time_idx on public.flight_positions (flight_id, recorded_at);

create table public.flight_events (
  id bigint generated always as identity primary key,
  flight_id uuid not null references public.flights (id) on delete cascade,
  occurred_at timestamptz not null,
  type text not null check (type in (
    'flight_started', 'block_off', 'takeoff', 'touchdown', 'bounce', 'go_around',
    'phase', 'block_on', 'flight_completed', 'flight_aborted'
  )),
  data jsonb not null default '{}'::jsonb,
  latitude double precision,
  longitude double precision
);

create index flight_events_flight_idx on public.flight_events (flight_id, occurred_at);

-- ---------------------------------------------------------------------------
-- Social
-- ---------------------------------------------------------------------------

create table public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);

create index follows_followee_idx on public.follows (followee_id);

-- ---------------------------------------------------------------------------
-- Visibility helpers (security definer so policies do not recurse)
-- ---------------------------------------------------------------------------

create or replace function public.profile_is_visible(profile_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = profile_id and (p.is_public or p.id = (select auth.uid()))
  );
$$;

create or replace function public.flight_is_visible(f_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.flights f
    join public.profiles p on p.id = f.user_id
    where f.id = f_id
      and (f.user_id = (select auth.uid()) or (f.is_public and p.is_public))
  );
$$;

create or replace function public.owns_flight(f_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.flights f where f.id = f_id and f.user_id = (select auth.uid())
  );
$$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.airports enable row level security;
alter table public.flights enable row level security;
alter table public.flight_positions enable row level security;
alter table public.flight_events enable row level security;
alter table public.follows enable row level security;

create policy "Public profiles are visible to everyone"
  on public.profiles for select
  using (is_public or id = (select auth.uid()));

create policy "Pilots update their own profile"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "Airports are readable by everyone"
  on public.airports for select
  using (true);

create policy "Visible flights can be read"
  on public.flights for select
  using (
    user_id = (select auth.uid())
    or (is_public and public.profile_is_visible(user_id))
  );

create policy "Pilots create their own flights"
  on public.flights for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "Pilots update their own flights"
  on public.flights for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Pilots delete their own flights"
  on public.flights for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "Positions of visible flights can be read"
  on public.flight_positions for select
  using (public.flight_is_visible(flight_id));

create policy "Pilots add positions to their own flights"
  on public.flight_positions for insert to authenticated
  with check (public.owns_flight(flight_id));

create policy "Events of visible flights can be read"
  on public.flight_events for select
  using (public.flight_is_visible(flight_id));

create policy "Pilots add events to their own flights"
  on public.flight_events for insert to authenticated
  with check (public.owns_flight(flight_id));

create policy "Follows between visible pilots can be read"
  on public.follows for select
  using (
    follower_id = (select auth.uid())
    or (public.profile_is_visible(follower_id) and public.profile_is_visible(followee_id))
  );

create policy "Pilots follow others as themselves"
  on public.follows for insert to authenticated
  with check (follower_id = (select auth.uid()) and public.profile_is_visible(followee_id));

create policy "Pilots unfollow as themselves"
  on public.follows for delete to authenticated
  using (follower_id = (select auth.uid()));

-- Columns the tracker or the website may never change after the fact.
revoke update on public.flights from authenticated;
grant update (
  status, is_public, aircraft_title, aircraft_icao, callsign, flight_number, registration,
  departure_icao, arrival_icao, planned_departure_icao, planned_arrival_icao,
  planned_route, planned_distance_nm, planned_path, scheduled_out_at, scheduled_in_at,
  block_off_at, takeoff_at, landing_at, block_on_at, ended_at,
  distance_nm, max_altitude_ft, fuel_used_kg,
  landing_rate_fpm, landing_g, landing_pitch_deg, landing_bank_deg, landing_speed_kt, bounces,
  phase, latitude, longitude, altitude_ft, heading_deg, ground_speed_kt, vertical_speed_fpm,
  last_update_at, notes
) on public.flights to authenticated;

revoke update on public.profiles from authenticated;
grant update (username, display_name, bio, avatar_url, home_airport, simbrief_username, is_public)
  on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Statistics
-- ---------------------------------------------------------------------------

create or replace function public.pilot_stats(pilot_id uuid)
returns table (
  flights bigint,
  flight_minutes bigint,
  distance_nm double precision,
  avg_landing_rate_fpm integer,
  best_landing_rate_fpm integer,
  airports_visited bigint,
  aircraft_types bigint,
  longest_flight_nm double precision
)
language sql stable
set search_path = ''
as $$
  with f as (
    select * from public.flights
    where user_id = pilot_id and status = 'completed'
  )
  select
    count(*),
    coalesce(sum(extract(epoch from (coalesce(block_on_at, ended_at) - coalesce(block_off_at, started_at))) / 60), 0)::bigint,
    coalesce(sum(distance_nm), 0),
    avg(landing_rate_fpm)::integer,
    max(landing_rate_fpm),
    (select count(distinct a) from (
       select departure_icao as a from f where departure_icao is not null
       union select arrival_icao from f where arrival_icao is not null) x),
    count(distinct coalesce(aircraft_icao, aircraft_title)),
    coalesce(max(distance_nm), 0)
  from f;
$$;

-- Note: landing rates are stored as negative numbers (fpm), so the "best"
-- landing is the maximum (closest to zero).

-- Close flights whose tracker stopped reporting (crash, network loss).
create or replace function public.close_stale_flights(stale_after interval default interval '30 minutes')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  update public.flights
     set status = case when landing_at is not null then 'completed'::public.flight_status
                       else 'aborted'::public.flight_status end,
         ended_at = coalesce(ended_at, last_update_at)
   where status = 'active' and last_update_at < now() - stale_after;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.close_stale_flights(interval) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: the live map listens to changes on flights.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.flights;
  end if;
end;
$$;

-- Run the stale-flight cleanup every 10 minutes (pg_cron ships with Supabase).
create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule('nimbus-close-stale-flights', '*/10 * * * *',
                     $$select public.close_stale_flights()$$);
