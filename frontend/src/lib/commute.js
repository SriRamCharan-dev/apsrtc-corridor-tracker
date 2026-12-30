const minute = 60000;
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit"
});
export const time = ms => clock.format(ms);

export function planCommute(data, buses, now, classTime) {
  const evening = data?.mode === "evening";
  if (!evening && (data?.mode !== "morning" || !/^\d\d:\d\d$/.test(classTime))) return null;
  const issued = Date.parse(data.generatedAt);
  const local = new Date(now + 330 * minute);
  if (!Number.isFinite(issued) || now - issued > 90000 || issued - now > minute ||
      (!evening && local.getUTCHours() >= 12)) return null;
  const start = evening ? null : Date.parse(local.toISOString().slice(0,10) + "T" + classTime + ":00+05:30");
  if (!evening && !(start > now)) return null;
  const choices = [];
  for (const bus of buses) {
    const eta = evening ? bus.homeEta : bus.collegeEta;
    if (!eta || bus.freshness !== "live" || bus.isStale ||
        bus.boardingCheck?.stopsAtYou !== "yes" ||
        ["FULL","NOT_ACCEPTING_PASSENGERS"].includes(bus.occupancy?.status)) continue;
    const board = issued + bus.etaLowMins * minute;
    const leave = board - data.walkMins * minute;
    const atStand = !evening && data.boardingStop.km === 0 && Math.abs(bus.corridorKm) <= 0.2 &&
      bus.etaLowMins === 0 && bus.speedKmh != null && bus.speedKmh < 5;
    const passed = evening ? bus.corridorKm < data.boardingStop.km : bus.corridorKm > data.boardingStop.km;
    if (!atStand && (leave < now || passed)) continue;
    const earliest = issued + eta.low * minute;
    const latest = issued + eta.high * minute;
    const margin = evening ? null : Math.floor((start - latest) / minute);
    const risk = evening ? 0 : margin > 0 ? 0 : earliest >= start ? 2 : 1;
    const level = bus.occupancy?.level;
    choices.push({ confirmed: bus.boardingCheck.destStatus === "exact", atStand, bus, board, leave, earliest, latest, margin, risk,
      crowd: level >= 0 ? level : 2.5 });
  }
  // Prefer safer arrival windows. Within the same risk, give seating a small weight.
  choices.sort((a,b) => a.risk - b.risk ||
    (evening ? 15 * (Number(b.confirmed) - Number(a.confirmed)) : 0) +
    (a.latest - b.latest) / minute + a.crowd - b.crowd || a.board - b.board);
  const best = choices[0];
  if (!best) return null;
  const backup = choices.filter(c => c.bus.plate !== best.bus.plate && c.board > best.board)
    .sort((a,b) => a.board - b.board)[0];
  return { ...best, evening, destination: data.destinationStop?.shortName, start, backup, leaveIn: Math.floor((best.leave - now) / minute) };
}
