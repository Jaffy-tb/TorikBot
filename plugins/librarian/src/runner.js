// One librarian run: get emeralds and books (from their named chests, or from the storage
// network through the storage bot so its counts stay exact), visit the librarians, buy the
// wanted enchanted books, put them away (a chest named after the enchantment, or the storage
// network) and return what's left of the emeralds and books.
//
// Chest output (the owner, 2026-12-14): every wanted enchantment has a chest NAMED like it
// ("Blindness III" books go into the "Blindness" chest). An enchantment is done once its
// chest is fillPercent (66) full, counted in slots (books don't stack). The bot works down the
// list cfg.perRun enchantments at a time (0 = all of them together; the owner, 2026-12-15: Mending
// and Looting in one run): each librarian sells it every one of them it has, list order
// first, then the books go into their own chests and it moves on to the next ones.
const { Vec3 } = require("vec3");
const rerolled = require("./rerolled");
const inv = require("./inventory");
const chests = require("./chests");
const villagers = require("./villagers");
const books = require("./books");
const N = require("./needs");
const { pace } = require("./core-lib");   // bot speed (Settings → General)
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// Does this offer sell a wanted book at an acceptable price? Returns { w, ench } or null.
// `only` limits it to wanted entries with these name keys.
function wantedFor(o, wanted, nameOf, only = null) {
  if (!o.in1 || o.in1.name !== "emerald" || !o.out || o.out.name !== "enchanted_book") return null;
  if (o.in2 && o.in2.name !== "book") return null;
  for (const e of books.storedEnchants(o.out.raw || o.out, nameOf, wanted.map(w => w.name))) {
    const w = wanted.find(w => books.key(w.name) === books.key(e.name));
    if (w && (!only || only.has(books.key(w.name))) && e.level >= w.minLevel && o.price <= w.maxPrice) return { w, ench: e };
  }
  return null;
}
const bookOffers = (offers, nameOf, known = []) => offers.filter(o => o.out?.name === "enchanted_book").map(o => {
  const enchants = books.storedEnchants(o.out.raw, nameOf, known);
  return { book: books.bookLabel(enchants), enchants, price: o.price, books: o.in2?.count || 0, left: Math.max(0, o.maxUses - o.uses) };
});
// Slots used in a chest window, and the slot count that means "fillPercent full".
const fillOf = w => { let used = 0; for (let s = 0; s < w.inventoryStart; s++) if (w.slots[s]) used++; return { used, slots: w.inventoryStart }; };
const goalSlots = (slots, pct) => Math.ceil(slots * pct / 100 - 1e-9);

// 1.4.32: a hall the bot can't walk to says so, instead of "no librarians" from far away. What
// the bot sees is in the run's log lines only: in the error it made every report a new problem.
function noLibrarians({ hall, center, radius, away = 0, walkError = null }) {
  if (hall && walkError && away > 6) return new Error(`Couldn't get to the villager hall at ${fmt(hall)}: ${walkError}`);
  return new Error(`No librarians within ${radius} blocks of ${fmt(center)}${hall ? "" : '. Stand the bot among the librarians and press "Set hall spot here" on the Librarian page'}`);
}
// 1.4.36: something else (Combat, Auto eat, a rescue) steered the bot for longer than the walk's own
// three tries: wait until it is done, then walk again, instead of ending the run.
const AGAIN = { tries: 4, ms: 15000 };
async function walkToHall({ bot, hall, goals, walk, check = () => {}, say = () => {}, again = AGAIN }) {
  for (let n = 1; ; n++) {
    try { return await walk(new goals.GoalNear(hall.x, hall.y, hall.z, 2), "the villager hall", Math.max(60000, bot.entity.position.distanceTo(hall) * 1500)); }
    catch (e) {
      if ((e && e.name === "CancelledError") || n >= again.tries || !bot.entity || !/stopped before|goal was changed/i.test(e.message)) throw e;
      say("something else is steering the bot; walking to the villager hall again in a moment", "info");
      for (let left = again.ms; left > 0; left -= 1000) { check(); await wait(Math.min(1000, left)); }
      check(); if (!bot.entity) throw e;
    }
  }
}
// Nobody there: looks again for half a minute, and until three minutes after the bot arrived in the
// world (core rc.157: bot.torikArrivedAt, bot.torikWaiting), when the villagers may still be on their way.
async function lookAgain({ bot, around, check = () => {}, step = 5000, tries = 6, fresh = 180000, longest = 900000 }) {
  let seen = [];
  const t = Date.now();
  for (let i = 0; !seen.length && Date.now() - t < longest && (i < tries || bot.torikWaiting || Date.now() - (bot.torikArrivedAt || 0) < fresh); i++) {
    check(); await wait(step);
    if (!bot.torikWaiting) seen = around();
  }
  return seen;
}
// Storage has nothing to trade with: a shortage, not a fault (index.js logs it as a warning).
const noSupplies = m => Object.assign(new Error(m), { code: "NO_SUPPLIES" });
// opts: { bot, cfg, goals, walk, say, check, store, storage (TorikBotShared.storage or null), crafting (TorikBotShared.crafting or null), nameOf }
async function runCycle(opts) {
  const { bot, cfg, goals, walk, say = () => {}, check = () => {}, store, nameOf = books.enchantNamer() } = opts;
  if (!bot?.entity) throw new Error("The bot is not in the world");
  if (!cfg.wanted.length) throw new Error("No books chosen. Add the enchantments to buy on the Librarian page.");
  const result = { started: Date.now(), bought: 0, spent: 0, booksUsed: 0, villagers: 0, visited: 0, soldOut: 0, noTrade: 0, failed: 0, stored: 0, byBook: {}, problems: [], targets: [], crafting: [] };
  const problem = t => { if (!result.problems.includes(t)) result.problems.push(t); say(t, "alert"); };
  const hold = i => i.name === "emerald" || i.name === "book";
  const base = { goals, walk, say, check, alsoHold: hold };
  const dump = store.dumpChestName();
  const toChests = cfg.output !== "storage";
  const names = cfg.wanted.map(w => w.name);
  const seenEnchants = list => { try { store.addSeen?.(list); } catch {} };

  // ---- Supplies ----
  // Ask the crafting plugin for more books (or emeralds out of emerald blocks) when they run
  // low; the crafted items reach storage through the dumpchest, and later runs take them.
  const askedNow = new Set();   // one request per item per run
  // Returns the open order's id (new or one already running), or null.
  function askCrafting(item, n, why) {
    const api = opts.crafting;
    if (!cfg.autoCraft || n <= 0) return null;
    if (!api?.request) { if (!askedNow.has(item)) problem(`no ${item}s, and the crafting plugin (1.4.1 or newer) isn't running to make some`); askedNow.add(item); return null; }
    const asks = store.craftAsks?.() || {}, prev = asks[item];
    const statusOf = id => { try { return api.orderStatus?.(id) || null; } catch { return null; } };
    if (prev) {
      const o = statusOf(prev.orderId);
      if (o && ["queued", "waiting", "running"].includes(o.status)) { if (!askedNow.has(item)) say(`crafting order #${prev.orderId} for ${prev.count} ${item}s is ${o.status}`, "info"); askedNow.add(item); return prev.orderId; }
      if (askedNow.has(item)) return null;
      // A failure because a bot left (a TorikBot restart: "a bot: the bot left the
      // server") says nothing about the recipe: ask again right away, not after 30 minutes.
      const interrupted = /left the server|is stopping|disconnect|kicked|restart|window closed|less than the storage index/i.test(o?.message || "");
      if (o && o.status === "failed" && !interrupted && Date.now() - prev.at < 30 * 60000) { askedNow.add(item); problem(`crafting order #${prev.orderId} for ${item}s failed (${o.message || "no reason given"}); asking again after 30 minutes`); return null; }
    }
    if (askedNow.has(item)) return null;
    askedNow.add(item);
    try {
      const o = api.request(item, n, { requester: "librarian" });
      store.setCraftAsk?.(item, { orderId: o.id, count: n, at: Date.now() });
      result.crafting.push(`${n} ${item} (order #${o.id})`);
      say(`${why}: asked crafting for ${n} ${item}s (order #${o.id})`, "info");
      return o.id;
    } catch (e) { problem(`couldn't ask crafting for ${item}s: ${e.message}`); return null; }
  }
  // The owner (2026-12-14): no books in storage -> crafting makes some and the bot WAITS for them:
  // until the order finishes and the storage bot has sorted the books out of the dumpchest.
  async function waitForCrafted(item, orderId, need) {
    const api = opts.crafting, end = Date.now() + (cfg.craftWaitMinutes ?? 60) * 60000;
    let lastSay = 0, doneAt = null, triedWith = 0, triedAt = 0;
    const stock = () => { try { return opts.storage?.stock?.(item) || 0; } catch { return 0; } };
    while (Date.now() < end) {
      check();
      const o = (() => { try { return api.orderStatus?.(orderId) || null; } catch { return null; } })();
      if (!o || ["failed", "cancelled"].includes(o.status)) { problem(`crafting order #${orderId} for ${item}s ${o ? `${o.status}${o.message ? `: ${o.message}` : ""}` : "is gone"}`); return 0; }
      // 1.4.40: storage has some meanwhile (sorted in, or part of the order): no need to wait for the whole
      // order. Where they can't be taken, again when there are more, or after a minute.
      if (o.status !== "done") {
        const n = stock();
        if (n > 0 && (n > triedWith || Date.now() - triedAt > 60000)) {
          triedWith = n; say(`storage has ${n} ${item}s now; going to get them, order #${orderId} goes on`, "info");
          const got = await fromStorage(item, need); triedAt = Date.now(); if (got) return got;
        } else if (n < triedWith) triedWith = n;
      }
      if (o.status === "done") {
        doneAt = doneAt || Date.now();
        if (stock() > 0) { say(`crafting made ${o.made} ${item}s and they're in storage; going to get them`, "info"); return fromStorage(item, need); }
        if (Date.now() - doneAt > 15 * 60000) { problem(`crafting order #${orderId} is done, but no ${item}s reached the storage chests within 15 minutes (still in the dumpchest?)`); return 0; }
      }
      if (Date.now() - lastSay > 60000) { lastSay = Date.now(); say(`waiting for crafting order #${orderId}: ${o.status === "done" ? `done, waiting for the storage bot to sort the ${item}s` : `${o.made || 0}/${o.count} ${item}s (${o.status})`}`, "info"); }
      await wait(5000);
    }
    problem(`gave up waiting for crafting order #${orderId} after ${cfg.craftWaitMinutes ?? 60} minutes; trying again next run`);
    return 0;
  }
  // Emeralds and books: from their chest (and the storage network for the rest, since
  // crafted books land there), or from the storage network.
  // Never take so much that the bought books have no room (the owner, 2026-12-16: carrying 1600
  // emeralds + 40 books, "stopped: inventory full"): keep cfg.keepFreeSlots slots empty.
  const reserve = () => Math.max(2, cfg.keepFreeSlots ?? 10);
  const roomFor = item => {
    const stack = bot.registry?.itemsByName?.[item]?.stackSize || 64;
    const partial = bot.inventory.items().filter(i => i.name === item && inv.plain(i)).reduce((n, i) => n + Math.max(0, stack - i.count), 0);
    return Math.max(0, inv.emptyInventorySlots(bot) - reserve()) * stack + partial;
  };
  async function fetch(item, want, source, chestName, chestPos) {
    let need = want - inv.countInInventory(bot, item);
    if (need <= 0) return 0;
    const room = roomFor(item);
    if (room < need) { say(`taking ${room} ${item}s instead of ${need}, to keep ${reserve()} slots free for the bought books`, "info"); need = room; }
    if (need <= 0) return 0;
    let got = 0;
    if (source !== "storage") {
      say(`getting ${need} ${item}${need > 1 ? "s" : ""} from the "${chestName}" chest`, "info");
      const r = await chests.withNamedChest(bot, { ...base, name: chestName, known: [...(chestPos ? [{ ...chestPos, pri: -1 }] : []), ...store.chestsNamed(chestName)], remember: store.remember, forget: store.forget },
        async w => { got += await inv.takeFromChest(bot, w, item, { keepFree: 2, check, max: need - got }); return { done: got >= need }; });
      if (got < need && r.problems.length) problem(`only got ${got} of ${need} ${item}s from "${chestName}": ${r.problems.slice(0, 2).join("; ")}`);
      if (got < need && opts.storage?.sources && opts.storage.stock(item) > 0) got += await fromStorage(item, need - got, true);
    } else got = await fromStorage(item, need);
    if (got < need) {
      if (source !== "storage") say(`only ${got} of ${need} ${item}s in "${chestName}"${opts.storage?.stock ? " and storage" : ""}`, "info");
      const stock = (() => { try { return opts.storage?.stock?.(item) || 0; } catch { return 0; } })();
      if (item === "book") {
        const id = askCrafting("book", Math.max(cfg.craftBooks || 64, need - got), "books are running low");
        // No books at all: wait for the crafted ones (the trades need a book each).
        if (id != null && !inv.countInInventory(bot, "book")) got += await waitForCrafted("book", id, need - got);
      }
      if (item === "emerald") {
        const blocks = (() => { try { return opts.storage?.stock?.("emerald_block") || 0; } catch { return 0; } })();
        if (blocks > 0) askCrafting("emerald", Math.min(blocks, Math.ceil((want - stock) / 9)) * 9, "emeralds are running low and storage has emerald blocks");
      }
    }
    return got;
  }
  // The Bring-To chest for deliveries: the nearest one that isn't the crafting plugin's
  // supply chest (crafting empties its supply chest after a failed order), else the
  // nearest one. undefined lets the storage plugin pick.
  function bringToChest(api) {
    const list = (() => { try { return api.bringToChests?.() || []; } catch { return []; } })();
    if (!list.length) return undefined;
    let craft = null; try { craft = opts.crafting?.supplyChestId?.() ?? null; } catch {}
    const free = list.filter(c => c.id !== craft);
    const p = bot.entity.position, d = c => Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z);
    return [...(free.length ? free : list)].sort((a, b) => d(a) - d(b))[0].id;
  }
  // The bot walks to the storage chests that hold the item (nearest first), takes it itself
  // and hands each chest's live contents to the storage plugin before closing it, so the
  // storage counts are right straight away (the owner, 2026-12-14: no Bring-To chest trips).
  async function fromNetwork(item, need) {
    // No waiting on the storage bot: its transfer hold is also set during ordinary sorting,
    // and reportContents already marks a chest in the middle of a transfer for a rescan.
    if (inv.emptyInventorySlots(bot) <= 1) { problem(`inventory full while taking ${item}s from storage`); return 0; }
    // Items packed in shulker boxes count in stock but can't be taken from a chest: the
    // storage bot unpacks them first (the owner, 2026-12-17: 8,640 sugar cane were all in boxes).
    const api = opts.storage;
    if (typeof api?.unpack === "function" && typeof api.boxedSources === "function") {
      try {
        const loose = api.sources(item, { plain: true }).reduce((a, r) => a + r.count, 0);
        if (loose < need && api.boxedSources(item, { plain: true }).length) {
          const u = api.unpack(item, need, { plain: true, requester: "librarian" });
          if (u?.task) {
            say(`waiting for the storage bot to unpack shulker boxes of ${item}s (${loose} loose)`, "info");
            let r = null; u.wait().then(x => { r = x; }, () => { r = { status: "failed" }; });
            const end = Date.now() + 5 * 60000;
            while (!r && Date.now() < end) { check(); await wait(1000); }
          }
        }
      } catch (e) { if (e?.name === "CancelledError") throw e; say(`couldn't ask storage to unpack ${item}s: ${e.message}`, "info"); }
    }
    const r = await chests.takeFromNetwork(bot, { api: opts.storage, item, need, goals, walk, say, check, by: "librarian", alsoHold: hold });
    for (const p of r.problems) problem(p);
    if (r.got) say(`took ${r.got} ${item}s from storage`, "info");
    return r.got;
  }
  async function fromStorage(item, need, quiet = false) {
    const api = opts.storage;
    if (!api?.sources && !api?.deliver) throw new Error("The storage plugin isn't running, so the bot can't take emeralds or books from storage. Pick the chest option instead.");
    if (typeof api.reportContents === "function" && api.sources) {
      if (api.stock(item) <= 0) { if (!quiet) say(`the storage network has no ${item}s`, "info"); return 0; }
      return fromNetwork(item, need);
    }
    // Older storage plugin (before 1.18.0): the storage bot carries them to a Bring-To chest.
    const n = Math.min(need, api.stock(item));
    if (n <= 0) { if (!quiet) say(`the storage network has no ${item}s`, "info"); return 0; }
    say(`asking the storage bot to bring ${n} ${item}${n > 1 ? "s" : ""} (storage counts update as it takes them)`, "info");
    const d = api.deliver(item, n, { requester: "librarian", toChestId: bringToChest(api) });
    const done = d.wait();
    let r = null; done.then(x => { r = x; });
    const end = Date.now() + 30 * 60000;
    while (!r) { check(); if (Date.now() > end) throw new Error(`the storage bot didn't bring the ${item}s within 30 minutes`); await wait(1000); }
    if (r.failed.length) problem(`storage delivery of ${item}: ${r.failed.map(f => f.error).slice(0, 2).join("; ")}`);
    if (!r.delivered) return 0;
    const dest = d.destination;
    say(`the storage bot put ${r.delivered} ${item}s in "${dest.name}"; picking them up`, "info");
    const got = await chests.useChest(bot, dest, { ...base, label: `Bring-To chest "${dest.name}"` }, w => inv.takeFromChest(bot, w, item, { keepFree: 1, check, max: need }));
    if ((got.value || 0) < r.delivered) problem(`picked up ${got.value || 0} of the ${r.delivered} ${item}s in "${dest.name}"`);
    return got.value || 0;
  }
  async function putAway(item, pick, source, chestName, chestPos) {
    if (!bot.inventory.items().some(pick)) return;
    const name = source === "storage" ? dump : chestName;
    const known = [...(source !== "storage" && chestPos ? [{ ...chestPos, pri: -1 }] : []), ...store.chestsNamed(name)];
    const r = await chests.depositNamed(bot, { ...base, name, known, pick, remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
    // The chest is full (the owner, 2026-12-16: dumpchest full, 1600 emeralds stuck in the inventory):
    // put them straight into the storage chests that already hold them.
    const itemName = { emeralds: "emerald", books: "book", "enchanted books": "enchanted_book", "unlisted enchanted books": "enchanted_book" }[item];
    if (r.left && itemName && opts.storage?.reportContents && chests.putIntoNetwork) {
      say(`"${name}" is full; putting the ${item} straight into the storage chests that hold ${itemName}s`, "info");
      const n = await chests.putIntoNetwork(bot, { api: opts.storage, item: itemName, pick, goals, walk, say, check, by: "librarian", alsoHold: hold });
      r.stored = (r.stored || 0) + n.stored; r.left = n.left;
      if (n.left) r.problems = [...(r.problems || []), ...n.problems];
    }
    if (r.left) problem(`${r.left} ${item} didn't go into "${name}"${r.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (it's full)"}`);
    return r;
  }

  // ---- Enchantment chests and how full they are ----
  // Storage output instead: how many books of each enchantment the storage index holds
  // (Storage and Drop-Off chests), goal cfg.storageKeep (the owner: a number, not a %).
  await opts.storage?.refresh?.(bot, { goals, walk, say, check });   // no storage plugin: look into the picked chests
  const inStorage = new Map();
  if (!toChests) {
    for (const row of store.storedBooks?.() || []) for (const e of books.storedEnchants(row, nameOf, names)) {
      const w = cfg.wanted.find(w => books.key(w.name) === books.key(e.name));
      if (w && e.level >= w.minLevel) inStorage.set(books.key(w.name), (inStorage.get(books.key(w.name)) || 0) + row.count);
    }
  }
  const state = new Map();   // key -> { w, name, remaining (null = not checked: books to the chest's goal), free (room), done, why, fill, have, rush, need, fillIt }
  // opts.rush: books others wait for (needs.js says who goes first). They are bought even when the
  // chest is already at its goal, as far as they fit.
  const rushed = N.byTier(opts.rush), bought = [];   // bought: [{ k, ones, stored }]
  function addTarget(w) {
    const k = books.key(w.name), have = inStorage.get(k) || 0, need = rushed.get(k);
    const t = { w, k, name: w.name, remaining: toChests ? null : Math.max(0, (cfg.storageKeep || 32) - have), free: toChests ? null : Infinity, have: toChests ? null : have, done: false, why: "",
      rush: !!need, need: need || N.byTier([{ name: w.name, ones: 0 }]).get(k), fillIt: !opts.only || opts.only.has(k), rounds: 0 };
    state.set(k, t); return t;
  }
  // opts.only: just these enchantments (a restock after a bot took some of their books), and what kits wait for.
  for (const w of cfg.wanted) { const k = books.key(w.name); if (!opts.only || opts.only.has(k) || N.isOpen(rushed.get(k)?.[N.KITS])) addTarget(w); }
  // What kits wait for right now: another kit may have started, or its books may be there. What this run
  // bought counts until the kits saw it in its chest.
  let exact = [...rushed.values()].some(o => o.at);
  function refreshKits() {
    let now; try { now = N.byTier(opts.needs?.()); } catch { return; }
    exact = exact || [...now.values()].some(o => o.at);
    if (!exact) return;   // an older Kits only says it in messages: as it was at the start
    for (const w of cfg.wanted) {
      const k = books.key(w.name), o = now.get(k);
      if (!o && !state.has(k)) continue;
      const mine = bought.filter(b => b.k === k && !(b.stored && o && b.stored < o.at)).reduce((n, b) => n + b.ones, 0);
      const ones = Math.max(0, (o?.[N.KITS].ones || 0) - mine);
      const t = state.get(k) || (ones > 0 ? addTarget(w) : null);
      if (t) { t.need[N.KITS].ones = ones; if (ones) t.rush = true; }
    }
  }
  const chestOpts = name => ({ ...base, name, known: store.chestsNamed(name), remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
  function noteFill(t, f, save = true) {
    const goal = goalSlots(f.slots, cfg.fillPercent);
    t.fill = { ...f, goal }; t.remaining = Math.max(0, goal - f.used); t.free = Math.max(0, f.slots - f.used);
    if (save) store.setFill?.(t.name, f);
  }
  // Open the enchantment's chest to see how full it is. false when there's no such chest.
  // A fill noted in the last cfg.fillCacheMinutes (this bot storing books, or any bot closing
  // the chest) is used as it is: no walk to the chest just to look.
  async function checkChest(t) {
    const cached = (store.fills?.() || {})[books.key(t.name)];
    if (cached && cfg.fillCacheMinutes > 0 && Date.now() - (cached.at || 0) < cfg.fillCacheMinutes * 60000 && cached.slots > 0) { noteFill(t, cached, false); return true; }
    say(`checking how full the "${t.name}" chest is`, "info");
    const r = await chests.withNamedChest(bot, chestOpts(t.name), async w => { noteFill(t, fillOf(w)); return { done: true }; });
    if (!r.found) { t.done = t.noChest = true; t.why = `no chest named "${t.name}"`; problem(`${t.why} was found${r.problems.length ? ` (${r.problems.slice(0, 2).join("; ")})` : ""}; skipping ${t.name}`); return false; }
    return true;
  }
  async function remainingOf(t) {
    if (t.done) return 0;
    if (t.remaining == null && !(await checkChest(t))) return 0;
    if (t.remaining <= 0) { t.done = true; t.why = toChests ? `chest ${cfg.fillPercent}% full (${t.fill.used}/${t.fill.slots})` : `storage has ${t.have} (goal ${cfg.storageKeep})`; }
    return t.remaining;
  }
  // opts.spare: how many emeralds may still be spent, for kits or for the rest (floors.js).
  const spare = (which = step) => opts.spare ? opts.spare(which === N.KITS) : Infinity;
  // Books still to buy for t in this step (level: of the book on offer), as far as they fit.
  let step = N.FILL;
  const wants = (t, level = 1) => step === N.FILL ? (t.fillIt && !t.done ? t.remaining ?? Infinity : 0) : Math.min(N.booksOf(t.need[step], level), t.free ?? Infinity);
  // The wanted entry a bought book belongs to (its first enchantment on the list).
  const bookTarget = item => { for (const e of books.storedEnchants(item, nameOf, names)) { const t = state.get(books.key(e.name)); if (t) return t; } return null; };
  async function storeBooks() {
    await putBooks();
    if (!bot.inventory.items().some(i => i.name === "enchanted_book")) for (const b of bought) b.stored = b.stored || Date.now();
  }
  async function putBooks() {
    const isBook = i => i.name === "enchanted_book";
    if (!bot.inventory.items().some(isBook)) return;
    if (!toChests) {
      say(`putting the enchanted books into ${opts.storage?.basic ? "your chest" : `"${dump}" (the storage bot sorts them)`}`, "info");
      const r = await putAway("enchanted books", isBook, "storage");
      result.stored += r?.stored || 0; return;
    }
    const groups = new Map();
    for (const i of bot.inventory.items().filter(isBook)) { const t = bookTarget(i); if (t) groups.set(t, true); }
    for (const t of groups.keys()) {
      check();
      const pick = i => isBook(i) && bookTarget(i) === t;
      const start = bot.inventory.items().filter(pick).length;
      say(`putting ${plural(start, `${t.name} book`)} into the "${t.name}" chest`, "info");
      const r = await chests.withNamedChest(bot, chestOpts(t.name), async w => {
        await inv.putIntoChest(bot, w, pick, { check }); noteFill(t, fillOf(w));
        return { done: !bot.inventory.items().some(pick) };
      });
      const left = bot.inventory.items().filter(pick).length;
      result.stored += start - left;
      if (left) problem(`${left} ${t.name} book${left > 1 ? "s" : ""} didn't go into "${t.name}"${r.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (it's full)"}`);
      if (t.fill) say(`the "${t.name}" chest is now ${t.fill.used}/${t.fill.slots} slots (goal ${t.fill.goal}, ${cfg.fillPercent}%)`, "info");
    }
    // Books that aren't on the list (bought before core rc.42 stopped trades spilling over,
    // or unreadable) go to the storage network's dumpchest instead of riding along.
    const stray = i => isBook(i) && !bookTarget(i);
    if (bot.inventory.items().some(stray)) {
      if (opts.storage) { say(`putting enchanted books that aren't on the list into "${dump}"`, "info"); const r = await putAway("unlisted enchanted books", stray, "storage"); result.stored += r?.stored || 0; }
      else problem("some enchanted books aren't on the list (or couldn't be read); they stay in the inventory");
    }
  }

  // 0. Room for the bought books. Books left from an earlier run go away first; then, if the
  // inventory is still too full (emeralds and books left over when their chest was full),
  // they go back too and the run takes again only what leaves room.
  const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|ender_pearl|arrow)$/;
  const junk = i => !["emerald", "book", "enchanted_book"].includes(i.name) && !GEAR.test(i.name) && !bot.registry?.foodsByName?.[i.name];
  // Trades take emeralds from many stacks, so 1,338 emeralds sat in 32 part stacks and every
  // run stopped "inventory full" (2026-12-18 00:14, 00:49). Put part stacks of emeralds and
  // books back together (left-click a small stack onto a bigger one). Returns slots freed.
  let lastMerge = "not tried", reloaded = false;
  // "64x20, 12x13 (not plain: 3)": what the stacks of an item hold, for the problem text.
  const stackList = name => { const its = bot.inventory.items().filter(i => i.name === name); const m = its.reduce((a, i) => (a[i.count] = (a[i.count] || 0) + 1, a), {}); const odd = its.filter(i => !inv.plain(i)).length; return Object.entries(m).sort((a, b) => b[0] - a[0]).map(([c, k]) => `${c}x${k}`).join(", ") + (odd ? ` (not plain: ${odd})` : ""); };
  async function mergeStacks() {
    if (typeof bot.clickWindow !== "function") { lastMerge = "no clickWindow"; return 0; }
    if (bot.currentWindow) { try { bot.closeWindow(bot.currentWindow); } catch {} await wait(300); }
    lastMerge = "nothing to stack";
    const slots = bot.inventory.slots, cursor = () => bot.inventory.selectedItem || null;
    let freed = 0;
    for (const name of ["emerald", "book"]) {
      const list = bot.inventory.items().filter(i => i.name === name && inv.plain(i) && i.slot >= 9 && i.slot <= 44 && i.count < (i.stackSize ?? 64)).map(i => i.slot);
      if (list.length < 2) continue;
      list.sort((a, b) => (slots[b]?.count || 0) - (slots[a]?.count || 0));
      for (let t = 0, f = list.length - 1; t < f; ) {
        check();
        const to = list[t], from = list[f];
        if (!slots[to] || slots[to].count >= (slots[to].stackSize ?? 64)) { t++; continue; }
        if (!slots[from] || slots[from].name !== name) { f--; continue; }
        try {
          await bot.clickWindow(from, 0, 0); await pace(bot, "click", 150);
          if (!cursor()) { lastMerge = `the server didn't pick up the ${name}s (freed ${freed})`; return freed; }
          await bot.clickWindow(to, 0, 0); await pace(bot, "click", 150);
          if (cursor()) { await bot.clickWindow(from, 0, 0); await pace(bot, "click", 150); t++; }
          else { freed++; f--; }
          if (cursor()) { problem(`${cursor().name} stuck on the cursor while stacking`); return freed; }
        } catch (e) { if (e?.name === "CancelledError") throw e; lastMerge = `failed: ${e.message} (freed ${freed})`; return freed; }
      }
    }
    if (freed) lastMerge = `freed ${freed}`;
    if (freed) say(`stacked part stacks together: ${freed} slot${freed > 1 ? "s" : ""} freed`, "info");
    return freed;
  }
  async function clearJunk() {
    if (!opts.storage || !bot.inventory.items().some(junk)) return;
    say(`only ${inv.emptyInventorySlots(bot)} free slots (${fills()}); putting what the job doesn't use into "${dump}"`, "info");
    await putAway("other items", junk, "storage");
  }
  const fills = () => Object.entries(bot.inventory.items().reduce((m, i) => (m[i.name] = (m[i.name] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n} ${k} slot${k > 1 ? "s" : ""}`).join(", ");
  if (inv.emptyInventorySlots(bot) < reserve()) await mergeStacks();
  if (inv.emptyInventorySlots(bot) < reserve()) {
    await storeBooks();
    // the owner's 08:58 run (2026-12-17): "inventory full" with cosmetic paper, a player head and
    // rotten flesh along. Things the job doesn't use (not emeralds, books, food or gear) go
    // into the dumpchest for the storage bot to sort.
    if (inv.emptyInventorySlots(bot) < reserve()) await clearJunk();
    if (inv.emptyInventorySlots(bot) < reserve()) {
      say(`only ${inv.emptyInventorySlots(bot)} free slots (${fills()}); putting emeralds and books back first`, "info");
      if (inv.countInInventory(bot, "emerald")) await putAway("emeralds", i => i.name === "emerald" && inv.plain(i), cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest);
      if (inv.countInInventory(bot, "book")) await putAway("books", i => i.name === "book" && inv.plain(i), cfg.bookSource, cfg.bookChestName, cfg.bookChest);
    }
    if (inv.emptyInventorySlots(bot) < 2) throw new Error(`Inventory full (${fills()}); nothing could be put away${result.problems.length ? ` (${result.problems.slice(0, 2).join("; ")})` : ""}`);
  }

  // 1.4.14 (live 2026-12-21): with every chest already at fillPercent, each 10-minute run still
  // took 116 books and 1,152 emeralds out of storage, walked to the hall, bought nothing and
  // put them all back (1,268 items for the storage bot to sort again every time). When the fill
  // cache shows every chest at its goal, take nothing. Only the cache: some chests are only in
  // reach from the hall (1.4.14 walked to "Sharpness" from the storage and failed), so a missing
  // or old fill means a normal run, which looks at the chest from the hall.
  if (toChests && !opts.keepSupplies && ![...state.values()].some(t => t.rush) && cfg.fillCacheMinutes > 0) {
    const fills = store.fills?.() || {};
    // 1.4.18: up to 6 hours old. A normal run only refreshes the chests whose fill is older
    // than fillCacheMinutes, so their ages spread out and some chest was nearly always just
    // past 30 minutes (1,280 emeralds hauled out and back again at 23:31 and 23:43). The
    // fill stays right without opening the chest: a bot taking books lowers it (book-taken)
    // and any bot closing the chest writes what it saw.
    const maxAge = Math.max(cfg.fillCacheMinutes, 360) * 60000;
    const full = [...state.values()].every(t => {
      const f = fills[books.key(t.name)];
      return f && f.slots > 0 && Date.now() - (f.at || 0) < maxAge && f.used >= goalSlots(f.slots, cfg.fillPercent);
    });
    if (full) {
      result.message = `nothing to buy: every chest on the list is at ${cfg.fillPercent}% or more, so no emeralds or books taken`;
      say(result.message, "info");
      return result;
    }
  }

  // 1. Supplies.
  // Books first: with no books (and none coming from crafting) the run stops before it
  // hauls emeralds around.
  await fetch("book", cfg.carryBooks, cfg.bookSource, cfg.bookChestName, cfg.bookChest);
  // Anvil-rush runs keep their emeralds between runs, and the top-ups piled 24 stacks into the
  // bot: no slot was left for books, every run then threw here before the leftovers went back,
  // and the librarian stalled for good (1.4.19). With no books and no room, store the emeralds
  // first and try the books again; the emerald fetch below takes what this run needs.
  if (!inv.countInInventory(bot, "book") && roomFor("book") < 1 && inv.countInInventory(bot, "emerald")) {
    say("no room for books: putting the emeralds it carries back first", "info");
    await putAway("emeralds", i => i.name === "emerald", cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest);
    await fetch("book", cfg.carryBooks, cfg.bookSource, cfg.bookChestName, cfg.bookChest);
  }
  // 1.4.21: no books at all: bookshelves from the librarians (3 books each), when enabled.
  if (!inv.countInInventory(bot, "book") && cfg.shelfBooks) {
    try {
      const n = await require("./shelves").shelfBooks({ bot, cfg, goals, walk, say, check, store, storage: opts.storage, problem,
        fetch: (item, n) => fetch(item, n, cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest),
        fetchStored: (item, n) => fetch(item, n, "storage"),   // 1.4.30: bookshelves already in storage
        remember: (v, offers) => { try { store.setOffers?.(v.entity.position, offers, o2 => books.storedEnchants(o2.out.raw, nameOf, names)); } catch {} } });
      result.shelfBooks = n;
      if (n) say(`bookshelves gave ${n} books for this run`, "info");
    } catch (e) { if (e && e.name === "CancelledError") throw e; if (!bot.entity) throw e; problem(`bookshelves: ${e.message}`); }
  }
  if (!inv.countInInventory(bot, "book")) throw noSupplies(`No books to trade with (librarians want a book with the emeralds)${result.problems.length ? ` (${result.problems.slice(0, 2).join("; ")})` : ""}`);
  await fetch("emerald", cfg.carryEmeralds, cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest);
  if (!inv.countInInventory(bot, "emerald")) throw noSupplies(`No emeralds to trade with${result.problems.length ? ` (${result.problems.slice(0, 2).join("; ")})` : ""}`);

  // 2. Librarians.
  const hall = cfg.hallSpot ? new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z) : null;
  let walkError = null;
  if (hall && bot.entity.position.distanceTo(hall) > 6) {
    say(`walking to the villager hall at ${fmt(hall)}`, "info");
    try { await walkToHall({ bot, hall, goals, walk, check, say }); }
    catch (e) { if (e && e.name === "CancelledError") throw e; walkError = e.message; problem(`couldn't walk to the villager hall: ${e.message}`); }
  }
  // 1.4.33: bookshelves it placed and couldn't break: gone first, on every run that reached the hall.
  if (!walkError && (!hall || bot.entity.position.distanceTo(hall) <= 16)) {
    try { const got = await require("./shelves").clearPlaced({ bot, goals, walk, check, store, say }); if (got) say(`bookshelves: ${got} books from shelves it had left standing`, "info"); }
    catch (e) { if (e && e.name === "CancelledError") throw e; if (!bot.entity) throw e; say(`bookshelves: couldn't clear one it left: ${e.message}`, "info"); }
  }
  const center = hall || bot.entity.position;
  const around = () => villagers.findVillagers(bot, { center, radius: cfg.searchRadius, profession: "librarian" });
  let seen = around();
  // Right after a restart (12:21, 2026-12-17) the RealisticVillagers librarians showed as 28
  // players whose tab-list entries hadn't arrived yet ("gmundefined pingundefined"): wait for
  // them a little before giving up.
  // 1.4.37: also after the server had the bot in its waiting world for a moment.
  if (!seen.length) seen = await lookAgain({ bot, around, check });
  // 1.4.34: villagers that are still being rerolled are left alone.
  const list = rerolled.free(bot, seen).slice(0, cfg.maxVillagers), waiting = seen.length - rerolled.free(bot, seen).length;
  opts.fence?.grow(list.map(v => v.entity.position));   // the villagers it found are inside the walking area
  say(`around ${fmt(center)} (${cfg.searchRadius} blocks): ${villagers.describeNearby(bot, { center, radius: cfg.searchRadius })}`, "info");
  if (waiting) say(`leaving ${plural(waiting, "villager")} alone: Librarian reroll is still working on ${waiting === 1 ? "it" : "them"}`, "info");
  if (!seen.length) throw noLibrarians({ hall, center, radius: cfg.searchRadius, away: hall ? bot.entity.position.distanceTo(hall) : 0, walkError });
  say(`${plural(list.length, "villager")} to try${list.some(v => v.kind === "realistic") ? " (RealisticVillagers ones can't show their type, so each one's offers are checked)" : ""}`, "info");

  const offersOf = new Map();   // villager -> offers seen this run
  const traded = new Set();
  let stop = null;              // why the visits stopped (out of emeralds, books, room)
  // Fixed per villager for the run: RealisticVillagers may send it again with a new entity id.
  const vid = v => v.key ?? (v.key = v.entity.uuid || v.entity.id);
  for (const v of list) vid(v);
  // What each librarian sold at the last look (cfg.offerCacheMinutes), by where it stands:
  // the run walks straight to the ones that sell what's needed instead of opening every
  // librarian first. Only for planning: each trade reads the live offers again. A sold-out
  // offer seen over 5 minutes ago counts as maybe restocked (looked at again).
  const looked = new Set();   // villagers whose window was opened this run
  const fromCache = c => {
    const stale = Date.now() - c.at > 5 * 60000;
    return c.offers.map(o => ({ index: o.index, price: o.price, in1: o.in1, in2: o.in2, uses: stale ? 0 : o.uses, maxUses: o.maxUses, disabled: stale ? false : o.disabled,
      out: { name: "enchanted_book", count: 1, raw: { enchants: o.enchants.map(e => ({ name: e.name, lvl: e.level })) } }, cached: true }));
  };
  if (cfg.offerCacheMinutes > 0 && store.offerCache) {
    const cache = Object.entries(store.offerCache()).map(([p, c]) => { const [x, y, z] = p.split(",").map(Number); return { x, y, z, c }; })
      .filter(e => e.c?.offers && Date.now() - e.c.at < cfg.offerCacheMinutes * 60000);
    let seeded = 0;
    for (const v of list) {
      const p = v.entity.position;
      const e = cache.filter(e => Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z) <= 1.5).sort((a, b) => b.c.at - a.c.at)[0];
      if (e) { offersOf.set(vid(v), fromCache(e.c)); seeded++; }
    }
    if (seeded) say(`remembers what ${plural(seeded, "librarian")} sell${seeded === 1 ? "s" : ""} (looked in the last ${cfg.offerCacheMinutes} min)`, "info");
  }
  const remember = (v, offers) => { looked.add(vid(v)); try { store.setOffers?.(v.entity.position, offers, o => books.storedEnchants(o.out.raw, nameOf, names)); } catch {} };
  const sells = (v, keys) => { const o = offersOf.get(vid(v)); return !o || o.some(x => !villagers.soldOut(x) && wantedFor(x, cfg.wanted, nameOf, keys)); };
  // Visit one villager and buy books for the targets in `keys` (up to each one's remaining).
  let lastSafe = 0, fullBag = false;   // fullBag: the last visit ended because nothing more fitted
  async function visit(v, keys) {
    check();
    // 1.4.17 (live 2026-12-21, a bot hungry and out of food mid-run): Auto eat waits for
    // a quiet moment, and a run opens a villager window every few seconds. Between villagers,
    // no window open: let it eat or take food close by (as trading 1.4.13 does).
    { const ae = globalThis.TorikBotShared?.autoeat;
      if (ae?.safePoint && bot.food < 15 && Date.now() - lastSafe > 45000) {
        lastSafe = Date.now();
        try { await ae.safePoint(bot, { say }); } catch (e) { if (e && e.name === "CancelledError") throw e; }
        check();
      } }
    if (!inv.countInInventory(bot, "emerald")) { stop = "out of emeralds"; return; }
    if (inv.emptyInventorySlots(bot) < 2) await mergeStacks();
    if (inv.emptyInventorySlots(bot) < 2) await storeBooks();
    if (inv.emptyInventorySlots(bot) < 2) await clearJunk();
    // Still full of part stacks of emeralds (stacking by clicks didn't free enough, 02:46 on
    // 2026-12-18 with 1,280 emeralds in 32 slots): put them all back and take them again as
    // whole stacks, then go on with the visits.
    if (inv.emptyInventorySlots(bot) < 2 && !reloaded) {
      const n = inv.countInInventory(bot, "emerald"), slots = bot.inventory.items().filter(i => i.name === "emerald").length;
      // 03:47 the same day: 33 emerald slots with nothing to stack (too many emeralds, or
      // emeralds with extra data that don't stack): put them all back either way.
      if (n > 0) {
        reloaded = true;
        say(`${n} emeralds fill ${slots} slots (${stackList("emerald")}); putting them back and taking ${Math.min(cfg.carryEmeralds, n)} again as whole stacks`, "info");
        await putAway("emeralds", i => i.name === "emerald", cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest);
        await fetch("emerald", Math.min(cfg.carryEmeralds, n), cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest);
        if (!inv.countInInventory(bot, "emerald")) { stop = "out of emeralds"; return; }
      }
    }
    if (inv.emptyInventorySlots(bot) < 2) { stop = "inventory full"; problem(`inventory full (${fills()}; emerald stacks ${stackList("emerald")}; stacking ${lastMerge}${reloaded ? "; emeralds already taken again" : ""})`); return; }
    const label = `librarian at ${fmt(v.entity.position)}`;
    if (!looked.has(vid(v))) result.visited++;
    fullBag = false;
    let worked = null;   // the enchantment this window bought for
    try {
      // Back to the hall first when a trip (emeralds, putting books away) took the bot out of
      // sight of the villagers: from the storage they're all "gone" (2026-12-20, 12 of 12).
      if (cfg.hallSpot && bot.entity.position.distanceTo(new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z)) > 24) {
        const h = cfg.hallSpot;
        try { await walk(new goals.GoalNear(h.x, h.y, h.z, 2), "the villager hall", Math.max(60000, bot.entity.position.distanceTo(new Vec3(h.x, h.y, h.z)) * 1500)); } catch {}
      }
      v.entity = (await villagers.approach(bot, v.entity, { goals, walk })) || v.entity;   // the villager may have been sent again (new entity)
      // One target per window: the first one on the list this villager sells (unknown villager: any).
      const known = offersOf.get(vid(v));
      const pickKey = known ? [...keys].find(k => known.some(x => !villagers.soldOut(x) && wantedFor(x, cfg.wanted, nameOf, new Set([k])))) : null;
      const only = pickKey ? new Set([pickKey]) : keys;
      let chosen = null;
      const match = o => { const m = wantedFor(o, cfg.wanted, nameOf, only); if (m && !chosen) chosen = state.get(books.key(m.w.name)); return !!m; };
      // maxTrades is fixed before the window opens, so cap by the largest remaining and stop early below.
      let planned = null;
      const cap = Math.max(...[...only].map(k => {
        const o = (known || []).find(x => !villagers.soldOut(x) && wantedFor(x, cfg.wanted, nameOf, new Set([k]))), m = o && wantedFor(o, cfg.wanted, nameOf, new Set([k]));
        planned = planned || o;
        return wants(state.get(k), m?.ench.level || state.get(k).w.minLevel);
      }));
      const emBefore = inv.countInInventory(bot, "emerald"), bkBefore = inv.countInInventory(bot, "book");
      const r = await villagers.tradeVillager(bot, v.entity, { match, maxTrades: Math.min(Number.isFinite(cap) ? cap : Infinity, Math.floor(spare() / (planned?.price || 1))), check, alsoHold: hold, roomFor: w => inv.emptyInWindow(w) - 1 });
      offersOf.set(vid(v), r.offers || []);
      if (r.offers?.length) remember(v, r.offers); else looked.add(vid(v));
      seenEnchants(bookOffers(r.offers || [], nameOf, names).flatMap(o => o.enchants));
      if (r.status === "no-trade" || !r.offer) {
        result.noTrade++;
        if (!known) { const offered = bookOffers(r.offers || [], nameOf, names); say(`${label} sells ${offered.length ? offered.map(o => `${o.book} for ${o.price}`).join(", ") : "no enchanted books"}${r.status === "sold-out" ? " (sold out)" : ""}`, "info"); }
        return;
      }
      const t = chosen || state.get(books.key(wantedFor(r.offer, cfg.wanted, nameOf).w.name));
      worked = books.key(t.name);
      const book = books.bookLabel(books.storedEnchants(r.offer.out.raw, nameOf, names));
      result.bought += r.gained; result.spent += emBefore - inv.countInInventory(bot, "emerald"); result.booksUsed += bkBefore - inv.countInInventory(bot, "book");
      if (r.gained) { traded.add(vid(v)); result.villagers = traded.size; result.byBook[book] = (result.byBook[book] || 0) + r.gained; if (Number.isFinite(t.remaining)) t.remaining = Math.max(0, t.remaining - r.gained); if (Number.isFinite(t.free)) t.free = Math.max(0, t.free - r.gained); if (t.have != null) t.have += r.gained;
        const level = wantedFor(r.offer, cfg.wanted, nameOf, new Set([worked]))?.ench.level || 1;
        bought.push({ k: worked, ones: r.gained * N.units(level), stored: 0 });
        if (step !== N.FILL) N.cover(t.need[step], level, r.gained); }
      if (["done", "sold-out"].includes(r.status)) result.soldOut++;
      if (r.status === "ignored") result.failed++;
      say(`${label}: bought ${r.gained} ${book} at ${r.offer.price} emeralds; ${r.status === "no-input" ? "out of emeralds or books" : r.status === "done" && step !== N.FILL && !N.isOpen(t.need[step]) ? "that's all of it" : r.status === "done" && step === N.FILL && Number.isFinite(t.remaining) && t.remaining <= 0 ? (toChests ? `that's enough for the "${t.name}" chest` : `that's enough to reach ${cfg.storageKeep} in storage`) : r.message || r.status}`, r.status === "ignored" ? "alert" : "info");
      if (r.status === "no-input") {
        if (inv.countInInventory(bot, "emerald") < r.offer.price) stop = "out of emeralds";
        else if (r.offer.in2 && inv.countInInventory(bot, "book") < r.offer.in2.count) stop = "out of books";
      }
      if (r.status === "full") { stop = null; fullBag = r.gained > 0; }   // buyFor puts the books away and comes back
    } catch (e) {
      if (e && e.name === "CancelledError") throw e;
      if (!bot.entity) throw e;
      offersOf.set(vid(v), offersOf.get(vid(v)) || []);
      result.failed++; problem(`${label}: ${e.message}`);
    }
    return worked;
  }
  // Buy for these targets from every villager that may sell them, nearest first.
  // List order wins (emeralds and books may run out): the first enchantment still needed goes
  // to the nearest librarian known to sell it; a librarian not seen yet this run is looked at
  // first (offers only, nothing bought). One window per enchantment, so a librarian selling
  // Mending and Looting sells both.
  async function peek(v) {
    check();
    result.visited++;
    try {
      // Back to the hall first when a trip (emeralds, putting books away) took the bot out of
      // sight of the villagers: from the storage they're all "gone" (2026-12-20, 12 of 12).
      if (cfg.hallSpot && bot.entity.position.distanceTo(new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z)) > 24) {
        const h = cfg.hallSpot;
        try { await walk(new goals.GoalNear(h.x, h.y, h.z, 2), "the villager hall", Math.max(60000, bot.entity.position.distanceTo(new Vec3(h.x, h.y, h.z)) * 1500)); } catch {}
      }
      v.entity = (await villagers.approach(bot, v.entity, { goals, walk })) || v.entity;   // the villager may have been sent again (new entity)
      const { window: w, offers } = await villagers.openMerchant(bot, v.entity, { alsoHold: hold });
      inv.closeWin(bot, w); await pace(bot, "window", 300);
      offersOf.set(vid(v), offers || []);
      if (offers?.length) remember(v, offers); else looked.add(vid(v));
      const offered = bookOffers(offers || [], nameOf, names);
      seenEnchants(offered.flatMap(o => o.enchants));
      if (!(offers || []).some(x => wantedFor(x, cfg.wanted, nameOf))) {
        result.noTrade++;
        say(`librarian at ${fmt(v.entity.position)} sells ${offered.length ? offered.map(o => `${o.book} for ${o.price}`).join(", ") : "no enchanted books"}; nothing on your list at your price`, "info");
      }
    } catch (e) {
      if (e && e.name === "CancelledError") throw e;
      if (!bot.entity) throw e;
      offersOf.set(vid(v), []);
      if (e?.code !== "NO_TRADES") { result.failed++; problem(`librarian at ${fmt(v.entity.position)}: ${e.message}`); }
    }
  }
  const sellsNow = (v, k) => (offersOf.get(vid(v)) || []).some(x => !villagers.soldOut(x) && x.price <= spare() && wantedFor(x, cfg.wanted, nameOf, new Set([k])));
  async function buyFor(keys) {
    const tried = new Set();   // "villager|enchantment" windows done this round
    for (;;) {
      check();
      if (stop) return;
      // A kit that started waiting meanwhile goes first.
      if (step !== N.KITS && kitsWait().length) return "kits";
      if (spare() <= 0) return "kept";
      const open = [...keys].filter(k => wants(state.get(k)) > 0);
      const me = bot.entity.position;
      const nearest = a => a.sort((x, y) => x.entity.position.distanceTo(me) - y.entity.position.distanceTo(me))[0];
      let acted = false;
      for (const k of open) {
        const seller = nearest(rerolled.free(bot, list).filter(v => offersOf.has(vid(v)) && !tried.has(`${vid(v)}|${k}`) && sellsNow(v, k)));
        if (seller) { tried.add(`${vid(seller)}|${k}`); await visit(seller, new Set([k])); acted = true;
          // 1.4.39: after a full bag back to the same librarian for the rest.
          if (fullBag && !stop && wants(state.get(k)) > 0) { fullBag = false; await storeBooks(); tried.delete(`${vid(seller)}|${k}`); }
          break; }
        const unseen = nearest(rerolled.free(bot, list).filter(v => !offersOf.has(vid(v))));
        if (unseen) { await peek(unseen); acted = true; break; }
      }
      if (!acted) return;
    }
  }
  const sellerCount = k => list.filter(v => (offersOf.get(vid(v)) || []).some(x => wantedFor(x, cfg.wanted, nameOf, new Set([k])))).length;

  const goalText = t => toChests ? `for ${cfg.fillPercent}% of the chest` : `to have ${cfg.storageKeep} in storage (has ${t.have})`;
  let kept = false;   // the emeralds left are kept (for kits, or under the floor)
  const notNow = t => { const n = sellerCount(t.k); return n && (kept || spare() < t.w.maxPrice && list.some(v => (offersOf.get(vid(v)) || []).some(x => !villagers.soldOut(x) && x.price > spare() && wantedFor(x, cfg.wanted, nameOf, new Set([t.k]))))) ? "the emeralds left are kept" : n ? `the ${plural(n, "librarian")} selling it ${n === 1 ? "is" : "are"} sold out for now` : "no librarian sells it (at your level and price)"; };
  // Kits' books still to get. At most three rounds for each: when kits don't see the books, buying more doesn't help.
  const kitsWait = () => { refreshKits(); return [...state.values()].filter(t => !t.noChest && t.rounds < 3 && t.free !== 0 && N.isOpen(t.need[N.KITS])); };
  const keptSay = () => { if (!kept) say(step === N.KITS ? "stopped buying: the emeralds left are under the floor" : "the emeralds left are kept for kits; no other books now", "info"); kept = true; };
  // One step of the order in needs.js for these enchantments. "kits": stopped, because kits wait for something.
  async function buyStep(which, targets) {
    step = which;
    if (spare() <= 0) { keptSay(); return "kept"; }
    const group = [];
    for (const t of targets) {
      check();
      if (t.noChest || t.free == null && !(await checkChest(t))) continue;
      if (wants(t) > 0) group.push(t); else say(`${t.name}: ${N.LABEL[which]} it, but its chest has no room`, "info");
    }
    if (!group.length) return null;
    say(`${N.LABEL[which]}: ${group.map(t => `${t.name} (${which === N.LATER && t.need[which].books ? plural(t.need[which].books, "book") : `${t.need[which].ones} in level I books`})`).join(", ")}`, "info");
    const r = await buyFor(new Set(group.map(t => t.k)));
    await storeBooks();
    if (r === "kept") keptSay();
    if (r) return r;
    for (const t of group) if (!stop && wants(t) > 0) { t.why = notNow(t); if (which === N.KITS) t.rounds = 3; say(`${t.name}: ${t.why}; moving on`, "info"); }
    return null;
  }
  const kitsFirst = async () => { for (let l; !stop && (l = kitsWait()).length;) { for (const t of l) t.rounds++; await buyStep(N.KITS, l); } };
  await kitsFirst();
  for (const which of [N.ANVIL, N.LATER]) {
    for (let l; !stop && (l = [...state.values()].filter(t => N.isOpen(t.need[which]))).length;) { if (await buyStep(which, l) !== "kits") break; await kitsFirst(); }
  }
  // Then the chests to their goal: down the list, cfg.perRun enchantments at a time (0 = all together),
  // those somebody waited for first.
  const order = [...state.values()].filter(t => t.fillIt).sort((a, b) => b.rush - a.rush);
  const perRun = cfg.perRun > 0 ? cfg.perRun : Math.max(1, order.length);
  step = N.FILL;
  if (order.length && !stop && spare() <= 0) keptSay();
  for (let i = 0; i < order.length && !stop && spare(N.FILL) > 0;) {
    const group = [];
    while (i < order.length && group.length < perRun) {
      check();
      const t = order[i++];
      const rem = await remainingOf(t);
      if (rem <= 0) { if (t.why) say(`${t.name}: ${t.why}; next on the list`, "info"); continue; }
      group.push(t);
    }
    if (!group.length) continue;   // i moved on: the next group, or the end
    for (;;) {
      step = N.FILL;
      say(`buying ${group.map(t => `${t.name} (need ${t.remaining} more ${goalText(t)})`).join(", ")}`, "info");
      const r = await buyFor(new Set(group.map(t => t.k)));
      await storeBooks();
      if (r === "kept") keptSay();
      if (r !== "kits") break;
      await kitsFirst(); if (stop) break;
    }
    for (const t of group) {
      if (t.remaining <= 0) { t.done = true; t.why = toChests ? `chest reached ${cfg.fillPercent}%` : `storage reached ${cfg.storageKeep}`; continue; }
      if (stop) break;
      t.why = notNow(t);
      say(`${t.name}: ${t.why}; moving on`, "info");
    }
  }

  // 3. Books away, leftovers back.
  await storeBooks();
  if (stop === "out of books") askCrafting("book", cfg.craftBooks || 64, "ran out of books during the visits");
  // Anvil rush: the next run comes within a minute, so the emeralds and books stay along.
  if (opts.keepSupplies) { say("keeping the emeralds and books for the next rush run", "info"); await mergeStacks(); }
  else if (cfg.returnLeftovers !== false) {
    if (inv.countInInventory(bot, "emerald")) { say("putting the leftover emeralds back", "info"); await putAway("emeralds", i => i.name === "emerald", cfg.emeraldSource, cfg.emeraldChestName, cfg.emeraldChest); }
    if (inv.countInInventory(bot, "book")) { say("putting the leftover books back", "info"); await putAway("books", i => i.name === "book", cfg.bookSource, cfg.bookChestName, cfg.bookChest); }
  }
  result.finished = Date.now();
  result.targets = [...state.values()].map(t => ({ name: t.name, fill: t.fill || null, have: t.have, done: t.done || t.remaining === 0, why: t.why || "" }));
  const kinds = Object.entries(result.byBook).map(([k, n]) => `${n} ${k}`).join(", ");
  result.message = `bought ${plural(result.bought, "book")}${kinds ? ` (${kinds})` : ""} for ${result.spent} emeralds from ${plural(result.villagers, "librarian")}; ${result.stored} stored${waiting ? `; ${waiting} still being rerolled` : ""}${stop ? `; stopped: ${stop}` : ""}${result.failed ? `; ${result.failed} failed` : ""}${result.crafting.length ? `; asked crafting for ${result.crafting.join(", ")}` : ""}`;
  return result;
}

// Look at every librarian near the bot and list the books they sell (buys nothing).
async function scan({ bot, cfg, goals, walk, fence, store, say = () => {}, check = () => {}, nameOf = books.enchantNamer() }) {
  const hall = cfg.hallSpot ? new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z) : null;
  const list = rerolled.free(bot, villagers.findVillagers(bot, { center: hall || bot.entity.position, radius: cfg.searchRadius, profession: "librarian" })).slice(0, cfg.maxVillagers);
  fence?.grow(list.map(v => v.entity.position));
  const names = cfg.wanted.map(w => w.name);
  const out = [];
  for (const v of list) {
    check(); if (rerolled.busy(bot, v)) continue;
    const at = fmt(v.entity.position);
    try {
      // Back to the hall first when a trip (emeralds, putting books away) took the bot out of
      // sight of the villagers: from the storage they're all "gone" (2026-12-20, 12 of 12).
      if (cfg.hallSpot && bot.entity.position.distanceTo(new Vec3(cfg.hallSpot.x, cfg.hallSpot.y, cfg.hallSpot.z)) > 24) {
        const h = cfg.hallSpot;
        try { await walk(new goals.GoalNear(h.x, h.y, h.z, 2), "the villager hall", Math.max(60000, bot.entity.position.distanceTo(new Vec3(h.x, h.y, h.z)) * 1500)); } catch {}
      }
      v.entity = (await villagers.approach(bot, v.entity, { goals, walk })) || v.entity;   // the villager may have been sent again (new entity)
      const { window: w, offers } = await villagers.openMerchant(bot, v.entity, { alsoHold: i => i.name === "emerald" || i.name === "book" });
      inv.closeWin(bot, w); await wait(300);
      const b = bookOffers(offers, nameOf, names).map(o => ({ ...o, wanted: !!cfg.wanted.find(w => o.enchants.some(e => books.key(e.name) === books.key(w.name) && e.level >= w.minLevel) && o.price <= w.maxPrice) }));
      try { store?.addSeen?.(b.flatMap(o => o.enchants)); } catch {}
      out.push({ at, books: b });
      say(`${at}: ${b.length ? b.map(o => `${o.book} for ${o.price} (${o.left} left)`).join(", ") : "no enchanted books"}`, "info");
    } catch (e) {
      if (e?.name === "CancelledError") throw e;
      if (e?.code === "NO_TRADES") { out.push({ at, books: [], note: "sold out of everything" }); continue; }
      out.push({ at, error: e.message });
    }
  }
  return { finished: Date.now(), librarians: out };
}
module.exports = { runCycle, scan, wantedFor, goalSlots, noLibrarians, walkToHall, lookAgain };
