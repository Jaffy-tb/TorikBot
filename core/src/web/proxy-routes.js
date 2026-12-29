// Settings → Proxies (bot/proxies.js), for the programs without VPN containers. User names and
// passwords go in, never out.
const proxies = require("../bot/proxies");

function register(app, { bots, io, log }) {
  if (!proxies.enabled()) return;
  proxies.start(() => bots.list().map(b => ({ id: b.id, name: b.name, vpn: b.vpn, enabled: b.state?.enabled, vpnActive: b.state?.vpnActive })));
  const answer = fn => async (req, res) => {
    try { const extra = await fn(req.body || {}, req); io.emit("bots-changed"); res.json({ ...proxies.view(), ...extra }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  };
  // Bots whose way to the server is gone or was just allowed: they connect again, or say what they wait for.
  const again = which => { for (const b of bots.list()) if (b.state?.enabled && which(b)) { const s = bots.get(b.id); s.stop(); s.start(); } };
  const count = n => `${n} ${n === 1 ? "proxy" : "proxies"}`;
  app.get("/api/settings/proxies", (req, res) => res.json(proxies.view()));
  app.post("/api/settings/proxies", answer(b => { proxies.add(b); log("info", "Proxy added"); }));
  app.post("/api/settings/proxies/paste", answer(b => { const result = proxies.addMany(b.text, { free: !!b.free }); log("info", `${count(result.added)} added`); return { result }; }));
  app.post("/api/settings/proxies/import", answer(async b => { const result = await proxies.importFrom(b.url, { free: b.free !== false }); log("info", `${count(result.added)} imported from a list`); return { result }; }));
  app.post("/api/settings/proxies/check", answer(b => { proxies.check(b.id ? [Number(b.id)] : null); }));
  app.delete("/api/settings/proxies/dead", answer(() => { const removed = proxies.removeDead(); log("info", `${count(removed)} that didn't work removed`); return { removed }; }));
  app.delete("/api/settings/proxies/:id", answer((b, req) => {
    const p = proxies.find(req.params.id); if (!p) throw new Error("That proxy is no longer in the list.");
    proxies.remove(p.id); log("info", "Proxy removed"); again(x => x.vpn === `proxy:${p.id}` || (proxies.owns(x.vpn) && x.state.vpnActive === p.name));
  }));
  app.put("/api/settings/proxies/policy", answer(b => { proxies.setPolicy(b); const p = proxies.getPolicy(); log("info", `Bots per proxy: ${p.perProxy || "no limit"}`); }));
  app.put("/api/settings/proxies/free", answer(b => {
    const using = new Set(bots.list().filter(x => proxies.isFree(x.vpn)).map(x => x.id));
    proxies.setFree({ on: b.on === true, agreed: b.agreed === true });
    if (b.on === true) proxies.findFree().catch(e => log("warn", `Free proxies: ${e.message}`)); else again(x => using.has(x.id));
  }));
  app.post("/api/settings/proxies/free/find", answer(async () => { await proxies.findFree(); }));
  // A login password only this bot has, for bots that go through a free proxy.
  app.post("/api/bots/:id/own-password", answer(async (b, req) => ({ password: await bots.ownPassword(Number(req.params.id)) })));
}
module.exports = { register };
