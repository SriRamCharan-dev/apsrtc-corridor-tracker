import {
  angleDiffDeg,
  bearingToCompass,
  distanceToSimplePolylineKm,
  haversineKm,
  projectOntoCorridor,
} from "./geo.js";

// APSRTC normally pushes GPS fixes in batches every ~90–160s.
// 180s keeps normal buses "live", 181–360s marks them "delayed", and >360s is genuinely stale/lost signal.
export const DELAYED_THRESHOLD_SECONDS = 180;
export const STALE_THRESHOLD_SECONDS = 360;
export const FALLBACK_SPEED_KMH = 35;
const UNMATCHED_MAX_AGE_SECONDS = 180;
const UNMATCHED_MAX_BEARING_DIFF_DEG = 50;
const MAX_TELEPORT_SPEED_KMH = 100;
const MIN_MOVING_SPEED_KMH = 12;
const MAX_PLAUSIBLE_SPEED_KMH = 80;
const PASSED_GRACE_KM = 0.45;
const MAX_PASSED_DISPLAY_KM = 4.5;
const CORRIDOR_MATCH_BUFFER_KM = 0.65;
const TERMINUS_MATCH_BUFFER_KM = 1.8;
const UNMATCHED_ADB_BUFFER_KM = 0.25;
const SPUR_HITECH_KM = 3.19;
const SPUR_TOTAL_KM = 6.44;
const MAIN_LALACHERUVU_KM = 5.92;
const HITECH_PREFERENCE_WINDOW_MINS = 15;

// Realistic ADB Road cruise profiles & stop-dwell buffers by service category
const CLASS_SPEED_PROFILES = {
  local: { default: 32, min: 14, max: 52, majorDwellMins: 2.0, minorDwellMins: 0.5 },
  express: { default: 40, min: 16, max: 62, majorDwellMins: 1.5, minorDwellMins: 0 },
  nonstop: { default: 46, min: 20, max: 72, majorDwellMins: 0.5, minorDwellMins: 0 },
  unknown: { default: 35, min: 14, max: 60, majorDwellMins: 1.0, minorDwellMins: 0.25 },
};

// Major towns/stands where buses dwell longest (Rajanagaram, Peddapuram, Samarlakota, RJY Complex, Hi-Tech BS)
const MAJOR_STOP_IDS = new Set(["12491", "11641", "13411", "12461", "13121"]);

export const OCCUPANCY_LABELS = {
  EMPTY: { label: "Empty", short: "Empty", level: 0 },
  MANY_SEATS_AVAILABLE: { label: "Seats Available", short: "Seats Open", level: 1 },
  FEW_SEATS_AVAILABLE: { label: "Few Seats Left", short: "Few Seats", level: 2 },
  STANDING_ROOM_ONLY: { label: "Standing Only", short: "Standing", level: 3 },
  CRUSHED_STANDING_ROOM_ONLY: { label: "Very Crowded", short: "Crowded", level: 4 },
  FULL: { label: "Bus Full", short: "Full", level: 4 },
  NOT_ACCEPTING_PASSENGERS: { label: "Not Boarding", short: "No Boarding", level: 5 },
};

/** Default mode based on India Standard Time (UTC+5:30): morning before 12:00, evening after. */
export function getSmartDefaultMode(now = new Date()) {
  const istHour = Number(
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hour12: false,
    }).format(now)
  );
  return istHour < 12 ? "morning" : "evening";
}

function getFreshness(ageSeconds) {
  if (ageSeconds > STALE_THRESHOLD_SECONDS) return "stale";
  if (ageSeconds > DELAYED_THRESHOLD_SECONDS) return "delayed";
  return "live";
}

const IST_CLOCK_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function formatIstClock(unixSec) {
  if (!unixSec || !Number.isFinite(Number(unixSec))) return "";
  return IST_CLOCK_FMT.format(new Date(Number(unixSec) * 1000)).toUpperCase();
}

export function formatMinutesAsIstClock(minsOfDay) {
  if (typeof minsOfDay !== "number" || !Number.isFinite(minsOfDay)) return "";
  const m = ((Math.round(minsOfDay) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, "0");
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${mm} ${period}`;
}

export function getIstMinutesOfDay(unixSec = Date.now() / 1000) {
  const istDate = new Date(Number(unixSec) * 1000 + 330 * 60 * 1000);
  return istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
}

/**
 * Turn raw AbortError / HTTP 522 / fetch errors into clear commuter-facing messages.
 */
export function normalizeUpstreamError(err, url = "") {
  let host = "maps.reclaim.city";
  try {
    if (url) host = new URL(url).host || host;
  } catch {
    // Keep default host label
  }
  const rawMsg = String(err?.message || err || "Upstream fetch error");
  if (err?.name === "AbortError" || /aborted|timeout/i.test(rawMsg)) {
    return {
      code: "UPSTREAM_TIMEOUT",
      message: `Live GPS feed (${host}) timed out — the data server may be temporarily offline.`,
    };
  }
  const httpMatch = rawMsg.match(/HTTP\s+(\d{3})/i);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    if (
      status === 522 ||
      status === 523 ||
      status === 524 ||
      status === 502 ||
      status === 503 ||
      status === 504
    ) {
      return {
        code: `UPSTREAM_HTTP_${status}`,
        message: `Live GPS feed (${host}) is temporarily unreachable (HTTP ${status}).`,
      };
    }
    return {
      code: `UPSTREAM_HTTP_${status}`,
      message: `Live GPS feed (${host}) returned HTTP ${status}.`,
    };
  }
  return {
    code: "UPSTREAM_UNREACHABLE",
    message: `Could not reach live GPS feed (${host}): ${rawMsg}`,
  };
}

/**
 * Build upcoming scheduled corridor departures from the static GTFS timetable inside
 * corridor_index.json (clearly separated from live GPS pins for outage/empty-road fallback).
 */
export function buildScheduledUpcoming(
  index,
  { mode, boardingStop, destinationStop, includeNonStop = true, nowSec = Date.now() / 1000, limit = 8 }
) {
  const trips = index?.trips || {};
  const stops = index?.stops || [];
  const routes = index?.routes || [];
  const serviceTypes = index?.serviceTypes || {};
  if (!boardingStop || !stops.length) return [];

  const targetDir = mode === "evening" ? "W" : "E";
  const boardingIdx = stops.findIndex((s) => s.id === boardingStop.id);
  const boardingKm = Number(boardingStop.km ?? 0);
  const nowMins = getIstMinutesOfDay(nowSec);
  const items = [];

  for (const [tripId, tuple] of Object.entries(trips)) {
    const [routeIdx, typeCode, headsign, dirHint, serviceNo, stopIdxs = [], stopTimes = []] = tuple;
    if (dirHint !== targetDir) continue;
    if (!Array.isArray(stopTimes) || !stopTimes.length) continue;

    const sMeta = serviceTypes[typeCode] || {
      label: typeCode,
      category: "express",
      stopsAtGate: "limited",
    };
    if (!includeNonStop && sMeta.category === "nonstop") continue;

    const servesHiTech = stopIdxs.some((idx) =>
      String(stops[idx]?.shortName || "").toLowerCase().includes("hi-tech")
    );

    let depMins = null;
    let interpolated = false;
    let viaMorampudi = false;

    const directPos = boardingIdx >= 0 ? stopIdxs.indexOf(boardingIdx) : -1;
    if (directPos >= 0 && typeof stopTimes[directPos] === "number") {
      depMins = stopTimes[directPos];
    } else if (boardingStop.id === "13121" && !servesHiTech) {
      // Bypass trip that starts/stops at RJY Complex via Morampudi instead of Hi-Tech BS
      const rjyIdx = stops.findIndex((s) => s.id === "12461");
      const rjyPos = rjyIdx >= 0 ? stopIdxs.indexOf(rjyIdx) : -1;
      if (rjyPos >= 0 && typeof stopTimes[rjyPos] === "number") {
        depMins = stopTimes[rjyPos];
        viaMorampudi = true;
      }
    } else {
      // Interpolate linearly by road km between bracketing timed stops (e.g. Pragati Gate at 36.57 km)
      const timed = [];
      for (let i = 0; i < stopIdxs.length; i++) {
        const s = stops[stopIdxs[i]];
        const t = stopTimes[i];
        if (s && typeof t === "number") {
          timed.push({ km: s.km, mins: t });
        }
      }
      timed.sort((a, b) => (targetDir === "E" ? a.km - b.km : b.km - a.km));
      for (let i = 0; i < timed.length - 1; i++) {
        const a = timed[i];
        const b = timed[i + 1];
        const minKm = Math.min(a.km, b.km);
        const maxKm = Math.max(a.km, b.km);
        if (boardingKm >= minKm && boardingKm <= maxKm && maxKm > minKm) {
          const frac = Math.abs(boardingKm - a.km) / Math.abs(b.km - a.km);
          const span = (((b.mins - a.mins) % 1440) + 1440) % 1440;
          if (span <= 240) {
            depMins = (a.mins + frac * span) % 1440;
            interpolated = true;
            break;
          }
        }
      }
    }

    if (typeof depMins !== "number" || !Number.isFinite(depMins)) continue;

    let diffMins = Math.round((((depMins - nowMins) % 1440) + 1440) % 1440);
    if (diffMins > 1437) diffMins -= 1440; // allow -2..0m just-due departures
    if (diffMins < -2 || diffMins > 180) continue;

    const routeTuple = routes[routeIdx] || [];
    const routeName = routeTuple[2] || "ADB Road Corridor";
    const stopsAtYou = viaMorampudi
      ? "no"
      : boardingStop.id !== "surampalem-pragati" && directPos >= 0
        ? "yes"
        : sMeta.stopsAtGate === true
          ? "yes"
          : sMeta.stopsAtGate === false
            ? "no"
            : "maybe";
    const boardingLabel = viaMorampudi
      ? "Via Morampudi"
      : stopsAtYou === "yes"
        ? "Stops here"
        : stopsAtYou === "no"
          ? "Likely skips"
          : "May stop";

    const destMatch =
      destinationStop?.id === "13121"
        ? servesHiTech
          ? "Stops at Hi-Tech BS"
          : "Ends at RJY Complex"
        : headsign
          ? `→ ${headsign}`
          : "";

    items.push({
      id: `sched::${tripId}`,
      tripId,
      routeName,
      serviceLabel: sMeta.label,
      serviceCategory: sMeta.category,
      serviceNo: serviceNo || "",
      headsign: headsign || "",
      depTimeLabel: formatMinutesAsIstClock(depMins),
      inMins: Math.max(0, diffMins),
      interpolated,
      routeVariant: viaMorampudi ? "via-morampudi" : servesHiTech ? "via-hitech" : "main",
      boardingCheck: {
        stopsAtYou,
        boardingLabel,
        destLabel: destMatch,
      },
      source: "timetable",
    });
  }

  items.sort((a, b) => a.inMins - b.inMins || (a.boardingCheck.stopsAtYou === "yes" ? -1 : 1));
  return items.slice(0, limit);
}

/**
 * Parse GTFS-RT trip_updates.json for trips in corridor_index.json so buses can
 * expose APSRTC's own published delay & next scheduled stop time alongside GPS.
 */
export function parseTripUpdates(rawTripUpdates, trips) {
  const map = new Map();
  const entities = rawTripUpdates?.entity;
  if (!Array.isArray(entities) || !trips) return map;

  for (const entity of entities) {
    const tu = entity?.tripUpdate;
    const tid = tu?.trip?.tripId;
    if (!tid || !trips[tid]) continue;

    const stus = Array.isArray(tu.stopTimeUpdate) ? tu.stopTimeUpdate : [];
    const first = stus[0] || null;
    const delaySecRaw = first?.arrival?.delay ?? first?.departure?.delay ?? tu?.delay ?? null;
    const nextTimeSecRaw = first?.arrival?.time ?? first?.departure?.time ?? null;

    map.set(tid, {
      delaySec: typeof delaySecRaw === "number" && Number.isFinite(delaySecRaw) ? Math.round(delaySecRaw) : null,
      delayMins:
        typeof delaySecRaw === "number" && Number.isFinite(delaySecRaw)
          ? Math.round(delaySecRaw / 60)
          : null,
      nextStopId: first?.stopId || null,
      nextStopTimeSec: nextTimeSecRaw ? Number(nextTimeSecRaw) : null,
      nextStopTimeLabel: nextTimeSecRaw ? formatIstClock(nextTimeSecRaw) : null,
    });
  }
  return map;
}

/**
 * Resolve exact branch-aware landmark position ("Crossed Devi Chowk" -> "Kambala Cheruvu")
 * so Rajahmundry city buses show exact neighborhoods instead of just "Near Hi-Tech BS".
 */
export function resolvePositionContext(km, branch, direction, index) {
  const source =
    Array.isArray(index?.landmarks) && index.landmarks.length > 0
      ? index.landmarks
      : (index?.stops || []).map((s) => ({ ...s, branch: "main" }));

  // Match branch-specific landmarks + shared ADB Road corridor landmarks
  const candidates = source
    .filter((lm) => !lm.branch || lm.branch === "main" || lm.branch === branch)
    .sort((a, b) => a.km - b.km);

  if (!candidates.length) return null;

  const atRadiusKm = km < 1.5 ? 0.16 : 0.3;
  let closest = candidates[0];
  let closestIdx = 0;
  let closestDiff = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const d = Math.abs(candidates[i].km - km);
    if (d < closestDiff) {
      closestDiff = d;
      closest = candidates[i];
      closestIdx = i;
    }
  }

  if (closestDiff <= atRadiusKm) {
    const nextIdx = direction === "westbound" ? closestIdx - 1 : closestIdx + 1;
    const nextLm = candidates[nextIdx] || null;
    return {
      branch: branch || "main",
      status: "at",
      landmark: closest.shortName || closest.name,
      landmarkFull: closest.name,
      nextLandmark: nextLm ? nextLm.shortName || nextLm.name : null,
      crossedKmAgo: 0,
      summary: `At ${closest.shortName || closest.name}`,
      shortSummary: `At ${closest.shortName || closest.name}`,
    };
  }

  let crossed = null;
  let next = null;
  if (direction === "westbound") {
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (candidates[i].km > km) crossed = candidates[i];
    }
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].km < km) next = candidates[i];
    }
  } else {
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i].km < km) crossed = candidates[i];
    }
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (candidates[i].km > km) next = candidates[i];
    }
  }

  if (!crossed) {
    crossed = closest;
  }
  const crossedKmAgo = Number(Math.abs(km - crossed.km).toFixed(1));
  const crossedName = crossed.shortName || crossed.name;
  const nextName = next ? next.shortName || next.name : null;

  return {
    branch: branch || "main",
    status: "crossed",
    landmark: crossedName,
    landmarkFull: crossed.name,
    nextLandmark: nextName,
    crossedKmAgo,
    summary: nextName ? `Crossed ${crossedName} → ${nextName}` : `Crossed ${crossedName}`,
    shortSummary: `Crossed ${crossedName}`,
  };
}

/**
 * Plain-language boarding & destination check for the user's chosen stop.
 */
function forecast(bus, remainingKm, boardingKm, index, speedKmh, freshness, ageSeconds, isStale) {
  const { dwellMins, majorStopsAhead, minorStopsAhead } = computeDwellMins(
    bus.serviceCategory,
    bus.corridorKm,
    boardingKm,
    index.stops,
    index.landmarks,
    bus.positionBranch
  );
  let rawDriveMins;
  const lo = Math.min(bus.corridorKm, boardingKm);
  const hi = Math.max(bus.corridorKm, boardingKm);
  if (lo < 5.5 && hi > 5.5) {
    const cityKm = 5.5 - lo;
    const hwyKm = hi - 5.5;
    const baseProfile = CLASS_SPEED_PROFILES[bus.serviceCategory] || CLASS_SPEED_PROFILES.unknown;
    if (bus.corridorKm < 5.5) {
      // Leaving Rajahmundry city onto NH-16 / ADB Road: don't project depot crawl speed over the whole highway leg
      const citySpd = Math.min(Math.max(speedKmh, 16), 26);
      const hwySpd = Math.max(speedKmh, baseProfile.default);
      rawDriveMins = (cityKm / citySpd) * 60 + (hwyKm / hwySpd) * 60;
    } else {
      // Approaching Rajahmundry from highway: slow down realistically for city traffic after Lalacheruvu
      const citySpd = Math.min(speedKmh, 24);
      rawDriveMins = (hwyKm / speedKmh) * 60 + (cityKm / citySpd) * 60;
    }
  } else {
    rawDriveMins = (remainingKm / speedKmh) * 60;
  }
  // Credit elapsed fix lag only for moving buses (never extrapolate a stationary or >6m frozen pin past reality)
  const isMoving = bus.speedSource !== "fallback" && !isStale;
  const lagCreditMins = isMoving ? Math.min(ageSeconds, STALE_THRESHOLD_SECONDS) / 60 : 0;

  let etaLowMins = 0;
  let etaHighMins = 0;
  if (remainingKm >= 0.25) {
    const lowFloat = Math.max(0, rawDriveMins - lagCreditMins + dwellMins * 0.45);
    const uncertaintyPad = freshness === "delayed" ? 1.5 : 0.75;
    const highFloat = Math.max(
      lowFloat,
      rawDriveMins + dwellMins * 1.15 - lagCreditMins * 0.25 + uncertaintyPad
    );
    etaLowMins = Math.max(1, Math.round(lowFloat));
    etaHighMins = Math.max(etaLowMins, Math.round(highFloat));
    if (etaHighMins === etaLowMins && remainingKm >= 1.5 && ageSeconds >= 45) {
      etaHighMins = etaLowMins + 1;
    }
  } else {
    etaLowMins = 0;
    etaHighMins = 1;
  }

  // Conservative early end drives "Leave in Xm" so the commuter never misses a fast bus
  return { dwellMins, majorStopsAhead, minorStopsAhead, lagCreditMins, etaLowMins, etaHighMins };
}

function buildBoardingCheck(bus, boardingStop, destinationStop) {
  const stopSeq = Array.isArray(bus.stopSequence) ? bus.stopSequence : [];
  const lowerSeq = stopSeq.map((s) => s.toLowerCase());
  const boardName = (boardingStop?.shortName || boardingStop?.name || "").toLowerCase();
  const destName = (destinationStop?.shortName || destinationStop?.name || "").toLowerCase();

  const stopInList =
    boardName.length >= 4 && lowerSeq.some((s) => s.includes(boardName.slice(0, 6)));

  let stopsAtYou = "unknown";
  let boardingLabel = "Check board";
  let boardingDetail = "No route ID attached — check the front board when it arrives.";

  if (!bus.tripMatched) {
    stopsAtYou = "unknown";
    boardingLabel = "Check board";
    boardingDetail = "Live GPS bus on ADB Road, but APSRTC didn't attach a route/trip ID yet.";
  } else if (
    boardingStop?.id === "13121" &&
    bus.routeVariant === "via-morampudi"
  ) {
    stopsAtYou = "no";
    boardingLabel = "Via Morampudi";
    boardingDetail = `${bus.serviceLabel} leaves RJY Complex via Morampudi Jn and normally skips Hi-Tech BS.`;
  } else if (bus.stopsAtGate === true || stopInList) {
    stopsAtYou = "yes";
    boardingLabel = "Stops here";
    boardingDetail = `${bus.serviceLabel} normally stops at ${boardingStop?.shortName || "your stop"}.`;
  } else if (bus.serviceCategory === "nonstop" || bus.stopsAtGate === false) {
    stopsAtYou = "no";
    boardingLabel = "Likely skips";
    boardingDetail = `${bus.serviceLabel} is a non-stop/luxury service and usually skips college gates.`;
  } else {
    stopsAtYou = "maybe";
    boardingLabel = "May stop";
    boardingDetail = `${bus.serviceLabel} stops at major towns and may stop on request — wave early.`;
  }

  let destStatus = "check";
  let destLabel = bus.headsign ? `→ ${bus.headsign}` : "Check board";
  let destDetail = "";

  if (!bus.tripMatched) {
    destStatus = "check";
    destLabel = bus.direction === "westbound" ? "Toward RJY · Check board" : "Toward KKD · Check board";
    destDetail = "Destination isn't confirmed until you read the front board.";
  } else if (destName.includes("hi-tech") || destinationStop?.id === "13121") {
    const hitsHiTech = lowerSeq.some((s) => s.includes("hi-tech"));
    const hitsRjy = lowerSeq.some((s) => s.includes("rjy") || s.includes("rajama"));
    if (hitsHiTech) {
      destStatus = "exact";
      destLabel = "Stops at Hi-Tech BS";
      destDetail = "Scheduled directly to Rjy Hi-Tech Bus Stand.";
    } else if (hitsRjy || (bus.headsign || "").toLowerCase().includes("raj")) {
      destStatus = "nearby";
      destLabel = "Ends at RJY Complex";
      destDetail = "Reaches Rajahmundry RTC Complex (~1.6 km from Hi-Tech BS).";
    } else {
      destStatus = "check";
      destLabel = `→ ${bus.headsign || "Check board"}`;
      destDetail = "Confirm Hi-Tech BS with the conductor before boarding.";
    }
  } else if (
    destName.length >= 4 &&
    lowerSeq.some((s) => s.includes(destName.slice(0, 6)))
  ) {
    destStatus = "exact";
    destLabel = `Stops at ${destinationStop.shortName}`;
    destDetail = `Scheduled stop list includes ${destinationStop.shortName}.`;
  } else if (bus.stopsAtGate === true) {
    destStatus = "nearby";
    destLabel = `→ ${bus.headsign || destinationStop?.shortName || "Corridor"}`;
    destDetail = `Local service heading along ADB Road toward ${bus.headsign || "your side"}.`;
  } else {
    destStatus = "check";
    destLabel = `→ ${bus.headsign || "Check board"}`;
    destDetail = "Check whether it stops where you want to get off.";
  }

  return {
    stopsAtYou,
    boardingLabel,
    boardingDetail,
    destStatus,
    destLabel,
    destDetail,
  };
}

function getOccupancyInfo(rawStatus) {
  if (!rawStatus) {
    return { status: "UNKNOWN", label: "Occupancy N/A", short: "N/A", level: -1 };
  }
  const hit = OCCUPANCY_LABELS[rawStatus];
  if (hit) return { status: rawStatus, ...hit };
  return { status: rawStatus, label: rawStatus.replaceAll("_", " "), short: "Reported", level: -1 };
}

/**
 * Determine eastbound vs westbound direction along ADB Road using:
 *   1. Sequence of recent projected corridor positions (`deltaKm` >= 0.08 km)
 *   2. GPS heading compared to local road tangent (handles Peddapuram/Diwancheruvu curves)
 *   3. Classic heading range fallback (60-110° East, 240-290° West)
 *   4. Static GTFS trip direction hint (`E` / `W`)
 */
function inferDirection(bearing, tangentEastDeg, deltaKm, dirHint, corridorKm, rawSpeedKmh) {
  if (typeof deltaKm === "number" && Math.abs(deltaKm) >= 0.08) {
    return {
      direction: deltaKm > 0 ? "eastbound" : "westbound",
      reason: "position-history",
    };
  }

  // Inside Rajahmundry/Kakinada terminus loops (or nearly stationary at a stand),
  // buses turn NW/N/S to exit complexes — trust the static GTFS terminus direction.
  const inTerminusLoop =
    (typeof corridorKm === "number" && (corridorKm < 2.2 || corridorKm > 67.5)) ||
    (typeof rawSpeedKmh === "number" && rawSpeedKmh < 8);
  if (inTerminusLoop && (dirHint === "E" || dirHint === "W")) {
    return {
      direction: dirHint === "E" ? "eastbound" : "westbound",
      reason: "gtfs-trip",
    };
  }

  if (typeof bearing === "number" && Number.isFinite(bearing)) {
    const eastDiff = angleDiffDeg(bearing, tangentEastDeg);
    const tangentWestDeg = (tangentEastDeg + 180) % 360;
    const westDiff = angleDiffDeg(bearing, tangentWestDeg);

    if (eastDiff <= 65 && eastDiff < westDiff) {
      return { direction: "eastbound", reason: "road-bearing" };
    }
    if (westDiff <= 65 && westDiff < eastDiff) {
      return { direction: "westbound", reason: "road-bearing" };
    }

    if (bearing >= 60 && bearing <= 110) {
      return { direction: "eastbound", reason: "compass-east" };
    }
    if (bearing >= 240 && bearing <= 290) {
      return { direction: "westbound", reason: "compass-west" };
    }
  }

  if (dirHint === "E") return { direction: "eastbound", reason: "gtfs-trip" };
  if (dirHint === "W") return { direction: "westbound", reason: "gtfs-trip" };
  return { direction: "unknown", reason: "unknown" };
}

/**
 * Compute class-clamped rolling speed (km/h) from GPS speed and recent displacement history.
 * Applies realistic Rajahmundry city speeds (<2 km from Hi-Tech BS) so morning ETAs match traffic.
 */
function computeEffectiveSpeed(instantSpeedKmh, history, serviceCategory = "unknown", corridorKm = 10) {
  const baseProfile = CLASS_SPEED_PROFILES[serviceCategory] || CLASS_SPEED_PROFILES.unknown;
  const inDenseCity = typeof corridorKm === "number" && corridorKm < 1.8;
  const profile = inDenseCity
    ? { default: 20, min: 10, max: 32 }
    : typeof corridorKm === "number" && corridorKm < 5.5
      ? { default: Math.min(baseProfile.default, 28), min: 12, max: 42 }
      : baseProfile;

  let displacementSpeedKmh = null;
  if (history && history.length >= 2) {
    const oldest = history[0];
    const newest = history[history.length - 1];
    const dtHours = (newest.ts - oldest.ts) / 3600;
    const dKm = Math.abs(newest.km - oldest.km);
    if (dtHours >= 20 / 3600 && dtHours <= 15 / 60 && dKm >= 0.05) {
      const candidate = dKm / dtHours;
      if (candidate >= (inDenseCity ? 8 : MIN_MOVING_SPEED_KMH) && candidate <= MAX_PLAUSIBLE_SPEED_KMH) {
        displacementSpeedKmh = candidate;
      }
    }
  }

  const validInstant =
    typeof instantSpeedKmh === "number" &&
    instantSpeedKmh >= 5 &&
    instantSpeedKmh <= MAX_PLAUSIBLE_SPEED_KMH;

  if (validInstant && displacementSpeedKmh !== null) {
    const blended = instantSpeedKmh * 0.65 + displacementSpeedKmh * 0.35;
    return {
      effectiveSpeedKmh: Math.round(Math.min(profile.max, Math.max(profile.min, blended))),
      speedSource: "rolling",
    };
  }
  if (validInstant) {
    return {
      effectiveSpeedKmh: Math.round(Math.min(profile.max, Math.max(profile.min, instantSpeedKmh))),
      speedSource: "gps",
    };
  }
  if (displacementSpeedKmh !== null) {
    return {
      effectiveSpeedKmh: Math.round(Math.min(profile.max, Math.max(profile.min, displacementSpeedKmh))),
      speedSource: "displacement",
    };
  }
  return { effectiveSpeedKmh: profile.default, speedSource: "fallback" };
}

/**
 * Sum realistic dwell minutes for intermediate stops strictly between the bus and boarding stop.
 */
function computeDwellMins(serviceCategory, fromKm, toKm, stops, landmarks = [], positionBranch = "main") {
  const profile = CLASS_SPEED_PROFILES[serviceCategory] || CLASS_SPEED_PROFILES.unknown;
  const lo = Math.min(fromKm, toKm) + 0.35;
  const hi = Math.max(fromKm, toKm) - 0.35;
  if (hi <= lo) return { dwellMins: 0, majorStopsAhead: 0, minorStopsAhead: 0 };

  let majorStopsAhead = 0;
  let minorStopsAhead = 0;
  for (const s of stops || []) {
    if (s.km > lo && s.km < hi) {
      if (MAJOR_STOP_IDS.has(s.id)) majorStopsAhead++;
      else minorStopsAhead++;
    }
  }

  // Add modest signal/stop dwell for Rajahmundry city junctions on the Hi-Tech approach (-3.19..0 km)
  let cityJunctionDwell = 0;
  if (positionBranch === "hitech" && lo < 0 && Array.isArray(landmarks)) {
    const cityHits = landmarks.filter(
      (lm) => lm.branch === "hitech" && lm.km > lo && lm.km < Math.min(hi, 0)
    ).length;
    cityJunctionDwell = Math.min(2.5, cityHits * 0.6);
  }

  const dwellMins =
    majorStopsAhead * profile.majorDwellMins +
    minorStopsAhead * profile.minorDwellMins +
    cityJunctionDwell;
  return {
    dwellMins: Number(dwellMins.toFixed(1)),
    majorStopsAhead,
    minorStopsAhead,
  };
}

/**
 * Stage 1 (called inside the 15s background poller / serverless cache):
 * Deduplicate statewide GTFS-RT entities, filter to buses active on the
 * Rajahmundry–Surampalem–Kakinada ADB Road corridor, merge optional GTFS-RT
 * trip_updates.json delays, preserve true negative city chainage approaching
 * Hi-Tech Bus Stand, and attach exact crossed-landmark + IST timestamp metadata.
 */
export function ingestCorridorVehicles(
  rawEntities,
  index,
  historyMap,
  nowSec = Date.now() / 1000,
  rawTripUpdates = null
) {
  const { corridorLine, hiTechSpur, routes, trips, serviceTypes, stops } = index;
  const tripUpdateMap = parseTripUpdates(rawTripUpdates, trips);
  const dedupedByPlate = new Map();
  let matchedTripsTotal = 0;
  let unmatchedFiltered = 0;
  let jumpGlitchesDropped = 0;

  for (const entity of rawEntities || []) {
    const v = entity?.vehicle;
    const pos = v?.position;
    if (!pos || typeof pos.latitude !== "number" || typeof pos.longitude !== "number") {
      continue;
    }

    const lat = pos.latitude;
    const lng = pos.longitude;
    const tripId = v?.trip?.tripId || "";
    const tripTuple = tripId ? trips[tripId] : null;
    if (tripTuple) matchedTripsTotal++;

    const rawPlate = (v?.vehicle?.licensePlate || v?.vehicle?.label || entity?.id || "").trim();
    const plate = rawPlate.toUpperCase();
    if (!plate) continue;

    // Fast bbox pre-filter around Rajahmundry–Surampalem–Kakinada corridor
    if (lat < 16.93 || lat > 17.14 || lng < 81.75 || lng > 82.27) {
      continue;
    }

    const proj = projectOntoCorridor(lat, lng, corridorLine);
    const hasWeightedSpur = hiTechSpur?.length >= 2 && hiTechSpur[0].length >= 3;
    const spurProj = hasWeightedSpur ? projectOntoCorridor(lat, lng, hiTechSpur) : null;
    const spurDist = spurProj
      ? spurProj.perpDistKm
      : hiTechSpur?.length
        ? distanceToSimplePolylineKm(lat, lng, hiTechSpur)
        : Infinity;
    const effectivePerpKm = Math.min(proj.perpDistKm, spurDist);

    const isTerminusZone = lng <= 81.805 || lng >= 82.22;
    const maxMatchedBuffer = isTerminusZone ? TERMINUS_MATCH_BUFFER_KM : CORRIDOR_MATCH_BUFFER_KM;
    const isOnCorridorTrip = Boolean(tripTuple);
    if (isOnCorridorTrip && effectivePerpKm > maxMatchedBuffer) {
      // Trip serves ADB Road, but bus is currently off-corridor
      continue;
    }

    if (!isOnCorridorTrip) {
      // Allow unmatched buses between Diwancheruvu and Peddapuram (aligned & moving),
      // OR inside Rajahmundry city ONLY if their routeId explicitly belongs to r029/kakinada.
      const routeLower = String(v?.trip?.routeId || "").toLowerCase();
      const isRjyCorridorRoute =
        routeLower.includes("r029") ||
        (routeLower.includes("kakinada") && routeLower.includes("rajamahendravaram"));
      const inCityUnmatched = isRjyCorridorRoute && effectivePerpKm <= 0.45 && lng >= 81.77 && lng <= 82.25;
      const inMainUnmatched = proj.perpDistKm <= UNMATCHED_ADB_BUFFER_KM && lng >= 81.83 && lng <= 82.16;

      if (!inCityUnmatched && !inMainUnmatched) {
        continue;
      }
      const tsUn = Number(v?.timestamp || 0);
      if (!tsUn || nowSec - tsUn > UNMATCHED_MAX_AGE_SECONDS) {
        unmatchedFiltered++;
        continue;
      }
      const rawSpdKmh = typeof pos.speed === "number" ? pos.speed * 3.6 : null;
      if (!inCityUnmatched && rawSpdKmh !== null && rawSpdKmh < 3) {
        unmatchedFiltered++;
        continue;
      }
      if (!inCityUnmatched && typeof pos.bearing === "number" && Number.isFinite(pos.bearing)) {
        const eastDiff = angleDiffDeg(pos.bearing, proj.rawTangentEastDeg);
        const westDiff = angleDiffDeg(pos.bearing, (proj.rawTangentEastDeg + 180) % 360);
        if (Math.min(eastDiff, westDiff) > UNMATCHED_MAX_BEARING_DIFF_DEG) {
          unmatchedFiltered++;
          continue;
        }
      }
    }

    const ts = Number(v?.timestamp || 0) || Math.floor(nowSec);
    // Deduplicate by (plate, tripId) so two different simultaneous trips sharing a plate don't collide and jump across the map
    const dedupeKey = tripId ? `${plate}::${tripId}` : entity.id || plate;
    const existing = dedupedByPlate.get(dedupeKey);
    if (existing && existing.ts >= ts) {
      continue;
    }

    const tripServesHiTech = Boolean(
      tripTuple &&
        (tripTuple[5] || []).some((idx) =>
          String(stops[idx]?.shortName || "").toLowerCase().includes("hi-tech")
        )
    );
    const onSpur = Boolean(
      spurProj &&
        spurProj.km <= SPUR_TOTAL_KM - 0.15 &&
        ((tripServesHiTech && spurDist <= 0.55) || (spurDist < proj.perpDistKm && spurDist <= 0.45))
    );

    dedupedByPlate.set(dedupeKey, {
      entityId: entity.id || plate,
      plate,
      lat,
      lng,
      bearing: typeof pos.bearing === "number" ? Number(pos.bearing.toFixed(1)) : null,
      rawSpeedKmh: typeof pos.speed === "number" ? Number((pos.speed * 3.6).toFixed(1)) : null,
      ts,
      currentStatus: v?.currentStatus || null,
      currentStopId: v?.stopId || null,
      occupancyRaw: v?.occupancyStatus || null,
      tripId: tripId || null,
      routeId: v?.trip?.routeId || (tripTuple ? routes[tripTuple[0]]?.[0] : null),
      tripTuple,
      proj,
      spurProj,
      onSpur,
    });
  }

  const buses = [];
  for (const item of dedupedByPlate.values()) {
    const activeProj = item.onSpur && item.spurProj ? item.spurProj : item.proj;
    // Preserve true negative chainage BEFORE Hi-Tech BS (-3.19 km at RJY Complex -> -2.33 Shelton -> -1.78 Tadithota -> -0.36 Devi Chowk -> 0.00 Hi-Tech BS)
    // so Morning Mode computes real arrival countdowns instead of collapsing city buses to "NOW".
    const km = item.onSpur && item.spurProj
      ? item.spurProj.km <= SPUR_HITECH_KM
        ? Number((item.spurProj.km - SPUR_HITECH_KM).toFixed(2))
        : Number(
            (
              ((item.spurProj.km - SPUR_HITECH_KM) / (SPUR_TOTAL_KM - SPUR_HITECH_KM)) *
              MAIN_LALACHERUVU_KM
            ).toFixed(2)
          )
      : item.proj.km;

    const tripTuple = item.tripTuple;
    let routeName = "ADB Road Corridor (Live GPS)";
    let routeShort = "";
    let serviceCode = "UNM";
    let serviceLabel = "Unassigned Bus";
    let serviceCategory = "unknown";
    let stopsAtGate = "unknown";
    let dirHint = "";
    let serviceNo = "";
    let stopSequence = [];

    if (tripTuple) {
      const [routeIdx, typeCode, , tripDirHint, sNo, stopIdxs] = tripTuple;
      const routeTuple = routes[routeIdx] || [];
      routeShort = routeTuple[1] || "";
      routeName = routeTuple[2] || item.routeId || routeName;
      serviceCode = typeCode;
      const sMeta = serviceTypes[typeCode] || {
        label: typeCode,
        category: "express",
        stopsAtGate: "limited",
      };
      serviceLabel = sMeta.label;
      serviceCategory = sMeta.category;
      stopsAtGate = sMeta.stopsAtGate;
      dirHint = tripDirHint || "";
      serviceNo = sNo || "";
      stopSequence = (stopIdxs || []).map((idx) => stops[idx]?.shortName || "").filter(Boolean);
    }

    const servesHiTech = stopSequence.some((s) => s.toLowerCase().includes("hi-tech"));
    const positionBranch =
      item.onSpur && km < MAIN_LALACHERUVU_KM - 0.15
        ? "hitech"
        : km < MAIN_LALACHERUVU_KM - 0.15
          ? "morampudi"
          : "main";
    const routeVariant =
      item.onSpur || servesHiTech
        ? "via-hitech"
        : tripTuple && km < MAIN_LALACHERUVU_KM
          ? "via-morampudi"
          : "main";

    // Update rolling position history (max 6 samples, pruned > 15 min) with impossible-jump guard
    const histKey = item.tripId ? `${item.plate}::${item.tripId}` : item.entityId;
    let hist = historyMap.get(histKey) || [];
    hist = hist.filter((h) => item.ts - h.ts <= 900 && item.ts >= h.ts);
    const last = hist[hist.length - 1];
    if (last && item.ts > last.ts) {
      const dtHours = (item.ts - last.ts) / 3600;
      const jumpKm = haversineKm(last.lat, last.lng, item.lat, item.lng);
      const impliedKmh = dtHours > 0 ? jumpKm / dtHours : 0;
      if (jumpKm > 0.5 && impliedKmh > MAX_TELEPORT_SPEED_KMH) {
        // Impossible teleport (duplicate plate/ETM collision or bad GPS jump) — drop this fix
        jumpGlitchesDropped++;
        continue;
      }
    }

    const provisionalDirection = inferDirection(
      item.bearing,
      activeProj.tangentEastDeg,
      hist.length >= 2 && item.ts - hist[0].ts >= 20 ? km - hist[0].km : null,
      dirHint,
      km,
      item.rawSpeedKmh
    );

    const positionContext = resolvePositionContext(km, positionBranch, provisionalDirection.direction, index);
    if (!last || last.ts !== item.ts) {
      hist.push({
        ts: item.ts,
        km,
        lat: item.lat,
        lng: item.lng,
        landmark: positionContext?.landmark || null,
      });
      if (hist.length > 6) hist = hist.slice(-6);
      historyMap.set(histKey, hist);
    }

    // Track previous distinct landmark crossed during this trip
    let prevLandmark = null;
    for (let i = hist.length - 2; i >= 0; i--) {
      if (hist[i].landmark && hist[i].landmark !== positionContext?.landmark) {
        prevLandmark = hist[i].landmark;
        break;
      }
    }

    let deltaKm = null;
    if (hist.length >= 2) {
      const oldest = hist[0];
      if (item.ts - oldest.ts >= 20) {
        deltaKm = km - oldest.km;
      }
    }

    const { direction, reason: directionReason } = inferDirection(
      item.bearing,
      activeProj.tangentEastDeg,
      deltaKm,
      dirHint,
      km,
      item.rawSpeedKmh
    );

    const headsign =
      tripTuple?.[2] ||
      (direction === "eastbound"
        ? "Toward Kakinada"
        : direction === "westbound"
          ? "Toward Rajahmundry"
          : "ADB Road");

    // Snap display marker strictly onto the ADB Road (or Hi-Tech spur) centerline and align visual heading with the road lane
    const roadBearing =
      direction === "westbound"
        ? Number(((activeProj.rawTangentEastDeg + 180) % 360).toFixed(1))
        : direction === "eastbound"
          ? activeProj.rawTangentEastDeg
          : item.bearing;

    const ageSeconds = Math.max(0, Math.round(nowSec - item.ts));
    const freshness = getFreshness(ageSeconds);
    const isStale = freshness === "stale";
    const lastSeenTime = formatIstClock(item.ts);
    const tripUpdate = item.tripId ? tripUpdateMap.get(item.tripId) || null : null;

    const { effectiveSpeedKmh, speedSource } = computeEffectiveSpeed(
      item.rawSpeedKmh,
      hist,
      serviceCategory,
      km
    );

    buses.push({
      id: item.entityId,
      plate: item.plate,
      tripId: item.tripId,
      tripMatched: Boolean(tripTuple),
      routeId: item.routeId,
      routeShort,
      routeName,
      serviceNo,
      serviceCode,
      serviceLabel,
      serviceCategory,
      stopsAtGate,
      headsign,
      stopSequence,
      positionBranch,
      routeVariant,
      positionContext,
      prevLandmark,
      lastSeenTime,
      scheduleDelayMins: tripUpdate?.delayMins ?? null,
      nextStopUpdate: tripUpdate
        ? {
            stopId: tripUpdate.nextStopId,
            timeLabel: tripUpdate.nextStopTimeLabel,
            delayMins: tripUpdate.delayMins,
          }
        : null,
      lat: activeProj.snapLat,
      lng: activeProj.snapLng,
      rawLat: Number(item.lat.toFixed(5)),
      rawLng: Number(item.lng.toFixed(5)),
      corridorKm: km,
      perpDistKm: activeProj.perpDistKm,
      snappedToRoad: true,
      bearing: roadBearing,
      rawBearing: item.bearing,
      compass: bearingToCompass(roadBearing),
      direction,
      directionReason,
      speedKmh: item.rawSpeedKmh !== null ? Math.round(item.rawSpeedKmh) : null,
      effectiveSpeedKmh,
      speedSource,
      currentStatus: item.currentStatus,
      currentStopId: item.currentStopId,
      occupancy: getOccupancyInfo(item.occupancyRaw),
      gpsTimestamp: item.ts,
      ageSeconds,
      freshness,
      isStale,
    });
  }

  // Prune stale history entries (> 30 min old) to keep RAM bounded forever
  for (const [plate, hist] of historyMap.entries()) {
    const newest = hist[hist.length - 1];
    if (!newest || nowSec - newest.ts > 1800) {
      historyMap.delete(plate);
    }
  }

  return {
    buses,
    stats: {
      statewideCount: (rawEntities || []).length,
      matchedTripsTotal,
      corridorActiveCount: buses.length,
      eastboundCount: buses.filter((b) => b.direction === "eastbound").length,
      westboundCount: buses.filter((b) => b.direction === "westbound").length,
      delayedCount: buses.filter((b) => b.freshness === "delayed").length,
      staleCount: buses.filter((b) => b.isStale).length,
      liveCount: buses.filter((b) => !b.isStale).length,
      jumpGlitchesDropped,
      unmatchedFiltered,
    },
  };
}

/**
 * Find the nearest upstream/downstream named landmark along the corridor for display.
 */
function findNearestStop(km, stops) {
  let best = stops[0];
  let bestDiff = Infinity;
  for (const s of stops) {
    const d = Math.abs(s.km - km);
    if (d < bestDiff) {
      bestDiff = d;
      best = s;
    }
  }
  return best ? { name: best.shortName, fullName: best.name, diffKm: Number(bestDiff.toFixed(1)) } : null;
}

/**
 * Stage 2 (called per request against the cached corridor snapshot — <1ms):
 * Filters buses to the requested commute leg (morning=eastbound, evening=westbound)
 * and computes remaining road distance, ETA, and "Leave House" countdown to the
 * caller's chosen boarding stop & walking time.
 */
export function buildCorridorResponse(cachedSnapshot, index, params = {}, nowSec = Date.now() / 1000) {
  const mode = params.mode === "evening" ? "evening" : params.mode === "morning" ? "morning" : getSmartDefaultMode();
  const targetDirection = mode === "morning" ? "eastbound" : "westbound";
  const walkMins = Math.max(0, Math.min(45, Number.isFinite(Number(params.walkMins)) ? Number(params.walkMins) : 5));
  const includeNonStop = params.includeNonStop !== "false" && params.includeNonStop !== false;
  const includeStale = params.includeStale !== "false" && params.includeStale !== false;
  const includeUnmatched = params.includeUnmatched !== "false" && params.includeUnmatched !== false;

  // Resolve boarding stop (preset stopId OR custom lat/lng)
  let boardingStop = null;
  if (params.lat !== undefined && params.lng !== undefined) {
    const cLat = Number(params.lat);
    const cLng = Number(params.lng);
    if (Number.isFinite(cLat) && Number.isFinite(cLng)) {
      const p = projectOntoCorridor(cLat, cLng, index.corridorLine);
      boardingStop = {
        id: "custom",
        name: params.stopName || "Custom Boarding Pin",
        shortName: params.stopName || "Custom Pin",
        lat: Number(cLat.toFixed(5)),
        lng: Number(cLng.toFixed(5)),
        km: p.km,
      };
    }
  }
  if (!boardingStop && params.stopId) {
    const found = index.stops.find((s) => s.id === params.stopId);
    if (found) boardingStop = found;
  }
  if (!boardingStop) {
    boardingStop =
      index.stops.find((s) => (mode === "morning" ? s.defaultMorning : s.defaultEvening)) ||
      index.stops[0];
  }

  // Destination label for UI header
  const destinationStop =
    mode === "morning"
      ? index.stops.find((s) => s.id === "surampalem-pragati") || index.stops[index.stops.length - 1]
      : index.stops.find(s => s.isPreset && s.id === params.homeStopId) ||
        index.stops.find(s => s.id === "13121") || index.stops[0];

  const boardingKm = boardingStop.km;
  const approaching = [];
  const passed = [];
  const oppositeCount = cachedSnapshot.buses.filter(
    (b) => b.direction !== targetDirection && b.direction !== "unknown"
  ).length;

  for (const bus of cachedSnapshot.buses) {
    // Recompute live ageSeconds right at response time so countdown ticks smoothly
    const ageSeconds = Math.max(0, Math.round(nowSec - bus.gpsTimestamp));
    const freshness = getFreshness(ageSeconds);
    const isStale = freshness === "stale";

    if (!includeStale && isStale) continue;
    if (!includeNonStop && bus.serviceCategory === "nonstop") continue;
    if (!includeUnmatched && !bus.tripMatched) continue;
    if (bus.direction !== targetDirection) continue;

    // Signed remaining distance: positive = still ahead of boarding stop, negative = already passed.
    // On the Hi-Tech BS spur, corridorKm is negative (-3.19 at RJY Complex .. -0.26 Kambala Cheruvu .. 0.00 Hi-Tech BS),
    // so Morning Mode naturally computes real approach ETAs AND accurately moves departed buses to Recently Passed.
    const signedKm =
      mode === "morning" ? boardingKm - bus.corridorKm : bus.corridorKm - boardingKm;

    const positionContext =
      bus.positionContext ||
      resolvePositionContext(
        bus.corridorKm,
        bus.positionBranch || "main",
        bus.direction,
        index
      );
    const lastSeenTime = bus.lastSeenTime || formatIstClock(bus.gpsTimestamp);
    const nearestStop = positionContext
      ? {
          name: positionContext.landmark,
          fullName: positionContext.landmarkFull || positionContext.landmark,
          diffKm: positionContext.crossedKmAgo,
          status: positionContext.status,
          nextLandmark: positionContext.nextLandmark,
          summary: positionContext.summary,
        }
      : findNearestStop(bus.corridorKm, index.stops);
    const speedKmh = bus.effectiveSpeedKmh || FALLBACK_SPEED_KMH;
    const boardingCheck = buildBoardingCheck(bus, boardingStop, destinationStop);

    // If bus already passed by > PASSED_GRACE_KM
    if (signedKm < -PASSED_GRACE_KM) {
      const passedByKm = Number(Math.abs(signedKm).toFixed(1));
      if (passedByKm <= MAX_PASSED_DISPLAY_KM) {
        passed.push({
          ...bus,
          ageSeconds,
          freshness,
          isStale,
          positionContext,
          lastSeenTime,
          nearestStop,
          boardingCheck,
          distanceKm: passedByKm,
          etaMins: null,
          leaveInMins: null,
          approachState: "PASSED",
        });
      }
      continue;
    }

    const remainingKm = Number(Math.max(0, signedKm).toFixed(1));
    const { dwellMins, majorStopsAhead, minorStopsAhead, lagCreditMins, etaLowMins, etaHighMins } =
      forecast(bus, remainingKm, boardingKm, index, speedKmh, freshness, ageSeconds, isStale);
    let collegeEta = null;
    if (mode === "morning" && destinationStop.id === "surampalem-pragati" &&
        boardingKm < destinationStop.km && bus.corridorKm < destinationStop.km &&
        (bus.stopsAtGate === true || boardingCheck.destStatus === "exact")) {
      const gate = forecast(bus, destinationStop.km - bus.corridorKm, destinationStop.km,
        index, speedKmh, freshness, ageSeconds, isStale);
      collegeEta = { low: gate.etaLowMins, high: gate.etaHighMins };
    }
    let homeEta = null;
    if (mode === "evening" && destinationStop.km < boardingKm && bus.corridorKm >= boardingKm &&
        (boardingCheck.destStatus === "exact" || bus.stopsAtGate === true)) {
      const home = forecast(bus, bus.corridorKm - destinationStop.km, destinationStop.km,
        index, speedKmh, freshness, ageSeconds, isStale);
      homeEta = { low: home.etaLowMins, high: home.etaHighMins };
    }
    const etaMins = etaLowMins;
    const etaMidMins = Math.round((etaLowMins + etaHighMins) / 2);
    const leaveInMins = etaLowMins - walkMins;

    let approachState = "UPCOMING";
    if (isStale) {
      approachState = "STALE";
    } else if (remainingKm < 0.35 || etaLowMins === 0) {
      approachState = "ARRIVING";
    } else if (leaveInMins >= -1 && leaveInMins <= 2) {
      approachState = "LEAVE_NOW";
    } else if (leaveInMins < -1) {
      approachState = "TIGHT";
    }

    approaching.push({
      ...bus,
      ageSeconds,
      freshness,
      isStale,
      positionContext,
      lastSeenTime,
      nearestStop,
      boardingCheck,
      distanceKm: remainingKm,
      etaMins,
      etaLowMins,
      etaHighMins,
      etaMidMins,
      collegeEta,
      homeEta,
      dwellMins,
      majorStopsAhead,
      minorStopsAhead,
      lagCreditMins: Number(lagCreditMins.toFixed(1)),
      leaveInMins,
      approachState,
    });
  }

  // Sort: active (live/delayed) strictly by ETA so user sees real arrival order; old-signal (>6m) at the bottom
  approaching.sort((a, b) => {
    if (a.isStale !== b.isStale) return a.isStale ? 1 : -1;
    return a.etaLowMins - b.etaLowMins || a.distanceKm - b.distanceKm;
  });
  passed.sort((a, b) => a.distanceKm - b.distanceKm);

  const activeApproaching = approaching.filter((b) => !b.isStale);
  let nextRecommended =
    activeApproaching.find((b) => b.boardingCheck.stopsAtYou === "yes" && b.approachState !== "TIGHT") ||
    activeApproaching.find((b) => b.boardingCheck.stopsAtYou === "yes") ||
    activeApproaching.find((b) => b.boardingCheck.stopsAtYou === "maybe" && b.approachState !== "TIGHT") ||
    activeApproaching.find((b) => b.boardingCheck.stopsAtYou === "maybe") ||
    activeApproaching.find((b) => b.boardingCheck.stopsAtYou === "unknown") ||
    activeApproaching[0] ||
    approaching[0] ||
    null;

  // Evening Hi-Tech BS preference: if best bus ends at RJY Complex, prefer an exact Hi-Tech BS bus within 15 mins
  let promotedHiTechFrom = null;
  if (
    mode === "evening" &&
    destinationStop?.id === "13121" &&
    nextRecommended &&
    !nextRecommended.isStale &&
    nextRecommended.boardingCheck.destStatus === "nearby"
  ) {
    const exactHiTech = activeApproaching.find(
      (b) =>
        b.id !== nextRecommended.id &&
        b.boardingCheck.destStatus === "exact" &&
        (b.boardingCheck.stopsAtYou === "yes" || b.boardingCheck.stopsAtYou === "maybe") &&
        b.approachState !== "TIGHT" &&
        b.etaLowMins <= nextRecommended.etaLowMins + HITECH_PREFERENCE_WINDOW_MINS
    );
    if (exactHiTech) {
      promotedHiTechFrom = {
        plate: nextRecommended.plate,
        serviceLabel: nextRecommended.serviceLabel,
        etaLowMins: nextRecommended.etaLowMins,
        etaHighMins: nextRecommended.etaHighMins,
        extraWaitMins: Math.max(0, exactHiTech.etaLowMins - nextRecommended.etaLowMins),
      };
      nextRecommended = exactHiTech;
    }
  }

  const feedStatus = cachedSnapshot.lastError
    ? cachedSnapshot.fetchedAt
      ? "cached"
      : "offline"
    : cachedSnapshot.fetchedAt
      ? "live"
      : "offline";

  const scheduledUpcoming =
    feedStatus !== "live" || approaching.length === 0
      ? buildScheduledUpcoming(index, {
          mode,
          boardingStop,
          destinationStop,
          includeNonStop,
          nowSec,
          limit: 8,
        })
      : [];

  return {
    mode,
    feedStatus,
    feedSource: cachedSnapshot.source || "reclaim.city",
    direction: targetDirection,
    bearingRange: mode === "morning" ? "60°–110° (Eastbound)" : "240°–290° (Westbound)",
    generatedAt: new Date(nowSec * 1000).toISOString(),
    feedAgeSeconds: cachedSnapshot.fetchedAt
      ? Math.max(0, Math.round(nowSec - cachedSnapshot.fetchedAt / 1000))
      : null,
    upstream: cachedSnapshot.upstreamStatus,
    delayedThresholdSeconds: DELAYED_THRESHOLD_SECONDS,
    staleThresholdSeconds: STALE_THRESHOLD_SECONDS,
    fallbackSpeedKmh: FALLBACK_SPEED_KMH,
    boardingStop,
    destinationStop: {
      id: destinationStop.id,
      name: destinationStop.name,
      shortName: destinationStop.shortName,
      lat: destinationStop.lat,
      lng: destinationStop.lng,
      km: destinationStop.km,
    },
    walkMins,
    summary: {
      ...cachedSnapshot.stats,
      approachingCount: approaching.length,
      approachingLiveCount: activeApproaching.length,
      approachingDelayedCount: activeApproaching.filter((b) => b.freshness === "delayed").length,
      approachingStaleCount: approaching.filter((b) => b.isStale).length,
      approachingStopsHereCount: activeApproaching.filter((b) => b.boardingCheck.stopsAtYou === "yes").length,
      approachingNonStopCount: activeApproaching.filter((b) => b.boardingCheck.stopsAtYou === "no").length,
      passedCount: passed.length,
      oppositeCount,
      scheduledCount: scheduledUpcoming.length,
      nextBusEtaMins: nextRecommended ? nextRecommended.etaMins : null,
      nextBusLeaveInMins: nextRecommended ? nextRecommended.leaveInMins : null,
    },
    nextBus: nextRecommended,
    promotedHiTechFrom,
    buses: approaching,
    passedBuses: passed,
    scheduledUpcoming,
    fallbackLinks: [
      { label: "APSRTC Live Track", url: "https://www.apsrtclivetrack.com/" },
    ],
    lastError: cachedSnapshot.lastError,
  };
}
