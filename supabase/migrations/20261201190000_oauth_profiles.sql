-- Sign-in with Google and Discord. Those accounts have no pilot name from a
-- sign-up form: the profile gets one from the provider (Discord username,
-- Google name or the email address), plus a display name and avatar, and
-- needs_setup asks the app to let the pilot confirm or change the name once.

alter table public.profiles add column needs_setup boolean not null default false;
grant update (needs_setup) on public.profiles to authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  chosen text := meta ->> 'username';
  base text;
  candidate text;
  tries integer := 0;
begin
  base := lower(coalesce(
    nullif(chosen, ''),
    nullif(meta ->> 'preferred_username', ''),
    nullif(meta ->> 'user_name', ''),
    -- Discord: full_name is the username (name is "username#0")
    case when new.raw_app_meta_data ->> 'provider' = 'discord' then nullif(meta ->> 'full_name', '') end,
    nullif(meta ->> 'name', ''),
    nullif(meta ->> 'full_name', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    ''
  ));
  base := left(regexp_replace(regexp_replace(base, '\s+', '_', 'g'), '[^a-z0-9_]', '', 'g'), 20);

  if char_length(base) >= 3 then
    candidate := base;
    while exists (select 1 from public.profiles where username = candidate) and tries < 20 loop
      tries := tries + 1;
      candidate := base || (floor(random() * 9000) + 1000)::int::text;
    end loop;
    if exists (select 1 from public.profiles where username = candidate) then
      candidate := null;
    end if;
  end if;
  candidate := coalesce(candidate, 'pilot_' || substr(replace(new.id::text, '-', ''), 1, 10));

  insert into public.profiles (id, username, display_name, avatar_url, needs_setup)
  values (
    new.id,
    candidate,
    left(coalesce(
      nullif(meta ->> 'display_name', ''),
      nullif(meta -> 'custom_claims' ->> 'global_name', ''),
      nullif(meta ->> 'full_name', ''),
      nullif(meta ->> 'name', '')
    ), 60),
    coalesce(nullif(meta ->> 'avatar_url', ''), nullif(meta ->> 'picture', '')),
    -- Picked from the form: nothing to confirm. Otherwise ask once.
    nullif(chosen, '') is null or candidate <> lower(chosen)
  );
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
