import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Compass, Crosshair, Maximize2, Minimize2, MapPin } from "lucide-react";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const CORRIDOR_BOUNDS = [
  [81.765, 16.955],
  [82.255, 17.115],
];

function buildInlineMapStyle() {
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
      "adb-corridor": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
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
      {
        id: "adb-corridor-casing",
        type: "line",
        source: "adb-corridor",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 8,
          "line-opacity": 0.96,
        },
      },
      {
        id: "adb-corridor-line",
        type: "line",
        source: "adb-corridor",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#0B63CE",
          "line-width": 4.5,
          "line-opacity": 0.95,
        },
      },
    ],
  };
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

function createBusArrowSvg(deg) {
  const rotation = typeof deg === "number" && Number.isFinite(deg) ? deg : 0;
  return `<svg viewBox="0 0 24 24" width="18" height="18" style="transform:rotate(${rotation}deg);display:block;" fill="currentColor" aria-hidden="true"><path d="M12 2L19 20L12 16L5 20L12 2Z"/></svg>`;
}

export default function CorridorMap({
  meta,
  data,
  buses,
  selectedBusId,
  onSelectBus,
  pickMode,
  onPickLocation,
  onCancelPick,
  mapExpanded,
  onToggleExpand,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const busMarkersRef = useRef(new Map());
  const stopMarkersRef = useRef([]);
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

  // Initialize MapLibre GL JS once with inline style (no external style.json bottleneck)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: buildInlineMapStyle(),
      bounds: CORRIDOR_BOUNDS,
      fitBoundsOptions: { padding: 44 },
      attributionControl: { compact: true },
      preserveDrawingBuffer: true,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      maxZoom: 16,
      minZoom: 8,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    map.on("load", () => {
      if (metaRef.current?.corridorLine?.length) {
        map.getSource("adb-corridor")?.setData(buildCorridorGeoJson(metaRef.current));
      }
    });

    map.on("error", (ev) => {
      if (ev?.error?.message) {
        console.warn("[maplibre]", ev.error.message);
      }
    });

    map.on("click", (e) => {
      if (pickModeRef.current && onPickRef.current) {
        onPickRef.current({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });

    mapRef.current = map;
    return () => {
      busMarkersRef.current.forEach((m) => m.remove());
      busMarkersRef.current.clear();
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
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

  // Render static ADB Road corridor polyline + Hi-Tech spur + stops once meta arrives
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !meta?.corridorLine?.length) return;

    const drawCorridor = () => {
      const geojson = buildCorridorGeoJson(meta);
      const src = map.getSource("adb-corridor");
      if (src) {
        src.setData(geojson);
      }

      // Draw static corridor landmark stops
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      for (const s of meta.stops || []) {
        if (!KEY_LABEL_STOPS.has(s.id)) continue;
        if (s.id === data?.boardingStop?.id || s.id === data?.destinationStop?.id) continue;
        const el = document.createElement("div");
        el.className = "stop-marker";
        el.innerHTML = `<div class="stop-marker-dot"></div><div class="stop-marker-label">${escapeHtml(s.shortName)}</div>`;
        const marker = new maplibregl.Marker({ element: el, anchor: "top" })
          .setLngLat([s.lng, s.lat])
          .addTo(map);
        stopMarkersRef.current.push(marker);
      }

      if (!hasFittedRef.current) {
        hasFittedRef.current = true;
        map.fitBounds(CORRIDOR_BOUNDS, { padding: 44, duration: 0 });
      }
    };

    if (map.isStyleLoaded() && map.getSource("adb-corridor")) {
      drawCorridor();
    } else {
      map.once("load", drawCorridor);
    }
  }, [meta, data?.boardingStop?.id, data?.destinationStop?.id]);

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

  // Sync live bus markers without tearing down unchanged ones
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set();

    for (const bus of buses) {
      seen.add(bus.id);
      const isSelected = bus.id === selectedBusId;
      const clsParts = ["bus-marker"];
      if (bus.isStale) clsParts.push("stale");
      else if (bus.serviceCategory === "express") clsParts.push("express");
      else if (bus.serviceCategory === "nonstop") clsParts.push("nonstop");
      if (isSelected) clsParts.push("selected");

      const etaTag =
        typeof bus.etaMins === "number"
          ? bus.etaMins === 0
            ? "NOW"
            : `${bus.etaMins}m`
          : "";

      const html = `${etaTag ? `<span class="bus-marker-eta">${etaTag}</span>` : ""}${createBusArrowSvg(
        bus.bearing
      )}`;

      const existing = busMarkersRef.current.get(bus.id);
      if (existing) {
        existing.setLngLat([bus.lng, bus.lat]);
        const btn = existing.getElement();
        btn.className = clsParts.join(" ");
        btn.innerHTML = html;
        btn.style.zIndex = isSelected ? "25" : bus.isStale ? "5" : "12";
        btn.title = `${bus.serviceLabel} · ${bus.plate}`;
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = clsParts.join(" ");
        btn.innerHTML = html;
        btn.style.zIndex = isSelected ? "25" : bus.isStale ? "5" : "12";
        btn.setAttribute("aria-label", `${bus.serviceLabel} ${bus.plate}`);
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
  }, [buses, selectedBusId, onSelectBus]);

  // Gently pan to selected bus
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedBusId) return;
    const hit = buses.find((b) => b.id === selectedBusId);
    if (!hit) return;
    map.easeTo({ center: [hit.lng, hit.lat], zoom: Math.max(map.getZoom(), 11.8), duration: 480 });
  }, [selectedBusId, buses]);

  const handleFitCorridor = () => {
    mapRef.current?.fitBounds(CORRIDOR_BOUNDS, { padding: 38, duration: 500 });
  };

  const handleFocusBoarding = () => {
    if (!data?.boardingStop || !mapRef.current) return;
    mapRef.current.flyTo({
      center: [data.boardingStop.lng, data.boardingStop.lat],
      zoom: 12.6,
      duration: 550,
    });
  };

  return (
    <section className={`map-pane ${mapExpanded ? "expanded" : ""}`} aria-label="Live ADB Road bus map">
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
          <i className="legend-swatch boarding" /> Boarding
        </span>
        <span className="legend-item">
          <i className="legend-swatch gate" /> Pallevelugu
        </span>
        <span className="legend-item">
          <i className="legend-swatch express" /> Express
        </span>
        <span className="legend-item">
          <i className="legend-swatch nonstop" /> Non-Stop
        </span>
        <span className="legend-item">
          <i className="legend-swatch stale" /> Stale (&gt;2m)
        </span>
      </div>
    </section>
  );
}
