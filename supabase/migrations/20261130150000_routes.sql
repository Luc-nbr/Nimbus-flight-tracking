-- Route network: every passenger route from every airport, with the airlines
-- flying it, distance and flight time. Source: github.com/Jonty/airline-route-data
-- (one JSON file, updated weekly by its author; no licence stated, so Nimbus
-- uses it for personal use only). Refreshed weekly by pg_cron below.

create table public.routes (
  origin_iata text not null,
  dest_iata text not null,
  -- ICAO codes as used in public.airports (filled from the IATA code when the
  -- source has none), so routes join to airport positions for the map.
  origin_icao text,
  dest_icao text,
  km integer,
  minutes integer,
  -- [{ "iata": "KL", "name": "KLM" }, ...]
  carriers jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (origin_iata, dest_iata)
);

comment on table public.routes is 'Scheduled passenger routes per airport (destinations, airlines, distance, flight time); refreshed weekly.';

create index routes_origin_icao_idx on public.routes (origin_icao);
create index routes_dest_icao_idx on public.routes (dest_icao);

alter table public.routes enable row level security;

create policy "Routes are readable by everyone"
  on public.routes for select
  using (true);

-- ---------------------------------------------------------------------------
-- Weekly sync. Lives in a schema the Data API does not expose, so it cannot be
-- called over REST; only pg_cron (as postgres) runs it.
-- ---------------------------------------------------------------------------

create extension if not exists http with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.sync_routes(
  source_url text default 'https://raw.githubusercontent.com/Jonty/airline-route-data/main/airline_routes.json'
)
returns integer
language plpgsql
security definer
set search_path = ''
set statement_timeout = '15min'
as $$
declare
  res extensions.http_response;
  doc jsonb;
  n integer;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '180');
  res := extensions.http((
    'GET', source_url,
    array[extensions.http_header('User-Agent', 'nimbus-routes-sync')],
    null, null
  )::extensions.http_request);

  if res.status <> 200 then
    raise exception 'Route download failed: HTTP %', res.status;
  end if;

  doc := res.content::jsonb;
  -- Never wipe the table because of a broken or truncated download.
  if jsonb_typeof(doc) <> 'object' or (select count(*) from jsonb_object_keys(doc)) < 1000 then
    raise exception 'Route data looks wrong (% airports); keeping the current routes',
      case when jsonb_typeof(doc) = 'object' then (select count(*) from jsonb_object_keys(doc)) else 0 end;
  end if;

  with src as (
    select key as iata, nullif(value ->> 'icao', '') as icao from jsonb_each(doc)
  ),
  codes as (
    select s.iata,
           coalesce(
             (select a.ident from public.airports a where a.ident = s.icao),
             (select a.ident from public.airports a
               where a.iata_code = s.iata
               order by case a.type when 'large_airport' then 0 when 'medium_airport' then 1
                                    when 'small_airport' then 2 else 3 end
               limit 1),
             s.icao
           ) as icao
    from src s
  ),
  r as (
    select o.key as origin_iata,
           x ->> 'iata' as dest_iata,
           nullif(x ->> 'km', '')::numeric::integer as km,
           nullif(x ->> 'min', '')::numeric::integer as minutes,
           coalesce(x -> 'carriers', '[]'::jsonb) as carriers
    from jsonb_each(doc) o
    cross join lateral jsonb_array_elements(coalesce(o.value -> 'routes', '[]'::jsonb)) x
    where x ->> 'iata' is not null
  )
  insert into public.routes as t (origin_iata, dest_iata, origin_icao, dest_icao, km, minutes, carriers, updated_at)
  select distinct on (r.origin_iata, r.dest_iata)
         r.origin_iata, r.dest_iata, co.icao, cd.icao, r.km, r.minutes, r.carriers, now()
  from r
  left join codes co on co.iata = r.origin_iata
  left join codes cd on cd.iata = r.dest_iata
  on conflict (origin_iata, dest_iata) do update
    set origin_icao = excluded.origin_icao,
        dest_icao = excluded.dest_icao,
        km = excluded.km,
        minutes = excluded.minutes,
        carriers = excluded.carriers,
        updated_at = excluded.updated_at;
  get diagnostics n = row_count;

  -- Routes that are no longer flown.
  delete from public.routes where updated_at < now();

  return n;
end;
$$;

revoke execute on function private.sync_routes(text) from public, anon, authenticated;

-- Every Monday 04:23 UTC. First fill: run `select private.sync_routes();` once.
select cron.schedule('nimbus-sync-routes', '23 4 * * 1', $$select private.sync_routes()$$);
