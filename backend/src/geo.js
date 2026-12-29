const EARTH_RADIUS_KM = 6371.0;

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial compass bearing (0-360 deg, 0=North, 90=East) from point 1 to point 2. */
export function bearingDeg(lat1, lng1, lat2, lng2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Smallest angular difference between two headings in degrees [0, 180]. */
export function angleDiffDeg(a, b) {
  const diff = Math.abs(((a - b) % 360 + 540) % 360 - 180);
  return diff;
}

/**
 * Project a lat/lng onto the West->East corridor polyline `[[lat, lng, cumKm], ...]`.
 * Returns chainage (`km`), perpendicular distance (`perpDistKm`), local eastbound
 * tangent bearing (`tangentEastDeg`), and closest segment index.
 */
export function projectOntoCorridor(lat, lng, line) {
  let bestDist = Infinity;
  let bestKm = 0;
  let bestSeg = 0;
  let bestRawTangent = 90;
  let bestSnapLat = lat;
  let bestSnapLng = lng;

  for (let i = 0; i < line.length - 1; i++) {
    const [lat1, lng1, km1] = line[i];
    const [lat2, lng2, km2] = line[i + 1];
    const cosLat = Math.cos(toRad((lat1 + lat2) / 2));
    const ax = lng1 * cosLat;
    const ay = lat1;
    const bx = lng2 * cosLat;
    const by = lat2;
    const px = lng * cosLat;
    const py = lat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));

    const cLat = lat1 + t * (lat2 - lat1);
    const cLng = lng1 + t * (lng2 - lng1);
    const d = haversineKm(lat, lng, cLat, cLng);

    if (d < bestDist) {
      bestDist = d;
      bestKm = km1 + t * (km2 - km1);
      bestSeg = i;
      bestRawTangent = bearingDeg(lat1, lng1, lat2, lng2);
      bestSnapLat = cLat;
      bestSnapLng = cLng;
    }
  }

  const targetKm = Number(bestKm.toFixed(2));
  // Smooth tangent over a ±1.5 km corridor window so tiny bus-stand U-turns don't flip direction
  let bestTangent = bestRawTangent;
  let backIdx = bestSeg;
  while (backIdx > 0 && targetKm - line[backIdx][2] < 1.5) backIdx--;
  let fwdIdx = Math.min(line.length - 1, bestSeg + 1);
  while (fwdIdx < line.length - 1 && line[fwdIdx][2] - targetKm < 1.5) fwdIdx++;
  if (fwdIdx > backIdx) {
    bestTangent = bearingDeg(line[backIdx][0], line[backIdx][1], line[fwdIdx][0], line[fwdIdx][1]);
  }

  return {
    km: targetKm,
    perpDistKm: Number(bestDist.toFixed(3)),
    segmentIdx: bestSeg,
    tangentEastDeg: Number(bestTangent.toFixed(1)),
    rawTangentEastDeg: Number(bestRawTangent.toFixed(1)),
    snapLat: Number(bestSnapLat.toFixed(5)),
    snapLng: Number(bestSnapLng.toFixed(5)),
  };
}

/** Minimum distance from point to any polyline `[[lat, lng], ...]`. */
export function distanceToSimplePolylineKm(lat, lng, line) {
  if (!line || line.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [lat1, lng1] = line[i];
    const [lat2, lng2] = line[i + 1];
    const cosLat = Math.cos(toRad((lat1 + lat2) / 2));
    const ax = lng1 * cosLat;
    const ay = lat1;
    const bx = lng2 * cosLat;
    const by = lat2;
    const px = lng * cosLat;
    const py = lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const d = haversineKm(lat, lng, lat1 + t * (lat2 - lat1), lng1 + t * (lng2 - lng1));
    if (d < best) best = d;
  }
  return best;
}

/** Normalize bearing to 8-point cardinal label. */
export function bearingToCompass(deg) {
  if (typeof deg !== "number" || Number.isNaN(deg)) return "—";
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}
