# Kronos Flight design system

Deep navy cards floating over a darkened satellite map, one cyan accent for
everything that means "route", "progress" or "selected", amber for flight
numbers. Flat and crisp: depth comes from 1 px borders and small steps in
brightness, never from drop shadows or blur; corners are small (4–8 px).
Geist for text and headings, JetBrains Mono for figures. Few boxes:
related lines share one tile, separated by hairlines. Tokens live in
`app/src/styles.css`; places that cannot read CSS variables (MapLibre paint,
canvas icons, Recharts) use the same values from `app/src/lib/palette.ts`.
Components only use the semantic names.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--background` | `#03080f` | app background behind the map |
| `--chrome` | `#050b12` | title bar, icon rail, panel header tile |
| `--card` | `#070e16` | panels and floating cards |
| `--muted` | `#0f1720` | tiles inside a card (`.tile`), inputs, secondary buttons |
| `--primary` | `#18212b` | pills, pressed tiles, round icon buttons |
| `--border` / `--divider` | `#262f38` / `#1a222b` | 1 px edges of cards, inputs and buttons / separators |
| `--foreground` | `#f7f8fa` | text |
| `--muted-foreground` | `#95a0ab` | labels and secondary text (7.4:1 on card) |
| `--accent` | `#009ed8` (pilot's choice) | route lines, progress, selected/live card border, primary button (dark text on it). Set per computer in Settings → Appearance (`lib/accent.ts` derives `--accent-strong` and the text colour on it, and recolours map layers and charts) |
| `--highlight` | `#f5b82e` | flight numbers in headers, the route badge between two airports |
| `--good` | `#4ade80` | soft landings, early arrivals |
| `--destructive` / `--caution` | `#ef4444` / `#f59e0b` | aborted flights, hard landings / warnings |
| `--t-vatsim` / `--t-ivao` / `--t-ai` | `#38bdf8` / `#a78bfa` / `#95a0ab` | traffic source colours (always with a label or legend) |
| `--airport` | `#c58fb4` | aerodrome markers |

Type: Geist (variable) for text, titles, buttons and large airport codes
(`.display` is medium weight set tight, `.code` semibold); JetBrains Mono for
numbers, times (`.tabular`) and pills. Scale 11 / 13.5 / 15 / 20 / 28 px.
Labels are small and sentence case ("Scheduled", "Amsterdam"), never tracked caps.
Radii: 4px pills and tags (rectangular, not round), 5px buttons and inputs,
6px tiles, 8px panels and cards. Round shapes only for dots, avatars and icon buttons.
Buttons: primary is an accent fill; secondary is `--muted` with a 1 px border.

## Building blocks

- **Panel** (`shell/Panel.tsx`): navy card with a 1 px border and a quiet header
  (eyebrow, title, subtitle) and ghost icon buttons. Body: groups of tiles,
  each group with a plain heading above it (`SectionTitle`).
- **Tile** (`.tile`): `--muted` block, 6px radius. Related lines share one tile
  (label left, value right, hairline between lines) instead of a box each.
- **Pill** (`.pill`): aircraft type, registration, simulator.
- **Flight card** (`components/FlightCard.tsx`): airline monogram and flight
  number, pills on the right; city over a large airport code (IATA when known)
  on both ends; `RouteProgress` between them (accent flown, grey to go, the
  aircraft at the boundary). Live flights carry the accent border.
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
- **Status bar** (`components/FlightStatusBar.tsx`): under the line between
  the two airports in the route tile, a 22px semi-transparent pill in the
  colour of the schedule status (`lib/schedule.ts`): Early sky `#38bdf8`
  (more than 5 min ahead), On time green `#4ade80` (up to 15 min behind),
  Delayed amber `#f59e0b` (up to 45 min), Late red `#ef4444` (beyond); grey
  without a schedule, red when aborted. Fill at 12% with a 22% hairline, the
  flown part at 30% fading softly into the rest. Inside: a dot (pulsing while
  live), the status and the minutes against schedule on the left, the next
  milestone or the phase on the right: the minutes until T/C or T/D at
  the current ground speed ("T/D in 24 min"; the distance without a ground
  speed), "120 nm to go" in the descent. Live flights use an estimated arrival (remaining distance at ground
  speed, otherwise the planned block time); finished flights the block-in
  time. Small notches with "T/C" and "T/D" under the bar mark the top of
  climb and descent from the SimBrief plan (estimated from the cruise level
  while flying when the plan has none).
- **Airline mark** (`components/FlightBits.tsx`): round monogram coloured per
  airline code, standing in for a logo.

## Map

- Base: Sentinel-2 cloudless 2024 by EOX, darkened (brightness 0.62,
  saturation -0.35), with country borders and place labels from OpenFreeMap
  on top. Labels show one name (English or Latin script); regions, hamlets,
  street and water names are hidden. The map button above `3D` picks the view: Satellite, Dark (navy chart), Light (daylight chart) or Terrain (shaded relief on the navy chart); the app's own labels switch to dark text on the light view.
  The EOX mosaic is CC BY-NC-SA 4.0: fine for personal, non-commercial use.
- Airports scale with zoom and size: large airports from zoom 2 (and they give
  way to each other when crowded), medium from 5.5, small from 8; markers grow
  as you zoom in and a large airport is always drawn bigger.
- Status (simulator connected, pilots flying) is a rounded chip with a round
  dot; no square outlined boxes.
- Flight track: solid accent; filed route: dashed light grey; the selected or
  own aircraft white, other Kronos Flight traffic light grey.

## Checklist before shipping UI

- Text contrast ≥ 4.5:1; meaning never by colour alone (labels next to colours).
- Visible focus on every control; icon-only buttons have `aria-label`.
- One primary (accent) action per panel; destructive actions separated and confirmed.
- Live data shows its age; stale traffic is dropped after 5 minutes.
- Tabular (mono) figures for every number so values do not jump.

## Website (kronosflight.nl)

`website/` still has the app's earlier graphite and blue and wider type: headings
in **Lexend Exa**, text in **Lexend**, figures in **JetBrains Mono**. Hero: a
canvas globe of land dots (Natural Earth 110m, `scripts/land-dots.mjs`) with
lifted great-circle routes and glowing aircraft, draggable, still under
reduced motion; floating glass cards (live flight, landing rate, friend)
around it. Sections reveal on scroll (`.reveal` → `.in`), feature cards have
small live demos (phase rail, landing gauge, SimBrief route typing,
screenshots, traffic drifting along paths, leaderboard bars). Product shots use
the dark vector basemap only (no satellite imagery or route data on public
pages).

## Phones (web companion)

Below 768px the sidebar becomes a bottom tab bar, panels span the width as a
sheet from 30% down (the map stays visible above), the title bar drops search
and clock, and map fits keep routes in the visible top part.

## Settings

A wide panel (860px) with the sections on the left (label and a one-line
hint, the chosen one on `panel-3`) and the section on the right; on a phone
the sections become a scrolling row of pill tabs. Inside, settings are rows
in grouped tiles (`Group` / `Row` in `pages/settings/controls.tsx`): label
and hint on the left, the control on the right. Controls: a switch
(`Toggle`, accent when on), a segmented choice (`Segmented`), status pills
(`StatusPill`: good, muted, warn, accent). Third-party services are
`ConnectionCard`s with a coloured monogram (not their logos), a status pill
and their settings below a hairline.

Colour wheel (`components/ColorWheel.tsx`): a 168px disc, hue around it
(conic gradient, red at the top, clockwise) and saturation from the white
centre to the edge, darkened by the brightness slider below; a white-ringed
marker shows the colour. Next to it a hex field (with a swatch; red border and
hint while the code is invalid). Arrow keys move hue and saturation.

## Logo and brand colour

The mark (`brand/logo-mark.svg`, `components/Logo.tsx`) is a cloud of three
circles on a flat base with an aircraft cut out of it, climbing to the right,
filled with a blue-to-cyan gradient (`#60a5fa` → `#22d3ee`). It is a fixed
brand colour, not the pilot's accent. App icon: the mark on a rounded navy
tile (`#0d1a36` → `#060a14`), `brand/app-icon.svg`; the Tauri icons are
generated from `brand/app-icon-1024.png` with `npx tauri icon`.
The default accent in the app is cyan `#009ed8` (strong `#3fbcf0`, dark navy
text on it); the website still uses blue `#3b82f6`. Pilots can still pick
their own accent.

## Light theme

Settings → Appearance → Theme: dark (default), light or system. The light
values live under `:root[data-theme="light"]` in `styles.css` (white cards
on `#eef1f5`, text `#12151b`, muted `#5a6372`, darker amber/green/red so they
read on white). Hairlines use `border-hair` / `border-hair-strong` /
`divide-hair` (white at 6–14% on dark, slate at 8–16% on light), never fixed
white transparency; text over banner photos stays white. Status text in the
status bar is darkened on light (`--status-shade`). Switching theme also
swaps a dark map for the light one and back; satellite and terrain stay.

Website tour (`home/ScrollStory.tsx`): below the hero a pinned section
(about 6 screens of scroll) plays the promo animation as you scroll; the
scroll position is the timeline, so scrolling back plays it backwards. Four
scenes: the app screen tilting in ("It logs itself"), the flight profile
drawing with the aircraft, T/C, T/D and the status pill (SimBrief), the
landing gauge and counter, and the team leaderboard. Step buttons (Track,
Plan, Land, Compete) show progress and jump to a scene. The hero reacts too:
text rises and fades, the globe grows and turns, the floating cards move at
different speeds. With reduced motion nothing is pinned or moved: the scenes
are stacked, finished. After the companion section, "Dark or light" compares
the same flight in both themes with a draggable divider.

Website themes: dark and light, following the visitor's system setting
unless they pick one (sun/moon button in the menu; System / Light / Dark in
the footer; `shared/theme.ts`, stored as `kronos.site-theme`). An inline
script in each page's head sets `data-theme` before the first paint. Light
values in `website/src/styles.css`; lines and fills use `border-hair`,
`bg-fill` and friends, never fixed white transparency; app screenshots swap
with `.only-dark` / `.only-light`; the globe redraws with a pale sphere and
dark land dots.
