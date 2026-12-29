const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

export async function fetchCorridorMeta(signal) {
  const res = await fetch(apiUrl("/api/meta"), { signal });
  if (!res.ok) throw new Error(`Metadata request failed (HTTP ${res.status})`);
  return res.json();
}

export async function fetchCorridorLive({ mode, settings, signal }) {
  const params = new URLSearchParams({ mode });
  const isMorning = mode === "morning";
  if (!isMorning) params.set("homeStopId", settings.homeStopId || settings.morningStopId);
  const stopId = isMorning ? settings.morningStopId : settings.eveningStopId;
  const customLat = isMorning ? settings.morningCustomLat : settings.eveningCustomLat;
  const customLng = isMorning ? settings.morningCustomLng : settings.eveningCustomLng;
  const customName = isMorning ? settings.morningCustomName : settings.eveningCustomName;
  const walkMins = isMorning ? settings.morningWalkMins : settings.eveningWalkMins;

  if (stopId === "custom" && customLat !== null && customLng !== null) {
    params.set("lat", String(customLat));
    params.set("lng", String(customLng));
    if (customName) params.set("stopName", customName);
  } else if (stopId) {
    params.set("stopId", stopId);
  }

  params.set("walkMins", String(walkMins));
  params.set("includeNonStop", String(Boolean(settings.showNonStop)));
  params.set("includeStale", String(Boolean(settings.showStale)));

  const res = await fetch(apiUrl(`/api/corridor?${params.toString()}`), {
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Live corridor request failed (HTTP ${res.status})`);
  return res.json();
}
