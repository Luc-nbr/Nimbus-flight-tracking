/** Links and facts shared by every page. */
export const REPO = "luc-nbr/nimbus-flight-tracking";
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;

/** Preview build (all pages flat in one folder, relative links): VITE_FLAT=1. */
const FLAT = import.meta.env.VITE_FLAT === "1";

/** A file from public/, e.g. asset("shots/stats.webp"); works under any base path. */
export const asset = (p: string) => `${import.meta.env.BASE_URL}${p.replace(/^\//, "")}`;

/** Link to one of the site's pages, optionally with a #hash. */
export const page = (name: "home" | "download" | "privacy", hash = "") =>
  (FLAT ? `./${name === "home" ? "index" : name}.html` : name === "home" ? "/" : `/${name}/`) + hash;

export const APP_URL = FLAT ? "https://kronosflight.nl/app/" : "/app/";
export const DOWNLOAD_PAGE = page("download");
