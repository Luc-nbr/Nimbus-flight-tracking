import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowIcon, DownloadIcon, GithubIcon } from "./icons";
import { useTheme } from "./theme";
import { APP_URL, DOWNLOAD_PAGE, REPO_URL, page } from "./site";

/** The Kronos Flight mark: a cloud in blue to cyan with an aircraft cut out (same as the app, brand/logo-mark.svg). */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="8 9 48 48" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`kf-g-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#60a5fa" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
        <mask id={`kf-m-${id}`}>
          <rect x="0" y="0" width="64" height="64" fill="#fff" />
          <path
            d="M21.5 11.2 14 9.2 9.6 2.5H7.8l2.4 6.3-5 .1-1.8-2.2H2l1.2 4.3L2 15.3h1.4l1.8-2.2 5 .1-2.4 6.3h1.8l4.4-6.7 7.5-2c.6-.2.6-1.4 0-1.6z"
            transform="translate(21 25) scale(1.05) rotate(-18 12 9)"
            fill="#000"
          />
        </mask>
      </defs>
      <path d="M20 47 A9 9 0 0 1 20.04 29 A12 12 0 0 1 43.75 25.58 A9.5 9.5 0 0 1 45 47 Z" fill={`url(#kf-g-${id})`} mask={`url(#kf-m-${id})`} />
    </svg>
  );
}

export function Brand() {
  return (
    <a href={page("home")} className="flex items-center gap-2.5" aria-label="Kronos Flight home">
      <Logo />
      <span className="display whitespace-nowrap text-[14px] font-semibold uppercase tracking-[0.08em]">
        Kronos<span className="ml-[0.4em] font-normal text-muted">Flight</span>
      </span>
    </a>
  );
}

export const btn = {
  primary:
    "inline-flex items-center justify-center gap-2 rounded-full bg-accent px-5 py-3 text-[15px] font-semibold text-on-accent shadow-[0_10px_30px_-10px_rgb(37_99_235/0.55)] transition hover:-translate-y-0.5 hover:bg-accent-strong active:translate-y-0",
  secondary:
    "inline-flex items-center justify-center gap-2 rounded-full border border-hair-strong bg-fill px-5 py-3 text-[15px] font-semibold text-text transition hover:-translate-y-0.5 hover:border-hair-strong hover:bg-fill-strong active:translate-y-0",
  small:
    "inline-flex items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-on-accent transition hover:bg-accent-strong",
};

const LINKS = [
  ["Tour", page("home", "#tour")],
  ["Features", page("home", "#features")],
  ["Companion", page("home", "#companion")],
  ["FAQ", page("home", "#faq")],
  ["Download", DOWNLOAD_PAGE],
] as const;

export function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 12);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${scrolled || open ? "border-b border-line bg-bg/75 backdrop-blur-xl" : "border-b border-transparent"}`}
    >
      <nav className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6" aria-label="Main">
        <Brand />
        <ul className="ml-6 hidden items-center gap-1 md:flex">
          {LINKS.map(([label, href]) => (
            <li key={href}>
              <a href={href} className="rounded-full px-3.5 py-2 text-[14px] text-muted transition hover:text-text">
                {label}
              </a>
            </li>
          ))}
        </ul>
        <div className="ml-auto hidden items-center gap-2 md:flex">
          <ThemeToggle />
          <a href={APP_URL} className="rounded-full px-4 py-2 text-[14px] font-medium text-text transition hover:bg-fill-strong">
            Sign in
          </a>
          <a href={DOWNLOAD_PAGE} className={btn.small}>
            <DownloadIcon width={16} height={16} /> Download
          </a>
        </div>
        <span className="ml-auto md:hidden">
          <ThemeToggle />
        </span>
        <button
          className="grid h-10 w-10 place-items-center rounded-full text-text hover:bg-fill-strong md:hidden"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? "Close menu" : "Open menu"}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            {open ? <path d="M5 5l10 10M15 5 5 15" /> : <path d="M3 6h14M3 10h14M3 14h14" />}
          </svg>
        </button>
      </nav>
      {open && (
        <div className="border-t border-line px-4 pb-5 pt-2 md:hidden">
          <ul className="space-y-1">
            {LINKS.map(([label, href]) => (
              <li key={href}>
                <a href={href} onClick={() => setOpen(false)} className="block rounded-xl px-3 py-3 text-[16px] text-text hover:bg-fill-strong">
                  {label}
                </a>
              </li>
            ))}
          </ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <a href={APP_URL} className={btn.secondary}>
              Sign in
            </a>
            <a href={DOWNLOAD_PAGE} className={btn.primary}>
              Download
            </a>
          </div>
        </div>
      )}
    </header>
  );
}

/** Sun / moon: switches between light and dark (the choice is remembered). */
function ThemeToggle() {
  const [, theme, set] = useTheme();
  const light = theme === "light";
  return (
    <button
      onClick={() => set(light ? "dark" : "light")}
      className="grid h-10 w-10 place-items-center rounded-full text-muted transition hover:bg-fill-strong hover:text-text"
      aria-label={light ? "Switch to the dark theme" : "Switch to the light theme"}
      title={light ? "Dark theme" : "Light theme"}
    >
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {light ? (
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
          </>
        )}
      </svg>
    </button>
  );
}

/** System / light / dark, in the footer. */
function ThemeChoiceControl() {
  const [choice, , set] = useTheme();
  return (
    <div className="inline-flex rounded-full border border-hair p-0.5" role="radiogroup" aria-label="Theme">
      {(["system", "light", "dark"] as const).map((c) => (
        <button
          key={c}
          role="radio"
          aria-checked={choice === c}
          onClick={() => set(c)}
          className={`rounded-full px-3 py-1 text-[12px] capitalize transition ${choice === c ? "bg-fill-strong text-text" : "text-muted hover:text-text"}`}
        >
          {c}
        </button>
      ))}
    </div>
  );
}

export function Footer() {
  const col = (title: string, links: [string, string][]) => (
    <div>
      <h3 className="text-[13px] font-semibold text-text">{title}</h3>
      <ul className="mt-3 space-y-2">
        {links.map(([l, h]) => (
          <li key={l}>
            <a href={h} className="text-[14px] text-muted transition hover:text-text">
              {l}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <footer className="border-t border-line bg-bg">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Brand />
          <p className="mt-4 max-w-xs text-[14px] leading-relaxed text-muted">Free flight tracking for Microsoft Flight Simulator and X-Plane. No premium tier, no ads.</p>
          <a href={REPO_URL} className="mt-5 inline-flex items-center gap-2 text-[14px] text-muted transition hover:text-text">
            <GithubIcon width={18} height={18} /> Open source on GitHub
          </a>
        </div>
        {col("Product", [
          ["Features", page("home", "#features")],
          ["Web companion", page("home", "#companion")],
          ["Download", DOWNLOAD_PAGE],
        ])}
        {col("Account", [
          ["Sign in", APP_URL],
          ["Create an account", APP_URL],
        ])}
        {col("About", [
          ["FAQ", page("home", "#faq")],
          ["Privacy", page("privacy")],
          ["Source code", REPO_URL],
        ])}
      </div>
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 border-t border-line px-4 py-6 text-[12px] leading-relaxed text-muted sm:px-6">
        <ThemeChoiceControl />
        <span className="max-w-3xl">
        © {new Date().getFullYear()} Kronos Flight. Not affiliated with Microsoft, Asobo Studio or Laminar Research. Microsoft Flight Simulator and X-Plane are trademarks of their
        respective owners.
        </span>
      </div>
    </footer>
  );
}

/** Section heading: eyebrow, title, intro. */
export function Heading({ eyebrow, title, children, center }: { eyebrow: string; title: ReactNode; children?: ReactNode; center?: boolean }) {
  return (
    <div className={`reveal max-w-2xl ${center ? "mx-auto text-center" : ""}`}>
      <p className="text-[13px] font-semibold uppercase tracking-[0.2em] text-accent">{eyebrow}</p>
      <h2 className="display mt-4 text-[32px] font-semibold leading-[1.08] sm:text-[44px]">{title}</h2>
      {children && <p className="mt-5 text-[17px] leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

export function Page({ children }: { children: ReactNode }) {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-on-accent">
        Skip to content
      </a>
      <Nav />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="group inline-flex items-center gap-1.5 text-[15px] font-semibold text-accent">
      {children}
      <ArrowIcon width={16} height={16} className="transition group-hover:translate-x-0.5" />
    </a>
  );
}
