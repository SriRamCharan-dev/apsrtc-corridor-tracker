export const SIGHTINGS_STORAGE_KEY = "adb_bus_sightings_v1";
const MAX_SIGHTING_AGE_SEC = 24 * 60 * 60; // Keep last-known sightings up to 24h for outage continuity
const SEARCHING_WINDOW_SEC = 45 * 60; // Normal live window for temporarily missing buses
const OFFLINE_SEARCHING_WINDOW_SEC = 24 * 60 * 60; // Show full 24h last-known pins while GPS feed is offline
const MAX_ENTRIES = 60;

export function loadSightings() {
  try {
    const raw = localStorage.getItem(SIGHTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveSightings(map) {
  try {
    localStorage.setItem(SIGHTINGS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors in private browsing
  }
}

function getSightingKey(bus) {
  return bus?.tripId ? `${bus.plate}::${bus.tripId}` : String(bus?.plate || bus?.id || "");
}

/**
 * Merge newly polled corridor buses into the persistent last-known sightings map.
 * Only advances a vehicle's record when its GPS timestamp is newer (never regresses).
 */
export function mergeSightings(prevMap, data, nowSec = Date.now() / 1000) {
  const next = { ...(prevMap || {}) };
  const incoming = [...(data?.buses || []), ...(data?.passedBuses || [])];

  for (const bus of incoming) {
    if (!bus || !bus.gpsTimestamp) continue;
    const key = getSightingKey(bus);
    if (!key) continue;

    const existing = next[key];
    if (existing && existing.gpsTimestamp > bus.gpsTimestamp) {
      continue;
    }

    const prevLandmark =
      existing?.positionContext?.landmark &&
      existing.positionContext.landmark !== bus.positionContext?.landmark
        ? existing.positionContext.landmark
        : bus.prevLandmark || existing?.prevLandmark || null;

    next[key] = {
      key,
      id: bus.id,
      plate: bus.plate,
      tripId: bus.tripId || null,
      tripMatched: Boolean(bus.tripMatched),
      routeName: bus.routeName,
      serviceLabel: bus.serviceLabel,
      serviceCategory: bus.serviceCategory,
      stopsAtGate: bus.stopsAtGate,
      routeVariant: bus.routeVariant || "main",
      boardingCheck: bus.boardingCheck || null,
      headsign: bus.headsign || "",
      direction: bus.direction,
      mode: bus.direction === "westbound" ? "evening" : "morning",
      lat: bus.lat,
      lng: bus.lng,
      bearing: bus.bearing,
      compass: bus.compass,
      corridorKm: bus.corridorKm,
      positionBranch: bus.positionBranch || "main",
      positionContext: bus.positionContext || null,
      prevLandmark,
      lastSeenTime: bus.lastSeenTime || "",
      occupancy: bus.occupancy || null,
      effectiveSpeedKmh: bus.effectiveSpeedKmh,
      speedSource: bus.speedSource,
      scheduleDelayMins: bus.scheduleDelayMins ?? null,
      gpsTimestamp: bus.gpsTimestamp,
      distanceKm: bus.distanceKm,
      etaLowMins: bus.etaLowMins ?? null,
      etaHighMins: bus.etaHighMins ?? null,
      stopSequence: bus.stopSequence || [],
      serviceNo: bus.serviceNo || "",
    };
  }

  // Prune old entries and cap total size
  const entries = Object.entries(next)
    .filter(([, s]) => s && nowSec - s.gpsTimestamp <= MAX_SIGHTING_AGE_SEC)
    .sort((a, b) => b[1].gpsTimestamp - a[1].gpsTimestamp)
    .slice(0, MAX_ENTRIES);

  return Object.fromEntries(entries);
}

/**
 * Return buses that were recently tracked while approaching the user's boarding stop
 * in the current mode, but are temporarily missing from the latest live GPS feed.
 */
export function getSearchingSightings(
  sightingsMap,
  currentBuses,
  passedBuses,
  mode,
  boardingStop,
  nowSec = Date.now() / 1000,
  { isOffline = false } = {}
) {
  if (!sightingsMap || !boardingStop) return [];
  const activeKeys = new Set();
  for (const b of [...(currentBuses || []), ...(passedBuses || [])]) {
    activeKeys.add(getSightingKey(b));
    if (b.plate) activeKeys.add(`plate::${b.plate}`);
  }

  const targetDirection = mode === "evening" ? "westbound" : "eastbound";
  const boardingKm = boardingStop.km;
  const maxAgeSec = isOffline ? OFFLINE_SEARCHING_WINDOW_SEC : SEARCHING_WINDOW_SEC;
  const maxResults = isOffline ? 12 : 6;
  const results = [];

  for (const s of Object.values(sightingsMap)) {
    if (!s || s.direction !== targetDirection) continue;
    if (activeKeys.has(s.key) || activeKeys.has(`plate::${s.plate}`)) continue;

    const ageSeconds = Math.max(0, Math.round(nowSec - s.gpsTimestamp));
    if (ageSeconds > maxAgeSec) continue;

    // Only keep buses whose last known position was still approaching this stop
    const signedKm = mode === "morning" ? boardingKm - s.corridorKm : s.corridorKm - boardingKm;
    if (signedKm < -0.25) continue;

    results.push({
      ...s,
      ageSeconds,
      freshness: "stale",
      isStale: true,
      isSearching: true,
      approachState: "SEARCHING",
      distanceKm: Number(Math.max(0, signedKm).toFixed(1)),
      etaMins: null,
      etaLowMins: null,
      etaHighMins: null,
      leaveInMins: null,
      nearestStop: s.positionContext
        ? {
            name: s.positionContext.landmark,
            fullName: s.positionContext.landmarkFull || s.positionContext.landmark,
            diffKm: s.positionContext.crossedKmAgo,
            status: s.positionContext.status,
            nextLandmark: s.positionContext.nextLandmark,
            summary: s.positionContext.summary,
          }
        : null,
    });
  }

  results.sort((a, b) => a.ageSeconds - b.ageSeconds);
  return results.slice(0, maxResults);
}
