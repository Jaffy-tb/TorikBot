function mount(router, store, syncBots = () => {}) {
  router.get("/trusted-players", (req, res) => { syncBots(); res.json({ players: store.list(), config: store.config() }); });
  router.post("/trusted-players", (req, res) => { try { res.json({ players: store.add(req.body?.name, req.body?.note), config: store.config() }); } catch (e) { res.status(400).json({ error: e.message }); } });
  router.delete("/trusted-players/:name", (req, res) => res.json({ players: store.remove(req.params.name), config: store.config() }));
  router.put("/trusted-players/config", (req, res) => { try { const config = store.setConfig(req.body || {}); syncBots(); res.json({ players: store.list(), config }); } catch (e) { res.status(400).json({ error: e.message }); } });
}
module.exports = { mount };
