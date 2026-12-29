export const SETTINGS_STORAGE_KEY = "adb_bus_live_settings_v1";

export const DEFAULT_SETTINGS = {
  morningStopId: "13121", // Rjy Hi-Tech Bus Stand
  morningCustomLat: null,
  morningCustomLng: null,
  morningCustomName: "",
  morningWalkMins: 5,

  eveningStopId: "surampalem-pragati", // Pragati Engg. College Gate (Surampalem)
  eveningCustomLat: null,
  eveningCustomLng: null,
  eveningCustomName: "",
  eveningWalkMins: 3,

  showNonStop: true,
  showStale: true,
  autoSwitchMode: true,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

/** Smart default mode based on IST time (morning before 12:00, evening after). */
export function getIstDefaultMode() {
  const istHour = Number(
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hour12: false,
    }).format(new Date())
  );
  return istHour < 12 ? "morning" : "evening";
}

export function formatAge(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "—";
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s ago` : `${mins}m ago`;
}

export function formatLeaveHeadline(bus, walkMins) {
  if (!bus) return { text: "No live bus yet", tone: "neutral" };
  if (bus.isStale) return { text: `Stale GPS · ~${bus.etaMins}m`, tone: "warn" };
  if (bus.approachState === "ARRIVING" || bus.etaMins === 0) {
    return { text: "Arriving now", tone: "live" };
  }
  if (bus.leaveInMins > 0) {
    return { text: `Leave in ${bus.leaveInMins} min${bus.leaveInMins === 1 ? "" : "s"}`, tone: bus.leaveInMins <= 2 ? "live" : "primary" };
  }
  if (bus.leaveInMins >= -1) {
    return { text: "Leave now", tone: "live" };
  }
  return { text: `Tight (${bus.etaMins}m ETA · ${walkMins}m walk)`, tone: "warn" };
}

export function getGateBadgeInfo(bus) {
  if (!bus?.tripMatched) return { label: "GPS Unassigned", cls: "badge-nonstop" };
  if (bus.stopsAtGate === true) return { label: "Stops at Gate", cls: "badge-gate" };
  if (bus.stopsAtGate === "limited") return { label: "Express", cls: "badge-express" };
  return { label: "Non-Stop", cls: "badge-nonstop" };
}

export function getOccupancyBars(occ) {
  const level = occ?.level ?? -1;
  if (level < 0) return { filled: 0, tone: "low", label: "Occupancy N/A" };
  if (level <= 1) return { filled: 1, tone: "low", label: occ.label };
  if (level === 2) return { filled: 2, tone: "med", label: occ.label };
  if (level === 3) return { filled: 3, tone: "high", label: occ.label };
  return { filled: 4, tone: "high", label: occ.label };
}
