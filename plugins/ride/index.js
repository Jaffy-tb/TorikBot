// TorikBot ride plugin: bots get into a nearby minecart or boat and sit there, for
// example to load a flying machine. Per bot, from the Ride page or the bot's own page:
//   Sit now       - get into the best vehicle nearby once.
//   Keep seated   - stay seated: gets back in after being dismounted, a death or a reconnect.
//   Stand up      - get out and stop.
// Empty vehicles are picked before ones with someone in them, then the nearest.
const { sitDown, label, fmt } = require("./src/seat");

const DEFAULTS = { radius: 16, retrySeconds: 10 };
let stopAll = () => {};

module.exports = {
  name: "ride",
  description: "Bots get into nearby minecarts or boats and stay seated (e.g. to load flying machines).",
  apiVersion: 1,
  init(ctx) {
    const db = ctx.db;
    const get = k => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"); } catch { return null; } };
    const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
    const config = () => ({ ...DEFAULTS, ...(get("ride_config") || {}) });
    const keep = () => get("ride_keep") || {};          // bot id -> true while "Keep seated"
    const live = new Map();                              // bot id -> mineflayer bot
    const status = new Map();                            // bot id -> { text, at }
    const busy = new Set(), nextTry = new Map();
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const say = (id, text, kind = "info") => { status.set(id, { text, at: Date.now() }); ctx.bots.notify(id, `Ride: ${text}`, kind); };

    async function sit(id, why) {
      const bot = live.get(id);
      if (!bot || busy.has(id)) return;
      busy.add(id);
      try {
        const r = await sitDown(bot, ctx.bot.goals, { radius: config().radius });
        if (r.vehicle && !r.already) {
          const v = r.vehicle, others = (v.passengers || []).filter(p => p !== bot.entity).length;
          say(id, `sitting in a ${label(v)} at ${fmt(v.position)}${others ? " (shared with someone)" : ""}${why ? ` (${why})` : ""}`);
          ctx.log("info", `[${info(id)?.name}] Sitting in a ${label(v)} at ${fmt(v.position)}`);
        } else if (r.reason) {
          nextTry.set(id, Date.now() + config().retrySeconds * 1000);
          say(id, r.reason + (keep()[id] ? `; trying again in ${config().retrySeconds}s` : ""), "alert");
        }
        return r;
      } catch (e) { say(id, `couldn't sit down: ${e.message}`, "alert"); }
      finally { busy.delete(id); }
    }

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      nextTry.delete(b.id);
      bot.on("dismount", v => { if (keep()[b.id]) say(b.id, `got out of the ${label(v || {})}; getting back in`, "alert"); nextTry.delete(b.id); });
      bot.once("end", () => { if (live.get(b.id) === bot) live.delete(b.id); });
    });

    // "Keep seated" check every 3 seconds.
    const timer = setInterval(() => {
      for (const id of Object.keys(keep()).map(Number)) {
        if (!online(id) || busy.has(id) || live.get(id).vehicle) continue;
        if (Date.now() < (nextTry.get(id) || 0)) continue;
        sit(id);
      }
    }, 3000);
    stopAll = () => clearInterval(timer);

    ctx.bots.addRole?.(b => keep()[b.id] ? "riding" : null);
    ctx.bots.addStorageBotVeto((from, to) => keep()[to] ? "That bot is set to keep seated. Stand it up first (Ride page)." : null);

    async function act(id, action) {
      if (!info(id)) throw Object.assign(new Error("No such bot"), { status: 404 });
      if (action !== "stand" && id === ctx.bots.storageBotId()) throw Object.assign(new Error("The storage bot needs to walk to its chests, so it can't sit. Use another bot."), { status: 409 });
      const k = keep();
      if (action === "keep") { k[id] = true; put("ride_keep", k); nextTry.delete(id); ctx.bots.rolesChanged?.(); if (online(id) && !live.get(id).vehicle) await sit(id); else if (!online(id)) status.set(id, { text: "will sit down once in game", at: Date.now() }); return; }
      if (action === "sit") { if (!online(id)) throw Object.assign(new Error("That bot is not in the game"), { status: 409 }); await sit(id); return; }
      if (action === "stand") {
        const had = !!k[id]; delete k[id]; put("ride_keep", k); if (had) ctx.bots.rolesChanged?.();
        const bot = live.get(id);
        if (bot?.vehicle) { const v = bot.vehicle; bot.dismount(); say(id, `stood up from the ${label(v)}`); } else status.set(id, { text: "standing", at: Date.now() });
        return;
      }
      throw Object.assign(new Error("Unknown action"), { status: 400 });
    }

    const view = () => ({
      config: config(),
      bots: ctx.bots.list().map(b => {
        const bot = live.get(b.id), v = bot?.vehicle;
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", keep: !!keep()[b.id], busy: busy.has(b.id),
          seat: v ? `${label(v)} at ${fmt(v.position || bot.entity.position)}` : null, note: status.get(b.id)?.text || null };
      })
    });
    ctx.http.get("/ride", (req, res) => res.json(view()));
    ctx.http.post("/ride/:id/:action", (req, res) => act(Number(req.params.id), req.params.action).then(() => res.json(view())).catch(e => res.status(e.status || 500).json({ error: e.message })));
    ctx.http.put("/ride-config", (req, res) => {
      const next = config(), r = Number(req.body?.radius), t = Number(req.body?.retrySeconds);
      if (req.body?.radius !== undefined) { if (!(r >= 2 && r <= 64)) return res.status(400).json({ error: "Search radius: 2 to 64 blocks" }); next.radius = r; }
      if (req.body?.retrySeconds !== undefined) { if (!(t >= 3 && t <= 600)) return res.status(400).json({ error: "Retry: 3 to 600 seconds" }); next.retrySeconds = t; }
      put("ride_config", next); res.json(view());
    });
  },
  shutdown() { stopAll(); }
};
