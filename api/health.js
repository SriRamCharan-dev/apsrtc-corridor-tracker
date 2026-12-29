import { getSmartDefaultMode } from "../backend/src/corridorEngine.js";
import { applyCors, CACHE_TTL_MS, getCorridorSnapshot } from "./_lib/feedCache.js";

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { snapshot, index, state } = await getCorridorSnapshot();
    const mem = process.memoryUsage();
    res.setHeader("Cache-Control", "no-store");

    return res.status(200).json({
      ok: state.consecutiveFailures < 5 && snapshot.fetchedAt !== null,
      runtime: "vercel-serverless",
      defaultModeIST: getSmartDefaultMode(),
      pollIntervalMs: CACHE_TTL_MS,
      pollCount: state.pollCount,
      consecutiveFailures: state.consecutiveFailures,
      cacheAgeSeconds: snapshot.fetchedAt
        ? Math.round((Date.now() - snapshot.fetchedAt) / 1000)
        : null,
      corridorStats: snapshot.stats,
      upstream: snapshot.upstreamStatus,
      indexMeta: {
        feedVersion: index.meta.feedVersion,
        routeCount: index.meta.routeCount,
        tripCount: index.meta.tripCount,
        corridorLengthKm: index.meta.corridorLengthKm,
      },
      memoryMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      lastError: snapshot.lastError,
    });
  } catch (err) {
    console.error("[api/health]", err);
    return res.status(500).json({ ok: false, error: err.message || "Internal server error" });
  }
}
