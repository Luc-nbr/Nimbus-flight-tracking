import { Heading, TextLink, btn } from "../shared/Layout";
import { CheckIcon, osIcon } from "../shared/icons";
import { OS_NAME, type Os } from "../shared/releases";
import { APP_URL, DOWNLOAD_PAGE, REPO_URL, asset } from "../shared/site";

export function Companion() {
  const points = [
    ["Follow along live", "Your position, altitude, speed and phase update every few seconds while you fly."],
    ["Your whole logbook", "Every flight with its route on the map, profile chart, timeline and screenshots."],
    ["Share a link", "Send a public flight to friends; they see it in their browser."],
    ["One account", "The same pilot account on the desktop app and the web."],
  ];
  return (
    <section id="companion" className="relative overflow-hidden border-y border-line bg-bg-2 py-24 sm:py-32">
      <div
        className="pointer-events-none absolute left-1/2 top-1/2 -z-0 h-[700px] w-[1100px] -translate-x-1/2 -translate-y-1/2 opacity-40 blur-3xl"
        style={{ background: "radial-gradient(ellipse, rgb(59 130 246 / 0.18), transparent 60%)" }}
        aria-hidden
      />
      <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <Heading eyebrow="Web companion" title={<>Your flight, on every screen.</>}>
            Kronos Flight on your PC does the tracking. At kronosflight.nl you, or anyone you share it with, can follow the flight from a phone, tablet or laptop.
          </Heading>
          <ul className="mt-8 space-y-5">
            {points.map(([t, d], i) => (
              <li key={t} className="reveal flex gap-4" style={{ ["--delay" as string]: `${i * 90}ms` }}>
                <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
                  <CheckIcon width={15} height={15} />
                </span>
                <span>
                  <span className="block text-[16px] font-semibold">{t}</span>
                  <span className="mt-0.5 block text-[15px] leading-relaxed text-muted">{d}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="reveal mt-9">
            <a href={APP_URL} className={btn.primary}>
              Open the web companion
            </a>
          </div>
        </div>

        <div className="reveal relative [perspective:1600px]" style={{ ["--delay" as string]: "120ms" }}>
          {/* Browser window */}
          <div className="relative origin-left rounded-2xl border border-hair-strong bg-[var(--window)] shadow-[0_40px_120px_-30px_var(--shadow)] transition-transform duration-700 [transform:rotateY(-9deg)_rotateX(3deg)] hover:[transform:rotateY(-3deg)_rotateX(1deg)]">
            <div className="flex items-center gap-2 border-b border-hair px-4 py-3">
              <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
              <span className="ml-3 flex-1 truncate rounded-md bg-fill-strong px-3 py-1 text-[12px] text-muted">kronosflight.nl/app/#/flights/kl1701</span>
            </div>
            <img src={asset("shots/flight-live.webp")} alt="A live flight from Amsterdam to Madrid in the Kronos Flight web companion" className="only-dark block w-full rounded-b-2xl" loading="lazy" width={1440} height={900} />
            <img src={asset("shots/flight-live-light.webp")} alt="A live flight from Amsterdam to Madrid in the Kronos Flight web companion, light theme" className="only-light block w-full rounded-b-2xl" loading="lazy" width={1440} height={900} />
          </div>
          {/* Phone */}
          <div className="float absolute -bottom-10 -right-2 hidden w-[200px] rounded-[30px] border border-hair-strong bg-[var(--window)] p-2 shadow-[0_30px_80px_-20px_var(--shadow)] sm:block lg:-right-6" style={{ ["--dur" as string]: "8s" }}>
            <div className="overflow-hidden rounded-[22px]">
              <img src={asset("shots/panel-live.webp")} alt="The live flight panel on a phone" className="only-dark block w-full" loading="lazy" width={392} height={524} />
              <img src={asset("shots/panel-live-light.webp")} alt="The live flight panel on a phone, light theme" className="only-light block w-full" loading="lazy" width={392} height={524} />
            </div>
          </div>
          <div className="float glass absolute -left-3 top-[12%] hidden items-center gap-2 rounded-full px-4 py-2 text-[13px] md:flex" style={{ ["--dur" as string]: "7s", ["--delay" as string]: "-3s" }}>
            <span className="h-2 w-2 rounded-full bg-good" /> Link copied, share your flight
          </div>
        </div>
      </div>
    </section>
  );
}

export function Steps() {
  const steps = [
    ["Download and sign in", "Install Kronos Flight on the PC you fly on and create a free pilot account."],
    ["Fly as you always do", "Start MSFS or X-Plane. The flight starts by itself when you start the engines or taxi."],
    ["Relive and share", "Land, and your flight is in your logbook with the landing rate, route and screenshots."],
  ];
  return (
    <section className="mx-auto max-w-7xl px-4 py-24 sm:px-6 sm:py-32">
      <Heading eyebrow="How it works" title="Up and running in two minutes." center />
      <ol className="mt-14 grid gap-4 md:grid-cols-3">
        {steps.map(([t, d], i) => (
          <li key={t} className="reveal relative overflow-hidden rounded-3xl border border-line bg-card p-7" style={{ ["--delay" as string]: `${i * 110}ms` }}>
            <span className="display pointer-events-none absolute right-5 top-3 text-[88px] font-bold leading-none text-[var(--ghost)]" aria-hidden>
              {i + 1}
            </span>
            <span className="display grid h-10 w-10 place-items-center rounded-full bg-accent text-[15px] font-semibold text-on-accent">{i + 1}</span>
            <h3 className="display mt-6 text-[19px] font-semibold">{t}</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">{d}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Free() {
  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6">
      <div className="reveal relative overflow-hidden rounded-[32px] border border-line bg-gradient-to-br from-card-2 via-card to-bg-2 px-6 py-16 text-center sm:px-14">
        <div className="pointer-events-none absolute -top-32 left-1/2 h-64 w-[640px] -translate-x-1/2 rounded-full opacity-60 blur-3xl" style={{ background: "rgb(245 184 46 / 0.15)" }} aria-hidden />
        <p className="display relative text-[30px] font-semibold leading-tight sm:text-[44px]">
          Free. <span className="text-muted">No premium tier.</span> No ads.
        </p>
        <p className="relative mx-auto mt-5 max-w-2xl text-[17px] leading-relaxed text-muted">
          Every feature is for everyone. Kronos Flight is open source, so you can see exactly what it does on your PC.
        </p>
        <div className="relative mt-7">
          <TextLink href={REPO_URL}>View the source on GitHub</TextLink>
        </div>
      </div>
    </section>
  );
}

export function DownloadCta({ os }: { os: Os }) {
  return (
    <section className="mx-auto max-w-7xl px-4 py-24 sm:px-6 sm:py-32">
      <div className="reveal relative overflow-hidden rounded-[32px] border border-accent/25 px-6 py-16 text-center sm:px-14 sm:py-20" style={{ background: "radial-gradient(120% 140% at 50% 0%, rgb(59 130 246 / 0.22), rgb(22 22 24) 60%)" }}>
        <h2 className="display text-[32px] font-semibold leading-tight sm:text-[48px]">Ready for your next flight?</h2>
        <p className="mx-auto mt-4 max-w-xl text-[17px] text-muted">Download Kronos Flight, sign in, and your next flight is logged by itself.</p>
        <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
          {(["windows", "mac", "linux"] as Os[]).map((o) => {
            const Icon = osIcon[o];
            return (
              <a key={o} href={`${DOWNLOAD_PAGE}#${o}`} className={`${o === os ? btn.primary : btn.secondary} w-full sm:w-auto`}>
                <Icon width={18} height={18} /> {OS_NAME[o]}
              </a>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const FAQ = [
  ["Is Kronos Flight really free?", "Yes. There is no premium tier and no ads; every feature is for everyone. The code is open source under the MIT licence."],
  [
    "Which simulators are supported?",
    "Microsoft Flight Simulator 2020 and 2024 (through SimConnect) and X-Plane 11 and 12 (through its network data). The app finds the simulator by itself; MSFS on another PC works over SimConnect TCP.",
  ],
  ["Do I need SimBrief?", "No. Flights are tracked without a plan. With your SimBrief username, Kronos Flight adds the route, schedule and top of climb and descent, and tells you if you are early or late."],
  ["Does it work with VATSIM and IVAO?", "Yes. You can show VATSIM and IVAO traffic on the map, and your flights are tracked the same way when you fly online."],
  ["What is the web companion?", "The same app in your browser at kronosflight.nl/app. Sign in to follow a flight live from your phone or laptop, browse your logbook, or open a flight someone shared. Tracking itself needs the desktop app."],
  ["Is there a light theme?", "Yes. In Settings → Appearance you choose dark, light or follow your computer, and any accent colour on the colour wheel."],
  ["Can other people see my flights?", "Only if you want. Your profile and each flight can be public or private, and you can delete your account and all its data at any time in Settings."],
  [
    "Windows says the app is unrecognised. Is it safe?",
    "Kronos Flight is not yet signed with a paid code-signing certificate, so Windows SmartScreen may warn the first time. Choose More info, then Run anyway. The installer is built from the public source code on GitHub.",
  ],
];

export function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-3xl px-4 pb-8 sm:px-6">
      <Heading eyebrow="FAQ" title="Questions, answered." center />
      <div className="mt-12 divide-y divide-line rounded-3xl border border-line bg-card">
        {FAQ.map(([q, a]) => (
          <details key={q} className="reveal group px-6 py-1 [&_summary::-webkit-details-marker]:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[16px] font-semibold">
              {q}
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line text-muted transition-transform duration-300 group-open:rotate-45" aria-hidden>
                <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <path d="M6 1v10M1 6h10" />
                </svg>
              </span>
            </summary>
            <p className="pb-5 pr-10 text-[15px] leading-relaxed text-muted">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
