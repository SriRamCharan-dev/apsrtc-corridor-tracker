import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ingestCorridorVehicles } from "../../backend/src/corridorEngine.js";

const DEFAULT_VEHICLES_URL =
  process.env.UPSTREAM_VEHICLES_URL ||
  "https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json";
const DEFAULT_STATUS_URL =
  process.env.UPSTREAM_STATUS_URL ||
  "https://maps.reclaim.city/apsrtc/rt/status.json";
const DEFAULT_TRIP_UPDATES_URL =
  process.env.UPSTREAM_TRIP_UPDATES_URL ||
  "https://maps.reclaim.city/apsrtc/rt/trip_updates.json";

export const CACHE_TTL_MS = Number(process.env.POLL_INTERVAL_MS || 15000);
const FETCH_TIMEOUT_MS = 9000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getGlobalState() {
  if (!globalThis.__apsrtcServerlessState) {
    globalThis.__apsrtcServerlessState = {
      index: null,
      historyMap: new Map(),
      inFlight: null,
      pollCount: 0,
      consecutiveFailures: 0,
      cache: {
        buses: [],
        stats: {
          statewideCount: 0,
          matchedTripsTotal: 0,
          corridorActiveCount: 0,
          eastboundCount: 0,
          westboundCount: 0,
          staleCount: 0,
          liveCount: 0,
        },
        upstreamStatus: null,
        fetchedAt: null,
        feedTimestamp: null,
        lastError: null,
      },
    };
  }
  return globalThis.__apsrtcServerlessState;
}

/** Load the ~41 KB static ADB Road corridor index once per warm container. */
export function getCorridorIndex() {
  const state = getGlobalState();
  if (state.index) return state.index;

  const candidates = [
    path.join(process.cwd(), "backend", "data", "corridor_index.json"),
    path.join(__dirname, "..", "..", "backend", "data", "corridor_index.json"),
  ];

  let lastErr = null;
  for (const candidate of candidates) {
    try {
      const raw = fs.readFileSync(candidate, "utf-8");
      state.index = JSON.parse(raw);
      return state.index;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Failed to load corridor_index.json (${lastErr?.message || "not found"})`
  );
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "apsrtc-adb-corridor-tracker/1.0 (vercel)",
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Singleflight 15s cached upstream fetch.
 * Multiple concurrent requests hitting the same warm Vercel instance share one
 * upstream fetch; Vercel's CDN (`s-maxage=15`) shields across edge POPs.
 */
export async function getCorridorSnapshot({ force = false } = {}) {
  const state = getGlobalState();
  const index = getCorridorIndex();
  const ageMs = state.cache.fetchedAt ? Date.now() - state.cache.fetchedAt : Infinity;

  if (!force && state.cache.fetchedAt && ageMs < CACHE_TTL_MS) {
    return { snapshot: state.cache, index, cacheHit: true, state };
  }

  if (state.inFlight) {
    await state.inFlight;
    return { snapshot: state.cache, index, cacheHit: true, state };
  }

  state.inFlight = (async () => {
    try {
      const [vehiclesData, statusData, tripUpdatesData] = await Promise.all([
        fetchJson(DEFAULT_VEHICLES_URL),
        fetchJson(DEFAULT_STATUS_URL).catch(() => null),
        fetchJson(DEFAULT_TRIP_UPDATES_URL).catch(() => null),
      ]);

      const nowSec = Date.now() / 1000;
      const entities = Array.isArray(vehiclesData?.entity) ? vehiclesData.entity : [];
      const { buses, stats } = ingestCorridorVehicles(
        entities,
        index,
        state.historyMap,
        nowSec,
        tripUpdatesData
      );

      state.pollCount += 1;
      state.consecutiveFailures = 0;
      state.cache = {
        buses,
        stats,
        upstreamStatus: statusData
          ? {
              ok: Boolean(statusData.ok),
              generatedIso: statusData.generated_iso || null,
              feedTime: statusData.feed_time || null,
              vehicles: statusData.vehicles ?? stats.statewideCount,
              withOccupancy: statusData.with_occupancy ?? null,
              onTrip: statusData.on_trip ?? null,
              newestFixAgeS: statusData.newest_fix_age_s ?? null,
              staticFeedVersion:
                statusData.static_feed_version ||
                vehiclesData?.header?.feedVersion ||
                null,
            }
          : state.cache.upstreamStatus,
        fetchedAt: Date.now(),
        feedTimestamp: Number(vehiclesData?.header?.timestamp || 0) || null,
        lastError: null,
      };
    } catch (err) {
      state.consecutiveFailures += 1;
      state.cache = {
        ...state.cache,
        lastError: {
          message: err.message || "Upstream fetch error",
          at: new Date().toISOString(),
        },
      };
    } finally {
      state.inFlight = null;
    }
  })();

  await state.inFlight;
  return { snapshot: state.cache, index, cacheHit: false, state };
}

export function getQueryParams(req) {
  if (req?.query && typeof req.query === "object") {
    return req.query;
  }
  const url = new URL(req?.url || "/", "http://localhost");
  return Object.fromEntries(url.searchParams.entries());
}

export function applyCors(req, res, methods = "GET, OPTIONS") {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", methods);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return true;
  }
  return false;
}
