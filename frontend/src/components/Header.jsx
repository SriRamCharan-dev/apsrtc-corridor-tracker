import { Bus, RefreshCw, Settings, Sun, Sunset } from "lucide-react";
import { formatAge } from "../lib/defaults";

export default function Header({
  mode,
  onModeChange,
  lastUpdatedAgo,
  isPolling,
  isPaused,
  hasError,
  feedStatus,
  onManualRefresh,
  onOpenSettings,
}) {
  const isFeedOffline = feedStatus === "offline";
  const isFeedCached = feedStatus === "cached";
  const dotClass = hasError || isFeedOffline ? "error" : isFeedCached || isPaused ? "paused" : "";
  const labelText = hasError
    ? "Retry"
    : isFeedOffline
      ? "Feed offline"
      : isFeedCached
        ? "Cached"
        : isPaused
          ? "Paused"
          : `Live · ${formatAge(lastUpdatedAgo)}`;

  return (
    <header className="app-header">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          <Bus size={19} strokeWidth={2.4} />
        </div>
        <div style={{ minWidth: 0 }}>
          <h1 className="brand-title">ADB Bus Live</h1>
          <div className="brand-sub">Rajahmundry ⇄ Surampalem ⇄ Kakinada</div>
        </div>
      </div>

      <nav className="mode-toggle" aria-label="Commute direction">
        <button
          id="mode-morning-btn"
          type="button"
          className={`mode-btn ${mode === "morning" ? "active" : ""}`}
          onClick={() => onModeChange("morning")}
          aria-pressed={mode === "morning"}
        >
          <Sun size={15} strokeWidth={2.2} />
          <span>Morning</span>
        </button>
        <button
          id="mode-evening-btn"
          type="button"
          className={`mode-btn ${mode === "evening" ? "active" : ""}`}
          onClick={() => onModeChange("evening")}
          aria-pressed={mode === "evening"}
        >
          <Sunset size={15} strokeWidth={2.2} />
          <span>Evening</span>
        </button>
      </nav>

      <div className="header-actions">
        <button
          id="refresh-live-btn"
          type="button"
          className="sync-btn"
          onClick={onManualRefresh}
          title={
            isFeedOffline
              ? "Upstream GPS feed offline — tap to retry"
              : isPaused
                ? "Polling paused (tab hidden)"
                : "Refresh live bus feed"
          }
        >
          {isPolling ? (
            <RefreshCw size={13} className="spin" />
          ) : (
            <span className={`sync-dot ${dotClass}`} aria-hidden="true" />
          )}
          <span className="sync-label">{labelText}</span>
        </button>
        <button
          id="open-settings-btn"
          type="button"
          className="icon-btn"
          onClick={onOpenSettings}
          aria-label="Open commute settings"
          title="Boarding stops & walking time"
        >
          <Settings size={17} />
        </button>
      </div>
    </header>
  );
}
