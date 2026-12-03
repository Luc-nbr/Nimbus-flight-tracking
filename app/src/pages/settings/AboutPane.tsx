import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Logo } from "../../components/Logo";
import { Button } from "../../components/ui";
import { DEFAULT_ACCENT, setAccent } from "../../lib/accent";
import { openLink } from "../../lib/links";
import { setLayer } from "../../lib/networks";
import { resetPrefs } from "../../lib/prefs";
import { COMPANION_URL, DOWNLOAD_URL, WEB_URL } from "../../lib/supabase";
import { hasTracker, useTrackerStatus } from "../../lib/tracker";
import { checkForUpdate, installUpdate, useUpdater } from "../../lib/updater";
import { openWelcome } from "../../lib/onboarding";
import { Group, Msg, Row, StatusPill } from "./controls";

const REPO = "luc-nbr/nimbus-flight-tracking";
const REPO_URL = `https://github.com/${REPO}`;

const CREDITS: [string, string, string][] = [
  ["OurAirports", "Airports (public domain)", "https://ourairports.com"],
  ["OpenStreetMap", "Map data © OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
  ["OpenFreeMap", "Vector map tiles", "https://openfreemap.org"],
  ["EOX Sentinel-2 cloudless", "Satellite imagery, contains modified Copernicus Sentinel data", "https://s2maps.eu"],
  ["MapTiler", "Satellite imagery when zoomed in", "https://www.maptiler.com/copyright/"],
  ["Mapzen / AWS Terrain Tiles", "Elevation for 3D terrain", "https://registry.opendata.aws/terrain-tiles/"],
  ["Planespotters.net", "Aircraft photos, © their photographers", "https://www.planespotters.net"],
  ["VATSIM and IVAO", "Public network traffic data", "https://vatsim.net"],
  ["SimBrief", "Flight plans", "https://www.simbrief.com"],
  ["flag-icons", "Country flags (MIT)", "https://github.com/lipis/flag-icons"],
  ["Lexend, Geist Mono", "Typefaces (SIL Open Font License)", "https://www.lexend.com"],
];

export function AboutPane() {
  const { update } = useUpdater();
  const status = useTrackerStatus();
  const flying = Boolean(status?.flight);
  useEffect(() => {
    if (update.state === "idle") void checkForUpdate();
  }, []);
  const qc = useQueryClient();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const diagnostics = () =>
    [
      `Kronos Flight ${__APP_VERSION__} (${hasTracker ? "desktop app" : "web companion"})`,
      `Platform: ${navigator.userAgent}`,
      hasTracker ? `Simulator: ${status?.simDescription ?? "not connected"}` : null,
      hasTracker ? `Pending uploads: ${status?.pendingUploads ?? 0}` : null,
      `Screen: ${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio}x`,
    ]
      .filter(Boolean)
      .join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(diagnostics());
      setMsg({ ok: true, text: "Copied. Paste it into your bug report." });
    } catch {
      setMsg({ ok: false, text: "Could not copy." });
    }
  };

  const reset = () => {
    resetPrefs();
    setAccent(DEFAULT_ACCENT);
    setLayer("basemap", "satellite");
    setLayer("nimbus", true);
    setLayer("vatsim", false);
    setLayer("ivao", false);
    setLayer("ai", true);
    setLayer("terrain3d", false);
    qc.clear();
    setMsg({ ok: true, text: "Preferences reset to their defaults on this device." });
  };

  const link = (label: string, url: string) => (
    <button onClick={() => (url.startsWith("http") ? openLink(url) : (window.location.href = url))} className="flex w-full items-center justify-between py-2.5 text-left text-body text-text hover:text-accent">
      {label}
      <span className="text-muted" aria-hidden>
        ↗
      </span>
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="tile flex items-center gap-4 p-5">
        <Logo className="h-12 w-12" />
        <div className="min-w-0 flex-1">
          <div className="display text-h3">Kronos Flight</div>
          <div className="text-[12px] text-muted">
            Version <span className="tabular text-text">{__APP_VERSION__}</span> · {hasTracker ? "Desktop app" : "Web companion"}
          </div>
          <div className="mt-0.5 text-[12px] text-muted">Free flight tracking for MSFS and X-Plane. Open source under the MIT licence.</div>
        </div>
      </div>

      <Group title="Updates">
        {hasTracker ? (
          <>
            <Row
              label={
                update.state === "available"
                  ? `Version ${update.version} is available`
                  : update.state === "installing"
                    ? `Installing version ${update.version}${update.progress === null ? "…" : ` · ${Math.round(update.progress * 100)}%`}`
                    : update.state === "current"
                      ? "You have the latest version"
                      : update.state === "error"
                        ? "Could not check for updates"
                        : "Checking for updates…"
              }
              hint={
                update.state === "available"
                  ? flying
                    ? "You can install it after this flight. The app restarts to finish."
                    : "The app restarts to finish. Your settings and sign-in stay."
                  : update.state === "error"
                    ? `${update.message} You can also download the latest version from the website.`
                    : "Kronos Flight checks for new versions when it starts and every few hours."
              }
            >
              {update.state === "available" ? (
                <Button disabled={flying} onClick={() => void installUpdate()}>
                  Install and restart
                </Button>
              ) : update.state === "current" ? (
                <div className="flex items-center gap-2">
                  <StatusPill tone="good">Up to date</StatusPill>
                  <Button variant="ghost" onClick={() => void checkForUpdate()}>
                    Check again
                  </Button>
                </div>
              ) : update.state === "error" ? (
                <div className="flex items-center gap-2">
                  <Button variant="ghost" onClick={() => openLink(DOWNLOAD_URL)}>
                    Website
                  </Button>
                  <Button variant="secondary" onClick={() => void checkForUpdate()}>
                    Check again
                  </Button>
                </div>
              ) : (
                <Button variant="secondary" disabled>
                  Checking…
                </Button>
              )}
            </Row>
            {update.state === "available" && update.notes && (
              <div className="pb-3">
                <div className="mb-1 text-[12px] font-medium text-muted">What's new</div>
                <p className="whitespace-pre-line text-[12px] leading-relaxed text-text">{update.notes}</p>
              </div>
            )}
          </>
        ) : (
          <Row label="The web companion is always up to date" hint="The desktop app, which records your flights, checks for new versions here.">
            <StatusPill tone="good">Up to date</StatusPill>
          </Row>
        )}
      </Group>

      <Group title="Links">
        {link("Website", WEB_URL)}
        {link(hasTracker ? "Web companion" : "Download the desktop app", hasTracker ? COMPANION_URL : DOWNLOAD_URL)}
        {link("Release notes", `${REPO_URL}/releases`)}
        {link("Privacy", `${WEB_URL}/privacy/`)}
        {link("Source code", REPO_URL)}
        {link("Report a problem", `${REPO_URL}/issues/new`)}
      </Group>

      <Group title="Troubleshooting">
        <Row label="Diagnostic information" hint="Version, platform and simulator status, to add to a bug report. Nothing personal.">
          <Button variant="secondary" onClick={() => void copy()}>
            Copy
          </Button>
        </Row>
        <Row label="Setup wizard" hint="Simulator, SimBrief, screenshots, units, time and theme, step by step.">
          <Button variant="secondary" onClick={openWelcome}>
            Run again
          </Button>
        </Row>
        <Row label="Reset preferences" hint="Units, time, accent colour and map layers on this device. Your account and flights are not touched.">
          <Button variant="secondary" onClick={reset}>
            Reset
          </Button>
        </Row>
        {msg && (
          <div className="py-2.5">
            <Msg msg={msg} />
          </div>
        )}
      </Group>

      <Group title="Data and credits">
        {CREDITS.map(([name, what, url]) => (
          <button key={name} onClick={() => openLink(url)} className="flex w-full items-baseline justify-between gap-3 py-2.5 text-left hover:text-accent">
            <span className="text-body text-text">{name}</span>
            <span className="text-right text-[12px] text-muted">{what}</span>
          </button>
        ))}
      </Group>
    </div>
  );
}
