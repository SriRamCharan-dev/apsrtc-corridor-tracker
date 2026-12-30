import { applyCors, getCorridorIndex } from "./_lib/feedCache.js";

export default function handler(req, res) {
  if (applyCors(req, res)) return;
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const index = getCorridorIndex();
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");
    return res.status(200).json({
      meta: index.meta,
      stops: index.stops,
      landmarks: index.landmarks || [],
      serviceTypes: index.serviceTypes,
      corridorLine: index.corridorLine,
      hiTechSpur: index.hiTechSpur || [],
    });
  } catch (err) {
    console.error("[api/meta]", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}
