import { useEffect, useState } from "react";
import { REPO } from "./site";

export type Os = "windows" | "mac" | "linux";

export interface Asset {
  name: string;
  url: string;
  size: number;
  /** What the file is, e.g. "Installer (.exe)". */
  kind: string;
  os: Os;
  primary: boolean;
}

export interface Release {
  version: string;
  date: string;
  url: string;
  assets: Asset[];
}

/** Classify a release file built by tauri-action. */
function classify(name: string): Omit<Asset, "name" | "url" | "size"> | null {
  const n = name.toLowerCase();
  if (n.endsWith(".sig") || n.endsWith(".json") || n.endsWith(".tar.gz")) return null;
  if (n.endsWith("-setup.exe")) return { os: "windows", kind: "Installer (.exe)", primary: true };
  if (n.endsWith(".msi")) return { os: "windows", kind: "Windows Installer (.msi)", primary: false };
  if (n.endsWith(".dmg")) return { os: "mac", kind: n.includes("aarch64") ? "Apple silicon (.dmg)" : n.includes("x64") ? "Intel (.dmg)" : "Universal (.dmg)", primary: !n.includes("x64") };
  if (n.endsWith(".appimage")) return { os: "linux", kind: "AppImage", primary: true };
  if (n.endsWith(".deb")) return { os: "linux", kind: "Debian / Ubuntu (.deb)", primary: false };
  if (n.endsWith(".rpm")) return { os: "linux", kind: "Fedora (.rpm)", primary: false };
  return null;
}

export function detectOs(): Os {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("mac")) return "mac";
  if (ua.includes("linux") && !ua.includes("android")) return "linux";
  return "windows";
}

export const OS_NAME: Record<Os, string> = { windows: "Windows", mac: "macOS", linux: "Linux" };

type State = { status: "loading" } | { status: "none" } | { status: "error" } | { status: "ready"; release: Release };

/** The latest published release on GitHub, read in the browser. */
export function useLatestRelease(): State {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } })
      .then(async (r) => {
        if (r.status === 404) return alive && setState({ status: "none" });
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        const assets: Asset[] = (j.assets ?? []).flatMap((a: { name: string; browser_download_url: string; size: number }) => {
          const c = classify(a.name);
          return c ? [{ ...c, name: a.name, url: a.browser_download_url, size: a.size }] : [];
        });
        if (alive) setState({ status: "ready", release: { version: String(j.tag_name ?? "").replace(/^v/, ""), date: j.published_at, url: j.html_url, assets } });
      })
      .catch(() => alive && setState({ status: "error" }));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

export const formatSize = (b: number) => `${(b / 1_048_576).toFixed(b > 100 * 1_048_576 ? 0 : 1)} MB`;
