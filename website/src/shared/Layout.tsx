import { useEffect, useState, type ReactNode } from "react";
import { ArrowIcon, DownloadIcon, GithubIcon } from "./icons";
import { APP_URL, DOWNLOAD_PAGE, REPO_URL } from "./site";

export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" fill="none">
      <path d="M3 23.5h26" stroke="var(--accent)" strokeWidth="2.5" />
      <path d="M8.5 18.5 16 8l7.5 10.5" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="miter" />
      <path d="M13 18.5h6" stroke="var(--text)" strokeWidth="2.5" opacity="0.55" />
    </svg>
  );
}

export function Brand() {
  return (
    <a href="/" className="flex items-center gap-2.5" aria-label="Kronos Flight home">
      <Logo />
      <span className="display whitespace-nowrap text-[14px] font-semibold uppercase tracking-[0.18em]">
        Kronos<span className="ml-[0.4em] font-normal text-muted">Flight</span>
      </span>
    </a>
  );
}

export const btn = {
  primary:
    "inline-flex items-center justify-center gap-2 rounded-full bg-accent px-5 py-3 text-[15px] font-semibold text-on-accent shadow-[0_10px_30px_-10px_rgb(255_107_61/0.7)] transition hover:-translate-y-0.5 hover:bg-accent-strong active:translate-y-0",
  secondary:
    "inline-flex items-center justify-center gap-2 rounded-full border border-white/12 bg-white/[0.04] px-5 py-3 text-[15px] font-semibold text-text transition hover:-translate-y-0.5 hover:border-white/25 hover:bg-white/[0.08] active:translate-y-0",
  small:
    "inline-flex items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[13px] font-semibold text-on-accent transition hover:bg-accent-strong",
};

const LINKS = [
  ["Features", "/#features"],
  ["Companion", "/#companion"],
  ["FAQ", "/#faq"],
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
          <a href={APP_URL} className="rounded-full px-4 py-2 text-[14px] font-medium text-text transition hover:bg-white/[0.06]">
            Sign in
          </a>
          <a href={DOWNLOAD_PAGE} className={btn.small}>
            <DownloadIcon width={16} height={16} /> Download
          </a>
        </div>
        <button
          className="ml-auto grid h-10 w-10 place-items-center rounded-full text-text hover:bg-white/[0.06] md:hidden"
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
                <a href={href} onClick={() => setOpen(false)} className="block rounded-xl px-3 py-3 text-[16px] text-text hover:bg-white/[0.05]">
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
          ["Features", "/#features"],
          ["Web companion", "/#companion"],
          ["Download", DOWNLOAD_PAGE],
        ])}
        {col("Account", [
          ["Sign in", APP_URL],
          ["Create an account", APP_URL],
        ])}
        {col("About", [
          ["FAQ", "/#faq"],
          ["Privacy", "/privacy/"],
          ["Source code", REPO_URL],
        ])}
      </div>
      <div className="mx-auto max-w-7xl border-t border-line px-4 py-6 text-[12px] leading-relaxed text-muted sm:px-6">
        © {new Date().getFullYear()} Kronos Flight. Not affiliated with Microsoft, Asobo Studio or Laminar Research. Microsoft Flight Simulator and X-Plane are trademarks of their
        respective owners.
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
