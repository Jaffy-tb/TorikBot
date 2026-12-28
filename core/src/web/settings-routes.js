// Settings → VPN: server address, bots per VPN, log in / log out times, and VPNs
// made from Windscribe locations. Credentials go in, never out.
const vpn = require("../bot/vpn");
const serverAddress = require("../bot/server-address");
const owner = require("../bot/owner");
const envImport = require("../system/env-import");
const vpnPolicy = require("../bot/vpn-policy");
const schedule = require("../bot/schedule");
const profiles = require("../system/vpn-profiles");

function register(app, { bots, io, auth, log }) {
  const fail = (res, e, code = 400) => res.status(code).json({ error: e.message });
  const needPassword = (req, res, next) => auth.enabled ? next() : res.status(403).json({ error: "Set DASHBOARD_PASSWORD in .env first. Adding VPNs writes files on your server and holds your VPN login, so it is only allowed when the dashboard has a password." });
  const usage = () => {
    const counts = {};
    for (const b of bots.list()) { const v = b.state?.vpnActive; if (v) (counts[v] || (counts[v] = [])).push(b.name); }
    return counts;
  };
  const payload = () => {
    const sched = schedule.get();
    return {
      server: serverAddress.get(), owner: owner.get(),
      envLeftovers: envImport.leftovers({ auth, botCount: bots.list().length }),
      policy: vpnPolicy.get(),
      schedule: sched, nextRuns: schedule.nextRuns(Date.now(), sched),
      windscribe: { hasCredentials: profiles.hasCredentials() },
      folder: profiles.folderState(), profiles: profiles.profiles(), usage: usage(),
      vpns: vpn.list().map(v => v.name), auth: auth.enabled,
      bots: bots.list().map(b => ({ id: b.id, name: b.name, vpn: b.vpn }))
    };
  };
  app.get("/api/settings/vpn", (req, res) => res.json(payload()));
  app.put("/api/settings/server", (req, res) => {
    try { serverAddress.set(req.body || {}); log("info", "Minecraft server address changed; bots use it on their next connection");
      // Bots that were waiting for an address join now, one at a time.
      const waiting = bots.list().filter(b => b.state?.status === "needs_configuration");
      for (const b of waiting) bots.get(b.id).stop();
      if (waiting.length) bots.autoStart().catch(e => log("warn", `Bots did not start: ${e.message}`));
      res.json(payload()); } catch (e) { fail(res, e); }
  });
  app.put("/api/settings/owner", (req, res) => {
    try { owner.set(req.body?.owner); log("info", "Bot owner changed"); res.json(payload()); } catch (e) { fail(res, e); }
  });
  app.put("/api/settings/vpn-policy", (req, res) => {
    try { const p = vpnPolicy.set(req.body || {}); log("info", `Bots per VPN: ${p.perVpn || "no limit"}${p.perVpn ? (p.overflow ? ", overflow allowed" : ", no overflow") : ""}`); res.json(payload()); } catch (e) { fail(res, e); }
  });
  app.put("/api/settings/schedule", (req, res) => {
    try { const s = schedule.set(req.body || {}, { botIds: bots.list().map(b => b.id) }); log("info", `Login schedule ${s.enabled ? "on" : "off"}: ${s.rules.length} rule(s), ${s.timezone}`); res.json(payload()); } catch (e) { fail(res, e); }
  });
  // Windscribe OpenVPN login: write-only.
  app.put("/api/settings/windscribe", needPassword, (req, res) => {
    try { const r = profiles.setCredentials(req.body || {}); log("info", `Windscribe OpenVPN login saved${r.updated ? `; updated ${r.updated} VPN(s), apply to restart them` : ""}`); res.json({ ...payload(), updated: r.updated }); } catch (e) { fail(res, e); }
  });
  app.delete("/api/settings/windscribe", needPassword, (req, res) => { profiles.clearCredentials(); log("info", "Windscribe OpenVPN login removed from TorikBot (existing VPN folders keep theirs)"); res.json(payload()); });
  app.get("/api/settings/windscribe/locations", async (req, res) => {
    try { res.json(await profiles.locations({ refresh: !!req.query.refresh })); } catch (e) { fail(res, e, 500); }
  });
  app.post("/api/settings/vpn-profiles", needPassword, async (req, res) => {
    try { const p = await profiles.addWindscribe(req.body || {}); log("info", `VPN ${p.name} added (Windscribe ${p.city ? p.city + ", " : ""}${p.region}, ${p.protocol.toUpperCase()})`); res.json({ ...payload(), added: p }); } catch (e) { fail(res, e); }
  });
  app.delete("/api/settings/vpn-profiles/:name", needPassword, (req, res) => {
    try { profiles.remove(req.params.name); log("info", `VPN ${req.params.name} removed; apply to stop its container`); res.json(payload()); } catch (e) { fail(res, e); }
  });
  app.post("/api/settings/vpn-apply", needPassword, (req, res) => {
    try { profiles.requestApply(); log("info", "Asked the server to start/stop VPN containers (vpn/apply.sh)"); res.json(payload()); } catch (e) { fail(res, e); }
  });
  schedule.start(bots);
  // VPN list changes (active.txt rewritten by apply.sh): refresh the dashboards.
  let lastNames = vpn.list().map(v => v.name).join(",");
  setInterval(() => { const now = vpn.list().map(v => v.name).join(","); if (now !== lastNames) { lastNames = now; log("info", `VPNs now available: ${now || "none"}`); io.emit("bots-changed"); } }, 5000).unref();
}
module.exports = { register };
