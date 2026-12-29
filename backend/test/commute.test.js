import test from "node:test";
import assert from "node:assert/strict";
import {planCommute} from "../../frontend/src/lib/commute.js";
import {buildCorridorResponse} from "../src/corridorEngine.js";
import {getCorridorIndex} from "../../api/_lib/feedCache.js";

const now = Date.parse("2026-12-29T08:00:00+05:30");
const data = {mode:"morning",generatedAt:new Date(now).toISOString(),walkMins:5,boardingStop:{km:10}};
const bus = {plate:"A",corridorKm:3,etaLowMins:12,collegeEta:{low:43,high:47},
  boardingCheck:{stopsAtYou:"yes"},freshness:"live"};
const plan = (buses,start="09:00")=>planCommute(data,buses,now,start);

test("morning timing, class margin and distinct backup",()=>{
  const result=plan([bus,bus,{...bus,plate:"B",etaLowMins:21,collegeEta:{low:52,high:56}}]);
  assert.equal(result.leaveIn,7);
  assert.equal(result.margin,13);
  assert.equal(result.backup.bus.plate,"B");
  assert.equal(plan([bus],"08:45").risk,1);
  assert.equal(plan([bus],"08:30").risk,2);
  assert.equal(plan([bus],"07:59"),null);
});
test("reject unreachable, stale, skipping and full buses",()=>{
  for(const patch of [{etaLowMins:4},{freshness:"stale"},{boardingCheck:{stopsAtYou:"no"}},
    {occupancy:{status:"FULL"}},{collegeEta:null}]) assert.equal(plan([{...bus,...patch}]),null);
  assert.equal(planCommute(data,[bus],now+120000,"09:00"),null);
});
test("engine provides gate estimate after boarding and handles terminal uncertainty",()=>{
  const live={plate:"T",direction:"eastbound",tripMatched:true,stopsAtGate:true,
    serviceCategory:"local",effectiveSpeedKmh:36,speedKmh:0,gpsTimestamp:now/1000,corridorKm:0};
  const response=stopId=>buildCorridorResponse({buses:[live]},getCorridorIndex(),{mode:"morning",stopId},now/1000);
  const stand=response("13121");
  assert.equal(planCommute(stand,stand.buses,now,"09:00").atStand,true);
  const mid=response("12491");
  assert.ok(mid.buses[0].collegeEta.low>mid.buses[0].etaHighMins);
  assert.equal(response("surampalem-pragati").buses[0].collegeEta,null);
});
