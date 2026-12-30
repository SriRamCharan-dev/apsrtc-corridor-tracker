import { ChevronRight, Sun, Moon, GraduationCap } from "lucide-react";
import { time } from "../lib/commute";

export default function Commute({plan, stop, select, settings}) {
  const {evening, destination, atStand, bus, board, earliest, latest, margin, risk, backup, leaveIn, start} = plan;
  const origin = evening ? (stop.id === "surampalem-pragati" ? "campus" : "") : "home";
  const leave = origin ? "Leave " + origin : "Leave";
  const message = evening ? "Heading toward " + destination : ["On track to reach the gate before class",
    "You might arrive after class starts", "Likely to reach the gate late"][risk];
  return <section className="commute" aria-label="Smart commute assistant">
    <header><span>{evening ? <><Moon size={16}/> Good evening</> : <><Sun size={16}/> Good morning</>}</span>
      <button onClick={settings}>{evening ? "Change destination" : "Class · " + time(start)}</button>
    </header>
    <h2>{atStand ? "Bus near the terminal" : leaveIn ? leave + " in " + leaveIn + " min" : leave + " now"}</h2>
    <p className={risk || atStand ? "caution" : ""}>{atStand ? "Departure unknown · Check the stand before leaving" : message}</p>
    <button className="trip-choice" onClick={() => select(bus)}>
      <span><strong>{bus.plate} · {bus.serviceLabel}</strong>
        <small>{bus.occupancy?.label || "Occupancy unknown"} · {bus.boardingCheck.destStatus === "exact" ? "Stop listed" : evening ? "Confirm destination with conductor" : "Confirm gate stop"}</small>
        {(bus.positionContext?.shortSummary || bus.nearestStop?.name) && (
          <small className="commute-pos">
            {bus.positionContext?.summary || `Near ${bus.nearestStop.name}`}
            {bus.lastSeenTime ? ` · ${bus.lastSeenTime}` : ""}
          </small>
        )}
      </span><ChevronRight size={18}/>
    </button>
    <div className="trip-times">
      <span>{atStand ? "Near" : "Board from"} · {stop.shortName || stop.name}<b>{atStand ? "Time unknown" : time(board)}</b></span>
      <span>{evening ? destination : "Pragati Gate"} · {atStand ? "if leaving now" : "est."}<b>{time(earliest)} – {time(latest)}</b></span>
    </div>
    {!atStand && margin > 0 && <div className="trip-margin"><GraduationCap size={16}/> {margin} min before class at the later estimate</div>}
    {backup && <button className="trip-backup" onClick={() => select(backup.bus)}>
      Backup · {backup.bus.plate} · {Math.round((backup.board-board)/60000)} min later{backup.risk ? " · May be late" : ""} ›
    </button>}
  </section>;
}
