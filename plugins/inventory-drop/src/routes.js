function mount(router, { settings, start, sendHome, dumpAll, cancelDumpAll, queue, jobOf, jobLabels = () => ({}), running, live, bots }) {
  const view = () => ({
    config: settings.config(),
    trustedPlugin: settings.hasTrustedPlugin(),
    dumpAll: queue(),
    jobLabels: jobLabels(),
    bots: bots.list().map(b => ({
      id: b.id, name: b.name, storageBot: b.storageBot, job: jobOf(b.id), status: b.state?.status || "offline",
      inWorld: !!live.get(b.id)?.entity, running: running.get(b.id) || null,
      inventory: live.get(b.id)?.entity ? live.get(b.id).inventory.items().map(i => ({ name: i.name, label: i.displayName || i.name, count: i.count })) : [],
      items: live.get(b.id)?.entity ? live.get(b.id).inventory.items().reduce((n, i) => n + i.count, 0) : null
    }))
  });
  router.get("/inventory-drop", (req, res) => res.json(view()));
  // Every item id the game knows (from any connected bot), for the keep-list picker.
  router.get("/inventory-drop/items", (req, res) => {
    const bot = bots.list().map(b => live.get(b.id)).find(b => b?.registry?.itemsArray);
    res.json({ items: bot ? bot.registry.itemsArray.map(i => ({ name: i.name, label: i.displayName })) : [] });
  });
  // Dump all bots, one at a time (registered before /:id so "dump-all" isn't read as an id).
  router.post("/inventory-drop/dump-all", (req, res) => {
    try { res.json({ ...dumpAll(), ...view() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  router.post("/inventory-drop/dump-all/cancel", (req, res) => {
    try { res.json({ ...cancelDumpAll(), ...view() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  router.post("/inventory-drop/:id/home", (req, res) => {
    try { res.json({ ...sendHome(Number(req.params.id)), ...view() }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // The bot's current block position, for "use this bot's position" as the home spot.
  router.get("/inventory-drop/:id/position", (req, res) => {
    const bot = live.get(Number(req.params.id));
    if (!bot?.entity) return res.status(409).json({ error: "That bot isn't in game" });
    const p = bot.entity.position.floored(); res.json({ x: p.x, y: p.y, z: p.z });
  });
  router.post("/inventory-drop/:id", (req, res) => {
    try { res.json({ ...start(Number(req.params.id), { mode: req.body?.mode }), ...view() }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  router.put("/inventory-drop/config", (req, res) => {
    try { settings.setConfig(req.body || {}); res.json(view()); } catch (e) { res.status(400).json({ error: e.message }); }
  });
}
module.exports = { mount };
