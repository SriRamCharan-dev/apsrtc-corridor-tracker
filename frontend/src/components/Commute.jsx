import { ChevronRight, Sun, GraduationCap } from "lucide-react";
import { time } from "../lib/commute";

export default function Commute({plan, stop, select, settings}) {
  const {atStand, bus, board, earliest, latest, margin, risk, backup, leaveIn, start} = plan;
  const message = ["On track to reach the gate before class",
    "You might arrive after class starts", "Likely to reach the gate late"][risk];
  return <section className="commute" aria-label="Smart commute assistant">
    <header><span><Sun size={16}/> Good morning</span>
      <button onClick={settings} aria-label="Edit first class time">Class · {time(start)}</button>
    </header>
    <h2>{atStand ? "Bus near the terminal" : leaveIn ? "Leave home in " + leaveIn + " min" : "Leave home now"}</h2>
    <p className={risk || atStand ? "caution" : ""}>{atStand ? "Departure unknown · Check the stand before leaving" : message}</p>
    <button className="trip-choice" onClick={() => select(bus)}>
      <span><strong>{bus.plate} · {bus.serviceLabel}</strong>
        <small>{bus.occupancy?.label || "Occupancy unknown"} · {bus.boardingCheck.destStatus === "exact" ? "Gate stop listed" : "Confirm gate stop"}</small>
      </span><ChevronRight size={18}/>
    </button>
    <div className="trip-times">
      <span>{atStand ? "Near" : "Board from"} · {stop.shortName || stop.name}<b>{atStand ? "Time unknown" : time(board)}</b></span>
      <span>Pragati Gate · {atStand ? "if leaving now" : "est."}<b>{time(earliest)} – {time(latest)}</b></span>
    </div>
    {!atStand && margin > 0 && <div className="trip-margin"><GraduationCap size={16}/> {margin} min before class at the later estimate</div>}
    {backup && <button className="trip-backup" onClick={() => select(backup.bus)}>
      Backup · {backup.bus.plate} · {Math.round((backup.board-board)/60000)} min later{backup.risk ? " · May be late" : ""} ›
    </button>}
  </section>;
}
