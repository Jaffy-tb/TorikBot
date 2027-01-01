// Runs crafting orders on the crafting bot, one at a time.
//
// One round of an order:
//  1. Plan: how many can be made from what is in storage AND fits in the bot's inventory.
//  2. The storage bot carries the ingredients to the supply chest (a Bring-To chest), through
//     the storage plugin's own delivery task. The storage index drops as each storage chest
//     is emptied, so the Item Storage page never counts items that left.
//  3. The crafting bot takes them out of the supply chest, walks to the nearest crafting
//     table and crafts (intermediate items first, e.g. planks, then sticks).
//  4. It puts everything it made and anything left over into the dumpchest (a Drop-Off
//     chest), and the storage bot sorts it back into storage.
// Big orders take several rounds.
//
// Who goes first (1.10.0, turns.js): orders from people and other plugins go before those of the
// standing rules. A rule's order is made in parts of about a minute, and between two parts it steps
// aside for anything urgent and carries on later.
const recipes = require("./recipes");
const rules = require("./rules");
const condenserMod = require("./condenser");
const buyingMod = require("./buying");
const purposes = require("./purpose");
const turnsMod = require("./turns");
const clicks = require("./clicks");
const { openChest } = require("./open");
const { Vec3 } = require("vec3");

// Gear the crafting bot keeps (never dumped): tools, weapons, armour and the like.
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush)$/;
const wait = ms => new Promise(r => setTimeout(r, ms));
const { pace } = require("./core-lib");   // bot speed (Settings → General)
class Cancelled extends Error { constructor() { super("Cancelled"); this.cancelled = true; } }

function createWorker({ goals = null, openWindow = null, store, log = () => {}, notify = () => {}, botOf, botName, shared = () => globalThis.TorikBotShared || {}, cancelTask = () => {}, now = Date.now, pause = pace, relog = () => {} }) {
  let stopping = false;   // TorikBot is shutting down (a restart): start nothing, stop at the next safe point
  let current = null;   // { orderId, stage, cancel, tasks }

  // ---- Controller plugin (optional): Auto bots and asking for missing ingredients ----
  const ctrl = () => { const c = shared().controller; return c && c.version >= 1 ? c : null; };
  // Items the controller can smelt are reported as missing themselves, not as a scarcer form.
  // Likewise items to buy (buying.js), where buying the item beats buying what it's made of.
  const baseRoute = n => { const c = ctrl(); try { return (c?.gets || c?.routeFor)?.(n) || null; } catch { return null; } };
  const regNow = () => botOf(store.config().botId)?.registry || null;
  // what: what the order is for (purpose.js). For trading with villagers nothing is bought.
  const purpose = purposes.create({ store, shared, now });
  const turns = turnsMod.create({ store, now });
  const planOpts = what => ({ obtainable: n => { const base = baseRoute(n); return base === "smelt" || buying.itself(regNow(), n, base, what); }, make: n => buying.rather(regNow(), n, what) });
  const optsFor = order => planOpts(purpose.of(order));
  // Orders for trading, and craft-all rules, leave what was bought for something else.
  const leaves = order => purpose.forTrade(order) || store.ruleOf?.(order)?.type === "all";
  function reserveOf(order) {
    const r = { ...(store.ruleOf?.(order)?.reserve || {}) };
    addTo(r, setAside(order));
    return r;
  }
  const addTo = (r, more) => { for (const [n, c] of more instanceof Map ? more : Object.entries(more)) r[n] = (r[n] || 0) + c; };
  function setAside(order) {
    const r = leaves(order) ? { ...purpose.heldAll() } : {};
    if (turns.fromRule(order)) addTo(r, neededByOthers());
    return r;
  }
  // What the orders that go before the rules still need, there already or on its way: a rule that has its
  // turn meanwhile leaves it alone.
  function neededByOthers() {
    const api = storageApi(), reg = regNow(), r = {};
    if (!api || !reg) return r;
    for (const o of store.active()) {
      if (turns.fromRule(o) || isBuy(o) || isCondenserItem(o.item)) continue;
      try {
        const p = recipes.plan(reg, [{ name: o.item, count: Math.max(1, o.count - (o.made || 0)) }], n => Math.max(0, api.stock(n, { plain: true }) - (r[n] || 0)), optsFor(o));
        addTo(r, p.take); addTo(r, p.missing);
      } catch {}
    }
    return r;
  }
  const stockFor = (order, api) => { const r = setAside(order); return n => Math.max(0, api.stock(n, { plain: true }) - (r[n] || 0)); };
  const isBuy = o => store.ruleOf?.(o)?.type === "buy";
  const SORT_GRACE_MS = 10 * 60000;   // gathered items go through the dumpchest; give the storage bot time to sort them in
  const MAX_ASKS = 5;                 // ask for the same order's ingredients at most this many times
  const list = (m, L) => [...m].map(([n, c]) => `${c} ${L(n)}`).join(", ");
  // Ask the controller to get what's missing. On success the order is 'waiting'.
  // Every missing item is asked for in one go (cobblestone AND iron for a piston). Items the
  // controller only holds back for its cooldown are asked for again when it ends.
  // fresh: storage was checked after the earlier requests finished and is still short, so the
  // controller must not count those earlier deliveries as "on their way" again.
  function askFor(orderId, missing, L, { countRound = true, fresh = false } = {}) {
    const c = ctrl(), order = store.order(orderId); if (!order) return { ok: false, reason: "" };
    // Dark matter is made here, in the condenser, by an order of its own. The rest is the controller's.
    const own = [...missing].filter(([n]) => makesItself(n)), rest = [...missing].filter(([n]) => !makesItself(n));
    if (rest.length && !c) return { ok: false, reason: "" };
    const w = store.waitOf(order) || { rounds: 0 };
    if (countRound && w.rounds >= MAX_ASKS) return { ok: false, reason: `still short after asking for them ${w.rounds} times` };
    const blocked = own.length && condenserMod.stoppedFor(condenserMod.DARK, store.condenserState());
    if (blocked) return { ok: false, reason: `the condenser is stopped: ${blocked}` };
    const res = !rest.length ? { requests: [], refused: [] } : c.supply({ from: `crafting order #${order.id}`, ref: `crafting:${order.id}`, items: rest, chain: [`craft:${order.item}`], fresh, purpose: purpose.of(order) });
    const hard = res.refused.filter(r => !r.cooldown), soft = res.refused.filter(r => r.cooldown);
    if (hard.length) return { ok: false, reason: hard.map(r => `${L(r.item)}: ${r.reason}`).join("; ") };
    const subs = own.map(([n, count]) => [n, toMake(order, n, count)]).filter(([, count]) => count > 0).map(([n, count]) => ownOrder(order, n, count));
    const what = [...own.filter(([n]) => !subs.some(o => o.item === n)).map(([n]) => `${L(n)} is in a Drop-Off chest, waiting for the storage bot to sort it in`), ...subs.map(o => `making ${L(o.item)} in the condenser (order #${o.id})`), ...res.requests.map(r => `${r.kind === "smelt" ? "smelting" : r.kind === "buy" ? "buying" : "gathering"} ${L(r.item)} (request #${r.id})`),
      ...soft.map(r => `${L(r.item)} later (${r.reason})`)].join(", ");
    const retryAt = soft.length ? now() + Math.max(...soft.map(r => r.retryInMs || 60000)) : null;
    store.update(order.id, { status: "waiting", wait: { requests: res.requests.map(r => r.id), ...(own.length ? { own: subs.map(o => o.id) } : {}), rounds: w.rounds + (countRound ? 1 : 0), doneAt: null, retryAt }, message: `Missing ${list(missing, L)}: ${what}` });
    log("info", `[crafting] Order #${order.id} waits for ${list(missing, L)} (${what})`);
    return { ok: true };
  }
  const makesItself = item => item === condenserMod.DARK && !!store.config().condenser;
  // Made already, but not in storage yet.
  const unsorted = item => { const api = storageApi(); try { return api && !api.basic && api.totals ? Math.max(0, api.totals(item) - api.stock(item, { plain: true })) : 0; } catch { return 0; } };
  // Of a condenser item that is there already, what other orders count on that asked for only the rest of
  // it: two tools that waited at the same time both counted the same one dark matter.
  function spokenFor(order, item) {
    const api = storageApi(), reg = regNow(); if (!api || !reg) return 0;
    let there = 0, claimed = 0;
    try { there = api.stock(item, { plain: true }) + unsorted(item); } catch {}
    if (!there) return 0;
    for (const o of store.active()) {
      if (o.id === order.id || isBuy(o) || isCondenserItem(o.item) || !store.waitOf(o)?.own) continue;
      try {
        const all = recipes.plan(reg, [{ name: o.item, count: Math.max(1, o.count - (o.made || 0)) }], n => n === item ? 0 : api.stock(n, { plain: true }), optsFor(o)).missing.get(item) || 0;
        const coming = ownOrders(o).filter(x => x.item === item).reduce((n, x) => n + Math.max(0, x.count - (x.made || 0)), 0);
        claimed += Math.max(0, all - coming);
      } catch {}
    }
    return Math.min(there, claimed);
  }
  // How much has to be made for an order that misses `short` of it in storage.
  const toMake = (order, item, short) => short - unsorted(item) + spokenFor(order, item);
  const ownFor = order => `crafting order #${order.id}`;
  const ownOrders = order => store.active().filter(o => o.requester === ownFor(order) && isCondenserItem(o.item));
  // The order that makes `count` of a condenser item for another order. One still open is used again.
  function ownOrder(order, item, count) {
    const open = ownOrders(order).find(o => o.item === item);
    if (!open) return store.add(item, count, null, ownFor(order));
    if (open.count - (open.made || 0) < count) store.update(open.id, { count: (open.made || 0) + count });
    return store.order(open.id);
  }
  // Its order is gone: what hasn't begun for it isn't needed (a batch that has goes on).
  function dropOwn(id) { for (const o of ownOrders({ id })) if (o.status === "queued") store.update(o.id, { status: "cancelled", message: `Order #${id}, which needed it, was cancelled` }); }

  // A waiting order: are its requests done, and are the items in storage yet?
  function checkWaiting(order, api, reg, L) {
    const c = ctrl(), w = store.waitOf(order);
    // A purchase waiting for tomorrow's limit, or for more to sell.
    if (isBuy(order)) { if (!w?.until || now() >= w.until) store.update(order.id, { status: "queued", wait: { ...w, until: null }, message: "Looking at the shop again" }); return; }
    if (!w || !c && (w.requests?.length || !w.own)) { store.update(order.id, { status: "queued", message: "Trying again" }); return; }
    // Orders of its own for the condenser count like requests.
    const st = [...(c ? c.status(w.requests || []) : []), ...(w.own || []).map(id => store.order(id)).filter(Boolean)
      .map(o => ({ id: o.id, item: o.item, kind: "own", status: o.status, got: o.made || 0, count: o.count, message: o.message }))];
    const bad = st.filter(r => r.status === "failed" || r.status === "cancelled");
    const open = st.filter(r => ["queued", "running"].includes(r.status) || r.kind === "own" && r.status === "waiting");
    // The condenser couldn't, but the matter has turned up some other way: go on.
    const turnedUp = bad.length && reg && bad.every(r => r.kind === "own") && !recipes.plan(reg, [{ name: order.item, count: order.count - (order.made || 0) }], stockFor(order, api), optsFor(order)).missing.size;
    if (bad.length && !turnedUp) {
      const why = bad.map(r => `${L(r.item)}: ${r.message || r.status}`).join("; ");
      if (!reg || !bad.every(r => r.kind === "buy" && r.status === "failed")) { dropOwn(order.id); store.update(order.id, { status: "failed", message: `Couldn't get the ingredients: ${why}` }); return; }
      if (!open.length) return boughtTooFew(order, w, st, why, api, reg, L);
    }
    // Requests for things the order no longer needs (recipes changed, as when core rc.52
    // dropped ProjectE's fuel recipes and an old order kept waiting for popped chorus fruit,
    // or enough arrived another way): cancel them and plan again with today's recipes.
    // Bought for trading by an earlier version: not any more.
    if (purpose.forTrade(order) && open.some(r => r.kind === "buy")) {
      try { c.dropBuys?.(`crafting:${order.id}`); } catch {}
      store.update(order.id, { status: "queued", wait: null, message: "Nothing is bought for trading with villagers; planning again" });
      return;
    }
    if (open.length && reg) {
      let need = null;
      try { need = recipes.plan(reg, [{ name: order.item, count: order.count - (order.made || 0) }], stockFor(order, api), optsFor(order)).missing; } catch {}
      const stale = need ? open.filter(r => r.kind !== "own" && !need.has(r.item)) : [];   // its own may only look unneeded: other orders use the same stock
      if (stale.length) {
        for (const r of stale) { try { c.cancel(r.id); } catch {} }
        const msg = `No longer needs ${stale.map(r => L(r.item)).join(", ")}; planning again`;
        store.update(order.id, { status: "queued", wait: null, message: msg });
        log("info", `[crafting] Order #${order.id}: ${msg} (cancelled request${stale.length > 1 ? "s" : ""} ${stale.map(r => `#${r.id}`).join(", ")})`);
        return;
      }
      // Something else took what it counted on (a tool that lacked nothing): make that much more in the
      // same go, instead of coming up short and asking again. Not while the storage bot carries items: those
      // are in no chest for a moment.
      if (!api.hasHold?.()) for (const r of open) if (r.kind === "own" && r.status === "queued" && need?.has(r.item) && toMake(order, r.item, need.get(r.item)) > r.count - r.got) r.count = ownOrder(order, r.item, toMake(order, r.item, need.get(r.item))).count;
    }
    if (open.length) {
      const msg = `Waiting for ${open.map(r => `${L(r.item)} ${r.got}/${r.count}${r.bot ? ` (${r.bot})` : ""}`).join(", ")}`;
      // Its only open requests are purchases that rest: standing rules may go on meanwhile.
      const resting = open.every(r => r.resting);
      if (msg !== order.message || !!w.resting !== resting) store.update(order.id, { message: msg, wait: { ...w, resting } });
      return;
    }
    if (!reg) return;
    const missing = recipes.plan(reg, [{ name: order.item, count: order.count - (order.made || 0) }], stockFor(order, api), optsFor(order)).missing;
    if (!missing.size) { store.update(order.id, { status: "queued", wait: { ...w, doneAt: null, retryAt: null }, message: "The ingredients are in storage; continuing" }); return; }
    // Something was held back by the cooldown: ask for it once the cooldown is over (the items
    // already delivered for this order aren't asked for again; the controller counts them).
    if (w.retryAt) {
      if (now() < w.retryAt) return;
      const a = askFor(order.id, missing, L, { countRound: false, fresh: true });
      if (!a.ok) store.update(order.id, { status: "failed", message: `Not enough in storage: missing ${list(missing, L)}${a.reason ? `; ${a.reason}` : ""}` });
      return;
    }
    // Still short. Only wait for the storage bot when the Drop-Off chests (the dumpchest) hold
    // some of what's missing; otherwise the shortfall is real (the owner: "dumpchest is empty, not
    // sure what it's waiting on"), so ask again right away for the rest.
    // What was bought just now may not be counted anywhere yet: always give that the same time,
    // so nothing is paid for twice.
    const bought = !api.basic && st.some(r => r.kind === "own" && r.status === "done") || st.some(r => r.kind === "buy" && r.status === "done");
    const sorting = bought || !api.basic && typeof api.totals === "function" && [...missing.keys()].some(n => { try { return api.totals(n) > api.stock(n, { plain: true }); } catch { return false; } });
    if (sorting && !w.doneAt) { store.update(order.id, { wait: { ...w, doneAt: now() }, message: `Got them; waiting for the storage bot to sort them out of the dumpchest (still short of ${list(missing, L)})` }); return; }
    if (sorting && now() - w.doneAt < SORT_GRACE_MS) return;
    const a = askFor(order.id, missing, L, { fresh: true });
    if (!a.ok) store.update(order.id, { status: "failed", message: `Not enough in storage: missing ${list(missing, L)}${a.reason ? `; ${a.reason}` : ""}` });
  }

  // The shop had only part of it: make what that is enough for, then ask for the rest again (askFor counts
  // how often). One piece too few used to fail a whole big order.
  function boughtTooFew(order, w, st, why, api, reg, L) {
    const left = order.count - (order.made || 0), stock = stockFor(order, api), opts = optsFor(order);
    const missing = recipes.plan(reg, [{ name: order.item, count: left }], stock, opts).missing;
    const came = st.some(r => r.got > 0 || r.status === "done");
    const sorted = st.every(r => (missing.get(r.item) || 0) <= r.count - r.got);
    if (came && !sorted && !(w.doneAt && now() - w.doneAt >= SORT_GRACE_MS)) {
      if (!w.doneAt) store.update(order.id, { wait: { ...w, doneAt: now() }, message: `Got part of it (${why}); waiting for the storage bot to sort that in` });
      return;
    }
    const n = missing.size ? rules.feasible(reg, order.item, left, stock, opts).count : left;
    if (n > 0) { store.update(order.id, { status: "queued", wait: { ...w, requests: [], doneAt: null, retryAt: null, some: true }, message: `Making ${n} of ${left} with what there is; the rest is asked for again after that (${why})` }); return; }
    const a = came || order.made ? askFor(order.id, missing, L, { fresh: true }) : { ok: false };
    if (!a.ok) store.update(order.id, { status: "failed", message: `Couldn't get the ingredients: ${why}${a.reason ? `; ${a.reason}` : ""}` });
  }

  const storageApi = () => { const s = shared().storage; return s && s.version >= 1 && typeof s.deliver === "function" ? s : null; };
  const label = (bot, n) => recipes.nameLabel(bot?.registry, n);
  // An item's name for counting: a ProjectE item's key ("projecte:red_matter"), else its name.
  const idOf = it => recipes.custom()?.keyOf?.(it) || it.name;
  // Is this chest/inventory item one the plan asked for as `want` (plain name or custom key)?
  const fits = (it, want) => { const c = recipes.custom(); return c ? c.matches(it, want) : (it.name === want && clicks.plain(it)); };
  const setStage = (text) => { if (current) current.stage = text; };

  function invSlots(bot) { return bot.inventory.slots.map((it, i) => [i, it]).filter(([i, it]) => it && i >= 9 && i <= 45); }
  function emptySlots(bot) { let n = 0; for (let i = 9; i <= 44; i++) if (!bot.inventory.slots[i]) n++; return n; }
  const isFood = (bot, it) => !!bot.registry?.foodsByName?.[it.name] && clicks.plain(it);

  // What the bot always keeps: gear, plus one plain food stack (the one in its hand, else the first).
  function keepSet(bot) {
    const keep = new Set();
    for (const [i, it] of invSlots(bot)) if (GEAR.test(it.name) || i === 45) keep.add(i);
    // Auto eat plugin on: it says which food stacks to keep (up to its "food to carry").
    const ae = shared().autoeat;
    if (ae?.keepSlots) { try { for (const s of ae.keepSlots(bot)) keep.add(s); return keep; } catch {} }
    const hand = 36 + (bot.quickBarSlot || 0), h = bot.inventory.slots[hand];
    if (h && isFood(bot, h)) keep.add(hand);
    else { const f = invSlots(bot).find(([, it]) => isFood(bot, it)); if (f) keep.add(f[0]); }
    return keep;
  }
  const countByName = (bot, slots) => { const m = new Map(); for (const [, it] of slots) { const k = idOf(it); m.set(k, (m.get(k) || 0) + it.count); } return m; };

  // Walking with retries and holding something harmless: shared helpers in core (rc.27).
  const hands = require("./core-lib")("hands");
  const walker = hands.walker;
  const holdSafe = bot => hands.holdSafe(bot, { isFood });

  async function open(bot, pos, what, io) {
    await holdSafe(bot);
    io.check();
    if (openWindow) return openWindow(bot, pos, what);   // tests
    return openChest(bot, new Vec3(pos.x, pos.y, pos.z), { goals: bot.pathfinder ? goals : null, walk: walker(bot), label: `${what} at ${pos.x}, ${pos.y}, ${pos.z}`, say: (t, kind) => { if (kind === "alert") io.say(t, "alert"); } });
  }
  async function close(bot, w) { try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {} await pace(bot, "window", 300); }

  function supplyChest(cfg, api) {
    const list = api.bringToChests();
    const c = list.find(x => x.id === Number(cfg.supplyChestId)) || (cfg.supplyChestId == null && list.length === 1 ? list[0] : null);
    if (!c) throw new Error(list.length ? "Choose the supply chest on the Crafting page (a Bring-To chest near a crafting table)" : "Set up a supply chest first: in Chest Manager give a chest near a crafting table the role Bring-To, then choose it on the Crafting page");
    return c;
  }

  // Without the storage plugin (core's Your chests): no storage bot sorts what this bot puts away.
  const NO_PUT_CHEST = "no chest to put things into. Pick one on the Your chests page";
  const put = cfg => storageApi()?.basic ? "chest" : cfg.dumpChestName;

  // The crafting table: the one set on the page, else the nearest within tableRadius of the supply chest.
  const nearMe = bot => { const p = bot.entity.position.floored ? bot.entity.position.floored() : bot.entity.position; return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; };
  let lastTable = null;   // the table used last time, tried first
  const isTable = (bot, t) => { const b = t && bot.blockAt(new Vec3(t.x, t.y, t.z), false); return !!b && b.name === "crafting_table"; };
  // Whole network: the nearest table around the bot, else around the dumpchest, else further out.
  function findTableAnywhere(bot, cfg, home) {
    if (cfg.table) return findTable(bot, cfg, home);
    if (isTable(bot, lastTable) && bot.entity.position.distanceTo(new Vec3(lastTable.x, lastTable.y, lastTable.z)) < 96) return lastTable;
    const tries = [[nearMe(bot), Math.max(cfg.tableRadius, 32), 6], [home, Math.max(cfg.tableRadius, 32), 8], [nearMe(bot), 64, 10]];
    for (const [center, r, h] of tries) { const t = scanTable(bot, center, r, h); if (t) return (lastTable = t); }
    throw new Error("no crafting table within 64 blocks of the bot or 32 of the dumpchest. Place one near the storage chests, or enter its position on the Crafting page");
  }
  function scanTable(bot, center, r, h) {
    const id = bot.registry?.blocksByName?.crafting_table?.id;
    const me = bot.entity.position; let best = null, bestD = Infinity;
    for (let dy = -h; dy <= h; dy++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const p = new Vec3(center.x + dx, center.y + dy, center.z + dz);
      const b = bot.blockAt(p, false);
      if (!b || (id != null ? b.type !== id : b.name !== "crafting_table")) continue;
      const d = p.distanceTo(me);
      if (d < bestD) { best = { x: p.x, y: p.y, z: p.z }; bestD = d; }
    }
    return best;
  }
  function findTable(bot, cfg, supply, radius = null) {
    if (cfg.table) {
      const b = bot.blockAt(new Vec3(cfg.table.x, cfg.table.y, cfg.table.z));
      if (b && b.name !== "crafting_table") throw new Error(`there's no crafting table at ${cfg.table.x}, ${cfg.table.y}, ${cfg.table.z} (found ${b.name})`);
      return cfg.table;
    }
    const id = bot.registry?.blocksByName?.crafting_table?.id;
    const r = radius || cfg.tableRadius || 16; let best = null, bestD = Infinity;
    const me = bot.entity.position;
    for (let dy = -6; dy <= 6; dy++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const p = new Vec3(supply.x + dx, supply.y + dy, supply.z + dz);
      const b = bot.blockAt(p, false);
      if (!b || (id != null ? b.type !== id : b.name !== "crafting_table")) continue;
      const d = p.distanceTo(me);
      if (d < bestD) { best = { x: p.x, y: p.y, z: p.z }; bestD = d; }
    }
    if (!best) throw new Error(radius ? `no crafting table within ${r} blocks of the bot. Place one near the storage chests, or enter its position on the Crafting page` : `no crafting table within ${r} blocks of the supply chest. Place one near it, or enter its position on the Crafting page`);
    return best;
  }

  // Stand by the crafting table (out of the storage bot's way at the chests). Best effort.
  async function stepAside(bot, cfg, supply) {
    if (!bot.pathfinder || !goals) return;
    try { const t = findTable(bot, cfg, supply); await walker(bot)(new goals.GoalNear(t.x, t.y, t.z, 2), "crafting table", 20000); } catch {}
  }

  // Put everything except `keep(slot, item)` into the dumpchest.
  async function dump(bot, cfg, api, io, keep) {
    const items = invSlots(bot).filter(([i, it]) => !keep(i, it));
    if (!items.length) return 0;
    const chest = api.dropoffChest(bot, cfg.dumpChestName);
    if (!chest && api.basic) throw new Error(NO_PUT_CHEST);
    if (!chest) throw new Error(`no Drop-Off chest to put things in (the storage plugin's "${cfg.dumpChestName}")`);
    setStage(`putting ${items.reduce((n, [, it]) => n + it.count, 0)} items into ${chest.detected_name || chest.name}`);
    const w = await open(bot, chest, chest.detected_name || chest.name, io);
    let stored = 0;
    try {
      const c = clicks.create(bot, w, { delayMs: cfg.clickDelayMs, log });
      await c.sync();
      // Window slots of the bot's inventory: window slot = inventoryStart + (bot slot - 9).
      const toWin = i => w.inventoryStart + (i - 9);
      for (let i = 9; i <= 44; i++) {
        const s = toWin(i), it = w.slots[s]; if (!it || keep(i, it)) continue;
        const before = it.count;
        await c.shift(s);
        const after = w.slots[s]?.name === it.name ? w.slots[s].count : 0;
        stored += Math.max(0, before - after);
      }
    } finally { await close(bot, w); }
    const left = invSlots(bot).filter(([i, it]) => !keep(i, it));
    if (left.length) io.say(`${left.reduce((n, [, it]) => n + it.count, 0)} items didn't fit in the ${chest.detected_name || chest.name}`, "alert");
    return stored;
  }

  // Take what the round needs out of the supply chest (whole stacks, plain items only).
  async function collect(bot, cfg, supply, need, io) {
    setStage(`taking ingredients out of ${supply.name}`);
    const w = await open(bot, supply, supply.name, io);
    const got = new Map();
    try {
      const c = clicks.create(bot, w, { delayMs: cfg.clickDelayMs, log, check: io.check });
      await c.sync();
      for (const [name, n] of need) {
        let have = 0;
        for (let s = 0; s < w.inventoryStart && have < n; s++) {
          const it = w.slots[s];
          if (!it || it.name !== name || !clicks.plain(it)) continue;
          have += await c.shift(s);
        }
        got.set(name, have);
      }
    } finally { await close(bot, w); }
    return got;
  }

  // The storage plugin keeps a transfer record while the storage bot moves items between chests
  // (for example sorting the dumpchest the crafting bot just filled). That is normal: wait for
  // it to end. Only one that's still there after HOLD_WAIT_MS is a real unresolved transfer.
  const HOLD_WAIT_MS = 5 * 60000;
  async function waitForTransfer(api, io) {
    if (!api.hasHold?.()) return;
    const start = now(), was = current?.stage;
    setStage("waiting for the storage bot to finish moving items");
    while (api.hasHold()) {
      io.check();
      if (now() - start > HOLD_WAIT_MS) throw new Error("the storage bot has an unresolved transfer that didn't clear in 5 minutes. Fix it on the STORAGE bot's Task Queue page (All bots, pick the storage bot, Task Queue), then press Try again");
      await wait(2000);
    }
    if (was) setStage(was);
  }

  // Whole network: visit the storage chests that hold what the round needs (nearest first),
  // take exactly that much where it can, and hand each chest's live contents to the storage
  // plugin before closing it, so the storage index matches the chest right away.
  // Items packed in shulker boxes (storage 1.22.0+): the crafting bot can't take those, so the
  // storage bot unpacks boxes (api.unpack, a storage task) until `take` plus the rule's
  // reserve lie loose. Waits at most 10 minutes; a failed unpack is only logged (the round
  // then crafts with what it finds).
  async function unpackFirst(api, take, reserve, order, io) {
    if (typeof api.unpack !== "function" || typeof api.sources !== "function") return;
    for (const [name, n] of take) {
      const want = n + (reserve[name] || 0);
      const loose = api.sources(name, { plain: true }).reduce((a, r) => a + r.count, 0);
      if (loose >= want) continue;
      let u;
      try { u = api.unpack(name, want, { plain: true, requester: `crafting #${order.id}` }); }
      catch (e) { log("warn", `[crafting] Order #${order.id}: couldn't ask storage to unpack ${name}: ${e.message}`); continue; }
      if (!u?.task) continue;
      setStage(`waiting for the storage bot to unpack shulker boxes of ${label(null, name)}`);
      store.update(order.id, { message: `Waiting for the storage bot to unpack shulker boxes of ${label(null, name)} (${loose} loose, needs ${want})` });
      let res = null; u.wait().then(x => { res = x || { status: "completed" }; }, e => { res = { status: "failed", error: e.message }; });
      const start = now();
      while (!res) {
        io.check();
        if (now() - start > 600000) { log("warn", `[crafting] Order #${order.id}: unpacking ${name} took over 10 minutes; going on`); break; }
        await wait(2000);
      }
      if (res && res.status !== "completed") log("warn", `[crafting] Order #${order.id}: unpacking ${name} ${res.status}${res.error ? `: ${res.error}` : ""}`);
    }
  }

  async function pullFromNetwork(bot, cfg, api, take, io) {
    const need = new Map(take), got = new Map(), seen = new Set(), stuckAt = new Set();
    const left = () => [...need].filter(([, n]) => n > 0);
    for (let visits = 0; left().length && visits < 60; visits++) {
      io.check();
      await waitForTransfer(api, io);
      const chests = new Map();
      for (const [name] of left()) for (const row of api.sources(name, { plain: true })) if (!seen.has(row.chest.id)) chests.set(row.chest.id, row.chest);
      if (!chests.size) break;
      const me = bot.entity.position;
      const chest = [...chests.values()].sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))[0];
      seen.add(chest.id);
      const name = chest.detected_name || chest.name;
      setStage(`taking ${left().map(([n, c]) => `${c} ${label(bot, n)}`).join(", ")} from ${name}`);
      let w;
      try { w = await open(bot, chest, name, io); }
      catch (e) { if (e.cancelled) throw e; io.say(`couldn't open ${name}: ${e.message}`, "alert"); continue; }
      try {
        const c = clicks.create(bot, w, { delayMs: cfg.clickDelayMs, log, check: io.check });
        await c.sync();
        for (let s = 0; s < w.inventoryStart && left().length; s++) {
          for (let tries = 0; tries < 6; tries++) {
            const it = w.slots[s];
            const itemName = it && [...need.keys()].find(k => need.get(k) > 0 && fits(it, k));
            if (!itemName) break;
            if (!c.emptyInv().length && !c.inv().some(x => w.slots[x]?.name === it.name && w.slots[x].count < (it.stackSize || 64))) break;
            const n = need.get(itemName);
            // Exact amounts only: whole stacks when it needs all of one, else just what it needs.
            const moved = it.count > n ? await c.takeExact(s, n) : await c.shift(s);
            if (moved > 0) { need.set(itemName, Math.max(0, n - moved)); got.set(itemName, (got.get(itemName) || 0) + moved); }
            if (!(need.get(itemName) > 0)) break;
          }
        }
      } catch (e) {
        // Closing the chest hands a stuck cursor item back to the inventory; come back once.
        if (e?.code !== "CURSOR_STUCK" || stuckAt.has(chest.id)) throw e;
        stuckAt.add(chest.id); seen.delete(chest.id);
        io.say(`${e.message} at ${name}; closing it and coming back`, "info");
      } finally {
        // Tell storage what this chest holds now (the window is the truth), then close it.
        try { if (bot.currentWindow === w) api.reportContents(chest.id, w.slots.slice(0, w.inventoryStart).filter(Boolean), { by: "crafting", registry: bot.registry }); }
        catch (e) { io.say(`couldn't update the storage counts for ${name}: ${e.message}`, "alert"); }
        await close(bot, w);
      }
    }
    return got;
  }

  // Plain items in the supply chest go back to the dumpchest (after a failure or a cancel).
  // only: a Set of item names (what the order asked the storage bot for), so items another
  // plugin had delivered to the same Bring-To chest (librarian emeralds/books) stay there.
  async function emptySupply(bot, cfg, api, io, only = null) {
    const supply = supplyChest(cfg, api);
    const keepNow = keepSet(bot);
    const w = await open(bot, supply, supply.name, io);
    let took = 0;
    try {
      const c = clicks.create(bot, w, { delayMs: cfg.clickDelayMs, log });
      await c.sync();
      for (let s = 0; s < w.inventoryStart; s++) {
        if (!w.slots[s] || !clicks.plain(w.slots[s])) continue;
        if (only && !only.has(w.slots[s].name)) continue;
        if (!c.emptyInv().length) break;
        took += await c.shift(s);
      }
    } finally { await close(bot, w); }
    await dump(bot, cfg, api, io, i => keepNow.has(i));
    return took;
  }

  // Red and dark matter are made in the Matter Condenser instead of at a table (condenser.js).
  // An order for something else that lacks dark matter gets it from there too (askFor).
  const isCondenserItem = condenserMod.isProduct;
  const condenser = condenserMod.create({ store, clicks, titleText: t => require("./core-lib")("chestTitle").titleText(t), customItems: () => recipes.custom(),
    open: async (bot, pos, io) => {
      await holdSafe(bot);
      io.check();
      if (openWindow) return openWindow(bot, pos, "Matter Condenser");   // tests
      return condenserMod.openCondenser(bot, pos, { goals: bot.pathfinder ? goals : null, walk: bot.pathfinder ? walker(bot) : null, say: io.say });
    },
    stepAway: async (bot, p, far) => { if (bot.pathfinder && goals?.GoalInvert) await walker(bot)(new goals.GoalInvert(new goals.GoalNear(p.x, p.y, p.z, far)), "away from the condenser", 15000); },
    relog, report: require("./core-lib").report, invSlots, emptySlots, keepSet, pull: pullFromNetwork, unpack: unpackFirst, dump, pace: pause, setStage, now, log });

  const buying = buyingMod.create({ store, shared, baseRoute, purpose, invSlots, emptySlots, keepSet, pull: pullFromNetwork, unpack: unpackFirst, dump, pace: pause, setStage, now, log });

  function registryOf(bot) { return bot?.registry || null; }

  // The biggest amount (<= remaining) that storage has everything for and that fits in the bot.
  // The supply chest is treated as a single chest (27 slots), so a round's deliveries always fit.
  const takeStacks = (reg, p) => [...p.take].reduce((a, [k, v]) => a + Math.ceil(v / recipes.stackSize(reg, k)), 0);
  function sizeRound(reg, item, remaining, stock, freeSlots, supplySlots = 27, opts = planOpts(item)) {
    const planFor = m => recipes.plan(reg, [{ name: item, count: m }], stock, opts);
    const ok = p => !p.missing.size && recipes.slotsNeeded(reg, p) <= freeSlots && takeStacks(reg, p) <= supplySlots;
    const one = planFor(1);
    if (one.missing.size) return { plan: one, count: 0, reason: "missing" };
    if (!ok(one)) return { plan: one, count: 0, reason: "space" };
    const full = planFor(remaining);
    if (ok(full)) return { plan: full, count: remaining };
    let lo = 1, hi = remaining, best = one;   // lo works, hi doesn't
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2), p = planFor(mid);
      if (ok(p)) { lo = mid; best = p; } else hi = mid;
    }
    return { plan: best, count: lo };
  }

  async function runOrder(order, botId, bot) {
    // A death mid-order loses everything the bot carries (it was starving once): say so plainly.
    let died = null; const lastStats = { food: bot.food, health: bot.health };
    const onHealth = () => { if (bot.health > 0) { lastStats.food = bot.food; lastStats.health = Math.round(bot.health); } };
    const onDeath = () => { died = { food: lastStats.food ?? "?", health: lastStats.health ?? "?" }; };
    bot.on?.("health", onHealth); bot.on?.("death", onDeath);
    try { return await runOrderInner(order, botId, bot, () => died); }
    finally { bot.removeListener?.("health", onHealth); bot.removeListener?.("death", onDeath); }
  }
  async function runOrderInner(order, botId, bot, diedFn) {
    const cfg = store.config();
    const api = storageApi();
    const io = {
      check() {
        if (current?.cancel) throw new Cancelled();
        if (stopping) throw Object.assign(new Error("TorikBot is restarting; it carries on afterwards"), { requeue: true });
        if (botOf(botId) !== bot || !bot.entity) throw new Error("the crafting bot disconnected");
        const d = diedFn(); if (d) throw new Error(`the crafting bot died (last food ${d.food}/20, health ${d.health}); what it carried dropped where it died`);
      },
      say(text, kind = "info") { notify(botId, `Crafting: ${text}`, kind); }
    };
    const reg = registryOf(bot);
    const L = n => label(bot, n);
    let made = order.made || 0;
    store.update(order.id, { status: "running", message: "Starting" });
    const byShop = isBuy(order);
    io.say(`order #${order.id}: ${byShop ? "buying " : ""}${order.count} ${L(order.item)}`);
    let baseline = null, supplyUsed = false;
    // What the bot holds of the item now and didn't before this round was made in it.
    const gainedNow = () => baseline ? Math.max(0, (countByName(bot, invSlots(bot)).get(order.item) || 0) - (baseline.get(order.item) || 0)) : 0;
    // A rule's order steps aside for an urgent one, but not before it has done a part when it was its turn.
    const byRule = turns.fromRule(order), owedPart = byRule && turns.urgentWaits(); let parts = 0;
    const stepAsideNow = (idle = false) => {
      const first = byRule && (idle || parts || !owedPart) ? turns.urgentWaits() : null;
      if (first) throw Object.assign(new Error(`Order #${first.id} goes first; this one carries on after it (${made} of ${order.count} made)`), { requeue: true });
    };
    const askedFor = new Set();   // item names this order had delivered to the supply chest
    try {
      const byCondenser = isCondenserItem(order.item);
      const network = byShop || byCondenser || cfg.source !== "supply" || !!api.basic;
      if (network && typeof api.reportContents !== "function") throw new Error("taking from the whole storage network needs the storage plugin 1.18.0 or newer (or choose a supply chest on the Crafting page)");
      // Home spot: the supply chest, or (whole network) the dumpchest.
      const supply = network ? (() => { const d = api.dropoffChest(bot, cfg.dumpChestName); if (!d) throw new Error(api.basic ? NO_PUT_CHEST : `no Drop-Off chest named "${cfg.dumpChestName}" to put results in`); return { id: d.id, name: d.detected_name || d.name, x: d.x, y: d.y, z: d.z }; })() : supplyChest(cfg, api);
      // Far from home: let the inventory-drop plugin take it home first (it dumps on the way).
      const far = () => bot.entity.position.distanceTo(new Vec3(supply.x, supply.y, supply.z)) > 128;
      if (far()) {
        const trip = shared().homeDump;
        if (!trip?.run) throw new Error("the crafting bot is more than 128 blocks from the supply chest");
        setStage("going home"); await trip.run(botId, bot, "crafting", { travel: true }); io.check();
        if (far()) { const p = bot.entity.position; throw new Error(`the crafting bot is still more than 128 blocks from the ${network ? cfg.dumpChestName : "supply chest"} after going home (bot at ${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}; check its /home or the Drop inventory home spot)`); }
      }
      // Start from an inventory that holds only the bot's own gear and food.
      const keep0 = keepSet(bot);
      if (invSlots(bot).some(([i]) => !keep0.has(i))) { setStage("emptying its inventory first"); await dump(bot, cfg, api, io, i => keep0.has(i)); }
      io.check();
      // Your chests: see what is really in them before planning.
      if (api.refresh) { setStage("looking into the chests"); await api.refresh(bot, { goals, walk: walker(bot), check: io.check, say: io.say }); io.check(); }

      if (byShop) {
        const b = await buying.run({ bot, botId, config: cfg, api, io, order, L,
          onMade: n => { made += n; store.update(order.id, { made }); },   // more than ordered shows as more
          message: t => store.update(order.id, { message: t }) });
        const { cash } = buyingMod, sold = b.sold ? ` (${b.sold} ${L(cfg.buy.sell)} sold)` : "", stopped = buying.view().stopped;
        const paid = `${made} ${L(order.item)}${b.spent ? ` for ${cash(b.spent)}${sold}` : ""}${made > order.count ? `; ${order.count} ${order.count === 1 ? "was" : "were"} ordered` : ""}`;
        store.update(order.id, { status: "done", made, message: `Bought ${paid}. They're in the ${put(cfg)}${api.basic ? "" : " for the storage bot to sort"}${stopped ? ". Buying is stopped now, see the top of the page" : ""}` });
        io.say(`order #${order.id} done: bought ${paid}`);
        log("info", `[crafting] Order #${order.id} done: bought ${paid}`);
        return;
      }
      if (byCondenser) {
        await condenser.run({ bot, cfg, api, io, order, collectOnly: store.ruleOf?.(order)?.type === "collect",
          hold: () => stopping ? "TorikBot is restarting; it carries on afterwards" : store.config().paused ? "Paused before the next batch" : null,
          loaded: () => { parts++; }, between: () => stepAsideNow(), idle: () => stepAsideNow(true),
          onMade: n => { made = Math.min(order.count, made + n); store.update(order.id, { made }); },
          message: t => store.update(order.id, { message: t }) });
        if (store.ruleOf?.(order)?.type === "collect") { store.update(order.id, { status: "done", made, message: `Took ${made} ${L(order.item)} out of the condenser, left there by an interrupted order` }); return; }
      }
      for (let round = 1; made < order.count; round++) {
        io.check();
        stepAsideNow();
        // Auto eat: eat if hungry; out of food -> take some from a Food chest close by.
        const ae = shared().autoeat;
        if (ae?.safePoint) { try { await ae.safePoint(bot, { say: (t, kind) => io.say(t, kind) }); } catch (e) { log("warn", `[crafting] auto eat: ${e.message}`); } io.check(); }
        const keep = keepSet(bot);
        baseline = countByName(bot, invSlots(bot).filter(([i]) => keep.has(i)));
        const free = emptySlots(bot) - 2;
        // A rule's order never dips into what the rule keeps back (e.g. the last 640 diamonds).
        const reserve = reserveOf(order);
        const stock = name => Math.max(0, api.stock(name, { plain: true }) - (reserve[name] || 0));
        const size = n => sizeRound(reg, order.item, n, stock, free, network ? Infinity : 27, optsFor(order));
        let r = size(order.count - made);
        // A rule's part: as many whole grids as turns.js says, if at least one fits.
        const last = byRule && r.count ? r.plan.steps.find(s => s.result === order.item) : null;
        const grid = last ? last.count * Math.min(...last.cells.flatMap(c => c.names.map(n => recipes.stackSize(reg, n)))) : 0;
        if (grid && r.count > grid) r = size(grid * turns.grids(order.item, Math.floor(r.count / grid)));
        if (!r.count) {
          const d = recipes.describe(reg, r.plan);
          if (r.reason === "space") throw new Error(`not enough free inventory space for even one ${L(order.item)}`);
          throw Object.assign(new Error(`not enough in storage: missing ${d.missing.map(m => `${m.count} ${m.label}`).join(", ")}`), { missing: r.plan.missing, expected: parts > 0 && !!store.waitOf(store.order(order.id))?.some });
        }
        let p = r.plan;
        const total = [...p.take.values()].reduce((a, b) => a + b, 0);
        let startedAt = now();
        if (network) {
          // 1.6.0 (the owner, diamonds): storage's stock counts items packed in shulker boxes, but this
          // bot can only take loose ones. Ask the storage bot to unpack enough first, so the
          // round's items plus what a rule keeps back lie loose.
          // Nothing is in its hands yet: a rule's order needn't wait for that while something is urgent.
          await unpackFirst(api, p.take, store.ruleOf?.(order)?.reserve || {}, order, { ...io, check() { io.check(); stepAsideNow(true); } });
          startedAt = now();
          // 2-3. The crafting bot takes them from the storage chests itself and tells storage
          // what each chest holds afterwards, so the storage counts are right straight away.
          store.update(order.id, { message: `Round ${round}: ${r.count} ${L(order.item)}. Taking ${total} items from storage chests` });
          const got = await pullFromNetwork(bot, cfg, api, p.take, io);
          const short = [...p.take].filter(([n, c]) => (got.get(n) || 0) < c);
          if (short.length) {
            const why = `storage chests had less than the storage index said: short of ${short.map(([n, c]) => `${c - (got.get(n) || 0)} ${L(n)}`).join(", ")} (the index is corrected now)`;
            // 1.6.0: craft what it did get instead of carrying everything back (it was short 40
            // of 1854 diamonds and made nothing, every time).
            const r2 = sizeRound(reg, order.item, r.count, n => got.get(n) || 0, free, Infinity, optsFor(order));
            if (!r2.count) throw Object.assign(new Error(why), { ranOut: true });
            io.say(`${why}; crafting ${r2.count} ${L(order.item)} with what it got`, "info");
            log("warn", `[crafting] Order #${order.id}: ${why}; crafting ${r2.count} with what it got`);
            r = r2; p = r2.plan;
          }
        } else {
        store.update(order.id, { message: `Round ${round}: ${r.count} ${L(order.item)}. Storage bot is bringing ${total} items to ${supply.name}` });
        await stepAside(bot, cfg, supply);
        setStage(`waiting for the storage bot to bring ${total} items`);

        // 2. Storage bot delivers (the index updates as it takes them out).
        const waits = []; current.tasks = []; supplyUsed = true;
        try {
          for (const [name, n] of p.take) { askedFor.add(name); const d = api.deliver(name, n, { plain: true, toChestId: supply.id, requester: `crafting #${order.id}` }); current.tasks.push(...d.tasks); waits.push(d.wait()); }
        } catch (e) { for (const id of current.tasks) cancelTask(id); throw new Error(`couldn't ask the storage bot for the items: ${e.message}`); }
        const cancelWatch = setInterval(() => { if (current?.cancel) for (const id of current.tasks || []) cancelTask(id); }, 1000);
        let results;
        try { results = await Promise.all(waits); } finally { clearInterval(cancelWatch); }
        const failed = results.flatMap(x => x.failed);
        io.check();
        if (failed.length) {
          throw new Error(`the storage bot couldn't bring everything: ${failed.map(f => `task #${f.taskId}: ${f.error}`).join("; ")}`);
        }

        // 3. Take them, craft.
        const got = await collect(bot, cfg, supply, p.take, io);
        const short = [...p.take].filter(([n, c]) => (got.get(n) || 0) < c);
        if (short.length) throw new Error(`the supply chest was short of ${short.map(([n, c]) => `${c - (got.get(n) || 0)} ${L(n)}`).join(", ")}`);
        }
        io.check();
        markRound(order, baseline);
        if (network) io.say(`took ${[...p.take].map(([n, c]) => `${c} ${L(n)}`).join(", ")} from storage; looking for a crafting table`);
        // Whole network: the crafting table nearest to where the bot is now.
        const tablePos = network ? findTableAnywhere(bot, cfg, supply) : findTable(bot, cfg, supply);
        setStage(`crafting at the table at ${tablePos.x}, ${tablePos.y}, ${tablePos.z}`);
        io.say(`took the ingredients; crafting at the table at ${tablePos.x}, ${tablePos.y}, ${tablePos.z}`);
        let w = await open(bot, tablePos, "crafting table", io);
        try {
          for (const step of p.steps) {
            io.check();
            let times = step.times;
            setStage(`crafting ${step.times * step.count} ${L(step.result)}`);
            // The order line on the page shows crafting progress too, not the last "Taking items" step.
            let shownAt = 0;
            const show = t => { setStage(t); if (Date.now() - shownAt > 2000) { shownAt = Date.now(); store.update(order.id, { message: `Round ${round}: ${t}` }); } };
            show(`crafting ${step.times * step.count} ${L(step.result)}`);
            const t0 = Date.now();
            // A cursor item the server won't take back (the owner, books: "1 paper is stuck on the
            // cursor"): close the table, which hands the cursor item back to the inventory,
            // open it again and craft what's left of this step. Twice at most.
            for (let tries = 0; ; tries++) {
              const inWin = win => { let n = 0; for (let i = win.inventoryStart; i < win.inventoryEnd; i++) if (win.slots[i]?.name === step.result) n += win.slots[i].count; return n; };
              const had = inWin(w);
              try { await clicks.craftStep(bot, w, step, times, { delayMs: cfg.clickDelayMs, check: io.check, log, say: show }); break; }
              catch (e) {
                if (e?.code !== "CURSOR_STUCK" || tries >= 2) throw e;
                await close(bot, w); await pace(bot, "wait", 800);
                w = await open(bot, tablePos, "crafting table", io);
                const made = Math.floor((inWin(w) - had) / (step.count || 1));
                times = Math.max(0, times - Math.max(0, made));
                io.say(`${e.message}; closed the table and opened it again (${times} left to craft)`, "info");
                log("warn", `[crafting] Order #${order.id}: ${e.message}; reopened the table, ${times} crafts left`);
                if (!times) break;
              }
            }
            log("info", `[crafting] Order #${order.id}: crafted ${step.times * step.count} ${step.result} in ${Math.round((Date.now() - t0) / 1000)}s`);
          }
        } finally { await close(bot, w); }

        // 4. Everything except its own gear goes into the dumpchest for the storage bot to sort.
        await pace(bot, "wait", 500);
        const gained = gainedNow();
        made = Math.min(order.count, made + Math.min(gained, r.count));
        store.update(order.id, { made, wait: roundOver(order, { ranOut: 0 }), message: `Round ${round}: made ${gained} ${L(order.item)}; putting them in the ${cfg.dumpChestName}` });
        await dump(bot, cfg, api, io, dumpKeeper(bot, baseline));
        if (gained < r.count) throw new Error(`made only ${gained} of ${r.count} ${L(order.item)} in round ${round}`);
        parts++;
        if (grid && r.count % grid === 0) turns.partTook(order.item, r.count / grid, now() - startedAt);
      }
      if (!network) await stepAside(bot, cfg, supply);
      // Made for another plugin, but trading bots would take it too (sticks for a build).
      if (order.requester && purpose.traded(order.item) && !purpose.forTrade(order)) purpose.hold(order.item, made);
      store.update(order.id, { status: "done", made, message: `Made ${made} ${L(order.item)}; they're in the ${put(cfg)}${api.basic ? "" : " for the storage bot to sort"}` });
      io.say(`order #${order.id} done: ${made} ${L(order.item)} in the ${put(cfg)}`);
      log("info", `[crafting] Order #${order.id} done: ${made} ${order.item}`);
    } catch (e) {
      const cancelled = !!e.cancelled;
      // Stopped in the middle of a round: what it made so far counts, so it isn't made twice. With the
      // bot gone that is counted when it's back (countInterrupted).
      if (store.waitOf(store.order(order.id))?.round && botOf(botId) === bot && bot.entity) {
        try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
        made = Math.min(order.count, made + (diedFn() ? 0 : gainedNow()));
        store.update(order.id, { made, wait: roundOver(order) });
      }
      if (e.requeue) {
        // A restart: leave at once, the order starts again afterwards from what was made. A pause:
        // hand in what it carries, then wait in the queue.
        if (!stopping && bot.entity) { const k = keepSet(bot); try { await dump(bot, cfg, api, { check() {}, say: io.say }, i => k.has(i)); } catch (d) { io.say(`couldn't put the leftovers in the dumpchest: ${d.message}`, "alert"); } }
        store.update(order.id, { status: "queued", made, message: e.message });
        return;
      }
      // Nothing went wrong: this purchase goes on later (tomorrow's limit, more to sell).
      if (e.later) {
        const k = keepSet(bot);
        try { await dump(bot, cfg, api, { check() {}, say: io.say }, i => k.has(i)); } catch (d) { io.say(`couldn't put the leftovers in the dumpchest: ${d.message}`, "alert"); }
        store.update(order.id, { status: "waiting", made, wait: { ...store.waitOf(store.order(order.id)), until: e.later }, message: e.message });
        return;
      }
      // Say why first, so the console shows the reason before the bot carries things back.
      store.update(order.id, { status: "running", made, message: cancelled ? "Cancelling; putting things back" : `Stopping: ${e.message}` });
      if (!cancelled && !e.expected) { io.say(`order #${order.id} stopped: ${e.message}. Putting what it carries into the ${put(cfg)}.`, "alert"); log("warn", `[crafting] Order #${order.id} stopped: ${e.message}`, { stage: current?.stage, stack: String(e.stack || "").split("\n").slice(0, 6).join(" | ") }); }
      // Nothing stays outside the storage network: whatever the bot carries goes to the dumpchest.
      if (botOf(botId) === bot && bot.entity) {
        const safeIo = { check() {}, say: io.say };
        try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
        const keeper = baseline ? dumpKeeper(bot, baseline) : (() => { const k = keepSet(bot); return i => k.has(i); })();
        try { await dump(bot, cfg, api || storageApi(), safeIo, keeper); }
        catch (d) { io.say(`couldn't put the leftovers in the dumpchest: ${d.message}`, "alert"); }
        // Ingredients still in the supply chest go back too.
        if (supplyUsed) { try { setStage("returning the supply chest's ingredients"); await emptySupply(bot, cfg, api || storageApi(), safeIo, askedFor); } catch (d) { io.say(`couldn't empty the supply chest: ${d.message}`, "alert"); } }
      }
      // Missing ingredients and the controller plugin is on: ask for them and wait (the bot
      // goes back to its other job meanwhile) instead of failing.
      // An ingredient ran out at the table (the owner: "ran out of Cobblestone after 149 Piston"):
      // same as missing. What's short in storage now is asked for; if storage has it all, the
      // order simply goes again (at most 3 times in a row).
      // A rule's order that runs short just ends: the rule crafts what storage allows and is
      // checked again later. Rules never ask the controller for ingredients.
      if (!cancelled && e.short && store.ruleOf?.(order)) {
        store.update(order.id, { status: "done", made, wait: null, message: `Made ${made} ${L(order.item)}; ${e.message}` });
        return;
      }
      if (!cancelled && (e.missing || e.ranOut) && store.ruleOf?.(order)) {
        store.update(order.id, { status: "done", made, wait: null, message: `Made ${made} ${L(order.item)}; storage ran short, so the rule stopped here and checks again later` });
        return;
      }
      if (!cancelled && (e.missing || e.ranOut)) {
        store.update(order.id, { made });
        const total = recipes.plan(reg, [{ name: order.item, count: order.count - made }], stockFor(order, api || storageApi()), optsFor(order)).missing;
        if (total.size || e.missing) {
          const a = askFor(order.id, total.size ? total : e.missing, L, { fresh: true });
          if (a.ok) { io.say(`order #${order.id} waits for ingredients (Controller page)`); return; }
          if (a.reason) e.message += `; ${a.reason}`;
        } else {
          const w = store.waitOf(store.order(order.id)) || {};
          const again = (w.ranOut || 0) + 1;
          if (again <= 3) {
            store.update(order.id, { status: "queued", wait: { ...w, ranOut: again }, message: `${e.message}; storage has enough, so it goes again (${again}/3)` });
            log("warn", `[crafting] Order #${order.id}: ${e.message}; storage has enough, trying again`);
            return;
          }
        }
      }
      store.update(order.id, { status: cancelled ? "cancelled" : "failed", made, message: cancelled ? `Cancelled after ${made}` : `Stopped after ${made}: ${e.message}` });
    }
  }

  // Keep the gear the bot had before the round (per item name, whole stacks), dump the rest.
  function dumpKeeper(bot, baseline) {
    const left = new Map(baseline);
    const keepSlots = new Set();
    for (const [i, it] of invSlots(bot)) {
      const k = left.get(idOf(it)) || 0;
      if (k > 0) { keepSlots.add(i); left.set(idOf(it), k - it.count); }
    }
    return i => keepSlots.has(i) || i === 45;
  }

  // While a round is being crafted the order remembers what the bot held of the item before
  // (wait.round), in the database: after a crash or a lost connection what it made still counts.
  function markRound(order, baseline) { store.update(order.id, { wait: { ...store.waitOf(store.order(order.id)), round: { had: baseline.get(order.item) || 0 } } }); }
  function roundOver(order, change = {}) {
    const { round, ...w } = { ...store.waitOf(store.order(order.id)) };
    for (const k of Object.keys(change)) if (k in w) w[k] = change[k];
    return Object.keys(w).length ? w : null;
  }
  // Right after a login the inventory may not be there yet: an empty one is only believed after 10 s.
  let emptySince = 0;
  function countInterrupted(cfg) {
    const open = store.interrupted?.() || [], bot = botOf(cfg.botId);
    if (!open.length) return true;
    if (!bot?.entity) { emptySince = 0; return true; }
    if (!invSlots(bot).length) { emptySince ||= now(); if (now() - emptySince < 10000) return false; }
    emptySince = 0;
    const have = countByName(bot, invSlots(bot));
    for (const o of open) {
      const n = Math.min(o.count - o.made, Math.max(0, (have.get(o.item) || 0) - (store.waitOf(o).round.had || 0)));
      if (n > 0) have.set(o.item, have.get(o.item) - n);
      const made = o.made + Math.max(0, n);
      store.update(o.id, { made, wait: roundOver(o), ...(made >= o.count && o.status === "queued" ? { status: "done", message: `Made ${made} ${label(bot, o.item)}` } : {}) });
      if (n > 0) log("info", `[crafting] Order #${o.id}: counted ${n} ${o.item} it had made before it was interrupted (${made} of ${o.count})`);
    }
    return true;
  }

  // Called every few seconds: start the next order when the bot is free.
  async function tick() {
    // While a rule's order runs, urgent ones whose ingredients have come get in line for the next part.
    if (stopping || current && !current.byRule) return;
    const cfg = store.config();
    const api = storageApi();
    if (api) {
      const any = botOf(cfg.botId);
      const reg = any?.registry || null;
      for (const o of (store.waiting?.() || [])) { try { checkWaiting(o, api, reg, n => label(any, n)); } catch (e) { log("warn", `[crafting] order #${o.id}: ${e.message}`); } }
    }
    if (current || !countInterrupted(cfg) || cfg.paused) return;
    let { order, rulesMayAdd } = turns.next();
    if (rulesMayAdd && api) {
      if (collectLeftover(cfg)) return;
      if (!order) await lookForRules(cfg, api);
      const added = checkRules(cfg, api);
      if (added && order) order = turns.next().order;
    }
    if (!order) return;
    const rule = turns.fromRule(order) && store.ruleOf(order);
    if (rule && ["all", "keep"].includes(rule.type) && !(store.rules?.() || []).some(r => r.id === rule.id && r.enabled)) {
      store.update(order.id, { status: "cancelled", message: "Its rule was switched off or removed" }); return;
    }
    if (!api) { store.update(order.id, { message: "Waiting: needs the storage plugin 1.17.0 or newer" }); return; }
    if (cfg.botId == null) { store.update(order.id, { message: "Waiting: choose the crafting bot on the Crafting page" }); return; }
    const bot = botOf(cfg.botId);
    if (!bot?.entity) { store.update(order.id, { message: `Waiting for ${botName(cfg.botId)} to log in` }); return; }
    if (api.hasHold?.()) { store.update(order.id, { message: "Waiting for the storage bot to finish moving items. If this lasts, check the STORAGE bot's Task Queue page (All bots, pick the storage bot, Task Queue) for an unresolved transfer" }); return; }
    // Controller on: check storage first, so a bot isn't pulled off its other job for an order
    // that can't be made; missing ingredients are asked for and the order waits.
    const c = ctrl();
    if (c && !api.basic && bot.registry && !store.ruleOf?.(order) && !isCondenserItem(order.item) && !store.waitOf(order)?.some) {
      const L = n => label(bot, n);
      const missing = recipes.plan(bot.registry, [{ name: order.item, count: order.count - (order.made || 0) }], stockFor(order, api), optsFor(order)).missing;
      if (missing.size) {
        const a = askFor(order.id, missing, L);
        if (!a.ok) store.update(order.id, { status: "failed", message: `Not enough in storage: missing ${list(missing, L)}${a.reason ? `; ${a.reason}` : ""}` });
        return;
      }
    }
    current = { orderId: order.id, botId: cfg.botId, stage: "starting", cancel: false, tasks: [], byRule: turns.fromRule(order) };
    let lease = null;
    try {
      if (c) {
        // Auto bot: its other job pauses and it does Drop inventory's home dump first.
        store.update(order.id, { message: "Getting the crafting bot ready" });
        current.stage = "pausing its other job and dumping at home";
        lease = await c.acquire(cfg.botId, "crafting", { reason: `crafting order #${order.id}` });
        if (current.cancel) { store.update(order.id, { status: "cancelled", message: "Cancelled before it started" }); return; }
      }
      const b = botOf(cfg.botId);
      if (!b?.entity) { store.update(order.id, { message: `Waiting for ${botName(cfg.botId)} to log in` }); return; }
      await runOrder(order, cfg.botId, b);
    }
    finally { lease?.release(); current = null; if (turns.fromRule(order)) turns.ruleHadTurn(); }
  }

  // Blocks an interrupted order (cancelled, failed, a lost connection) left in the condenser: go
  // back and take the matter out, without putting anything new in. After a failure it rests 10 min.
  function collectLeftover(cfg) {
    const st = store.condenserState?.();
    if (!st?.pending || st.stopped || !cfg.condenser || cfg.botId == null || !botOf(cfg.botId)?.entity) return false;
    const last = store.orders(200).find(o => store.ruleOf(o)?.type === "collect");
    if (last && ["failed", "cancelled"].includes(last.status) && Date.now() - Date.parse(String(last.updated_at).replace(" ", "T") + "Z") < 600000) return false;
    const o = store.add(condenserMod.pendingKey(st), Math.max(1, condenserMod.madeFrom(condenserMod.pendingKey(st), st.pending)), { type: "collect" });
    log("info", `[crafting] Order #${o.id}: collecting what an interrupted order left in the condenser (${st.pending} diamond blocks went in)`);
    return true;
  }

  // Your chests (no storage plugin): rules go by what the chests hold, so look into the ones
  // nobody opened lately, as a small job of its own.
  async function lookForRules(cfg, api) {
    const bot = botOf(cfg.botId);
    if (!api.needsLook?.(bot) || !(store.rules?.() || []).some(r => r.enabled)) return;
    current = { orderId: null, botId: cfg.botId, stage: "looking into the chests", cancel: false, tasks: [] };
    let lease = null;
    try {
      lease = await ctrl()?.acquire(cfg.botId, "crafting", { reason: "looking into the chests" });
      await api.refresh(bot, { goals, walk: walker(bot), check() { if (stopping || botOf(cfg.botId) !== bot || !bot.entity) throw new Error("interrupted"); }, say: (t, k) => notify(cfg.botId, `Crafting: ${t}`, k) });
    } catch (e) { log("info", `[crafting] looking into the chests: ${e.message}`); }
    finally { lease?.release(); current = null; }
    rulesCheckedAt = 0;
  }

  // ---- Standing rules: checked when nothing urgent is queued or it's their turn, at most every 30 s (or right after a change) ----
  const ruleNotes = new Map();   // rule id -> what the last check found (shown on the page)
  let rulesCheckedAt = 0;
  function checkRules(cfg, api, { force = false } = {}) {
    const list = store.rules?.() || [];
    if (!list.length || cfg.botId == null) return null;
    if (!force && Date.now() - rulesCheckedAt < 30000) return null;
    // One rule order at a time; one that only waits for tomorrow's shopping doesn't hold the rules up.
    // Nor do other orders that wait for ingredients: the rules leave what those need (setAside).
    if (store.active().some(o => turns.fromRule(o) && !(o.status === "waiting" && isBuy(o)))) return null;
    const bot = botOf(cfg.botId), reg = bot?.registry;
    if (!reg) return null;
    rulesCheckedAt = Date.now();
    const recent = store.orders(200);
    const stock = n => api.stock(n, { plain: true });
    const totals = n => typeof api.totals === "function" ? api.totals(n) : stock(n);
    // Keep-in-stock rules first (something is running low), then craft-all rules.
    for (const rule of [...list.filter(r => r.type === "keep"), ...list.filter(r => r.type === "all")]) {
      try {
        // After a failed order the rule rests 10 minutes, so a missing table doesn't loop.
        const last = recent.find(o => store.ruleOf(o)?.id === rule.id);
        const failedAt = last?.status === "failed" ? Date.parse(String(last.updated_at).replace(" ", "T") + "Z") : 0;
        if (rule.enabled && failedAt && Date.now() - failedAt < 600000) { ruleNotes.set(rule.id, `Last order stopped (${last.message || "failed"}); tries again ${Math.ceil((600000 - (Date.now() - failedAt)) / 60000)} min after that`); continue; }
        const ev = isCondenserItem(rule.output) ? condenserMod.evaluate(rule, cfg, store.condenserState(), { stock, totals }) : rules.evaluate(reg, rule, { stock: stockFor(asOrder(rule), api), totals, opts: optsFor(asOrder(rule)) });
        ruleNotes.set(rule.id, ev.note);
        if (!ev.count && rule.enabled && rule.type === "keep") { const o = buyForRule(rule, ev, reg, totals, recent, n => label(bot, n)); if (o) return o; }
        if (ev.count > 0) {
          const o = store.add(rule.output, ev.count, { id: rule.id, type: rule.type, reserve: ev.reserve });
          log("info", `[crafting] Rule ${rule.type} ${rule.output}: queued order #${o.id} for ${ev.count}`);
          return o;
        }
      } catch (e) { ruleNotes.set(rule.id, `Check failed: ${e.message}`); }
    }
    return null;
  }

  // A keep-in-stock rule that is short of something only the shop has (1.8.0): the item itself, or
  // ingredients when all that's missing can be bought. Rules still never send bots gathering.
  const ruleAsked = new Map();   // rule id -> { at, ids: controller requests }
  // A rule as the order it would queue, to see what that is for.
  const asOrder = rule => ({ item: rule.output, rule: JSON.stringify({ id: rule.id, type: rule.type }) });
  function buyForRule(rule, ev, reg, totals, recent, L) {
    const what = purpose.of(asOrder(rule));
    if (what === purposes.TRADE) return null;
    const note = t => { ruleNotes.set(rule.id, `Has ${totals(rule.output)} of ${rule.target}; ${t}`); return null; };
    const short = Math.max(0, (rule.target || 0) - totals(rule.output));
    if (!short) return null;
    if (buying.itself(reg, rule.output, undefined, what)) {
      const mine = recent.find(o => isBuy(o) && store.ruleOf(o)?.id === rule.id);
      if (mine && ["queued", "waiting", "running"].includes(mine.status)) return note(mine.message || "buying more");
      if (mine?.status === "done" && Date.now() - Date.parse(String(mine.updated_at).replace(" ", "T") + "Z") < SORT_GRACE_MS) return note(`bought ${mine.made}; they're being sorted in`);
      const o = store.add(rule.output, Math.min(short, rules.MAX_PER_ORDER), { id: rule.id, type: "buy" });
      note(`buying ${o.count}`);
      log("info", `[crafting] Rule keep ${rule.output}: queued order #${o.id} to buy ${o.count}`);
      return o;
    }
    const c = ctrl(), missing = [...(ev.missing || [])];
    if (!c || !missing.length || !missing.every(([n]) => c.routeFor?.(n, what) === "buy")) return null;
    const asked = ruleAsked.get(rule.id), st = asked ? c.status(asked.ids) : [];
    const open = st.filter(r => ["queued", "running"].includes(r.status));
    if (open.length) asked.at = now();   // the time to sort them in starts when they're bought
    if (open.length) return note(`buying ${open.map(r => `${L(r.item)} ${r.got}/${r.count}`).join(", ")}`);
    if (asked && now() - asked.at < SORT_GRACE_MS) return note(asked.why || (st.length ? st.map(r => r.message).join("; ") : "bought what was missing"));
    const res = c.supply({ from: `the rule for ${L(rule.output)}`, ref: `rule:${rule.id}`, items: missing, chain: [`craft:${rule.output}`], purpose: what });
    const why = res.refused.map(r => `${L(r.item)}: ${r.reason}`).join("; ");
    ruleAsked.set(rule.id, { at: now(), ids: res.requests.map(r => r.id), why });
    return note(why || `buying ${list(missing, L)}`);
  }

  // The rule is off or gone: what it was having bought isn't needed any more.
  function dropRuleBuys(id) {
    for (const o of store.active()) if (isBuy(o) && store.ruleOf(o)?.id === id) {
      if (o.status === "running") { if (current?.orderId === o.id) current.cancel = true; }
      else store.update(o.id, { status: "cancelled", message: "Its rule was switched off or removed" });
    }
    try { ctrl()?.dropBuys?.(`rule:${id}`); } catch {}
    ruleAsked.delete(id);
  }

  async function emptySupplyNow() {
    if (current) throw Object.assign(new Error("Wait for the current order to finish"), { status: 409 });
    const cfg = store.config(); const api = storageApi();
    if (!api) throw Object.assign(new Error("Needs the storage plugin 1.17.0 or newer"), { status: 409 });
    const bot = botOf(cfg.botId);
    if (!bot?.entity) throw Object.assign(new Error("The crafting bot is not in the world"), { status: 409 });
    current = { orderId: null, botId: cfg.botId, stage: "emptying the supply chest", cancel: false, tasks: [] };
    const io = { check() {}, say: (t, k) => notify(cfg.botId, `Crafting: ${t}`, k) };
    try { const n = await emptySupply(bot, cfg, api, io); return { message: `Took ${n} items out of the supply chest and put them in the ${cfg.dumpChestName}` }; }
    finally { current = null; }
  }

  return {
    tick, emptySupplyNow, sizeRound,
    stop() { stopping = true; },
    ruleNotes: () => Object.fromEntries(ruleNotes),
    checkRulesNow() { rulesCheckedAt = 0; },
    status: () => current ? { orderId: current.orderId, botId: current.botId, stage: current.stage } : null,
    cancel(id) { if (current && current.orderId === id) { current.cancel = true; return true; } return false; },
    storageApi, planOpts, purpose, keepSet, dumpKeeper, buying, dropRuleBuys, dropOwn
  };
}

module.exports = { createWorker, GEAR };
