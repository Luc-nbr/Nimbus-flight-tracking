# Nimbus design system

Graphite cards floating over a darkened satellite map, one orange accent for
everything that means "route", "progress" or "selected", amber for flight
numbers. Geist for text, Geist Mono only for figures and codes. Few boxes:
related lines share one tile, separated by hairlines. Tokens live in
`app/src/styles.css`; places that cannot read CSS variables (MapLibre paint,
canvas icons, Recharts) use the same values from `app/src/lib/palette.ts`.
Components only use the semantic names.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--background` | `#0e0e0f` | app background behind the map |
| `--chrome` | `#0b0b0c` | title bar, icon rail, panel header tile |
| `--card` | `#161617` | panels and floating cards |
| `--muted` | `#202022` | tiles inside a card (`.tile`) |
| `--primary` | `#2a2a2d` | inputs, pills, round icon buttons |
| `--border` / `--divider` | `#3a3a3e` / `#2a2a2d` | edges and separators (used sparingly) |
| `--foreground` | `#f4f4f5` | text |
| `--muted-foreground` | `#9a9aa0` | labels and secondary text (6.9:1 on card) |
| `--accent` | `#ff6b3d` (pilot's choice) | route lines, progress, selected/live card border, primary button. Set per computer in Settings → Appearance (`lib/accent.ts` derives `--accent-strong` and the text colour on it, and recolours map layers and charts) |
| `--highlight` | `#f5b82e` | flight numbers in headers, the route badge between two airports |
| `--good` | `#4ade80` | soft landings, early arrivals |
| `--destructive` / `--caution` | `#ef4444` / `#f59e0b` | aborted flights, hard landings / warnings |
| `--t-vatsim` / `--t-ivao` / `--t-ai` | `#38bdf8` / `#a78bfa` / `#9a9aa0` | traffic source colours (always with a label or legend) |
| `--airport` | `#c58fb4` | aerodrome markers |

Type: Geist (variable) for text and titles; Geist Mono for numbers, times,
airport codes (`.code`, `.tabular`) and pills. Scale 11 / 13.5 / 15 / 20 / 28 px.
Labels are small and sentence case ("Scheduled", "Amsterdam"), never tracked caps.
Radii: 6px pills, 10px tiles, 12px cards in lists, 20px panels.

## Building blocks

- **Panel** (`shell/Panel.tsx`): rounded graphite card with a quiet header
  (eyebrow, title, subtitle) and ghost icon buttons. Body: groups of tiles,
  each group with a plain heading above it (`SectionTitle`).
- **Tile** (`.tile`): `--muted` block, 10px radius. Related lines share one tile
  (label left, value right, hairline between lines) instead of a box each.
- **Pill** (`.pill`): aircraft type, registration, simulator.
- **Flight card** (`components/FlightCard.tsx`): airline monogram and flight
  number, pills on the right; city over a large airport code (IATA when known)
  on both ends; `RouteProgress` between them (orange flown, grey to go, the
  aircraft at the boundary). Live flights carry the orange border.
- **Flight detail** (`pages/FlightDetail.tsx`): amber flight number in the
  header; one route tile (codes, route line, cities, flown and remaining);
  departure and arrival time tiles; Details, Landing, Filed route and Timeline
  groups; one action bar (Follow, Share, Pilot).
- **Banner** (`components/AircraftBanner.tsx`): the flight's chosen screenshot,
  else a Planespotters photo of the registration, as the top of the panel
  (`Panel hero`). The header text sits over its faded top (mostly sky); the
  aircraft stays clear in the middle; the bottom fades out gradually under the
  panel's first data (56 px overlap), so there is no edge where it ends. Never
  cropped left or right (at least 3:2, wider for wider images), so a side-on
  aircraft keeps its nose in view; a 3:2 photo is not cropped at all.
- **Phase bar** (`components/FlightStatusBar.tsx`, `PhaseBar`): under the line
  between the two airports in the route tile, one soft gradient through the
  phase colours: Preflight grey `#9a9aa0`, Taxi amber `#f5b82e`, Takeoff
  orange `#ff7a45`, Climb green `#4ade80`, Cruise sky `#38bdf8`, Descent
  violet `#a78bfa`, Approach pink `#f472b6`, Landed teal `#2dd4bf`. Laid out
  by distance when the planned distance is known (ground phases short at the
  start, climb to T/C, cruise to T/D, approach the last miles), otherwise
  evenly. The flown part bright with a blurred glow under it, the rest at 24%,
  both ends fading out; a dot in the current phase colour marks the aircraft
  (pulsing while live). Thin ticks with tiny "T/C" and "T/D" labels mark the
  top of climb and descent from the SimBrief plan (estimated from the cruise
  level while flying when the plan has none). Below: the phase in its colour
  on the left (red when aborted), "T/C in 42 nm" / "T/D in 180 nm" /
  "120 nm to go" or the cruise level on the right.
- **Airline mark** (`components/FlightBits.tsx`): round monogram coloured per
  airline code, standing in for a logo.

## Map

- Base: Sentinel-2 cloudless 2024 by EOX, darkened (brightness 0.62,
  saturation -0.35), with country borders and place labels from OpenFreeMap
  on top. Labels show one name (English or Latin script); regions, hamlets,
  street and water names are hidden. The map button above `3D` picks the view: Satellite, Dark (graphite chart), Light (daylight chart) or Terrain (shaded relief on the graphite chart); the app's own labels switch to dark text on the light view.
  The EOX mosaic is CC BY-NC-SA 4.0: fine for personal, non-commercial use.
- Airports scale with zoom and size: large airports from zoom 2 (and they give
  way to each other when crowded), medium from 5.5, small from 8; markers grow
  as you zoom in and a large airport is always drawn bigger.
- Status (simulator connected, pilots flying) is a rounded chip with a round
  dot; no square outlined boxes.
- Flight track: solid orange; filed route: dashed light grey; the selected or
  own aircraft white, other Nimbus traffic light grey.

## Checklist before shipping UI

- Text contrast ≥ 4.5:1; meaning never by colour alone (labels next to colours).
- Visible focus on every control; icon-only buttons have `aria-label`.
- One primary (orange) action per panel; destructive actions separated and confirmed.
- Live data shows its age; stale traffic is dropped after 5 minutes.
- Tabular (mono) figures for every number so values do not jump.
