// TorikBot zones plugin 0.1.0 (2026-12-26): keep-out boxes for walking. Every farm with both
// corners set on the Farming page is a zone (farm bots may enter it), plus any boxes in the
// zones setting. The rules are added to whatever Movements a plugin gives the pathfinder
// (many plugins set their own), so all walking avoids the boxes.
// GET /zones -> {config, boxes}; PUT /zones {enabled, cost, farms, pad, list:[{name,min,max}]}
const Z = require("./src/zones");
const KEY = "zones_config";
const DEFAULTS = { enabled: true, cost: 60, farms: true, pad: 2, list: [] };
module.exports = {
  name: "zones",
  description: "Keep-out zones: all bots walk around farms and boxes you add; farm bots may enter their farm.",
  apiVersion: 1,
  init(ctx) {
    const db = ctx.db;
    const get = (k, d) => { try { const v = db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value; return v ? JSON.parse(v) : d; } catch { return d; } };
    const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
    const config = () => ({ ...DEFAULTS, ...(get(KEY, {}) || {}) });
    // 0.1.2: boxes() is asked for every step of every route search, and reading the clock each
    // time was 0.5% of all CPU (12-27 profile). With core's settings counter (rc.83) the boxes are
    // kept until a settings write, with the clock read every 256th ask (5 s at most, as before, for
    // a write the counter can't see); without it, every 5 s as before.
    let cache = { at: 0, v: null, boxes: [] }, asks = 0;
    const boxes = () => {
      const v = db.settingsVersion;
      if (v !== undefined && v === cache.v && (++asks & 255) !== 0) return cache.boxes;
      if (v === cache.v && Date.now() - cache.at < 5000) return cache.boxes;
      const c = config(), out = [];
      if (c.enabled) {
        if (c.farms) for (const f of (get("farming_farms", {})?.list || [])) { const b = Z.box({ name: f.name, corner1: f.corner1, corner2: f.corner2, pad: c.pad, farmId: f.id }); if (b) out.push(b); }
        for (const z of c.list || []) { const b = Z.box({ pad: 0, ...z }); if (b) out.push(b); }
      }
      cache = { at: Date.now(), v, boxes: out };
      return out;
    };
    const farming = () => globalThis.TorikBotShared?.farming;
    // For plugins that dig on purpose: the box around a place (null: none) that this bot has to leave alone.
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.zones = { boxes: () => [...boxes()], at: (p, id = null) => boxes().find(b => Z.inside(b, p) && !(id != null && b.farmId != null && farming()?.isFarming?.(id))) || null };
    const live = new Map();
    function attach(bot, id) {
      const r = Z.rules({ zones: boxes, cost: config().cost, exempt: b => b.farmId != null && !!farming()?.isFarming?.(id) });
      const add = m => {
        if (!m || m.__torikZones) return;
        try { m.exclusionAreasStep?.push(r.step); m.exclusionAreasBreak?.push(r.edit); m.exclusionAreasPlace?.push(r.edit); m.__torikZones = true; } catch {}
      };
      const pf = bot.pathfinder;
      if (!pf || pf.__torikZonesWrapped) return;
      const orig = pf.setMovements.bind(pf);
      pf.setMovements = m => { add(m); return orig(m); };
      pf.__torikZonesWrapped = true;
      add(pf.movements);
      // Log when a bot ends up inside a zone (once a minute at most).
      let lastWarn = 0;
      const t = setInterval(() => {
        if (!bot.entity) return;
        const b = r.active(bot.entity.position.floored());
        if (b && Date.now() - lastWarn > 60000) { lastWarn = Date.now(); ctx.log("warn", `[${bot.username}] Zones: inside keep-out zone "${b.name}" at ${bot.entity.position.floored()}`); }
      }, 5000);
      bot.once("end", () => clearInterval(t));
    }
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      const tryAttach = () => { if (bot.pathfinder) attach(bot, b.id); };
      tryAttach(); bot.once("spawn", () => setTimeout(tryAttach, 500)); setTimeout(tryAttach, 5000);
      bot.once("end", () => { if (live.get(b.id) === bot) live.delete(b.id); });
    });
    // Bots already online when the plugin loads.
    try { for (const [id, bot] of (ctx.bots.live?.() || [])) if (bot?.pathfinder) attach(bot, id); } catch {}
    const handle = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    ctx.http.get("/zones", handle(async () => ({ config: config(), boxes: boxes() })));
    ctx.http.put("/zones", handle(async req => {
      const c = config(), i = req.body || {};
      if (i.enabled !== undefined) c.enabled = !!i.enabled;
      if (i.farms !== undefined) c.farms = !!i.farms;
      if (i.cost !== undefined) { const n = Number(i.cost); if (!(n >= 1 && n <= 1000)) throw new Error("cost must be 1-1000"); c.cost = n; }
      if (i.pad !== undefined) { const n = Number(i.pad); if (!(n >= 0 && n <= 16)) throw new Error("pad must be 0-16"); c.pad = n; }
      if (i.list !== undefined) {
        if (!Array.isArray(i.list) || i.list.length > 32) throw new Error("list must be up to 32 boxes");
        c.list = i.list.map((z, k) => { const b = Z.box({ pad: 0, ...z }); if (!b) throw new Error(`Box ${k + 1} needs min and max {x,y,z}`); return { name: String(z.name || `Zone ${k + 1}`), kind: z.kind === "noEdit" ? "noEdit" : "keepOut", min: z.min, max: z.max, below: z.below ?? 0, above: z.above ?? 0 }; });
      }
      put(KEY, c); cache.at = 0; cache.v = null;
      return { config: c, boxes: boxes(), message: "Zones saved (new walks use them right away)" };
    }));
  }
};
