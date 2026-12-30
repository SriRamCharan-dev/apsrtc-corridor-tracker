import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { buildCorridorResponse, getSmartDefaultMode } from "./corridorEngine.js";
import { CorridorPoller } from "./poller.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3001);
const INDEX_PATH =
  process.env.CORRIDOR_INDEX_PATH ||
  path.join(__dirname, "..", "data", "corridor_index.json");

function loadCorridorIndex() {
  const raw = fs.readFileSync(INDEX_PATH, "utf-8");
  const parsed = JSON.parse(raw);
  const sizeKb = (Buffer.byteLength(raw, "utf-8") / 1024).toFixed(1);
  console.log(
    `[index] Loaded ${INDEX_PATH} (${sizeKb} KB): ${parsed.meta.tripCount} trips across ${parsed.meta.routeCount} routes`
  );
  return parsed;
}

const index = loadCorridorIndex();
const poller = new CorridorPoller(index);
const app = express();

// CORS: allow Vercel frontend + local dev origins (override via ALLOWED_ORIGINS comma-separated)
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
  : null;

app.use(
  cors({
    origin: allowedOrigins
      ? (origin, cb) => {
          if (!origin || allowedOrigins.includes(origin) || origin.endsWith(".vercel.app")) {
            return cb(null, true);
          }
          return cb(new Error("Origin not allowed by CORS"));
        }
      : true,
    methods: ["GET", "OPTIONS"],
  })
);

app.use(express.json());

// Basic request security/caching headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});

app.get("/", (_req, res) => {
  res.json({
    service: "APSRTC ADB Road Corridor Tracker API",
    corridor: index.meta.corridorName,
    endpoints: [
      "GET /api/corridor?mode=morning|evening&stopId=...&walkMins=5",
      "GET /api/meta",
      "GET /api/health",
    ],
    credit: "Data: reclaim.city / reclaimchennai/apsrtc (ODbL 1.0)",
  });
});

app.get("/api/health", (_req, res) => {
  const snap = poller.getSnapshot();
  const mem = process.memoryUsage();
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: snap.consecutiveFailures < 5 && snap.fetchedAt !== null,
    uptimeSeconds: Math.round(process.uptime()),
    defaultModeIST: getSmartDefaultMode(),
    pollIntervalMs: poller.pollIntervalMs,
    pollCount: snap.pollCount,
    consecutiveFailures: snap.consecutiveFailures,
    cacheAgeSeconds: snap.fetchedAt ? Math.round((Date.now() - snap.fetchedAt) / 1000) : null,
    corridorStats: snap.stats,
    upstream: snap.upstreamStatus,
    indexMeta: {
      feedVersion: index.meta.feedVersion,
      routeCount: index.meta.routeCount,
      tripCount: index.meta.tripCount,
      corridorLengthKm: index.meta.corridorLengthKm,
    },
    memoryMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
    lastError: snap.lastError,
  });
});

app.get("/api/meta", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.json({
    meta: index.meta,
    stops: index.stops,
    landmarks: index.landmarks || [],
    serviceTypes: index.serviceTypes,
    corridorLine: index.corridorLine,
    hiTechSpur: index.hiTechSpur || [],
  });
});

app.get("/api/corridor", (req, res) => {
  const snap = poller.getSnapshot();
  res.setHeader("Cache-Control", "public, max-age=5");
  const payload = buildCorridorResponse(snap, index, {
    mode: req.query.mode,
    homeStopId: req.query.homeStopId,
    stopId: req.query.stopId,
    stopName: req.query.stopName,
    lat: req.query.lat,
    lng: req.query.lng,
    walkMins: req.query.walkMins,
    includeNonStop: req.query.includeNonStop,
    includeStale: req.query.includeStale,
    includeUnmatched: req.query.includeUnmatched,
  });
  res.json(payload);
});

// Log non-2xx or API errors cleanly if any occur
app.use((err, req, res, _next) => {
  console.error(`[server] error on ${req.method} ${req.url}:`, err.message);
  res.status(err.status || 500).json({ error: err.message || "Internal server error" });
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`[server] Listening on http://0.0.0.0:${PORT}`);
  poller.start();
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    console.log(`[server] Received ${signal}, shutting down...`);
    poller.stop();
    server.close(() => process.exit(0));
  });
}
