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
import { Group, Msg, Row, StatusPill } from "./controls";

const REPO = "luc-nbr/nimbus-flight-tracking";
const REPO_URL = `https://github.com/${REPO}`;

/** a > b for dotted version numbers. */
function newer(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

type Update = { state: "checking" } | { state: "none" } | { state: "error" } | { state: "current"; latest: string } | { state: "available"; latest: string };

function useUpdateCheck(): [Update, () => void] {
  const [u, setU] = useState<Update>({ state: "checking" });
  const check = () => {
    setU({ state: "checking" });
    fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } })
      .then(async (r) => {
        if (r.status === 404) return setU({ state: "none" });
        if (!r.ok) throw new Error(String(r.status));
        const latest = String((await r.json()).tag_name ?? "").replace(/^v/, "");
        setU(newer(latest, __APP_VERSION__) ? { state: "available", latest } : { state: "current", latest });
      })
      .catch(() => setU({ state: "error" }));
  };
  useEffect(check, []);
  return [u, check];
}

const CREDITS: [string, string, string][] = [
  ["OurAirports", "Airports (public domain)", "https://ourairports.com"],
  ["OpenStreetMap", "Map data © OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"],
  ["OpenFreeMap", "Vector map tiles", "https://openfreemap.org"],
  ["EOX Sentinel-2 cloudless", "Satellite imagery, contains modified Copernicus Sentinel data", "https://s2maps.eu"],
  ["Mapzen / AWS Terrain Tiles", "Elevation for 3D terrain", "https://registry.opendata.aws/terrain-tiles/"],
  ["Planespotters.net", "Aircraft photos, © their photographers", "https://www.planespotters.net"],
  ["VATSIM and IVAO", "Public network traffic data", "https://vatsim.net"],
  ["SimBrief", "Flight plans", "https://www.simbrief.com"],
  ["flag-icons", "Country flags (MIT)", "https://github.com/lipis/flag-icons"],
  ["Lexend, Geist Mono", "Typefaces (SIL Open Font License)", "https://www.lexend.com"],
];

export function AboutPane() {
  const [update, recheck] = useUpdateCheck();
  const status = useTrackerStatus();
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
          <Row
            label={
              update.state === "available"
                ? `Version ${update.latest} is available`
                : update.state === "current"
                  ? "You have the latest version"
                  : update.state === "none"
                    ? "No releases published yet"
                    : update.state === "error"
                      ? "Could not check for updates"
                      : "Checking for updates…"
            }
            hint={update.state === "available" ? "Download it from the website and install it over this version; your settings and sign-in stay." : undefined}
          >
            {update.state === "available" ? (
              <Button onClick={() => openLink(DOWNLOAD_URL)}>Download</Button>
            ) : update.state === "current" ? (
              <StatusPill tone="good">Up to date</StatusPill>
            ) : (
              <Button variant="secondary" disabled={update.state === "checking"} onClick={recheck}>
                Check again
              </Button>
            )}
          </Row>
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
