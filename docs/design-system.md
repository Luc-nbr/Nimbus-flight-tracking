# Nimbus design system

Graphite cards floating over a darkened satellite map, one orange accent for
everything that means "route", "progress" or "selected", amber for flight
numbers, and a single monospace face for text and data alike. Tokens live in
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
| `--accent` | `#ff6b3d` | route lines, progress, selected/live card border, primary button |
| `--highlight` | `#f5b82e` | flight numbers in headers, the route badge between two airports |
| `--good` | `#4ade80` | soft landings, early arrivals |
| `--destructive` / `--caution` | `#ef4444` / `#f59e0b` | aborted flights, hard landings / warnings |
| `--t-vatsim` / `--t-ivao` / `--t-ai` | `#38bdf8` / `#a78bfa` / `#9a9aa0` | traffic source colours (always with a label or legend) |
| `--airport` | `#c58fb4` | aerodrome markers |

Type: JetBrains Mono for everything (400/500/600), scale 11 / 13 / 15 / 20 / 30 px.
Labels are small and sentence case ("Scheduled", "Amsterdam"), never tracked caps.
Radii: 6px pills, 10px tiles, 12px cards in lists, 20px panels.

## Building blocks

- **Panel** (`shell/Panel.tsx`): rounded graphite card with a darker header tile
  (eyebrow, title, subtitle) and round icon buttons. Body is a stack of tiles
  with 4px gaps.
- **Tile** (`.tile`): `--muted` block, 10px radius. Readouts are a label on the
  left and the value on the right, or a label over a value (`Stat`).
- **Pill** (`.pill`): aircraft type, registration, simulator.
- **Flight card** (`components/FlightCard.tsx`): airline monogram and flight
  number, pills on the right; city over a large airport code (IATA when known)
  on both ends; `RouteProgress` between them (orange flown, grey to go, the
  aircraft at the boundary). Live flights carry the orange border.
- **Flight detail** (`pages/FlightDetail.tsx`): amber flight number in the
  header; two route tiles with the amber plane badge between them; progress
  tile with flown and remaining distance/time; time tiles; "Flight information"
  tiles; a row of action tiles (Follow, Share, Pilot).
- **Airline mark** (`components/FlightBits.tsx`): round monogram coloured per
  airline code, standing in for a logo.

## Map

- Base: Sentinel-2 cloudless 2024 by EOX, darkened (brightness 0.62,
  saturation -0.35), with country borders and place labels from OpenFreeMap
  on top. The `SAT` switch above `3D` returns to the plain graphite chart.
  The EOX mosaic is CC BY-NC-SA 4.0: fine for personal, non-commercial use.
- Flight track: solid orange; filed route: dashed light grey; the selected or
  own aircraft white, other Nimbus traffic light grey.

## Checklist before shipping UI

- Text contrast ≥ 4.5:1; meaning never by colour alone (labels next to colours).
- Visible focus on every control; icon-only buttons have `aria-label`.
- One primary (orange) action per panel; destructive actions separated and confirmed.
- Live data shows its age; stale traffic is dropped after 5 minutes.
- Tabular (mono) figures for every number so values do not jump.
