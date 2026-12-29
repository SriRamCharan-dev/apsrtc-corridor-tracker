import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildCorridorResponse, ingestCorridorVehicles } from "../src/corridorEngine.js";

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
