import { useEffect, useState } from "react";

// One small SVG per country (flag-icons, MIT), loaded only when shown.
const FLAGS = import.meta.glob("../../../node_modules/flag-icons/flags/4x3/*.svg", { query: "?url", import: "default" }) as Record<
  string,
  () => Promise<string>
>;
const byCode = new Map(Object.entries(FLAGS).map(([path, load]) => [path.slice(path.lastIndexOf("/") + 1, -4), load]));
const cache = new Map<string, string>();

let names: Intl.DisplayNames | null = null;
try {
  names = new Intl.DisplayNames(["en"], { type: "region" });
} catch {
  names = null;
}
export const countryName = (code: string | null | undefined) => (code ? (names?.of(code.toUpperCase()) ?? code) : "");

/** The flag of an ISO 3166 country code (e.g. "NL"); nothing for unknown codes. */
export function Flag({ code, className = "" }: { code: string | null | undefined; className?: string }) {
  const key = code?.toLowerCase() ?? "";
  const [url, setUrl] = useState(() => cache.get(key) ?? null);
  useEffect(() => {
    const load = byCode.get(key);
    if (!load) {
      setUrl(null);
      return;
    }
    if (cache.has(key)) {
      setUrl(cache.get(key)!);
      return;
    }
    let alive = true;
    void load().then((u) => {
      cache.set(key, u);
      if (alive) setUrl(u);
    });
    return () => {
      alive = false;
    };
  }, [key]);
  if (!url) return null;
  const name = countryName(code);
  return <img src={url} alt={name} title={name} className={`inline-block h-[0.75em] w-[1em] shrink-0 rounded-[2px] object-cover align-[-0.05em] ${className}`} />;
}
