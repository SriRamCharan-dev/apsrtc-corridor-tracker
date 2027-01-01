import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ingestCorridorVehicles, normalizeUpstreamError } from "../../backend/src/corridorEngine.js";

const DEFAULT_VEHICLES_URL =
  process.env.UPSTREAM_VEHICLES_URL ||
  "https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json";
const FALLBACK_VEHICLES_URLS = String(process.env.UPSTREAM_VEHICLES_FALLBACK_URLS || "")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);
const DEFAULT_STATUS_URL =
  process.env.UPSTREAM_STATUS_URL ||
  "https://maps.reclaim.city/apsrtc/rt/status.json";
const DEFAULT_TRIP_UPDATES_URL =
  process.env.UPSTREAM_TRIP_UPDATES_URL ||
  "https://maps.reclaim.city/apsrtc/rt/trip_updates.json";

export const CACHE_TTL_MS = Number(process.env.POLL_INTERVAL_MS || 15000);
const FAILURE_COOLDOWN_MS = Number(process.env.FAILURE_COOLDOWN_MS || 15000);
const FETCH_TIMEOUT_MS = 6500;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getGlobalState() {
  if (!globalThis.__apsrtcServerlessState) {
    globalThis.__apsrtcServerlessState = {
      index: null,
      historyMap: new Map(),
      inFlight: null,
      pollCount: 0,
      consecutiveFailures: 0,
      lastFailureAt: 0,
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
        source: null,
      },
    };
  }
  return globalThis.__apsrtcServerlessState;
}

/** Load the ~51 KB static ADB Road corridor index once per warm container. */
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

async function fetchVehiclesWithFallbacks() {
  const urls = [DEFAULT_VEHICLES_URL, ...FALLBACK_VEHICLES_URLS];
  let lastErr = null;
  let lastUrl = DEFAULT_VEHICLES_URL;
  for (const url of urls) {
    lastUrl = url;
    try {
      const data = await fetchJson(url);
      return { data, url };
    } catch (err) {
      lastErr = err;
    }
  }
  const normalized = normalizeUpstreamError(lastErr, lastUrl);
  const err = new Error(normalized.message);
  err.code = normalized.code;
  err.url = lastUrl;
  throw err;
}

/**
 * Singleflight 15s cached upstream fetch with failure cooldown.
 * Multiple concurrent requests hitting the same warm Vercel instance share one
 * upstream fetch; Vercel's CDN (`s-maxage=15`) shields across edge POPs.
 */
export async function getCorridorSnapshot({ force = false } = {}) {
  const state = getGlobalState();
  const index = getCorridorIndex();
  const nowMs = Date.now();
  const ageMs = state.cache.fetchedAt ? nowMs - state.cache.fetchedAt : Infinity;
  const failAgeMs = state.lastFailureAt ? nowMs - state.lastFailureAt : Infinity;

  if (!force && state.cache.fetchedAt && ageMs < CACHE_TTL_MS) {
    return { snapshot: state.cache, index, cacheHit: true, state };
  }

  // Avoid stalling every request for 6.5s when upstream is actively timing out (e.g. Cloudflare 522)
  if (!force && state.lastFailureAt && failAgeMs < FAILURE_COOLDOWN_MS) {
    return { snapshot: state.cache, index, cacheHit: true, state };
  }

  if (state.inFlight) {
    await state.inFlight;
    return { snapshot: state.cache, index, cacheHit: true, state };
  }

  state.inFlight = (async () => {
    try {
      const [{ data: vehiclesData, url: usedVehiclesUrl }, statusData, tripUpdatesData] =
        await Promise.all([
          fetchVehiclesWithFallbacks(),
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
      state.lastFailureAt = 0;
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
        source: usedVehiclesUrl === DEFAULT_VEHICLES_URL ? "reclaim.city" : usedVehiclesUrl,
      };
      if (buses.length > 0) {
        persistLastSnapshot(state.cache);
      }
    } catch (err) {
      state.consecutiveFailures += 1;
      state.lastFailureAt = Date.now();
      const normalized = err?.code
        ? { code: err.code, message: err.message }
        : normalizeUpstreamError(err, DEFAULT_VEHICLES_URL);
      let baseCache = state.cache;
      if (!baseCache.fetchedAt || !baseCache.buses?.length) {
        const stored = await loadLastSnapshot();
        if (stored && Array.isArray(stored.buses) && stored.buses.length > 0) {
          baseCache = {
            ...baseCache,
            ...stored,
            source: stored.source ? `${stored.source} (cached)` : "cached",
          };
        }
      }
      state.cache = {
        ...baseCache,
        lastError: {
          code: normalized.code,
          message: normalized.message,
          at: new Date().toISOString(),
        },
      };
      console.error("[feedCache] upstream failure:", normalized.code, normalized.message);
    } finally {
      state.inFlight = null;
    }
  })();

  await state.inFlight;
  return { snapshot: state.cache, index, cacheHit: false, state };
}

const LAST_SNAPSHOT_KEY = "adb:last_snapshot";
const LAST_SNAPSHOT_TTL_SEC = 24 * 60 * 60;

function hasRedisConfig() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

async function redisCmd(...command) {
  const res = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.UPSTASH_REDIS_REST_TOKEN },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(2500),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error("Redis unavailable");
  return data.result;
}

function persistLastSnapshot(snapshot) {
  if (!hasRedisConfig()) return;
  const slim = {
    buses: snapshot.buses,
    stats: snapshot.stats,
    upstreamStatus: snapshot.upstreamStatus,
    fetchedAt: snapshot.fetchedAt,
    feedTimestamp: snapshot.feedTimestamp,
    source: snapshot.source,
  };
  redisCmd("SET", LAST_SNAPSHOT_KEY, JSON.stringify(slim), "EX", String(LAST_SNAPSHOT_TTL_SEC)).catch(() => {
    // Best-effort only — never block live polling on optional cache storage
  });
}

async function loadLastSnapshot() {
  if (!hasRedisConfig()) return null;
  try {
    const raw = await redisCmd("GET", LAST_SNAPSHOT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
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
