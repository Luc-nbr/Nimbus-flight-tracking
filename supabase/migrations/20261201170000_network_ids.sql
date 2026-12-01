-- The pilot's VATSIM CID and IVAO VID (Settings → Connections), shown on the
-- profile with links to their network statistics.

alter table public.profiles
  add column vatsim_cid text check (vatsim_cid ~ '^[0-9]{6,8}$'),
  add column ivao_vid text check (ivao_vid ~ '^[0-9]{5,7}$');

grant update (vatsim_cid, ivao_vid) on public.profiles to authenticated;
