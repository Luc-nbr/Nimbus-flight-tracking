-- Pilots can delete their own account. Deleting the auth user cascades to the
-- profile and everything hanging off it (flights, positions, events, media
-- rows, friendships, follows, teams they created, team memberships). The
-- screenshot files in storage are removed by the app first, through the
-- Storage API, because storage objects cannot be deleted from SQL.

create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
