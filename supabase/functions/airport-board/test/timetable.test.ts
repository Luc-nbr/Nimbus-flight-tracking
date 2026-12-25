// Run: node --import tsx --test supabase/functions/airport-board/test/timetable.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAirLabs } from "../normalize.ts";
import { collectAround } from "../pages.ts";
import { addLive, daysLater, mergeUsual, nextLookUp, pageFor, toSeen, usualFlights, type Earlier, type Span } from "../timetable.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-25T19:00:00Z");
/** A flight that was here at `time`, that many days back. */
const earlier = (number: string, time: number, daysBack: number[], extra: Partial<Earlier> = {}): Earlier => ({
  number, callsign: null, airline: null, other: "EGLL", aircraft: null, other_after: 4800, times: daysBack.map((d) => (time - d * DAY) / 1000), ...extra,
});
/** We know the evening of these days back. */
const known = (...daysBack: number[]): Span[] => daysBack.map((d) => ({ from: NOW - d * DAY - 2 * HOUR, to: NOW - d * DAY + 13 * HOUR }));
const usual = (list: Earlier[], covered: Span[] = []) => usualFlights("departures", list, covered, "Europe/Amsterdam", NOW - HOUR, NOW + 12 * HOUR);
const live = (rows: [string, string][]) => parseAirLabs(rows.map(([flight_iata, dep_time_utc]) => ({ flight_iata, dep_time_utc, arr_icao: "EGLL" })), "departures", null);

test("a flight is kept with both airports and times, once a day", () => {
  const f = parseAirLabs([{ flight_iata: "KL1009", flight_icao: "KLM1009", dep_time_utc: "2026-12-25 20:05", arr_time_utc: "2026-12-25 21:25", arr_iata: "LHR", arr_icao: "EGLL" }], "departures", null)[0];
  assert.equal(f.otherScheduled, "2026-12-25T21:25:00.000Z");
  const rows = toSeen("EHAM", "departures", [f, f]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].dep_icao, rows[0].arr_icao, rows[0].day, rows[0].arr_at], ["EHAM", "EGLL", "2026-12-25", "2026-12-25T21:25:00.000Z"]);
  const [arr] = toSeen("EGLL", "arrivals", [{ ...f, scheduled: f.otherScheduled!, otherScheduled: f.scheduled, other: { icao: "EHAM", iata: "AMS", name: null, city: null } }]);
  assert.deepEqual(arr, rows[0], "the same row seen from the other side");
  assert.equal(toSeen("EHAM", "departures", [{ ...f, other: { icao: null, iata: "XXX", name: null, city: null } }]).length, 0);
});

test("the same weekday decides when we know it", () => {
  const t = NOW + 2 * HOUR;
  const list = [earlier("KL1", t, [7]), earlier("KL2", t, [1, 2, 3])];
  assert.deepEqual(usual(list, known(1, 2, 3, 7)).map((f) => f.number), ["KL1"], "KL2 did not fly last week on this day");
  assert.deepEqual(usual(list, known(1, 2, 3)).map((f) => f.number), ["KL1", "KL2"], "last week unknown");
});

test("else most of the days we know", () => {
  const t = NOW + 2 * HOUR;
  assert.deepEqual(usual([earlier("KL1", t, [1, 2]), earlier("KL2", t, [2])], known(1, 2, 3)).map((f) => f.number), ["KL1"]);
});

test("a usual flight has a time, the other airport and says that it is not live", () => {
  const t = NOW + 2 * HOUR;
  const [f] = usual([{ ...earlier("KL1", t, []), times: [(t - DAY + 5 * 60_000) / 1000, (t - 7 * DAY) / 1000] }]);
  assert.equal(f.scheduled, new Date(t).toISOString(), "last week's time before yesterday's");
  assert.equal(f.otherScheduled, new Date(t + 80 * 60_000).toISOString());
  assert.deepEqual([f.status, f.source, f.other?.icao, f.registration], ["Usual", "timetable", "EGLL", null]);
  assert.equal(usual([earlier("KL1", NOW + 14 * HOUR, [7])]).length, 0, "too far ahead");
});

test("the clock time stays the same across summer time", () => {
  const winter = Date.parse("2026-03-27T09:00:00Z"); // 10:00 in Amsterdam
  assert.equal(new Date(daysLater(winter, 7, "Europe/Amsterdam")).toISOString(), "2026-04-03T08:00:00.000Z");
  assert.equal(daysLater(winter, 7, null), winter + 7 * DAY);
  const from = Date.parse("2026-04-03T06:00:00Z");
  const [f] = usualFlights("departures", [{ ...earlier("KL1", 0, []), times: [winter / 1000] }], [], "Europe/Amsterdam", from, from + 12 * HOUR);
  assert.equal(f.scheduled, "2026-04-03T08:00:00.000Z");
});

test("live wins for the hours it was asked about; usual flights fill the others", () => {
  const list = usual([earlier("KL1", NOW + HOUR, [7]), earlier("KL4", NOW + 5 * HOUR, [7]), earlier("KL5", NOW + 4.5 * HOUR, [7])]);
  assert.deepEqual(mergeUsual(live([["KL5", "2026-12-25 23:00"]]), [{ from: NOW, to: NOW + 2 * HOUR }], list).map((f) => f.number), ["KL5", "KL4"]);
  assert.equal(mergeUsual([], [], list).length, 3);
});

test("a new look-up adds to the earlier ones", () => {
  const old = live([["KL1", "2026-12-25 20:00"], ["KL2", "2026-12-25 20:30"], ["KL3", "2026-12-26 01:00"]]);
  const fresh = live([["KL1", "2026-12-25 20:10"]]);
  const board = addLive(old, fresh, [{ from: NOW, to: NOW + 3 * HOUR }]);
  assert.deepEqual(board.map((f) => f.number), ["KL3", "KL1"], "KL2 is no longer planned, KL3 was not asked about");
  assert.equal(board[1].scheduled, "2026-12-25T20:10:00.000Z");
});

test("AirLabs adds to what AeroDataBox said, and takes nothing away", () => {
  const [one, two] = live([["KL1", "2026-12-25 20:00"], ["KL2", "2026-12-25 20:30"]]).map((f) => ({ ...f, source: "aerodatabox" as const, gate: "D7", aircraft: "Embraer 190" }));
  const read = [{ from: NOW, to: NOW + 3 * HOUR }];
  const board = addLive([one, two], live([["KL1", "2026-12-25 20:10"]]), read);
  assert.deepEqual(board.map((f) => [f.number, f.gate, f.scheduled?.slice(11, 16)]), [["KL2", "D7", "20:30"], ["KL1", "D7", "20:10"]]);
  assert.deepEqual(addLive([one, two], [{ ...one, gate: "D8" }], read).map((f) => [f.number, f.gate]), [["KL1", "D8"]], "AeroDataBox itself may");
});

test("credits go to hours we do not know", () => {
  const next = (hoursAgo: number | null, covered: Span[]) => nextLookUp({ now: NOW, fetchedAt: hoursAgo === null ? null : NOW - hoursAgo * HOUR, covered, ttl: 2 * HOUR });
  assert.equal(next(null, [])?.reason, "first");
  assert.equal(next(0.2, []), null, "just looked up");
  assert.equal(next(1, [])?.reason, "gap");
  const gap = next(1, [{ from: NOW - HOUR, to: NOW + HOUR }]);
  assert.equal(gap?.reason, "gap");
  assert.ok(gap!.at > NOW + HOUR && gap!.at <= NOW + 1.5 * HOUR, "from where our knowledge ends");
  assert.equal(next(3, known(1)), null, "another day will do for now");
  assert.equal(next(5, known(1))?.reason, "weekday");
  assert.equal(next(12, known(7)), null, "all known");
  assert.equal(next(25, known(7))?.reason, "check");
});

test("the page to look at first follows the clock", () => {
  assert.equal(pageFor(null, 0), 0);
  const hint = { page: 10, lead: 0, length: HOUR / 2 };
  assert.equal(pageFor(hint, 0), 10);
  assert.equal(pageFor(hint, 5 * HOUR), 18);
  assert.equal(pageFor({ ...hint, page: 1, lead: 5 * HOUR }, 0), 0);
});

test("the last found page is the first one asked; no more credits ends the search", async () => {
  const all = Array.from({ length: 2400 }, (_, i) => new Date(NOW - 14 * HOUR + (i / 2400) * 24 * HOUR).toISOString());
  const shape = live([["X1", "2026-12-25 20:00"]])[0];
  const load = (asked: number[], credits = 99) => async (n: number) => {
    if (asked.length >= credits) return null;
    asked.push(n);
    return { flights: all.slice(n * 50, n * 50 + 50).map((scheduled) => ({ ...shape, scheduled })), more: n * 50 + 50 < all.length };
  };
  const s = { now: NOW, asked: NOW, minUpcoming: 20, maxPages: 6 };
  for (const startPage of [28, 27, 30, 24, 40, 60]) {
    const asked: number[] = [];
    const r = await collectAround(load(asked), { ...s, startPage });
    assert.ok(asked.length <= 4, `from ${startPage}: ${asked}`);
    assert.ok(r.flights.filter((f) => Date.parse(f.scheduled!) >= NOW).length >= 20, `from ${startPage}: ${asked}`);
    // What is called known really is in.
    const got = new Set(r.flights.map((f) => f.scheduled));
    for (const c of r.covered) assert.ok(all.filter((t) => Date.parse(t) >= c.from && Date.parse(t) <= c.to).every((t) => got.has(t)), `from ${startPage}: gap in what is covered`);
    assert.ok(r.covered.some((c) => c.to > NOW), `from ${startPage}: nothing covered`);
  }
  const asked: number[] = [];
  const none = await collectAround(load(asked, 0), s);
  assert.deepEqual([none.pages, none.covered], [[], []]);
  assert.equal((await collectAround(load(asked, 1), s)).pages.length, 1);
});
