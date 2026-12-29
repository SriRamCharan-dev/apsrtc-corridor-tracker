import * as webpush from "web-push";
import { getCorridorIndex, getCorridorSnapshot } from "./_lib/feedCache.js";
import { measure, approaching } from "../backend/src/monitor.js";
import { buildCorridorResponse } from "../backend/src/corridorEngine.js";

const env = process.env;
async function redis(...command) {
  const response = await fetch(env.UPSTASH_REDIS_REST_URL, {
    method: "POST", headers: { Authorization: "Bearer " + env.UPSTASH_REDIS_REST_TOKEN },
    body: JSON.stringify(command), signal: AbortSignal.timeout(4000)
  });
  const data = await response.json();
  if (!response.ok || data.error) throw Error("Storage unavailable");
  return data.result;
}

function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)?push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/.test(url.hostname) &&
      typeof sub.keys.auth === "string" && typeof sub.keys.p256dh === "string" &&
      JSON.stringify(sub).length < 3000;
  } catch { return false; }
}

async function tick() {
  if (!await redis("SET", "adb:lock", "1", "NX", "EX", 25)) return { skipped: true };
  const { snapshot, index } = await getCorridorSnapshot();
  const now = Math.floor(Date.now()/1000);
  const state = measure(JSON.parse(await redis("GET", "adb:state") || "{}"), snapshot, index, now);
  await redis("MSET", "adb:state", JSON.stringify(state), "adb:report", JSON.stringify(state.report));
  const items = await redis("HGETALL", "adb:watches");
  const jobs = [];
  for (let i=0; i<items.length; i+=2) {
    const id = items[i], value = items[i+1];
    const w = JSON.parse(value);
    const remove = () => redis("EVAL", "if redis.call('hget',KEYS[1],ARGV[1]) == ARGV[2] then return redis.call('hdel',KEYS[1],ARGV[1]) end return 0", 1, "adb:watches", id, value);
    if (w.until <= now) { jobs.push(remove()); continue; }
    const { buses, boardingStop } = buildCorridorResponse(snapshot, index, w, now);
    const bus = buses.find(b => b.plate === w.plate && (b.tripId || b.id) === w.trip);
    if (!approaching(bus, boardingStop, now)) continue;
    const payload = JSON.stringify({
      title: bus.plate + " approaching " + boardingStop.shortName,
      body: "ETA " + bus.etaLowMins + "–" + bus.etaHighMins + " min" +
        (bus.boardingCheck.stopsAtYou === "yes" ? "" : " · Stop unconfirmed"),
      tag: id
    });
    jobs.push(webpush.sendNotification(w.sub, payload, {
      TTL: 60, timeout: 4000, urgency: "high",
      vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    }).then(remove, err => {
      if ([404,410].includes(err.statusCode)) return remove();
      throw err;
    }));
  }
  const results = await Promise.allSettled(jobs);
  if (results.some(r => r.status === "rejected")) throw Error("Delivery failed");
  return state.report;
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN || !env.CRON_SECRET)
    return res.status(503).json({error:"Monitoring is not configured"});
  try {
    if (req.method === "GET") {
      const report = JSON.parse(await redis("GET","adb:report") || "null");
      const key = env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT && env.VAPID_PUBLIC_KEY;
      return res.json({ report, key });
    }
    if (req.method !== "POST") return res.status(405).end();
    if (req.headers.authorization === "Bearer " + env.CRON_SECRET) return res.json(await tick());
    const {id, sub, mode, stopId, plate, trip, cancel} = req.body || {};
    if (!req.headers["content-type"]?.startsWith("application/json") || !/^[a-f0-9-]{36}$/.test(id))
      return res.status(400).end();
    if (req.body.status) {
      const watch = JSON.parse(await redis("HGET","adb:watches",id) || "null");
      return res.json({active: Boolean(watch && watch.until > Date.now()/1000)});
    }
    if (cancel) {
      await redis("HDEL","adb:watches",id);
      return res.json({ok:true});
    }
    if (!validSubscription(sub) || !["morning","evening"].includes(mode) ||
        !getCorridorIndex().stops.some(s => s.isPreset && s.id === stopId) ||
        ![trip,plate].every(v => typeof v === "string" && v.length && v.length < 160))
      return res.status(400).end();
    const until = Math.floor(Date.now()/1000)+7200;
    await redis("EVAL","redis.call('hset',KEYS[1],ARGV[1],ARGV[2]) return redis.call('expire',KEYS[1],7500)",1,
      "adb:watches",id,JSON.stringify({sub,mode,stopId,plate,trip,until}));
    return res.json({until});
  } catch {
    return res.status(503).json({error:"Monitoring request failed"});
  }
}
