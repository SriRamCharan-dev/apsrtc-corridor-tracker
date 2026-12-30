import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Compass, Crosshair, Maximize2, Minimize2, MapPin } from "lucide-react";
import { formatEtaRange } from "../lib/defaults";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const CORRIDOR_BOUNDS = [
  [81.765, 16.955],
  [82.255, 17.115],
];

const OPENFREEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

function buildFallbackRasterStyle() {
  return {
    version: 8,
    sources: {
      "osm-tiles": {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
      },
    },
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": "#e9eef5" },
      },
      {
        id: "osm-raster-layer",
        type: "raster",
        source: "osm-tiles",
        minzoom: 0,
        maxzoom: 19,
        paint: {
          "raster-saturation": -0.32,
          "raster-brightness-min": 0.06,
          "raster-contrast": -0.04,
        },
      },
    ],
  };
}

/** Add the ADB Road GeoJSON source & blue line casing beneath vector text labels. */
function ensureCorridorLayers(map) {
  if (!map.getStyle()?.layers) return null;
  if (!map.getSource("adb-corridor")) {
    map.addSource("adb-corridor", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  const beforeSymbolId = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  if (!map.getLayer("adb-corridor-casing")) {
    map.addLayer(
      {
        id: "adb-corridor-casing",
        type: "line",
        source: "adb-corridor",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 6.5, 13, 9, 16, 11],
          "line-opacity": 0.96,
        },
      },
      beforeSymbolId
    );
  }
  if (!map.getLayer("adb-corridor-line")) {
    map.addLayer(
      {
        id: "adb-corridor-line",
        type: "line",
        source: "adb-corridor",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#0B63CE",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3.8, 13, 5.2, 16, 6.5],
          "line-opacity": 0.95,
        },
      },
      beforeSymbolId
    );
  }
  return map.getSource("adb-corridor");
}

function buildCorridorGeoJson(meta) {
  if (!meta?.corridorLine?.length) {
    return { type: "FeatureCollection", features: [] };
  }
  const mainCoords = meta.corridorLine.map(([lat, lng]) => [lng, lat]);
  const spurCoords = (meta.hiTechSpur || []).map(([lat, lng]) => [lng, lat]);
  const features = [
    {
      type: "Feature",
      properties: { kind: "main" },
      geometry: { type: "LineString", coordinates: mainCoords },
    },
  ];
  if (spurCoords.length >= 2) {
    features.push({
      type: "Feature",
      properties: { kind: "spur" },
      geometry: { type: "LineString", coordinates: spurCoords },
    });
  }
  return { type: "FeatureCollection", features };
}

const KEY_LABEL_STOPS = new Set([
  "13121",
  "12461",
  "1593674172865",
  "12491",
  "12801",
  "surampalem-pragati",
  "11641",
  "13411",
  "6161",
]);

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const BUS_PALETTES = {
  gate: {
    body: "#0B63CE",
    side: "#07428B",
    roofTop: "#3B8EF3",
    roofMid: "#1B73DC",
    stripe: "#EAF3FF",
    glow: "rgba(255, 244, 179, 0.55)",
  },
  express: {
    body: "#0F766E",
    side: "#084C47",
    roofTop: "#2DD4BF",
    roofMid: "#149B8F",
    stripe: "#E6FFFA",
    glow: "rgba(255, 244, 179, 0.55)",
  },
  nonstop: {
    body: "#475569",
    side: "#293548",
    roofTop: "#94A3B8",
    roofMid: "#64748B",
    stripe: "#F1F5F9",
    glow: "rgba(255, 244, 179, 0.45)",
  },
  stale: {
    body: "#D97706",
    side: "#92400E",
    roofTop: "#FBBF24",
    roofMid: "#F59E0B",
    stripe: "#FFFBEB",
    glow: "rgba(253, 230, 138, 0.35)",
  },
  searching: {
    body: "#64748B",
    side: "#334155",
    roofTop: "#CBD5E1",
    roofMid: "#94A3B8",
    stripe: "#F8FAFC",
    glow: "rgba(226, 232, 240, 0.2)",
  },
};

function create3DBusSvg(bus) {
  const paletteKey = bus.isSearching
    ? "searching"
    : bus.isStale
      ? "stale"
      : bus.boardingCheck?.stopsAtYou === "no" || bus.serviceCategory === "nonstop" || !bus.tripMatched
        ? "nonstop"
        : bus.boardingCheck?.stopsAtYou === "maybe" || bus.serviceCategory === "express"
          ? "express"
          : "gate";
  const p = BUS_PALETTES[paletteKey];
  const uid = escapeHtml(String(bus.id || "b").replace(/[^a-zA-Z0-9_-]/g, ""));
  const rotation =
    typeof bus.bearing === "number" && Number.isFinite(bus.bearing)
      ? bus.bearing
      : bus.direction === "westbound"
        ? 270
        : 90;

  return `<svg class="bus-3d-svg" viewBox="0 0 40 64" width="30" height="48" style="transform:rotate(${rotation}deg);" aria-hidden="true">
    <defs>
      <linearGradient id="body-${uid}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${p.side}"/>
        <stop offset="18%" stop-color="${p.body}"/>
        <stop offset="50%" stop-color="${p.roofTop}"/>
        <stop offset="82%" stop-color="${p.body}"/>
        <stop offset="100%" stop-color="${p.side}"/>
      </linearGradient>
      <linearGradient id="roof-${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${p.roofTop}"/>
        <stop offset="55%" stop-color="${p.roofMid}"/>
        <stop offset="100%" stop-color="${p.body}"/>
      </linearGradient>
      <linearGradient id="glass-${uid}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0F172A"/>
        <stop offset="48%" stop-color="#1E3A5F"/>
        <stop offset="68%" stop-color="#38BDF8" stop-opacity="0.78"/>
        <stop offset="100%" stop-color="#0F172A"/>
      </linearGradient>
    </defs>
    <!-- Soft ground shadow offset for 3D elevation -->
    <rect x="9.5" y="10" width="24" height="49" rx="7.5" fill="rgba(15,23,42,0.28)"/>
    <!-- Headlight cones -->
    <path d="M11 8 L6 1 L17 1 L15 8 Z" fill="${p.glow}"/>
    <path d="M25 8 L23 1 L34 1 L29 8 Z" fill="${p.glow}"/>
    <!-- Side wing mirrors -->
    <rect x="3.5" y="13.5" width="4.2" height="2.4" rx="1.2" fill="#1E293B"/>
    <rect x="32.3" y="13.5" width="4.2" height="2.4" rx="1.2" fill="#1E293B"/>
    <!-- Wheel arches peeking slightly from chassis -->
    <rect x="5.8" y="16" width="2.2" height="7" rx="1" fill="#0F172A"/>
    <rect x="32" y="16" width="2.2" height="7" rx="1" fill="#0F172A"/>
    <rect x="5.8" y="42" width="2.2" height="8" rx="1" fill="#0F172A"/>
    <rect x="32" y="42" width="2.2" height="8" rx="1" fill="#0F172A"/>
    <!-- Outer 3D bus chassis & side walls -->
    <rect x="7" y="7" width="26" height="50" rx="7" fill="url(#body-${uid})" stroke="rgba(255,255,255,0.92)" stroke-width="1.3"/>
    <!-- Front bumper bevel -->
    <rect x="10" y="6.8" width="20" height="2.6" rx="1.3" fill="${p.stripe}" opacity="0.92"/>
    <!-- Headlights -->
    <rect x="9.5" y="7.4" width="4.5" height="2.2" rx="1" fill="#FEF08A"/>
    <rect x="26" y="7.4" width="4.5" height="2.2" rx="1" fill="#FEF08A"/>
    <!-- Panoramic curved front windshield -->
    <path d="M9.6 11.4 Q20 8.6 30.4 11.4 L29.2 18.6 Q20 16.9 10.8 18.6 Z" fill="url(#glass-${uid})"/>
    <!-- Windshield glare streak -->
    <path d="M12.2 12.2 L16.2 11.4 L14.4 17.5 L11.4 17.8 Z" fill="rgba(255,255,255,0.34)"/>
    <!-- Elevated 3D roof shell -->
    <rect x="10.2" y="18.6" width="19.6" height="31.2" rx="4.2" fill="url(#roof-${uid})" stroke="rgba(255,255,255,0.45)" stroke-width="0.9"/>
    <!-- Center APSRTC roof accent stripe -->
    <rect x="18.4" y="19.6" width="3.2" height="29.2" rx="1.4" fill="${p.stripe}" opacity="0.48"/>
    <!-- Roof AC pods with subtle 3D shadow -->
    <rect x="13.4" y="22.8" width="13.2" height="7.4" rx="2" fill="rgba(15,23,42,0.16)"/>
    <rect x="13.4" y="22" width="13.2" height="6.8" rx="1.8" fill="#F8FAFC" stroke="rgba(15,23,42,0.14)" stroke-width="0.7"/>
    <line x1="15.8" y1="24.2" x2="24.2" y2="24.2" stroke="#CBD5E1" stroke-width="1"/>
    <line x1="15.8" y1="26.5" x2="24.2" y2="26.5" stroke="#CBD5E1" stroke-width="1"/>
    <!-- Rear escape hatch -->
    <rect x="15.2" y="34.2" width="9.6" height="5.2" rx="1.5" fill="rgba(255,255,255,0.28)" stroke="rgba(15,23,42,0.18)" stroke-width="0.7"/>
    <rect x="16.4" y="42.2" width="7.2" height="4.4" rx="1.3" fill="rgba(15,23,42,0.12)"/>
    <!-- Rear sloped glass -->
    <path d="M10.8 50.6 Q20 51.8 29.2 50.6 L30.1 54.4 Q20 55.6 9.9 54.4 Z" fill="#0F172A" opacity="0.82"/>
    <!-- Red rear taillights -->
    <rect x="10" y="54.8" width="4.4" height="2" rx="0.9" fill="#EF4444"/>
    <rect x="25.6" y="54.8" width="4.4" height="2" rx="0.9" fill="#EF4444"/>
  </svg>`;
}

export default function CorridorMap({
  meta,
  data,
  buses,
  searchingBuses = [],
  selectedBusId,
  onSelectBus,
  pickMode,
  onPickLocation,
  onCancelPick,
  mapExpanded,
  onToggleExpand,
}) {
  const paneRef = useRef(null);
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const busMarkersRef = useRef(new Map());
  const stopMarkersRef = useRef([]);
  const landmarkMarkersRef = useRef([]);
  const pinMarkersRef = useRef({ boarding: null, dest: null });
  const hasFittedRef = useRef(false);
  const pickModeRef = useRef(pickMode);
  const onPickRef = useRef(onPickLocation);
  const metaRef = useRef(meta);

  useEffect(() => {
    metaRef.current = meta;
  }, [meta]);

  useEffect(() => {
    pickModeRef.current = pickMode;
    onPickRef.current = onPickLocation;
    if (mapRef.current) {
      mapRef.current.getCanvas().style.cursor = pickMode ? "crosshair" : "";
    }
  }, [pickMode, onPickLocation]);

  // Initialize MapLibre GL JS once with crisp OpenFreeMap Liberty vector tiles (OSM fallback on style failure)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    let usedFallback = false;
    const fitPad = window.innerWidth < 640 ? 26 : 44;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: OPENFREEMAP_STYLE_URL,
      bounds: CORRIDOR_BOUNDS,
      fitBoundsOptions: { padding: fitPad },
      attributionControl: { compact: true },
      preserveDrawingBuffer: true,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      maxZoom: 18,
      minZoom: 8,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    const syncZoomClass = () => {
      if (paneRef.current) {
        paneRef.current.classList.toggle("zoom-city-labels", map.getZoom() >= 12.2);
      }
    };

    const syncCorridorOnStyle = () => {
      const src = ensureCorridorLayers(map);
      if (src && metaRef.current?.corridorLine?.length) {
        src.setData(buildCorridorGeoJson(metaRef.current));
      }
      syncZoomClass();
    };

    map.on("style.load", syncCorridorOnStyle);
    map.on("load", syncCorridorOnStyle);
    map.on("zoom", syncZoomClass);

    map.on("error", (ev) => {
      const msg = ev?.error?.message || "";
      if (msg) console.warn("[maplibre]", msg);
      // If OpenFreeMap style.json cannot load at all, fall back once to OSM raster tiles
      if (!usedFallback && !map.getStyle()?.layers?.length) {
        usedFallback = true;
        map.setStyle(buildFallbackRasterStyle());
      }
    });

    map.on("click", (e) => {
      if (pickModeRef.current && onPickRef.current) {
        onPickRef.current({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(containerRef.current);

    mapRef.current = map;
    return () => {
      ro.disconnect();
      busMarkersRef.current.forEach((m) => m.remove());
      busMarkersRef.current.clear();
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      landmarkMarkersRef.current.forEach((m) => m.remove());
      landmarkMarkersRef.current = [];
      pinMarkersRef.current.boarding?.remove();
      pinMarkersRef.current.dest?.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Resize map smoothly when mobile map pane expands/collapses
  useEffect(() => {
    const t = setTimeout(() => {
      mapRef.current?.resize();
    }, 240);
    return () => clearTimeout(t);
  }, [mapExpanded]);

  // Render static ADB Road corridor polyline + Hi-Tech spur + stops + zoom-gated micro-landmarks
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !meta?.corridorLine?.length) return;

    const drawCorridor = () => {
      const src = ensureCorridorLayers(map);
      if (src) {
        src.setData(buildCorridorGeoJson(meta));
      }

      // Draw static corridor landmark stops
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      const labeledCoords = [];
      for (const s of meta.stops || []) {
        if (!KEY_LABEL_STOPS.has(s.id)) continue;
        if (s.id === data?.boardingStop?.id || s.id === data?.destinationStop?.id) {
          labeledCoords.push([s.lat, s.lng]);
          continue;
        }
        labeledCoords.push([s.lat, s.lng]);
        const el = document.createElement("div");
        el.className = "stop-marker";
        el.innerHTML = `<div class="stop-marker-dot"></div><div class="stop-marker-label">${escapeHtml(s.shortName)}</div>`;
        const marker = new maplibregl.Marker({ element: el, anchor: "top" })
          .setLngLat([s.lng, s.lat])
          .addTo(map);
        stopMarkersRef.current.push(marker);
      }
      if (data?.boardingStop) labeledCoords.push([data.boardingStop.lat, data.boardingStop.lng]);
      if (data?.destinationStop) labeledCoords.push([data.destinationStop.lat, data.destinationStop.lng]);

      // Draw city & corridor micro-landmarks revealed when zoomed in (zoom >= 12.2)
      landmarkMarkersRef.current.forEach((m) => m.remove());
      landmarkMarkersRef.current = [];
      const MICRO_PLACEMENT = {
        "lm-kambala": { anchor: "right", offset: [-4, -4] },
        "lm-devi-chowk": { anchor: "left", offset: [6, 8] },
        "lm-yjunction": { anchor: "left", offset: [8, 2] },
      };
      for (const lm of meta.landmarks || []) {
        if (lm.id === "lm-rjy-mp") continue;
        const overlapsPrimary = labeledCoords.some(
          ([lat, lng]) => Math.abs(lat - lm.lat) < 0.0009 && Math.abs(lng - lm.lng) < 0.0009
        );
        if (overlapsPrimary) continue;
        const el = document.createElement("div");
        el.className = "landmark-micro";
        el.innerHTML = `<span class="landmark-micro-dot"></span><span class="landmark-micro-label">${escapeHtml(lm.shortName)}</span>`;
        const placement = MICRO_PLACEMENT[lm.id] || { anchor: "center", offset: [0, 0] };
        const marker = new maplibregl.Marker({
          element: el,
          anchor: placement.anchor,
          offset: placement.offset,
        })
          .setLngLat([lm.lng, lm.lat])
          .addTo(map);
        landmarkMarkersRef.current.push(marker);
      }

      if (!hasFittedRef.current) {
        hasFittedRef.current = true;
        map.fitBounds(CORRIDOR_BOUNDS, { padding: window.innerWidth < 640 ? 26 : 44, duration: 0 });
      }
      if (paneRef.current) {
        paneRef.current.classList.toggle("zoom-city-labels", map.getZoom() >= 12.2);
      }
    };

    if (map.getStyle()?.layers?.length) {
      drawCorridor();
    } else {
      map.once("style.load", drawCorridor);
    }
  }, [meta, data?.boardingStop, data?.destinationStop]);

  // Render Boarding & Destination pins cleanly anchored above the road
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !data?.boardingStop) return;

    pinMarkersRef.current.boarding?.remove();
    pinMarkersRef.current.dest?.remove();

    const bEl = document.createElement("div");
    bEl.className = "boarding-marker above";
    bEl.innerHTML = `<div class="boarding-tag green">Board: ${escapeHtml(data.boardingStop.shortName)}</div><div class="boarding-pin" title="Boarding stop"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg></div>`;
    pinMarkersRef.current.boarding = new maplibregl.Marker({
      element: bEl,
      anchor: "bottom",
      offset: [0, 12],
    })
      .setLngLat([data.boardingStop.lng, data.boardingStop.lat])
      .addTo(map);

    if (data.destinationStop && data.destinationStop.id !== data.boardingStop.id) {
      const dEl = document.createElement("div");
      dEl.className = "boarding-marker above";
      dEl.innerHTML = `<div class="boarding-tag">${escapeHtml(data.destinationStop.shortName)}</div><div class="boarding-pin dest" title="Destination"></div>`;
      pinMarkersRef.current.dest = new maplibregl.Marker({
        element: dEl,
        anchor: "bottom",
        offset: [0, 10],
      })
        .setLngLat([data.destinationStop.lng, data.destinationStop.lat])
        .addTo(map);
    }
  }, [data?.boardingStop, data?.destinationStop]);

  // Sync live + last-known ghost bus markers without tearing down unchanged ones
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set();
    const combinedBuses = [
      ...buses,
      ...searchingBuses.filter((sb) => !buses.some((b) => b.id === sb.id)),
    ];

    for (const bus of combinedBuses) {
      seen.add(bus.id);
      const isSelected = bus.id === selectedBusId;
      const clsParts = ["bus-marker"];
      if (bus.isSearching) clsParts.push("searching");
      else if (bus.isStale) clsParts.push("stale");
      else if (bus.serviceCategory === "express") clsParts.push("express");
      else if (bus.serviceCategory === "nonstop") clsParts.push("nonstop");
      if (isSelected) clsParts.push("selected");

      const etaTag = bus.isSearching
        ? "GPS?"
        : typeof bus.etaMins === "number"
          ? formatEtaRange(bus, { compact: true })
          : "";

      const html = `${etaTag ? `<span class="bus-marker-eta">${etaTag}</span>` : ""}${create3DBusSvg(
        bus
      )}`;
      const titleText = bus.isSearching
        ? `${bus.plate} · Last seen ${bus.positionContext?.shortSummary || ""}${
            bus.lastSeenTime ? ` · ${bus.lastSeenTime}` : ""
          }`
        : `${bus.serviceLabel} · ${bus.plate}`;

      const existing = busMarkersRef.current.get(bus.id);
      if (existing) {
        existing.setLngLat([bus.lng, bus.lat]);
        const btn = existing.getElement();
        // Never overwrite btn.className — MapLibre relies on `maplibregl-marker`
        // and `maplibregl-marker-anchor-center` to keep markers locked to [lng, lat].
        btn.classList.add("bus-marker");
        btn.classList.toggle("searching", Boolean(bus.isSearching));
        btn.classList.toggle("stale", !bus.isSearching && Boolean(bus.isStale));
        btn.classList.toggle(
          "express",
          !bus.isSearching && !bus.isStale && bus.serviceCategory === "express"
        );
        btn.classList.toggle(
          "nonstop",
          !bus.isSearching && !bus.isStale && bus.serviceCategory === "nonstop"
        );
        btn.classList.toggle("selected", isSelected);
        if (btn.dataset.html !== html) {
          btn.innerHTML = html;
          btn.dataset.html = html;
        }
        btn.style.zIndex = isSelected ? "25" : bus.isSearching ? "3" : bus.isStale ? "5" : "12";
        btn.title = titleText;
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = clsParts.join(" ");
        btn.innerHTML = html;
        btn.dataset.html = html;
        btn.style.zIndex = isSelected ? "25" : bus.isSearching ? "3" : bus.isStale ? "5" : "12";
        btn.title = titleText;
        btn.setAttribute("aria-label", titleText);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onSelectBus(bus);
        });
        const marker = new maplibregl.Marker({ element: btn, anchor: "center" })
          .setLngLat([bus.lng, bus.lat])
          .addTo(map);
        busMarkersRef.current.set(bus.id, marker);
      }
    }

    for (const [id, marker] of busMarkersRef.current.entries()) {
      if (!seen.has(id)) {
        marker.remove();
        busMarkersRef.current.delete(id);
      }
    }
  }, [buses, searchingBuses, selectedBusId, onSelectBus]);

  // Gently pan to selected bus (live or searching last-known pin)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedBusId) return;
    const hit =
      buses.find((b) => b.id === selectedBusId) ||
      searchingBuses.find((b) => b.id === selectedBusId);
    if (!hit) return;
    map.easeTo({ center: [hit.lng, hit.lat], zoom: Math.max(map.getZoom(), 12.6), duration: 480 });
  }, [selectedBusId, buses, searchingBuses]);

  const handleFitCorridor = () => {
    mapRef.current?.fitBounds(CORRIDOR_BOUNDS, {
      padding: window.innerWidth < 640 ? 26 : 38,
      duration: 500,
    });
  };

  const handleFocusBoarding = () => {
    if (!data?.boardingStop || !mapRef.current) return;
    if (data.boardingStop.id === "13121") {
      mapRef.current.flyTo({
        center: [81.783, 17.006],
        zoom: 13.4,
        duration: 550,
      });
      return;
    }
    mapRef.current.flyTo({
      center: [data.boardingStop.lng, data.boardingStop.lat],
      zoom: 12.6,
      duration: 550,
    });
  };

  return (
    <section
      ref={paneRef}
      className={`map-pane ${mapExpanded ? "expanded" : ""}`}
      aria-label="Live ADB Road bus map"
    >
      <div ref={containerRef} className="map-canvas" />

      {pickMode ? (
        <div className="map-pick-banner">
          <MapPin size={15} />
          <span>Tap anywhere on ADB Road to set your {pickMode} stop</span>
          <button type="button" onClick={onCancelPick}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="map-toolbar">
          <div className="map-chip-row">
            <button
              id="map-fit-btn"
              type="button"
              className="map-pill-btn"
              onClick={handleFitCorridor}
            >
              <Compass size={13} />
              <span>Full Corridor</span>
            </button>
            <button
              id="map-boarding-btn"
              type="button"
              className="map-pill-btn"
              onClick={handleFocusBoarding}
            >
              <Crosshair size={13} />
              <span>My Stop</span>
            </button>
            <button
              id="map-expand-btn"
              type="button"
              className="map-pill-btn mobile-map-toggle"
              onClick={onToggleExpand}
            >
              {mapExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              <span>{mapExpanded ? "Show List" : "Larger Map"}</span>
            </button>
          </div>
        </div>
      )}

      <div className="map-legend" aria-label="Map marker legend">
        <span className="legend-item">
          <i className="legend-swatch boarding" /> Your stop
        </span>
        <span className="legend-item">
          <i className="legend-swatch gate" /> Stops here
        </span>
        <span className="legend-item">
          <i className="legend-swatch express" /> May stop
        </span>
        <span className="legend-item">
          <i className="legend-swatch nonstop" /> Non-stop / Check
        </span>
        <span className="legend-item">
          <i className="legend-swatch stale" /> Old / Last seen
        </span>
      </div>
    </section>
  );
}
