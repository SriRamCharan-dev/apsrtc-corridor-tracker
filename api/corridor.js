import { buildCorridorResponse } from "../backend/src/corridorEngine.js";
import { applyCors, getCorridorSnapshot, getQueryParams } from "./_lib/feedCache.js";

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const query = getQueryParams(req);
    const { snapshot, index, cacheHit } = await getCorridorSnapshot();

    // CDN caches identical mode/stop queries at the Vercel Edge for 15s,
    // keeping upstream reclaim.city calls minimal even during 4:30 PM college rush.
    res.setHeader("Cache-Control", "public, max-age=5, s-maxage=15, stale-while-revalidate=30");
    res.setHeader("X-Cache-Status", cacheHit ? "WARM" : "FRESH");

    const payload = buildCorridorResponse(snapshot, index, {
      mode: query.mode,
      homeStopId: query.homeStopId,
      stopId: query.stopId,
      stopName: query.stopName,
      lat: query.lat,
      lng: query.lng,
      walkMins: query.walkMins,
      includeNonStop: query.includeNonStop,
      includeStale: query.includeStale,
      includeUnmatched: query.includeUnmatched,
    });

    return res.status(200).json(payload);
  } catch (err) {
    console.error("[api/corridor]", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}
