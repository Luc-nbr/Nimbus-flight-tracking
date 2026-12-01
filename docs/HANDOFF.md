# Overdracht: stand van Kronos Flight (1 december 2026)

Samenvatting van wat er in de cloudsessie is gebouwd, hoe je lokaal verder
gaat en wat er nog open staat. `main` en `claude/beautiful-cori-clbtxt` zijn
gelijk.

## Wat er staat

| Map | Inhoud |
|---|---|
| `app/` | Desktop-app (Tauri 2: Rust in `app/src-tauri`, React in `app/src`). Dezelfde React-code is ook de **web companion** op `/app/` van de website. |
| `crates/nimbus-core/` | Rust-kern: SimConnect (MSFS) en X-Plane UDP, vluchtfases, landingsanalyse. |
| `supabase/` | Migraties, edge function `airport-board`, tests. |
| `website/` | Marketingsite (Vite, meerdere pagina's: home, `/download/`, `/privacy/`). |
| `scripts/` | `build-web.mjs` (site + companion naar `website/dist`), `seed-airports.mjs`. |
| `brand/` | Logo (wolk met vliegtuig), app-icoon in svg/png. |
| `marketing/` | Posters, blauwe graphic, promospot (mp4) en de bron van de spot (`marketing/spot/`). |
| `docs/design-system.md` | Ontwerpkeuzes: kleuren, fonts, thema's, componenten. |
| `.claude/skills/` | Claude Code-skills voor dit project, waaronder `frontend-design`. |

De interne namen `nimbus` (npm-workspace, `@nimbus/app`, crate `nimbus-core`,
localStorage-sleutels `nimbus.accent` en `nimbus.layers`) zijn bewust gebleven;
alles wat een gebruiker ziet heet Kronos Flight.

## Lokaal opstarten

```bash
npm install
cp app/.env.example app/.env
```

Vul in `app/.env`:
- `VITE_SUPABASE_URL=https://gpjmgwuxqkygsxktwdxy.supabase.co`
- `VITE_SUPABASE_ANON_KEY=` de anon/publishable key uit Supabase, Project Settings > API
- `VITE_WEB_URL=https://kronosflight.nl`

| Commando | Wat het doet |
|---|---|
| `npm run dev` | Desktop-app in Tauri (Rust-toolchain nodig; MSFS alleen op Windows) |
| `npm run ui` | Alleen de React-UI in de browser (geen sim, wel Supabase) |
| `npm run web` | Website in dev-modus |
| `npm run build:web` | Website + companion naar `website/dist` |
| `npm run build:preview -w website` | Platte preview-build in `website/dist-preview` |
| `npm test` | `cargo test` + typecheck van app en website |

**Let op:** draai geen Prettier of rustfmt over de hele repo. Veel bestanden zijn
niet geformatteerd, dus dat geeft enorme diffs. Formatteer alleen wat je zelf wijzigt.

## Supabase (project `gpjmgwuxqkygsxktwdxy`)

- **Migraties:** alle migraties in `supabase/migrations` staan live, tot en met
  `20261201190000_oauth_profiles`. Ze zijn via de Management API uitgevoerd en
  handmatig vastgelegd in `supabase_migrations.schema_migrations`. Na
  `npx supabase link --project-ref gpjmgwuxqkygsxktwdxy` ziet `npx supabase db push`
  ze dus als toegepast; nieuwe migraties gaan op de gewone manier.
- **Edge function `airport-board`:** gebruikt de secrets `AIRLABS_API_KEY` en
  `AERODATABOX_API_KEY`. Die zijn in Supabase gezet en staan niet in de repo.
- **Auth:**
  - Werkt al: e-mail/wachtwoord.
  - Ingebouwd: Google en Discord. Op het web gaat dat via de implicit flow. De
    desktop gebruikt PKCE met een lokale listener op `http://127.0.0.1:53682–53685/auth/callback`.
  - Die callback-adressen staan in de redirect-lijst.
  - Google en Discord zijn in Supabase nog **niet aangezet** (zie open punten).
- **Database:**
  - RLS staat aan op alle tabellen.
  - Kolom-grants beschermen gevoelige velden.
  - `delete_my_account()` verwijdert een account volledig.

## Gebouwd in deze sessie

**App**
- Statusbalk in de banner: early / on time / delayed / late (half-transparant,
  vervaagd), met "T/C in X min" en "T/D in X min".
- SimBrief-import (`import_simbrief`), met verwachte T/C en T/D uit het plan.
  Optioneel koppelt de app het plan automatisch aan een vlucht.
- Naam Kronos Flight.
- Fonts: Lexend Exa (koppen, luchthavencodes) en Lexend (tekst).
- Logo: wolk met vliegtuig, blauw verloop `#60a5fa` naar `#22d3ee`. Accentkleur `#3b82f6`.
- Accountsysteem:
  - registreren en inloggen, wachtwoordherstel, pilotennaam;
  - account verwijderen;
  - inloggen met Google en Discord.
- Instellingen (`app/src/pages/settings/`), met deze tabbladen:
  - **Account**;
  - **Voorkeuren**: eenheden voor hoogte, afstand, snelheid, gewicht en V/S; tijd lokaal/UTC; chase cam; vliegtuigfoto's;
  - **Weergave**: thema donker/licht/systeem, kleurenwiel met hex-invoer, minder beweging;
  - **Connecties**: SimBrief, Navigraph, SayIntentions, VATSIM-CID, IVAO-VID, Planespotters;
  - **Simulator**;
  - **Data**: export naar JSON/CSV en import met ontdubbeling;
  - **Over**.
- Voorkeuren staan in localStorage (`kronos.prefs`). Waarden worden in
  luchtvaarteenheden opgeslagen en pas bij weergave omgerekend (`app/src/lib/units.ts`).
- Licht thema via `data-theme` op `<html>`, met tokens in `app/src/styles.css`.

**Website** (`website/`)
- Hero met draaiende globe (canvas), zwevende kaarten en parallax bij het scrollen.
- Scroll-tour: de promo-animatie als vastgezette sectie die op het scrollen reageert.
- Secties: features, companion, donker/licht-vergelijking (sleepbaar), stappen,
  gratis, download, FAQ.
- Downloadpagina die de nieuwste GitHub-release ophaalt, en een privacypagina.
- Licht en donker thema (`kronos.site-theme`). Een inline script in de `<head>`
  voorkomt een flits bij het laden.
- `asset()` en `page()` in `website/src/shared/site.ts` maken paden onafhankelijk
  van waar de site staat (nodig voor de preview).
- Preview: https://claude.ai/artifact/QMGUVxUt7MuDNMXMCszqS9 (privé, alleen voor jou).

**Marketing**
- Promoposter (druk en rustig), blauwe graphic met het hoofdscherm, promospot van 26 seconden in 1920×1080.

**CI** (`.github/workflows/`)
- `website.yml`: bouwt de site en zet hem op GitHub Pages bij een push naar `main`.
- `release.yml`: bouwt installers voor Windows, macOS en Linux bij een tag `v*`.

## Open punten (jij)

1. **GitHub Pages aanzetten:** Settings > Pages > Source: "GitHub Actions", en Custom domain: `kronosflight.nl`. De
   eerste deploy faalde met een 404 omdat Pages uit stond; draai daarna de
   workflow "Website" opnieuw.
2. **DNS voor kronosflight.nl:** CNAME naar `luc-nbr.github.io`, of de vier
   GitHub-A-records voor het kale domein. `website/public/CNAME` staat al klaar.
3. **Google en Discord** aanzetten in Supabase > Authentication > Providers, met
   client-ID en secret. Zet `https://kronosflight.nl/app/` in de redirect-lijst
   als die er nog niet staat.
4. **Mail vanaf noreply@kronosflight.nl** (nodig voor de bevestigingscode):
   1. Maak een account bij een mailservice. Resend is gratis tot 3.000 mails
      per maand; Brevo of Postmark kan ook.
   2. Voeg daar het domein `kronosflight.nl` toe en zet de DNS-records
      (SPF/DKIM) die de service geeft bij je domeinregistrar.
   3. Vul in Supabase > Authentication > Emails > SMTP settings in:
      - afzender `noreply@kronosflight.nl`, naam `Kronos Flight`;
      - bij Resend: host `smtp.resend.com`, poort `465`, gebruiker `resend`,
        wachtwoord = je Resend API-key.
   4. Zet daarna de code-mail `supabase/templates/confirmation.html` aan
      (stappen in `supabase/templates/README.md`) en verhoog de maillimiet onder
      Authentication > Rate limits.

   De app vraagt al om de 6-cijferige code. Tot de mailserver er is, stuurt
   Supabase nog een link; de app werkt met allebei.
5. **Eerste release:** `git tag v0.1.0 && git push origin v0.1.0` bouwt de installers.
6. **Copywriting-plugin** ("Website copywriting & positioning") installeren via de kaart in Claude.

## Ideeën die nog openstaan

- **Website naar Next.js** (static export, blijft op GitHub Pages werken). Gevraagd, nog niet besloten.
- **Geïmporteerde CSV-vluchten uitsluiten van de leaderboards.** Gevraagd, niet beantwoord.
- **Navigraph-koppeling.** Nu alleen een veld; een echte koppeling heeft een developer-key van Navigraph nodig.
- **Verticale of korte versie van de spot**, en een Discord-banner en -avatar.

## Afspraken om aan te houden

- Routedata en EOX-satellietbeelden zijn alleen voor persoonlijk gebruik. Gebruik
  ze niet op de publieke website of in marketing.
- Planespotters: hun botbescherming niet omzeilen en geen user-agent vervalsen.
- Geen geheimen in de repo of in chat. API-keys horen in Supabase-secrets of in een lokale `.env`.
