// Deploy separately as a scheduled Cloudflare Worker with a one-minute trigger.
export default {
  async scheduled(_event, env) {
    const res = await fetch(new URL("/api/monitor", env.APP_ORIGIN), {
      method: "POST", redirect: "error",
      headers: {Authorization: "Bearer " + env.CRON_SECRET}
    });
    if (!res.ok) throw Error("Monitor returned HTTP " + res.status);
  }
};
