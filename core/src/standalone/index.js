// Lets each plugin work without the others. A plugin asks TorikBotShared for storage, homeDump
// and combat; when the plugin that normally answers isn't installed or is switched off, core
// answers with a small version: Your chests (chests.js), a trip home to drop items off
// (home-trip.js) and hitting mobs at a farm (fighting.js). With those plugins on, nothing here runs.
const { create: createChests, settingsOf } = require("./chests");
const createTrip = require("./home-trip").create;
const createFighting = require("./fighting").create;

// uses(name): is that plugin installed and switched on? One that is on but failed to load still
// counts: its error belongs on the Plugins page, not hidden behind a stand-in.
function start({ db, bots, goals, log, uses, shared = globalThis.TorikBotShared }) {
  const on = { chests: !uses("storage"), trip: !uses("inventory-drop"), fighting: !uses("combat") };
  let chests = null, fighting = null;
  if (on.chests) { chests = createChests({ db, bots, goals, log }); shared.storage = chests.api; }
  const settings = settingsOf(db);
  if (on.trip) shared.homeDump = createTrip({ db, goals, shared: () => shared, config: settings.get });
  if (on.fighting) { fighting = createFighting({ botOf: id => bots.get(id)?.getBot?.() || null }); shared.combat = fighting; }
  return { on, chests, settings, stop() { chests?.stop(); fighting?.stop(); } };
}

// Routes of the Your chests page. With storage on and Drop inventory off, only its "Going home" part.
function routes(app, { chests, on, settings, bots, log }) {
  if (!chests && !on.trip) return;
  const wrap = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const looks = new Map();   // bot id -> last "Look inside now"
  const view = () => ({ picks: on.chests, chests: !chests ? [] : chests.list().map(c => ({ id: c.id, name: c.detected_name || c.name, x: c.x, y: c.y, z: c.z, use: c.use, used: c.used, slots: c.slot_count, lookedAt: c.last_scanned_at })),
    config: settings.get(), homeTrip: on.trip, looks: Object.fromEntries(looks),
    bots: bots.list().map(b => ({ id: b.id, name: b.name, online: !!bots.get(b.id)?.getBot?.()?.entity })) });
  const botOf = id => { const bot = bots.get(Number(id))?.getBot?.(); if (!bot?.entity) throw fail(409, "That bot isn't in the game right now"); return bot; };
  app.get("/api/your-chests", wrap(() => view()));
  app.put("/api/your-chests/config", wrap(req => { settings.set(req.body || {}); return view(); }));
  if (!chests) return;
  app.post("/api/your-chests", wrap(req => {
    const list = Array.isArray(req.body?.chests) ? req.body.chests.slice(0, 200) : [req.body || {}];
    for (const c of list) chests.add(c);
    return view();
  }));
  app.get("/api/your-chests/near", wrap(req => ({ found: chests.findNear(botOf(req.query.bot), req.query.radius) })));
  app.post("/api/your-chests/look", wrap(req => {
    const id = Number(req.body?.bot), bot = botOf(id);
    if (looks.get(id)?.running) throw fail(409, "That bot is already looking");
    const jobs = Object.values(globalThis.TorikBotShared?.jobs || {}).filter(j => { try { return j.has(id); } catch { return false; } });
    if (jobs.length) throw fail(409, `That bot is busy (${jobs.map(j => j.label).filter(Boolean).join(", ") || "working"}). It looks into the chests by itself when its job needs them`);
    if (!chests.list().length) throw fail(400, "Add a chest first");
    const run = { running: true, looked: 0, problems: [] }; looks.set(id, run);
    chests.refresh(bot, { maxAgeMs: 0, all: true }).then(r => Object.assign(run, r), e => { run.problems = [e.message]; })
      .finally(() => { run.running = false; log("info", `Your chests: looked into ${run.looked}${run.problems.length ? `; ${run.problems.join("; ")}` : ""}`); });
    return view();
  }));
  app.get("/api/your-chests/:id/items", wrap(req => ({ items: chests.contents(Number(req.params.id)) })));
  app.put("/api/your-chests/:id", wrap(req => { chests.setUse(Number(req.params.id), req.body?.use); return view(); }));
  app.delete("/api/your-chests/:id", wrap(req => { chests.remove(Number(req.params.id)); return view(); }));
}
module.exports = { start, routes };
