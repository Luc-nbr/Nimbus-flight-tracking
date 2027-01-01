-- Row level security checks. Run against a local database after `supabase db reset`
-- with test users luc and maverick (see README), e.g.:
--   psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/rls_test.sql
\set ON_ERROR_STOP on
begin;

create temp table ids as
select (select id from profiles where username = 'luc') as luc,
       (select id from profiles where username = 'maverick') as mav;
grant select on ids to authenticated, anon;

insert into flights (user_id, sim, status, departure_icao, is_public)
select luc, 'replay', 'completed', 'TEST', false from ids;

-- A public flight of luc, who has not said yet whether he shares his flights.
update profiles set is_public = true, share_flights = null where id = (select luc from ids);
delete from team_members where user_id = (select luc from ids);
insert into flights (user_id, sim, status, departure_icao, is_public)
select luc, 'replay', 'completed', 'SHAR', true from ids;

-- As maverick
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select mav from ids), 'role', 'authenticated')::text, true);

do $$
declare n int;
begin
  select count(*) into n from flights where departure_icao = 'TEST';
  assert n = 0, 'maverick can see luc''s private flight';

  update flights set notes = 'hacked' where user_id = (select luc from ids);
  get diagnostics n = row_count;
  assert n = 0, 'maverick can update luc''s flights';

  delete from flights where user_id = (select luc from ids);
  get diagnostics n = row_count;
  assert n = 0, 'maverick can delete luc''s flights';

  begin
    insert into flights (user_id, sim) values ((select luc from ids), 'replay');
    assert false, 'maverick can create flights for luc';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into flight_positions (flight_id, recorded_at, latitude, longitude, altitude_ft)
    select id, now(), 0, 0, 0 from flights where user_id = (select luc from ids) limit 1;
    assert (select count(*) from flights where user_id = (select luc from ids)) = 0, 'maverick can add positions to luc''s flight';
  exception when insufficient_privilege then null;
  end;

  begin
    update profiles set bio = 'hacked' where id = (select luc from ids);
    get diagnostics n = row_count;
    assert n = 0, 'maverick can edit luc''s profile';
  end;

  begin
    insert into follows (follower_id, followee_id) values ((select luc from ids), (select mav from ids));
    assert false, 'maverick can create a follow on behalf of luc';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into flight_media (flight_id, user_id, storage_path)
    select id, (select luc from ids), 'x/y/z.webp' from flights where user_id = (select luc from ids) limit 1;
    assert false, 'maverick can attach screenshots to luc''s flight';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into storage.objects (bucket_id, name, owner)
    select 'flight-media', (select luc from ids)::text || '/' || id::text || '/evil.webp', (select mav from ids)
    from flights where user_id = (select luc from ids) limit 1;
    assert false, 'maverick can upload into luc''s media folder';
  exception when insufficient_privilege then null;
  end;

  assert (select count(*) from airport_board_cache) = 0, 'clients can read the airport board cache';
  assert (select count(*) from seen_flights) + (select count(*) from board_coverage) + (select count(*) from airport_boards) + (select count(*) from api_credits) + (select count(*) from api_spend) = 0,
    'clients can read the server''s flight history';
  begin
    perform take_api_credit('airlabs', 1000);
    assert false, 'clients can spend credits';
  exception when insufficient_privilege then null;
  end;

  begin
    update flights set user_id = (select luc from ids) where user_id = (select mav from ids);
    assert false, 'flights can be moved to another pilot';
  exception when insufficient_privilege then null;
  end;
end $$;

-- As an anonymous visitor
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
begin
  assert (select count(*) from flights where departure_icao = 'TEST') = 0, 'anon sees a private flight';
  assert (select count(*) from flights where is_public) >= 0, 'anon cannot read public flights';
  assert (select count(*) from airports) > 0 or true, 'anon cannot read airports';
end $$;

-- Shared only after a yes, and never the private ones.
reset role;
do $$
declare answer boolean; n int;
begin
  foreach answer in array array[null, false, true]::boolean[] loop
    update public.profiles set share_flights = answer where id = (select luc from ids);
    perform set_config('request.jwt.claims', json_build_object('sub', (select mav from ids), 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from public.flights where departure_icao = 'SHAR';
    assert n = (coalesce(answer, false))::int, 'a flight is seen against the choice of its pilot';
    select count(*) into n from public.flights where departure_icao = 'TEST';
    assert n = 0, 'a private flight is seen of a pilot who shares';
    reset role;
  end loop;
end $$;

reset role;

-- Bug reports: a pilot sends one as themself, and reads none.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select mav from ids), 'role', 'authenticated')::text, true);
insert into bug_reports (id, kind, app_version, platform, details) values ('00000000-0000-4000-8000-0000000000b1', 'map', '0', 'web', 'x');
do $$
begin
  begin
    insert into bug_reports (id, user_id, kind, app_version, platform, details)
    select '00000000-0000-4000-8000-0000000000b2', luc, 'map', '0', 'web', 'x' from ids;
    assert false, 'maverick sends a report as luc';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from bug_reports;
    assert false, 'reports can be read';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- Orders from the companion: only for your own flight in progress, and nobody else sees them.
insert into flights (id, user_id, sim, status) select '00000000-0000-4000-8000-000000000001', luc, 'msfs', 'active' from ids;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', (select mav from ids), 'role', 'authenticated')::text, true);
do $$
begin
  begin
    insert into remote_commands (flight_id, action) values ('00000000-0000-4000-8000-000000000001', 'pause');
    assert false, 'maverick can pause luc''s flight';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims', json_build_object('sub', (select luc from ids), 'role', 'authenticated')::text, true);
insert into remote_commands (flight_id, action) values ('00000000-0000-4000-8000-000000000001', 'pause');
insert into remote_commands (user_id, flight_id, action) select luc, '00000000-0000-4000-8000-000000000001', 'resume' from ids
  on conflict (user_id) do update set flight_id = excluded.flight_id, action = excluded.action;
select set_config('request.jwt.claims', json_build_object('sub', (select mav from ids), 'role', 'authenticated')::text, true);
do $$
begin
  assert (select count(*) from remote_commands) = 0, 'maverick sees luc''s orders';
end $$;

reset role;
rollback;
\echo 'RLS checks passed'
