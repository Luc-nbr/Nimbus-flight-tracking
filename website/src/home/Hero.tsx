import { useEffect, useState } from "react";
import { Globe } from "../globe/Globe";
import { btn } from "../shared/Layout";
import { CheckIcon, osIcon } from "../shared/icons";
import { OS_NAME, detectOs, type Os } from "../shared/releases";
import { APP_URL, DOWNLOAD_PAGE } from "../shared/site";
import { FriendCard, LandingCard, LiveCard } from "./bits";

const SIMS = ["MSFS 2020", "MSFS 2024", "X-Plane 11", "X-Plane 12", "SimBrief", "VATSIM", "IVAO"];

export function Hero() {
  const [os, setOs] = useState<Os>("windows");
  useEffect(() => setOs(detectOs()), []);
  const Icon = osIcon[os];
  const d = (ms: number) => ({ animationDelay: `${ms}ms` });

  return (
    <section className="relative isolate overflow-hidden pt-28 sm:pt-32">
      {/* Background: grid, glows */}
      <div className="hero-grid pointer-events-none absolute inset-0 -z-10" aria-hidden />
      <div
        className="pointer-events-none absolute -right-40 -top-40 -z-10 h-[720px] w-[720px] rounded-full opacity-60 blur-3xl"
        style={{ background: "radial-gradient(circle, rgb(59 130 246 / 0.28), transparent 65%)" }}
        aria-hidden
      />
      <div
        className="pointer-events-none absolute -left-60 top-60 -z-10 h-[600px] w-[600px] rounded-full opacity-50 blur-3xl"
        style={{ background: "radial-gradient(circle, rgb(56 189 248 / 0.12), transparent 65%)" }}
        aria-hidden
      />

      <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:gap-6">
        <div className="relative z-10 text-center lg:text-left">
          <p className="rise inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[13px] text-muted" style={d(0)}>
            <span className="h-1.5 w-1.5 rounded-full bg-good" aria-hidden />
            Free for MSFS 2020 / 2024 and X-Plane 11 / 12
          </p>
          <h1 className="rise display mt-6 text-balance text-[40px] font-semibold leading-[1.04] sm:text-[56px] lg:text-[50px] xl:text-[60px]" style={d(120)}>
            <span className="lg:whitespace-nowrap">Every flight.</span>
            <br />
            <span className="text-sheen lg:whitespace-nowrap">Logged for you.</span>
          </h1>
          <p className="rise mx-auto mt-6 max-w-xl text-[17px] leading-relaxed text-muted sm:text-[18px] lg:mx-0" style={d(240)}>
            Kronos Flight runs next to your simulator and records every flight by itself: the route, block times, your landing rate and the screenshots you take.
            Follow it live from any browser.
          </p>
          <div className="rise mt-9 flex flex-col items-center gap-3 sm:flex-row sm:justify-center lg:justify-start" style={d(360)}>
            <a href={`${DOWNLOAD_PAGE}#${os}`} className={`${btn.primary} w-full sm:w-auto`}>
              <Icon width={18} height={18} /> Download for {OS_NAME[os]}
            </a>
            <a href={APP_URL} className={`${btn.secondary} w-full sm:w-auto`}>
              Open the web companion
            </a>
          </div>
          <ul className="rise mt-7 flex flex-wrap justify-center gap-x-5 gap-y-2 text-[13px] text-muted lg:justify-start" style={d(480)}>
            {["Free, no premium tier", "Open source", "Windows, macOS, Linux"].map((t) => (
              <li key={t} className="flex items-center gap-1.5">
                <CheckIcon width={15} height={15} className="text-good" /> {t}
              </li>
            ))}
          </ul>
        </div>

        <div className="rise relative mx-auto w-full max-w-[620px]" style={d(200)}>
          <Globe />
          <LiveCard className="float absolute left-[-2%] top-[6%] hidden sm:block" style={{ ["--dur" as string]: "8s" }} />
          <LandingCard className="float absolute bottom-[12%] right-[-2%] hidden sm:block" style={{ ["--dur" as string]: "7s", ["--delay" as string]: "-2s" }} />
          <FriendCard className="float absolute bottom-[0%] left-[6%] hidden md:flex" style={{ ["--dur" as string]: "9s", ["--delay" as string]: "-4s" }} />
        </div>
      </div>

      {/* Works with */}
      <div className="mx-auto mt-14 max-w-7xl px-4 pb-6 sm:px-6 lg:mt-6">
        <p className="text-center text-[12px] font-semibold uppercase tracking-[0.22em] text-muted/80">Works with</p>
        <div className="relative mt-5 overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_12%,#000_88%,transparent)]">
          <ul className="flex w-max gap-14" style={{ animation: "marquee 38s linear infinite" }} aria-label="Supported simulators and services">
            {[...SIMS, ...SIMS].map((s, i) => (
              <li key={i} aria-hidden={i >= SIMS.length} className="display whitespace-nowrap text-[18px] font-medium text-white/45">
                {s}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-b from-transparent to-bg" aria-hidden />
    </section>
  );
}
