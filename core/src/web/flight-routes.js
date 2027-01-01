// Settings → General → Flying: whether bots may fly, what was found out about this server, trying it now;
// and long trips with an elytra.
const flight = require("../bot/flight"), elytra = require("../bot/elytra");
const SAID = { off: "off", permission: "only where the server gives bots permission", try: "also where the server just lets it happen" };

function register(app, { bots, io, log }) {
  const find = bot => bots.list().find(b => bots.get(b.id)?.getBot?.() === bot) || null;
  // Every bot that is online. One in another thread shows zeros here; threads/web.js puts in what its own thread says.
  const online = (s, none) => {
    const by = new Map(s.bots.map(b => [b.name, b])), names = bots.list().filter(b => b.state?.status === "online").map(b => ({ id: b.id, name: b.name }));
    return { ...s, names, bots: names.map(b => ({ ...none, ...by.get(b.name), ...b })) };
  };
  const nameOf = bot => find(bot)?.name || null;
  const payload = () => online(flight.status(nameOf), { ability: false, flying: false, flights: 0, blocks: 0, pulls: 0, saved: 0 });
  const glides = () => online(elytra.status(nameOf), { flying: false, why: null, flights: 0, blocks: 0, rockets: 0 });
  const fail = (res, e) => res.status(e.status || 400).json({ error: e.message });
  app.get("/api/settings/flight", (req, res) => res.json(payload()));
  app.put("/api/settings/flight", (req, res) => {
    try {
      const { choice, bots: ids, saves, hours } = req.body || {}, p = flight.permit, c = p.choose(String(choice || ""), ids, { saves, hours });
      const who = l => l.length ? `only bot ${l.join(", ")}` : "no bot", more = c === "off" ? [] : [p.only() && `flying around: ${who(p.only())}`, p.saves() && `saving themselves: ${who(p.saves())}`, p.until() && `flying around ends at ${new Date(p.until()).toISOString()}`].filter(Boolean);
      log("info", `Flying: ${SAID[c]}${more.length ? ` (${more.join("; ")})` : ""}`); res.json(payload());
    } catch (e) { fail(res, e); }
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
  // Long trips with an elytra: { on, bots } (bots: only these; left out: all).
  app.get("/api/settings/elytra", (req, res) => res.json(glides()));
  app.put("/api/settings/elytra", (req, res) => {
    try {
      const { on, bots: ids } = req.body || {}; elytra.settings.choose({ on, bots: ids }); const only = elytra.settings.load().bots;
      log("info", `Long trips with an elytra: ${on ? "on" : "off"}${on && only ? ` (${only.length ? `only bot ${only.join(", ")}` : "no bot"})` : ""}`); res.json(glides());
    } catch (e) { fail(res, e); }
  });
  const tell = (events, name, say) => { let t = null; events.on("change", () => { if (t) return; t = setTimeout(() => { t = null; io.emit(name, say()); }, 500); t.unref?.(); }); };
  tell(flight.permit.events, "flight", payload); tell(elytra.settings.events, "elytra", glides);
  const since = new Map();   // when each was first seen online
  flight.watchBots(bot => {
    const b = find(bot); if (b?.state?.status !== "online") { since.delete(bot); return false; }
    if (!since.has(bot)) { for (const k of since.keys()) if (!flight.of(k)) since.delete(k); since.set(bot, Date.now()); }
    return Date.now() - since.get(bot) > 30000;
  });
}
module.exports = { register };
