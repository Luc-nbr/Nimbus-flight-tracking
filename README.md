# Kronos Flight

Free flight tracking for Microsoft Flight Simulator 2020/2024 and X-Plane 11/12.
A desktop app (Tauri 2, Rust + React) that records every flight automatically
and shows it on a live world map, with a logbook, landing analysis, replays,
3D view, screenshots, statistics, online traffic and real-world airport boards.
Accounts and data live in Supabase.

## What it does

- **Automatic tracking**: start your sim; Kronos Flight detects pushback, taxi,
  takeoff, climb, cruise, descent, approach, landing and parking. Block times,
  distance, fuel, max altitude and touchdown analysis (rate, G, pitch, bank,
  speed, bounces, go-arounds) are recorded without pressing anything.
- **Simulators**: MSFS through a pure-Rust SimConnect client (no SDK or DLL),
  X-Plane through its built-in UDP interface (no plugin). A demo flight lets
  you try everything without a sim.
- **Live map**: your own aircraft, other Kronos Flight pilots, **VATSIM** and **IVAO**
  traffic, and **AI traffic from your simulator** (including SayIntentions.AI
  traffic, which is detected and labelled). Each layer shows its count and
  data age.
- **Flights**: logbook as flight strips, routes as great circles, flight detail
  with altitude/speed profile, replay slider, chase cam and SimBrief plan.
- **3D**: right-drag (or Ctrl-drag, or two fingers) tilts and rotates the map,
  and tilting switches to 3D: terrain, globe, and the flight path as a curtain
  at altitude, coloured by altitude with a crisp top edge. Heights are
  exaggerated when zoomed out (up to 28×) so climb, cruise and descent read at
  a glance; close in they are true to scale. The **3D** button above the zoom
  controls switches back to the flat map.
- **Airport diagrams**: zoom in on an airport for an airport chart: runways
  with their numbers and dashed centre line, taxiways with yellow centre lines
  and letters, aprons and gate numbers (from OpenStreetMap, on every map view).
- **Screenshots**: add screenshots to a flight; they are pinned on the map
  where you took them (matched by time) and shown in a viewer. The desktop
  app also spots screenshots taken during your flight (Xbox Game Bar
  captures, Windows Screenshots, Steam screenshots of MSFS 2020/2024 and
  X-Plane 11/12, X-Plane's `Output/screenshots`, plus folders you add in
  Settings) and asks whether to add them; nothing is uploaded without that.
- **Map views**: Satellite, Dark, Light and Terrain from the map button above
  **3D**. Airports scale with the zoom: zoomed out only the large ones.
  Satellite uses Sentinel-2 zoomed out and sharp MapTiler imagery from zoom 11
  when `VITE_MAPTILER_KEY` is set (free key at maptiler.com, non-commercial).
- **Friends and teams**: send friend requests from a pilot's page; start a
  team and share its invite code. Friends see each other's public flights,
  team mates all of each other's flights (and screenshots). Leaderboards for
  hours, distance, flights and landing rate (ft/min at touchdown, measured
  from the simulator on every landing), all time, 30 or 7 days.
- **Airports**: *My flights* shows your flights there and your rank at that
  airport (Newcomer after your first flight, up to Legend at 100);
  *Scheduled flights* shows the route network and live boards.
- **Statistics**: records, countries with flags, your airports with ranks,
  time of day, day of week, streaks, landing grades and favourites.
- **Banner**: every flight can show a banner: one of its own screenshots
  (pick it with *Use as banner* in the screenshot viewer), or else a photo of
  that very aircraft by registration from Planespotters.net (photographer
  credited, linked).
- **Live flight**: the panel has *Flight* and *Screenshots*; screenshots taken
  while the flight is active show up there to add with one click.
- **Your colour**: pick the accent colour (RGB) in Settings.
- **Airports**: click an airport for real-world departures and arrivals
  (flight number, airline, aircraft, registration, terminal, gate, status,
  delays) plus who is flying there on Kronos Flight and VATSIM.
- **Community**: follow pilots, feed, smoothest landings, profiles, CSV export.
- **Offline-safe uploads**: data is queued on disk and sent when the network
  (or the app) is back.

Design decisions are documented in [docs/design-system.md](docs/design-system.md).

## Repository layout

| Path | What |
| --- | --- |
| `crates/nimbus-core` | Rust tracking engine: flight recorder, MSFS SimConnect client, X-Plane UDP, demo replay, SimBrief, SayIntentions detection, Supabase upload queue, `nimbus-headless` CLI |
| `app/src-tauri` | Tauri 2 shell: commands and events between the UI and the tracker |
| `app/src` | React UI (Vite, Tailwind v4, MapLibre, Recharts); also the web companion |
| `website` | kronosflight.nl: landing page, download page, privacy page (Vite, React, Tailwind v4) |
| `scripts/build-web.mjs` | Builds the website with the web companion under `/app/` |
| `.github/workflows` | `website.yml` publishes the site on GitHub Pages; `release.yml` builds the installers on a version tag |
| `supabase/migrations` | Database schema, row level security, storage bucket, cron jobs |
| `supabase/functions/airport-board` | Edge function for real-world airport boards (cached) |
| `supabase/tests` | Row level security checks |
| `scripts/seed-airports.mjs` | Loads ~72,000 airports from OurAirports (public domain) |

## 1. Set up Supabase

1. Create a project at [supabase.com](https://supabase.com) (the free tier is enough).
2. Link it and push the schema:

   ```bash
   npx supabase login
   ```

   ```bash
   npx supabase link --project-ref <your-project-ref>
   ```

   ```bash
   npx supabase db push
   ```

3. Load the airport database (uses the service role key once, on your machine):

   ```bash
   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service role key> npm run db:seed-airports
   ```

   Route network (the **Routes** tab on every airport: all destinations with
   airlines, distance and flight time) comes from
   [airline-route-data](https://github.com/Jonty/airline-route-data). The
   database refreshes it itself every Monday (pg_cron, `nimbus-sync-routes`);
   fill it the first time in the SQL editor:

   ```sql
   select private.sync_routes();
   ```

   That data set states no licence; Kronos Flight uses it for personal use only.

4. Auth settings (Dashboard → Authentication):
   - Email sign-up is used. With **Confirm email** on, pilots click the link in
     the email and then sign in in the app. Set **Site URL** to any page you
     control (the confirmation itself happens at Supabase).
5. Airport boards (optional, every source is optional):
   - **AirLabs** (live schedules for the next ~10 hours; free plan available,
     gates and terminals when your plan includes them): get a key on
     [airlabs.co](https://airlabs.co).
   - **AeroDataBox** (live schedules with gates and aircraft, 12 hours in one
     request): get a key on
     [RapidAPI](https://rapidapi.com/aedbx-aedbx/api/aerodatabox). Used for large
     airports, and for others whose list does not fit in one AirLabs answer. The
     free plan is for non-commercial use, asks for a visible link to AeroDataBox
     (the board has one), and its data may be kept for 7 days at most.
   - **OpenSky Network** (free, flights flown yesterday): create an API client
     on your OpenSky account page. OpenSky may block requests from cloud
     providers such as AWS, where Supabase Edge Functions run; if the
     "Yesterday" tab reports a timeout, leave these secrets out.

   ```bash
   npx supabase secrets set AIRLABS_API_KEY=<key>
   ```

   Other secrets the function reads: `AERODATABOX_API_KEY`,
   `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET`, and the tuning values
   `AIRLABS_MONTHLY_LIMIT` (most requests in 31 days, default 950),
   `AERODATABOX_MONTHLY_LIMIT` (most boards in 31 days, default 190; a board
   costs 2 of the free plan's 400 units),
   `AIRLABS_TTL_MINUTES` (the pace of new look-ups per airport, default 120), `AIRLABS_LIMIT` (results
   per request, default 50, the free plan's maximum), `AIRLABS_MAX_PAGES`
   (pages per direction per refresh, default 1; the free plan answers further
   pages with nothing, with a paid plan use 6), `AIRLABS_MIN_UPCOMING` (stop
   paging once this many upcoming flights are in, default 20) and
   `AIRPORT_BOARD_TIMEOUT_MS` (time limit per upstream call, default 8000).

   The function never makes more requests than these limits: at most a twelfth
   in one day and a quarter in a week, so a busy day cannot use them all
   (`api_spend`). Every flight it gets is kept in `seen_flights`, for both
   airports (from AirLabs for good, from AeroDataBox for 7 days), and `board_coverage` remembers which hours are known. A board
   shows the live flights and, for hours not asked about today, what flew then on
   the same weekday in the last four weeks ("Usual time"). New requests go only to
   hours that are not known yet, so boards need fewer of them every week.
   How much is spent: `select * from api_spend order by day desc;` in the SQL editor.

   These tables come from `20261225200000_seen_flights.sql` and
   `20261226100000_two_board_sources.sql`. Run these migrations before you deploy
   the function, and deploy it before you set `AERODATABOX_API_KEY`.

   ```bash
   npx supabase functions deploy airport-board
   ```

   Results are cached per airport (OpenSky 6 h; the live sources
   as above), so all pilots share the same calls.

## 2. Build the app

Requirements: [Rust](https://rustup.rs), Node.js 20+, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
(on Windows: WebView2 and the MSVC build tools).

```bash
cp app/.env.example app/.env
```

Fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (Project Settings → API).
The anon/publishable key is public by design; row level security protects the data.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run build
```

`npm run build` produces the installer in `target/release/bundle/`.

## 3. Fly

- **MSFS**: start the sim with Kronos Flight open; it connects automatically.
  For MSFS on another PC, enable SimConnect over TCP there and enter its
  address under Settings → Simulator.
- **X-Plane**: nothing to configure; Kronos Flight talks to UDP port 49000.
- **SimBrief**: add your SimBrief username under Settings → Connections (or on the Plan page). "Use for my next
  flight" imports your latest plan and keeps it for the next flight; during a
  flight, "Attach to current flight" (or "Import from SimBrief" in the live
  panel) puts it on the flight in progress. Without an import, the latest plan
  is still attached automatically when you start flying from its departure
  airport. The plan gives the callsign, registration, route, scheduled times
  for early/late, the cruise level and the expected top of climb and top of
  descent shown under the status bar. The status bar shows early, on time,
  delayed or late against the scheduled arrival.
- **SayIntentions.AI**: if it runs, its AI traffic appears in the "Sim AI"
  layer, labelled as SayIntentions.

## Settings

Settings has seven sections (`/settings/<section>`; tabs on a phone):

- **Account**: pilot name, display name, home airport, bio, public profile;
  email, password, sign out, delete account.
- **Preferences** (remembered on this device): units for altitude (ft/m),
  distance (nm/km/mi), speed (kt/km/h/mph), vertical speed and landing rate
  (ft/min, m/s) and weight (kg/lb); times in UTC or local time; follow my
  aircraft by default; which traffic layers show; 3D terrain; new flights
  public or private. Data is stored in aviation units and converted for
  display (`lib/units.ts`).
- **Appearance**: theme (dark, light or follow the system), accent colour (colour wheel for hue and saturation, a
  brightness slider, or a hex code), map style, reduce motion.
- **Connections**: SimBrief (username, test, automatic attach), Navigraph
  (plans through SimBrief; Navigraph sign-in itself needs a Navigraph
  developer key and is not available yet), SayIntentions.AI (detection
  status and its traffic), VATSIM CID and IVAO VID (shown on the profile,
  linked to the networks' statistics, plus their traffic layers),
  Planespotters.net photos on/off.
- **Simulator** (desktop app): connection status, which simulator, X-Plane
  and remote MSFS addresses, screenshot detection and folders.
- **Data**: export everything as JSON (flights with events and optionally
  their tracks, profile, preferences) or the logbook as CSV; import a Kronos
  Flight JSON export (also into another account) or a CSV logbook (our
  columns or common ones like date, from, to, aircraft, registration).
  Flights already in the logbook are skipped; imported CSV flights are
  marked "Imported from a CSV logbook" (`lib/dataio.ts`).
- **About**: version, update check against the latest GitHub release, links,
  diagnostic info to copy, reset preferences, data sources and credits.

## 4. Website, web companion and accounts

kronosflight.nl is the `website/` folder plus the app built for the browser
under `/app/` (the **web companion**): sign in from any browser or phone to
follow a flight live, browse the logbook, or open a flight someone shared.
Tracking itself needs the desktop app. On a phone the companion uses a bottom
tab bar and a sheet under the map.

Accounts are Supabase Auth: email and password, **Google** or **Discord**.
In the browser the provider page redirects back to the web companion; the
desktop app opens it in the system browser and receives the code on
`http://127.0.0.1:53682/auth/callback` (a one-shot local listener,
`src-tauri/src/oauth.rs`, PKCE). New Google/Discord pilots get a pilot name,
display name and avatar from the provider and confirm the name once.
To switch the providers on: create an OAuth client at Google Cloud
(APIs & Services → Credentials → OAuth client ID, type Web application) and
an application at the Discord Developer Portal (OAuth2), both with the
redirect URI `https://<project>.supabase.co/auth/v1/callback`, then enter
their client ID and secret in Supabase → Authentication → Sign In / Providers. The app and the web
companion offer sign up, sign in, **forgot password** (the email link opens
the web companion, which asks for a new password), changing email and
password, and **deleting the account** (Settings → Account; screenshots are
removed through the Storage API, then `delete_my_account()` removes the user
and everything that cascades from it).

```bash
npm run web          # website dev server (http://localhost:5173)
VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=… npm run build:web   # → website/dist
```

**Publishing (GitHub Pages):** in the repository settings, Pages → Source:
GitHub Actions and Custom domain: `kronosflight.nl`. At the domain registrar,
point `kronosflight.nl` at GitHub Pages (A records 185.199.108.153,
185.199.109.153, 185.199.110.153, 185.199.111.153) and `www` (CNAME) at
`luc-nbr.github.io`. Every push to `main` that touches the site or the app UI
redeploys it. Any static host works too: upload `website/dist`.

**Downloads:** push a version tag (`git tag v0.1.0 && git push origin v0.1.0`).
`release.yml` builds Windows (.exe, .msi), macOS (universal .dmg) and Linux
(AppImage, .deb, .rpm) installers into a GitHub release; the download page
reads the latest release from the GitHub API and offers the right file.

**Supabase Auth settings:** Site URL `https://kronosflight.nl/app/`, redirect
URLs `https://kronosflight.nl/**`. The built-in email service sends only a few
emails per hour; set up custom SMTP (Authentication → Emails) before launch.

## Development and tests

Local Supabase (Docker):

```bash
npx supabase start
```

```bash
npm run db:reset
```

Tests:

```bash
cargo test --workspace
```

```bash
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/rls_test.sql
```

```bash
node --import tsx --test supabase/functions/airport-board/test/normalize.test.ts supabase/functions/airport-board/test/pages.test.ts supabase/functions/airport-board/test/timetable.test.ts
```

```bash
npm run typecheck -w app
```

Fly a demo flight into any Supabase project from the terminal (great for testing):

```bash
cargo run -p nimbus-core --bin nimbus-headless -- --url <supabase url> --key <anon key> --email <email> --password <password> --sim replay --speed 50 --from EHAM --to LFPG
```

The SimConnect encoder is checked byte-for-byte against node-simconnect; the
fixtures are regenerated with
`crates/nimbus-core/tests/fixtures/generate_simconnect_packets.cjs`.

## Data sources and credits

Map tiles: [OpenFreeMap](https://openfreemap.org) / OpenStreetMap contributors.
Terrain: AWS Terrain Tiles. Airports: [OurAirports](https://ourairports.com) (public domain).
Flight numbers per route: [Virtual Radar Server Standing Data](https://github.com/vradarserver/standing-data) (CC0).
Online traffic: VATSIM and IVAO public data feeds. Airport boards: AirLabs, AeroDataBox, OpenSky Network.
