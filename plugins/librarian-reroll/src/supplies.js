// What the bot needs in its bag (a lectern per villager, paper or emeralds to lock trades, an axe), and
// where it gets it: the hall's own chests, a chest with the name from the settings, and storage or
// Your chests near the hall. Never from further away or from another base's storage (reach.js).
const { ask } = require("./util");
const { world } = require("./reach");
const { AXES } = require("./work");
const NEAR = 128, FREE = 8;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// The trades that lock a villager and cost only paper, emeralds or a book: [{ index, pay, price, also, gives }],
// the cheapest first. Selling paper brings an emerald in; anything else costs some.
function options(offers) {
  return (offers || []).filter(o => o.left > 0 && ["paper", "emerald"].includes(o.pay) && (!o.also || (o.also === "book" && o.alsoCount <= 64)))
    .sort((a, b) => (a.pay === "emerald") - (b.pay === "emerald") || a.price - b.price);
}
const affordable = (offers, have) => options(offers).find(o => have(o.pay) >= o.price && (!o.also || have(o.also) >= o.alsoCount)) || null;

function createSupplies({ bot, hall, store, db, lib, shared, storage, goals, run, walk, say, log, now = Date.now }) {
  const { inventory: inv, chests } = lib("trade"), have = n => inv.countInInventory(bot, n), base = { goals, walk, say: () => {}, check: run.check, alsoHold: i => ["emerald", "paper", "book", "lectern"].includes(i.name) };
  const tried = {}; let probed = 0, order = null, asked = 0, last = { at: 0, got: 0 };
  const hasAxe = () => bot.inventory.items().some(i => AXES.includes(i.name)), free = () => inv.emptyInventorySlots(bot);
  const near = p => { const h = hall.info(); return dist(p, h) <= NEAR || [...hall.spots.values()].some(s => dist(p, s.villager) <= NEAR); };

  // What is worth carrying now: { item: count }.
  function wants() {
    const spots = [...hall.spots.values()], alive = spots.filter(s => ["look", "open", "found", "stuck"].includes(s.state)), held = spots.filter(s => s.state === "found"), out = {};
    const bare = alive.filter(s => s.hasLectern === false).length; if (alive.length) out.lectern = Math.min(16, bare + 1);
    if (alive.length && hall.missing().length + held.length) {
      out.paper = Math.min(384, 24 * Math.max(4, held.length + 2));
      out.emerald = Math.min(192, Math.max(32, held.reduce((n, s) => n + (options(s.offers).find(o => o.pay === "emerald")?.price || 0), 0)));
    }
    return out;
  }
  // The same for the hall as a whole, for the page and for other plugins: what is missing until every spot is locked.
  function lacking() {
    const spots = [...hall.spots.values()].filter(s => s.state !== "locked"), villagers = spots.filter(s => s.state !== "empty"), out = {};
    const lecterns = villagers.filter(s => s.hasLectern === false).length - have("lectern"); if (lecterns > 0) out.lectern = lecterns;
    const paper = villagers.filter(s => s.state === "found" && !affordable(s.offers, have)).length * 24; if (paper) out.paper = paper;
    return out;
  }
  async function takeFrom(w, list, got) {
    for (const [item, n] of Object.entries(list)) {
      const need = n - have(item); if (need <= 0 || free() <= FREE) continue;
      const k = await inv.takeFromChest(bot, w, item, { keepFree: FREE, max: need, exact: item === "lectern", check: run.check }); if (k) got[item] = (got[item] || 0) + k;
    }
    if (!hasAxe()) { const axe = AXES.find(n => w.slots.slice(0, w.inventoryStart).some(i => i?.name === n)); if (axe) { const slot = w.slots.findIndex((i, s) => s < w.inventoryStart && i?.name === axe); await bot.clickWindow(slot, 0, 1); await inv.sync(bot, w); if (hasAxe()) got.axe = 1; } }
  }
  const short = list => Object.entries(list).some(([i, n]) => have(i) < n) || !hasAxe();
  const inWorld = name => `${name}@${world(hall.info().dimension)}`;   // chests found by name are remembered per world
  const known = () => { const cfg = store.config(); return [...(hall.info().chests || []), ...(store.named()[inWorld(cfg.chestName).toLowerCase()] || []), ...(storage()?.main ? ask(() => chests.namedSpots(db, cfg.chestName), []) : [])].filter(near); };

  // One round past the chests. Returns what it got: { item: count }.
  async function fetch(list = wants()) {
    const got = {}, cfg = store.config(), seen = new Set(), problems = [];
    for (const c of hall.info().chests || []) {
      const k = `${c.x},${c.y},${c.z}`; if (!short(list) || seen.has(k)) continue; seen.add(k);
      try { await chests.useChest(bot, c, { ...base, label: "the hall's supply chest" }, w => takeFrom(w, list, got)); } catch (e) { run.rethrow(e); problems.push(e.message); }
    }
    if (short(list)) {
      const spots = known().filter(c => !(hall.info().chests || []).some(h => dist(h, c) < 1)), probe = !spots.length && !(hall.info().chests || []).length && now() - probed > 30 * 60000;
      if (probe) probed = now();
      if (spots.length || probe) { const r = await chests.withNamedChest(bot, { ...base, name: cfg.chestName, known: spots, search: NEAR, probeRadius: probe ? 24 : 0, probeMax: 12, remember: (n, p) => store.remember(inWorld(n), p), forget: (n, p) => store.forget(inWorld(n), p) }, async w => { await takeFrom(w, list, got); return { done: !short(list) }; }); run.check(); if (spots.length) problems.push(...r.problems); }
    }
    const api = cfg.useStorage ? storage()?.api : null;
    if (api?.sources) {
      if (api.refresh) await run.race(api.refresh(bot, { goals, walk, say: () => {}, check: run.check }).catch(run.rethrow));
      for (const [item, n] of Object.entries({ ...list, ...(hasAxe() ? {} : Object.fromEntries(AXES.slice(1, 5).map(a => [a, 1]))) })) {
        const need = n - have(item); if (need <= 0 || free() <= FREE || (AXES.includes(item) && hasAxe())) continue;
        const rows = ask(() => api.sources(item, { plain: true }), []).map(r => r.chest).filter(c => c && near(c)); if (!rows.length) continue;
        const r = await chests.takeFromNetwork(bot, { api, item, need, chests: rows, ...base, by: "librarian-reroll", keepFree: FREE, exact: true });
        if (r.got) got[item] = (got[item] || 0) + r.got; problems.push(...r.problems);
      }
    }
    last = { at: now(), got: Object.values(got).reduce((a, b) => a + b, 0) };
    if (last.got) say(`took ${Object.entries(got).map(([i, n]) => `${n} ${i.replace(/_/g, " ")}`).join(", ")}`, "info");
    else if (problems.length) say(problems[0], "alert");
    return got;
  }
  // Another round is worth it: the last one brought something, or some time has passed.
  const mayFetch = () => last.got > 0 || now() - last.at > 2 * 60000;

  // Nothing in the chests: make it from sugar cane, logs and leather in them (Base building knows how),
  // or let the Crafting bot make it when its storage is near.
  async function make(item, count) {
    const hand = shared().building?.handmade;
    if (hand?.raw && hand.make && now() - (tried[item] || 0) > 10 * 60000) {
      const bag = () => bot.inventory.items().map(i => ({ name: i.name, count: i.count })), raw = () => ask(() => hand.raw(bot.registry, [{ item, count: have(item) + count }], bag()));
      let list = raw(); if (list?.length && !list.some(r => r.cannot)) { await fetch(Object.fromEntries(list.map(r => [r.item, r.count + have(r.item)]))); list = raw(); }
      if (list && !list.length) {
        const n = have(item); say(`making ${count} ${item}`, "info");
        try { await run.race(hand.make(bot, item, count, { say: t => say(t, "info"), check: run.check, log })); } catch (e) { run.rethrow(e); tried[item] = now(); say(`couldn't make ${item}: ${e.message}`, "alert"); }
        if (have(item) > n) return true;
      } else tried[item] = now() - 8 * 60000;   // nothing to make it from: look again in two minutes
    }
    const craft = shared().crafting, dump = storage()?.main && ask(() => chests.namedSpots(db, chests.dumpChestName(db)), []).some(near);
    if (craft?.request && store.config().useStorage && dump) {
      const state = order && ask(() => craft.orderStatus(order.id)); if (order && ["queued", "waiting", "running"].includes(state?.status)) return false;
      if (now() - asked < 30 * 60000) return false;
      asked = now(); try { order = craft.request(item, count, { requester: "librarian reroll" }); say(`asked Crafting for ${count} ${item}s`, "info"); } catch (e) { log("info", `Crafting can't make ${item}s: ${e.message}`); }
    }
    return false;
  }

  // The things the trades gave go into the hall's chest when the bag fills up.
  async function unload() {
    const pick = i => ["enchanted_book", "bookshelf"].includes(i.name); if (free() >= 5 || !bot.inventory.items().some(pick)) return;
    for (const c of known().slice(0, 4)) { try { await chests.useChest(bot, c, base, w => inv.putIntoChest(bot, w, pick, { check: run.check })); } catch (e) { run.rethrow(e); } if (!bot.inventory.items().some(pick)) return; }
    if (free() < 2) say("the bag is full and there is no chest to put the bought books into", "alert");
  }
  return { have, wants, lacking, fetch, mayFetch, make, unload, hasAxe };
}
module.exports = { createSupplies, options, affordable };
