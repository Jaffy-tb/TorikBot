// What the bot needs in its bag (a lectern per villager, paper or emeralds to lock trades, an axe), and
// where it gets it: the hall's own chests, a chest with the name from the settings, and storage or
// Your chests near the hall. Never from further away or from another base's storage (reach.js).
const { ask } = require("./util");
const { world } = require("./reach");
const { AXES, plural } = require("./work");
const { atTable } = require("./craft");
const farmers = require("./farmers");
const { PLUG } = require("./hall");
const NEAR = 128, FREE = 8, CROP_FREE = 4, PLUGS = ["cobblestone", "cobbled_deepslate", "dirt", "oak_planks", "stone", "netherrack", "end_stone"], PURSE = 64;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// The trades that lock a villager and cost only paper, emeralds or a book: [{ index, pay, price, also, gives }],
// the cheapest first. Selling paper brings an emerald in; anything else costs some.
function options(offers) {
  return (offers || []).filter(o => o.left > 0 && ["paper", "emerald"].includes(o.pay) && (!o.also || (o.also === "book" && o.alsoCount <= 64)))
    .sort((a, b) => (a.pay === "emerald") - (b.pay === "emerald") || a.price - b.price);
}
const affordable = (offers, have) => options(offers).find(o => have(o.pay) >= o.price && (!o.also || have(o.also) >= o.alsoCount)) || null;

function createSupplies({ bot, id, hall, store, db, lib, shared, storage, goals, run, walk, say, log, now = Date.now, stowing = () => () => {} }) {
  const { inventory: inv, chests } = lib("trade"), have = n => inv.countInInventory(bot, n), base = { goals, walk, say: () => {}, check: run.check, alsoHold: i => ["emerald", "paper", "book", "lectern", "bookshelf", "composter", ...farmers.CROPS].includes(i.name) || PLUG.test(i.name) };
  const tried = {}, looked = new Map(); let stuck = false, probed = 0, shopAt = 0, order = null, asked = 0, last = { at: 0, got: 0 };
  const hasAxe = () => bot.inventory.items().some(i => AXES.includes(i.name)), free = () => inv.emptyInventorySlots(bot);
  const near = p => { const h = hall.info(); return dist(p, h) <= NEAR || [...hall.spots.values()].some(s => dist(p, s.villager) <= NEAR); };

  // What is worth carrying now: { item: count }.
  function wants() {
    const spots = [...hall.spots.values()], alive = spots.filter(s => ["look", "open", "found", "stuck"].includes(s.state)), held = spots.filter(s => s.state === "found"), out = {};
    const books = alive.filter(s => !s.farmer), back = hall.lent(), bare = books.filter(s => s.hasLectern === false).length + back.filter(s => !s.farmer).length; if (books.length || bare) out.lectern = Math.min(16, bare + 1);
    const plots = alive.concat(back).filter(s => s.farmer && s.hasLectern === false).length; if (plots) out.composter = plots;
    if (books.length && hall.missing().length + held.length) {
      out.paper = Math.min(384, 24 * Math.max(4, held.filter(s => !s.farmer).length + 2));
      out.emerald = Math.min(192, Math.max(32, held.reduce((n, s) => n + (options(s.offers).find(o => o.pay === "emerald")?.price || 0), 0)));
    }
    return out;
  }
  // The same for the hall as a whole, for the page and for other plugins: what is missing until every spot is locked.
  function lacking() {
    const spots = [...hall.spots.values()].filter(s => s.state !== "locked"), villagers = spots.filter(s => s.state !== "empty"), out = {};
    const lecterns = villagers.filter(s => !s.farmer && s.hasLectern === false).length + hall.lent().filter(s => !s.farmer).length - have("lectern"); if (lecterns > 0) out.lectern = lecterns;
    const paper = villagers.filter(s => !s.farmer && s.state === "found" && !affordable(s.offers, have)).length * 24; if (paper) out.paper = paper;
    return out;
  }
  async function takeFrom(w, list, got) {
    for (const [item, n] of Object.entries(list)) {
      const need = n - have(item); if (need <= 0 || free() <= FREE) continue;
      const k = await inv.takeFromChest(bot, w, item, { keepFree: FREE, max: need, exact: item === "lectern" || item === "composter", check: run.check }); if (k) got[item] = (got[item] || 0) + k;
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
  const canMake = item => !!shared().building?.handmade?.make && !(now() - (tried[item] || 0) <= 10 * 60000 && tried[item]);
  async function make(item, count) {
    const hand = shared().building?.handmade;
    if (hand?.raw && hand.make && now() - (tried[item] || 0) > 10 * 60000) {
      const bag = () => bot.inventory.items().map(i => ({ name: i.name, count: i.count })), raw = () => ask(() => hand.raw(bot.registry, [{ item, count: have(item) + count }], bag())); let list = null;
      if (item === "lectern" && have("bookshelf") < count) { const before = last; await fetch({ bookshelf: count }); last = before; }   // bought ones that were put away
      // Not enough for all of them? Then for one.
      for (const n of count > 1 && item !== "paper" ? [count, 1] : [count]) { count = n; list = raw(); if (list?.length && !list.some(r => r.cannot)) { await fetch(Object.fromEntries(list.map(r => [r.item, r.count + have(r.item)]))); list = raw(); } if (!list?.length) break; }
      if (list && !list.length) {
        const n = have(item); say(`making ${count} ${item}`, "info");
        try {
          // The floor of a spawnproof base has no room for a table: then the nearest one that stands somewhere.
          try { await run.race(hand.make(bot, item, count, { say: t => say(t, "info"), check: run.check, log })); }
          catch (e) { run.rethrow(e); if (!e.noRoom || !await atTable({ bot, lib, goals, run, walk, hand, item, count, log })) throw e; }
        } catch (e) { run.rethrow(e); tried[item] = now(); say(`couldn't make ${item}: ${e.message}`, "alert"); }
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

  // Something plain to put in front of the villagers that wait. One kind is enough, whichever there is most of.
  const plugs = () => bot.inventory.items().filter(i => PLUG.test(i.name) && inv.plain(i)).reduce((n, i) => n + i.count, 0);
  async function getPlugs(count) {
    if (plugs() >= count || now() - (looked.get("plugs") || 0) < 5 * 60000) return plugs(); looked.set("plugs", now());
    const kinds = bot.inventory.items().some(i => /_pickaxe$/.test(i.name)) ? PLUGS : ["dirt", "oak_planks"], before = last;   // without a pickaxe stone breaks to nothing
    const api = store.config().useStorage ? storage()?.api : null, stock = n => ask(() => api.sources(n, { plain: true }), []).filter(r => r.chest && near(r.chest)).reduce((k, r) => k + r.count, 0), most = api?.sources ? kinds.map(n => [n, stock(n)]).sort((a, b) => b[1] - a[1])[0] : null;
    await fetch({ [most?.[1] ? most[0] : kinds[0]]: Math.min(64, count) }); last = before; return plugs();
  }

  // ---- Crops for the farmers
  // Where a crop lies: { rows: storage chests, chests: others, count: what may go }. Storage keeps some to plant and to eat.
  const stockOf = item => { const api = store.config().useStorage ? storage()?.api : null; return api?.sources ? ask(() => api.sources(item, { plain: true }), []).filter(r => r.chest && near(r.chest)) : []; };
  // What the base's fields still need to be planted with (Base building 1.1.43 on) stays too: a field that fills up brings far more than the first sales.
  const planting = item => { const b = hall.info().build; return b == null ? 0 : (ask(() => shared().building.planting?.(b), []) || []).reduce((n, x) => n + (x?.item === item && x.count > 0 ? x.count : 0), 0); };
  const spare = item => Math.max(0, stockOf(item).reduce((n, r) => n + r.count, 0) - planting(item) - Math.min(store.config().keepCrops, hall.farmerSpots().some(f => f.state === "found") ? 32 : Infinity));   // the first sales, which lock a farmer, come first
  // A farm that fills its own chest (Base building's pumpkin and melon farms): nobody else empties that one.
  let farms = { at: 0, list: [] };
  function farmChests(item) {
    const h = hall.info(); if (h.build == null) return [];
    if (now() - farms.at > 10 * 60000) farms = { at: now(), list: (ask(() => shared().building.rooms(h.build), []) || []).filter(r => r.done && farmers.CROPS.includes(r.type)).map(r => ({ item: r.type, chests: (r.chests || []).slice(0, 8) })) };
    return farms.list.filter(f => f.item === item).flatMap(f => f.chests);
  }
  // Up to `most` of a crop in the bag: from storage, the farm's own chest, the hall's chests. Returns how many it carries.
  async function getCrop(item, most) {
    const start = have(item), rows = [...new Map(stockOf(item).map(r => [r.chest.id, r.chest])).values()], n = Math.min(most - start, spare(item)), others = [];
    if (n > 0 && rows.length) await chests.takeFromNetwork(bot, { api: storage().api, item, need: n, chests: rows, ...base, by: "librarian-reroll", keepFree: CROP_FREE, exact: true });
    const seen = new Set(); for (const c of [...farmChests(item), ...(hall.info().chests || [])]) if (!seen.has(`${c.x},${c.y},${c.z}`) && !rows.some(r => dist(r, c) < 1.1)) { seen.add(`${c.x},${c.y},${c.z}`); others.push(c); }
    for (const c of others) {
      const k = `${item}@${c.x},${c.y},${c.z}`; if (have(item) >= most || free() <= CROP_FREE || now() - (looked.get(k) || 0) < 10 * 60000) continue;
      try { const r = await chests.useChest(bot, c, { ...base, label: `the chest with ${plural(item)}` }, w => inv.takeFromChest(bot, w, item, { keepFree: CROP_FREE, max: most - have(item), check: run.check })); looked.set(k, r.value ? 0 : now()); } catch (e) { run.rethrow(e); looked.set(k, now()); log("info", e.message); }
    }
    if (have(item) > start) say(`took ${have(item) - start} ${plural(item)} to sell`, "info"); return have(item);
  }
  const inStock = item => stockOf(item).reduce((n, r) => n + r.count, 0), room = () => Math.max(0, free() - FREE);
  // Up to this many in the bag, out of storage and the hall's chests. Not a round for supplies: that one's timing stays.
  async function carry(list) { const before = last; await fetch(list); last = before; }
  // What the crops brought and the books that were bought go into storage, except emeralds the hall itself still needs.
  // bought: books were just bought, they don't wait for the next round. A trip for the emeralds of a sale may have been seconds ago.
  async function bank(bought = false) {
    const books = hall.copies() ? have("enchanted_book") : 0, open = hall.missing().length + hall.lent().length > 0, keep = open ? PURSE * 2 : 0, all = have("emerald"); if (!books && all < keep + PURSE && !(all && !open)) return 0; if (!bought && now() - (looked.get("bank") || 0) < (books && !stuck ? 30000 : 5 * 60000)) return 0; looked.set("bank", now());
    const name = chests.dumpChestName(db), own = storage(); if (!own) return 0; const stowed = books ? stowing() : null;
    const r = await chests.withNamedChest(bot, { ...base, name, known: own.main ? ask(() => chests.namedSpots(db, name), []).filter(near) : [], search: NEAR, probeRadius: 0 }, async w => {
      const slots = inv.playerSlots(w).filter(s => w.slots[s]?.name === "emerald").sort((a, b) => w.slots[a].count - w.slots[b].count), stay = new Set(); let n = 0; for (const s of slots) if (n < keep) { stay.add(s); n += w.slots[s].count; }
      await inv.putIntoChest(bot, w, i => i.name === "emerald" && !stay.has(i.slot) || hall.copies() && i.name === "enchanted_book", { check: run.check }); return { done: have("emerald") <= keep + PURSE && !(hall.copies() && have("enchanted_book")) };
    }); if (books > have("enchanted_book")) stowed?.(); run.check();
    stuck = books > 0 && have("enchanted_book") >= books;
    if (books && books > have("enchanted_book")) { const t = `put ${books - have("enchanted_book")} enchanted books into storage`; say(t, "info"); log("info", t); }
    const put = all - have("emerald"); if (put > 0) { say(`put ${put} emeralds into storage`, "info"); log("info", `put ${put} emeralds into storage`); } else if (r.problems.length && have("enchanted_book") >= books) log("info", `${books ? "books and emeralds stay" : "emeralds stay"} in the bag: ${r.problems[0]}`); return put;
  }
  // The very first lectern, when nothing in the hall or its storage makes one: from the server's shop, if that is allowed.
  // Never what the bot could make itself: a bag without room or a table in the way is no reason to spend money.
  const wood = () => Object.keys(bot.registry.itemsByName).some(n => /_(planks|log|stem|slab)$/.test(n) && (have(n) || inStock(n)));
  const makeable = item => !!shared().building?.handmade?.make && wood() && (item !== "lectern" || ["bookshelf", "book", "leather"].some(n => have(n) || inStock(n)));
  async function buyFirst(item) {
    if (!store.config().shop || free() < 2 || makeable(item)) return false;
    const shop = shared().shop; if (!store.config().shop || !shop?.buy || now() - shopAt < 30 * 60000) return false; shopAt = now();
    const quiet = { check: run.check, say: t => say(t, "info") };
    try {
      const seen = await run.race(shop.look(id, quiet)); if (seen && seen.ok === false && !seen.partial) return false; const p = shop.price(item); if (!p?.sells || !(p.buyEach > 0)) return false;
      const r = await run.race(shop.buy(id, item, 1, { maxCost: p.buyEach * 1.1, purpose: "librarian-reroll", ...quiet })); if (r.got) log("info", `bought ${r.got} ${item} for ${r.spent}`); else log("info", `couldn't buy a ${item}: ${r.why || r.code}`); return r.got > 0;
    } catch (e) { run.rethrow(e); log("info", `couldn't buy a ${item}: ${e.message}`); return false; }
  }

  // Makes room for `slots` stacks to sell. Same things go together first; then what the bot has no use for goes into
  // storage. A bag full of single emeralds and poisonous potatoes sold nothing for half an hour.
  async function clearBag(slots) {
    const want = slots + CROP_FREE, L = lib("trade").leftovers; if (free() >= want) return; if (inv.mergeStacks) await run.race(inv.mergeStacks(bot, { check: run.check }));
    if (free() >= want || !L || !storage() || now() - (looked.get("clear") || 0) < 5 * 60000) return;
    const others = i => Object.entries(shared().jobs || {}).some(([k, j]) => k !== "librarian-reroll" && ask(() => !!j?.has?.(id) && !!j.keep?.(i, id), false)); let plugs = 0;
    const rules = { needs: i => PLUG.test(i.name) ? ++plugs <= 2 : base.alsoHold(i) || /^(sugar_cane|leather|crafting_table)$/.test(i.name) || others(i), foods: bot.registry.foodsByName };   // two stacks to plug cells with are plenty
    const pick = w => { plugs = 0; return new Set(L.spareSlots(inv.playerSlots(w), s => w.slots[s], rules)); }, all = [...pick(bot.inventory)].map(s => bot.inventory.slots[s]); if (!all.length) return;
    looked.set("clear", now()); const name = chests.dumpChestName(db), own = storage(), text = L.describe(all); say(`putting ${text} into storage, to have room for crops`, "info");
    const r = await chests.withNamedChest(bot, { ...base, name, known: own.main ? ask(() => chests.namedSpots(db, name), []).filter(near) : [], search: NEAR, probeRadius: 0 }, async w => { const s = pick(w), items = new Set([...s].map(s => w.slots[s])); await inv.putIntoChest(bot, w, i => items.has(i), { check: run.check }); return { done: !pick(w).size }; });
    run.check(); log("info", pick(bot.inventory).size && r.problems.length ? `the bag stays full: ${r.problems[0]}` : `put ${text} into storage, to have room for crops`);
  }

  // The things the trades gave go into the hall's chest when the bag fills up.
  async function unload() {
    const lacks = hall.lent().length || [...hall.spots.values()].some(s => ["look", "open"].includes(s.state) && !s.farmer && s.hasLectern === false), pick = i => i.name === "enchanted_book" && (!hall.copies() || free() < 3) || i.name === "bookshelf" && !lacks;   // bookshelves become lecterns
    if (free() >= 5 || !bot.inventory.items().some(pick)) return;
    for (const c of known().slice(0, 4)) { try { await chests.useChest(bot, c, base, w => inv.putIntoChest(bot, w, pick, { check: run.check })); } catch (e) { run.rethrow(e); } if (!bot.inventory.items().some(pick)) return; }
    if (free() < 2) say("the bag is full and there is no chest to put the bought books into", "alert");
  }
  // Places outside the hall that it may have to walk to: farms with a chest of their own, and crafting tables.
  let tables = { at: 0, list: [] };
  function places() {
    const id = bot.registry.blocksByName.crafting_table?.id;
    if (shared().building?.handmade && now() - tables.at > 10 * 60000) tables = { at: now(), list: ask(() => bot.findBlocks({ matching: id, maxDistance: 96, count: 8 }), []) || [] };
    return [...tables.list, ...store.config().crops.flatMap(farmChests)];
  }
  return { have, wants, canMake, places, lacking, fetch, mayFetch, make, unload, clearBag, free, hasAxe, plugs, getPlugs, getCrop, spare, planting, farmChests, inStock, room, carry, bank, buyFirst };
}
module.exports = { createSupplies, options, affordable };
