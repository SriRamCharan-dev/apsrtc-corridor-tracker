const minute = 60000;
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit"
});
export const time = ms => clock.format(ms);

export function planCommute(data, buses, now, classTime) {
  if (data?.mode !== "morning" || !/^\d\d:\d\d$/.test(classTime)) return null;
  const issued = Date.parse(data.generatedAt);
  const local = new Date(now + 330 * minute);
  if (!Number.isFinite(issued) || now - issued > 90000 || issued - now > minute ||
      local.getUTCHours() >= 12) return null;
  const start = Date.parse(local.toISOString().slice(0,10) + "T" + classTime + ":00+05:30");
  if (!(start > now)) return null;
  const choices = [];
  for (const bus of buses) {
    if (!bus.collegeEta || bus.freshness !== "live" || bus.isStale ||
        bus.boardingCheck?.stopsAtYou !== "yes" ||
        ["FULL","NOT_ACCEPTING_PASSENGERS"].includes(bus.occupancy?.status)) continue;
    const board = issued + bus.etaLowMins * minute;
    const leave = board - data.walkMins * minute;
    const atStand = data.boardingStop.km === 0 && bus.corridorKm === 0 &&
      bus.etaLowMins === 0 && bus.speedKmh != null && bus.speedKmh < 5;
    if (!atStand && (leave < now || bus.corridorKm > data.boardingStop.km)) continue;
    const earliest = issued + bus.collegeEta.low * minute;
    const latest = issued + bus.collegeEta.high * minute;
    const margin = Math.floor((start - latest) / minute);
    const risk = margin > 0 ? 0 : earliest >= start ? 2 : 1;
    const level = bus.occupancy?.level;
    choices.push({ atStand, bus, board, leave, earliest, latest, margin, risk,
      crowd: level >= 0 ? level : 2.5 });
  }
  // Prefer safer arrival windows. Within the same risk, give seating a small weight.
  choices.sort((a,b) => a.risk - b.risk ||
    (a.latest - b.latest) / minute + a.crowd - b.crowd || a.board - b.board);
  const best = choices[0];
  if (!best) return null;
  const backup = choices.filter(c => c.bus.plate !== best.bus.plate && c.board > best.board)
    .sort((a,b) => a.board - b.board)[0];
  return { ...best, start, backup, leaveIn: Math.floor((best.leave - now) / minute) };
}
