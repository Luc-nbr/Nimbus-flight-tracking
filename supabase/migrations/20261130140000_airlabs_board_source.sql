-- AirLabs as a live schedule source for the airport-board edge function.

alter table public.airport_board_cache
  drop constraint airport_board_cache_source_check,
  add constraint airport_board_cache_source_check
    check (source in ('aerodatabox', 'airlabs', 'opensky'));
