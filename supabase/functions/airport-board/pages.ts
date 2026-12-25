// Finds the flights around now in a long list that is only served in pages.
// AirLabs lists an airport's flights from hours ago up to about 10 hours ahead,
// by time, and cannot start at a given time. At a busy airport the first pages
// hold only flights that have left, so jump to the page where now is.
// No Deno or Node APIs here, so the same file is unit-tested with Node.
import type { BoardFlight } from "./normalize.ts";

export interface Page {
  flights: BoardFlight[];
  /** There are pages after this one. */
  more: boolean;
}

export interface Search {
  now: number;
  /** Enough flights from now on: stop. */
  minUpcoming: number;
  /** Every page is one request. */
  maxPages: number;
}

/** Aim a little before now, for flights running late. */
const LATE_MS = 15 * 60_000;
/** Starting this late after `now` is close enough: do not spend a page on going back. */
const NEAR_MS = 30 * 60_000;

/** First and last time on a page. The list is ordered by schedule, not by delay. */
function span(p: Page): [number, number] | null {
  const times = p.flights
    .map((f) => Date.parse(f.scheduled ?? f.revised ?? f.actual ?? ""))
    .filter((t) => !Number.isNaN(t));
  return times.length ? [Math.min(...times), Math.max(...times)] : null;
}

export async function collectAround(load: (page: number) => Promise<Page>, s: Search): Promise<{ flights: BoardFlight[]; pages: number[] }> {
  const got = new Map<number, Page>();
  const get = async (n: number) => {
    const p = await load(n);
    got.set(n, p);
    return p;
  };

  const from = s.now - LATE_MS;
  // `lo` is the last page known to be over, `hi` the first known to start after `from`.
  let lo = -1;
  let hi: number | null = null;
  let hiStart: number | null = null;
  let loEnd = 0;
  let pace = 0; // pages per ms, between the last two pages that were over
  let start: number | null = null; // read on from here
  let page = 0;
  while (got.size < s.maxPages) {
    const p = await get(page);
    const t = span(p);
    if (!t && !p.more && page > 0) {
      hi = page; // past the end of the list
    } else if (!t || (t[0] <= from && t[1] >= from) || (page === 0 && t[1] >= from)) {
      start = page;
      break;
    } else if (t[1] < from) {
      if (lo < 0) pace = 1 / Math.max(t[1] - t[0], 60_000);
      else if (t[1] > loEnd) pace = (page - lo) / (t[1] - loEnd);
      lo = page;
      loEnd = t[1];
      if (!p.more) break; // the whole list is over
    } else {
      hi = page;
      hiStart = t[0];
      if (t[0] <= s.now + NEAR_MS) {
        start = page;
        break;
      }
    }
    if (hi !== null && hi - lo <= 1) {
      start = hi;
      break;
    }
    // Between two known pages: where the time falls. Past the end of the list: halve.
    // Else as many pages further as the time still to go, at the pace so far.
    let guess = lo + 1 + Math.floor((from - loEnd) * pace);
    if (hi !== null) guess = hiStart === null || hiStart <= loEnd ? Math.floor((lo + hi) / 2) : lo + 1 + Math.floor(((from - loEnd) / (hiStart - loEnd)) * (hi - lo - 1));
    page = Math.min(Math.max(guess, lo + 1), hi === null ? lo + 100 : hi - 1);
  }
  // Out of pages while searching: the earliest page after now is the best there is.
  start ??= hi;

  const upcoming = () => [...got.values()].flatMap((p) => p.flights).filter((f) => Date.parse(f.revised ?? f.scheduled ?? "") >= s.now).length;
  if (start !== null) {
    for (let n = start; got.get(n)?.more && got.size < s.maxPages && upcoming() < s.minUpcoming; n++) {
      if (!got.has(n + 1)) await get(n + 1);
    }
  }
  const pages = [...got.keys()].sort((a, b) => a - b);
  return { flights: pages.flatMap((n) => got.get(n)!.flights), pages };
}
