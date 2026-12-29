# ADB Bus Live — Rajahmundry ⇄ Surampalem ⇄ Kakinada

A zero-database, zero-cost, 4-layer APSRTC live commute tracker built for students and daily commuters travelling along **ADB Road** (Rajahmundry Hi-Tech Bus Stand, Diwancheruvu, Rajanagaram, Rangampeta, **Surampalem / Pragati Engineering College**, Peddapuram, Samarlakota, and Kakinada).

## Architecture

1. **Static Corridor Index (`scripts/build_corridor_index.py` → `backend/data/corridor_index.json`)**
   - One-time GTFS extractor over `reclaimchennai/apsrtc` (`apsrtc-gtfs.zip`, ODbL 1.0).
   - Filters trips by **GTFS road shape geometry** so Dwarapudi / Canal Road services that bypass Surampalem are excluded while Express, Ultra Deluxe, and Super Luxury services on ADB Road are kept.
   - Emits a compact **33 KB** JSON index (20 routes, 316 trips, 15 stops, 119 polyline points, 69.9 km).
2. **Backend Ingestion & In-Memory Cache (`backend/src/poller.js`, `backend/src/index.js`)**
   - Single Node.js + Express server polling `maps.reclaim.city/apsrtc/rt/vehicle_positions.json` and `status.json` every 15 seconds.
   - Deduplicates vehicles by license plate, tracks a bounded position history ring buffer in RAM, and attaches `ageSeconds` (flagging buses `> 120s` as `isStale`).
   - Serves 50+ concurrent clients from RAM with zero database cost.
3. **Direction & ETA Engine (`backend/src/corridorEngine.js`, `backend/src/geo.js`)**
   - Splits Eastbound (Morning) vs Westbound (Evening) using recent projected movement along the ADB Road polyline, ±1.5 km smoothed road-tangent heading comparison (handling curves around Peddapuram & Diwancheruvu), classic compass heading fallback (`60°–110°` / `240°–290°`), and GTFS terminus hints.
   - Projects each live bus onto the ADB Road polyline for true remaining **road distance**, blends live GPS speed with recent displacement speed (fallback `35 km/h` when stopped), subtracts your walking time for **Leave House countdown**, and tags service category (`Stops at Gate` for Pallevelugu/Ultra Pallevelugu, `Express`, `Non-Stop`) + live conductor ticket-machine `occupancyStatus`.
4. **Frontend PWA (`frontend/`)**
   - React + Vite + **MapLibre GL JS** with free OpenStreetMap raster tiles (zero API keys, zero billing).
   - Auto-selects **Morning Mode** before 12:00 PM IST and **Evening Mode** from 12:00 PM IST onward, with a one-tap toggle.
   - Pauses 15s polling when `document.visibilityState === "hidden"` (phone screen locked) and refreshes immediately on wake.
   - Configurable morning/evening boarding stops (presets or tap-on-map custom pin) and separate walking times persisted in `localStorage`.

## Local Development

### Backend
```bash
cd backend
npm install
npm test
npm start
# Runs on http://localhost:3001
```

### Frontend
```bash
cd frontend
npm install
npm run dev
# Runs on http://localhost:5173 (proxies /api -> http://localhost:3001)
```

### Refreshing the Static Corridor Index (weekly/monthly)
```bash
python3 scripts/build_corridor_index.py --download
```

## API Endpoints

- `GET /api/corridor?mode=morning|evening&stopId=13121&walkMins=5&includeNonStop=true&includeStale=true`
  - Also accepts custom coordinates: `lat=17.0833&lng=82.0655&stopName=My%20Gate`
- `GET /api/meta` — static ADB Road polyline, Hi-Tech Bus Stand spur, stops, and service type metadata
- `GET /api/health` — upstream freshness, active bus counts, poll count, and RSS memory

## Deployment (Vercel + Railway)

### 1. Backend on Railway
1. Create a new Railway project from this GitHub repository.
2. Set the service **Root Directory** to `backend` (Railway picks up `backend/railway.json` automatically).
3. Optional environment variables:
   - `ALLOWED_ORIGINS=https://your-app.vercel.app` (`*.vercel.app` preview URLs are also permitted)
   - `POLL_INTERVAL_MS=15000`
4. Copy the generated public Railway domain (e.g. `https://adb-bus-api.up.railway.app`).

### 2. Frontend PWA on Vercel
1. Import the same GitHub repository on Vercel.
2. Set **Root Directory** to `frontend` (Framework: `Vite`).
3. Add environment variable:
   - `VITE_API_BASE_URL=https://adb-bus-api.up.railway.app`
4. Deploy — `frontend/vercel.json` handles SPA rewrites and PWA service-worker caching headers.

## Data Credit & License

Transit schedules, stop metadata, road shapes, and live GTFS-Realtime telemetry are powered by [reclaim.city](https://maps.reclaim.city/apsrtc) / [`reclaimchennai/apsrtc`](https://github.com/reclaimchennai/apsrtc) under **ODbL 1.0**. Map tiles by OpenStreetMap contributors & CARTO.
