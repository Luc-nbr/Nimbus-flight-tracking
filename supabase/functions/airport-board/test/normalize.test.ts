// Run: node --import tsx --test supabase/functions/airport-board/test/normalize.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { adbTime, fromOpenSky, localToUtc, parseAeroDataBox, parseAirLabs, since, tidy, withoutOldStatus } from "../normalize.ts";

// Shaped after AeroDataBox's OpenAPI AirportFidsContract / AirportFlightContract.
const adb = {
  departures: [
    {
      movement: {
        airport: { icao: "EGLL", iata: "LHR", name: "London Heathrow", municipalityName: "London", timeZone: "Europe/London" },
        scheduledTime: { utc: "2026-11-30 20:05Z", local: "2026-11-30 21:05+01:00" },
        revisedTime: { utc: "2026-11-30 20:20Z", local: "2026-11-30 21:20+01:00" },
        terminal: "1",
        gate: "D7",
        checkInDesk: "12-20",
        quality: ["Basic", "Live"],
      },
      number: "KL 1009",
      callSign: "KLM1009",
      status: "Delayed",
      codeshareStatus: "IsOperator",
      isCargo: false,
      aircraft: { reg: "PH-EXA", modeS: "4851A1", model: "Embraer 190" },
      airline: { name: "KLM", iata: "KL", icao: "KLM" },
    },
    {
      movement: {
        airport: { icao: "LFPG", iata: "CDG", name: "Paris Charles de Gaulle" },
        scheduledTime: { utc: "2026-11-30 19:40Z", local: "2026-11-30 20:40+01:00" },
        runwayTime: { utc: "2026-11-30 19:52Z", local: "2026-11-30 20:52+01:00" },
        gate: "C10",
      },
      number: "AF 1241",
      callSign: "AFR1241",
      status: "Departed",
      isCargo: false,
      aircraft: { model: "Airbus A320" },
      airline: { name: "Air France" },
    },
  ],
  arrivals: [],
};

test("AeroDataBox times become ISO UTC", () => {
  assert.equal(adbTime({ utc: "2026-11-30 20:05Z" }), "2026-11-30T20:05:00.000Z");
  assert.equal(adbTime(null), null);
});

test("AeroDataBox flights keep gate, terminal, aircraft and the other airport", () => {
  const board = parseAeroDataBox(adb);
  const kl = board.departures[0];
  assert.equal(kl.number, "KL1009", "written the same as other sources");
  assert.equal(kl.gate, "D7");
  assert.equal(kl.terminal, "1");
  assert.equal(kl.aircraft, "Embraer 190");
  assert.equal(kl.registration, "PH-EXA");
  assert.equal(kl.other?.icao, "EGLL");
  assert.equal(kl.other?.city, "London");
  assert.equal(kl.revised, "2026-11-30T20:20:00.000Z");
  assert.equal(board.departures[1].actual, "2026-11-30T19:52:00.000Z");
});

test("tidy sorts by time", () => {
  const sorted = tidy(parseAeroDataBox(adb).departures);
  assert.deepEqual(sorted.map((f) => f.number), ["AF1241", "KL1009"]);
});

test("AeroDataBox with both legs: this airport's gate, the other one's name and time", () => {
  const item = {
    number: "WA 1659", callSign: "KLC1659", status: "Boarding", isCargo: false,
    departure: { scheduledTime: { utc: "2026-12-26 08:05Z" }, gate: "B12", quality: ["Basic"] },
    arrival: { airport: { icao: "LIRQ", iata: "FLR", name: "Florence" }, scheduledTime: { utc: "2026-12-26 10:10Z" }, gate: "4", quality: ["Basic"] },
  };
  const [dep] = parseAeroDataBox({ departures: [item] }).departures;
  assert.deepEqual([dep.number, dep.callsign, dep.gate, dep.other?.icao], ["KL1659", "KLM1659", "B12", "LIRQ"]);
  assert.deepEqual([dep.scheduled, dep.otherScheduled], ["2026-12-26T08:05:00.000Z", "2026-12-26T10:10:00.000Z"]);
  const back = { ...item, departure: { ...item.arrival }, arrival: { ...item.departure } };
  const [arr] = parseAeroDataBox({ arrivals: [back] }).arrivals;
  assert.deepEqual([arr.gate, arr.other?.icao, arr.scheduled], ["B12", "LIRQ", "2026-12-26T08:05:00.000Z"]);
});

test("an old look-up keeps cancellations, not who is boarding", () => {
  const f = parseAeroDataBox(adb).departures[0];
  assert.deepEqual(withoutOldStatus([{ ...f, status: "Boarding" }, { ...f, status: "Canceled" }, { ...f, status: "Usual", source: "timetable" }]).map((x) => x.status), [null, "Canceled", "Usual"]);
});

test("OpenSky flights use the other airport and actual time", () => {
  const f = fromOpenSky({ icao24: "4851a1", firstSeen: 1764532800, estArrivalAirport: "EGLL", lastSeen: 1764536400, callsign: "KLM1009 " }, "departures");
  assert.equal(f.callsign, "KLM1009");
  assert.equal(f.other?.icao, "EGLL");
  assert.equal(f.actual, new Date(1764532800 * 1000).toISOString());
  assert.equal(f.source, "opensky");
});

// Shaped after https://airlabs.co/docs/schedules (v9).
const airlabsFull = {
  request: { has_more: false },
  response: [
    {
      airline_iata: "KL", airline_icao: "KLM", flight_iata: "KL1009", flight_icao: "KLM1009", flight_number: "1009",
      dep_iata: "AMS", dep_icao: "EHAM", dep_terminal: "2", dep_gate: "D7",
      dep_time: "2026-11-30 21:05", dep_time_utc: "2026-11-30 20:05", dep_estimated_utc: "2026-11-30 20:20",
      arr_iata: "LHR", arr_icao: "EGLL", arr_time: "2026-11-30 21:15", arr_time_utc: "2026-11-30 21:15",
      status: "scheduled", dep_delayed: 15, aircraft_icao: "E190",
    },
    // Codeshare entry for the same flight: dropped.
    {
      airline_iata: "DL", flight_iata: "DL9512", flight_number: "9512", cs_airline_iata: "KL", cs_flight_number: "1009",
      cs_flight_iata: "KL1009", dep_iata: "AMS", dep_time: "2026-11-30 21:05", arr_iata: "LHR",
    },
  ],
};

// Free plan: only codes and local times.
const airlabsFree = [
  { airline_iata: "HV", flight_iata: "HV5131", flight_number: "5131", dep_iata: "FAO", dep_time: "2026-07-01 09:30", arr_iata: "AMS", arr_time: "2026-07-01 13:25" },
];

test("local airport time becomes UTC, including summer time", () => {
  assert.equal(localToUtc("2026-11-30 21:05", "Europe/Amsterdam"), "2026-11-30T20:05:00.000Z");
  assert.equal(localToUtc("2026-07-01 13:25", "Europe/Amsterdam"), "2026-07-01T11:25:00.000Z");
  assert.equal(localToUtc("2026-07-01 13:25", "America/New_York"), "2026-07-01T17:25:00.000Z");
  assert.equal(localToUtc("2026-07-01 13:25", null), null);
  assert.equal(localToUtc("not a time", "UTC"), null);
});

test("AirLabs departures keep gate, terminal and UTC times; codeshares are dropped", () => {
  const deps = parseAirLabs(airlabsFull, "departures", "Europe/Amsterdam");
  assert.equal(deps.length, 1);
  const kl = deps[0];
  assert.equal(kl.number, "KL1009");
  assert.equal(kl.callsign, "KLM1009");
  assert.equal(kl.gate, "D7");
  assert.equal(kl.terminal, "2");
  assert.equal(kl.scheduled, "2026-11-30T20:05:00.000Z");
  assert.equal(kl.revised, "2026-11-30T20:20:00.000Z");
  assert.equal(kl.other?.icao, "EGLL");
  assert.equal(kl.other?.iata, "LHR");
  assert.equal(kl.status, "Delayed");
  assert.equal(kl.aircraft, "E190");
  assert.equal(kl.source, "airlabs");
});

test("AirLabs free-plan arrivals use local times in the board airport's zone", () => {
  const [f] = parseAirLabs(airlabsFree, "arrivals", "Europe/Amsterdam");
  assert.equal(f.scheduled, "2026-07-01T11:25:00.000Z");
  assert.equal(f.other?.iata, "FAO");
  assert.equal(f.other?.icao, null);
  assert.equal(f.gate, null);
  assert.equal(f.status, null);
});

test("AirLabs status maps to the board vocabulary", () => {
  const one = (status: string, direction: "departures" | "arrivals") =>
    parseAirLabs([{ flight_iata: "X1", status, dep_time_utc: "2026-11-30 10:00", arr_time_utc: "2026-11-30 11:00" }], direction, "UTC")[0].status;
  assert.equal(one("cancelled", "departures"), "Canceled");
  assert.equal(one("active", "departures"), "Departed");
  assert.equal(one("active", "arrivals"), "EnRoute");
  assert.equal(one("landed", "arrivals"), "Arrived");
});

test("since keeps flights from the cut-off on, and flights without a time", () => {
  const l = parseAirLabs(
    [
      { flight_iata: "OLD1", dep_time_utc: "2026-11-30 18:00" },
      { flight_iata: "DEP2", dep_time_utc: "2026-11-30 18:00", dep_actual_utc: "2026-11-30 21:30" },
      { flight_iata: "NEW3", dep_time_utc: "2026-11-30 22:30" },
      { flight_iata: "NONE" },
    ],
    "departures",
    "UTC",
  );
  assert.deepEqual(since(l, new Date("2026-11-30T21:00:00Z")).map((f) => f.number), ["DEP2", "NEW3", "NONE"]);
});
