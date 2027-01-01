// TorikBot animal farming plugin. A bot looks after the animals in a pen between two corners:
// it feeds pairs until the pen holds as many as you set, shears sheep, kills only the grown
// animals over the breeding stock, picks up meat, leather, wool, eggs and so on, and takes them
// to the storage network (Drop inventory's dumpchest). Feed, shears and the sword come from storage.
// Food requests: another plugin calls TorikBotShared.ranch.requestFood(count, { from }), someone
// asks on the page, or the Food chests run low while storage can't fill them. Then the bot kills
// for meat even when the stock targets are met.
// Pens hold their own settings; a bot added to a pen uses them. Uses Drop inventory (home trips),
// storage (stock counts, feed) and combat (Kill Aura stays off the animals) through
// TorikBotShared; no core change.
const store = require("./src/store");
const A = require("./src/animals");
const { createRunner } = require("./src/runner");
const posts = require("./src/posts");
let stopAll = () => {};

module.exports = {
  name: "ranch",
  description: "Animal farming: breed animals in a pen, keep a breeding stock, collect meat, leather, wool and eggs into storage.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map(), runners = new Map(), paused = new Set(), desks = new Map();
    const desk = pid => { if (!desks.has(pid)) desks.set(pid, { claims: new Map(), fed: new Map(), love: [], young: new Map() }); return desks.get(pid); };
    const info = id => ctx.bots.list().find(b => b.id === id);
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    const halt = id => { const r = runners.get(id); runners.delete(id); r?.stop(); return !!r; };
    stopAll = () => { for (const id of [...runners.keys()]) halt(id); };

    // Food worth having in the Food chests (not the risky or golden kinds).
    const NOT_FOOD = /^(rotten_flesh|spider_eye|poisonous_potato|pufferfish|chicken|chorus_fruit|suspicious_stew|ominous_bottle)$|golden_apple$/;
    let short = { at: 0, n: 0 };
    function foodNeed() {
      if (Date.now() - short.at > 60000) {
        const foods = Object.keys([...live.values()][0]?.registry?.foodsByName || {}).filter(n => !NOT_FOOD.test(n));
        short = { at: Date.now(), n: s.foodShort(foods) };
      }
      return Math.max(s.foodAsked(), short.n);
    }
    const givesFood = p => p.foodRequests && Object.entries(p.animals).some(([n, a]) => a.on && a.kill && Object.values(A.ANIMALS[n].products).some(x => x.food));
    function requestFood(count, { from = "another plugin" } = {}) {
      const n = Math.floor(Number(count));
      if (!Number.isFinite(n) || n < 1 || n > 100000) throw fail(400, "How much food? A number from 1 to 100000");
      if (!Object.values(s.bots()).some(pid => { const p = s.pen(pid); return p && givesFood(p); })) return { ok: false, reason: "no bot is farming animals that give food" };
      s.setFoodAsked(s.foodAsked() + n);
      ctx.log("info", `Animal farming: ${from} asked for ${n} food`);
      return { ok: true, count: s.foodAsked() };
    }
    shared.ranch = { requestFood, foodAsked: s.foodAsked };

    function startRunner(id) {
      halt(id);
      const bot = live.get(id), pid = s.bots()[id];
      if (!bot || !pid || paused.has(id)) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, pen: () => s.pen(pid), desk: desk(pid), foodNeed, kitsChest: s.kitsChest,
        onFood: n => { short.at = 0; if (n && s.foodAsked()) s.setFoodAsked(s.foodAsked() - n); }, goals: ctx.bot.goals,
        online: () => info(id)?.state?.status === "online" && !!live.get(id)?.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind), log: (level, msg) => ctx.log(level, `[${name}] ${msg}`) });
      runners.set(id, r); r.start();
    }
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      // A bot near a pen can climb a fence post with a carpet on it, whatever its job (1.0.1: near
      // a pen only, see src/posts.js).
      const climb = () => { try { return posts.attach(bot, () => posts.nearPen(s.pens(), bot.entity?.position)); } catch { return false; } };
      if (!climb()) { bot.once("spawn", () => setTimeout(climb, 500)); setTimeout(climb, 5000).unref?.(); }
      bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); halt(b.id); } });
      startRunner(b.id);
    });

    shared.jobs = shared.jobs || {};
    shared.jobs.ranch = {
      label: "Animal farming", kind: "ongoing",
      has: id => !!s.bots()[id],
      pause: async id => { paused.add(id); if (halt(id)) await new Promise(res => setTimeout(res, 1000)); },
      resume: id => { paused.delete(id); startRunner(id); },   // it finds its own way back to the pen
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => runners.get(id)?.requestTrip(reason) ?? null,
      // Night and animals that still grow are no fault; a missing sword, feed or shears is.
      progress: id => { const r = runners.get(id)?.state; return r ? { n: r.bred + r.fedYoung + r.killed + r.sheared + r.delivered, on: !(r.status === "night" || r.status === "waiting" && !/no sword|no feed|no shears|needs two grown/.test(r.detail)), doing: r.detail || r.status } : null; },
      keep: (item, id) => { const p = s.pen(s.bots()[id]); return !!p && Object.entries(p.animals).some(([n, a]) => a.on && A.ANIMALS[n].feed.includes(item.name)); }
    };
    ctx.bots.addRole?.(b => s.bots()[b.id] ? "ranch" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.bots()[to] ? "That bot is farming animals. Stop it on the Animal farming page first." : null);

    function start(id, penId) {
      const b = info(id), p = s.pen(penId);
      if (!b) throw fail(404, "No such bot");
      if (!p) throw fail(404, "No such pen");
      if (ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't farm animals while it handles storage. Use another bot.");
      ctx.bots.mainStorageOnly?.(id);
      const other = s.otherJob(id);
      if (other) throw fail(409, /[.]$/.test(other) ? other : `That bot is ${other}. Stop ${other} on it first.`);
      const why = store.missing(p);
      if (why) throw fail(400, why);
      s.setBot(id, p.id); ctx.bots.rolesChanged?.();
      ctx.log("info", `[${b.name}] Animal farming started on ${p.name} from the dashboard`);
      if (shared.controller?.hold?.(id, "ranch")) { paused.add(id); ctx.bots.notify(id, "Animal farming: starts when the current request is done", "info"); }
      else { startRunner(id); ctx.bots.notify(id, `Animal farming started on ${p.name}`, "info"); }
    }
    function stop(id) {
      const b = info(id);
      if (!b) throw fail(404, "No such bot");
      s.setBot(id, null); ctx.bots.rolesChanged?.(); paused.delete(id); halt(id);
      ctx.log("info", `[${b.name}] Animal farming stopped from the dashboard`);
      ctx.bots.notify(id, "Animal farming stopped", "info");
    }

    const block = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.1), z: Math.floor(p.z) });
    function stockView() {
      const out = {};
      for (const [n, a] of Object.entries(A.ANIMALS)) for (const [k, p] of Object.entries(a.products)) {
        try { out[`${n}.${k}`] = shared.storage?.totals ? p.items.reduce((t, i) => t + shared.storage.totals(i), 0) : null; } catch { out[`${n}.${k}`] = null; }
      }
      return out;
    }
    const view = () => ({
      animals: Object.fromEntries(Object.entries(A.ANIMALS).map(([n, a]) => [n, { label: a.label, feed: a.feed, products: Object.fromEntries(Object.entries(a.products).map(([k, p]) => [k, { label: p.label, by: p.by }])) }])),
      defaults: store.ANIMAL_DEFAULTS, stock: stockView(), food: { asked: s.foodAsked(), needed: foodNeed() },
      plugins: { homeDump: !!shared.homeDump?.supportsDump, storage: !!shared.storage?.totals },
      pens: s.pens().map(p => ({ ...p, missing: store.missing(p), bots: Object.entries(s.bots()).filter(([, x]) => x === p.id).map(([b]) => Number(b)) })),
      bots: ctx.bots.list().map(b => {
        const pid = s.bots()[b.id] || null, bot = live.get(b.id);
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", pen: pid, otherJob: pid ? null : s.otherJob(b.id),
          paused: paused.has(b.id), work: runners.get(b.id)?.view() || null, position: bot?.entity ? block(bot.entity.position) : null, empty: bot?.inventory?.emptySlotCount?.() ?? null };
      })
    });
    const handle = fn => (req, res) => { try { const result = fn(req); res.json({ ...view(), ...(result && typeof result === "object" ? { result } : {}) }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const botOf = req => { const bot = live.get(Number(req.body?.bot)); if (!bot?.entity) throw fail(409, "That bot isn't in game"); return bot; };
    const penOf = req => { const p = s.pen(req.params.pid); if (!p) throw fail(404, "No such pen"); return p; };

    ctx.http.get("/ranch", (req, res) => res.json(view()));
    ctx.http.post("/ranch/pens", handle(req => s.addPen(req.body || {})));
    ctx.http.put("/ranch/pens/:pid", handle(req => { s.setPen(penOf(req).id, req.body || {}); }));
    ctx.http.delete("/ranch/pens/:pid", handle(req => { s.removePen(penOf(req).id); }));
    ctx.http.post("/ranch/pens/:pid/corner/:n", handle(req => {
      if (!["1", "2"].includes(req.params.n)) throw fail(400, "Corner is 1 or 2");
      s.setPen(penOf(req).id, { [`corner${req.params.n}`]: block(botOf(req).entity.position) });
    }));
    // The fence gate the bot looks at, else the nearest one within 6 blocks.
    ctx.http.post("/ranch/pens/:pid/gate-here", handle(req => {
      const bot = botOf(req), isGate = b => /_fence_gate$/.test(b?.name || ""), at = bot.blockAtCursor?.(5);
      const ids = Object.values(bot.registry?.blocksByName || {}).filter(isGate).map(b => b.id);
      const gate = isGate(at) ? at.position : bot.findBlocks({ matching: ids, maxDistance: 6, count: 1 })[0];
      if (!gate) throw fail(409, "No fence gate within 6 blocks of the bot. Stand it next to the gate, or type the spot.");
      s.setPen(penOf(req).id, { gate });
    }));
    // What a bot near the pen sees in it, to check the corners before starting.
    ctx.http.post("/ranch/pens/:pid/count", handle(req => {
      const p = penOf(req), bot = botOf(req);
      if (!p.corner1 || !p.corner2) throw fail(400, "Set both corners of the pen first.");
      const c = A.census(bot, A.box(p.corner1, p.corner2), { protect: p.protectNames, nameOf: shared.combat?.nameOf || null });
      return Object.fromEntries(Object.entries(c).map(([n, x]) => [n, { adults: x.adults.length, babies: x.babies.length, unknown: x.unknown.length }]));
    }));
    ctx.http.post("/ranch/food", handle(req => { const r = requestFood(req.body?.count, { from: "the dashboard" }); if (!r.ok) throw fail(409, `Can't get food right now: ${r.reason}`); }));
    ctx.http.delete("/ranch/food", handle(() => { s.setFoodAsked(0); }));
    ctx.http.post("/ranch/:id/start", handle(req => { start(Number(req.params.id), req.body?.pen); }));
    ctx.http.post("/ranch/:id/stop", handle(req => { stop(Number(req.params.id)); }));
    ctx.http.post("/ranch/:id/deliver", handle(req => { const r = runners.get(Number(req.params.id)); if (!r) throw fail(409, "That bot isn't farming animals right now"); r.requestTrip(); }));
  },
  shutdown() { stopAll(); }
};
