-- Shared controls: what the buttons of a pilot's joystick, throttle and panels
-- do in one aircraft, for other pilots to use. The app hides the list for as
-- long as this table is not there.

create table if not exists public.shared_controls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  -- The aircraft it is for, or none for every aircraft.
  aircraft text check (char_length(aircraft) <= 80),
  -- [{"key": "4098:BC1D", "name": "WINCTRL 32 FCU"}]
  devices jsonb not null default '[]' check (jsonb_typeof(devices) = 'array' and pg_column_size(devices) <= 8192),
  -- {"bindings": [...], "shows": [...]}; the app checks it again before use.
  content jsonb not null check (jsonb_typeof(content -> 'bindings') = 'array' and pg_column_size(content) <= 262144),
  downloads integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists shared_controls_downloads_idx on public.shared_controls (downloads desc);
create index if not exists shared_controls_user_idx on public.shared_controls (user_id);

alter table public.shared_controls enable row level security;

drop policy if exists "Pilots see shared controls" on public.shared_controls;
create policy "Pilots see shared controls"
  on public.shared_controls for select to authenticated
  using (true);

drop policy if exists "Pilots share their own controls" on public.shared_controls;
create policy "Pilots share their own controls"
  on public.shared_controls for insert to authenticated
  with check (user_id = (select auth.uid()) and downloads = 0);

drop policy if exists "Pilots delete their own shared controls" on public.shared_controls;
create policy "Pilots delete their own shared controls"
  on public.shared_controls for delete to authenticated
  using (user_id = (select auth.uid()));

-- Nothing is changed afterwards; the counter goes through the function below.
revoke update on public.shared_controls from anon, authenticated;

create or replace function public.count_shared_controls_download(controls_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.shared_controls set downloads = downloads + 1 where id = controls_id;
$$;

revoke all on function public.count_shared_controls_download(uuid) from public, anon;
grant execute on function public.count_shared_controls_download(uuid) to authenticated;

notify pgrst, 'reload schema';
