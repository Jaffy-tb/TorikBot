// The auto anvil job on one bot: works down the order list (an enchantment and a level, e.g.
// Fortune VI). For each book it:
//   1. looks for books of that enchantment: what it carries, the chest named after the
//      enchantment (the librarian's chests, in the villager hall) and the storage network,
//      and plans which ones to use (fewest combines; plan.js),
//   2. takes them (as many as fit; big orders go in batches),
//   3. combines pairs in the anvil, lowest level first, farming XP with the XP farm plugin up
//      to exactly the price of the next combine (spending levels from a low level costs the
//      fewest XP points, so it never farms more than the next combine needs),
//   4. places a new anvil when the old one breaks (it carries spares, takes more from storage,
//      and asks the crafting plugin to craft some when storage has none),
//   5. puts the finished book into the chest the owner picked or into storage (the dumpchest).
// Books it took but didn't use go back to the enchantment's chest (or the dumpchest).
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const plan = require("./plan");
const anvilOps = require("./anvil");
const books = () => lib("trade").books;
const tradeChests = () => lib("trade").chests;
const inv = () => lib("trade").inventory;
const fmt = p => `${p.x}, ${p.y}, ${p.z}`;
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const roman = n => ROMAN[n] || String(n);
const cancelled = () => Object.assign(new Error("Stopped"), { name: "CancelledError" });
// Something outside the order stopped it (TorikBot restarting, the bot leaving, the XP farm
// stopped): the order goes back to the queue with its books in hand and carries on later.
const interrupted = why => Object.assign(new Error(why), { name: "InterruptedError" });

function createRunner({ bot, id, store, goals, walk, notify = () => {}, log = () => {}, online = () => true, lentTo = () => null,
  shared = () => globalThis.TorikBotShared || {}, napScale = 1, now = Date.now, onIdle = () => {}, onBusy = async () => {} }) {
  let active = false, wake = null, farming = null;
  const state = { status: "starting", detail: "", order: null, plan: null, combines: 0, levelsSpent: 0, anvilsPlaced: 0, since: now(), farmTo: null, problems: [] };
  let lastNote = "";
  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Auto anvil: ${detail || status}`, kind); }
    if (kind === "alert") log("warn", `Auto anvil: ${detail}`);
    else if (kind) log("info", `Auto anvil: ${detail}`);
  }
  const say = (text, kind = "info") => set(state.status, text, kind);
  const check = () => {
    if (!active) throw cancelled();
    if (!online() || !bot.entity) throw interrupted("the bot left the game");
    if (shared().combat?.isEscaping?.(id)) throw interrupted("Combat & safety is escaping from a player");
  };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); if (wake === done) wake = null; res(); } wake = done; });

  // ---- Books ----
  const nameOf = () => books().enchantNamer(store.registry() || undefined);
  // The enchantment on a book, when it is the only one and it's the order's: { level, rc } or null.
  function only(item, order) {
    if (item?.name !== "enchanted_book") return null;
    const list = books().storedEnchants(item, nameOf(), [order.name]);
    if (list.length !== 1 || books().key(list[0].name) !== books().key(order.name)) return null;
    return { level: list[0].level, rc: books().repairCost(item), id: list[0].id };
  }
  // Books of the order's enchantment the bot carries. With a window open, Mineflayer only
  // updates the window's player slots (bot.inventory catches up when it closes), so read
  // those: slot = the window slot then, else the inventory slot.
  // Output "keep" (makeOn): finished books of the target level stay in the inventory and belong
  // to the caller, so they never count as this order's next book (kits 2026-12-16: asked for 3
  // Protection VI, it made one and counted it three times).
  let kept = 0;
  function carried(order, w = null) {
    const out = [];
    if (w) { for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const e = only(w.slots[s], order); if (e) out.push({ ...e, source: "inventory", slot: s }); } }
    else for (const i of bot.inventory.items()) { const e = only(i, order); if (e) out.push({ ...e, source: "inventory", slot: i.slot }); }
    let hide = kept;
    return hide ? out.filter(b => !(b.level === order.level && hide-- > 0)) : out;
  }
  const freeSlots = () => inv().emptyInventorySlots(bot);

  // The chest named after the enchantment ("Fortune"): the librarian's chests in the villager hall.
  const chestSpots = name => tradeChests().namedSpots(store.db, name, { ...store.librarianFound(), ...store.found() });
  const chestOpts = name => ({ goals, walk, say, check, name, known: chestSpots(name), remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
  async function nearHall(order) {
    // No known spot for the chest: go to the librarian's hall first, then look around there.
    if (chestSpots(order.name).length) return;
    const hall = store.librarian()?.hallSpot;
    if (!hall || bot.entity.position.distanceTo(new Vec3(hall.x, hall.y, hall.z)) < 12) return;
    say(`walking to the villager hall at ${fmt(hall)} to find the "${order.name}" chest`);
    try { await walk(new goals.GoalNear(hall.x, hall.y, hall.z, 2), "the villager hall", 120000); } catch (e) { say(`couldn't walk to the villager hall: ${e.message}`, "alert"); }
  }
  // The enchantment's books in its open chest window, kept as the chest's last-seen contents.
  // 1.2.17: kept again after every take and every put, not only when it looked before taking.
  // combineReady (the gathering bots' "is a combining trip worth it?") and kits count these, and
  // they counted books another bot had just taken: trips that ended "not enough Fortune books yet"
  // (the Gathering 2.0.2 author spotted it).
  function seeChest(order, w) {
    const list = [];
    for (let s = 0; s < w.inventoryStart; s++) { const e = only(w.slots[s], order); if (e) list.push({ level: e.level, rc: e.rc, source: "chest" }); }
    store.setChestSeen(books().key(order.name), { name: order.name, books: list, at: now() });
    return list;
  }
  // Open the enchantment's chest and note its books. false when there's no such chest.
  async function surveyChest(order) {
    if (!store.config().useChest) return [];
    await nearHall(order);
    let list = null;
    const r = await tradeChests().withNamedChest(bot, chestOpts(order.name), async w => {
      list = seeChest(order, w);
      return { done: true };
    });
    if (!r.found) { problem(`no chest named "${order.name}" found${r.problems.length ? ` (${r.problems.slice(0, 2).join("; ")})` : ""}; using storage only`); return []; }
    return list;
  }
  function storageList(order) {
    if (!store.config().useStorage || !shared().storage?.reportContents) return [];
    const out = [];
    for (const row of store.storageBooks()) { const e = only({ ...row, name: "enchanted_book" }, order); if (e) for (let i = 0; i < (row.count || 1); i++) out.push({ level: e.level, rc: e.rc, source: "storage", chest: row.chest }); }
    return out;
  }
  // Take books of these levels ({ level: n }) from the enchantment's chest / storage.
  const pickFor = (order, quota) => item => { const e = only(item, order); if (!e || !(quota[e.level] > 0)) return false; quota[e.level]--; return true; };
  // The owner (2026-12-15): tell the librarian bot (through the controller) which books were taken
  // and from where, so it restocks that enchantment's chest right away.
  function reportTaken(order, before, quota, got, from) {
    if (!got) return;
    const levels = {};
    for (const [l, n] of Object.entries(before)) { const t = n - (quota[l] || 0); if (t > 0) levels[l] = t; }
    const event = { enchant: order.name, levels, count: got, from, by: id, at: now() };
    try {
      const sh = shared();
      if (sh.controller?.tell) sh.controller.tell("book-taken", event);
      else sh.librarian?.bookTaken?.(event);
    } catch (e) { log("warn", `couldn't tell the librarian about the taken books: ${e.message}`); }
  }
  async function takeFromChest(order, quota, keepFree) {
    let got = 0;
    const before = { ...quota };
    const r = await tradeChests().withNamedChest(bot, chestOpts(order.name), async w => {
      const want = Object.values(quota).reduce((a, b) => a + b, 0);
      got += await inv().takeFromChest(bot, w, "enchanted_book", { keepFree, check, max: want, pick: pickFor(order, quota) });
      if (store.config().useChest) seeChest(order, w);   // 1.2.17: what is left in it
      return { done: true };
    });
    if (r.problems.length && !got) problem(`couldn't take books from "${order.name}": ${r.problems.slice(0, 2).join("; ")}`);
    reportTaken(order, before, quota, got, r.found ? { kind: "chest", name: order.name, x: r.found.x, y: r.found.y, z: r.found.z } : { kind: "chest", name: order.name });
    return got;
  }
  async function takeFromStorage(order, quota, rows, keepFree) {
    const api = shared().storage;
    const want = Object.values(quota).reduce((a, b) => a + b, 0);
    const levels = new Set(Object.keys(quota).filter(k => quota[k] > 0).map(Number));
    const chests = [...new Map(rows.filter(r => levels.has(r.level)).map(r => [r.chest.id, r.chest])).values()];
    const before = { ...quota };
    const r = await tradeChests().takeFromNetwork(bot, { api, item: "enchanted_book", need: want, pick: pickFor(order, quota), chests, goals, walk, say, check, by: "anvil", keepFree });
    for (const p of r.problems) problem(p);
    reportTaken(order, before, quota, r.got, { kind: "storage" });
    return r.got;
  }
  function problem(text) { if (!state.problems.includes(text)) state.problems.push(text); say(text, "alert"); }

  // 1.2.10: books of the order's enchantment packed in shulker boxes in storage (e.g. 81
  // Sharpness IV) were never counted, so the order waited on the librarian for books it had.
  // When short, ask the storage bot to unpack the boxes holding usable books (at most once
  // per 30 min per enchantment); the next round sees them loose.
  const unpackAsked = new Map();
  async function unpackBoxed(order) {
    const api = shared().storage, k = books().key(order.name);
    if (!api?.unpack || !api.boxedSources || now() - (unpackAsked.get(k) || 0) < 1800000) return false;
    let rows = []; try { rows = api.boxedSources("enchanted_book", { plain: false }) || []; } catch { return false; }
    const keys = new Set(); let n = 0;
    for (const r of rows) { if (!r.desc) continue; const e = only({ ...r.desc, name: "enchanted_book" }, order); if (e && e.level <= order.level) { keys.add(`${r.chest.id}:${r.slot}`); n += r.count || 1; } }
    if (!keys.size) return false;
    unpackAsked.set(k, now());
    say(`${n} ${order.name} book${n === 1 ? "" : "s"} are packed in ${keys.size} shulker box${keys.size === 1 ? "" : "es"}: asking the storage bot to unpack them`);
    try {
      const u = api.unpack("enchanted_book", n, { plain: false, requester: "anvil", boxes: [...keys] });
      if (!u?.task) return false;
      const r = await u.wait(); check();
      if (r?.status !== "completed") { problem(`unpacking the ${order.name} books failed: ${r?.error || r?.status}`); return false; }
      return true;
    } catch (e) { if (e?.name === "CancelledError" || e?.interrupted) throw e; problem(`couldn't unpack the ${order.name} books: ${e.message}`); return false; }
  }
  // Make sure the books for one target book are in the inventory (or as many as fit).
  // Returns "ready" | "combine-first" | { short }.
  async function gatherBooks(order) {
    const c = store.config();
    for (let round = 0; round < 4; round++) {
      check();
      const mine = carried(order);
      if (mine.some(b => b.level === order.level)) return "ready";
      // 1.2.11: a finished book (the order's level) in the chest or storage is never "made" again:
      // each new Sharpness 15 order took the one finished book from storage, counted it as made
      // and put it back (6 "made" orders, 1 book). Only lower books are material.
      const inChest = (await surveyChest(order)).filter(b => b.level < order.level), inStorage = storageList(order).filter(b => b.level < order.level);
      const p = plan.planBooks([...mine, ...inChest, ...inStorage], order.level);
      state.plan = { byLevel: p.byLevel, combines: p.combines, short: p.short, have: { carried: mine.length, chest: inChest.length, storage: inStorage.length } };
      if (p.short) { if (await unpackBoxed(order)) continue; return { short: p.short }; }
      const fromChest = {}, fromStorage = {};
      let toTake = 0;
      for (const b of p.use) { if (b.source === "chest") { fromChest[b.level] = (fromChest[b.level] || 0) + 1; toTake++; } if (b.source === "storage") { fromStorage[b.level] = (fromStorage[b.level] || 0) + 1; toTake++; } }
      if (!toTake) return "ready";
      // Room: books don't stack. Lowest levels first, so they can be combined and make room.
      let room = freeSlots() - c.keepFree;
      if (room < 1) {
        if (plan.nextPair(carried(order), order.level)) return "combine-first";
        // A high target needs one book of each level at once (V, IV, III + the next III):
        // dip into the kept-free slots, down to one, rather than stop.
        room = freeSlots() - 1;
        if (room < 1) throw new Error(`no room in the inventory for more books (${freeSlots()} free): make room in the bot's inventory`);
        say(`inventory nearly full: using ${room} of the ${c.keepFree} slots it keeps free`);
      }
      const limit = (q) => { const out = {}; for (const k of Object.keys(q).map(Number).sort((a, b) => a - b)) { const n = Math.min(q[k], room); if (n > 0) { out[k] = n; room -= n; } } return out; };
      const qc = limit(fromChest), qs = limit(fromStorage);
      const total = n => Object.values(n).reduce((a, b) => a + b, 0);
      const wantNow = total(qc) + total(qs);
      say(`taking ${wantNow} ${order.name} book${wantNow === 1 ? "" : "s"} (${[...Object.entries(qc).map(([k, n]) => `${n}x ${roman(+k)} from the chest`), ...Object.entries(qs).map(([k, n]) => `${n}x ${roman(+k)} from storage`)].join(", ")})${wantNow < toTake ? `; ${toTake - wantNow} more after combining to make room` : ""}`);
      let got = 0;
      const keep = Math.max(1, freeSlots() - wantNow);   // the slots left free after taking these
      if (total(qc)) got += await takeFromChest(order, qc, keep);
      if (total(qs)) got += await takeFromStorage(order, qs, inStorage, keep);
      if (wantNow < toTake) return "combine-first";
      if (got >= wantNow) return "ready";
      say(`got ${got} of ${wantNow} books; looking again`);
    }
    throw new Error("couldn't get the planned books after 4 tries");
  }

  // ---- Anvils ----
  const anvilPos = () => { const a = store.config().anvil; return a && new Vec3(a.x, a.y, a.z); };
  // Anvils carried, by count (they stack: one stack of 16 is 16 anvils, not 1).
  const anvilItems = () => bot.inventory.items().filter(i => anvilOps.ANVILS.includes(i.name)).reduce((t, i) => t + (i.count || 1), 0);
  async function fetchAnvils(n) {
    const api = shared().storage;
    let got = 0;
    if (api?.reportContents) for (const item of anvilOps.ANVILS) {
      if (got >= n) break;
      let stock = 0; try { stock = api.stock(item); } catch {}
      if (stock <= 0) continue;
      // 1.2.16: exact, never the whole stack: a gathering bot that needed 1 anvil walked off with a
      // stack of 16, and the next bot found none and asked crafting for 16 more (48 made in 40 min).
      const r = await tradeChests().takeFromNetwork(bot, { api, item, need: n - got, goals, walk, say, check, by: "anvil", keepFree: 1, exact: true });
      for (const p of r.problems) problem(p);
      got += r.got;
    }
    if (got) say(`took ${got} anvil${got === 1 ? "" : "s"} from storage`);
    return got;
  }
  // No anvils in storage: ask the crafting plugin, and wait for them when it has none at all.
  async function craftAnvils(waitForThem) {
    const c = store.config(), api = shared().crafting;
    if (!api?.request) { problem("no anvils in storage, and the crafting plugin (1.4.1 or newer) isn't running to make some"); return 0; }
    let ask = store.craftAsk(), o = null;
    try { o = ask && api.orderStatus?.(ask.orderId); } catch {}
    if (!o || ["done", "failed", "cancelled"].includes(o.status)) {
      if (o?.status === "failed" && now() - ask.at < 30 * 60000) { problem(`crafting order #${ask.orderId} for anvils failed (${o.message || "no reason given"}); asking again after 30 minutes`); return 0; }
      try { const r = api.request("anvil", c.craftAnvils, { requester: "anvil" }); ask = { orderId: r.id, at: now() }; store.setCraftAsk(ask); say(`no anvils in storage: asked crafting for ${c.craftAnvils} (order #${r.id})`, "info"); }
      catch (e) { problem(`couldn't ask crafting for anvils: ${e.message}`); return 0; }
    }
    if (!waitForThem) return 0;
    const end = now() + c.craftWaitMinutes * 60000; let doneAt = null, lastSay = 0;
    const waitFarm = farmWhileWaiting(c, `waiting for crafting order #${ask.orderId}`);
    try {
    while (now() < end) {
      check();
      try { o = api.orderStatus?.(ask.orderId) || null; } catch { o = null; }
      if (!o || ["failed", "cancelled"].includes(o.status)) { problem(`crafting order #${ask.orderId} for anvils ${o ? o.status : "is gone"}${o?.message ? `: ${o.message}` : ""}`); return 0; }
      if (o.status === "done") {
        doneAt = doneAt || now();
        let stock = 0; try { stock = shared().storage?.stock?.("anvil") || 0; } catch {}
        if (stock > 0) return fetchAnvils(Math.max(1, c.spareAnvils));
        if (now() - doneAt > 15 * 60000) { problem(`crafting order #${ask.orderId} is done, but no anvils reached the storage chests within 15 minutes`); return 0; }
      }
      if (now() - lastSay > 60000) { lastSay = now(); set(waitFarm.on() ? "farming XP" : "waiting", `waiting for crafting order #${ask.orderId}: ${o.status === "done" ? "done, waiting for the storage bot to sort the anvils" : `${o.made || 0}/${o.count} anvils (${o.status})`}${waitFarm.on() ? `; farming XP meanwhile, up to level ${waitFarm.level} (now ${bot.experience?.level ?? 0})` : ""}`); }
      await nap(5000);
    }
    } finally { waitFarm.stop(); }
    problem(`gave up waiting for crafted anvils after ${c.craftWaitMinutes} minutes`);
    return 0;
  }
  // Carry `spareAnvils` (at least one when `need`): storage first, then crafting.
  async function stockAnvils(need) {
    const want = Math.max(need ? 1 : 0, store.config().spareAnvils);
    if (anvilItems() >= want) return true;
    await fetchAnvils(want - anvilItems());
    if (anvilItems() >= (need ? 1 : want)) return true;
    await craftAnvils(need && !anvilItems());
    return anvilItems() >= (need ? 1 : 0);
  }
  // The anvil is there, or a new one is placed. Throws when it can't.
  async function ensureAnvil() {
    const p = anvilPos();
    await goNear(p);
    if (anvilOps.isAnvil(bot.blockAt(p))) return;
    const b = bot.blockAt(p);
    if (!b) throw new Error(`the anvil spot ${fmt(p)} isn't loaded`);
    say(`no anvil at ${fmt(p)} (it broke?); placing a new one`, "info");
    if (!anvilItems() && !(await stockAnvils(true))) throw new Error("no anvil to place (none carried, none in storage, crafting didn't make one)");
    await goNear(p);
    await anvilOps.placeAnvil(bot, p, { goals, walk, say, check });
    state.anvilsPlaced++;
    say(`placed a new anvil at ${fmt(p)}`, "info");
  }
  // Walk back to the anvil (return command when it's far, like the XP farm).
  async function goNear(p) {
    const c = store.config();
    const d = bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5));
    if (d <= 4) return;
    if (d > 200 && c.anvilReturnCommand) {
      say(`going back to the anvil with ${c.anvilReturnCommand}`);
      try { await lib("teleport").teleportStill(bot, c.anvilReturnCommand, { waitMs: (c.returnWaitSeconds || 10) * 1000 + 15000, say, interrupted: () => !active }); } catch (e) { say(`${c.anvilReturnCommand}: ${e.message}`, "alert"); }
    }
    set(state.status, `walking to the anvil at ${fmt(p)}`);
    await walk(new goals.GoalNear(p.x, p.y, p.z, 3), "the anvil", Math.max(60000, d * 1500));
  }

  // Combat's Kill Aura while the anvil job is on:
  //   at the anvil and chests: off (the owner, 2026-12-14: leftover silverfish had it swinging and
  //     turning its head while it tried to open the anvil),
  //   everywhere else (farming, waiting, idle): silverfish ONLY, never a Defend chase. The owner: the
  //     bot's own Kill Aura killed the zombie that keeps the armadillos scared, and the farm broke.
  //     This override never turns Kill Aura on; the XP farm does that at its stand spot.
  // While the XP farm is farming on this bot (for us or as its own job), the anvil's override is
  // GONE: the XP farm sets its own rules (silverfish only, or the mob grinder's list / Y level /
  // protected names, and Kill Aura off whenever it isn't killing). The owner (2026-12-15): with the
  // anvil's silverfish-only rule still on top, a grinder farm never got a single swing.
  // Combat merges overrides in insertion order, so ours must never sit on top of the farm's.
  let calmed = null;
  function calm(mode) {   // "anvil" | "farm" (the XP farm decides) | "idle" | null (stop)
    const c = shared().combat;
    if (!c?.setOverride) return;
    if (mode === "idle" && shared().xpfarm?.isFarming?.(id)) mode = "farm";
    if (calmed === mode) return;
    if (mode === "anvil") c.setOverride(id, "anvil", { killAura: false, auraDefend: false });
    else if (mode === "idle") c.setOverride(id, "anvil", { auraOnly: ["silverfish"], auraDefend: false, auraNoSweep: true });
    else c.clearOverride?.(id, "anvil");
    calmed = mode;
  }

  // ---- XP ----
  async function farmTo(level, why) {
    // 1.2.13: gathering bots combine with the XP they already have and never go to the XP farm.
    if (store.config().noFarm) throw Object.assign(new Error(`needs XP level ${level} for ${why} (has ${bot.experience?.level ?? 0})`), { needLevel: level });
    const xp = shared().xpfarm;
    if (!xp?.farmTo) throw new Error(`needs XP level ${level} (has ${bot.experience?.level ?? 0}) and the XP farm plugin (1.0.7 or newer) isn't running`);
    const missing = xp.ready?.(id);
    if (missing) throw new Error(`needs XP level ${level} for ${why}, and the XP farm isn't set up for this bot: ${missing}`);
    state.farmTo = level;
    set("farming XP", `farming XP to level ${level} for ${why} (now ${bot.experience?.level ?? 0})`, "info");
    calm("farm");
    farming = xp.farmTo(id, level, { owner: "Auto anvil" });
    try { await farming.done; }
    catch (e) { check(); throw interrupted(`the XP farm stopped (${e.message})`); }   // never a reason to fail the order
    finally { farming = null; state.farmTo = null; if (active) calm("anvil"); }
    check();
  }

  // The owner (2026-12-14): while it waits for crafted anvils it farms XP instead of standing around.
  // Up to waitFarmLevel (default 30: past 30 every level costs far more XP, and combines spend
  // levels, so farming higher wastes XP). Runs in the background; stop() ends it before the bot
  // walks off to fetch the anvils. A farm error only stops the farming, never the wait.
  function farmWhileWaiting(c, why) {
    const xp = shared().xpfarm, level = c.noFarm ? 0 : (c.waitFarmLevel || 0);
    const off = { on: () => false, level, stop() {} };
    if (!level || (bot.experience?.level ?? 0) >= level || !xp?.farmTo || xp.ready?.(id)) return off;
    let f;
    try { calm("farm"); f = xp.farmTo(id, level, { owner: "Auto anvil" }); } catch (e) { say(`couldn't farm XP while ${why}: ${e.message}`); if (active) calm("anvil"); return off; }
    farming = f; state.farmTo = level; let on = true;
    say(`${why}: farming XP up to level ${level} meanwhile`, "info");
    f.done.then(() => say(`reached XP level ${level} while ${why}`), e => { if (on && active) say(`XP farming while ${why} stopped: ${e.message}`); })
      .finally(() => { on = false; if (farming === f) { farming = null; state.farmTo = null; } if (active) calm("anvil"); });
    return { on: () => on, level, stop() { if (!on) return; on = false; try { f.stop(); } catch {} } };
  }

  // Auto eat (the owner 2026-12-14: the anvil bot starved): between steps, with no window open,
  // eat if hungry and take food close by when it carries none.
  let lastFeed = 0;
  async function feed() {
    const ae = shared().autoeat;
    if (!ae?.safePoint || bot.currentWindow || now() - lastFeed < 5000) return;
    lastFeed = now();
    try { await ae.safePoint(bot, { say: (t, kind) => notify(`Auto anvil: ${t}`, kind) }); } catch (e) { log("warn", `Auto anvil: auto eat: ${e.message}`); }
    check();
  }

  // ---- Combining ----
  // Combine pairs (lowest level first) until one book of the order's level is carried or
  // nothing pairs. Farms XP as needed. Returns true when the target book is carried.
  // Mineflayer copies a window's player slots into bot.inventory only when IT closes the window,
  // and only slots whose type or count changed.
  const syncInventory = w => anvilOps.syncInventory(bot, w, (lvl, m) => log(lvl, `Auto anvil: ${m}`));
  const describe = list => list.length ? list.map(b => `${roman(b.level)}${b.rc ? `/${b.rc}` : ""}`).join(", ") : "no books";
  let idleOpens = 0, idleWhy = "", closedInRow = 0, wrongInRow = 0;
  // Only for messages: vanilla's price, held down to the highest price this server's anvil has
  // shown for books vanilla prices higher (it caps prices, e.g. 30 for Sharpness X + X).
  const guessCost = (a, b, k) => plan.guessCost(a.id, k, a.rc, b.rc, store.learned());
  async function combineAll(order) {
    const c = store.config(), learned = () => store.learned(), key = books().key(order.name);
    for (let guard = 0; guard < 2000; guard++) {
      check();
      await feed();
      const mine = carried(order);
      if (mine.some(b => b.level === order.level)) return true;
      const pair = plan.nextPair(mine, order.level);
      if (!pair) return false;
      const [a, b] = pair, k = a.level;
      // 1.2.7 (the owner, 2026-12-17: "it says it needs 109 levels, in vanilla that's probably true but
      // not on this server"): it only farms ahead for a price the anvil has really shown. An
      // unknown price is read from the anvil first: the books go in, the server shows the price
      // (the bot doesn't need the levels for that), they come back out, and it farms to exactly that.
      const price = learned()[plan.costKey(key, k, a.rc, b.rc)] ?? null;
      if (price != null && c.maxCost > 0 && price > c.maxCost) throw new Error(`combining two ${order.name} ${roman(k)} costs ${price} levels, more than the most you allow (${c.maxCost})`);
      if (price != null && (bot.experience?.level ?? 0) < price) { await farmTo(price, `${order.name} ${roman(k)} + ${roman(k)}`); continue; }
      if (price == null && (bot.experience?.level ?? 0) < guessCost(a, b, k)) say(`the price of two ${order.name} ${roman(k)} isn't known yet (vanilla would ask about ${guessCost(a, b, k)}); putting them in the anvil to read it before farming`, "info");
      await ensureAnvil();
      // At the anvil: combine as long as the levels last (the price is read from the anvil).
      set("combining", `combining at the anvil (XP level ${bot.experience?.level ?? 0})`);
      const w = await anvilOps.openAnvil(bot, anvilPos(), { goals, walk, say });
      let needLevel = null, broke = false, did = false, closedWhy = null;
      const wanted = `${a.level}/${a.rc} + ${b.level}/${b.rc} (price ${price ?? "not known yet"}, level ${bot.experience?.level ?? 0})`;
      try {
        for (;;) {
          check();
          const now2 = carried(order, w);
          if (now2.some(x => x.level === order.level)) { did = true; break; }
          const pr = plan.nextPair(now2, order.level);
          if (!pr) { if (!did) idleWhy = `the anvil window shows ${describe(now2)} (no pair), the inventory showed ${describe(mine)}`; break; }
          const [x, y] = pr, lv = x.level;
          const known = learned()[plan.costKey(key, lv, x.rc, y.rc)] ?? null;
          if (known != null && (bot.experience?.level ?? 0) < known) {
            needLevel = known; did = true;
            say(`two ${order.name} ${roman(lv)} cost ${known} levels here (the anvil showed it before), has ${bot.experience?.level ?? 0}; farming first`);
            break;
          }
          did = true;
          say(known != null ? `combining two ${order.name} ${roman(lv)} (work ${x.rc}/${y.rc}; ${known} levels, have ${bot.experience?.level ?? 0})`
            : `putting two ${order.name} ${roman(lv)} in the anvil (work ${x.rc}/${y.rc}; price not known yet, reading it from the anvil; have ${bot.experience?.level ?? 0} levels)`);
          let r;
          try {
            r = await anvilOps.combine(bot, w, x.slot, y.slot, {
              expect: item => { const e = only(item, order); return !!e && e.level === lv + 1; }, level: () => bot.experience?.level ?? 0, maxCost: c.maxCost, check, say,
              log: (lvl, m) => log(lvl, m) });
          } catch (e) {
            // The owner (2026-12-16: "failed: the window closed"): the server (or another plugin) shut
            // the anvil window mid-click. Books in the inputs go back to the inventory on close,
            // so open the anvil again and carry on (the new window shows the real inventory).
            if (bot.currentWindow === w || e?.name === "CancelledError") throw e;
            closedWhy = `${e.message} while combining two ${order.name} ${roman(lv)}`;
            break;
          }
          // A server that hides the result while the bot can't pay still sends the price: that's
          // a level shortage, not books that don't combine.
          if (r.status === "no-result" && r.cost != null && r.cost > 0 && r.cost < 40 && (bot.experience?.level ?? 0) < r.cost) r = { ...r, status: "need-level" };
          if (r.cost != null && ["done", "need-level", "broke"].includes(r.status)) store.learn(plan.costKey(key, lv, x.rc, y.rc), r.cost);
          if (r.status === "need-level") log("info", `Auto anvil: the anvil shows ${r.cost} levels for two ${order.name} ${roman(lv)} (work ${x.rc}/${y.rc}; vanilla would ask about ${guessCost(x, y, lv)})`);
          if (r.status === "done" || r.status === "broke") {
            wrongInRow = 0;
            state.combines++; state.levelsSpent += r.cost || 0;
            log("info", `Auto anvil: ${order.name} ${roman(lv)} + ${roman(lv)} -> ${roman(lv + 1)} for ${r.cost} levels`);
            if (r.status === "broke") { broke = true; break; }
            continue;
          }
          if (r.status === "need-level") { needLevel = r.cost; say(`the anvil asks ${r.cost} levels for two ${order.name} ${roman(lv)}; has ${bot.experience?.level ?? 0}`); break; }
          if (r.status === "too-expensive") throw new Error(r.limit ? `the anvil asks ${r.cost} levels for two ${order.name} ${roman(lv)}, more than the most you allow (${r.limit})` : `the anvil says "Too Expensive!" for two ${order.name} ${roman(lv)}${r.cost != null ? ` (${r.cost} levels)` : ""}: this server's anvil limit stops it here`);
          // a test server swaps in the past-the-maximum result a moment after vanilla shows its
          // own (Protection IV + IV first reads as IV), so a wrong result is retried a few times
          // with a pause before it counts (kits 2026-12-16: it cost a 10-minute wait each time).
          if (r.status === "wrong-result" && wrongInRow < 3) {
            wrongInRow++;
            log("warn", `Auto anvil: the anvil first showed the wrong result for two ${order.name} ${roman(lv)}; trying again (${wrongInRow} of 3)`);
            await lib.pace(bot, "wait", 800 * wrongInRow);
            continue;
          }
          if (r.status === "wrong-result") throw new Error(`the anvil would make ${books().bookLabel(books().storedEnchants(r.result, nameOf(), [order.name]))} out of two ${order.name} ${roman(lv)}, not ${order.name} ${roman(lv + 1)}: books past the maximum don't combine on this anvil`);
          throw new Error(`the anvil showed no result for two ${order.name} ${roman(lv)} (they don't combine here?)`);
        }
      } finally {
        if (bot.currentWindow === w) { try { bot.closeWindow(w); } catch {} }
        // Always copy the window's player slots into bot.inventory: Mineflayer skips slots its
        // Item.equal calls "same" (type + count, components ignored), so a Fortune III that
        // became Fortune IV in the same slot stayed a III (the owner, 2026-12-14), and it doesn't copy
        // at all when the server closes the window (the anvil broke).
        syncInventory(w);
        await lib.pace(bot, "window", 300);
      }
      if (closedWhy) {
        closedInRow++;
        log("warn", `Auto anvil: the anvil window closed by itself (${closedWhy}); opening it again (${closedInRow} in a row)`);
        // Never a reason to fail the order: after 5 in a row it goes back to the queue and retries later.
        if (closedInRow >= 5) { closedInRow = 0; throw interrupted(`the anvil window kept closing by itself (${closedWhy})`); }
        await lib.pace(bot, "wait", 1500 * closedInRow);
        continue;
      }
      closedInRow = 0;
      // Opened the anvil and had nothing to do: the inventory and the window disagreed. Once is
      // the fix (closing re-reads the inventory); twice in a row means it would click forever
      // (the owner, 2026-12-14: swinging at the anvil over and over), so stop and say why.
      if (!did) {
        idleOpens++;
        log("warn", `Auto anvil: opened the anvil for ${wanted} but ${idleWhy}`);
        if (idleOpens >= 2) throw new Error(`opened the anvil twice with nothing to combine: ${idleWhy}`);
        await lib.pace(bot, "wait", 1500);
        continue;
      }
      idleOpens = 0;
      if (broke || !anvilOps.isAnvil(bot.blockAt(anvilPos()))) { say("the anvil broke", "info"); await stockAnvils(false).catch(e => problem(`couldn't get spare anvils: ${e.message}`)); }
      if (needLevel != null && (bot.experience?.level ?? 0) < needLevel) await farmTo(needLevel, `the next combine`);
    }
    throw new Error("too many combine rounds");
  }

  // ---- Output ----
  async function deliver(order) {
    // By what it is, not by slot: a chest window numbers the inventory slots differently.
    const c = store.config(), pick = i => only(i, order)?.level === order.level;
    if (c.output === "keep") { say(`keeping the ${order.name} ${roman(order.level)} book`); return; }   // makeOn: the caller uses it
    if (c.output === "chest") {
      say(`putting the ${order.name} ${roman(order.level)} book into the output chest at ${fmt(c.outputChest)}`);
      const r = await tradeChests().useChest(bot, c.outputChest, { goals, walk, say, label: `output chest at ${fmt(c.outputChest)}` }, w => inv().putIntoChest(bot, w, pick, { check }));
      if (!r.value) throw new Error(`the output chest at ${fmt(c.outputChest)} didn't take the book (full?)`);
      return;
    }
    const dump = tradeChests().dumpChestName(store.db);
    say(`putting the ${order.name} ${roman(order.level)} book into "${dump}" (the storage bot sorts it)`);
    const r = await tradeChests().depositNamed(bot, { goals, walk, say, check, name: dump, known: chestSpots(dump), pick, remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
    if (r.left) throw new Error(`the book didn't go into "${dump}"${r.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (full?)"}`);
  }
  // Books of the enchantment it carries but doesn't need go back to its chest (else the dumpchest).
  // Books of the enchantment it carries but doesn't need right now. Untouched books go back to
  // the enchantment's chest; books it already combined (work in progress, work penalty > 0)
  // go into storage (the owner: keep the librarian's chest free for new books). Either falls back
  // to the other. keepLevel: books of that level stay (making room mid-run).
  async function putBackBooks(order, { keepLevel = null, why = "putting the unused" } = {}) {
    const mine = i => { const e = only(i, order); return !!e && e.level < order.level && e.level !== keepLevel ? e : null; };
    if (!bot.inventory.items().some(mine)) return 0;
    const wip = i => (mine(i)?.rc || 0) > 0, fresh = i => !!mine(i) && !wip(i);
    const dump = tradeChests().dumpChestName(store.db);
    // 1.2.17: books that went into the enchantment's chest join its last-seen contents.
    const held = pick => { const m = new Map(); for (const i of bot.inventory.items()) { if (!pick(i)) continue; const e = only(i, order); if (!e) continue; const k = `${e.level}/${e.rc || 0}`; m.set(k, (m.get(k) || 0) + (i.count || 1)); } return m; };
    const toChest = async pick => {
      const was = held(pick);
      const r = await tradeChests().depositNamed(bot, { ...chestOpts(order.name), pick });
      const now_ = held(pick), k = books().key(order.name), seen = store.chestSeen()[k];
      const added = [];
      for (const [key, n] of was) { const [level, rc] = key.split("/").map(Number); for (let i = (now_.get(key) || 0); i < n; i++) added.push({ level, rc, source: "chest" }); }
      if (added.length) store.setChestSeen(k, { name: order.name, books: [...(seen?.books || []), ...added], at: now() });
      return r;
    };
    const toStorage = pick => tradeChests().depositNamed(bot, { goals, walk, say, check, name: dump, known: chestSpots(dump), pick, remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
    const canChest = store.config().useChest && chestSpots(order.name).length, canStorage = !!shared().storage;
    const before = bot.inventory.items().filter(mine).length;
    say(`${why} ${order.name} books away (combined ones into storage)`);
    if (bot.inventory.items().some(wip)) { if (canStorage) await toStorage(wip); else if (canChest) await toChest(wip); }
    if (bot.inventory.items().some(fresh)) { if (canChest) await toChest(fresh); if (canStorage && bot.inventory.items().some(fresh)) await toStorage(fresh); }
    const left = bot.inventory.items().filter(mine).length;
    if (left) problem(`${left} ${order.name} book${left === 1 ? "" : "s"} stay in the inventory (nowhere to put them)`);
    return before - left;
  }

  // Short of books: combine everything available as high as it goes (fewer, higher books make
  // room for new ones), taking books so they pair up, lowest level first; books in the way go
  // into storage when the inventory is full. Returns true if the target book got made after all.
  async function progress(order) {
    const T = order.level, c = store.config();
    let inChest = await surveyChest(order);
    for (let guard = 0; guard < 1000; guard++) {
      check();
      if (carried(order).some(b => b.level === T)) return true;
      if (plan.nextPair(carried(order), T)) { if (await combineAll(order)) return true; continue; }
      const mine = carried(order), inStorage = storageList(order);
      const next = plan.nextTake(mine, [...inChest, ...inStorage], T);
      if (!next) return false;
      const odd = mine.filter(b => b.level === next.level).length % 2;
      const pairUp = r => { let n = Math.min(next.n, r); if ((n + odd) % 2) n--; return n; };   // only take books that pair
      let n = pairUp(freeSlots() - c.keepFree);
      // No room for a pair: first the slots it keeps free (down to one), then books that don't
      // pair with this level go into storage (the owner: dump them, take them back later).
      if (n < 1) { n = pairUp(freeSlots() - 1); if (n >= 1) say(`inventory nearly full: using the slots it keeps free for ${n} ${order.name} ${roman(next.level)}`); }
      if (n < 1 && await putBackBooks(order, { keepLevel: next.level, why: "inventory full: putting the work-in-progress" })) { inChest = await surveyChest(order); n = pairUp(freeSlots() - 1); }
      if (n < 1 && await dumpJunk()) n = pairUp(freeSlots() - 1);
      if (n < 1) throw new Error(`no room in the inventory for two more books (${freeSlots()} free): make room in the bot's inventory`);
      const chestN = Math.min(n, inChest.filter(b => b.level === next.level).length), storeN = n - chestN;
      say(`short of books, so combining what there is: taking ${n} ${order.name} ${roman(next.level)}`);
      let got = 0;
      const keep = Math.max(1, freeSlots() - n);
      if (chestN) { const g = await takeFromChest(order, { [next.level]: chestN }, keep); got += g; let drop = g; inChest = inChest.filter(b => !(b.level === next.level && drop-- > 0)); }
      if (storeN) got += await takeFromStorage(order, { [next.level]: storeN }, inStorage, keep);
      if (!got) { problem(`couldn't take the ${order.name} ${roman(next.level)} books to combine`); return false; }
    }
    return false;
  }

  // Still no room: everything it doesn't need for the job (not gear, food, anvils or enchanted
  // books) goes into the dumpchest for the storage bot to sort. Returns how many stacks went.
  async function dumpJunk() {
    if (!shared().storage) return 0;
    const H = lib("hands"), keep = i => H.GEAR.test(i.name) || H.isPlainFood(bot, i) || anvilOps.ANVILS.includes(i.name) || i.name === "enchanted_book" || i.name === "totem_of_undying";
    const junk = i => !keep(i);
    const before = bot.inventory.items().filter(junk).length;
    if (!before) return 0;
    const dump = tradeChests().dumpChestName(store.db);
    say(`inventory full: putting ${before} stack${before === 1 ? "" : "s"} it doesn't need into "${dump}"`);
    const r = await tradeChests().depositNamed(bot, { goals, walk, say, check, name: dump, known: chestSpots(dump), pick: junk, remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
    return before - bot.inventory.items().filter(junk).length || (r.stored ? 1 : 0);
  }

  // ---- One order ----
  async function runOrder(order) {
    state.order = order.id; state.problems = [];
    calm("anvil");
    store.updateOrder(order.id, { status: "running", retryAt: null, message: "starting" });
    const tell = m => { store.updateOrder(order.id, { message: m }); };
    let made = order.made || 0, lostRounds = 0;
    kept = 0;
    if (store.config().output === "keep") kept = bot.inventory.items().filter(i => only(i, order)?.level === order.level).length;
    while (made < order.count) {
      check();
      tell(`book ${made + 1} of ${order.count}`);
      // Gather and combine until the target book is carried (big orders: in batches).
      for (let batch = 0; ; batch++) {
        check();
        await feed();
        if (batch > 200) throw new Error("too many batches");
        // An order earlier on the list is due again (its book check timer ran out): go back to it.
        const first = store.nextOrder(now());
        if (first && first.id !== order.id) {
          await putBackBooks(order, { why: "switching orders: putting the" }).catch(e => problem(`putting books back: ${e.message}`));
          store.updateOrder(order.id, { status: "queued", message: `paused for ${first.name} ${roman(first.level)} (checking for more books); carries on after` });
          set("working", `back to ${first.name} ${roman(first.level)} to check for more books`, "info");
          return "paused";
        }
        await shared().storage?.refresh?.(bot, { goals, walk, say, check });   // no storage plugin: look into the picked chests
        const before = state.combines, held = carried(order).length;
        const g = await gatherBooks(order);
        if (g?.short) {
          const s = g.short, lib0 = store.librarian(), wanted = (lib0?.wanted || []).some(w => books().key(w.name) === books().key(order.name));
          const text = `not enough ${order.name} books yet: ${s.n} more ${order.name} ${roman(s.level)} needed${wanted ? " (the librarian job buys more)" : ` (${order.name} isn't on the librarian's list, so nobody buys more)`}`;
          if (store.config().whenShort === "stop") throw new Error(text);
          // Combine what there is as high as it goes, then put the books away and wait.
          await stockAnvils(false).catch(e => problem(`couldn't get spare anvils: ${e.message}`));
          if (await progress(order)) break;
          await putBackBooks(order).catch(e => problem(`putting books back: ${e.message}`));
          // Step aside: other orders run meanwhile, and this one is first again once the timer is up.
          const mins = store.config().shortCheckMinutes;
          store.updateOrder(order.id, { status: "waiting", retryAt: now() + mins * 60000, message: `${text}; looking again in ${mins} min` });
          set("waiting", `${order.name} ${roman(order.level)}: ${text}; looking again in ${mins} min`, "info");
          return "waiting";
        }
        await stockAnvils(false).catch(e => problem(`couldn't get spare anvils: ${e.message}`));
        const done = await combineAll(order);
        if (done) break;
        // 1.2.6: books the inventory showed but the server never gave (a chest that half-answered
        // a click) vanish when the anvil window opens: gather again rather than give up (kits
        // 2026-12-17: "the inventory showed IV, IV, IV, IV", the anvil window no books).
        if (g === "ready" && ++lostRounds <= 3) { say(`the planned books weren't really in the inventory; gathering again (${lostRounds} of 3)`); continue; }
        if (g === "ready") throw new Error("the planned books don't pair up (a book was lost?)");
        if (state.combines === before && carried(order).length === held && g === "combine-first") throw new Error("no room for more books and nothing to combine: make room in the bot's inventory");
      }
      const book = carried(order).find(b => b.level === order.level);
      if (!book) throw new Error(`the ${order.name} ${roman(order.level)} book isn't in the inventory after combining`);
      await deliver(order);
      if (store.config().output === "keep") kept++;
      made++;
      store.updateOrder(order.id, { made, message: `made ${made} of ${order.count}` });
      set("working", `made ${order.name} ${roman(order.level)} (${made} of ${order.count})`, "info");
    }
    await putBackBooks(order).catch(e => problem(`putting books back: ${e.message}`));
    store.updateOrder(order.id, { status: "done", failures: 0, retryAt: null, message: `made ${made} ${order.name} ${roman(order.level)}${state.problems.length ? ` (${state.problems.slice(0, 2).join("; ")})` : ""}` });
  }

  async function loop() {
    while (active) {
      try {
        if (!online() || !bot.entity) { set("waiting", "waiting for the bot to be in game"); await nap(3000); continue; }
        // Lent to another plugin between orders (the kits plugin applies books at this anvil).
        const lent = lentTo();
        // Its own combat rules come off while lent (the owner: the kits job farmed XP for a step and the
        // bot "is not swinging its sword": the anvil's silverfish-only rule sat on top of the
        // XP farm's grinder rules). The borrower sets its own; calm("idle") puts them back after.
        if (lent) { state.order = null; onIdle(); calm(null); set("lent", `lent to ${lent} (it uses the anvil); orders wait until it gives the bot back`); await nap(3000); continue; }
        const order = store.nextOrder();
        if (!order) {
          state.order = null; onIdle(); calm("idle");   // the controller lease and the bot's own XP farm job are given back meanwhile
          const w = store.waitingOrders();
          if (w.length) { const next = Math.min(...w.map(o => o.retryAt || 0)); set("waiting", `waiting to try again (${w.map(o => `${o.name} ${roman(o.level)}${o.status === "failed" ? " after a failure" : ": more books"}`).join(", ")}); next try in ${Math.max(0, Math.ceil((next - now()) / 60000))} min`); }
          else set("idle", "no orders; add one on the Auto anvil page");
          await nap(5000); continue;
        }
        set("working", `${order.name} ${roman(order.level)}: starting`, "info");
        await onBusy();
        if (!active) break;
        try { await runOrder(order); }
        catch (e) {
          if (e?.name === "CancelledError" || !active) { store.updateOrder(order.id, { status: "queued", message: "stopped; carries on when the job starts again" }); break; }
          if (e?.name === "InterruptedError" || !online() || !bot.entity || store.INTERRUPTED.test(e?.message || "")) {
            store.updateOrder(order.id, { status: "queued", message: `interrupted (${e.message}); picks up where it left off` });
            set("waiting", `${order.name} ${roman(order.level)} interrupted: ${e.message}; carrying on in 30s`, "info");
            await nap(30000); continue;
          }
          const failures = (order.failures || 0) + 1, mins = store.retryMinutes(failures);
          store.updateOrder(order.id, { status: "failed", failures, retryAt: now() + mins * 60000, message: `${e.message}; trying again in ${mins} min (failed ${failures}x)` });
          set("failed", `${order.name} ${roman(order.level)} failed: ${e.message}; trying again in ${mins} min`, "alert");
          try { active && await putBackBooks(order); } catch {}
        }
      } catch (e) {
        if (!active) break;
        set("retrying", e.message, "alert");
        await nap(10000);
      }
    }
  }

  // One order on this bot, now (shared.anvil.makeOn): another plugin's bot makes its own book.
  async function runOne(order) {
    active = true; state.since = now();
    try { return (await runOrder(order)) || "done"; }
    finally { active = false; calm(null); state.order = null; }
  }
  function start() { if (active) return; active = true; state.since = now(); loop(); }
  function stop() {
    active = false;
    calm(null);
    try { farming?.stop(); } catch {}
    wake?.();
    try { bot.pathfinder?.setGoal(null); } catch {}
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
    set("stopped");
  }
  const view = () => ({ ...state, xp: bot.experience ? { level: bot.experience.level, points: bot.experience.points } : null, anvilsCarried: anvilItems() });
  return { start, stop, runOne, view, state, _gatherBooks: gatherBooks, _combineAll: combineAll };
}
module.exports = { createRunner };
