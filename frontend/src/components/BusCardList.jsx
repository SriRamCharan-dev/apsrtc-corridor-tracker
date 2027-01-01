import Commute from "./Commute";
import { planCommute } from "../lib/commute";
import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Navigation, Users } from "lucide-react";
import {
  formatAge,
  formatDelayBadge,
  formatEtaRange,
  formatLeaveHeadline,
  formatPositionLine,
  getFreshnessBadgeInfo,
  getGateBadgeInfo,
  getOccupancyBars,
} from "../lib/defaults";

function OccupancyMeter({ occupancy, compact = false }) {
  const info = getOccupancyBars(occupancy);
  return (
    <div className="occ-wrap" title={`Conductor ticket-machine occupancy: ${info.label}`}>
      <div className="occ-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((idx) => (
          <span
            key={idx}
            className={`occ-bar ${idx <= info.filled ? `filled ${info.tone}` : ""}`}
          />
        ))}
      </div>
      <span className={compact ? "" : "metric-value"} style={compact ? { fontWeight: 600 } : undefined}>
        {compact ? occupancy?.short || "N/A" : info.label}
      </span>
    </div>
  );
}

function BusRow({ bus, selected, onSelect }) {
  const gateBadge = getGateBadgeInfo(bus);
  const freshBadge = getFreshnessBadgeInfo(bus);
  const delayBadge = formatDelayBadge(bus.scheduleDelayMins);
  const posLine = formatPositionLine(bus, { includeNext: true });
  const leaveClass = bus.isSearching
    ? "stale"
    : bus.isStale
      ? "stale"
      : bus.boardingCheck?.stopsAtYou === "no"
        ? "skip"
        : bus.leaveInMins <= 2 && bus.leaveInMins >= -1
          ? "now"
          : bus.leaveInMins < -1
            ? "tight"
            : "";
  const leaveText = bus.isSearching
    ? "Looking for GPS"
    : bus.isStale
      ? "Old GPS"
      : bus.boardingCheck?.boardingLabel === "Via Morampudi"
        ? "Skips Hi-Tech"
        : bus.boardingCheck?.stopsAtYou === "no"
          ? "Passing by"
          : bus.etaMins === 0
            ? "Arriving now"
            : bus.leaveInMins > 0
              ? `Leave in ${bus.leaveInMins}m`
              : bus.leaveInMins >= -1
                ? "Leave now"
                : "Too tight";

  return (
    <button
      type="button"
      className={`bus-card ${bus.isStale ? "stale" : ""} ${bus.isSearching ? "searching-card" : ""} ${
        bus.boardingCheck?.stopsAtYou === "no" ? "nonstop-card" : ""
      } ${selected ? "selected" : ""}`}
      onClick={() => onSelect(bus)}
    >
      <div className="bus-card-top">
        <div className="bus-card-title">
          <div className="bus-plate-row">
            <span className="bus-plate">{bus.plate}</span>
            <span className="bus-type-text">{bus.serviceLabel}</span>
          </div>
          <div className="bus-card-badges">
            <span className={`badge ${gateBadge.cls}`}>{gateBadge.label}</span>
            <span className={`badge ${freshBadge.cls}`} title="APSRTC normally reports GPS every 1.5–3 min">
              {freshBadge.label}
            </span>
            {delayBadge && (
              <span className={`badge ${delayBadge.cls}`} title="From live APSRTC trip updates feed">
                {delayBadge.label}
              </span>
            )}
          </div>
          <div className="bus-pos-line" title={posLine}>
            {posLine}
          </div>
          {bus.boardingCheck?.destLabel && (
            <div className="bus-dest-line">{bus.boardingCheck.destLabel}</div>
          )}
        </div>
        <div className="bus-eta-box">
          <div className="bus-eta-main">
            {bus.isSearching || (bus.isStale && (bus.ageSeconds ?? 0) > 1800)
              ? "—"
              : formatEtaRange(bus, { compact: true })}
          </div>
          <div className={`bus-eta-sub ${leaveClass}`}>{leaveText}</div>
        </div>
      </div>

      <div className="bus-card-bottom">
        <span className="bus-location">
          <Navigation size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          {bus.distanceKm} km away{bus.isSearching || bus.isStale ? " (last seen)" : ""}
        </span>
        <OccupancyMeter occupancy={bus.occupancy} compact />
        <span className="mono" style={{ fontSize: 11 }}>
          <Clock size={10} style={{ verticalAlign: "-1px", marginRight: 3 }} />
          {bus.effectiveSpeedKmh} km/h
        </span>
      </div>
    </button>
  );
}

export default function BusCardList({
  data, now, classTime, currentTrip,
  buses,
  searchingBuses = [],
  filter,
  onFilterChange,
  selectedBusId,
  onSelectBus,
  onOpenSettings,
  mapExpanded,
  onToggleExpand,
  loading,
  error,
}) {
  const [showPassed, setShowPassed] = useState(false);
  const [showOldSignal, setShowOldSignal] = useState(null);

  const walkMins = data?.walkMins ?? 5;
  const activeBuses = buses.filter((b) => !b.isStale);
  const oldSignalBuses = buses.filter((b) => b.isStale);
  const lastKnownList = [...oldSignalBuses, ...searchingBuses];
  const lastKnownExpanded = showOldSignal ?? (activeBuses.length === 0 && lastKnownList.length > 0);

  // When showing all buses, reuse the backend's exact recommendation (includes the 15m Hi-Tech BS preference rule)
  const heroBus =
    (filter === "all" && data?.nextBus
      ? buses.find((b) => b.id === data.nextBus.id)
      : null) ||
    activeBuses.find((b) => b.boardingCheck?.stopsAtYou === "yes" && b.approachState !== "TIGHT") ||
    activeBuses.find((b) => b.boardingCheck?.stopsAtYou === "yes") ||
    activeBuses.find((b) => b.boardingCheck?.stopsAtYou === "maybe" && b.approachState !== "TIGHT") ||
    activeBuses.find((b) => b.boardingCheck?.stopsAtYou === "maybe") ||
    activeBuses.find((b) => b.boardingCheck?.stopsAtYou === "unknown") ||
    activeBuses[0] ||
    oldSignalBuses[0] ||
    null;

  const plan = currentTrip && !error && !data?.lastError && filter === "all"
    ? planCommute(data, buses, now, classTime) : null;

  const promotedHiTech =
    filter === "all" && data?.promotedHiTechFrom && heroBus?.id === data?.nextBus?.id
      ? data.promotedHiTechFrom
      : null;

  const heroHeadline = formatLeaveHeadline(heroBus, walkMins);
  const heroFresh = heroBus ? getFreshnessBadgeInfo(heroBus) : null;
  const heroDelay = heroBus ? formatDelayBadge(heroBus.scheduleDelayMins) : null;
  const heroPosLine = heroBus ? formatPositionLine(heroBus, { includeNext: true }) : "";
  const passedBuses = data?.passedBuses || [];
  const isMorning = data?.mode !== "evening";
  const isFeedOffline = Boolean(data?.feedStatus === "offline" || (data?.lastError && activeBuses.length === 0));
  const fallbackLink = data?.fallbackLinks?.[0] || {
    label: "APSRTC Live Track",
    url: "https://www.apsrtclivetrack.com/",
  };
  const scheduledUpcoming = (data?.scheduledUpcoming || []).filter((item) => {
    if (filter === "gate") return item.boardingCheck?.stopsAtYou === "yes";
    if (filter === "express") return item.boardingCheck?.stopsAtYou === "maybe";
    if (filter === "nonstop") return item.boardingCheck?.stopsAtYou === "no";
    return true;
  });

  // Explain calmly if any non-stop or Morampudi-bypass buses sit closer than the recommended bus
  const closerNonStops = heroBus
    ? activeBuses.filter(
        (b) =>
          b.id !== heroBus.id &&
          b.boardingCheck?.stopsAtYou === "no" &&
          b.boardingCheck?.boardingLabel !== "Via Morampudi" &&
          b.etaMins <= heroBus.etaMins
      )
    : [];
  const closerMorampudi = heroBus
    ? activeBuses.filter(
        (b) =>
          b.id !== heroBus.id &&
          b.boardingCheck?.boardingLabel === "Via Morampudi" &&
          b.etaMins <= heroBus.etaMins
      )
    : [];
  const stopsHereCount = activeBuses.filter((b) => b.boardingCheck?.stopsAtYou === "yes").length;
  const mayStopCount = activeBuses.filter((b) => b.boardingCheck?.stopsAtYou === "maybe").length;
  const nonStopCount = activeBuses.filter((b) => b.boardingCheck?.stopsAtYou === "no").length;
  const morampudiCount = activeBuses.filter(
    (b) => b.boardingCheck?.boardingLabel === "Via Morampudi"
  ).length;

  return (
    <aside className="panel" aria-label="Approaching buses">
      {/* Mobile bottom-sheet handle to expand/collapse map */}
      <button
        type="button"
        className="sheet-handle-btn"
        onClick={onToggleExpand}
        aria-label={mapExpanded ? "Expand bus list" : "Expand live map"}
        aria-expanded={Boolean(!mapExpanded)}
      >
        <span className="sheet-handle-bar" aria-hidden="true" />
      </button>

      {/* Route context strip */}
      <div className="route-context">
        <div className="route-context-leg">
          <div className="route-context-title">
            <span>{data?.boardingStop?.shortName || (isMorning ? "Hi-Tech BS" : "Pragati Gate")}</span>
            <span aria-hidden="true" style={{ color: "var(--text-muted)" }}>→</span>
            <span>{data?.destinationStop?.shortName || (isMorning ? "Pragati Gate" : "Hi-Tech BS")}</span>
          </div>
          <div className="route-context-meta">
            <span>{walkMins} min walk</span>
            <span>·</span>
            <span>{isFeedOffline ? "GPS offline" : `${activeBuses.length} active`}</span>
            {lastKnownList.length > 0 && (
              <>
                <span>·</span>
                <span style={{ color: "var(--warn)" }}>{lastKnownList.length} last seen</span>
              </>
            )}
          </div>
        </div>
        <button id="edit-stop-btn" type="button" className="edit-stop-link" onClick={onOpenSettings}>
          Change stop
        </button>
      </div>

      {/* Feed error / fallback notices */}
      {error && (
        <div className="notice-banner error" role="alert">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Could not reach live backend.</strong> Showing the last cached snapshot while retrying automatically. ({error})
          </div>
        </div>
      )}

      {!error && data?.lastError && (
        <div className="notice-banner error" role="alert">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Live GPS feed temporarily offline.</strong> {data.lastError.message}{" "}
            Retrying automatically every 15s. You can also check{" "}
            <a
              href={fallbackLink.url}
              target="_blank"
              rel="noreferrer"
              className="notice-link"
            >
              {fallbackLink.label}
            </a>
            .
          </div>
        </div>
      )}

      {/* Hero "Leave House" Card */}
      {loading && !data ? (
        <div className="hero-card empty">
          <div className="hero-eyebrow">Connecting to APSRTC live telemetry…</div>
          <h2 className="hero-countdown" style={{ fontSize: 24, marginTop: 8 }}>
            Scanning ADB Road
          </h2>
          <p className="metric-sub" style={{ marginTop: 8 }}>
            Checking which buses actually stop at {isMorning ? "Hi-Tech BS" : "Pragati Gate"}.
          </p>
        </div>
      ) : plan ? (
        <Commute plan={plan} stop={data.boardingStop} select={onSelectBus} settings={onOpenSettings} />
      ) : heroBus ? (
        <div
          id="hero-next-bus-card"
          role="button"
          tabIndex={0}
          className={`hero-card ${heroHeadline.tone === "live" ? "leave-now" : ""}`}
          onClick={() => onSelectBus(heroBus)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectBus(heroBus);
            }
          }}
        >
          <div className="hero-top">
            <span className="hero-eyebrow">
              {heroBus.boardingCheck?.stopsAtYou === "no"
                ? "Only Non-Stop Nearby"
                : isMorning
                  ? "Best Next Morning Bus"
                  : "Best Next Evening Bus"}
            </span>
            <span className="dir-badge">
              {isMorning ? "Eastbound" : "Westbound"}
            </span>
          </div>

          <h2
            className={`hero-countdown ${
              heroHeadline.tone === "live"
                ? "live-green"
                : heroHeadline.tone === "warn"
                  ? "warn"
                  : ""
            }`}
          >
            {heroHeadline.text}
          </h2>

          <div className="hero-service-line">
            <span>{heroBus.serviceLabel}</span>
            <span>·</span>
            <span className="hero-plate">{heroBus.plate}</span>
          </div>

          <div className="hero-pos-line">{heroPosLine}</div>

          <div className="reality-strip">
            <span className={`badge ${getGateBadgeInfo(heroBus).cls}`}>
              {getGateBadgeInfo(heroBus).label}
            </span>
            {heroBus.boardingCheck?.destLabel && (
              <span className="badge badge-dest">{heroBus.boardingCheck.destLabel}</span>
            )}
            {heroDelay && (
              <span className={`badge ${heroDelay.cls}`} title="From live APSRTC trip updates feed">
                {heroDelay.label}
              </span>
            )}
          </div>

          {closerNonStops.length > 0 && (
            <div className="reality-note">
              Skipping closer: {closerNonStops.length} non-stop{" "}
              {closerNonStops.length === 1 ? "bus" : "buses"} ({closerNonStops[0].serviceLabel},{" "}
              {formatEtaRange(closerNonStops[0], { compact: true })} away) — likely won&apos;t stop here.
            </div>
          )}

          {closerMorampudi.length > 0 && (
            <div className="reality-note">
              Bypassing Hi-Tech BS: {closerMorampudi.length}{" "}
              {closerMorampudi.length === 1 ? "bus" : "buses"} ({closerMorampudi[0].serviceLabel},{" "}
              {closerMorampudi[0].plate}) going via Morampudi Jn instead.
            </div>
          )}

          {promotedHiTech && (
            <div className="reality-note">
              Direct to Hi-Tech BS (+{promotedHiTech.extraWaitMins}m wait vs {promotedHiTech.serviceLabel}{" "}
              ending at RJY Complex).
            </div>
          )}

          <div className="hero-metrics">
            <div>
              <div className="metric-label">Road ETA</div>
              <div className="metric-value mono">
                {formatEtaRange(heroBus, { compact: false })}
              </div>
              <div className="metric-sub">
                {heroBus.distanceKm} km away · {walkMins}m walk
                {heroBus.dwellMins >= 1 ? ` · ~${Math.round(heroBus.dwellMins)}m stops` : ""}
              </div>
            </div>
            <div>
              <div className="metric-label">Occupancy</div>
              <OccupancyMeter occupancy={heroBus.occupancy} />
              <div className="metric-sub">
                {heroBus.nextStopUpdate?.nextStopTimeLabel
                  ? `Sched. stop ${heroBus.nextStopUpdate.nextStopTimeLabel}`
                  : heroBus.lastSeenTime
                    ? `GPS at ${heroBus.lastSeenTime}`
                    : heroBus.nearestStop
                      ? `Near ${heroBus.nearestStop.name}`
                      : "On ADB Road"}
              </div>
            </div>
          </div>

          <div className="hero-footer">
            <span className="status-inline" title="APSRTC normally reports GPS every 1.5–3 min">
              <span className={`status-dot ${heroFresh.tier}`} aria-hidden="true" />
              <span>
                {heroFresh.tier === "stale"
                  ? `Last GPS ping ${formatAge(heroBus.ageSeconds)}`
                  : heroFresh.tier === "delayed"
                    ? `Updated ${formatAge(heroBus.ageSeconds)} (slight lag)`
                    : `GPS ${formatAge(heroBus.ageSeconds)} · Live`}
              </span>
            </span>
            <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              {heroBus.effectiveSpeedKmh} km/h{heroBus.speedSource === "fallback" ? " est." : ""}
            </span>
          </div>
        </div>
      ) : (
        <div className={`hero-card empty ${isFeedOffline ? "offline" : ""}`}>
          <div className="hero-eyebrow">
            {isFeedOffline
              ? "Upstream GPS Outage"
              : isMorning
                ? "Eastbound · Morning Leg"
                : "Westbound · Evening Leg"}
          </div>
          <h2 className="hero-countdown" style={{ fontSize: 23, marginTop: 8 }}>
            {isFeedOffline
              ? "Live GPS feed offline"
              : searchingBuses.length > 0
                ? "Looking for live GPS"
                : "No buses coming right now"}
          </h2>
          <p className="metric-sub" style={{ marginTop: 8, lineHeight: 1.5 }}>
            {isFeedOffline
              ? scheduledUpcoming.length > 0
                ? `maps.reclaim.city is not responding right now. Showing ${scheduledUpcoming.length} scheduled timetable ${
                    scheduledUpcoming.length === 1 ? "departure" : "departures"
                  } below (not live GPS) while retrying every 15s.`
                : "maps.reclaim.city is not responding right now. Retrying every 15s — check APSRTC Live Track using the link above."
              : searchingBuses.length > 0
                ? `Keeping ${searchingBuses.length} last-known ${
                    searchingBuses.length === 1 ? "bus position" : "bus positions"
                  } below while waiting for a fresh GPS ping.`
                : `No active ${isMorning ? "eastbound" : "westbound"} buses match this filter before ${
                    data?.boardingStop?.shortName || "your stop"
                  }. Switch to "All coming" to see everything on ADB Road.`}
          </p>
        </div>
      )}

      {/* Quick Reality Summary Strip */}
      {data && activeBuses.length > 0 && filter === "all" && (
        <div className="reality-summary" aria-label="Breakdown of approaching buses">
          <span><strong>{stopsHereCount}</strong> stop here</span>
          <span>·</span>
          <span><strong>{mayStopCount}</strong> may stop</span>
          <span>·</span>
          <span>
            <strong>{nonStopCount}</strong> {morampudiCount > 0 ? "skip/bypass" : "non-stop"}
          </span>
        </div>
      )}

      {/* Quick Filter Chips */}
      <div className="filter-row" role="tablist" aria-label="Filter buses by type">
        {[
          { id: "all", label: "All coming" },
          { id: "gate", label: "Stops here" },
          { id: "express", label: "May stop" },
          { id: "nonstop", label: "Non-stop" },
        ].map((chip) => (
          <button
            key={chip.id}
            id={`filter-${chip.id}`}
            type="button"
            role="tab"
            aria-selected={filter === chip.id}
            className={`filter-chip ${filter === chip.id ? "active" : ""}`}
            onClick={() => onFilterChange(chip.id)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Active Approaching List (strictly sorted by ETA so user sees real road order) */}
      <div className="section-head">
        <span>Coming on ADB Rd ({activeBuses.length})</span>
        <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>
          {isFeedOffline ? "live GPS unavailable" : "in arrival order"}
        </span>
      </div>

      {activeBuses.length > 0 ? (
        <div className="bus-list">
          {activeBuses.map((bus) => (
            <BusRow
              key={bus.id}
              bus={bus}
              selected={selectedBusId === bus.id}
              onSelect={onSelectBus}
            />
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <strong>
            {isFeedOffline ? "Waiting for live GPS feed to recover" : "No active matching buses"}
          </strong>
          {isFeedOffline
            ? lastKnownList.length > 0
              ? "Showing the last-known bus positions below (matching pins on the map) plus scheduled departures for reference."
              : "No recent live GPS snapshot is cached yet. Scheduled departures are listed below for reference."
            : 'We scan all ~6,000+ statewide APSRTC buses every 15s. Try "All coming" or check the last-known positions below.'}
        </div>
      )}

      {/* Collapsible Last-Known & Old GPS Signal (>6 min or temporarily missing from live feed) */}
      {lastKnownList.length > 0 && (
        <div>
          <button
            type="button"
            className="passed-toggle"
            onClick={() => setShowOldSignal(!lastKnownExpanded)}
            aria-expanded={lastKnownExpanded}
          >
            <span>Last known · Looking for GPS ({lastKnownList.length})</span>
            {lastKnownExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
          {lastKnownExpanded && (
            <>
              <div className="stale-section-note">
                Keeps the last place each bus crossed (with IST time) while waiting for a fresh GPS ping — buses silent &gt;6m may already have passed or ended their trip.
              </div>
              <div className="bus-list" style={{ marginTop: 6 }}>
                {lastKnownList.map((bus) => (
                  <BusRow
                    key={bus.isSearching ? `search-${bus.key || bus.id}` : bus.id}
                    bus={bus}
                    selected={selectedBusId === bus.id}
                    onSelect={onSelectBus}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Scheduled Timetable Fallback (shown only when live GPS feed is down or no live buses are active) */}
      {scheduledUpcoming.length > 0 && (isFeedOffline || activeBuses.length === 0) && (
        <div>
          <div className="section-head" style={{ marginTop: 6 }}>
            <span>Scheduled timetable ({scheduledUpcoming.length})</span>
            <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>
              no live GPS
            </span>
          </div>
          <div className="bus-list" style={{ marginTop: 8 }}>
            {scheduledUpcoming.map((item) => {
              const badge = getGateBadgeInfo(item);
              return (
                <div key={item.id} className="bus-card timetable-card">
                  <div className="bus-card-top">
                    <div className="bus-card-title">
                      <div className="bus-plate-row">
                        <span className="bus-plate">{item.depTimeLabel}</span>
                        <span className="bus-type-text">{item.serviceLabel}</span>
                      </div>
                      <div className="bus-card-badges">
                        <span className="badge badge-timetable">Timetable only</span>
                        <span className={`badge ${badge.cls}`}>{badge.label}</span>
                      </div>
                      {item.boardingCheck?.destLabel && (
                        <div className="bus-dest-line">{item.boardingCheck.destLabel}</div>
                      )}
                    </div>
                    <div className="bus-eta-box">
                      <div className="bus-eta-main">
                        {item.inMins <= 0 ? "Due" : `${item.inMins}m`}
                      </div>
                      <div className="bus-eta-sub skip">
                        {item.interpolated ? "~est. sched." : "scheduled"}
                      </div>
                    </div>
                  </div>
                  <div className="bus-card-bottom">
                    <span className="bus-location">{item.routeName}</span>
                    {item.serviceNo && (
                      <span className="mono" style={{ fontSize: 11 }}>
                        Svc #{item.serviceNo}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Recently Passed Buses */}
      {passedBuses.length > 0 && (
        <div>
          <button
            type="button"
            className="passed-toggle"
            onClick={() => setShowPassed((v) => !v)}
            aria-expanded={showPassed}
          >
            <span>Recently passed ({passedBuses.length})</span>
            {showPassed ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
          {showPassed && (
            <div className="bus-list" style={{ marginTop: 6 }}>
              {passedBuses.map((bus) => (
                <button
                  key={bus.id}
                  type="button"
                  className="bus-card"
                  style={{ opacity: 0.68 }}
                  onClick={() => onSelectBus(bus)}
                >
                  <div className="bus-card-top">
                    <div className="bus-card-title">
                      <div className="bus-plate-row">
                        <span className="bus-plate">{bus.plate}</span>
                        <span className="bus-type-text">{bus.serviceLabel}</span>
                      </div>
                      <span className="metric-sub">
                        {bus.positionContext?.shortSummary
                          ? `${bus.positionContext.shortSummary}${bus.lastSeenTime ? ` · ${bus.lastSeenTime}` : ""}`
                          : `Passed ${bus.distanceKm} km past ${data?.boardingStop?.shortName}`}
                        {" · GPS "}
                        {formatAge(bus.ageSeconds)}
                      </span>
                    </div>
                    <div className="bus-eta-box">
                      <span className="badge badge-nonstop">Passed</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <footer className="panel-footer">
        <div>
          Live feed from{" "}
          <a href="https://maps.reclaim.city/apsrtc" target="_blank" rel="noreferrer">
            reclaim.city
          </a>{" "}
          (ODbL 1.0) · APSRTC updates GPS every ~1.5–3 min.
        </div>
        <div>
          <Users size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          Seat occupancy comes from conductor ticket machines when reported.
        </div>
      </footer>
    </aside>
  );
}
