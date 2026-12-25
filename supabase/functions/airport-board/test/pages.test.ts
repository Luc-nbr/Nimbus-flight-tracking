// Run: node --import tsx --test supabase/functions/airport-board/test/pages.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAirLabs, since } from "../normalize.ts";
import { collectAround } from "../pages.ts";

const NOW = Date.parse("2026-12-25T19:14:00Z");
const HOUR = 3600_000;
const search = { now: NOW, asked: NOW, minUpcoming: 20, maxPages: 5 };

/** An airport's list like AirLabs': by time, 50 a page, two codeshares per real flight. */
function airport(rows: number, back: number, ahead: number, rate: (x: number) => number = (x) => x) {
  const all = Array.from({ length: rows }, (_, i) => {
    const t = new Date(NOW - back + rate(i / rows) * (back + ahead)).toISOString().slice(0, 16).replace("T", " ");
    return { flight_iata: `KL${i}`, dep_time_utc: t, arr_iata: "LHR", ...(i % 3 ? { cs_flight_iata: "KL1" } : {}) };
  });
  const asked: number[] = [];
  const load = async (page: number) => {
    asked.push(page);
    const items = all.slice(page * 50, page * 50 + 50);
    return { flights: parseAirLabs(items, "departures", "UTC"), more: (page + 1) * 50 < all.length, end: (page + 1) * 50 >= all.length && (items.length > 0 || page === 0) };
  };
  return { load, asked };
}
const upcoming = (l: { scheduled: string | null }[]) => l.filter((f) => Date.parse(f.scheduled!) >= NOW).length;
const firstUp = (l: { scheduled: string | null }[]) => Math.min(...l.map((f) => Date.parse(f.scheduled!)).filter((t) => t >= NOW));

test("the old way finds nothing at a busy airport", async () => {
  const { load } = airport(2400, 14 * HOUR, 10 * HOUR);
  const four = (await Promise.all([0, 1, 2, 3].map(load))).flatMap((p) => p.flights);
  assert.equal(since(four, new Date(NOW - HOUR)).length, 0);
});

test("a busy airport: jumps to now, within five requests", async () => {
  for (const [rows, back] of [[2400, 14], [1200, 6], [900, 18], [3500, 20], [600, 3]]) {
    const { load, asked } = airport(rows, back * HOUR, 10 * HOUR);
    const { flights } = await collectAround(load, search);
    assert.ok(asked.length <= 5, `${rows}: ${asked}`);
    assert.ok(upcoming(flights) >= 20, `${rows}/${back}: ${upcoming(flights)} upcoming, pages ${asked}`);
    assert.ok(firstUp(flights) - NOW <= 35 * 60_000, `${rows}/${back}: starts ${(firstUp(flights) - NOW) / 60_000} min after now, pages ${asked}`);
  }
});

test("quiet and busy hours: still flights from now on", async () => {
  // A slow night and a rush, and the other way around.
  for (const rate of [(x: number) => x ** 0.6, (x: number) => x ** 1.6]) {
    const { load, asked } = airport(2000, 14 * HOUR, 10 * HOUR, rate);
    const { flights } = await collectAround(load, search);
    assert.ok(asked.length <= 5);
    assert.ok(upcoming(flights) >= 10, `${upcoming(flights)} upcoming, pages ${asked}`);
  }
});

test("a small airport costs one request, and no page is asked twice", async () => {
  const small = airport(30, 6 * HOUR, 8 * HOUR);
  assert.equal((await collectAround(small.load, search)).flights.length, 10);
  assert.deepEqual(small.asked, [0]);
  const busy = airport(2400, 14 * HOUR, 10 * HOUR);
  await collectAround(busy.load, search);
  assert.equal(new Set(busy.asked).size, busy.asked.length);
});

test("a list that cannot be paged: known up to the last flight seen, no further", async () => {
  const { load } = airport(2400, 2 * HOUR, 10 * HOUR);
  const r = await collectAround(async (n) => (n ? { flights: [], more: false } : { ...(await load(0)), more: true }), search);
  const last = Math.max(...r.flights.map((f) => Date.parse(f.scheduled!)));
  assert.ok(r.flights.length > 0 && r.covered.length === 1);
  assert.ok(r.covered[0].to <= last, "says it knows hours it never saw");
});

test("nothing left today, an empty list, and a list without times", async () => {
  const over = airport(140, 10 * HOUR, -3 * HOUR);
  const r = await collectAround(over.load, search);
  assert.equal(since(r.flights, new Date(NOW - HOUR)).length, 0);
  assert.ok(over.asked.length <= 5);
  const none = airport(0, HOUR, HOUR);
  const e = await collectAround(none.load, search);
  assert.deepEqual([e.flights, e.pages], [[], [0]]);
  assert.ok(e.covered[0].to > NOW + 5 * HOUR, "an empty list is a complete one");
  const { flights } = await collectAround(async () => ({ flights: parseAirLabs([{ flight_iata: "X1" }], "departures", null), more: false }), search);
  assert.equal(flights.length, 1);
});
