// Getting food. Where from (setting "source"):
//   foodchest: Food chests (storage plugin's Food role, or chests named Food / Bot Food) and
//              any chest positions listed on the page;
//   home:      /home, then Food chests and any chest or barrel close to where it lands.
// Option "useStorage" (either source): after the Food chests, any storage chest the storage
// index says holds allowed food, up to storageRange away (like the crafting bot's "whole
// storage network": the bot opens the chest itself and tells the storage plugin what the
// chest holds afterwards, so the counts stay right).
// Nothing close by (Food chest within walkMax, storage chest within storageRange): /home first.
// Chests known to hold food always come first, also a Food chest a longer walk away. Chests around
// home that nobody has looked into yet come last, and those known to hold none aren't opened at all.
const { Vec3 } = require("vec3");
const food = require("./food");
const clicks = require("./clicks");
const { openChest } = require("./open");
const teleport = require("./teleport");
const wait = ms => new Promise(r => setTimeout(r, ms));
const CONTAINERS = ["chest", "trapped_chest", "barrel"];
const NOT_FROM = new Set(["dropoff", "bringto", "destination", "ignore"]);   // never take food out of these
const FAR_FOOD = 160;     // on a food trip, a Food chest up to this far is walked to when nothing closer has food
const EMPTY_MS = 10 * 60000;   // a chest nobody keeps track of that held no food: not opened again for this long
const RAW_AT_MOST = 24;   // raw food a bot takes along when there is nothing cooked
const fmt = p => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;
const GEAR = /_(pickaxe|axe|shovel|hoe|sword)$|^(shears|fishing_rod|bow|crossbow|trident|mace|shield|flint_and_steel)$/;

function createRestock({ db = null, shared = () => globalThis.TorikBotShared || {}, goals = null, log = () => {} } = {}) {
  // Chests the storage plugin knows (read-only; empty without the storage plugin).
  // A bot of a storage of its own (core rc.121) only gets that one's chests.
  const ownStorages = bot => { const s = shared().storages, id = s?.idOfBot(bot); return id != null && s.idOf(id) != null ? { db: s.db(id), shared: s.shared(id) } : null; };
  function registered(bot) {
    const from = ownStorages(bot)?.db || db; if (!from) return [];
    const rows = more => from.prepare(`SELECT id,x,y,z,role,name,detected_name${more} FROM chests WHERE enabled=1`).all();
    try { return rows(",last_scanned_at"); } catch { try { return rows(""); } catch { return []; } }
  }
  // What the storage index knows of a registered chest: "ready", "raw" or "none"; null when nobody has looked into it.
  function contents(bot, cfg) {
    const from = ownStorages(bot)?.db || db, has = new Map(), names = [...food.allowedSet(cfg, bot)].filter(n => !food.GOLDEN.has(n)); let known = false;
    if (from && names.length) try {
      for (const r of from.prepare(`SELECT DISTINCT chest_id, item_name FROM chest_contents WHERE item_name IN (${names.map(() => "?").join(",")})`).all(...names)) if (!food.isRaw(r.item_name, cfg)) has.set(r.chest_id, "ready"); else if (!has.has(r.chest_id)) has.set(r.chest_id, "raw");
      known = true;
    } catch {}
    return r => r && known && r.last_scanned_at ? has.get(r.id) || "none" : null;
  }
  const emptySeen = new Map(), at = p => `${p.x},${p.y},${p.z}`;   // chests without a row that held no food -> when
  // A bot of a crew on its own (Base building) whose storage isn't there yet takes from no chest at all.
  const cutOff = bot => !!bot?.torikAlone?.(), closed = bot => cutOff(bot) && !ownStorages(bot);
  const storageApi = bot => { const own = ownStorages(bot), s = own ? own.shared.storage : cutOff(bot) ? bot.torikStorage?.() : shared().storage; return s && typeof s.sources === "function" ? s : null; };

  // Where food may be, nearest first: [{ pos: Vec3, id?, label }].
  function candidates(bot, cfg, { raw = false } = {}) {
    const out = [], seen = new Set();
    const add = (p, id, label, kind = "food") => { const k = `${p.x},${p.y},${p.z}`; if (seen.has(k)) return; seen.add(k); out.push({ pos: new Vec3(p.x, p.y, p.z), id, label, kind, range: kind === "storage" ? Math.max(cfg.walkMax, cfg.storageRange || 128) : cfg.walkMax }); };
    const apart = cutOff(bot) || !!ownStorages(bot), rows = closed(bot) ? [] : registered(bot), byPos = new Map(rows.map(r => [`${r.x},${r.y},${r.z}`, r]));
    for (const p of apart ? [] : cfg.foodChests || []) { const r = byPos.get(`${p.x},${p.y},${p.z}`); add(p, r?.id, `food chest at ${fmt(p)}`); }
    for (const r of rows.filter(r => r.role === "food")) add(r, r.id, r.detected_name || r.name || `Food chest at ${fmt(r)}`);
    if (apart || cfg.useStorage) for (const s of storageFood(bot, cfg, { raw })) add(s.chest, s.chest.id, s.chest.detected_name || s.chest.name || `storage chest at ${fmt(s.chest)}`, "storage");
    // Food chests first (nearest first), then storage chests (nearest first).
    const me = bot.entity.position;
    return out.sort((a, b) => Number(a.kind === "storage") - Number(b.kind === "storage") || a.pos.distanceTo(me) - b.pos.distanceTo(me));
  }
  // Storage index rows of allowed (fetchable) food: [{ chest, name, count }].
  function storageFood(bot, cfg, { raw = false } = {}) {
    const api = storageApi(bot); if (!api) return [];
    const out = [];
    for (const name of food.allowedSet(cfg, bot)) {
      if (food.GOLDEN.has(name) || food.isRaw(name, cfg) !== raw) continue;
      let rows = []; try { rows = api.sources(name, { plain: true }); } catch {}
      for (const r of rows) if (r.chest && !NOT_FROM.has(r.chest.role)) out.push({ chest: r.chest, name, count: r.count });
    }
    return out;
  }
  // Is there ready food where a storage bot gets its own: a Food chest, and the Storage chests only with useStorage on?
  // Food it may not fetch is no reason to leave the raw food it can.
  const readyNear = (bot, cfg) => { const what = contents(bot, cfg); return registered(bot).some(r => r.role === "food" && what(r) === "ready") || (!!cfg.useStorage && storageFood(bot, cfg).length > 0); };
  // "At home": chests and barrels close to the bot that aren't Drop-Off / Bring-To / ignored.
  function homeContainers(bot, cfg) {
    if (cutOff(bot) || ownStorages(bot)) return [];
    const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id !== undefined);
    if (!ids.length || typeof bot.findBlocks !== "function") return [];
    const rows = new Map(registered(bot).map(r => [`${r.x},${r.y},${r.z}`, r])), holds = contents(bot, cfg), seen = new Set(), out = [];
    let found = [];
    try { found = bot.findBlocks({ matching: ids, maxDistance: cfg.homeSearch, count: 48 }); } catch {}
    for (const p of found) {
      if (seen.has(at(p))) continue;
      // Both halves of a double chest are one chest, and storage may know it by the other one.
      let both = [p]; try { const h = halves(bot, p).map(b => b.position); if (h.length) both = h; } catch {}
      for (const q of both) seen.add(at(q));
      const r = both.map(q => rows.get(at(q))).find(Boolean), has = holds(r), pos = r ? new Vec3(r.x, r.y, r.z) : p;
      if (r && NOT_FROM.has(r.role) || has === "none" || !r && Date.now() - emptySeen.get(at(p)) < EMPTY_MS) continue;
      out.push({ pos, id: r?.id, has, label: r ? (r.detected_name || r.name || `chest at ${fmt(p)}`) : `${bot.blockAt?.(p)?.name || "chest"} at ${fmt(p)}` });
    }
    return out.sort((a, b) => a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position));
  }
  const nearHome = bot => { try { if (cutOff(bot)) { const h = bot.torikHome?.(); return !!h && bot.entity.position.distanceTo(new Vec3(h.x, h.y, h.z)) < 48; } return !!shared().homeDump?.chestsNear?.(bot, 96)?.length; } catch { return false; } };

  // Walking with retries and holding something harmless: shared helpers in core (rc.27).
  const hands = require("./core-lib")("hands"), halves = (bot, p) => require("./core-lib")("open").halves(bot, p);
  const walker = hands.walker;
  const holdSafe = bot => hands.holdSafe(bot, { isFood: (b, i) => food.isFood(b, i) && food.plain(i) });
  async function goHome(bot, cfg, say, check) {
    const halt = () => { try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); } catch {} };
    return teleport.homeStill(bot, {
      homeCommand: cfg.homeCommand, rtpCommand: cfg.rtpCommand, waitMs: cfg.teleportWaitSeconds * 1000 + 5000,
      interrupted: () => { try { check(); return false; } catch { return true; } },
      say: (t, kind) => say(t, kind),
      settle: async () => { halt(); for (let i = 0; i < 20 && bot.entity && bot.entity.onGround === false; i++) await wait(250); await require("./core-lib").pace(bot, "teleport", 1000); },
      arrived: () => nearHome(bot)
    });
  }

  // Take allowed food from one chest, up to `need` items. Returns how many it took.
  async function takeFrom(bot, cfg, src, need, { say, check, clickDelayMs = 250, raw = false }) {
    await holdSafe(bot, cfg);
    check();
    const w = await openChest(bot, src.pos, { goals, walk: walker(bot), label: src.label, say: (t, kind) => { if (kind === "alert") say(t, "alert"); } });
    let took = 0;
    try {
      const c = clicks.create(bot, w, { delayMs: clickDelayMs, check, log: (lvl, t) => log(lvl, t) });
      await c.sync();
      const set = food.allowedSet(cfg, bot);
      const value = it => food.value(bot, it);
      src.sawRaw = w.slots.slice(0, w.inventoryStart).some(i => food.fetchable(bot, i, cfg, set, { raw: true }));
      if (src.id == null) { if (w.slots.slice(0, w.inventoryStart).some(i => food.fetchable(bot, i, cfg, set)) || src.sawRaw) emptySeen.delete(at(src.pos)); else emptySeen.set(at(src.pos), Date.now()); if (emptySeen.size > 500) emptySeen.delete(emptySeen.keys().next().value); }
      // Best food first, so the bot carries good food when the chest has a mix.
      const slots = [...Array(w.inventoryStart).keys()].filter(s => food.fetchable(bot, w.slots[s], cfg, set, { raw }))
        .sort((a, b) => Number(food.RISKY.has(w.slots[a].name)) - Number(food.RISKY.has(w.slots[b].name)) || value(w.slots[b]) - value(w.slots[a]));
      for (const s of slots) {
        if (took >= need) break;
        const it = w.slots[s]; if (!it || !food.fetchable(bot, it, cfg, set, { raw })) continue;
        const room = c.emptyInv().length || c.inv().some(x => w.slots[x]?.name === it.name && w.slots[x].count < (it.stackSize || 64));
        if (!room) { say("no room left in the inventory for more food", "alert"); break; }
        const left = need - took;
        const moved = it.count > left ? await c.takeExact(s, left) : await c.shift(s);
        took += moved;
      }
    } finally {
      // A registered chest: tell the storage plugin what it holds now (the window is the truth).
      const api = storageApi(bot);
      if (src.id != null && api?.reportContents && bot.currentWindow === w) {
        try { api.reportContents(src.id, w.slots.slice(0, w.inventoryStart).filter(Boolean), { by: "auto eat", registry: bot.registry }); }
        catch (e) { log("warn", `couldn't update the storage counts for ${src.label}: ${e.message}`); }
      }
      try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {}
      await require("./core-lib").pace(bot, "window", 300);
    }
    return took;
  }

  // Fill up to cfg.carry. travel: /home first when the food is far (or source is "home" and
  // the bot isn't home). Returns { took, have, wanted, wentHome, message }.
  async function restock(bot, cfg, { travel = true, say = () => {}, check = () => {} } = {}) {
    const have0 = food.count(bot, cfg), wanted = Math.max(0, cfg.carry - have0);
    if (!wanted) return { took: 0, have: have0, wanted, message: `already carries ${have0} food` };
    if (!bot.entity) return { took: 0, have: have0, wanted, message: "not in the world" };
    let wentHome = false;
    const near = () => candidates(bot, cfg).filter(s => s.pos.distanceTo(bot.entity.position) <= s.range);
    const needHome = cfg.source === "home" ? !(near().length || nearHome(bot)) : !near().length;
    if (needHome && travel) {
      say(cfg.source === "home" ? "going home for food" : "no food chest close by; going home first", "info");
      wentHome = await goHome(bot, cfg, say, check);
      if (!wentHome) say(`${cfg.homeCommand} didn't go through; looking for food where it is`, "alert");
      check();
    }
    // No storage plugin: look into the picked chests first, so it knows which hold food.
    if ((cutOff(bot) || cfg.useStorage) && storageApi(bot)?.refresh) { await storageApi(bot).refresh(bot, { goals, walk: walker(bot), say, check }); check(); }
    // In this order: Food chests, the chests around home that hold food, storage chests, Food chests further
    // away, and last the chests around home nobody has looked into. A Food chest known to be empty goes to
    // the end of its group: somebody may have filled it since.
    const me = bot.entity.position, holds = contents(bot, cfg), rows = new Map(registered(bot).map(r => [r.id, r]));
    const none = s => Number(holds(rows.get(s.id)) === "none"), emptyLast = l => l.sort((a, b) => none(a) - none(b));   // sort keeps the order of equal ones
    let list = near(), unknown = [];
    const foods = emptyLast(list.filter(s => s.kind === "food")), stored = list.filter(s => s.kind === "storage");
    const reach = Math.max(cfg.walkMax, cfg.storageRange || 0, travel ? FAR_FOOD : 0);
    const far = (candidates(bot, cfg).filter(s => s.kind === "food" && s.pos.distanceTo(me) > s.range && s.pos.distanceTo(me) <= reach && !none(s)));
    let around = [];
    if (cfg.source === "home") {
      const extra = homeContainers(bot, cfg).filter(h => ![...list, ...far].some(s => s.pos.equals(h.pos)));
      around = extra.filter(h => h.has === "ready"); unknown = extra.filter(h => h.has !== "ready").map(h => ({ ...h, unknown: true, rawOnly: h.has === "raw" }));
    }
    list = [...foods, ...around, ...stored, ...far];
    // Nothing ready to eat anywhere: raw food is better than none (index.js cooks it, if there is a furnace).
    const rawToo = cfg.cookRaw && !have0;
    if (rawToo) list = list.concat(candidates(bot, cfg, { raw: true }).filter(s => s.kind === "storage" && s.pos.distanceTo(bot.entity.position) <= s.range && !list.some(x => x.pos.equals(s.pos))).map(s => ({ ...s, rawOnly: true })));
    list = list.concat(unknown.filter(h => !list.some(s => s.pos.equals(h.pos))));
    if (!list.length && (cutOff(bot) || ownStorages(bot))) return { took: 0, have: have0, wanted, wentHome, message: "the bot's own storage has no food close by" };
    if (!list.length) {
      const why = cfg.source === "home" ? `no chest or barrel within ${cfg.homeSearch} blocks of home`
        : cfg.useStorage ? (storageApi(bot) ? `no Food chest within ${cfg.walkMax} blocks and no ${storageApi(bot).basic ? "chest it takes from" : "storage chest"} within ${Math.max(cfg.walkMax, cfg.storageRange)} that ${storageApi(bot).basic ? "" : "the storage index says "}holds allowed food` : "no Food chest within reach, and the storage plugin isn't running (needed for the storage network option)")
        : `no Food chest within reach (${storageApi(bot)?.basic ? "mark a chest as food for the bots on the Your chests page" : "give a chest the Food role in Chest Manager, name it Food"}, or list one on the Auto eat page)`;
      return { took: 0, have: have0, wanted, wentHome, message: why };
    }
    let took = 0, tried = 0;
    for (const src of list) {
      const need = cfg.carry - food.count(bot, cfg);
      if (need <= 0 || took && src.unknown) break;   // some food is enough to stop searching
      if (src.rawOnly) continue;
      check();
      tried++;
      try {
        const n = await takeFrom(bot, cfg, src, need, { say, check });
        if (n) say(`took ${n} food from ${src.label}`, "info");
        took += n;
      } catch (e) {
        if (e.cancelled) throw e;
        say(`couldn't take food from ${src.label}: ${e.message}`, "alert");
      }
      if (!bot.inventory.emptySlotCount?.()) break;
    }
    if (!took && rawToo) for (const src of list) {
      if (!src.rawOnly && !src.sawRaw) continue;
      const want = Math.min(wanted, RAW_AT_MOST) - food.rawCount(bot, cfg);
      if (want <= 0 || !bot.inventory.emptySlotCount?.()) break;
      check();
      try { const n = await takeFrom(bot, cfg, src, want, { say, check, raw: true }); if (n) { say(`no cooked food left, took ${n} raw food from ${src.label}`, "info"); return { took: 0, raw: n, have: 0, wanted, wentHome, tried, message: `found only raw food, took ${n}` }; } }
      catch (e) { if (e.cancelled) throw e; say(`couldn't take food from ${src.label}: ${e.message}`, "alert"); }
    }
    const have = food.count(bot, cfg);
    return { took, have, wanted, wentHome, tried, message: took ? `took ${took} food (now carries ${have})` : `found no allowed food in ${tried} chest${tried === 1 ? "" : "s"}` };
  }

  return { restock, candidates, storageFood, readyNear, homeContainers, goHome, takeFrom };
}
module.exports = { createRestock };
