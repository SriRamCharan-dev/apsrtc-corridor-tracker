export const SETTINGS_STORAGE_KEY = "adb_bus_live_settings_v1";

export const DEFAULT_SETTINGS = {
  morningStopId: "13121", // Rjy Hi-Tech Bus Stand
  morningCustomLat: null,
  morningCustomLng: null,
  morningCustomName: "",
  morningWalkMins: 5,
  classTime: "09:00",

  eveningStopId: "surampalem-pragati", // Pragati Engg. College Gate (Surampalem)
  eveningCustomLat: null,
  eveningCustomLng: null,
  eveningCustomName: "",
  homeStopId: "",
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
  if (mins < 60) {
    const rem = seconds % 60;
    return rem > 0 ? `${mins}m ${rem}s ago` : `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}h ${remMins}m ago` : `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h ago` : `${days}d ago`;
}

export function formatEtaRange(bus, { compact = true } = {}) {
  if (!bus || bus.etaMins === null || bus.etaMins === undefined) {
    return compact ? "—" : "Already passed";
  }
  const low = typeof bus.etaLowMins === "number" ? bus.etaLowMins : bus.etaMins;
  const high = typeof bus.etaHighMins === "number" ? bus.etaHighMins : low;
  if (low === 0 && high <= 1) return compact ? "NOW" : "Now";
  if (high > low) {
    return compact ? `${low}–${high}m` : `${low}–${high} mins`;
  }
  return compact ? `${low}m` : `${low} min${low === 1 ? "" : "s"}`;
}

export function formatLeaveHeadline(bus, walkMins) {
  if (!bus) return { text: "No active buses yet", tone: "neutral" };
  const rangeStr = formatEtaRange(bus, { compact: true });
  if (bus.isStale) {
    if ((bus.ageSeconds ?? 0) > 1800) {
      return {
        text: bus.lastSeenTime ? `Last seen ${bus.lastSeenTime}` : `Last seen ${formatAge(bus.ageSeconds)}`,
        tone: "warn",
      };
    }
    return { text: `Last seen ~${rangeStr}`, tone: "warn" };
  }
  if (bus.boardingCheck?.stopsAtYou === "no") {
    return {
      text: bus.etaMins === 0 ? "Non-stop passing now" : `Non-stop in ${formatEtaRange(bus, { compact: false })}`,
      tone: "neutral",
    };
  }
  if (bus.approachState === "ARRIVING" || bus.etaMins === 0) {
    return { text: "Arriving now", tone: "live" };
  }
  if (bus.leaveInMins > 0) {
    return {
      text: `Leave in ${bus.leaveInMins} min${bus.leaveInMins === 1 ? "" : "s"}`,
      tone: bus.leaveInMins <= 2 ? "live" : "primary",
    };
  }
  if (bus.leaveInMins >= -1) {
    return { text: "Leave now", tone: "live" };
  }
  return { text: `Tight (${rangeStr} ETA · ${walkMins}m walk)`, tone: "warn" };
}

export function getGateBadgeInfo(bus) {
  const check = bus?.boardingCheck;
  if (check?.boardingLabel === "Via Morampudi") return { label: "Via Morampudi", cls: "badge-nonstop" };
  if (check?.stopsAtYou === "yes") return { label: "Stops here", cls: "badge-gate" };
  if (check?.stopsAtYou === "maybe") return { label: "May stop", cls: "badge-express" };
  if (check?.stopsAtYou === "no") return { label: "Likely skips", cls: "badge-nonstop" };
  if (check?.stopsAtYou === "unknown") return { label: "Check board", cls: "badge-nonstop" };
  if (!bus?.tripMatched) return { label: "Check board", cls: "badge-nonstop" };
  if (bus.stopsAtGate === true) return { label: "Stops here", cls: "badge-gate" };
  if (bus.stopsAtGate === "limited") return { label: "May stop", cls: "badge-express" };
  return { label: "Likely skips", cls: "badge-nonstop" };
}

export function formatPositionLine(bus, { includeNext = false } = {}) {
  const ctx = bus?.positionContext;
  const atTime = bus?.lastSeenTime ? ` · ${bus.lastSeenTime}` : "";
  if (ctx?.summary) {
    return `${includeNext ? ctx.summary : ctx.shortSummary}${atTime}`;
  }
  if (bus?.nearestStop?.name) {
    return `Near ${bus.nearestStop.name}${atTime}`;
  }
  return bus?.lastSeenTime ? `Last GPS ${bus.lastSeenTime}` : "On ADB Road";
}

export function formatDelayBadge(delayMins) {
  if (typeof delayMins !== "number" || !Number.isFinite(delayMins)) return null;
  if (delayMins >= 3) return { label: `~${delayMins}m late`, cls: "badge-delay-warn" };
  if (delayMins <= -3) return { label: `${Math.abs(delayMins)}m early`, cls: "badge-live" };
  return { label: "On time", cls: "badge-live" };
}

export function getFreshnessBadgeInfo(bus) {
  if (bus?.isSearching) {
    return { tier: "stale", label: `Looking for GPS · ${formatAge(bus.ageSeconds)}`, cls: "badge-stale" };
  }
  const age = formatAge(bus?.ageSeconds);
  const f = bus?.freshness || (bus?.isStale ? "stale" : "live");
  if (f === "stale") {
    return { tier: "stale", label: `Old GPS · ${age}`, cls: "badge-stale" };
  }
  if (f === "delayed") {
    return { tier: "delayed", label: `~${age}`, cls: "badge-delayed" };
  }
  return { tier: "live", label: `Live · ${age}`, cls: "badge-live" };
}

export function getOccupancyBars(occ) {
  const level = occ?.level ?? -1;
  if (level < 0) return { filled: 0, tone: "low", label: "Occupancy N/A" };
  if (level <= 1) return { filled: 1, tone: "low", label: occ.label };
  if (level === 2) return { filled: 2, tone: "med", label: occ.label };
  if (level === 3) return { filled: 3, tone: "high", label: occ.label };
  return { filled: 4, tone: "high", label: occ.label };
}
