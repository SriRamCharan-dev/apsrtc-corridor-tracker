import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./components/Header";
import CorridorMap from "./components/CorridorMap";
import BusCardList from "./components/BusCardList";
import BusDetailDrawer from "./components/BusDetailDrawer";
import SettingsModal from "./components/SettingsModal";
import { fetchCorridorLive, fetchCorridorMeta } from "./lib/api";
import { getIstDefaultMode, loadSettings, saveSettings } from "./lib/defaults";
import {
  getSearchingSightings,
  loadSightings,
  mergeSightings,
  saveSightings,
} from "./lib/sightings";

const POLL_INTERVAL_MS = 15000;

export default function App() {
  const [settings, setSettings] = useState(() => loadSettings());
  const [mode, setMode] = useState(() => getIstDefaultMode());
  const [meta, setMeta] = useState(null);
  const [data, setData] = useState(null);
  const [sightings, setSightings] = useState(() => loadSightings());
  const [filter, setFilter] = useState("all");
  const [selectedBusId, setSelectedBusId] = useState(null);
  const [drawerBusId, setDrawerBusId] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pickMode, setPickMode] = useState(null); // null | "morning" | "evening"
  const [mapExpanded, setMapExpanded] = useState(false);

  const [loading, setLoading] = useState(true);
  const [isPolling, setIsPolling] = useState(false);
  const [error, setError] = useState(null);
  const [isHidden, setIsHidden] = useState(() => document.visibilityState === "hidden");
  const [lastFetchedMs, setLastFetchedMs] = useState(null);
  const [tickNowMs, setTickNowMs] = useState(() => Date.now());
  const abortRef = useRef(null);

  // Persist commuter preferences in localStorage
  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  // Persist last-known sightings in localStorage for Morning & Evening GPS continuity
  useEffect(() => {
    saveSightings(sightings);
  }, [sightings]);

  // Load static corridor geometry & preset stops once
  useEffect(() => {
    const ctrl = new AbortController();
    fetchCorridorMeta(ctrl.signal)
      .then((res) => setMeta(res))
      .catch((err) => {
        if (err.name !== "AbortError") {
          console.error("Failed to fetch /api/meta:", err);
        }
      });
    return () => ctrl.abort();
  }, []);

  // Poll /api/corridor
  const loadLive = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setIsPolling(true);
    try {
      const payload = await fetchCorridorLive({ mode, settings, signal: ctrl.signal });
      setData({ ...payload, requestSettings: settings });
      setSightings((prev) => mergeSightings(prev, payload, Date.now() / 1000));
      setError(null);
      setLastFetchedMs(Date.now());
    } catch (err) {
      if (err.name !== "AbortError") {
        setError(err.message || "Network error");
      }
    } finally {
      if (!ctrl.signal.aborted) {
        setIsPolling(false);
        setLoading(false);
      }
    }
  }, [mode, settings]);

  // Fetch immediately on mode/settings change
  useEffect(() => {
    loadLive();
    return () => abortRef.current?.abort();
  }, [loadLive]);

  // Pause 15s polling when phone screen is locked / tab hidden
  useEffect(() => {
    const handleVisibility = () => {
      const hidden = document.visibilityState === "hidden";
      setIsHidden(hidden);
      if (!hidden) {
        loadLive();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [loadLive]);

  useEffect(() => {
    if (isHidden) return;
    const id = setInterval(loadLive, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isHidden, loadLive]);

  // Lightweight 1s clock tick so "Updated Xs ago" stays fresh
  useEffect(() => {
    if (isHidden) return;
    const id = setInterval(() => setTickNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isHidden]);

  const elapsedSinceFetch = lastFetchedMs ? Math.max(0, Math.round((tickNowMs - lastFetchedMs) / 1000)) : 0;

  // Apply live per-second age progression & user filter chip
  const delayedLimit = data?.delayedThresholdSeconds || 180;
  const staleLimit = data?.staleThresholdSeconds || 360;
  const filteredBuses = useMemo(() => {
    const raw = data?.buses || [];
    const hydrated = raw.map((b) => {
      const ageSeconds = b.ageSeconds + elapsedSinceFetch;
      const freshness =
        ageSeconds > staleLimit ? "stale" : ageSeconds > delayedLimit ? "delayed" : "live";
      return {
        ...b,
        ageSeconds,
        freshness,
        isStale: freshness === "stale",
      };
    });

    return hydrated.filter((b) => {
      if (filter === "gate") return b.boardingCheck?.stopsAtYou === "yes" || b.stopsAtGate === true;
      if (filter === "express")
        return b.boardingCheck?.stopsAtYou === "maybe" || b.serviceCategory === "express";
      if (filter === "nonstop")
        return b.boardingCheck?.stopsAtYou === "no" || b.serviceCategory === "nonstop";
      return true;
    });
  }, [data?.buses, filter, elapsedSinceFetch, delayedLimit, staleLimit]);

  // Last-known approaching buses that temporarily dropped off the live feed (extended to 24h during upstream outages)
  const searchingBuses = useMemo(() => {
    if (!data?.boardingStop) return [];
    const list = getSearchingSightings(
      sightings,
      data?.buses || [],
      data?.passedBuses || [],
      mode,
      data.boardingStop,
      tickNowMs / 1000,
      { isOffline: data?.feedStatus !== "live" || Boolean(data?.lastError) }
    );
    return list.filter((b) => {
      if (filter === "gate") return b.boardingCheck?.stopsAtYou === "yes" || b.stopsAtGate === true;
      if (filter === "express")
        return b.boardingCheck?.stopsAtYou === "maybe" || b.serviceCategory === "express";
      if (filter === "nonstop")
        return b.boardingCheck?.stopsAtYou === "no" || b.serviceCategory === "nonstop";
      return true;
    });
  }, [sightings, data?.buses, data?.passedBuses, data?.boardingStop, data?.feedStatus, data?.lastError, mode, filter, tickNowMs]);

  const allDisplayBuses = useMemo(() => {
    const passed = (data?.passedBuses || []).map((b) => ({
      ...b,
      ageSeconds: b.ageSeconds + elapsedSinceFetch,
    }));
    return [...filteredBuses, ...searchingBuses, ...passed];
  }, [filteredBuses, searchingBuses, data?.passedBuses, elapsedSinceFetch]);

  const drawerBus = useMemo(() => {
    if (!drawerBusId) return null;
    return allDisplayBuses.find((b) => b.id === drawerBusId) || null;
  }, [drawerBusId, allDisplayBuses]);

  const handleSelectBus = useCallback((bus) => {
    setSelectedBusId(bus.id);
    setDrawerBusId(bus.id);
  }, []);

  const handleModeChange = (nextMode) => {
    setMode(nextMode);
    setSelectedBusId(null);
    setDrawerBusId(null);
  };

  const handlePickLocation = ({ lat, lng }) => {
    if (pickMode === "morning") {
      setSettings((s) => ({
        ...s,
        morningStopId: "custom",
        morningCustomLat: lat,
        morningCustomLng: lng,
        morningCustomName: "My Morning Pin",
      }));
    } else if (pickMode === "evening") {
      setSettings((s) => ({
        ...s,
        eveningStopId: "custom",
        eveningCustomLat: lat,
        eveningCustomLng: lng,
        eveningCustomName: "My Evening Pin",
      }));
    }
    setPickMode(null);
  };

  return (
    <div className="app-shell">
      <Header
        mode={mode}
        onModeChange={handleModeChange}
        lastUpdatedAgo={lastFetchedMs ? elapsedSinceFetch : null}
        isPolling={isPolling}
        isPaused={isHidden}
        hasError={Boolean(error)}
        feedStatus={data?.feedStatus}
        onManualRefresh={loadLive}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="workspace">
        <CorridorMap
          meta={meta}
          data={data}
          buses={filteredBuses}
          searchingBuses={searchingBuses}
          selectedBusId={selectedBusId}
          onSelectBus={handleSelectBus}
          pickMode={pickMode}
          onPickLocation={handlePickLocation}
          onCancelPick={() => setPickMode(null)}
          mapExpanded={mapExpanded}
          onToggleExpand={() => setMapExpanded((v) => !v)}
        />

        <BusCardList
          now={tickNowMs}
          classTime={settings.classTime}
          currentTrip={mode === data?.mode && data?.requestSettings === settings}
          data={data}
          buses={filteredBuses}
          searchingBuses={searchingBuses}
          filter={filter}
          onFilterChange={setFilter}
          selectedBusId={selectedBusId}
          onSelectBus={handleSelectBus}
          onOpenSettings={() => setSettingsOpen(true)}
          mapExpanded={mapExpanded}
          onToggleExpand={() => setMapExpanded((v) => !v)}
          loading={loading}
          error={error}
        />
      </main>

      <BusDetailDrawer
        bus={drawerBus}
        boardingStop={data?.boardingStop}
        onClose={() => setDrawerBusId(null)}
      />

      <SettingsModal
        open={settingsOpen}
        stops={meta?.stops}
        settings={settings}
        onChange={setSettings}
        onStartPickOnMap={(leg) => {
          setMode(leg);
          setPickMode(leg);
          setMapExpanded(true);
        }}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
