-- Bug reports from the app: which kind of problem, and everything to look into
-- it. Pilots can only send them; reading them is for the makers (service role).

create table public.bug_reports (
  id uuid primary key,
  -- Goes with the account when the pilot deletes that.
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('map', 'flight', 'simulator', 'addons', 'cabin', 'account', 'crash', 'other')),
  note text check (char_length(note) <= 2000),
  app_version text not null check (char_length(app_version) <= 32),
  platform text not null check (platform in ('desktop', 'web')),
  details text not null check (char_length(details) <= 40000),
  -- The log, gzipped, in base64.
  log_gz text check (char_length(log_gz) <= 2000000),
  created_at timestamptz not null default now()
);
create index bug_reports_created_idx on public.bug_reports (created_at desc);
create index bug_reports_user_idx on public.bug_reports (user_id, created_at desc);

alter table public.bug_reports enable row level security;
revoke all on public.bug_reports from anon, authenticated;
grant insert (id, kind, note, app_version, platform, details, log_gz) on public.bug_reports to authenticated;
create policy "Pilots send reports as themselves"
  on public.bug_reports for insert to authenticated
  with check (user_id = (select auth.uid()));

-- Not more than anybody needs.
create or replace function private.limit_bug_reports()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.bug_reports b where b.user_id = new.user_id and b.created_at > now() - interval '1 day') >= 15 then
    raise exception 'too many reports today';
  end if;
  return new;
end;
$$;
revoke all on function private.limit_bug_reports() from public;
create trigger bug_reports_limit
  before insert on public.bug_reports
  for each row execute function private.limit_bug_reports();

-- As the privacy page says: gone after 90 days.
select cron.schedule('nimbus-prune-bug-reports', '41 3 * * *',
                     $$delete from public.bug_reports where created_at < now() - interval '90 days'$$);
