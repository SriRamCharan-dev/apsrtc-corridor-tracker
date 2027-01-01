import { ingestCorridorVehicles, normalizeUpstreamError } from "./corridorEngine.js";

const DEFAULT_VEHICLES_URL = "https://maps.reclaim.city/apsrtc/rt/vehicle_positions.json";
const DEFAULT_STATUS_URL = "https://maps.reclaim.city/apsrtc/rt/status.json";
const DEFAULT_TRIP_UPDATES_URL = "https://maps.reclaim.city/apsrtc/rt/trip_updates.json";
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 15000);
const FETCH_TIMEOUT_MS = 9000;

export class CorridorPoller {
  constructor(index, options = {}) {
    this.index = index;
    this.vehiclesUrl = options.vehiclesUrl || process.env.UPSTREAM_VEHICLES_URL || DEFAULT_VEHICLES_URL;
    this.fallbackVehiclesUrls = (
      options.fallbackVehiclesUrls ||
      String(process.env.UPSTREAM_VEHICLES_FALLBACK_URLS || "")
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean)
    );
    this.statusUrl = options.statusUrl || process.env.UPSTREAM_STATUS_URL || DEFAULT_STATUS_URL;
    this.tripUpdatesUrl = options.tripUpdatesUrl || process.env.UPSTREAM_TRIP_UPDATES_URL || DEFAULT_TRIP_UPDATES_URL;
    this.pollIntervalMs = options.pollIntervalMs || POLL_INTERVAL_MS;

    this.historyMap = new Map();
    this.timer = null;
    this.inFlight = false;
    this.lastAttemptAt = 0;

    // Simple in-memory cache (no Redis / MongoDB required)
    this.cache = {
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
      pollCount: 0,
      consecutiveFailures: 0,
    };
  }

  async fetchJson(url) {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          "User-Agent": "apsrtc-adb-corridor-tracker/1.0",
          Accept: "application/json",
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  async fetchVehiclesWithFallbacks() {
    const urls = [this.vehiclesUrl, ...this.fallbackVehiclesUrls];
    let lastErr = null;
    let lastUrl = this.vehiclesUrl;
    for (const url of urls) {
      lastUrl = url;
      try {
        const data = await this.fetchJson(url);
        return { data, url };
      } catch (err) {
        lastErr = err;
      }
    }
    const normalized = normalizeUpstreamError(lastErr, lastUrl);
    const err = new Error(normalized.message);
    err.code = normalized.code;
    throw err;
  }

  async pollOnce() {
    if (this.inFlight) return this.cache;
    this.inFlight = true;
    this.lastAttemptAt = Date.now();

    try {
      const [{ data: vehiclesData, url: usedVehiclesUrl }, statusData, tripUpdatesData] =
        await Promise.all([
          this.fetchVehiclesWithFallbacks(),
          this.fetchJson(this.statusUrl).catch((err) => {
            console.warn("[poller] status.json fetch failed (continuing):", err.message);
            return null;
          }),
          this.fetchJson(this.tripUpdatesUrl).catch((err) => {
            console.warn("[poller] trip_updates.json fetch failed (continuing):", err.message);
            return null;
          }),
        ]);

      const nowSec = Date.now() / 1000;
      const entities = Array.isArray(vehiclesData?.entity) ? vehiclesData.entity : [];
      const { buses, stats } = ingestCorridorVehicles(entities, this.index, this.historyMap, nowSec, tripUpdatesData);

      this.cache = {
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
              staticFeedVersion: statusData.static_feed_version || vehiclesData?.header?.feedVersion || null,
            }
          : this.cache.upstreamStatus,
        fetchedAt: Date.now(),
        feedTimestamp: Number(vehiclesData?.header?.timestamp || 0) || null,
        lastError: null,
        source: usedVehiclesUrl === this.vehiclesUrl ? "reclaim.city" : usedVehiclesUrl,
        pollCount: this.cache.pollCount + 1,
        consecutiveFailures: 0,
      };

      console.log(
        `[poller] #${this.cache.pollCount} ok — ${stats.corridorActiveCount} corridor buses ` +
          `(E:${stats.eastboundCount} W:${stats.westboundCount} stale:${stats.staleCount}) ` +
          `from ${stats.statewideCount} statewide`
      );
    } catch (err) {
      this.cache.consecutiveFailures += 1;
      const normalized = err?.code
        ? { code: err.code, message: err.message }
        : normalizeUpstreamError(err, this.vehiclesUrl);
      this.cache.lastError = {
        code: normalized.code,
        message: normalized.message,
        at: new Date().toISOString(),
      };
      console.error(
        `[poller] failure #${this.cache.consecutiveFailures}: ${normalized.code} ${normalized.message}`
      );
    } finally {
      this.inFlight = false;
    }

    return this.cache;
  }

  async start() {
    await this.pollOnce();
    this.timer = setInterval(() => {
      this.pollOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getSnapshot() {
    return this.cache;
  }
}
