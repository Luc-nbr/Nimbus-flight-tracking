# Kronos Flight: hoe de app is opgebouwd

Stand: 18 december 2026. Dit document beschrijft de opbouw van de repository en de desktop-app, en eindigt met een stappenplan om een andere Tauri-app in deze app op te nemen.

## In één oogopslag

```
┌──────────────────────── Tauri-venster "main" (WebView2) ────────────────────────┐
│  React 19 + Vite + Tailwind v4  (app/src)                                       │
│  Router (HashRouter) · React Query · Supabase-client · MapLibre-kaart           │
│        │ invoke("…")                       ▲ events "tracker://status" e.d.     │
└────────┼───────────────────────────────────┼────────────────────────────────────┘
         ▼                                   │
┌──────────────────────── Rust: app/src-tauri (crate "nimbus") ───────────────────┐
│  lib.rs: commands, plugins, tray, venstergedrag, AppState                       │
│        │                                                                         │
│        ▼                                                                         │
│  crates/nimbus-core: Tracker (SimConnect / X-Plane → vluchten → upload),         │
│  receipts (bonprinter), local_api (HTTP op 127.0.0.1:47815), SimBrief, …         │
└─────────────────────────────────────────────────────────────────────────────────┘
         │ HTTPS (REST + auth)                       ▲ HTTP 127.0.0.1:47815
         ▼                                           │
   Supabase (Postgres + RLS, edge function)     Stream Deck-plugin (streamdeck/)
```

- De **UI** draait in de webview en praat met **Supabase** voor alles wat met accounts, vluchten, teams en vrienden te maken heeft.
- De **Rust-kant** doet wat een browser niet kan: verbinding met de simulator, vluchtdetectie, uploaden met een offline wachtrij, printen, bestanden lezen, de tray en automatisch opstarten.
- De UI geeft de Supabase-sessie door aan Rust (`set_session`), zodat de tracker zelf kan uploaden, ook als het venster verborgen in de tray staat.

## Repository-indeling

| Map | Wat | Taal / tooling |
| --- | --- | --- |
| `app/` | De desktop-app: frontend in `app/src`, Tauri-schil in `app/src-tauri` | npm-workspace `@nimbus/app` |
| `crates/nimbus-core/` | De tracking-engine zonder GUI, ook bruikbaar als losse binary (`nimbus-headless`) | Rust-library |
| `supabase/` | Database-migraties, RLS-test, edge function `airport-board`, `config.jsonc` | SQL, Deno/TS |
| `streamdeck/` | Stream Deck-plugin die de lokale API aanroept; wordt meegebundeld als resource | npm-workspace, TS |
| `website/` | kronosflight.nl (statisch, Vite) plus de web-companion (de app zelf onder `/app/`) | npm-workspace |
| `scripts/` | `build-web.mjs` (website + companion), `seed-airports.mjs` | Node |
| `.github/workflows/` | `release.yml` (getekende installer + updater-JSON), `website.yml` | GitHub Actions |
| `docs/` | `HANDOFF.md` (stand van zaken), `design-system.md` (tokens en componenten), dit bestand | |
| `brand/`, `marketing/`, `release/` | Logo's, beeldmateriaal, releasebestanden | |

Workspaces:

- **Cargo** (`Cargo.toml` in de root): leden `crates/nimbus-core` en `app/src-tauri`. Gedeelde versies van tokio, serde, reqwest (rustls), chrono, uuid en anyhow staan onder `[workspace.dependencies]`. Release-profiel: LTO, `codegen-units = 1`, `strip`.
- **npm** (`package.json` in de root): workspaces `app`, `website` en `streamdeck`.

Handige root-scripts:

| Script | Wat het doet |
| --- | --- |
| `npm run dev` | Tauri dev; start Vite op poort 1420 en pakt eerst de Stream Deck-plugin in |
| `npm run ui` | Alleen de frontend in de browser, zonder Rust |
| `npm run build` | Getekende release-build (zie "Bouwen en releasen") |
| `npm test` | `cargo test --workspace` plus typechecks van app, website en streamdeck |

> In de root staan twee lege bestanden, `PlanProcedures.tsx` en `styles.css` (0 bytes), die per ongeluk zijn aangemaakt. Ze doen niets en kunnen weg.

## Tauri-schil: `app/src-tauri`

### Configuratie (`tauri.conf.json`)

- `productName` "Kronos Flight", `mainBinaryName` "nimbus", **`identifier` `app.nimbus.tracker`**. De identifier bepaalt de datamap en de updater-koppeling; verander hem niet.
- Eén venster, label **`main`**: 1440×900, minimaal 1024×640, `decorations: false`. De titelbalk tekent de app zelf, inclusief de knoppen voor minimaliseren, maximaliseren en sluiten.
- Dev: `devUrl` http://localhost:1420. `beforeDevCommand` en `beforeBuildCommand` pakken eerst de Stream Deck-plugin in.
- `bundle.resources`: het `.streamDeckPlugin`-bestand. `createUpdaterArtifacts: true`.
- Updater-plugin: publieke minisign-sleutel, endpoint `latest.json` op GitHub Releases, Windows-installmode `passive`.
- `security.csp` staat op `null`.

### Capabilities (`capabilities/default.json`)

Alleen voor het venster `main`:

- `core:default` en de vensterrechten voor minimaliseren, maximaliseren, sluiten en slepen;
- `opener:default`, `dialog:default`, `updater:default`;
- `process:allow-restart`.

Eigen commands hebben geen aparte permission nodig, want ze zijn geregistreerd in `generate_handler!`.

### Rust-crate `nimbus` (`src/`)

| Bestand | Inhoud |
| --- | --- |
| `main.rs` | Roept alleen `nimbus_lib::run()` aan |
| `lib.rs` | Alle commands, plugin-registratie, `setup`, venster- en afsluitgedrag |
| `shell.rs` | Tray-icoon en -menu, `app.json` (sluiten naar tray, starten met Windows), logbestand met rotatie bij 2 MB, `show_main` |
| `oauth.rs` | Loopback-server op 127.0.0.1 voor Google- en Discord-login via de browser |

**Plugins**, in deze volgorde (single-instance moet de eerste zijn):

1. `single_instance`: een tweede start toont het bestaande venster;
2. `autostart`: start met het argument `--minimized`;
3. `opener`;
4. `dialog`;
5. `updater`;
6. `process`.

**State** (via `app.manage`):

- `AppState { tracker: Tracker, settings_path, printing: Arc<Printing> }`;
- `Arc<Shell>`;
- `oauth::OAuthLoopback`.

**Wat `setup` doet:**

1. Leest `settings.json` en start `Tracker::start(...)` binnen de async-runtime.
2. Laadt de shell, bouwt de tray en verbergt het venster als de app met `--minimized` is gestart.
3. Doorgeefluik voor events:
   - `tracker.watch_status()` wordt uitgezonden als **`tracker://status`**;
   - logregels worden **`tracker://log`** en gaan ook naar het logbestand.
4. Printen:
   - `Printing::load`;
   - `auto_print`, dat bij elke nieuwe vluchtfase automatisch de bonnen print;
   - de lokale API (`local_api::serve`) op **127.0.0.1:47815**.
   - Printjobs worden als **`printer://job`** naar de UI gestuurd.

**Venster en afsluiten:**

- `CloseRequested` op `main` verbergt het venster naar de tray als dat is ingesteld.
- Bij `RunEvent::Exit` sluit `tracker.shutdown()` de lopende vlucht netjes af en worden uploads nog afgerond.

**Commands** (namen zoals de frontend ze aanroept):

| Groep | Commands |
| --- | --- |
| Tracker | `tracker_status`, `set_session`, `clear_session`, `get_settings`, `save_settings`, `start_demo`, `stop_demo`, `start_flight`, `end_flight`, `set_paused` (actieve pauze in MSFS via `PAUSE_SET`, pauze in X-Plane; de companion vraagt erom via de tabel `remote_commands`, zie `lib/pause.ts`) |
| SimBrief | `fetch_simbrief`, `import_simbrief` (via Rust, omdat SimBrief geen CORS-headers stuurt) |
| Inloggen | `oauth_start`, `oauth_finish` |
| Screenshots | `screenshot_folders`, `find_screenshots`, `read_screenshot` (leest alleen uit bewaakte mappen) |
| Printer | `printer_settings`, `printer_save_settings`, `printer_set_simbrief`, `printer_list`, `printer_preview`, `printer_print`, `printer_sample`, `printer_print_sample`, `printer_test`, `printer_open_logos`, `streamdeck_install` |
| Desktop | `app_settings`, `app_save_settings`, `open_log_file`, `app_log` (regels van het venster, `lib/log.ts`), `save_log_report` (alles voor een foutmelding in één bestand), `bug_report` (gegevens en log voor een bugreport; gaat via `lib/bugReport.ts` naar de tabel `bug_reports`, te lezen met `scripts/bug-reports.mjs`), `save_text_file` |
| Cabin PA (`omroep.rs`) | `omroep_load_config`, `omroep_save_config`, `omroep_import_sound`, `omroep_read_sound`, `omroep_delete_sound`, `omroep_open_folder`, `omroep_reset_flight`, `omroep_phase`, `omroep_joy_devices`. Events: `omroep://trigger`, `omroep://telemetry`, `omroep://joy-devices`, `omroep://joy-button` |

### Bestanden op schijf

Deze staan in de app-datamap `%APPDATA%\app.nimbus.tracker\`:

| Bestand | Van |
| --- | --- |
| `settings.json` | `TrackerSettings`: simulatorbron, adressen, automatisch starten, beëindigen en pauzeren, screenshot-mappen |
| `upload-queue.json` | Offline wachtrij van de uploader |
| `printer.json` | Printerinstellingen en bonstijl |
| `app.json` | Shell: sluiten naar tray, starten met Windows |
| `logs/kronos-flight.log` (+ `.old`) | Logbestand |
| `omroep/config.json`, `omroep/sounds/` | Cabin PA: omroepen (ook per dagdeel), profielen per maatschappij en toestel, geluiden, PA-klank, joystickknoppen, boardingmuziek (`music`: instellingen; welke muziek staat per profiel en gaat niet mee bij delen). `phases` en `fx` zijn die van het actieve profiel. Bij de eerste start overgenomen uit de losse Omroep-app (`nl.omroep.cabinpa`) |
| logo-map van de printer | Eigen logo's van luchtvaartmaatschappijen voor de bonnen |

## Engine: `crates/nimbus-core`

De engine bevat geen GUI-code. Zowel de Tauri-app als `src/bin/headless.rs` sturen hem aan via `tracker::Tracker`.

| Module | Rol |
| --- | --- |
| `tracker.rs` | Actor rond alles. Kiest de simulatorbron, voert de recorder, beheert `CurrentFlight` (incl. `paused_at`) en geeft status (`watch`) en logs (`broadcast`) door. Publieke API: `start`, `status`, `watch_status`, `subscribe_logs`, `set_settings`, `set_backend`, `start_demo(_route)`, `stop_demo`, `import_plan`, `start_flight`, `end_flight`, `shutdown` |
| `recorder.rs` | Pure toestandsmachine: samples → fases, block off/on, takeoff, landing (fpm, G, bounces), auto-start/einde, teleport-detectie. Wordt goed gedekt door `tests/recorder.rs` |
| `simconnect/` | Eigen SimConnect-protocol over TCP (MSFS 2020/2024), zonder SDK-DLL |
| `xplane.rs` | X-Plane 11/12 via UDP-datarefs (poort 49000) |
| `replay.rs` | Demovlucht / replay als nep-simulator |
| `crates/omroep-core` | Cabin PA: fase-engine (samples → omroepmomenten) en joystick-knoppen (via `controls/devices` van nimbus-core, Raw Input; niet via WinMM, dat liet het programma crashen). Krijgt elke sample via `Tracker::subscribe_samples` |
| `uploader.rs`, `supabase.rs` | REST-calls naar Supabase met de sessie van de UI; wachtrij die bestand is tegen offline gaan |
| `simbrief.rs` | Laatste OFP ophalen en omzetten (route, SID/STAR, T/C, T/D, schema) |
| `receipts/` | Bonprinter: documenten (loadsheet, OFP, takeoff, ATIS, landing), ESC/POS, Windows-printers (GDI/raw), stijlen, weer |
| `local_api.rs` | HTTP op 127.0.0.1:47815 (`/v1/status`, `/v1/print/<wat>`, `/v1/simbrief/reload`, `/v1/flight/start`). Weigert verzoeken met een `Origin`-header, zodat browsers er niet bij kunnen |
| `screenshots.rs` | Screenshot-mappen van simulators vinden en bestanden veilig lezen |
| `sayintentions.rs` | Koppeling met SayIntentions (verkeer en ATIS) |
| `geo.rs`, `types.rs` | Afstanden en peilingen; gedeelde typen (`FlightPhase`, …) |

Typen gaan naar de UI met `#[serde(rename_all = "camelCase")]`. De TypeScript-tegenhangers staan handmatig bijgehouden in `app/src/lib/tracker.ts` en `printer.ts`.

## Frontend: `app/src`

- **Stack:**
  - React 19 en TypeScript 6;
  - Vite 8 met vaste poort 1420; `base` is `/` in de app en `/app/` voor de web-companion;
  - Tailwind CSS v4 (`@tailwindcss/vite`), met tokens in `styles.css`;
  - `react-router` v8 met **HashRouter**;
  - TanStack Query voor data, Supabase JS v2;
  - MapLibre GL v6 en Recharts 3.
- **Opstart** (`main.tsx`): laadt de fonts (Poppins, JetBrains Mono) en `styles.css`, roept `initAccent()` aan en rendert `<App/>`.
- **`App.tsx`**:
  - providers `QueryClientProvider` → `AuthProvider` → `HashRouter` → `Shell`;
  - `Shell` bevat `TitleBar`, `Sidebar` en `<main>` met `MapProvider`; de kaart blijft dus staan bij elke routewissel;
  - de routes zijn panelen bovenop de kaart, en zonder sessie verschijnt `AuthScreen`.
- **Routes:** `/`, `/active`, `/flights`, `/flights/:id`, `/plan`, `/roster`, `/airports/:icao`, `/community`, `/pilots/:username`, `/stats`, `/stats/:period` (de wrapped van een jaar of maand: `2026` of `2026-12`), `/teams`, `/teams/:id`, `/settings/:section`.

| Map | Inhoud |
| --- | --- |
| `shell/` | `TitleBar` (zoeken, klok, vensterknoppen), `Sidebar` (navigatie, met de items in een `ITEMS`-array), `Panel` / `PanelStack` (zwevende kaarten links over de kaart) |
| `pages/` | Eén component per route; `pages/settings/*Pane.tsx` zijn de onderdelen van Instellingen (lijst `SECTIONS` in `pages/Settings.tsx`) en `controls.tsx` bevat `Group`, `Row`, `Toggle` en `Segmented` |
| `components/` | Herbruikbare UI: `ui.tsx` (`Button`, `Stat`, `Field`, `inputClass`, `SectionTitle`, …), `FlightCard`, `icons.tsx`, wizards en dialogen |
| `map/` | `MapProvider` (één MapLibre-instantie plus tile-cache), lagen (`layers.tsx`, vliegvelden, baanverlichting), 3D (`ThreeD.tsx`, `FlightPath3D.ts`) |
| `lib/` | Logica zonder UI, zie hieronder |

Belangrijke `lib/`-modules:

- **`tracker.ts`**:
  - `hasTracker = isTauri()`;
  - het object `tracker.*` met alle `invoke`-wrappers (veilige no-ops in de browser);
  - de hooks `useTrackerStatus()` en `useTrackerLog()`, die luisteren naar `tracker://status` en `tracker://log`.
- **`addons.ts`, `scenery.ts`:** add-ons en sceneries, en het klaarzetten van een vlucht (`prepareFlight`). Het toestel bij een vluchtplan kiest `plannedFor()` in `components/fly/fleet.ts`: type, dan registratie, dan maatschappij (`airlines.ts`), dan de laatste keuze.
- **`printer.ts`, `appShell.ts`, `oauth.ts`, `screenshots.ts`, `updater.ts`:** wrappers voor de overige commands en plugins.
- **`supabase.ts`:** één client, waarvoor de app `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` en `VITE_WEB_URL` nodig heeft. Die staan in `app/.env`; zie `.env.example`. De anon key is publiek, RLS beschermt de data.
- **`auth.tsx`, `queries.ts`, `social.ts`, `roster.ts`:** sessie, queries en mutaties.
- **Voorkeuren in `localStorage`:**
  - `prefs.ts` (`kronos.prefs`);
  - `accent.ts` (`nimbus.accent`);
  - `networks.ts` (`nimbus.layers`);
  - `planeColor.ts` (`kronos.planeColor`);
  - ook `kronos.onboarded`, `kronos.roster.v1`, `nimbus.photos`, `nimbus.screenshots.handled` en `kronos.restyle.*`.
- **`palette.ts`:** JS-kopie van de kleuren voor MapLibre en Recharts, die geen CSS-variabelen kunnen lezen.

### Vormgeving

- Alle kleuren zijn CSS-variabelen in `styles.css`:
  - `:root` is het lichte thema, `[data-theme="dark"]` het donkere;
  - `.frame` geeft de zwarte titelbalk en zijbalk lichte tekst.
- `@theme inline` koppelt de variabelen aan Tailwind-namen, zoals `bg-panel`, `bg-panel-2`, `text-muted`, `bg-accent`, `bg-solid` en `text-accent`.
- Gedeelde klassen: `.tile`, `.pill`, `.caps`, `.label`, `.tabular`, `.display` en `.lift`. Tabbladen (`role="tab"`) krijgen hun stijl globaal.
- Gebruik deze tokens en componenten in plaats van eigen kleuren; dan doet een samengevoegd scherm vanzelf mee met licht en donker. Meer staat in `docs/design-system.md`. Let op: dat document beschrijft nog deels de oudere stijl.

## Backend: `supabase/`

- **Migraties** in `supabase/migrations/` (in volgorde van tijdstempel):
  - profielen, vluchten, posities en events;
  - media en borden;
  - routes, vrienden en teams;
  - banner, T/C en T/D;
  - account verwijderen;
  - netwerk-ID's en OAuth-profielen;
  - vluchten delen: `profiles.share_flights` (ja, nee, of leeg = nog niet gekozen en dus niet gedeeld).
- Alle tabellen hebben RLS; `tests/rls_test.sql` test dat.
- **Edge function** `airport-board`: aankomst- en vertrekborden.
- **Lokaal:** `npm run db:start` en `db:reset`. Het projectkenmerk staat in `docs/HANDOFF.md`.
- Migraties en secrets gaan alleen met toestemming naar het echte project.

## Bouwen en releasen

```powershell
$k = Join-Path $env:USERPROFILE ".tauri\kronos-flight.key"; $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $k -Raw; $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content "$k.password" -Raw).Trim(); npm run tauri build -w app
```

- De build levert de NSIS-installer, de MSI en `.sig`-bestanden in `target\release\bundle\`.
- `release.yml` doet hetzelfde op GitHub en publiceert `latest.json` voor de updater.
- De sleutel en het wachtwoord in `%USERPROFILE%\.tauri\` horen nooit in de repo of in een chat.

---

## Een andere Tauri-app samenvoegen

### 1. Kies het model

| Model | Wanneer | Gevolg |
| --- | --- | --- |
| **A. Als onderdeel van deze app** (aanbevolen) | De andere app is ook Tauri v2 met een webfrontend en hoort bij Kronos | Eén installer, één updater, één tray, één login. De andere app wordt een Rust-module of -crate plus een set pagina's in deze React-app |
| B. Als tweede venster | De andere app heeft een eigen, los scherm (bijv. een overlay of een tweede monitor) | Extra venster in `tauri.conf.json` of `WebviewWindowBuilder`, met een eigen label en capability. Het kan dezelfde frontend-build gebruiken met een eigen route |
| C. Als sidecar | De andere app is geen Tauri, of moet een los proces blijven (andere taal, eigen runtime) | `tauri-plugin-shell` met `externalBin`. Communicatie via stdout of een lokale poort, zoals `local_api` dat doet |

De rest van dit stappenplan gaat uit van **A**.

### 2. Rust-kant

1. **Engine-code naar een crate.** Zet de logica van de andere app in `crates/<naam>-core/`, zonder Tauri-afhankelijkheid, en voeg die toe aan `members` in de root-`Cargo.toml`. Gebruik waar mogelijk `workspace = true` voor gedeelde dependencies (tokio, serde, reqwest met rustls, chrono). Lijn versies gelijk, zodat er geen twee tokio- of reqwest-versies in de build belanden.
2. **Afhankelijkheid.** Voeg in `app/src-tauri/Cargo.toml` `<naam>-core = { path = "../../crates/<naam>-core" }` toe.
3. **Commands in een eigen module.** Maak bijvoorbeeld `app/src-tauri/src/<naam>.rs` met alle `#[tauri::command]`-functies. Geef ze een **prefix** (`<naam>_…`) om botsingen te voorkomen; bestaande namen zijn onder andere `get_settings`, `save_settings`, `app_settings`, `start_flight` en `printer_*`. Registreer ze in de **ene** `generate_handler![...]` in `lib.rs`: Tauri kent maar één invoke-handler.
4. **State.** Gebruik een eigen struct en `app.manage(...)`. Zet niets in `AppState`, zodat de twee delen los blijven. Achtergrondtaken start je in `setup` met `tauri::async_runtime::spawn`.
5. **Events.** Gebruik een eigen prefix, `"<naam>://…"`. Bezet zijn `tracker://status`, `tracker://log` en `printer://job`.
6. **Plugins.** Elke plugin mag maar één keer worden geregistreerd. Plugins die de andere app al gebruikt en deze ook (opener, dialog, updater, process, autostart, single-instance) niet dubbel toevoegen. Nieuwe plugins (bijv. `fs`, `shell`, `store`, `http`) moeten erbij in `Cargo.toml`, in `lib.rs` (na `single_instance`), in `app/package.json` als `@tauri-apps/plugin-…`, en hun permissions in `capabilities/default.json`.
7. **Bestanden.** Gebruik `app.path().app_data_dir()` met een **eigen submap** (`…\app.nimbus.tracker\<naam>\`). Wil je de data uit de oude app meenemen, zoek die dan op in de datamap van de oude identifier en kopieer hem eenmalig bij de eerste start.
8. **Poorten.** Bezet zijn 1420 (Vite dev), 1421 (HMR), 47815 (lokale API) en de loopback-poort van OAuth (dynamisch). Kies voor de andere app iets anders.
9. **Tray en afsluiten.** Extra menu-items horen in `shell::build_tray`. Moet de andere app iets afronden bij afsluiten, zet dat dan naast `tracker.shutdown()` in `RunEvent::Exit`.
10. **Wat hetzelfde blijft:** `identifier` (`app.nimbus.tracker`), `mainBinaryName`, de updater-sleutel en het endpoint. Verander je die, dan werken updates en de bestaande datamap niet meer.

### 3. Frontend-kant

1. **Code.** Zet de pagina's van de andere app in `app/src/pages/<naam>/` en de logica in `app/src/lib/<naam>.ts`. Bouw de `invoke`-wrappers zoals in `lib/tracker.ts`: met een `hasTracker`-check, zodat de web-companion niet crasht.
2. **Routes.** Voeg in `App.tsx` routes toe (`/<naam>`, `/<naam>/:id`). Let op: de app gebruikt een **HashRouter**, dus links zijn `#/<naam>`. Heeft de andere app een eigen router of `BrowserRouter`, verwijder die dan; er mag er maar één zijn.
3. **Navigatie.** Een item in `ITEMS` in `shell/Sidebar.tsx`, met een icoon in `components/icons.tsx`. Instellingen worden een nieuwe `…Pane.tsx` in `pages/settings/` plus een regel in `SECTIONS`.
4. **Layout.** Pagina's verschijnen als `Panel` in een `PanelStack` boven de kaart. Wil de andere app een volledig scherm, render dan in `<main>` een eigen container (`absolute inset-0 bg-[var(--background)]`) die de kaart afdekt. De kaart blijft gemount, dus terugschakelen is direct.
5. **Providers.** Gebruik de bestaande `QueryClient`, `AuthProvider` en `supabase`-client. Maak geen tweede client aan: die zou een eigen sessie in `localStorage` bijhouden.
6. **Stijl.** Vervang eigen CSS en kleuren door de tokens en componenten (`Button`, `Panel`, `Group`/`Row`/`Toggle`, `.tile`, `.pill`). Een eigen globale CSS-reset of een andere Tailwind-versie botst met `styles.css` (Tailwind v4, `@import "tailwindcss"`).
7. **`localStorage`.** Gebruik een eigen prefix (`<naam>.…`). Er is maar één webview, dus alle sleutels delen dezelfde opslag.
8. **Dependencies.** Breng de npm-pakketten van de andere app onder in `app/package.json` en lijn React (19), react-router (8), Vite (8) en TypeScript (6) gelijk.

### 4. Database

- Heeft de andere app eigen data in Supabase, zet dan nieuwe migraties met een latere tijdstempel in `supabase/migrations/`.
- Geef elke nieuwe tabel RLS en breid `tests/rls_test.sql` uit.
- Gebruikt de andere app een eigen Supabase-project, kies dan: data migreren naar dit project, of een tweede client met een eigen sessie. Dat tweede vraagt een aparte login en is af te raden.

### 5. Controleren

```powershell
npm test
```

```powershell
npm run dev
```

Daarna een getekende build (zie "Bouwen en releasen"), installeren over de bestaande versie, en controleren:

- de tray;
- starten met Windows;
- de updater;
- dat de bestaande instellingen en het logbestand blijven werken.

### Checklist voor het samenvoegen

- [ ] Tauri-versie van de andere app is v2 (v1 eerst migreren)
- [ ] Commands met eigen prefix, in de ene `generate_handler!`
- [ ] Events en `localStorage`-sleutels met eigen prefix
- [ ] Geen dubbele plugins; nieuwe plugins met permissions in de capability
- [ ] Eigen datamap onder de app-datamap; oude data eenmalig overgezet
- [ ] Geen poortbotsingen (1420, 1421, 47815)
- [ ] Eén router, één QueryClient, één Supabase-client
- [ ] Schermen met de tokens en componenten van Kronos (licht en donker)
- [ ] `identifier`, binary-naam en updater-instellingen ongewijzigd
- [ ] `npm test` groen, getekende build getest

### Wat ik van de andere app nodig heb

Om het samenvoegen concreet te plannen: de map of repository van de andere app, met daarin vooral:

- de `tauri.conf.json` (identifier, vensters, plugins);
- de `src-tauri/Cargo.toml` en `lib.rs` (commands, state);
- de `package.json` (frameworks en versies);
- waar die app zijn data bewaart.
