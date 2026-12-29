# ADB Bus Live — Rajahmundry ⇄ Surampalem ⇄ Kakinada

A zero-cost, zero-database APSRTC live commute tracker built for students and daily commuters travelling along **ADB Road** (Rajahmundry Hi-Tech Bus Stand, Diwancheruvu, Rajanagaram, Rangampeta, **Surampalem / Pragati Engineering College**, Peddapuram, Samarlakota, and Kakinada).

The entire app — both the React + MapLibre PWA and the `/api/*` telemetry endpoints — deploys in **one free Vercel Hobby project** (no Railway or paid server required).

## Architecture

1. **Static Corridor Index (`scripts/build_corridor_index.py` → `backend/data/corridor_index.json`)**
   - One-time GTFS extractor over `reclaimchennai/apsrtc` (`apsrtc-gtfs.zip`, ODbL 1.0).
   - Filters trips by **GTFS road shape geometry** so Dwarapudi / Canal Road services that bypass Surampalem are excluded while Express, Ultra Deluxe, and Super Luxury services on ADB Road are kept.
   - Emits a compact **33 KB** JSON index (20 routes, 316 trips, 15 stops, 119 polyline points, 69.9 km).
2. **Serverless Telemetry & Edge Cache (`api/` + `api/_lib/feedCache.js`)**
   - Three lightweight Node.js Vercel Serverless Functions (`api/corridor.js`, `api/meta.js`, `api/health.js`) running in Mumbai (`bom1`) — zero extra npm dependencies.
   - **Two-layer zero-cost caching:** Vercel Edge CDN (`Cache-Control: public, max-age=5, s-maxage=15, stale-while-revalidate=30`) shares identical stop/mode queries across students during the 4:30 PM rush, and a warm-instance singleflight in-memory cache (`globalThis.__apsrtcServerlessState`, 15s TTL) deduplicates concurrent upstream fetches to `maps.reclaim.city`.
   - Reuses the exact same engine code (`backend/src/corridorEngine.js`, `backend/src/geo.js`) and `corridor_index.json` as the optional standalone Express server in `backend/`.
3. **Direction & ETA Engine (`backend/src/corridorEngine.js`, `backend/src/geo.js`)**
   - Splits Eastbound (Morning) vs Westbound (Evening) using recent projected movement (when warm), ±1.5 km smoothed road-tangent heading comparison (handling curves around Peddapuram & Diwancheruvu), classic compass heading fallback (`60°–110°` / `240°–290°`), and GTFS terminus hints inside bus-stand loops.
   - Projects each live bus onto the ADB Road polyline for true remaining **road distance**, blends live GPS speed with recent displacement speed (fallback `35 km/h` when stopped), subtracts your walking time for **Leave House countdown**, flags GPS fixes older than `120s` as `isStale`, and tags service category (`Stops at Gate` for Pallevelugu/Ultra Pallevelugu, `Express`, `Non-Stop`) + live conductor ticket-machine `occupancyStatus`.
4. **Frontend PWA (`frontend/`)**
   - React + Vite + **MapLibre GL JS** with free OpenStreetMap raster tiles (zero API keys, zero billing).
   - Auto-selects **Morning Mode** before 12:00 PM IST and **Evening Mode** from 12:00 PM IST onward, with a one-tap toggle.
   - Pauses 15s polling when `document.visibilityState === "hidden"` (phone screen locked) and refreshes immediately on wake.
   - Configurable morning/evening boarding stops (presets or tap-on-map custom pin) and separate walking times persisted in `localStorage`.

## One-Click Free Deployment on Vercel (Frontend + API Together)

1. Push/connect `SriRamCharan-dev/apsrtc-corridor-tracker` in [Vercel](https://vercel.com/new).
2. **Important:** Leave **Root Directory** as `./` (the repo root — do **not** set it to `frontend`) so Vercel reads root `vercel.json`, builds `frontend/dist`, and deploys `api/*.js` together.
3. No environment variables are required (`VITE_API_BASE_URL` stays empty because `/api/*` is served from the same Vercel domain!).
4. Click **Deploy**. Both the PWA and API live at `https://your-project.vercel.app`:
   - `GET /api/corridor?mode=morning|evening&stopId=13121&walkMins=5&includeNonStop=true&includeStale=true`
   - `GET /api/meta`
   - `GET /api/health`

## Local Development

You can run the full stack locally with the included standalone Express server + Vite proxy:

```bash
# Terminal 1 — Backend (http://localhost:3001)
cd backend && npm install && npm test && npm start

# Terminal 2 — Frontend (http://localhost:5173, proxies /api -> 127.0.0.1:3001)
cd frontend && npm install && npm run dev
```

Or run everything through Vercel's local emulator if you have the CLI installed: `npx vercel dev`.

### Refreshing the Static Corridor Index (weekly/monthly)
```bash
python3 scripts/build_corridor_index.py --download
```

## API Parameters (`GET /api/corridor`)

- `mode`: `morning` (eastbound) or `evening` (westbound); defaults by IST hour (`< 12` = morning)
- `stopId`: preset stop ID (defaults to `13121` Hi-Tech BS for morning, `surampalem-pragati` for evening)
- `lat` & `lng` (+ optional `stopName`): custom boarding coordinates overriding `stopId`
- `walkMins`: walking time in minutes (`0–45`, default `5`)
- `includeNonStop`: `true` / `false`
- `includeStale`: `true` / `false`

## Data Credit & License

Transit schedules, stop metadata, road shapes, and live GTFS-Realtime telemetry are powered by [reclaim.city](https://maps.reclaim.city/apsrtc) / [`reclaimchennai/apsrtc`](https://github.com/reclaimchennai/apsrtc) under **ODbL 1.0**. Map tiles by OpenStreetMap contributors.
## Optional ETA report and background alerts

These features require persistent storage and a scheduler in addition to the base Vercel app. The Express development server alone does not serve /api/monitor. Use the Vercel deployment over HTTPS. Check provider usage limits before enabling minute polling.

1. Provision a dedicated Upstash Redis database. Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN as server-only Vercel variables.
2. Run npm ci at the repository root. Generate a random CRON_SECRET with node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))". Generate VAPID keys with node --input-type=module -e "import {generateVAPIDKeys} from 'web-push'; console.log(generateVAPIDKeys())". Set CRON_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (mailto address) in Vercel. Keep private values out of Git and VITE_ variables. Redeploy.
3. For QStash, POST {} to /api/monitor every two minutes (cron `*/2 * * * *`, 720 scheduled messages daily before retries), forwarding Authorization as Bearer followed by the CRON_SECRET value. Alternatively, deploy scripts/monitor-worker.js as a separate Cloudflare Worker. Set APP_ORIGIN to your HTTPS production origin, add the same CRON_SECRET as a secret and configure a cron trigger of * * * * *. Alternatively schedule an authenticated POST to /api/monitor every minute with a Bearer token matching CRON_SECRET. Use one scheduler only.
4. Verify GET /api/monitor shows an advancing report.updated. Settings displays the public cumulative report. Open a bus with a preset boarding stop and tap Notify me. Allow notifications. Close the app and check for a push as the bus approaches. One watch per browser, replaceable or cancellable from bus details. It ends after a successful send or two hours. Delivery depends on GPS availability, scheduler timing and browser support. Unsupported push providers are rejected.
5. Restrict subscription request rates at the deployment edge before opening to large audiences. This small deployment scans all active watches per tick. Redis stores private push endpoints, subscription keys and trip selections until cancellation, delivery or expiry cleanup. The watch hash expires after 125 minutes without new registrations. The public response contains only aggregate metrics and the public push key.

The score compares the first sampled 4–6 minute midpoint prediction per eligible trip and preset stop with a linearly interpolated GPS crossing in the same direction. Only buses classified as stopping there qualify. Fixes older than 90 seconds, gaps over 150 seconds and implausible jumps are excluded. Missed crossings are unscored, which can bias results toward better GPS coverage. This measures passage, not door opening. No historical results are bundled. Run npm test for synthetic cases.
