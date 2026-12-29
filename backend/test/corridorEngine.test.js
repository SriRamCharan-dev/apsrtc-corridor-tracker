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
    // Westbound stale bus near Peddapuram (>120s old)
    {
      id: "e2",
      vehicle: {
        trip: { tripId },
        position: { latitude: 17.0753, longitude: 82.14341, bearing: 272, speed: 0 },
        timestamp: String(nowSec - 185),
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
  assert.equal(westBus.isStale, true);
  assert.equal(westBus.effectiveSpeedKmh, 35, "Expected 35 km/h fallback when speed=0");

  // Evening mode from Surampalem Gate should show westBus as stale approaching
  const eveningResp = buildCorridorResponse(
    { ...snap, fetchedAt: nowSec * 1000, upstreamStatus: null, lastError: null },
    index,
    { mode: "evening", stopId: "surampalem-pragati", walkMins: 5 },
    nowSec
  );
  assert.equal(eveningResp.buses.length, 1);
  assert.equal(eveningResp.buses[0].plate, "AP05Z2222");
  assert.equal(eveningResp.buses[0].approachState, "STALE");
  assert.ok(eveningResp.buses[0].distanceKm > 8 && eveningResp.buses[0].distanceKm < 11);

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
        position: { latitude: 17.0618, longitude: 82.1297, bearing: 324.2, speed: 14 },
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
