import { useEffect, useState } from "react";
import { apiUrl } from "../lib/api";

async function request(body) {
  const res = await fetch(apiUrl("/api/monitor"), body ? {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  } : {cache:"no-store"});
  if (!res.ok) throw Error("Monitoring unavailable");
  return res.json();
}

function useMonitor() {
  const [info,setInfo] = useState(null);
  useEffect(() => {
    request().then(data => setInfo({...data, checked:Date.now()})).catch(() => setInfo({offline:true}));
  },[]);
  return info;
}

export function Accuracy() {
  const info = useMonitor();
  const r = info?.report;
  return <section className="monitor">
    <strong>ETA accuracy · ADB Road</strong>
    {!info ? "Loading…" : info.offline ? "Report unavailable" : !r?.count ?
      "Waiting for eligible GPS crossings." :
      <span>{r.count} crossings · {(r.absoluteSeconds/r.count/60).toFixed(1)} min mean absolute error · {Math.round(100*r.within120/r.count)}% within 2 min</span>}
    <small>First 4–6 min forecast vs GPS crossing at preset stops. A crossing does not confirm boarding.</small>
    {r && <small>Last check {new Date(r.updated).toLocaleString()}</small>}
  </section>;
}

export function Alert({bus,stop}) {
  const info = useMonitor();
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);
  const [watch,setWatch] = useState(() => JSON.parse(localStorage.getItem("adbWatch") || "null"));
  useEffect(() => {
    if (watch) request({id:watch.id,status:true}).then(({active}) => {
      if (!active) setWatch(null);
    }).catch(() => {});
  },[watch]);
  async function update(cancel) {
    setBusy(true);
    setMessage("");
    try {
      const id = watch?.id || crypto.randomUUID();
      if (cancel) {
        await request({id,cancel:true});
        setWatch(null);
        localStorage.removeItem("adbWatch");
        return;
      }
      if (await Notification.requestPermission() !== "granted") {
        setMessage("Allow notifications in browser settings to receive alerts.");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription() ||
        await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:info.key});
      const mode = bus.direction === "eastbound" ? "morning" : "evening";
      const {until} = await request({id,sub,mode,stopId:stop.id,plate:bus.plate,trip:bus.tripId || bus.id});
      const next = {id,label:bus.plate+" · "+stop.shortName,until};
      localStorage.setItem("adbWatch",JSON.stringify(next));
      setWatch(next);
    } catch { setMessage("Could not update the alert. Check your connection and notification settings."); }
    finally { setBusy(false); }
  }
  const reason = !stop?.isPreset ? "Choose a preset stop for alerts." :
    bus.boardingCheck?.stopsAtYou === "no" ? "This bus skips your stop." :
    !("PushManager" in window && "Notification" in window && "serviceWorker" in navigator) ?
    "Web Push unavailable. On iPhone, open from the Home Screen." :
    !info ? "Checking alerts…" : !info.key || !info.report || info.checked-Date.parse(info.report.updated)>180000 ?
    "Alert service unavailable." : "";
  return <section className="monitor">
    <strong>Approach alert</strong>
    {watch && <span>{watch.label} · until {new Date(watch.until*1000).toLocaleTimeString()}
      <button className="icon-btn" disabled={busy} onClick={() => update(true)} aria-label="Cancel alert">×</button></span>}
    {reason || <>
      <small>Checks every 2 min. One push when the earliest ETA is 5 min or less. Saves this trip, preset stop and push subscription for this 2-hour watch.</small>
      <button className="btn-primary" disabled={busy} onClick={() => update(false)}>
        {watch ? "Replace alert" : "Notify me"} · {bus.plate}
      </button>
    </>}
    <span role="status">{message}</span>
  </section>;
}
