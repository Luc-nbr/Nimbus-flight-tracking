-- Pausing: what a flight stood still for does not count in its flight time, and
-- a pilot can pause the simulator on their PC from the companion.

alter table public.flights
  add column paused_seconds integer not null default 0 check (paused_seconds >= 0),
  add column paused_air_seconds integer not null default 0 check (paused_air_seconds >= 0),
  add column paused_since timestamptz;
comment on column public.flights.paused_seconds is 'How long the simulator was paused since the flight left the gate; not part of the flight time.';
comment on column public.flights.paused_air_seconds is 'The part of paused_seconds between takeoff and landing.';
comment on column public.flights.paused_since is 'Paused right now, since when.';
grant update (paused_seconds, paused_air_seconds, paused_since) on public.flights to authenticated;

-- What the companion asks of the PC. One row per pilot: only the newest order
-- counts, and the PC only acts on one that comes in while it listens, so an old
-- order never does anything later.
create table public.remote_commands (
  user_id uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  flight_id uuid not null references public.flights (id) on delete cascade,
  action text not null check (action in ('pause', 'resume')),
  sent_at timestamptz not null default now()
);
alter table public.remote_commands enable row level security;
revoke all on public.remote_commands from anon, authenticated;
grant select, insert, update on public.remote_commands to authenticated;

create policy "Pilots see their own orders"
  on public.remote_commands for select to authenticated
  using (user_id = (select auth.uid()));
create policy "Pilots order for their own flight"
  on public.remote_commands for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.flights f where f.id = flight_id and f.user_id = (select auth.uid()) and f.status = 'active')
  );
create policy "Pilots change their own order"
  on public.remote_commands for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.flights f where f.id = flight_id and f.user_id = (select auth.uid()) and f.status = 'active')
  );

-- The same order twice is a new order too.
create or replace function private.stamp_command()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.sent_at := clock_timestamp();
  return new;
end;
$$;
create trigger remote_commands_stamp
  before insert or update on public.remote_commands
  for each row execute function private.stamp_command();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.remote_commands;
  end if;
end;
$$;

-- The flight time in the statistics: without the pauses.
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
    coalesce(sum(extract(epoch from (coalesce(block_on_at, ended_at) - coalesce(block_off_at, started_at))) / 60 - paused_seconds / 60.0), 0)::bigint,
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

create or replace function public.leaderboard(scope text, team_id uuid default null, since timestamptz default null)
returns table (
  user_id uuid,
  username text,
  display_name text,
  flights bigint,
  flight_minutes bigint,
  distance_nm double precision,
  avg_landing_rate_fpm integer,
  best_landing_rate_fpm integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    raise exception 'Sign in to see leaderboards';
  end if;
  if scope = 'team' and not private.is_team_member(team_id) then
    raise exception 'Only members see this team''s leaderboard';
  end if;
  return query
  with pilots as (
    select me as id
    union
    select case when f.requester_id = me then f.addressee_id else f.requester_id end
      from public.friendships f
     where scope = 'friends' and f.status = 'accepted' and (f.requester_id = me or f.addressee_id = me)
    union
    select m.user_id from public.team_members m where scope = 'team' and m.team_id = leaderboard.team_id
  ),
  fl as (
    select f.* from public.flights f
    join pilots p on p.id = f.user_id
    where f.status = 'completed'
      and f.started_at >= coalesce(since, '-infinity'::timestamptz)
      and (scope = 'team' or f.user_id = me or (f.is_public and private.shares_flights(f.user_id)))
  )
  select pr.id, pr.username, pr.display_name,
         count(fl.id),
         coalesce(sum(extract(epoch from (coalesce(fl.block_on_at, fl.ended_at) - coalesce(fl.block_off_at, fl.started_at))) / 60 - fl.paused_seconds / 60.0), 0)::bigint,
         coalesce(sum(fl.distance_nm), 0)::double precision,
         avg(fl.landing_rate_fpm)::integer,
         max(fl.landing_rate_fpm)::integer
    from pilots p
    join public.profiles pr on pr.id = p.id
    left join fl on fl.user_id = p.id
   where scope in ('friends', 'team')
   group by pr.id, pr.username, pr.display_name;
end;
$$;
