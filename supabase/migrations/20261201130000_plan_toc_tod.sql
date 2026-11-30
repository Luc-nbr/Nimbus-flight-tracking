-- Planned cruise altitude and top of climb / descent (distance from the
-- origin) from the SimBrief plan, for the flight's phase bar.

alter table public.flights
  add column planned_cruise_ft integer,
  add column planned_toc_nm double precision,
  add column planned_tod_nm double precision;

grant update (planned_cruise_ft, planned_toc_nm, planned_tod_nm) on public.flights to authenticated;
