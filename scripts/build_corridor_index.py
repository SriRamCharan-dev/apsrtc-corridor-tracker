#!/usr/bin/env python3
"""
One-time static corridor index builder for the Rajahmundry–Surampalem–Kakinada
(ADB Road) APSRTC commute tracker.

Reads `apsrtc-gtfs.zip` from reclaimchennai/apsrtc (ODbL 1.0) and emits a
lightweight (~50–70 KB) `backend/data/corridor_index.json` containing ONLY:
  - ADB Road polyline (West -> East) with cumulative road distance (km)
  - Ordered corridor stops including a Surampalem / Pragati Engg. College pin
  - Corridor routes (route_id -> metadata)
  - Corridor trips filtered by GTFS shape geometry so Dwarapudi / Canal Road
    buses that bypass Surampalem are excluded, while Express / Non-Stop trips
    that physically traverse ADB Road are preserved.

Usage:
  python3 scripts/build_corridor_index.py --zip /path/to/apsrtc-gtfs.zip
  # Or download automatically from GitHub:
  python3 scripts/build_corridor_index.py --download
"""

import argparse
import collections
import csv
import datetime
import io
import json
import math
import os
import sys
import urllib.request
import zipfile

GTFS_URL = "https://github.com/reclaimchennai/apsrtc/raw/main/data/apsrtc-gtfs.zip"

# Bounding box on ADB Road centered around Surampalem (excludes Dwarapudi/Canal Road at ~16.96 N)
ADB_GATE_LAT_MIN = 17.06
ADB_GATE_LAT_MAX = 17.11
ADB_GATE_LON_MIN = 82.00
ADB_GATE_LON_MAX = 82.09

# Canonical ordered corridor stops (West -> East)
# GTFS stop IDs come from reclaimchennai/apsrtc; Surampalem / Pragati Engg. College
# is inserted at the exact ADB Road segment between Kotapadu Ramesampeta and Puttagodugula Factory.
CANONICAL_STOPS = [
    {"id": "13121", "name": "Rjy Hi-Tech Bus Stand", "shortName": "Hi-Tech BS", "lat": 17.01246, "lng": 81.78037, "isPreset": True, "defaultMorning": True, "note": "Main Rajahmundry Hi-Tech terminus"},
    {"id": "12461", "name": "Rajamahendravaram", "shortName": "RJY Complex", "lat": 17.00106, "lng": 81.78955, "isPreset": True, "note": "Rajahmundry RTC Complex"},
    {"id": "231493", "name": "Lalacheruvu", "shortName": "Lalacheruvu", "lat": 17.02631, "lng": 81.80646, "isPreset": True},
    {"id": "1593674172865", "name": "Diwancheruvu", "shortName": "Diwancheruvu", "lat": 17.04632, "lng": 81.84385, "isPreset": True},
    {"id": "4651", "name": "GSL Medical College", "shortName": "GSL College", "lat": 17.06685, "lng": 81.88266, "isPreset": True},
    {"id": "12491", "name": "Rajanagaram", "shortName": "Rajanagaram", "lat": 17.07918, "lng": 81.89670, "isPreset": True},
    {"id": "23300", "name": "Vadisaleru", "shortName": "Vadisaleru", "lat": 17.07797, "lng": 81.94648, "isPreset": False},
    {"id": "12801", "name": "Rangampeta", "shortName": "Rangampeta", "lat": 17.08965, "lng": 81.98590, "isPreset": True},
    {"id": "1665481991928", "name": "Kotapadu Ramesampeta", "shortName": "Ramesampeta", "lat": 17.08465, "lng": 82.04898, "isPreset": False},
    {"id": "surampalem-pragati", "name": "Pragati Engg. College Gate (Surampalem)", "shortName": "Pragati Gate", "lat": 17.08498, "lng": 82.05488, "isPreset": True, "defaultEvening": True, "note": "Pragati Engineering College Gate on ADB Road (SH15, Surampalem)"},
    {"id": "1593682299334", "name": "Puttagodugula Factory", "shortName": "Puttagodugula", "lat": 17.08198, "lng": 82.08682, "isPreset": False},
    {"id": "11641", "name": "Peddapuram", "shortName": "Peddapuram", "lat": 17.07530, "lng": 82.14341, "isPreset": True},
    {"id": "13411", "name": "Samarlakota", "shortName": "Samarlakota", "lat": 17.04604, "lng": 82.16825, "isPreset": True},
    {"id": "1593533962430", "name": "ADB Road Junction", "shortName": "ADB Road Jn", "lat": 17.03356, "lng": 82.18507, "isPreset": False},
    {"id": "6161", "name": "Kakinada", "shortName": "Kakinada", "lat": 16.96574, "lng": 82.23951, "isPreset": True},
]

# Verified GTFS + OSM landmarks across Hi-Tech spur, Morampudi bypass, and ADB Road main line
LANDMARKS = [
    {"id": "lm-rjy-ht", "name": "RJY RTC Complex", "shortName": "RJY Complex", "lat": 17.00089, "lng": 81.78957, "km": -3.19, "branch": "hitech"},
    {"id": "lm-shelton", "name": "Shelton Hotel", "shortName": "Shelton Hotel", "lat": 16.99942, "lng": 81.78479, "km": -2.33, "branch": "hitech"},
    {"id": "lm-tadithota", "name": "Tadithota Junction", "shortName": "Tadithota Jn", "lat": 16.99863, "lng": 81.77984, "km": -1.78, "branch": "hitech"},
    {"id": "lm-devi-chowk", "name": "Devi Chowk", "shortName": "Devi Chowk", "lat": 17.01045, "lng": 81.7785, "km": -0.36, "branch": "hitech"},
    {"id": "lm-kambala", "name": "Kambala Cheruvu", "shortName": "Kambala Cheruvu", "lat": 17.01131, "lng": 81.77824, "km": -0.26, "branch": "hitech"},
    {"id": "lm-hitech", "name": "Rjy Hi-Tech Bus Stand", "shortName": "Hi-Tech BS", "lat": 17.01251, "lng": 81.78031, "km": 0, "branch": "hitech"},
    {"id": "lm-yjunction", "name": "Y-Junction", "shortName": "Y-Junction", "lat": 17.01266, "lng": 81.78171, "km": 0.35, "branch": "hitech"},
    {"id": "lm-rjy-mp", "name": "RJY RTC Complex", "shortName": "RJY Complex", "lat": 17.00106, "lng": 81.78955, "km": 0, "branch": "morampudi"},
    {"id": "lm-morampudi", "name": "Morampudi Junction", "shortName": "Morampudi Jn", "lat": 16.99661, "lng": 81.802, "km": 1.53, "branch": "morampudi"},
    {"id": "lm-lalacheruvu", "name": "Lalacheruvu", "shortName": "Lalacheruvu", "lat": 17.02631, "lng": 81.80646, "km": 5.92, "branch": "main"},
    {"id": "lm-diwancheruvu", "name": "Diwancheruvu", "shortName": "Diwancheruvu", "lat": 17.04632, "lng": 81.84385, "km": 10.86, "branch": "main"},
    {"id": "lm-gsl", "name": "GSL Medical College", "shortName": "GSL College", "lat": 17.06685, "lng": 81.88266, "km": 15.61, "branch": "main"},
    {"id": "lm-rajanagaram", "name": "Rajanagaram", "shortName": "Rajanagaram", "lat": 17.07918, "lng": 81.8967, "km": 18.31, "branch": "main"},
    {"id": "lm-vadisaleru", "name": "Vadisaleru", "shortName": "Vadisaleru", "lat": 17.07797, "lng": 81.94648, "km": 24.23, "branch": "main"},
    {"id": "lm-rangampeta", "name": "Rangampeta", "shortName": "Rangampeta", "lat": 17.08965, "lng": 81.9859, "km": 28.8, "branch": "main"},
    {"id": "lm-ramesampeta", "name": "Kotapadu Ramesampeta", "shortName": "Ramesampeta", "lat": 17.08465, "lng": 82.04898, "km": 35.94, "branch": "main"},
    {"id": "lm-pragati", "name": "Pragati Engg. College Gate (Surampalem)", "shortName": "Pragati Gate", "lat": 17.08498, "lng": 82.05488, "km": 36.57, "branch": "main"},
    {"id": "lm-puttagodugula", "name": "Puttagodugula Factory", "shortName": "Puttagodugula", "lat": 17.08198, "lng": 82.08682, "km": 41, "branch": "main"},
    {"id": "lm-peddapuram", "name": "Peddapuram", "shortName": "Peddapuram", "lat": 17.0753, "lng": 82.14341, "km": 47.76, "branch": "main"},
    {"id": "lm-samarlakota", "name": "Samarlakota", "shortName": "Samarlakota", "lat": 17.04604, "lng": 82.16825, "km": 52.33, "branch": "main"},
    {"id": "lm-adb-jn", "name": "ADB Road Junction", "shortName": "ADB Road Jn", "lat": 17.03356, "lng": 82.18507, "km": 55.43, "branch": "main"},
    {"id": "lm-vkr-puram", "name": "V K R Puram", "shortName": "VKR Puram", "lat": 17.01174, "lng": 82.19535, "km": 58.09, "branch": "main"},
    {"id": "lm-kakinada", "name": "Kakinada", "shortName": "Kakinada", "lat": 16.96574, "lng": 82.23951, "km": 68.46, "branch": "main"},
]

# Also map duplicate GTFS stop IDs for canonical lookup
STOP_ID_ALIASES = {
    "5161": "13121",      # Ht Bus Stand Rajahmundry -> Rjy Hi-Tech Bus Stand
    "235275": "12461",    # Rajamahendravaram-Rt -> Rajamahendravaram
    "1593674265495": "4651",  # Chakradwarabandham -> GSL Medical College
    "23274": "12491",     # Raja Nagaram Bypass -> Rajanagaram
    "1654304203353": "1665481991928",  # Ramesampeta -> Kotapadu Ramesampeta
    "231430": "11641",    # Peddapuram duplicate
    "228432": "13411",    # Samarlakota duplicate
}

# Short codes for trip types to keep JSON compact
TRIP_TYPE_MAP = {
    "Pallevelugu": "PV",
    "Ultra Pallevelugu": "UPV",
    "Express": "EXP",
    "Ultra Deluxe": "UD",
    "Super Luxury": "SL",
    "Indra Ac": "AC",
    "Amaravathi Multiaxle Ac": "AC",
    "Vennela Sleeper Ac 2+1": "SLP",
}


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )
    return 2 * r * math.asin(math.sqrt(a))


def project_point_onto_polyline(lat, lng, line):
    """Returns (closest_km_along, perp_dist_km)."""
    best_dist = float("inf")
    best_km = 0.0
    for i in range(len(line) - 1):
        lat1, lng1, km1 = line[i]
        lat2, lng2, km2 = line[i + 1]
        # Local equirectangular projection (accurate across <100 km)
        cos_lat = math.cos(math.radians((lat1 + lat2) / 2))
        ax, ay = lng1 * cos_lat, lat1
        bx, by = lng2 * cos_lat, lat2
        px, py = lng * cos_lat, lat
        dx, dy = bx - ax, by - ay
        seg_len_sq = dx * dx + dy * dy
        if seg_len_sq == 0:
            t = 0.0
        else:
            t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg_len_sq))
        cx = lat1 + t * (lat2 - lat1)
        cl = lng1 + t * (lng2 - lng1)
        d = haversine_km(lat, lng, cx, cl)
        if d < best_dist:
            best_dist = d
            best_km = km1 + t * (km2 - km1)
    return round(best_km, 2), round(best_dist, 3)


def download_gtfs(dest_path):
    print(f"Downloading {GTFS_URL} ...")
    req = urllib.request.Request(GTFS_URL, headers={"User-Agent": "apsrtc-corridor-tracker/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(dest_path, "wb") as out:
        out.write(resp.read())
    size_mb = os.path.getsize(dest_path) / (1024 * 1024)
    print(f"Downloaded {size_mb:.1f} MB to {dest_path}")


def build_index(zip_path, output_path):
    with zipfile.ZipFile(zip_path, "r") as z:
        # 1. Feed info
        feed_version = "unknown"
        if "feed_info.txt" in z.namelist():
            with z.open("feed_info.txt") as f:
                row = next(csv.DictReader(io.TextIOWrapper(f, encoding="utf-8")), None)
                if row:
                    feed_version = row.get("feed_version", "unknown")

        # 2. Scan shapes.txt once: collect ADB Road shapes, direction hints, and backbone geometry
        adb_shapes = {}
        shape_endpoints = {}
        backbone_pts = []  # Prefer s2434 (full Kakinada <-> Rajamahendravaram via ADB Road)
        express_hi_tech_pts = []  # Capture Hi-Tech BS spur from s5152

        print("Scanning shapes.txt for ADB Road geometry...")
        with z.open("shapes.txt") as f:
            reader = csv.DictReader(io.TextIOWrapper(f, encoding="utf-8"))
            for row in reader:
                sid = row["shape_id"]
                lat = float(row["shape_pt_lat"])
                lng = float(row["shape_pt_lon"])
                seq = int(row["shape_pt_sequence"])

                if sid not in shape_endpoints:
                    shape_endpoints[sid] = [seq, lat, lng, seq, lat, lng]
                else:
                    ep = shape_endpoints[sid]
                    if seq < ep[0]:
                        ep[0], ep[1], ep[2] = seq, lat, lng
                    if seq > ep[3]:
                        ep[3], ep[4], ep[5] = seq, lat, lng

                if (
                    ADB_GATE_LAT_MIN <= lat <= ADB_GATE_LAT_MAX
                    and ADB_GATE_LON_MIN <= lng <= ADB_GATE_LON_MAX
                ):
                    adb_shapes[sid] = True

                if sid == "s2434":
                    backbone_pts.append((seq, lat, lng))
                elif sid == "s5152":
                    express_hi_tech_pts.append((seq, lat, lng))

        print(f"Found {len(adb_shapes)} shapes traversing Surampalem / ADB Road.")

        # Build clean West -> East ADB Road polyline from s2434
        backbone_pts.sort(key=lambda x: x[0])
        if backbone_pts and backbone_pts[0][2] > backbone_pts[-1][2]:
            backbone_pts.reverse()

        # Prepend Hi-Tech Bus Stand anchor if west terminus starts south at Rajamahendravaram
        # (s2434 goes Kakinada -> Rajamahendravaram via Lalacheruvu; Hi-Tech BS is ~1.6 km NW)
        raw_line = [(round(lat, 5), round(lng, 5)) for _, lat, lng in backbone_pts]
        # Downsample very dense points (< 0.08 km apart) while keeping turns crisp
        simplified = [raw_line[0]]
        for lat, lng in raw_line[1:-1]:
            if haversine_km(simplified[-1][0], simplified[-1][1], lat, lng) >= 0.12:
                simplified.append((lat, lng))
        simplified.append(raw_line[-1])

        corridor_line = []
        cum_km = 0.0
        for i, (lat, lng) in enumerate(simplified):
            if i > 0:
                cum_km += haversine_km(simplified[i - 1][0], simplified[i - 1][1], lat, lng)
            corridor_line.append([lat, lng, round(cum_km, 2)])

        # Also extract Hi-Tech Bus Stand spur polyline (Rajamahendravaram -> Hi-Tech BS -> Lalacheruvu)
        express_hi_tech_pts.sort(key=lambda x: x[0])
        hi_tech_spur = [
            [round(lat, 5), round(lng, 5)]
            for _, lat, lng in express_hi_tech_pts
            if lng <= 81.82
        ]

        # 3. Load stops metadata for projecting canonical stops
        canonical_map = {}
        stops_out = []
        for idx, s in enumerate(CANONICAL_STOPS):
            km_along, perp_dist = project_point_onto_polyline(s["lat"], s["lng"], corridor_line)
            # If Hi-Tech BS is slightly off s2434's southern tip, give it km 0.0
            if s["id"] == "13121":
                km_along = 0.0
            entry = {
                "id": s["id"],
                "name": s["name"],
                "shortName": s["shortName"],
                "lat": s["lat"],
                "lng": s["lng"],
                "km": km_along,
                "isPreset": s.get("isPreset", False),
            }
            if s.get("defaultMorning"):
                entry["defaultMorning"] = True
            if s.get("defaultEvening"):
                entry["defaultEvening"] = True
            if s.get("note"):
                entry["note"] = s["note"]
            stops_out.append(entry)
            canonical_map[s["id"]] = idx

        # Sort stops strictly West -> East by km along ADB Road (Hi-Tech BS pinned at start)
        stops_out.sort(key=lambda s: (0 if s["id"] == "13121" else 1, s["km"]))
        canonical_map = {s["id"]: idx for idx, s in enumerate(stops_out)}
        for alias_id, target_id in STOP_ID_ALIASES.items():
            if target_id in canonical_map:
                canonical_map[alias_id] = canonical_map[target_id]

        # 4. Load routes.txt
        all_routes = {}
        with z.open("routes.txt") as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8")):
                all_routes[row["route_id"]] = {
                    "s": row.get("route_short_name", ""),
                    "n": row.get("route_long_name", ""),
                    "d": row.get("route_desc", ""),
                }

        # 5. Filter trips.txt by ADB Road shapes
        route_to_idx = {}
        routes_out = []
        trips_raw = {}
        trip_type_counts = collections.Counter()

        with z.open("trips.txt") as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8")):
                sid = row["shape_id"]
                if sid not in adb_shapes:
                    continue
                tid = row["trip_id"]
                rid = row["route_id"]
                ttype = row.get("trip_type", "Other").strip() or "Other"
                code = TRIP_TYPE_MAP.get(ttype, "OTH")
                trip_type_counts[ttype] += 1

                if rid not in route_to_idx:
                    route_to_idx[rid] = len(routes_out)
                    rmeta = all_routes.get(rid, {"s": "", "n": rid, "d": ""})
                    routes_out.append([rid, rmeta["s"], rmeta["n"], rmeta["d"]])

                ep = shape_endpoints.get(sid)
                dir_hint = ""
                if ep:
                    first_lng, last_lng = ep[2], ep[5]
                    if last_lng - first_lng > 0.05:
                        dir_hint = "E"
                    elif first_lng - last_lng > 0.05:
                        dir_hint = "W"

                trips_raw[tid] = {
                    "r": route_to_idx[rid],
                    "t": code,
                    "tl": ttype,
                    "h": row.get("trip_headsign", "").strip(),
                    "d": dir_hint,
                    "n": row.get("trip_short_name", "").strip(),
                }

        # 6. Collect compact ordered canonical stop sequence + minute-of-day schedule per trip from stop_times.txt
        def parse_gtfs_mins(val):
            if not val:
                return None
            parts = val.strip().split(":")
            if len(parts) < 2:
                return None
            try:
                return (int(parts[0]) * 60 + int(parts[1])) % 1440
            except ValueError:
                return None

        trip_stops = collections.defaultdict(list)
        with z.open("stop_times.txt") as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8")):
                tid = row["trip_id"]
                if tid in trips_raw:
                    cidx = canonical_map.get(row["stop_id"])
                    if cidx is not None:
                        t_mins = parse_gtfs_mins(row.get("departure_time") or row.get("arrival_time"))
                        trip_stops[tid].append((int(row["stop_sequence"]), cidx, t_mins))

        trips_out = {}
        for tid, meta in trips_raw.items():
            seq_list = []
            time_list = []
            seen = set()
            for _, cidx, t_mins in sorted(trip_stops.get(tid, [])):
                if cidx not in seen:
                    seen.add(cidx)
                    seq_list.append(cidx)
                    time_list.append(t_mins)
            # Infer direction from stop sequence if shape endpoint diff was small
            if not meta["d"] and len(seq_list) >= 2:
                meta["d"] = "E" if seq_list[-1] > seq_list[0] else "W"
            # Compact tuple: [routeIdx, typeCode, headsign, dirHint, serviceNo, stopIndices, stopTimesMins]
            trips_out[tid] = [
                meta["r"],
                meta["t"],
                meta["h"],
                meta["d"],
                meta["n"],
                seq_list,
                time_list,
            ]

        payload = {
            "meta": {
                "feedVersion": feed_version,
                "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "source": "reclaimchennai/apsrtc (maps.reclaim.city/apsrtc)",
                "license": "ODbL 1.0",
                "corridorName": "Rajahmundry – Surampalem – Kakinada (ADB Road)",
                "corridorLengthKm": corridor_line[-1][2],
                "routeCount": len(routes_out),
                "tripCount": len(trips_out),
                "shapeCount": len(adb_shapes),
                "tripTypeCounts": dict(trip_type_counts),
            },
            "serviceTypes": {
                "PV": {"label": "Pallevelugu", "category": "local", "stopsAtGate": True},
                "UPV": {"label": "Ultra Pallevelugu", "category": "local", "stopsAtGate": True},
                "EXP": {"label": "Express", "category": "express", "stopsAtGate": "limited"},
                "UD": {"label": "Ultra Deluxe", "category": "nonstop", "stopsAtGate": False},
                "SL": {"label": "Super Luxury", "category": "nonstop", "stopsAtGate": False},
                "AC": {"label": "AC Service", "category": "nonstop", "stopsAtGate": False},
                "SLP": {"label": "Sleeper AC", "category": "nonstop", "stopsAtGate": False},
                "OTH": {"label": "Other", "category": "express", "stopsAtGate": "limited"},
            },
            "stops": stops_out,
            "landmarks": LANDMARKS,
            "corridorLine": corridor_line,
            "hiTechSpur": hi_tech_spur,
            "routes": routes_out,
            "trips": trips_out,
        }

        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as out:
            json.dump(payload, out, separators=(",", ":"))

        size_kb = os.path.getsize(output_path) / 1024
        print(
            f"Wrote {output_path}: {size_kb:.1f} KB "
            f"({len(routes_out)} routes, {len(trips_out)} trips, "
            f"{len(stops_out)} stops, {len(corridor_line)} polyline pts, "
            f"total {corridor_line[-1][2]:.1f} km)"
        )
        print("Trip types:", dict(trip_type_counts))


def main():
    parser = argparse.ArgumentParser(description="Build ADB Road corridor_index.json from APSRTC GTFS")
    parser.add_argument("--zip", dest="zip_path", help="Path to local apsrtc-gtfs.zip")
    parser.add_argument("--download", action="store_true", help="Download latest apsrtc-gtfs.zip from GitHub")
    parser.add_argument(
        "--out",
        default=os.path.join(os.path.dirname(__file__), "..", "backend", "data", "corridor_index.json"),
        help="Output JSON path (default: backend/data/corridor_index.json)",
    )
    args = parser.parse_args()

    zip_path = args.zip_path
    if not zip_path:
        if args.download:
            zip_path = "/tmp/apsrtc-gtfs.zip"
            download_gtfs(zip_path)
        else:
            print("Provide --zip <path> or --download", file=sys.stderr)
            sys.exit(1)

    build_index(zip_path, args.out)


if __name__ == "__main__":
    main()
