-- Keep every flight the live source gives, so the airport boards need it less
-- and less, and never spend more of its monthly credits than there are.
-- Filled and read only by the airport-board edge function (service role).
-- Safe to run again.

-- Every flight seen, once per day. A departure here is an arrival there, so one
-- look-up fills the boards of both airports.
create table if not exists public.seen_flights (
  number text not null,
  dep_icao text not null,
  arr_icao text not null,
  -- UTC day of departure.
  day date not null,
  callsign text,
  airline text,
  dep_at timestamptz,
  arr_at timestamptz,
  aircraft text,
  registration text,
  seen_at timestamptz not null default now(),
  primary key (number, dep_icao, arr_icao, day)
);

create index if not exists seen_flights_dep_idx on public.seen_flights (dep_icao, dep_at);
create index if not exists seen_flights_arr_idx on public.seen_flights (arr_icao, arr_at);

-- For which hours the source gave every flight of an airport: these are known,
-- also when a flight is not in them. Credits go to the hours that are not.
create table if not exists public.board_coverage (
  icao text not null,
  direction text not null check (direction in ('departures', 'arrivals')),
  from_at timestamptz not null,
  to_at timestamptz not null,
  primary key (icao, direction, from_at, to_at)
);

-- The live board of each airport, and where in the source's list it was found.
create table if not exists public.airport_boards (
  icao text primary key,
  fetched_at timestamptz,
  payload jsonb,
  -- One look-up at a time per airport, and no quick retry after a failed one.
  claimed_at timestamptz
);

-- Requests spent per source and month.
create table if not exists public.api_credits (
  source text not null,
  month date not null,
  used integer not null default 0,
  -- The source itself said its credits are gone.
  blocked_until timestamptz,
  primary key (source, month)
);

alter table public.seen_flights enable row level security;
alter table public.board_coverage enable row level security;
alter table public.airport_boards enable row level security;
alter table public.api_credits enable row level security;
-- No policies: only the service role reads and writes.

-- One request: true when it may be made. What is left is spread over the
-- month, so a busy day cannot use it all; unspent days carry over.
create or replace function public.take_api_credit(p_source text, p_limit integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  m date := date_trunc('month', now() at time zone 'utc')::date;
  today integer := extract(day from now() at time zone 'utc')::integer;
  days integer := extract(day from (m + interval '1 month' - interval '1 day'))::integer;
  allowed integer := least(p_limit, ceil(p_limit::numeric * today / days)::integer + ceil(p_limit / 20.0)::integer);
begin
  insert into public.api_credits (source, month) values (p_source, m) on conflict do nothing;
  update public.api_credits c
     set used = c.used + 1
   where c.source = p_source and c.month = m
     and c.used < allowed
     and (c.blocked_until is null or c.blocked_until < now());
  return found;
end;
$$;

-- The source refused: leave it alone for half a day.
create or replace function public.block_api_credits(p_source text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.api_credits (source, month, blocked_until)
  values (p_source, date_trunc('month', now() at time zone 'utc')::date, now() + interval '12 hours')
  on conflict (source, month) do update set blocked_until = excluded.blocked_until;
$$;

-- True for the one caller that may refresh this airport now.
create or replace function public.claim_airport_board(p_icao text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.airport_boards as b (icao, claimed_at) values (p_icao, now())
  on conflict (icao) do update set claimed_at = now()
    where b.claimed_at is null or b.claimed_at < now() - interval '10 minutes';
  return found;
end;
$$;

-- What flew at an airport around these hours on each of the last 28 days, one
-- row per flight, and which hours are known.
create or replace function public.seen_around(p_icao text, p_from timestamptz, p_to timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'departures', coalesce((
      select jsonb_agg(to_jsonb(x)) from (
        select s.number, max(s.callsign) as callsign, max(s.airline) as airline, s.arr_icao as other,
               (array_agg(s.aircraft order by s.dep_at desc) filter (where s.aircraft is not null))[1] as aircraft,
               array_agg(extract(epoch from s.dep_at)::bigint order by s.dep_at desc) as times,
               avg(extract(epoch from (s.arr_at - s.dep_at)))::integer as other_after
          from generate_series(1, 28) as d(n)
          join public.seen_flights s on s.dep_icao = p_icao
           and s.dep_at between p_from - make_interval(days => d.n, hours => 1) and p_to - make_interval(days => d.n) + interval '1 hour'
         group by s.number, s.arr_icao
      ) x), '[]'::jsonb),
    'arrivals', coalesce((
      select jsonb_agg(to_jsonb(x)) from (
        select s.number, max(s.callsign) as callsign, max(s.airline) as airline, s.dep_icao as other,
               (array_agg(s.aircraft order by s.arr_at desc) filter (where s.aircraft is not null))[1] as aircraft,
               array_agg(extract(epoch from s.arr_at)::bigint order by s.arr_at desc) as times,
               avg(extract(epoch from (s.dep_at - s.arr_at)))::integer as other_after
          from generate_series(1, 28) as d(n)
          join public.seen_flights s on s.arr_icao = p_icao
           and s.arr_at between p_from - make_interval(days => d.n, hours => 1) and p_to - make_interval(days => d.n) + interval '1 hour'
         group by s.number, s.dep_icao
      ) x), '[]'::jsonb),
    'coverage', coalesce((
      select jsonb_agg(jsonb_build_object('direction', c.direction, 'from', extract(epoch from c.from_at)::bigint, 'to', extract(epoch from c.to_at)::bigint))
        from public.board_coverage c
       where c.icao = p_icao and c.to_at > p_from - interval '29 days'), '[]'::jsonb)
  );
$$;

revoke execute on function public.seen_around(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.seen_around(text, timestamptz, timestamptz) to service_role;
revoke execute on function public.take_api_credit(text, integer) from public, anon, authenticated;
revoke execute on function public.block_api_credits(text) from public, anon, authenticated;
revoke execute on function public.claim_airport_board(text) from public, anon, authenticated;
grant execute on function public.take_api_credit(text, integer) to service_role;
grant execute on function public.block_api_credits(text) to service_role;
grant execute on function public.claim_airport_board(text) to service_role;
grant select, insert, update, delete on public.seen_flights, public.board_coverage, public.airport_boards, public.api_credits to service_role;

-- Check that it works; an error here undoes the whole script.
do $$
declare
  seen jsonb;
begin
  insert into public.seen_flights (number, dep_icao, arr_icao, day, dep_at, arr_at)
  select 'KL1', 'SELFTEST', 'OTHER', (now() - make_interval(days => n))::date, now() - make_interval(days => n), now() - make_interval(days => n) + interval '1 hour'
    from generate_series(1, 2) as d(n);
  insert into public.board_coverage values ('SELFTEST', 'departures', now() - interval '1 day', now());
  seen := public.seen_around('SELFTEST', now() - interval '1 hour', now() + interval '12 hours');
  assert jsonb_array_length(seen -> 'departures') = 1, 'one flight on two days is not one row';
  assert jsonb_array_length(seen -> 'departures' -> 0 -> 'times') = 2, 'a day is missing';
  assert (seen -> 'departures' -> 0 ->> 'other_after')::integer = 3600, 'the flight time is wrong';
  assert jsonb_array_length(seen -> 'arrivals') = 0 and jsonb_array_length(seen -> 'coverage') = 1, 'arrivals or coverage are wrong';
  delete from public.seen_flights where dep_icao = 'SELFTEST';
  delete from public.board_coverage where icao = 'SELFTEST';

  assert public.take_api_credit('self-test', 1), 'the first credit is refused';
  assert not public.take_api_credit('self-test', 1), 'more credits than the limit';
  perform public.block_api_credits('self-test');
  assert not public.take_api_credit('self-test', 1000), 'a blocked source still gets credits';
  assert public.claim_airport_board('SELFTEST'), 'the first claim is refused';
  assert not public.claim_airport_board('SELFTEST'), 'two claims at once';
  delete from public.api_credits where source = 'self-test';
  delete from public.airport_boards where icao = 'SELFTEST';
end;
$$;
