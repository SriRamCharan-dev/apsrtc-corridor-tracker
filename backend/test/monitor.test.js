import test from "node:test";
import assert from "node:assert/strict";
import { measure, approaching } from "../src/monitor.js";
import { getCorridorIndex } from "../../api/_lib/feedCache.js";

const index = getCorridorIndex();
const stop = index.stops.find(s => s.id === "surampalem-pragati");
const bus = { plate:"TEST", tripId:"1", direction:"eastbound", tripMatched:true,
  stopsAtGate:true, effectiveSpeedKmh:36, speedSource:"gps", stopSequence:[],
  gpsTimestamp:1000, corridorKm:stop.km-2.5, etaLowMins:5, boardingCheck:{stopsAtYou:"yes"} };

test("alert requires fresh approaching bus and eligible stop", () => {
  assert.ok(approaching(bus,stop,1000));
  for (const patch of [{gpsTimestamp:900},{etaLowMins:6},{corridorKm:stop.km+1},{boardingCheck:{stopsAtYou:"no"}}])
    assert.ok(!approaching({...bus,...patch},stop,1000));
});

function sample(state, t, km) {
  return measure(state,{buses:[{...bus,gpsTimestamp:t,corridorKm:stop.km-km}]},index,t);
}
test("freeze forecast, interpolate crossing and score once", () => {
  const state = sample({},1000,2.5);
  const forecast = Object.values(state.pending).find(p=>p.stop.km===stop.km);
  assert.ok(forecast);
  for (const [t,d] of [[1060,2],[1120,1.5],[1180,1],[1240,.5],[1300,-.5],[1300,-.5]]) sample(state,t,d);
  assert.equal(state.report.count,1);
  assert.equal(state.report.absoluteSeconds,Math.abs(forecast.predicted-1270));
});
test("reject long GPS gaps", () => {
  const state = sample({},1000,2.5);
  sample(state,1200,-.1);
  assert.equal(state.report.count,0);
});
