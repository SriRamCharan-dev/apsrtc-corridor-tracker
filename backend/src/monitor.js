import { buildCorridorResponse } from "./corridorEngine.js";

const identity = b => JSON.stringify([b.plate, b.tripId || b.id, b.direction]);
const fresh = (b, now) => b.gpsTimestamp <= now && now - b.gpsTimestamp <= 90;
const remaining = (b, stop) => (stop.km - b.corridorKm) * (b.direction === "eastbound" ? 1 : -1);

export function measure(state, snapshot, index, now) {
  const pending = state.pending ??= {};
  const report = state.report ??= { count: 0, absoluteSeconds: 0, within120: 0 };
  const vehicles = new Map(snapshot.buses.map(b => [identity(b), b]));
  for (const [key, p] of Object.entries(pending)) {
    const bus = vehicles.get(p.vehicle);
    if (now - p.start > 1800 || now - p.time > 240) {
      delete pending[key];
      continue;
    }
    if (!bus || !fresh(bus, now) || bus.gpsTimestamp <= p.time) continue;
    const distance = remaining(bus, p.stop);
    const dt = bus.gpsTimestamp - p.time;
    const moved = p.distance - distance;
    if (dt > 150 || moved < -0.2 || moved * 3600 > 100 * dt) {
      delete pending[key];
    } else if (distance <= 0) {
      const arrival = p.time + dt * p.distance / moved;
      delete pending[key];
      if (arrival <= p.start) continue;
      const error = Math.abs(arrival - p.predicted);
      report.count++;
      report.absoluteSeconds += error;
      if (error <= 120) report.within120++;
      report.lastArrival = new Date(arrival * 1000).toISOString();
    } else {
      p.time = bus.gpsTimestamp;
      p.distance = distance;
    }
  }

  // Freeze the first eligible forecast so later updates cannot improve its score.
  for (const stop of index.stops.filter(s => s.isPreset)) {
    for (const mode of ["morning", "evening"]) {
      const { buses } = buildCorridorResponse(snapshot, index, { mode, stopId: stop.id }, now);
      for (const b of buses) {
        if (!fresh(b, now) || b.boardingCheck.stopsAtYou !== "yes" ||
            b.etaMidMins < 4 || b.etaMidMins > 6 || remaining(b, stop) <= 0) continue;
        const vehicle = identity(b);
        pending[JSON.stringify([vehicle, stop.id])] ??= {
          vehicle, stop: { km: stop.km }, time: b.gpsTimestamp, distance: remaining(b, stop),
          start: now, predicted: now + b.etaMidMins * 60
        };
      }
    }
  }
  report.updated = new Date(now * 1000).toISOString();
  return state;
}

export function approaching(b, stop, now) {
  return b && fresh(b, now) && b.boardingCheck.stopsAtYou !== "no" &&
    remaining(b, stop) > 0 && b.etaLowMins <= 5;
}
