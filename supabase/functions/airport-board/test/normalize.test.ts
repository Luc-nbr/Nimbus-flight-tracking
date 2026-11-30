// Run: node --import tsx --test supabase/functions/airport-board/test/normalize.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { adbTime, fromOpenSky, parseAeroDataBox, tidy } from "../normalize.ts";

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
  assert.equal(kl.number, "KL 1009");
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
  assert.deepEqual(sorted.map((f) => f.number), ["AF 1241", "KL 1009"]);
});

test("OpenSky flights use the other airport and actual time", () => {
  const f = fromOpenSky({ icao24: "4851a1", firstSeen: 1764532800, estArrivalAirport: "EGLL", lastSeen: 1764536400, callsign: "KLM1009 " }, "departures");
  assert.equal(f.callsign, "KLM1009");
  assert.equal(f.other?.icao, "EGLL");
  assert.equal(f.actual, new Date(1764532800 * 1000).toISOString());
  assert.equal(f.source, "opensky");
});
