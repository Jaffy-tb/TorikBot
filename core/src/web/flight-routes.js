// Settings → General → Flying: whether bots may fly, what was found out about this server, trying it now.
const flight = require("../bot/flight");
const SAID = { off: "off", permission: "only where the server gives bots permission", try: "also where the server just lets it happen" };

function register(app, { bots, io, log }) {
  const find = bot => bots.list().find(b => bots.get(b.id)?.getBot?.() === bot) || null;
  const payload = () => ({ ...flight.status(bot => find(bot)?.name || null), names: bots.list().filter(b => b.state?.status === "online").map(b => ({ id: b.id, name: b.name })) });
  const fail = (res, e) => res.status(e.status || 400).json({ error: e.message });
  app.get("/api/settings/flight", (req, res) => res.json(payload()));
  app.put("/api/settings/flight", (req, res) => {
    try { const c = flight.permit.choose(String(req.body?.choice || ""), req.body?.bots), o = flight.permit.only(); log("info", `Flying: ${SAID[c]}${o ? ` (only bot ${o.join(", ")})` : ""}`); res.json(payload()); } catch (e) { fail(res, e); }
  });
  app.post("/api/settings/flight/forget", (req, res) => { flight.permit.forget(); log("info", "Flying: what was found out about this server is forgotten"); res.json(payload()); });
  // One bot tries it now, wherever it stands. Answers when it knows.
  app.post("/api/settings/flight/test", async (req, res) => {
    try {
      if (flight.permit.choice() !== "try") throw new Error("Choose “Also try it” first.");
      const bot = bots.get(Number(req.body?.id))?.getBot?.(), f = bot && flight.of(bot);
      if (!f) throw new Error("That bot isn't online.");
      if (!flight.permit.includes(req.body.id)) throw new Error("Flying is only switched on for other bots.");
      const r = await f.test({ anywhere: true });
      res.json({ ...payload(), ...r });
    } catch (e) { fail(res, e); }
  });
  let t = null;
  flight.permit.events.on("change", () => { if (t) return; t = setTimeout(() => { t = null; io.emit("flight", payload()); }, 500); t.unref?.(); });
  const since = new Map();   // when each was first seen online
  flight.watchBots(bot => {
    const b = find(bot); if (b?.state?.status !== "online") { since.delete(bot); return false; }
    if (!since.has(bot)) { for (const k of since.keys()) if (!flight.of(k)) since.delete(k); since.set(bot, Date.now()); }
    return Date.now() - since.get(bot) > 30000;
  });
}
module.exports = { register };
