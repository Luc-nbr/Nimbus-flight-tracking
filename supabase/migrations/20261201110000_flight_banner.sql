-- A screenshot of the flight can be its banner (shown above the flight instead
-- of the Planespotters photo of the registration). Only the pilot sets it, and
-- only to a screenshot of that same flight.

alter table public.flights
  add column banner_media_id uuid references public.flight_media (id) on delete set null;

create index flights_banner_media_idx on public.flights (banner_media_id) where banner_media_id is not null;

create or replace function private.check_flight_banner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.banner_media_id is not null and not exists (
    select 1 from public.flight_media m where m.id = new.banner_media_id and m.flight_id = new.id
  ) then
    raise exception 'The banner must be a screenshot of this flight';
  end if;
  return new;
end;
$$;

create trigger flights_check_banner
  before insert or update of banner_media_id on public.flights
  for each row execute function private.check_flight_banner();

grant update (banner_media_id) on public.flights to authenticated;
