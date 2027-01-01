// TorikBot Librarian reroll: takes a librarian's lectern away and puts it back until the villager
// offers a wanted enchanted book that no other spot in the hall has, locks it by trading once, and
// goes on to the next. Villagers that were traded with are never touched. Works in the halls Base
// building makes and in any hall where each villager has its own closed cell. In the hall of a base on
// its own the first villagers become farmers, and the bots sell them crops for the emeralds the hall needs.
const store0 = require("./src/store");
const targets = require("./src/targets");
const { createHall, PLUG } = require("./src/hall");
const { storageFor, world } = require("./src/reach");
const { createRunner } = require("./src/runner");
const { ask } = require("./src/util");
const { record } = require("./src/recorder");
const farming = require("./src/farmers"), COPIES = 4;
const coreLib = require("./src/core-lib");
let shutdown = async () => {};
const JOB = "librarian-reroll";

module.exports = {
  name: JOB,
  description: "Rerolls librarians in a villager hall until every spot sells its own wanted enchanted book, and locks each trade.",
  apiVersion: 1,
  init(ctx) {
    const store = store0.create(ctx.db), live = new Map(), runners = new Map(), paused = new Set(), halls = new Map(), lists = new Map();
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}; shared.jobs = shared.jobs || {};
    const info = id => ctx.bots.list().find(b => b.id === id), nameOf = id => info(id)?.name || `bot ${id}`;
    const online = id => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const fail = (status, message) => Object.assign(new Error(message), { status });
    const { books } = targets, waits = module.exports._waits || {};
    let closing = false, server = store.server();

    // ---- Halls: the ones somebody marked, and the finished ones of Base building (kept, so they
    // stay known while that plugin is off).
    function readBuildings() {
      const list = ask(() => shared.building?.villagerSpots?.(), null); if (!Array.isArray(list)) return;
      const by = new Map(); for (const s of list) { if (!s?.villager || !s.lectern || !s.stand) continue; const k = `build-${s.build}`; if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
      const known = store.halls();
      for (const [id, spots] of by) {
        const mid = a => Math.round(spots.reduce((n, s) => n + s.stand[a], 0) / spots.length), chests = [...new Map(spots.flatMap(s => s.supplies || []).map(c => [`${c.x},${c.y},${c.z}`, { x: c.x, y: c.y, z: c.z }])).values()], pos = p => ({ x: p.x, y: p.y, z: p.z });
        // A build that doesn't say its world: the one its bots stand in beside the hall. Unknown: not listed yet.
        const beside = b => { const p = live.get(b)?.entity?.position; return p && Math.hypot(p.x - mid("x"), p.y - mid("y"), p.z - mid("z")) < 128; };
        const dimension = spots[0].dimension || known[id]?.dimension || live.get((ask(() => shared.building.crew(spots[0].build)?.bots, []) || []).find(beside))?.game?.dimension || null; if (!dimension) continue;
        const h = { name: spots[0].name || known[id]?.name || "Hall made by Base building", build: spots[0].build, dimension, x: mid("x"), y: mid("y"), z: mid("z"), radius: 64, chests, spots: spots.map(s => ({ villager: pos(s.villager), lectern: pos(s.lectern), stand: pos(s.stand), ...(s.room === "trading" && s.free ? { farm: true } : {}) })) };   // farm: a cell of a trading hall without a job block, which is where the farmers go
        if (JSON.stringify(h) !== JSON.stringify(known[id])) store.saveHall(id, h);
      }
    }
    let hallCache = null; const hallInfo = id => (hallCache = hallCache || store.halls())[id], fresh = () => { hallCache = null; };
    // Farmers a hall wants: what the settings say, else three where a base has nobody else to get emeralds from.
    const farmersIn = h => { const c = store.config(); return !c.crops.length ? 0 : c.farmers ?? (h?.build != null && ask(() => shared.building.crew(h.build)?.alone, false) ? farming.MOST : 0); };
    // Copies of each finished book that are bought for storage. Elsewhere the Librarian plugin does that.
    const copiesIn = h => store.config().copies ?? (h?.build != null && ask(() => shared.building.crew(h.build)?.alone, false) ? COPIES : 0);
    // The books a kit for this base still needs (Base kit): { "key@level": how many }. They are found and bought before any others.
    const kitFor = h => { const l = h?.build != null ? ask(() => shared.baseKit?.books?.(h.build)) : null; return Array.isArray(l) ? Object.fromEntries(l.filter(b => b?.key && b.level > 0 && b.n > 0).map(b => [`${b.key}@${b.level}`, b.n])) : {}; };
    function hallOf(id) {
      if (!hallInfo(id)) return null;
      if (!halls.has(id)) halls.set(id, createHall({ id, info: () => hallInfo(id) || {}, store, lib: coreLib, server: () => server, farmersHere: () => farmersIn(hallInfo(id)), copiesHere: () => copiesIn(hallInfo(id)), kitHere: () => kitFor(hallInfo(id)), gateMs: waits.gate }));
      return halls.get(id);
    }

    // ---- Bots
    async function halt(id) { const r = runners.get(id); runners.delete(id); if (r) await r.stop(); }
    function launch(id) {
      const bot = live.get(id), hallId = store.hallOf(id); if (closing || !bot || !hallId || runners.has(id) || paused.has(id)) return;
      const hall = hallOf(hallId); if (!hall) { store.setBot(id, null); ctx.bots.rolesChanged?.(); return; }
      const say = (text, kind) => ctx.bots.notify(id, `Librarian reroll: ${text}`, kind);
      const r = createRunner({ bot, id, name: nameOf(id), hall, store, db: ctx.db, lib: coreLib, goals: ctx.bot.goals, shared: () => shared, storage: () => storageFor({ bot, id, hall: hallInfo(hallId) || {}, shared, storageIn: store.storageIn() }), waits, online: () => online(id) && live.get(id) === bot,
        namer: () => books.enchantNamer(lists.get(id) || server?.list), say, log: (level, text) => ctx.log(level, `[${nameOf(id)}] Librarian reroll: ${text}`),
        keeper: () => Object.entries(store.bots()).filter(([b, h]) => h === hallId && online(Number(b))).every(([b]) => id <= Number(b)),   // the one that stays to sell crops
        finish: message => { store.setBot(id, null); shared.jobDone?.(id, "librarian-reroll"); ctx.bots.rolesChanged?.(); say(`finished: ${message}`, "info"); ctx.log("info", `[${nameOf(id)}] Librarian reroll finished: ${message}`); setImmediate(() => halt(id)); } });
      runners.set(id, r); r.start();
    }
    ctx.bots.onConnect((bot, { id }) => {
      live.set(id, bot); paused.delete(id);
      // Enchantments come as numbers: the server's list says which is which, and its tags which ones librarians sell.
      books.watchRegistry(bot, list => { lists.set(id, list); if (JSON.stringify(list) !== JSON.stringify(server?.list)) { server = { list }; store.setServer(server); } });
      const onTags = p => { const t = ask(() => targets.readTags(p, lists.get(id) || server?.list)); if (t) { const next = { list: lists.get(id) || server?.list, ...t }; if (JSON.stringify(next) !== JSON.stringify(server)) { server = next; store.setServer(server); } } };
      bot._client?.on?.("tags", onTags);
      bot.once("end", () => { bot._client?.removeListener?.("tags", onTags); if (live.get(id) === bot) live.delete(id); if (runners.get(id)?.bot === bot) halt(id); });
      if (bot.entity?.position) launch(id);
    });

    const otherJob = id => {
      const c = shared.controller; if (c?.allows) return ask(() => c.allows(id, JOB));
      for (const [name, j] of Object.entries(shared.jobs)) if (name !== JOB && ask(() => j.has(id), false)) return `That bot is busy with ${j.label || name}. Stop that first.`;
      return null;
    };
    const KEEP = new Set(["lectern", "composter", "bookshelf", "emerald", "paper", "book", ...farming.CROPS]);
    const job = shared.jobs[JOB] = {
      label: "Librarian reroll", kind: "ongoing", has: id => !!store.hallOf(id),
      pause: async id => { paused.add(id); await halt(id); }, resume: id => { paused.delete(id); launch(id); },
      requestTrip: id => runners.has(id), dumpTrip: id => runners.has(id) ? Promise.resolve({ ok: true, message: "at work in the villager hall" }) : null,
      progress: id => { const v = runners.get(id)?.view(); return v ? { n: v.tries, signs: ["mined", "collected", "xp"], doing: v.detail || v.status } : null; },
      keep: item => KEEP.has(item.name) || PLUG.test(item.name) || /_axe$/.test(item.name)
    };
    ctx.bots.addRole?.(b => store.hallOf(b.id) ? JOB : null);
    ctx.bots.addStorageBotVeto?.((from, to) => store.hallOf(to) ? "That bot rerolls librarians. Stop it first (Librarian reroll page)." : null);

    function start(id, hallId) {
      if (!info(id)) throw fail(404, "No such bot");
      readBuildings(); fresh(); const all = Object.keys(store.halls()); hallId = hallId || (all.length === 1 ? all[0] : null);
      if (!hallId) throw fail(400, all.length ? "Choose which hall" : "No hall yet. Bring a bot into the hall and press \"The hall is here\"");
      if (!store.halls()[hallId]) throw fail(404, "No such hall");
      if (id === ctx.bots.storageBotId?.()) throw fail(409, "The storage bot can't do this. Use another bot.");
      if (store.hallOf(id)) throw fail(409, "That bot already does this");
      const other = otherJob(id); if (other) throw fail(409, other);
      store.setBot(id, hallId); ctx.bots.rolesChanged?.(); ctx.log("info", `[${nameOf(id)}] Librarian reroll started`);
      if (ask(() => shared.controller?.hold?.(id, JOB), false)) { paused.add(id); ctx.bots.notify(id, "Librarian reroll: starts when the current request is done", "info"); } else launch(id);
    }
    // A finished hall of Base building with villagers in it and nobody at work: a free bot that is there
    // starts, or one of the builders when others go on building. One more for every 20 villagers waiting.
    // While nobody works there it only looks who is in the cells, and at the cells themselves when the page is open.
    let viewed = 0;
    function staff() {
      if (!store.config().auto) return;
      for (const [hallId, h] of Object.entries(store.halls())) {
        if (h.build == null || store.left()[hallId]) continue; const hall = hallOf(hallId), team = Object.entries(store.bots()).filter(([, x]) => x === hallId).length;
        const there = ctx.bots.list().filter(b => online(b.id) && hall.here(live.get(b.id)) && Math.hypot(live.get(b.id).entity.position.x - h.x, live.get(b.id).entity.position.y - h.y, live.get(b.id).entity.position.z - h.z) < 128); if (!there.length) continue;
        if (!team) { let cells = Date.now() - viewed < 15000; for (const b of there) if (hall.scan(live.get(b.id), { people: !cells })) cells = false; }
        const waiting = [...hall.spots.values()].filter(s => ["look", "open", "found"].includes(s.state)).length, work = waiting && (hall.missing().length || [...hall.spots.values()].some(s => s.state === "found"));
        if (!work && (team || !hall.farmerSpots().length && !(hall.copies() && [...hall.spots.values()].some(s => s.state === "locked"))) || team >= Math.min(4, 1 + Math.floor(waiting / 20))) continue;   // farmers and finished books alone keep one bot, which sells the crops and buys the books
        const crew = ask(() => shared.building.crew(h.build)?.bots, []) || [], idle = b => b.id !== ctx.bots.storageBotId?.() && !store.hallOf(b.id) && !otherJob(b.id);
        let b = there.find(idle); if (!b && !team && crew.length > 1) { const c = there.find(b => crew.includes(b.id)); if (c && ask(() => shared.building.release(c.id, "it rerolls the librarians"), false) && idle(c)) { b = c; const crew = shared.building.crew; if (ask(() => crew(h.build).alone)) ask(() => crew.keepAlone(c.id)); } }   // it stays with its own base
        if (b) try { start(b.id, hallId); } catch (e) { ctx.log("info", `Librarian reroll: ${nameOf(b.id)} can't start: ${e.message}`); }
      }
    }
    async function stop(id) { if (!info(id)) throw fail(404, "No such bot"); store.setBot(id, null); paused.delete(id); ctx.bots.rolesChanged?.(); await halt(id); ctx.log("info", `[${nameOf(id)}] Librarian reroll stopped`); }
    const botIn = id => { const b = live.get(Number(id)); if (!b?.entity) throw fail(409, "That bot is not in the game right now"); return b; };
    async function mark(input) {
      const bot = botIn(input.bot), p = bot.entity.position.floored(), radius = Math.max(8, Math.min(128, Math.round(Number(input.radius) || 48))), names = Object.values(store.halls()).map(h => h.name);
      let n = 1; while (names.includes(n === 1 ? "Villager hall" : `Villager hall ${n}`)) n++;
      if (!bot.game?.dimension) throw fail(409, "That bot doesn't know which world it is in yet. Try again in a moment");
      const id = `hall-${Date.now().toString(36)}`; store.saveHall(id, { name: String(input.name || "").trim().slice(0, 40) || (n === 1 ? "Villager hall" : `Villager hall ${n}`), x: p.x, y: p.y, z: p.z, dimension: bot.game.dimension, radius, chests: [] }); fresh();
      while (hallOf(id)?.scan(bot)) await new Promise(done => setTimeout(done, 20));
    }
    function addChest(hallId, input) {
      const bot = botIn(input.bot), h = store.halls()[hallId]; if (!h) throw fail(404, "No such hall"); if (!hallOf(hallId).here(bot)) throw fail(409, "That bot isn't in the same world as the hall");
      const ids = ["chest", "trapped_chest", "barrel"].map(n => bot.registry.blocksByName[n]?.id), p = bot.findBlocks({ matching: ids, maxDistance: 5, count: 1 })[0]; if (!p) throw fail(409, "There is no chest within 5 blocks of that bot");
      store.saveHall(hallId, { chests: [...(h.chests || []).filter(c => c.x !== p.x || c.y !== p.y || c.z !== p.z), { x: p.x, y: p.y, z: p.z }].slice(-6) }); fresh();
    }
    async function drop(hallId) { const h = store.halls()[hallId]; if (!h) throw fail(404, "No such hall"); if (h.build != null) throw fail(409, "That hall comes from Base building"); for (const [id, x] of Object.entries(store.bots())) if (x === hallId) await stop(Number(id)); halls.delete(hallId); store.dropHall(hallId); fresh(); }

    const view = () => {
      viewed = Date.now();
      fresh(); const s = store.config(), all = targets.catalogue(server, store.seen());
      return {
        settings: s, books: all.map(t => ({ key: t.key, name: t.name, max: t.max, custom: t.custom, sold: t.sold })),
        halls: Object.entries(store.halls()).map(([id, h]) => ({ ...hallOf(id).view(), radius: h.radius, chests: (h.chests || []).length, bots: Object.entries(store.bots()).filter(([, x]) => x === id).map(([b]) => Number(b)) })),
        bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, status: b.state?.status || "offline", storageBot: b.id === ctx.bots.storageBotId?.(), hall: store.hallOf(b.id), paused: paused.has(b.id), otherJob: store.hallOf(b.id) ? null : otherJob(b.id), work: runners.get(b.id)?.view() || null }))
      };
    };
    // For other plugins: put a bot to work in a hall (of a build), what the halls lack, and whether a
    // villager at this place is still being rerolled (don't trade with it then). sells: the crops a build's
    // hall sells to its farmers ([] without farmers), so that farms for them are worth building.
    module.exports._due = () => { for (const h of halls.values()) h.sale.at = h.buy.at = 0; };   // for tests: selling and buying don't wait for their next round
    const api = shared.librarianReroll = {
      start(id, { hall, build } = {}) { try { start(id, hall || (build != null ? `build-${build}` : null)); return null; } catch (e) { return e.message; } }, stop,
      sells: build => { const c = store.config(), h = Object.values(store.halls()).find(h => String(h.build) === String(build)); return c.auto && farmersIn(h || { build }) ? [...c.crops] : []; },
      lacking: hallId => { const r = [...runners.values()].find((x, i) => store.hallOf([...runners.keys()][i]) === hallId); return r ? r.lacking() : {}; },
      halls: () => Object.keys(store.halls()).map(id => { const v = hallOf(id).view(); return { id, build: v.build, wanted: v.wanted, found: v.found }; }),
      // The bot that stays in a build's hall to sell and buy, and gets the XP of those trades. null: nobody.
      keeper: build => { const h = `build-${build}`; return Object.entries(store.bots()).filter(([b, x]) => x === h && online(Number(b))).map(([b]) => Number(b)).sort((a, b) => a - b)[0] ?? null; },
      // For whoever brings villagers into a build's halls. cells: [{ id, villager, lectern, stand, farm, empty, busy, filling, wanted }], the one
      // that needs a villager most first. fill: that cell is yours (true) until filled, or until you stop calling again (every 15 s or less);
      // nobody works there or opens another cell meanwhile. One cell per `who` at a time.
      cells: build => { const id = `build-${build}`; return store.halls()[id] ? hallOf(id).cells() : []; },
      fill: (build, cell, who, ms) => { const id = `build-${build}`; return !!store.halls()[id] && hallOf(id).fill(cell, who, ms); },
      filled: (build, cell, who) => { const id = `build-${build}`; return !!store.halls()[id] && hallOf(id).filled(cell, who); },
      // What a build's hall sells and who is in it: { books: [{ key, level }] on offer from librarians that are kept, villagers, free: how many aren't kept yet }
      stand: build => { const id = `build-${build}`; if (!store.halls()[id]) return null; const h = hallOf(id), l = [...h.spots.values()].filter(s => s.state !== "empty"), kept = l.filter(s => s.state === "locked" || s.state === "found");
        return { books: kept.filter(s => !s.farmer).flatMap(s => (s.offers || []).filter(targets.isBook).flatMap(o => o.book.map(e => ({ key: e.key, level: e.level })))), villagers: l.length, farmers: l.filter(s => s.farmer).length, free: l.filter(s => !s.farmer && !kept.includes(s) && !(s.state === "stuck" && !s.retryAt)).length, shelves: l.some(s => s.state === "locked" && !s.farmer && (s.offers || []).some(o => o.gives === "bookshelf" && o.pay === "emerald" && !o.also)) }; },
      // Only in halls that still miss books and have a bot, or get one by themselves; anywhere else a villager is free.
      working: (p, dimension) => Object.entries(hallCache = hallCache || store.halls()).some(([id, x]) => {
        if (dimension && world(dimension) !== world(x.dimension)) return false;
        if (!Object.values(store.bots()).includes(id) && (x.build == null || !store.config().auto || store.left()[id])) return false;
        const h = hallOf(id), far = s => Math.hypot(p.x - s.villager.x - 0.5, p.z - s.villager.z - 0.5);
        const s = [...h.spots.values()].filter(s => far(s) < 1 && Math.abs(p.y - s.villager.y) < 1.5).sort((a, b) => far(a) - far(b))[0];
        return !!s && (s.state === "found" || s.farmer && s.state !== "empty" || ["look", "open"].includes(s.state) && h.missing().length > 0);
      })
    };

    module.exports._halls = hallOf;   // for the tests
    const handle = fn => async (req, res) => { try { await fn(req); res.json(view()); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } }, at = `/${JOB}`;
    ctx.http.get(at, handle(() => {}));
    ctx.http.put(`${at}/settings`, handle(req => store.update(req.body || {})));
    ctx.http.post(`${at}/halls`, handle(req => mark(req.body || {})));
    ctx.http.post(`${at}/halls/:hall/chest`, handle(req => addChest(req.params.hall, req.body || {})));
    ctx.http.post(`${at}/halls/:hall/again`, handle(req => { const h = hallOf(req.params.hall); if (!h) throw fail(404, "No such hall"); h.again(); }));
    ctx.http.post(`${at}/halls/:hall/remove`, handle(req => drop(req.params.hall)));
    ctx.http.post(`${at}/bots/:id/start`, handle(req => { start(Number(req.params.id), req.body?.hall); store.setLeft(store.hallOf(Number(req.params.id)), false); }));
    ctx.http.post(`${at}/bots/:id/stop`, handle(async req => { const h = store.hallOf(Number(req.params.id)); await stop(Number(req.params.id)); if (h) store.setLeft(h, true); }));
    // Off unless somebody starts it: what the bot and the server tell each other about the villagers, for ten minutes at most.
    let recording = null; const said = res => fn => { try { fn(); res.json(recording ? recording.view() : { running: false, text: "" }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    ctx.http.get(`${at}/recording`, (req, res) => said(res)(() => {}));
    ctx.http.post(`${at}/recording`, (req, res) => said(res)(() => {
      const id = Number(req.body?.bot), min = Number(req.body?.minutes ?? 5), hall = hallOf(store.hallOf(id)); if (!(min > 0 && min <= 10)) throw fail(400, "minutes: more than 0, at most 10");
      const bot = botIn(id); if (!hall) throw fail(409, "That bot isn't working in a hall"); recording?.stop();
      recording = record({ bot, hall, ms: min * 60000, count: n => bot.inventory.items().reduce((t, i) => t + (i.name === n ? i.count : 0), 0) });
    }));
    ctx.schedule?.every?.(5000, () => { const sid = ctx.bots.storageBotId?.(), dim = sid != null && online(sid) && live.get(sid)?.game?.dimension; if (dim && dim !== store.storageIn()) store.setStorageIn(dim); readBuildings(); fresh(); staff(); for (const b of ctx.bots.list()) if (store.hallOf(b.id) && online(b.id)) launch(b.id); });
    shutdown = async () => { closing = true; recording?.stop(); await Promise.all([...runners.keys()].map(halt)); if (shared.jobs[JOB] === job) delete shared.jobs[JOB]; if (shared.librarianReroll === api) delete shared.librarianReroll; };
  },
  shutdown: () => shutdown()
};
