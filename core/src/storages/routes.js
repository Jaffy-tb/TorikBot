// Dashboard routes about storages themselves (what is in one goes through its own router).
function register(app, { storages, bots, log }) {
  const list = () => ({ storages: storages.list(), main: { storageBotId: bots.storageBotId() } });
  const wrap = fn => (req, res) => { try { fn(req); res.json(list()); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
  app.get("/api/storages", (req, res) => res.json(list()));
  app.patch("/api/storages/:id", wrap(req => {
    if (req.body?.name !== undefined) storages.rename(req.params.id, req.body.name);
    if (req.body?.storageBotId != null) storages.setStorageBot(req.params.id, req.body.storageBotId);
  }));
  app.delete("/api/storages/:id", wrap(req => storages.remove(req.params.id)));
  // Which storage a bot belongs to: a storage's number, or "main".
  app.put("/api/bots/:id/storage-of", wrap(req => {
    const id = Number(req.params.id); if (!bots.get(id)) throw Object.assign(new Error("No such bot"), { status: 404 });
    // Work for the main storage ends first: nothing may carry on with chests that aren't the bot's any more.
    const jobs = Object.entries(globalThis.TorikBotShared?.jobs || {}).filter(([k, j]) => { try { return !["storage", "building"].includes(k) && j?.has?.(id); } catch { return false; } }).map(([k, j]) => j.label || k);
    if (jobs.length && String(storages.idOf(id) ?? "main") !== String(req.body?.storage)) throw Object.assign(new Error(`Stop its job first (${jobs.join(", ")}), then change its storage.`), { status: 409 });
    if (req.body?.storage === "main") storages.leave(id);
    else if (!storages.join(req.body?.storage, [id]).length && storages.idOf(id) !== Number(req.body?.storage)) throw new Error("The main storage's bots can't move. Give their storage work to another bot first.");
    log("info", `${bots.get(id).account.name} now uses ${storages.list().find(s => s.id === storages.idOf(id))?.name || "the main storage"}`);
  }));
}
module.exports = { register };
