import { Accuracy } from "./Monitor";
import { MapPin, RotateCcw, X } from "lucide-react";
import { DEFAULT_SETTINGS } from "../lib/defaults";

export default function SettingsModal({
  open,
  stops,
  settings,
  onChange,
  onStartPickOnMap,
  onClose,
}) {
  if (!open) return null;

  const presetStops = (stops || []).filter((s) => s.isPreset);
  const update = (patch) => onChange({ ...settings, ...patch });

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Commute settings" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Commute Settings</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={17} />
          </button>
        </div>

        <div className="modal-body"><Accuracy />
          <div className="field-group">
            <label className="field-label" htmlFor="class-time">First class · IST</label>
            <input className="select-input" id="class-time" type="time" value={settings.classTime}
              onChange={e => update({ classTime: e.target.value })} />
            <small>Arrival estimates end at Pragati Gate. Allow time to walk to class.</small>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="morning-stop-select">
              Morning Boarding Stop (Eastbound → Surampalem)
            </label>
            <select
              id="morning-stop-select"
              className="select-input"
              value={settings.morningStopId}
              onChange={(e) => update({ morningStopId: e.target.value })}
            >
              {presetStops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.km} km)
                </option>
              ))}
              {settings.morningCustomLat !== null && (
                <option value="custom">
                  Custom Pin ({settings.morningCustomLat.toFixed(4)}, {settings.morningCustomLng.toFixed(4)})
                </option>
              )}
            </select>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                onClose();
                onStartPickOnMap("morning");
              }}
            >
              <MapPin size={14} />
              <span>Pick exact morning stop on map</span>
            </button>
            <div className="slider-row">
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                Walk time
              </span>
              <input
                id="morning-walk-slider"
                type="range"
                min="0"
                max="20"
                step="1"
                value={settings.morningWalkMins}
                onChange={(e) => update({ morningWalkMins: Number(e.target.value) })}
              />
              <span className="slider-value">{settings.morningWalkMins} min</span>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="home-stop">Evening destination</label>
            <select id="home-stop" className="select-input" value={settings.homeStopId}
              onChange={e => update({homeStopId:e.target.value})}>
              <option value="">{settings.morningStopId === "custom" ? "Default · Hi-Tech BS" : "Use morning boarding stop"}</option>
              {presetStops.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <small>Choose a stop west of your evening boarding point for an arrival estimate.</small>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="evening-stop-select">
              Evening Boarding Stop (Westbound)
            </label>
            <select
              id="evening-stop-select"
              className="select-input"
              value={settings.eveningStopId}
              onChange={(e) => update({ eveningStopId: e.target.value })}
            >
              {presetStops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.km} km)
                </option>
              ))}
              {settings.eveningCustomLat !== null && (
                <option value="custom">
                  Custom Pin ({settings.eveningCustomLat.toFixed(4)}, {settings.eveningCustomLng.toFixed(4)})
                </option>
              )}
            </select>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                onClose();
                onStartPickOnMap("evening");
              }}
            >
              <MapPin size={14} />
              <span>Pick exact evening gate pin on map</span>
            </button>
            <div className="slider-row">
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                Walk time
              </span>
              <input
                id="evening-walk-slider"
                type="range"
                min="0"
                max="20"
                step="1"
                value={settings.eveningWalkMins}
                onChange={(e) => update({ eveningWalkMins: Number(e.target.value) })}
              />
              <span className="slider-value">{settings.eveningWalkMins} min</span>
            </div>
          </div>

          {/* Display Toggles */}
          <div className="field-group">
            <label className="toggle-row">
              <div>
                <span>Include Non-Stop / Luxury services</span>
                <small>Ultra Deluxe, Super Luxury &amp; AC buses usually skip college gates</small>
              </div>
              <input
                type="checkbox"
                checked={settings.showNonStop}
                onChange={(e) => update({ showNonStop: e.target.checked })}
              />
            </label>

            <label className="toggle-row">
              <div>
                <span>Include older GPS pings (&gt;6 min)</span>
                <small>Grouped in a collapsed section below live buses so they never hide what&apos;s really coming</small>
              </div>
              <input
                type="checkbox"
                checked={settings.showStale}
                onChange={(e) => update({ showStale: e.target.checked })}
              />
            </label>

            <label className="toggle-row">
              <div>
                <span>Auto-select Morning / Evening by IST</span>
                <small>Morning before 12:00 PM IST, Evening from 12:00 PM IST onward</small>
              </div>
              <input
                type="checkbox"
                checked={settings.autoSwitchMode}
                onChange={(e) => update({ autoSwitchMode: e.target.checked })}
              />
            </label>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => onChange({ ...DEFAULT_SETTINGS })}
          >
            <RotateCcw size={14} />
            <span>Reset defaults</span>
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
