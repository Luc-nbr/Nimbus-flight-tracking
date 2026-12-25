-- A second source for the airport boards (AeroDataBox), next to AirLabs.
-- Its terms allow keeping its data for 7 days, so every row says where it came
-- from. And credits are counted over the last 31 days instead of the calendar
-- month, because a provider's month starts on the day you subscribed.
-- Safe to run again. Needs 20261225200000_seen_flights.sql.

alter table public.seen_flights add column if not exists source text not null default 'airlabs';
alter table public.board_coverage add column if not exists source text not null default 'airlabs';
alter table public.board_coverage add column if not exists seen_at timestamptz not null default now();

create index if not exists seen_flights_source_idx on public.seen_flights (source, seen_at);

-- Requests per source and day.
create table if not exists public.api_spend (
  source text not null,
  day date not null,
  used integer not null default 0,
  primary key (source, day)
);

alter table public.api_spend enable row level security;
-- No policies: only the service role reads and writes.
grant select, insert, update, delete on public.api_spend to service_role;

-- One request: true when it may be made. Never more than the limit in any 31
-- days, a quarter of it in any 7 days, and a twelfth in one day.
create or replace function public.take_api_credit(p_source text, p_limit integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  this_month date := date_trunc('month', now() at time zone 'utc')::date;
  spent_month integer;
  spent_week integer;
  spent_today integer;
begin
  insert into public.api_credits (source, month) values (p_source, this_month) on conflict do nothing;
  -- One caller at a time, and none while the source refuses.
  perform 1 from public.api_credits c
    where c.source = p_source and c.month = this_month
      and (c.blocked_until is null or c.blocked_until < now())
    for update;
  if not found then
    return false;
  end if;

  select coalesce(sum(s.used), 0),
         coalesce(sum(s.used) filter (where s.day > today - 7), 0),
         coalesce(sum(s.used) filter (where s.day = today), 0)
    into spent_month, spent_week, spent_today
    from public.api_spend s
   where s.source = p_source and s.day > today - 31;

  if spent_month >= p_limit
     or spent_week >= greatest(1, ceil(p_limit / 4.0))
     or spent_today >= greatest(1, ceil(p_limit / 12.0)) then
    return false;
  end if;

  insert into public.api_spend as s (source, day, used) values (p_source, today, 1)
  on conflict (source, day) do update set used = s.used + 1;
  update public.api_credits c set used = c.used + 1 where c.source = p_source and c.month = this_month;
  return true;
end;
$$;

revoke execute on function public.take_api_credit(text, integer) from public, anon, authenticated;
grant execute on function public.take_api_credit(text, integer) to service_role;

-- AeroDataBox: nothing older than 7 days. What was seen and which hours are
-- known go together, else known hours would look empty.
select cron.schedule('nimbus-prune-aerodatabox', '23 * * * *', $$
  delete from public.seen_flights where source = 'aerodatabox' and seen_at < now() - interval '6 days 22 hours';
  delete from public.board_coverage where source = 'aerodatabox' and seen_at < now() - interval '6 days 22 hours';
  delete from public.airport_boards where fetched_at < now() - interval '6 days 22 hours';
$$);

-- Check that it works; an error here undoes the whole script.
do $$
begin
  assert public.take_api_credit('self-test', 1), 'the first credit is refused';
  assert not public.take_api_credit('self-test', 1), 'more credits than the limit';
  assert public.take_api_credit('self-test', 24), 'the second of two a day is refused';
  assert not public.take_api_credit('self-test', 24), 'more than a twelfth in one day';
  update public.api_spend set day = day - 30 where source = 'self-test';
  assert not public.take_api_credit('self-test', 2), 'the last 31 days do not count';
  update public.api_spend set day = day - 1 where source = 'self-test';
  assert public.take_api_credit('self-test', 2), 'older days still count';
  perform public.block_api_credits('self-test');
  assert not public.take_api_credit('self-test', 1000), 'a blocked source still gets credits';
  delete from public.api_spend where source = 'self-test';
  delete from public.api_credits where source = 'self-test';
end;
$$;
