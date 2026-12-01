import { useEffect, useState } from "react";
import { Page, TextLink, btn } from "../shared/Layout";
import { CheckIcon, DownloadIcon, osIcon } from "../shared/icons";
import { useReveal } from "../shared/reveal";
import { OS_NAME, detectOs, formatSize, useLatestRelease, type Asset, type Os } from "../shared/releases";
import { APP_URL, RELEASES_URL } from "../shared/site";

const REQUIREMENTS: Record<Os, { title: string; items: string[] }> = {
  windows: { title: "Windows", items: ["Windows 10 or 11, 64-bit", "MSFS 2020 / 2024 or X-Plane 11 / 12", "WebView2 (included with Windows 11; the installer adds it on Windows 10)"] },
  mac: { title: "macOS", items: ["macOS 11 Big Sur or later", "Apple silicon or Intel", "X-Plane 11 / 12"] },
  linux: { title: "Linux", items: ["64-bit, with WebKitGTK 4.1", "AppImage, .deb or .rpm", "X-Plane 11 / 12"] },
};

const OSES: Os[] = ["windows", "mac", "linux"];

function AssetButton({ a, primary }: { a: Asset; primary: boolean }) {
  return (
    <a href={a.url} className={`${primary ? btn.primary : btn.secondary} w-full justify-between sm:w-auto`}>
      <span className="flex items-center gap-2">
        <DownloadIcon width={18} height={18} /> {a.kind}
      </span>
      <span className="figures text-[12px] font-normal opacity-75">{formatSize(a.size)}</span>
    </a>
  );
}

export function Download() {
  const [os, setOs] = useState<Os>("windows");
  const rel = useLatestRelease();
  useReveal();
  useEffect(() => {
    const fromHash = window.location.hash.slice(1) as Os;
    setOs(OSES.includes(fromHash) ? fromHash : detectOs());
  }, []);

  const release = rel.status === "ready" ? rel.release : null;
  const assetsFor = (o: Os) => (release?.assets ?? []).filter((a) => a.os === o).sort((x, y) => Number(y.primary) - Number(x.primary));
  const mine = assetsFor(os);
  const Icon = osIcon[os];

  return (
    <Page>
      <section className="relative isolate overflow-hidden pb-10 pt-32 sm:pt-40">
        <div className="hero-grid pointer-events-none absolute inset-0 -z-10" aria-hidden />
        <div className="pointer-events-none absolute left-1/2 top-0 -z-10 h-[520px] w-[900px] -translate-x-1/2 rounded-full opacity-60 blur-3xl" style={{ background: "radial-gradient(ellipse, rgb(255 107 61 / 0.22), transparent 65%)" }} aria-hidden />
        <div className="mx-auto max-w-4xl px-4 text-center sm:px-6">
          <p className="rise text-[13px] font-semibold uppercase tracking-[0.2em] text-accent">Download</p>
          <h1 className="rise display mt-4 text-[38px] font-semibold leading-[1.05] sm:text-[56px]" style={{ animationDelay: "100ms" }}>
            Kronos Flight for {OS_NAME[os]}
          </h1>
          <p className="rise mx-auto mt-5 max-w-xl text-[17px] text-muted" style={{ animationDelay: "200ms" }}>
            Free, with every feature. Install it on the PC you fly on, sign in, and start your simulator.
          </p>

          <div className="rise glass mx-auto mt-10 max-w-2xl rounded-3xl p-6 text-left sm:p-8" style={{ animationDelay: "300ms" }}>
            <div className="flex items-center gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white/[0.06]">
                <Icon width={24} height={24} />
              </span>
              <div className="min-w-0">
                <div className="display text-[18px] font-semibold">{OS_NAME[os]}</div>
                <div className="text-[13px] text-muted">
                  {release ? (
                    <>
                      Version <span className="figures text-text">{release.version}</span> · {new Date(release.date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}
                    </>
                  ) : rel.status === "loading" ? (
                    "Looking up the latest version…"
                  ) : rel.status === "none" ? (
                    "The first release is on its way."
                  ) : (
                    "Could not reach GitHub just now."
                  )}
                </div>
              </div>
            </div>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {mine.length ? (
                mine.map((a, i) => <AssetButton key={a.name} a={a} primary={i === 0} />)
              ) : rel.status === "loading" ? (
                <div className="h-12 w-full animate-pulse rounded-full bg-white/[0.06] sm:w-64" />
              ) : (
                <a href={RELEASES_URL} className={`${btn.primary} w-full sm:w-auto`}>
                  <DownloadIcon width={18} height={18} /> See all releases on GitHub
                </a>
              )}
            </div>
            {os === "windows" && (
              <p className="mt-5 text-[13px] leading-relaxed text-muted">
                Windows may show “Windows protected your PC” the first time, because the app is not signed with a paid certificate yet. Choose <span className="text-text">More info</span>,
                then <span className="text-text">Run anyway</span>.
              </p>
            )}
          </div>

          <div className="rise mt-6 flex flex-wrap items-center justify-center gap-2 text-[14px] text-muted" style={{ animationDelay: "400ms" }}>
            Other platforms:
            {OSES.filter((o) => o !== os).map((o) => {
              const I = osIcon[o];
              return (
                <button key={o} onClick={() => (setOs(o), history.replaceState(null, "", `#${o}`))} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-text hover:border-white/25">
                  <I width={15} height={15} /> {OS_NAME[o]}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-5xl gap-4 px-4 py-16 sm:px-6 md:grid-cols-3">
        {OSES.map((o, i) => {
          const I = osIcon[o];
          return (
            <div key={o} className={`reveal rounded-3xl border bg-card p-6 ${o === os ? "border-accent/40" : "border-line"}`} style={{ ["--delay" as string]: `${i * 90}ms` }}>
              <div className="flex items-center gap-2.5">
                <I width={20} height={20} />
                <h2 className="display text-[16px] font-semibold">{REQUIREMENTS[o].title}</h2>
              </div>
              <ul className="mt-4 space-y-2">
                {REQUIREMENTS[o].items.map((t) => (
                  <li key={t} className="flex gap-2 text-[14px] text-muted">
                    <CheckIcon width={16} height={16} className="mt-0.5 shrink-0 text-good" /> {t}
                  </li>
                ))}
              </ul>
              {assetsFor(o).length > 0 && (
                <ul className="mt-5 space-y-1.5 border-t border-line pt-4">
                  {assetsFor(o).map((a) => (
                    <li key={a.name}>
                      <a href={a.url} className="flex items-center justify-between gap-3 text-[13px] text-text hover:text-accent">
                        <span>{a.kind}</span>
                        <span className="figures text-muted">{formatSize(a.size)}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </section>

      <section className="mx-auto max-w-5xl px-4 pb-28 sm:px-6">
        <div className="reveal grid gap-8 rounded-3xl border border-line bg-card p-8 md:grid-cols-[1.2fr_1fr] md:p-10">
          <div>
            <h2 className="display text-[24px] font-semibold">After installing</h2>
            <ol className="mt-5 space-y-4">
              {[
                "Open Kronos Flight and create your free pilot account, or sign in.",
                "Start MSFS or X-Plane. The top bar shows “Sim connected” once it is found.",
                "Fly. Your flight starts by itself when you start the engines or taxi, and ends at the gate.",
              ].map((t, i) => (
                <li key={t} className="flex gap-4 text-[15px] leading-relaxed text-muted">
                  <span className="display grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent/15 text-[13px] font-semibold text-accent">{i + 1}</span>
                  {t}
                </li>
              ))}
            </ol>
          </div>
          <div className="flex flex-col justify-center gap-4 rounded-2xl bg-white/[0.03] p-6">
            <p className="text-[15px] text-muted">Already have the app? Follow your flight and browse your logbook from any browser.</p>
            <TextLink href={APP_URL}>Open the web companion</TextLink>
            <TextLink href={RELEASES_URL}>All releases and release notes</TextLink>
          </div>
        </div>
      </section>
    </Page>
  );
}
