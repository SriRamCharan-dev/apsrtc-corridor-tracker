import { Alert } from "./Monitor";
import { X } from "lucide-react";
import { formatAge, formatDelayBadge, formatEtaRange, formatPositionLine, getFreshnessBadgeInfo, getGateBadgeInfo } from "../lib/defaults";

const SPEED_SOURCE_LABELS = {
  rolling: "Rolling average (GPS + history)",
  gps: "Live GPS speed",
  displacement: "Estimated from recent fixes",
  fallback: "City/ADB Rd fallback (stopped)",
};

const DIR_REASON_LABELS = {
  "position-history": "Recent movement along ADB Road",
  "road-bearing": "Compass heading aligned to road",
  "compass-east": "Eastbound heading (60°–110°)",
  "compass-west": "Westbound heading (240°–290°)",
  "gtfs-trip": "GTFS trip terminus direction",
};

export default function BusDetailDrawer({ bus, boardingStop, onClose }) {
  if (!bus) return null;
  const gateBadge = getGateBadgeInfo(bus);
  const freshBadge = getFreshnessBadgeInfo(bus);
  const delayBadge = formatDelayBadge(bus.scheduleDelayMins);
  const boardingShort = boardingStop?.shortName || "";
  const check = bus.boardingCheck;

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Bus details for ${bus.plate}`}
      onClick={onClose}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="mono">{bus.plate}</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              {bus.routeName}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close details">
            <X size={17} />
          </button>
        </div>

        <div className="modal-body">{!bus.isSearching && <Alert bus={bus} stop={boardingStop} />}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span className={`badge ${gateBadge.cls}`}>{gateBadge.label}</span>
            <span className={`badge ${freshBadge.cls}`}>{freshBadge.label}</span>
            {delayBadge && <span className={`badge ${delayBadge.cls}`}>{delayBadge.label}</span>}
            <span className="badge badge-nonstop">
              {bus.direction === "eastbound" ? "Eastbound" : "Westbound"} ({bus.compass})
            </span>
            {bus.serviceNo && <span className="badge badge-nonstop">Svc #{bus.serviceNo}</span>}
          </div>

          <div className="notice-banner reality-box">
            <div>
              <strong>{bus.isSearching ? "Last known position (looking for GPS):" : "Current position:"}</strong>{" "}
              {formatPositionLine(bus, { includeNext: true })}
              {bus.prevLandmark && <span> (earlier: {bus.prevLandmark})</span>}.{" "}
              {bus.isSearching && (
                <span>This bus paused reporting GPS — keeping its last sighting while waiting for a fresh fix.</span>
              )}
            </div>
          </div>

          {check && !bus.isSearching && (
            <div className={`notice-banner ${bus.isStale ? "" : "reality-box"}`}>
              <div>
                <strong>Reality check:</strong> {check.boardingDetail}{" "}
                {check.destDetail && <span>{check.destDetail}</span>}{" "}
                {bus.isStale ? (
                  <span>
                    No GPS update for {formatAge(bus.ageSeconds)} — this pin may already have passed or ended its trip.
                  </span>
                ) : bus.freshness === "delayed" ? (
                  <span>
                    Last GPS ping was {formatAge(bus.ageSeconds)} (slight lag; APSRTC normally updates every 1.5–3 min).
                  </span>
                ) : (
                  <span>GPS is fresh ({formatAge(bus.ageSeconds)}).</span>
                )}
              </div>
            </div>
          )}

          <div className="detail-grid">
            <div className="detail-stat">
              <label>Road Distance</label>
              <strong className="mono">
                {bus.distanceKm} km {bus.approachState === "PASSED" ? "past" : bus.isSearching ? "last seen" : "away"}
              </strong>
            </div>
            <div className="detail-stat">
              <label>Estimated Arrival</label>
              <strong className="mono">
                {bus.isSearching ? "Looking for GPS" : formatEtaRange(bus, { compact: false })}
              </strong>
              {(bus.dwellMins > 0 || bus.lagCreditMins > 0) && !bus.isSearching && (
                <div className="field-hint">
                  {bus.dwellMins > 0 ? `+${bus.dwellMins}m stop dwell` : ""}
                  {bus.dwellMins > 0 && bus.lagCreditMins > 0 ? " · " : ""}
                  {bus.lagCreditMins > 0 ? `−${bus.lagCreditMins}m GPS lag` : ""}
                </div>
              )}
            </div>
            <div className="detail-stat">
              <label>Speed Used</label>
              <strong className="mono">{bus.effectiveSpeedKmh} km/h</strong>
              <div className="field-hint">{SPEED_SOURCE_LABELS[bus.speedSource] || bus.speedSource}</div>
            </div>
            <div className="detail-stat">
              <label>Schedule &amp; Seats</label>
              <strong>{bus.occupancy?.label || "Not reported"}</strong>
              <div className="field-hint">
                {delayBadge ? `Timetable: ${delayBadge.label}` : "ETM ticket machine"}
                {bus.nextStopUpdate?.timeLabel ? ` · next ${bus.nextStopUpdate.timeLabel}` : ""}
              </div>
            </div>
            <div className="detail-stat">
              <label>Direction Basis</label>
              <strong style={{ fontSize: 12.5 }}>
                {DIR_REASON_LABELS[bus.directionReason] || bus.directionReason}
              </strong>
              <div className="field-hint">
                Heading: {bus.bearing !== null ? `${bus.bearing}°` : "N/A"}
              </div>
            </div>
            <div className="detail-stat">
              <label>Coordinates</label>
              <strong className="mono" style={{ fontSize: 12 }}>
                {bus.lat.toFixed(4)}, {bus.lng.toFixed(4)}
              </strong>
              <div className="field-hint">
                {bus.snappedToRoad && typeof bus.perpDistKm === "number"
                  ? `Snapped (${Math.round(bus.perpDistKm * 1000)}m GPS offset) · ${bus.headsign}`
                  : `Headsign: ${bus.headsign}`}
              </div>
            </div>
          </div>

          {bus.stopSequence?.length > 0 && (
            <div className="field-group">
              <div className="field-label">Scheduled Corridor Stops</div>
              <div className="stop-seq">
                {bus.stopSequence.map((name, i) => (
                  <span
                    key={`${name}-${i}`}
                    className={`stop-seq-chip ${
                      boardingShort && name.toLowerCase().includes(boardingShort.toLowerCase().slice(0, 6))
                        ? "target"
                        : ""
                    }`}
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {bus.tripId && (
            <div className="field-hint">
              Trip ID: <span className="mono">{bus.tripId}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
