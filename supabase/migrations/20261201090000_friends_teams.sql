-- Friends, teams and leaderboards.
--
-- Friends: a request that the other pilot accepts. Friends see each other's
-- public flights, also when the profile itself is private.
-- Teams: created by a pilot (owner), joined with an invite code. Team mates see
-- all of each other's flights (and so their screenshots).
-- Leaderboards: flights, block time, distance and landing rates (measured by the
-- tracker at touchdown) for you and your friends, or for a team.

create schema if not exists private;
grant usage on schema private to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Friendships
-- ---------------------------------------------------------------------------

create table public.friendships (
  requester_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

-- One friendship per pair, whoever asked.
create unique index friendships_pair_idx
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index friendships_addressee_idx on public.friendships (addressee_id);

create or replace function private.friendship_accepted_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'accepted' and old.status <> 'accepted' then
    new.accepted_at := now();
  end if;
  return new;
end;
$$;

create trigger friendships_accepted_at
  before update on public.friendships
  for each row execute function private.friendship_accepted_at();

-- ---------------------------------------------------------------------------
-- Teams
-- ---------------------------------------------------------------------------

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 40),
  description text check (char_length(description) <= 280),
  invite_code text not null unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  created_by uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.team_members (
  team_id uuid not null references public.teams (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

create index team_members_user_idx on public.team_members (user_id);
create index teams_created_by_idx on public.teams (created_by);

-- ---------------------------------------------------------------------------
-- Helpers. In the private schema so they cannot be called over the API;
-- security definer so policies that use them do not recurse.
-- ---------------------------------------------------------------------------

create or replace function private.are_friends(a uuid, b uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

create or replace function private.are_team_mates(a uuid, b uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.team_members x
    join public.team_members y on y.team_id = x.team_id
    where x.user_id = a and y.user_id = b
  );
$$;

create or replace function private.is_team_member(t uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.team_members m where m.team_id = t and m.user_id = (select auth.uid()));
$$;

create or replace function private.is_team_owner(t uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.team_members m where m.team_id = t and m.user_id = (select auth.uid()) and m.role = 'owner');
$$;

/** Whether the signed-in pilot may see this profile: public, own, friend, team mate, or a pending request between them. */
create or replace function private.can_see_profile(p uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p = (select auth.uid())
      or exists (select 1 from public.profiles x where x.id = p and x.is_public)
      or exists (
        select 1 from public.friendships f
        where (f.requester_id = p and f.addressee_id = (select auth.uid()))
           or (f.addressee_id = p and f.requester_id = (select auth.uid()))
      )
      or private.are_team_mates((select auth.uid()), p);
$$;

revoke all on all functions in schema private from public;
grant execute on function private.are_friends(uuid, uuid), private.are_team_mates(uuid, uuid), private.is_team_member(uuid),
  private.is_team_owner(uuid), private.can_see_profile(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Visibility of profiles and flights, now including friends and team mates
-- ---------------------------------------------------------------------------

create or replace function public.profile_is_visible(profile_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select private.can_see_profile(profile_id);
$$;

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
        or (f.is_public and private.can_see_profile(f.user_id))
        or private.are_team_mates((select auth.uid()), f.user_id)
      )
  );
$$;

drop policy "Public profiles are visible to everyone" on public.profiles;
create policy "Profiles visible to the pilot, friends, team mates or everyone if public"
  on public.profiles for select
  using (is_public or id = (select auth.uid()) or private.can_see_profile(id));

drop policy "Visible flights can be read" on public.flights;
create policy "Visible flights can be read"
  on public.flights for select
  using (
    user_id = (select auth.uid())
    or (is_public and private.can_see_profile(user_id))
    or private.are_team_mates((select auth.uid()), user_id)
  );

-- ---------------------------------------------------------------------------
-- Row level security for the new tables
-- ---------------------------------------------------------------------------

alter table public.friendships enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;

create policy "Pilots see their own friendships"
  on public.friendships for select to authenticated
  using (requester_id = (select auth.uid()) or addressee_id = (select auth.uid()));

create policy "Pilots ask others to be friends"
  on public.friendships for insert to authenticated
  with check (requester_id = (select auth.uid()) and status = 'pending' and private.can_see_profile(addressee_id));

create policy "Pilots accept requests sent to them"
  on public.friendships for update to authenticated
  using (addressee_id = (select auth.uid()))
  with check (addressee_id = (select auth.uid()) and status = 'accepted');

create policy "Either pilot ends a friendship or request"
  on public.friendships for delete to authenticated
  using (requester_id = (select auth.uid()) or addressee_id = (select auth.uid()));

revoke update on public.friendships from authenticated;
grant update (status) on public.friendships to authenticated;

create policy "Members see their teams"
  on public.teams for select to authenticated
  using (private.is_team_member(id));

create policy "Owners edit their team"
  on public.teams for update to authenticated
  using (private.is_team_owner(id))
  with check (private.is_team_owner(id));

create policy "Owners delete their team"
  on public.teams for delete to authenticated
  using (private.is_team_owner(id));

revoke update on public.teams from authenticated;
grant update (name, description) on public.teams to authenticated;

create policy "Members see their team mates"
  on public.team_members for select to authenticated
  using (private.is_team_member(team_id));

create policy "Members leave, owners remove members"
  on public.team_members for delete to authenticated
  using (user_id = (select auth.uid()) or private.is_team_owner(team_id));

-- Teams are created and joined through the functions below (which also make
-- the creator the owner and check the invite code), never by direct inserts.

-- When the owner leaves, the longest-standing member takes over; an empty team is removed.
create or replace function private.team_after_leave()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.team_members where team_id = old.team_id) then
    delete from public.teams where id = old.team_id;
  elsif not exists (select 1 from public.team_members where team_id = old.team_id and role = 'owner') then
    update public.team_members set role = 'owner'
     where (team_id, user_id) = (
       select team_id, user_id from public.team_members where team_id = old.team_id order by joined_at limit 1
     );
  end if;
  return null;
end;
$$;

create trigger team_members_after_leave
  after delete on public.team_members
  for each row execute function private.team_after_leave();

-- ---------------------------------------------------------------------------
-- API functions
-- ---------------------------------------------------------------------------

create or replace function public.create_team(team_name text, team_description text default null)
returns public.teams
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.teams;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to create a team';
  end if;
  insert into public.teams (name, description, created_by)
  values (btrim(team_name), nullif(btrim(coalesce(team_description, '')), ''), (select auth.uid()))
  returning * into t;
  insert into public.team_members (team_id, user_id, role) values (t.id, (select auth.uid()), 'owner');
  return t;
end;
$$;

create or replace function public.join_team(code text)
returns public.teams
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.teams;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to join a team';
  end if;
  select * into t from public.teams where invite_code = upper(btrim(code));
  if t.id is null then
    raise exception 'No team with this invite code';
  end if;
  insert into public.team_members (team_id, user_id) values (t.id, (select auth.uid()))
  on conflict do nothing;
  return t;
end;
$$;

/**
 * Leaderboard rows for 'friends' (you and your friends) or 'team' (members of
 * team_id, only for its members), over completed flights since `since`.
 * Friends' private flights are not counted; team mates' flights all are.
 */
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
      and (scope = 'team' or f.user_id = me or f.is_public)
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

revoke execute on function public.create_team(text, text), public.join_team(text), public.leaderboard(text, uuid, timestamptz) from public, anon;
grant execute on function public.create_team(text, text), public.join_team(text), public.leaderboard(text, uuid, timestamptz) to authenticated;

-- A trigger function never needs to be called directly (triggers fire regardless).
revoke execute on function public.handle_new_user() from public, anon, authenticated;
