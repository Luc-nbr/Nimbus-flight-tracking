# GitHub description

## Repository "About" (short description)

> Free flight tracker for MSFS 2020/2024 and X-Plane 11/12: automatic logbook, landing analysis, live map with VATSIM/IVAO, SimBrief, receipt printer and Stream Deck. Tauri 2 + Rust + React.

**Topics:** `flight-simulator` `msfs` `msfs2024` `x-plane` `flight-tracker` `simbrief` `vatsim` `ivao` `tauri` `rust` `react` `maplibre` `supabase` `stream-deck` `escpos`

---

## Release notes / README section

# ✈️ Kronos Flight

**Free flight tracking for Microsoft Flight Simulator 2020/2024 and X-Plane 11/12.**
Start your simulator and fly. Kronos Flight records every flight by itself, shows it live on a world map and keeps your logbook, landing analysis, screenshots and statistics. There is no premium tier.

Desktop app (Tauri 2, Rust + React) for Windows, macOS and Linux, with a web companion for any browser or phone. MSFS needs Windows; X-Plane works everywhere.

## ✨ What's new

### 🎨 A fresh look
- A **new design**:
  - a dark frame around a light workspace, with white cards and big round corners;
  - pill-shaped buttons and tabs;
  - lime and lavender accents;
  - the Poppins typeface.
- **Light and dark** themes, or follow Windows. The map has a matching light chart.
- **Compact flight cards** in the logbook:
  - callsign and flight number;
  - route with ICAO/IATA codes;
  - block time and early or late;
  - landing rate;
  - aircraft type and registration;
  - simulator tag.
- **Sort your logbook** by newest, oldest, longest time, longest distance or best landing.

### 🛫 Smarter flight tracking
- **Pause on a simulator crash.** If the sim closes or crashes mid-flight, the flight is paused. Load it again and tracking carries on where you left off.
- **Teleport detection.** Slewing, teleporting or loading another flight ends the flight where it was: completed if you had landed, aborted otherwise.
- **Your choice when flights start and end:**
  - start automatically on engine start or taxi, or as soon as the sim connects (cold & dark, so boarding time counts too);
  - end automatically at the gate, or end it yourself.
- **Hold to end a flight.** The End button fills while you hold it, so a stray click can't end a long flight. Prefer one click? Switch it in Settings.
- **Replay at 1× to 1024×**, with an elapsed/total clock.
- **Altitude-coloured track** on the flight detail map.
- **Early / On time / Delayed / Late** on every flight, against the SimBrief schedule.

### 🗺️ SimBrief planned flights
- Link SimBrief and your **planned flight shows before you fly**:
  - the route on the map;
  - callsign and scheduled block times;
  - SID/STAR, runways and the approach (ILS frequency and course);
  - a clear "not active yet: start your simulator" notice.
- **Automatic attach.** The latest plan is attached when you start flying from its departure airport, or import it by hand at any time.
- **Top of climb and top of descent** from the plan, shown live as "T/C in X min" and "T/D in X min".

### 🧾 Receipt printer (80 mm), with SimBrief papers per phase of flight
- Print your **flight papers** on a thermal receipt printer (ESC/POS), with the **airline logo** on top:
  - OFP summary;
  - loadsheet;
  - takeoff performance;
  - departure ATIS;
  - arrival ATIS;
  - landing and runway analysis.
- Papers are grouped **per phase**: *Preflight* (OFP and loadsheet), *Departure* (ATIS and takeoff) and *Arrival* (ATIS and landing).
- **Auto-print** each phase's papers when the flight reaches it, once per flight.
- **Print styles:**
  - six presets: *Clear*, *Airline*, *ACARS*, *Large print*, *Black bars* and *Classic*;
  - eight options to fine-tune them;
  - a live preview of the slip before you print.
- **Printers:** any printer installed in Windows, or one on the network. Drop your own airline logos in a folder and they are used automatically.

### 🎛️ Stream Deck plugin
- Bundled with the app and installed with one click from Settings.
- Keys to:
  - **print** a document, a phase pack or everything;
  - **reload SimBrief**;
  - **start a flight**;
  - **show the live status** (phase, plan, printer).
- Talks to the app over a local API on `127.0.0.1` only. Browsers are refused, so no web page can print or start flights.

### 🖥️ Desktop app
- **Runs in the tray.** Closing the window keeps tracking next to the clock; quit from the tray icon.
- **Start with Windows**, straight into the tray, ready for your next flight.
- **Single instance:** opening it again brings the running window to the front.
- **Log file** with one-click open, for bug reports.
- **Signed updates** that ask before they install.
- **First-run wizard:** simulator, SimBrief, screenshot folders, units, time and theme. Every step can be skipped.

## 📋 Everything Kronos Flight does

**Tracking**
- MSFS through a pure-Rust SimConnect client, with no SDK or DLL needed (also MSFS on another PC over TCP). X-Plane through its built-in UDP interface, with no plugin.
- **Phase detection:** pushback, taxi, takeoff, climb, cruise, descent, approach, landing and parking.
- **Recorded automatically:** block times, distance, fuel, max altitude, and the landing (rate, G, pitch, bank, speed, bounces, go-arounds).
- **Offline-safe:** data is queued on disk and uploaded when the network is back.
- **Demo flight** to try everything without a simulator.

**Live map**
- Your aircraft, other Kronos Flight pilots, **VATSIM** and **IVAO** traffic, and **AI traffic from your sim**, including SayIntentions.AI.
- **Online ATIS and controllers** per airport.
- **Map styles:** satellite, light, dark and terrain.
- **3D view:** terrain and your flight path as a curtain at altitude.
- **Airport diagrams:** runways with numbers and lights, taxiways with centre lines and letters, aprons and gates.
- **Tile cache**, so the map loads fast and keeps working offline.

**Logbook and flights**
- **Flight detail:** altitude and speed profile, replay with chase cam, SimBrief plan, screenshots and banner photo (your own screenshot, or the aircraft by registration from Planespotters.net, credited).
- **Screenshots:**
  - detected from Game Bar, Windows, Steam and X-Plane folders;
  - pinned on the map where you took them;
  - nothing is uploaded without asking.
- **Import and export:** JSON or CSV, with duplicates skipped.

**Planning**
- SimBrief import.
- A **personal flight roster** generated from real scheduled routes: daily, trips or keep flying on.
- **Real-world airport boards:** departures and arrivals with gates, delays and status.

**Community**
- Friends, teams with invite codes and a feed.
- **Leaderboards** for hours, distance, flights and landing rate.
- **Pilot profiles** with VATSIM and IVAO IDs.
- **Statistics:** records, countries, streaks, landing grades and airport ranks from *Newcomer* to *Legend*.

**Accounts**
- **Sign-in:** email, Google or Discord.
- Password reset and full account deletion.
- **Web companion** at kronosflight.nl/app: follow a flight live from any browser or phone.

**Make it yours**
- **Units:** ft/m, nm/km/mi, kt/km/h/mph, ft/min or m/s, kg/lb.
- UTC or local time.
- Accent colour (colour wheel or hex) and aircraft colour.
- Reduce motion.

## ⬇️ Download

Get the installer from the [latest release](../../releases/latest): Windows (.exe / .msi), macOS (.dmg) and Linux (AppImage, .deb, .rpm).

## 🛠️ Built with

Rust · Tauri 2 · React 19 · TypeScript · Vite · Tailwind CSS v4 · MapLibre GL · Recharts · Supabase (Postgres with row level security, Auth, Edge Functions)

Map data © OpenFreeMap / OpenStreetMap contributors · Terrain: AWS Terrain Tiles · Airports: OurAirports · Traffic: VATSIM and IVAO public feeds
