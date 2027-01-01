import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildCorridorResponse,
  buildScheduledUpcoming,
  ingestCorridorVehicles,
  normalizeUpstreamError,
  parseTripUpdates,
} from "../src/corridorEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "data", "corridor_index.json"), "utf-8")
);

test("ingestCorridorVehicles filters off-corridor buses, deduplicates plates, and tags stale GPS", () => {
  const nowSec = 1798543500;
  const tripId = Object.keys(index.trips).find((id) => index.trips[id][1] === "PV");
  assert.ok(tripId, "Expected at least one Pallevelugu trip in corridor_index.json");

  const rawEntities = [
    // Eastbound live bus approaching Surampalem (near Rangampeta)
    {
      id: "e1",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.08965, longitude: 81.9859, bearing: 92, speed: 12.5 }, // 45 km/h
        timestamp: String(nowSec - 15),
        vehicle: { label: "AP05Z1111", licensePlate: "AP05Z1111" },
        occupancyStatus: "MANY_SEATS_AVAILABLE",
      },
    },
    // Duplicate older entry for same plate — should be ignored
    {
      id: "e1_old",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.07918, longitude: 81.8967, bearing: 90, speed: 10 },
        timestamp: String(nowSec - 90),
        vehicle: { label: "AP05Z1111", licensePlate: "AP05Z1111" },
      },
    },
    // Westbound old-signal bus near Peddapuram (>360s old)
    {
      id: "e2",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.0753, longitude: 82.14341, bearing: 272, speed: 0 },
        timestamp: String(nowSec - 420),
        vehicle: { label: "AP05Z2222", licensePlate: "AP05Z2222" },
        occupancyStatus: "STANDING_ROOM_ONLY",
      },
    },
    // Bus on same tripId but 400km away (should be excluded)
    {
      id: "e3_far",
      vehicle: {
        trip: { tripId },
        position: { latitude: 14.46, longitude: 78.83, bearing: 0, speed: 0 },
        timestamp: String(nowSec - 5),
        vehicle: { label: "AP05Z3333", licensePlate: "AP05Z3333" },
      },
    },
  ];

  const historyMap = new Map();
  const snap = ingestCorridorVehicles(rawEntities, index, historyMap, nowSec);
  assert.equal(snap.buses.length, 2, "Expected 2 deduped on-corridor buses");

  const eastBus = snap.buses.find((b) => b.plate === "AP05Z1111");
  assert.equal(eastBus.direction, "eastbound");
  assert.equal(eastBus.isStale, false);
  assert.equal(eastBus.ageSeconds, 15);
  assert.equal(eastBus.effectiveSpeedKmh, 45);
  assert.equal(eastBus.stopsAtGate, true);
  assert.equal(eastBus.occupancy.status, "MANY_SEATS_AVAILABLE");

  const westBus = snap.buses.find((b) => b.plate === "AP05Z2222");
  assert.equal(westBus.direction, "westbound");
  assert.equal(westBus.freshness, "stale");
  assert.equal(westBus.isStale, true);
  assert.equal(westBus.effectiveSpeedKmh, 32, "Expected 32 km/h local Pallevelugu fallback when speed=0");

  // Evening mode from Pragati Gate should show westBus as stale approaching with boardingCheck
  const eveningResp = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "evening", stopId: "surampalem-pragati", walkMins: 5 },
    nowSec
  );
  assert.equal(eveningResp.buses.length, 1);
  assert.equal(eveningResp.buses[0].plate, "AP05Z2222");
  assert.equal(eveningResp.buses[0].approachState, "STALE");
  assert.equal(eveningResp.buses[0].boardingCheck.stopsAtYou, "yes");
  assert.ok(eveningResp.buses[0].boardingCheck.destLabel);
  assert.ok(
    eveningResp.buses[0].distanceKm > 10 && eveningResp.buses[0].distanceKm < 12.5,
    `Expected ~11.2 km from Pragati Gate to Peddapuram, got ${eveningResp.buses[0].distanceKm}`
  );

  // Morning mode from Rajanagaram? Check eastBus is already past Rajanagaram (18.3 km vs 28.7 km)
  const morningFromSurampalem = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "morning", stopId: "surampalem-pragati", walkMins: 5 },
    nowSec
  );
  assert.equal(morningFromSurampalem.buses.length, 1);
  assert.equal(morningFromSurampalem.buses[0].plate, "AP05Z1111");
  assert.ok(morningFromSurampalem.buses[0].etaMins > 5);
  assert.equal(
    morningFromSurampalem.buses[0].leaveInMins,
    morningFromSurampalem.buses[0].etaMins - 5
  );
});

test("road-curve bearing alignment classifies westbound Samarlakota-to-Peddapuram bus correctly", () => {
  const nowSec = 1798543500;
  const tripId = Object.keys(index.trips).find((id) => index.trips[id][1] === "EXP");
  const rawEntities = [
    {
      id: "curve1",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.06269, longitude: 82.16227, bearing: 324.2, speed: 14 },
        timestamp: String(nowSec - 10),
        vehicle: { label: "AP39VA6282", licensePlate: "AP39VA6282" },
      },
    },
  ];
  const snap = ingestCorridorVehicles(rawEntities, index, new Map(), nowSec);
  assert.equal(snap.buses[0].direction, "westbound");
});

test("terminus loop exiting Rajamahendravaram respects GTFS dirHint over exit bearing", () => {
  const nowSec = 1798543500;
  const tripId = Object.keys(index.trips).find(
    (id) => index.trips[id][3] === "W" && id.includes("TPT")
  );
  assert.ok(tripId, "Expected a westbound Tirupathi trip in corridor_index.json");
  const rawEntities = [
    {
      id: "loop1",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.00143, longitude: 81.78946, bearing: 303.2, speed: 0 },
        timestamp: String(nowSec - 10),
        vehicle: { label: "AP39Z0010", licensePlate: "AP39Z0010" },
      },
    },
  ];
  const snap = ingestCorridorVehicles(rawEntities, index, new Map(), nowSec);
  assert.equal(snap.buses[0].direction, "westbound");
  assert.equal(snap.buses[0].directionReason, "gtfs-trip");
});

test("evening default stop is Pragati Engineering College Gate and buses snap onto the road", () => {
  const pragati = index.stops.find((s) => s.id === "surampalem-pragati");
  assert.ok(pragati, "Expected surampalem-pragati stop");
  assert.equal(pragati.shortName, "Pragati Gate");
  assert.ok(Math.abs(pragati.lat - 17.08498) < 0.001, `Unexpected Pragati lat: ${pragati.lat}`);
  assert.ok(Math.abs(pragati.lng - 82.05488) < 0.001, `Unexpected Pragati lng: ${pragati.lng}`);

  const nowSec = 1798543500;
  const tripId = Object.keys(index.trips).find((id) => index.trips[id][1] === "PV");
  const rawEntities = [
    // Slightly north of ADB Road near Rangampeta (~150m off) — should snap onto corridorLine
    {
      id: "snap1",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.0910, longitude: 81.9859, bearing: 90, speed: 11 },
        timestamp: String(nowSec - 10),
        vehicle: { label: "AP05Z7777", licensePlate: "AP05Z7777" },
      },
    },
    // Mid-corridor bus ~2.5 km off ADB Road — should be dropped by tightened 0.65 km buffer
    {
      id: "off1",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.108, longitude: 82.065, bearing: 90, speed: 11 },
        timestamp: String(nowSec - 10),
        vehicle: { label: "AP05Z8888", licensePlate: "AP05Z8888" },
      },
    },
    // Same plate as snap1 on a DIFFERENT simultaneous entity (unmatched far off-corridor vs matched on-corridor)
    {
      id: "dup_other_trip",
      vehicle: {
        position: { latitude: 17.118, longitude: 82.094, bearing: 320, speed: 8 },
        timestamp: String(nowSec - 5),
        vehicle: { label: "AP05Z7777", licensePlate: "AP05Z7777" },
      },
    },
  ];
  const snap = ingestCorridorVehicles(rawEntities, index, new Map(), nowSec);
  assert.equal(snap.buses.length, 1);
  const b = snap.buses[0];
  assert.equal(b.plate, "AP05Z7777");
  assert.equal(b.snappedToRoad, true);
  assert.ok(b.rawLat !== b.lat, "Expected rawLat to differ from snapped lat");
  assert.ok(b.perpDistKm > 0.05 && b.perpDistKm < 0.3, `Unexpected perpDistKm: ${b.perpDistKm}`);
});

test("accuracy v2: ETA range includes dwell & lag credit, jump guard drops >100 km/h teleports, and parked/off-lane unmatched buses are filtered", () => {
  const nowSec = 1798543500;
  const pvTrip = Object.keys(index.trips).find((id) => index.trips[id][1] === "PV");

  // 1. Seed history for AP05Z9999 near Samarlakota, then feed an impossible 20 km jump in 10s
  const historyMap = new Map();
  ingestCorridorVehicles(
    [
      {
        id: "j1",
        vehicle: {
          trip: { tripId: pvTrip },
          position: { latitude: 17.04604, longitude: 82.16825, bearing: 270, speed: 9 },
          timestamp: String(nowSec - 10),
          vehicle: { licensePlate: "AP05Z9999" },
        },
      },
    ],
    index,
    historyMap,
    nowSec
  );
  const afterJump = ingestCorridorVehicles(
    [
      {
        id: "j1",
        vehicle: {
          trip: { tripId: pvTrip },
          position: { latitude: 17.08498, longitude: 82.05488, bearing: 270, speed: 9 }, // ~12.8 km in 10s
          timestamp: String(nowSec),
          vehicle: { licensePlate: "AP05Z9999" },
        },
      },
      // Parked unmatched bus (speed = 0) directly on ADB Road — should be filtered out
      {
        id: "u_parked",
        vehicle: {
          position: { latitude: 17.08498, longitude: 82.05488, bearing: 270, speed: 0 },
          timestamp: String(nowSec - 20),
          vehicle: { licensePlate: "AP05Z0001" },
        },
      },
      // Moving unmatched bus crossing perpendicularly (bearing 180° across E-W SH15) — should be filtered out
      {
        id: "u_cross",
        vehicle: {
          position: { latitude: 17.08498, longitude: 82.05488, bearing: 180, speed: 10 },
          timestamp: String(nowSec - 20),
          vehicle: { licensePlate: "AP05Z0002" },
        },
      },
      // Legit moving westbound unmatched bus aligned to SH15 — should be kept
      {
        id: "u_ok",
        vehicle: {
          position: { latitude: 17.08498, longitude: 82.05488, bearing: 275, speed: 10 },
          timestamp: String(nowSec - 20),
          vehicle: { licensePlate: "AP05Z0003" },
        },
      },
    ],
    index,
    historyMap,
    nowSec
  );
  assert.equal(afterJump.stats.jumpGlitchesDropped, 1, "Expected impossible >100 km/h jump dropped");
  assert.equal(afterJump.buses.some((b) => b.plate === "AP05Z0001"), false, "Expected parked unmatched dropped");
  assert.equal(afterJump.buses.some((b) => b.plate === "AP05Z0002"), false, "Expected cross-road unmatched dropped");
  assert.equal(afterJump.buses.some((b) => b.plate === "AP05Z0003"), true, "Expected moving aligned unmatched kept");

  // 2. Verify ETA range (etaLowMins <= etaHighMins) + dwell buffer for Pallevelugu passing Peddapuram
  const snap = ingestCorridorVehicles(
    [
      {
        id: "eta1",
        vehicle: {
          trip: { tripId: pvTrip },
          position: { latitude: 17.05348, longitude: 82.16674, bearing: 320, speed: 9.7 }, // ~35 km/h near Samarlakota
          timestamp: String(nowSec - 90),
          vehicle: { licensePlate: "AP05Z4444" },
        },
      },
    ],
    index,
    new Map(),
    nowSec
  );
  const eve = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "evening", stopId: "surampalem-pragati", walkMins: 3 },
    nowSec
  );
  const bus = eve.buses[0];
  assert.ok(bus.etaLowMins > 0, "Expected positive etaLowMins");
  assert.ok(bus.etaHighMins > bus.etaLowMins, `Expected ETA range, got ${bus.etaLowMins}-${bus.etaHighMins}`);
  assert.ok(bus.dwellMins >= 2, `Expected Peddapuram major stop dwell >=2m, got ${bus.dwellMins}`);
  assert.ok(bus.lagCreditMins >= 1.4, `Expected ~1.5m lag credit, got ${bus.lagCreditMins}`);
  assert.equal(bus.leaveInMins, bus.etaLowMins - 3, "Expected conservative early-end countdown");
});

test("morning mode preserves negative Hi-Tech spur chainage, computes real ETA, and reports crossed city landmark", () => {
  const nowSec = 1798543500;
  const hiTechIdx = index.stops.findIndex((s) => s.id === "13121");
  const hiTechTrip = Object.keys(index.trips).find(
    (id) =>
      index.trips[id][3] === "E" &&
      (index.trips[id][1] === "EXP" || index.trips[id][1] === "PV") &&
      index.trips[id][5].includes(hiTechIdx)
  );
  assert.ok(hiTechTrip, "Expected an eastbound trip serving Hi-Tech BS");

  const rawTripUpdates = {
    entity: [
      {
        id: "tu1",
        tripUpdate: {
          trip: { tripId: hiTechTrip },
          stopTimeUpdate: [
            {
              stopId: "13121",
              arrival: { delay: 480, time: String(nowSec + 600) },
            },
          ],
        },
      },
    ],
  };

  const tuMap = parseTripUpdates(rawTripUpdates, index.trips);
  assert.equal(tuMap.get(hiTechTrip)?.delayMins, 8, "Expected 480s delay parsed as 8m");
  assert.ok(tuMap.get(hiTechTrip)?.nextStopTimeLabel, "Expected IST nextStopTimeLabel");

  // Eastbound bus between Shelton Hotel (-2.33 km) and Tadithota Jn (-1.78 km), speed 0 -> city fallback 20 km/h
  const snap = ingestCorridorVehicles(
    [
      {
        id: "m1",
        vehicle: {
          trip: { tripId: hiTechTrip },
          position: { latitude: 16.9989, longitude: 81.7825, bearing: 260, speed: 0 },
          timestamp: String(nowSec - 25),
          vehicle: { licensePlate: "AP40Z0824" },
        },
      },
    ],
    index,
    new Map(),
    nowSec,
    rawTripUpdates
  );

  assert.equal(snap.buses.length, 1);
  const b = snap.buses[0];
  assert.equal(b.direction, "eastbound");
  assert.equal(b.positionBranch, "hitech");
  assert.ok(b.corridorKm < -1.5 && b.corridorKm > -2.5, `Expected negative Hi-Tech spur km, got ${b.corridorKm}`);
  assert.equal(b.effectiveSpeedKmh, 20, "Expected 20 km/h city fallback speed inside Rajahmundry");
  assert.equal(b.positionContext?.landmark, "Shelton Hotel");
  assert.equal(b.positionContext?.status, "crossed");
  assert.ok(b.lastSeenTime, "Expected IST lastSeenTime");
  assert.equal(b.scheduleDelayMins, 8);

  const morningResp = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "morning", stopId: "13121", walkMins: 5 },
    nowSec
  );
  assert.equal(morningResp.buses.length, 1);
  const mb = morningResp.buses[0];
  assert.ok(mb.distanceKm >= 1.8 && mb.distanceKm <= 2.4, `Expected ~2.1 km to Hi-Tech BS, got ${mb.distanceKm}`);
  assert.ok(mb.etaLowMins >= 4 && mb.etaHighMins >= mb.etaLowMins, `Expected real non-zero ETA range, got ${mb.etaLowMins}-${mb.etaHighMins}`);
  assert.match(mb.positionContext.summary, /Crossed Shelton Hotel/);

  // A via-hitech bus sitting at RJY RTC Complex (where Morampudi main line also starts at 0.0)
  // must stay on the Hi-Tech spur (-3.19 km) and show ~3.2 km / real ETA instead of 0-1m.
  const complexHtSnap = ingestCorridorVehicles(
    [
      {
        id: "m_complex_ht",
        vehicle: {
          trip: { tripId: hiTechTrip },
          position: { latitude: 17.00106, longitude: 81.78955, bearing: 100, speed: 0 },
          timestamp: String(nowSec - 15),
          vehicle: { licensePlate: "AP40Z0825" },
        },
      },
    ],
    index,
    new Map(),
    nowSec
  );
  const complexHtResp = buildCorridorResponse(
    { ...complexHtSnap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "morning", stopId: "13121", walkMins: 5 },
    nowSec
  );
  assert.equal(complexHtResp.buses.length, 1);
  const chb = complexHtResp.buses[0];
  assert.equal(chb.positionBranch, "hitech");
  assert.ok(chb.corridorKm <= -3.0, `Expected <= -3.0 km on Hi-Tech spur at RJY Complex, got ${chb.corridorKm}`);
  assert.ok(chb.distanceKm >= 3.0 && chb.distanceKm <= 3.3, `Expected ~3.2 km to Hi-Tech BS, got ${chb.distanceKm}`);
  assert.ok(chb.etaLowMins >= 8, `Expected real city ETA >= 8m, got ${chb.etaLowMins}-${chb.etaHighMins}m`);
});

test("Morampudi bypass trip is labeled Via Morampudi and does not claim to stop at Hi-Tech BS", () => {
  const nowSec = 1798543500;
  const hiTechIdx = index.stops.findIndex((s) => s.id === "13121");
  const mpTrip = Object.keys(index.trips).find(
    (id) =>
      index.trips[id][3] === "E" &&
      index.trips[id][1] === "PV" &&
      !index.trips[id][5].includes(hiTechIdx)
  );
  assert.ok(mpTrip, "Expected an eastbound Pallevelugu trip bypassing Hi-Tech BS");

  // Place bus directly on Morampudi Junction (16.99661, 81.802)
  const snap = ingestCorridorVehicles(
    [
      {
        id: "mp1",
        vehicle: {
          trip: { tripId: mpTrip },
          position: { latitude: 16.99661, longitude: 81.802, bearing: 105, speed: 6 },
          timestamp: String(nowSec - 20),
          vehicle: { licensePlate: "AP29Z3900" },
        },
      },
    ],
    index,
    new Map(),
    nowSec
  );
  assert.equal(snap.buses.length, 1);
  assert.equal(snap.buses[0].positionBranch, "morampudi");
  assert.equal(snap.buses[0].routeVariant, "via-morampudi");
  assert.equal(snap.buses[0].positionContext?.landmark, "Morampudi Jn");

  const morningResp = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "morning", stopId: "13121", walkMins: 5 },
    nowSec
  );
  assert.equal(morningResp.buses.length, 0, "Bus at Morampudi Jn (1.53 km) is already past Hi-Tech BS km 0");
  assert.equal(morningResp.passedBuses.length, 1);
  assert.equal(morningResp.passedBuses[0].boardingCheck?.stopsAtYou, "no");
  assert.equal(morningResp.passedBuses[0].boardingCheck?.boardingLabel, "Via Morampudi");

  // Also test when the Morampudi bypass bus is still sitting at RJY RTC Complex (km 0.00)
  const snapComplex = ingestCorridorVehicles(
    [
      {
        id: "mp2",
        vehicle: {
          trip: { tripId: mpTrip },
          position: { latitude: 17.00106, longitude: 81.78955, bearing: 105, speed: 0 },
          timestamp: String(nowSec - 10),
          vehicle: { licensePlate: "AP29Z3901" },
        },
      },
    ],
    index,
    new Map(),
    nowSec
  );
  const complexResp = buildCorridorResponse(
    { ...snapComplex, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "morning", stopId: "13121", walkMins: 5 },
    nowSec
  );
  assert.equal(complexResp.buses.length, 1);
  assert.equal(complexResp.buses[0].routeVariant, "via-morampudi");
  assert.equal(complexResp.buses[0].boardingCheck?.stopsAtYou, "no");
  assert.equal(complexResp.buses[0].boardingCheck?.boardingLabel, "Via Morampudi");
});

test("unmatched r029 Rajahmundry city bus is included while NH-16 tn28 Tuni bus is excluded", () => {
  const nowSec = 1798543500;
  const snap = ingestCorridorVehicles(
    [
      {
        id: "u_r029",
        vehicle: {
          trip: { routeId: "r029-kakinada-rajamahendravaram" },
          position: { latitude: 17.01045, longitude: 81.7785, bearing: 0, speed: 0 }, // Devi Chowk
          timestamp: String(nowSec - 30),
          vehicle: { licensePlate: "AP39Z1234" },
        },
      },
      {
        id: "u_tn28",
        vehicle: {
          trip: { routeId: "tn28-rajamahendravaram-tuni" },
          position: { latitude: 17.01045, longitude: 81.7785, bearing: 0, speed: 5 },
          timestamp: String(nowSec - 30),
          vehicle: { licensePlate: "AP39Z5678" },
        },
      },
    ],
    index,
    new Map(),
    nowSec
  );
  assert.equal(snap.buses.some((b) => b.plate === "AP39Z1234"), true, "Expected r029 bus at Devi Chowk kept");
  assert.equal(snap.buses.some((b) => b.plate === "AP39Z5678"), false, "Expected tn28 NH-16 Tuni bus dropped");
  const r029 = snap.buses.find((b) => b.plate === "AP39Z1234");
  assert.equal(r029.positionContext?.landmark, "Devi Chowk");
});

test("normalizeUpstreamError translates AbortError and HTTP 522 into clear messages", () => {
  const abortErr = Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
  const normAbort = normalizeUpstreamError(abortErr, "https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json");
  assert.equal(normAbort.code, "UPSTREAM_TIMEOUT");
  assert.match(normAbort.message, /maps\.reclaim\.city.*timed out/i);

  const norm522 = normalizeUpstreamError(
    new Error("HTTP 522 from https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json"),
    "https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json"
  );
  assert.equal(norm522.code, "UPSTREAM_HTTP_522");
  assert.match(norm522.message, /HTTP 522/);
});

test("offline response exposes feedStatus=offline, fallbackLinks, and upcoming scheduled timetable departures", () => {
  // 09:30 AM IST (04:00 UTC)
  const morningNowSec = Date.UTC(2027, 0, 1, 4, 0, 0) / 1000;
  const hiTech = index.stops.find((s) => s.id === "13121");
  const pragati = index.stops.find((s) => s.id === "surampalem-pragati");

  const mSched = buildScheduledUpcoming(index, {
    mode: "morning",
    boardingStop: hiTech,
    destinationStop: pragati,
    nowSec: morningNowSec,
  });
  assert.ok(mSched.length > 0, "Expected scheduled morning departures near 9:30 AM IST");
  assert.equal(mSched[0].source, "timetable");
  assert.match(mSched[0].depTimeLabel, /\d{1,2}:\d{2} (AM|PM)/);
  assert.ok(mSched.every((s) => s.inMins >= 0 && s.inMins <= 180));

  // Offline response at 4:30 PM IST (11:00 UTC) for Pragati Gate -> interpolated times
  const eveningNowSec = Date.UTC(2027, 0, 1, 11, 0, 0) / 1000;
  const offlineResp = buildCorridorResponse(
    {
      buses: [],
      stats: { statewideCount: 0, matchedTripsTotal: 0, corridorActiveCount: 0, eastboundCount: 0, westboundCount: 0, staleCount: 0, liveCount: 0 },
      upstreamStatus: null,
      fetchedAt: null,
      lastError: { code: "UPSTREAM_TIMEOUT", message: "Live GPS feed (maps.reclaim.city) timed out." },
    },
    index,
    { mode: "evening", stopId: "surampalem-pragati", walkMins: 3 },
    eveningNowSec
  );
  assert.equal(offlineResp.feedStatus, "offline");
  assert.ok(offlineResp.scheduledUpcoming.length > 0, "Expected scheduled evening fallback departures");
  assert.ok(offlineResp.scheduledUpcoming.some((s) => s.interpolated), "Expected Pragati Gate times interpolated between GTFS stops");
  assert.equal(offlineResp.fallbackLinks[0].url, "https://www.apsrtclivetrack.com/");
});
