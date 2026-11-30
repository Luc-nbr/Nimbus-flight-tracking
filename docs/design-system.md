# Nimbus design system

The app's visual system comes from the `ui-ux-pro-max` skill (installed in
`.claude/skills/ui-ux-pro-max`) plus two Nimbus-specific brand devices. Tokens
live in `app/src/styles.css`; components only use the semantic names.

## Where each decision comes from

| Decision | Source query (`python3 .claude/skills/ui-ux-pro-max/scripts/search.py …`) | Result used |
| --- | --- | --- |
| Product pattern | `"real-time monitoring dashboard dark mode" --design-system --density 8 --motion 3` | **Real-Time / Operations**: label data as live only when it is current, show update time and a stale state, offer pause/hide for live layers |
| Colour palette | same query | **Dark tech + status green** (below) |
| Typography | `"technical data dashboard" --domain typography` | **Dashboard Data**: Fira Code for headings and data, Fira Sans for text ("Code for data, Sans for labels") |
| Style | `"dark mode OLED data" --domain style` and the design-system query | **Dark Mode** base with **glass panels** (backdrop blur 10-20px, subtle border) where panels float over the map |
| Live updates | `"live data stale state" --domain ux` | **Contextual Live Badge Updates**: announce meaningful status ("3 pilots flying now"), never a bare number |

Rejected tool output (not used): the first design-system query
("flight tracking aviation desktop dark map dashboard") returned a travel
*booking funnel* with a light sky-blue palette and Atkinson Hyperlegible; the
retry's typography suggestion (Cinzel / Josefin Sans, "real estate, luxury")
did not fit. Per the skill's own rule, unverified output is not persisted.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--background` | `#0f172a` | app and map sea base |
| `--chrome` | `#0b1222` | title bar, icon rail |
| `--card` | `#1b2336` | panels (85% + blur over the map) |
| `--muted` | `#272f42` | strips, readouts, inputs |
| `--border` | `#475569` | panel edges, country borders |
| `--foreground` | `#f8fafc` | text |
| `--muted-foreground` | `#94a3b8` | secondary text (7.2:1 on card) |
| `--accent` | `#22c55e` | the one CTA colour, own aircraft, active nav |
| `--airport` | `#ac739a` | aerodrome markers: disc with four points (chart symbol); `#e3a9d0` when highlighted |
| `--destructive` | `#ef4444` | delete, very hard landings, aborted flights |
| `--caution` | `#f59e0b` | hard landings, warnings |
| `--t-vatsim` / `--t-ivao` / `--t-ai` | `#38bdf8` / `#a78bfa` / `#94a3b8` | traffic source colours (always paired with a label or legend, never colour alone) |

Type scale (dense dashboard): 11 / 13 / 15 / 20 / 28 px. Radius 4px.
Motion: 200ms colour transitions only; `prefers-reduced-motion` disables them.
Focus: 2px white ring with 2px offset.

## Nimbus brand devices

- **Flight strips**: every flight is drawn as an ATC flight progress strip:
  a status band on the left (accent = live, grey = completed, red = aborted),
  callsign large in Fira Code, routing and times in mono, annotations below.
- **Mark**: a heading-bug chevron climbing over a horizon line (`app/src/components/Logo.tsx`).

## Checklist used before shipping UI (from the skill's quick reference)

- Text contrast ≥ 4.5:1; meaning never by colour alone (labels next to colours).
- Visible focus on every control; icon-only buttons have `aria-label`.
- One primary action per panel; destructive actions separated and confirmed.
- Live data shows its age; stale traffic is dropped after 5 minutes.
- Tabular (mono) figures for every number so values do not jump.
