// /api/smelting routes for the Smelting page.
const { findBlocks } = require("./finder");
const { chestPick } = require("./cycle");

function mount(router, { ctx, store, storage, preview, enqueue, stop, recipes, chooseBot, live, otherBot, running, nameOf }) {
  const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });
  const pretty = n => String(n || "").replace(/_/g, " ").replace(/^./, c => c.toUpperCase());
  const labelOf = n => ctx.bot.getBot()?.registry?.itemsByName?.[n]?.displayName || pretty(n);

  function view() {
    const S = storage();
    const cfg0 = store.config();
    const src = cfg0.source === "chest" && cfg0.sourceChestId && chestPick(S) ? { chestIds: [cfg0.sourceChestId] } : {};
    const stockHere = n => S ? S.stock(n, { plain: true, ...src }) : null;
    let p = null; try { p = preview(); } catch (e) { ctx.log("warn", `[smelting] Plan preview failed: ${e.message}`); }
    const reg = ctx.bot.getBot()?.registry;
    const known = n => !reg?.itemsByName || !!reg.itemsByName[n];
    const recipeList = recipes.all().filter(r => known(r.input) && known(r.output))
      .map(r => ({ ...r, inputLabel: labelOf(r.input), outputLabel: labelOf(r.output) }));
    const rules = store.rules().map(r => {
      const n = p?.needs?.[r.id] || {};
      const inputs = r.input === "*" ? recipes.byOutput(r.output).map(x => x.input) : [r.input];
      return { ...r, inputLabel: r.input === "*" ? "any of " + inputs.map(labelOf).join(", ") : labelOf(r.input), outputLabel: labelOf(r.output),
        need: n.need ?? null, note: n.note || null, have: S ? S.totals(r.output) : null, cooking: n.cooking ?? null,
        inStorage: S ? inputs.reduce((a, i) => a + stockHere(i), 0) : null };
    });
    const cfg = store.config();
    // Chests to pick as the source (from the storage plugin's chest list).
    let chests = [];
    try { chests = ctx.db.prepare("SELECT id,name,detected_name,role,x,y,z FROM chests WHERE enabled=1 AND role<>'ignore' ORDER BY role,COALESCE(detected_name,name)").all()
      .map(c => ({ id: c.id, name: c.detected_name || c.name, role: c.role, x: c.x, y: c.y, z: c.z })); } catch {}
    return {
      chests, chestPick: chestPick(S),
      config: cfg,
      storageOn: !!S, ownChests: !!S?.basic,
      storageBot: (() => { const id = ctx.bots.storageBotId(); const b = ctx.bots.list().find(x => x.id === id); return b ? { id, name: b.name, online: ctx.bot.getState().status === "online" } : null; })(),
      // Who smelts: the storage bot (botId null) or another bot.
      smelter: (() => { const id = otherBot(); if (id == null) return null; return { id, name: nameOf(id), online: !!live.get(id)?.entity, stage: running()?.botId === id ? running().stage : null }; })(),
      reportContents: typeof S?.reportContents === "function",
      bots: ctx.bots.list().map(b => {
        const jobs = Object.entries(globalThis.TorikBotShared?.jobs || {}).filter(([n, j]) => { if (n === "smelting") return false; try { return !!j?.has?.(b.id); } catch { return false; } }).map(([n, j]) => j.label || n);
        return { id: b.id, name: b.name, online: !!live.get(b.id)?.entity || b.state?.status === "online", storage: b.id === ctx.bots.storageBotId(), jobs };
      }),
      rules,
      furnaces: store.furnaces(),
      recipes: recipeList,
      fuels: recipes.FUEL_KEYS.map(k => ({ key: k, label: recipes.FUELS[k].label, per: recipes.FUELS[k].per,
        inStorage: S ? recipes.FUELS[k].names.reduce((a, n) => a + stockHere(n), 0) : null })),
      status: store.status(),
      next: p ? { visit: p.visit, take: p.take, fuel: p.fuel } : null,
      queued: ctx.tasks.active("smelt_cycle").map(t => ({ id: t.id, status: t.status }))
    };
  }
  const wrap = fn => (req, res) => { try { const out = fn(req); res.json({ ...(out || {}), ...view() }); } catch (e) { fail(res, e); } };

  router.get("/smelting", (req, res) => { try { res.json(view()); } catch (e) { fail(res, e); } });
  router.put("/smelting/config", wrap(req => { const b = { ...(req.body || {}) }; chooseBot(b.botId); if (b.botId != null && b.botId !== "" && Number(b.botId) === ctx.bots.storageBotId()) b.botId = null; store.setConfig(b); }));
  router.post("/smelting/stop", wrap(() => stop()));
  router.post("/smelting/run", wrap(() => {
    if (!storage()) throw Object.assign(new Error("Turn on the storage plugin (1.17.0 or newer) first"), { status: 409 });
    return enqueue("manual");
  }));
  router.post("/smelting/rules", wrap(req => ({ rule: store.addRule(req.body || {}) })));
  router.put("/smelting/rules/:id", wrap(req => ({ rule: store.updateRule(req.params.id, req.body || {}) })));
  router.delete("/smelting/rules/:id", wrap(req => { store.removeRule(req.params.id); }));
  // Remove finished orders in one go.
  router.post("/smelting/rules/clear-done", wrap(() => { store.saveRules(store.rules().filter(r => !(r.type === "order" && r.status === "done"))); }));

  router.post("/smelting/furnaces", wrap(req => {
    const b = req.body || {};
    let kind = b.kind;
    const bot = ctx.bot.getBot();
    const block = bot?.blockAt?.(new (require("vec3").Vec3)(Number(b.x), Number(b.y), Number(b.z)));
    if (block && /^(furnace|blast_furnace|smoker)$/.test(block.name)) kind = block.name;
    else if (block) throw Object.assign(new Error(`That block is ${block.name}, not a furnace, blast furnace or smoker`), { status: 400 });
    const r = store.addFurnace({ x: b.x, y: b.y, z: b.z, kind });
    return { message: r.added ? "Furnace added" : "That furnace was already on the list" };
  }));
  // Find furnaces, blast furnaces and smokers near the storage bot and add them.
  router.post("/smelting/furnaces/find", wrap(req => {
    const own = !!storage()?.basic, id = otherBot();   // no storage plugin: the chosen bot looks
    if (own && id == null) throw Object.assign(new Error("Choose the bot that smelts first"), { status: 409 });
    const bot = own ? live.get(id) : ctx.bot.getBot();
    if (!bot?.entity) throw Object.assign(new Error(`${own ? nameOf(id) : "The storage bot"} needs to be in the world to look for furnaces`), { status: 409 });
    const radius = Math.max(4, Math.min(48, Math.floor(Number(req.body?.radius) || 24)));
    const ids = ["furnace", "blast_furnace", "smoker"].map(n => bot.registry.blocksByName[n]?.id).filter(x => x != null);
    const found = findBlocks(bot, { matching: ids, point: bot.entity.position, maxDistance: radius, count: 64, budgetMs: 300 });
    let added = 0;
    for (const p of found) { const b = bot.blockAt(p); if (store.addFurnace({ x: p.x, y: p.y, z: p.z, kind: b?.name }).added) added++; }
    return { message: `Found ${found.length} within ${radius} blocks; ${added} new` };
  }));
  router.put("/smelting/furnaces/:id", wrap(req => { store.updateFurnace(req.params.id, { enabled: req.body?.enabled, problem: req.body?.enabled ? null : undefined }); }));
  router.delete("/smelting/furnaces/:id", wrap(req => { store.removeFurnace(req.params.id); }));
}
module.exports = { mount };
