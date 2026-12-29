import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Clock, Navigation, Users } from "lucide-react";
import {
  formatAge,
  formatLeaveHeadline,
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

export default function BusCardList({
  data,
  buses,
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

  const walkMins = data?.walkMins ?? 5;
  const heroBus = buses.find((b) => !b.isStale && b.stopsAtGate !== false) || buses.find((b) => !b.isStale) || buses[0] || null;
  const heroHeadline = formatLeaveHeadline(heroBus, walkMins);
  const passedBuses = data?.passedBuses || [];
  const isMorning = data?.mode !== "evening";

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
            <span>{data?.summary?.approachingLiveCount ?? 0} live</span>
            {data?.summary?.staleCount > 0 && (
              <>
                <span>·</span>
                <span style={{ color: "var(--warn)" }}>{data.summary.staleCount} stale</span>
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
        <div className="notice-banner" role="status">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>Upstream feed hiccupped ({data.lastError.message}). Retrying every 15 seconds.</div>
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
            Filtering statewide buses to Rajahmundry – Surampalem – Kakinada.
          </p>
        </div>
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
              {isMorning ? "Next Morning Bus" : "Next Evening Bus"}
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
            <span className={`badge ${getGateBadgeInfo(heroBus).cls}`}>
              {getGateBadgeInfo(heroBus).label}
            </span>
          </div>

          <div className="hero-metrics">
            <div>
              <div className="metric-label">Road ETA</div>
              <div className="metric-value mono">
                {heroBus.etaMins === 0 ? "Now" : `${heroBus.etaMins} min${heroBus.etaMins === 1 ? "" : "s"}`}
              </div>
              <div className="metric-sub">
                {heroBus.distanceKm} km away ({walkMins}m walk)
              </div>
            </div>
            <div>
              <div className="metric-label">Occupancy</div>
              <OccupancyMeter occupancy={heroBus.occupancy} />
              <div className="metric-sub">
                {heroBus.nearestStop ? `Near ${heroBus.nearestStop.name}` : "On ADB Road"}
              </div>
            </div>
          </div>

          <div className="hero-footer">
            <span className="status-inline">
              <span className={`status-dot ${heroBus.isStale ? "stale" : ""}`} aria-hidden="true" />
              <span>
                GPS {formatAge(heroBus.ageSeconds)} · {heroBus.isStale ? "Stale (>2m)" : "Live"}
              </span>
            </span>
            <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              {heroBus.effectiveSpeedKmh} km/h{heroBus.speedSource === "fallback" ? " est." : ""}
            </span>
          </div>
        </div>
      ) : (
        <div className="hero-card empty">
          <div className="hero-eyebrow">
            {isMorning ? "Eastbound · Morning Leg" : "Westbound · Evening Leg"}
          </div>
          <h2 className="hero-countdown" style={{ fontSize: 23, marginTop: 8 }}>
            No buses approaching
          </h2>
          <p className="metric-sub" style={{ marginTop: 8, lineHeight: 1.5 }}>
            No active {isMorning ? "eastbound" : "westbound"} buses match your current filters before{" "}
            {data?.boardingStop?.shortName || "your stop"}. Try enabling Non-Stop or Stale buses, or check the opposite mode.
          </p>
        </div>
      )}

      {/* Quick Filter Chips */}
      <div className="filter-row" role="tablist" aria-label="Filter buses by type">
        {[
          { id: "all", label: "All buses" },
          { id: "gate", label: "Stops at gate" },
          { id: "express", label: "Express" },
          { id: "liveOnly", label: "Live only" },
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

      {/* Approaching List */}
      <div className="section-head">
        <span>Approaching ({buses.length})</span>
        <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>
          {data?.summary?.corridorActiveCount ?? 0} on ADB Rd
        </span>
      </div>

      {buses.length > 0 ? (
        <div className="bus-list">
          {buses.map((bus) => {
            const gateBadge = getGateBadgeInfo(bus);
            const leaveClass = bus.isStale
              ? "stale"
              : bus.leaveInMins <= 2 && bus.leaveInMins >= -1
                ? "now"
                : bus.leaveInMins < -1
                  ? "tight"
                  : "";
            const leaveText = bus.isStale
              ? "Stale GPS"
              : bus.etaMins === 0
                ? "Arriving now"
                : bus.leaveInMins > 0
                  ? `Leave in ${bus.leaveInMins}m`
                  : bus.leaveInMins >= -1
                    ? "Leave now"
                    : "Too tight";

            return (
              <button
                key={bus.id}
                type="button"
                className={`bus-card ${bus.isStale ? "stale" : ""} ${
                  selectedBusId === bus.id ? "selected" : ""
                }`}
                onClick={() => onSelectBus(bus)}
              >
                <div className="bus-card-top">
                  <div className="bus-card-title">
                    <div className="bus-plate-row">
                      <span className="bus-plate">{bus.plate}</span>
                      <span className="bus-type-text">{bus.serviceLabel}</span>
                    </div>
                    <div className="bus-card-badges">
                      <span className={`badge ${gateBadge.cls}`}>{gateBadge.label}</span>
                      {bus.isStale ? (
                        <span className="badge badge-stale">Stale · {formatAge(bus.ageSeconds)}</span>
                      ) : (
                        <span className="badge badge-live">{formatAge(bus.ageSeconds)}</span>
                      )}
                    </div>
                  </div>
                  <div className="bus-eta-box">
                    <div className="bus-eta-main">
                      {bus.etaMins === 0 ? "NOW" : `${bus.etaMins}m`}
                    </div>
                    <div className={`bus-eta-sub ${leaveClass}`}>{leaveText}</div>
                  </div>
                </div>

                <div className="bus-card-bottom">
                  <span className="bus-location">
                    <Navigation size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    {bus.nearestStop ? `${bus.nearestStop.name} · ${bus.distanceKm} km` : `${bus.distanceKm} km`}
                  </span>
                  <OccupancyMeter occupancy={bus.occupancy} compact />
                  <span className="mono" style={{ fontSize: 11 }}>
                    <Clock size={10} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                    {bus.effectiveSpeedKmh} km/h
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="empty-state">
          <strong>No matching buses right now</strong>
          We scan all ~6,000+ statewide APSRTC vehicles every 15 seconds and filter down to ADB Road.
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
                        Passed {bus.distanceKm} km past {data?.boardingStop?.shortName} · GPS{" "}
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
          (ODbL 1.0) · {data?.summary?.statewideCount?.toLocaleString() || "—"} statewide buses
          monitored.
        </div>
        <div>
          <Users size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          Occupancy comes directly from conductor ticket machines when available.
        </div>
      </footer>
    </aside>
  );
}
