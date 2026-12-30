-- Every pilot chooses whether other pilots see their flights. Until they have
-- answered (null) and after a "no", only they and their team mates do; after a
-- "yes" everything is as it was: public flights, for who may see the profile.

alter table public.profiles add column share_flights boolean;
comment on column public.profiles.share_flights is 'Whether other pilots see the flights of this pilot; null: not answered yet, so they do not.';
grant update (share_flights) on public.profiles to authenticated;

create or replace function private.shares_flights(p uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles x where x.id = p and x.share_flights);
$$;
revoke all on function private.shares_flights(uuid) from public;
grant execute on function private.shares_flights(uuid) to anon, authenticated;

-- Positions, events and media of a flight follow this one.
create or replace function public.flight_is_visible(f_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.flights f
    where f.id = f_id
      and (
        f.user_id = (select auth.uid())
        or (f.is_public and private.shares_flights(f.user_id) and private.can_see_profile(f.user_id))
        or private.are_team_mates((select auth.uid()), f.user_id)
      )
  );
$$;

drop policy "Visible flights can be read" on public.flights;
create policy "Visible flights can be read"
  on public.flights for select
  using (
    user_id = (select auth.uid())
    or (is_public and private.shares_flights(user_id) and private.can_see_profile(user_id))
    or private.are_team_mates((select auth.uid()), user_id)
  );

-- Friends who do not share their flights are not counted among friends either.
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
         coalesce(sum(extract(epoch from (coalesce(fl.block_on_at, fl.ended_at) - coalesce(fl.block_off_at, fl.started_at))) / 60), 0)::bigint,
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
