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
  /** The source showed that the list ends here: not a full page, and no error. */
  end?: boolean;
}

export interface Search {
  /** The moment to find: usually now, or later to fill a gap. */
  now: number;
  /** The moment of asking: the list ends some hours after it. */
  asked: number;
  /** Enough flights from then on: stop. */
  minUpcoming: number;
  /** Every page is one request. */
  maxPages: number;
  /** Where now was the last time: look there first. */
  startPage?: number;
}

export interface Found {
  flights: BoardFlight[];
  /** The pages read. */
  pages: number[];
  /** The page where now is, and how long it lasts, for the next search. */
  start: number | null;
  length: number;
  /** Between these times every flight is in. */
  covered: { from: number; to: number }[];
}

/** Aim a little before now, for flights running late. */
const LATE_MS = 15 * 60_000;
/** The list runs at most 10 hours ahead, often less; its end means nothing more until about then. */
const AHEAD_MS = 6 * 3600_000;
const EDGE_MS = 60_000;
/** Starting this late after `now` is close enough: do not spend a page on going back. */
const NEAR_MS = 30 * 60_000;

/** First and last time on a page. The list is ordered by schedule, not by delay. */
function span(p: Page): [number, number] | null {
  const times = p.flights
    .map((f) => Date.parse(f.scheduled ?? f.revised ?? f.actual ?? ""))
    .filter((t) => !Number.isNaN(t));
  return times.length ? [Math.min(...times), Math.max(...times)] : null;
}

/** `load` gives null when no more requests may be made: then what is in is all there is. */
export async function collectAround(load: (page: number) => Promise<Page | null>, s: Search): Promise<Found> {
  const got = new Map<number, Page>();
  const get = async (n: number) => {
    const p = await load(n);
    if (p) got.set(n, p);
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
  let page = Math.max(0, s.startPage ?? 0);
  while (got.size < s.maxPages) {
    const p = await get(page);
    if (!p) break;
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
      if (lo < 0) pace = 1 / Math.max(t[1] - t[0], 60_000);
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
    if (hi !== null && lo < 0 && hiStart !== null) guess = hi - Math.ceil((hiStart - from) * pace);
    else if (hi !== null) guess = hiStart === null || hiStart <= loEnd ? Math.floor((lo + hi) / 2) : lo + 1 + Math.floor(((from - loEnd) / (hiStart - loEnd)) * (hi - lo - 1));
    page = Math.min(Math.max(guess, lo + 1), hi === null ? lo + 100 : hi - 1);
  }
  // Out of pages while searching: the earliest page after now is the best there is.
  start ??= hi;

  // Read on without gaps: a page further on, seen while searching, does not count yet.
  if (start !== null) {
    let upcoming = 0;
    for (let n = start; got.has(n); n++) {
      upcoming += got.get(n)!.flights.filter((f) => Date.parse(f.revised ?? f.scheduled ?? "") >= s.now).length;
      if (!got.get(n)!.more || got.size >= s.maxPages || upcoming >= s.minUpcoming) break;
      if (!got.has(n + 1) && !(await get(n + 1))) break;
    }
  }
  const first = span(got.get(start ?? -1) ?? { flights: [], more: false });
  const pages = [...got.keys()].sort((a, b) => a - b);
  // Pages in a row leave nothing out. Flights of the minute at either edge may be on the next page.
  const covered: Found["covered"] = [];
  for (let i = 0; i < pages.length; i++) {
    let from = pages[i] === 0 ? Math.min(s.asked, span(got.get(0)!)?.[0] ?? s.asked) : (span(got.get(pages[i])!)?.[0] ?? NaN) + EDGE_MS;
    let to = NaN;
    for (; ; i++) {
      const p = got.get(pages[i])!;
      const t = span(p);
      if (Number.isNaN(from) && t) from = t[0] + EDGE_MS;
      // An empty or refused page says nothing: we know up to the last flight we saw.
      if (t) to = t[1] - EDGE_MS;
      if (p.end) to = Math.max(s.asked + AHEAD_MS, t?.[1] ?? 0);
      if (pages[i + 1] !== pages[i] + 1) break;
    }
    if (to > from) covered.push({ from, to });
  }
  return { flights: pages.flatMap((n) => got.get(n)!.flights), pages, start, length: first ? first[1] - first[0] : 0, covered };
}
