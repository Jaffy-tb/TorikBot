// The kits job. It runs on its own bot (Kits page) at its own anvil, with the Auto anvil plugin's
// code but never the Auto anvil's bot (the owner 2026-12-16). For each order on the list:
//   1. Check (no walking): is every piece of gear, every book and every extra in storage (or
//      carried)? Gear storage lacks is asked of the crafting plugin (ProjectE red matter gear
//      too), books of level 2+ of the Auto anvil (which uses the librarian's books and the XP
//      farm), an empty shulker box of the crafting plugin. Then the order waits, and the next
//      order runs meanwhile; it is looked at again every `checkMinutes`.
//   2. Piece by piece: take the plain gear and its books, work out the cheapest order to put
//      the books on (order.js: books merged first in a balanced tree, fewest XP points), farm
//      XP with the XP farm up to each step's price, and combine in the anvil.
//   3. Single gear orders go straight to the output. Kits: take the extras (food, totems...),
//      place an empty shulker box at the packing spot, fill it, break it, pick it up, and put
//      it in the output chest or storage.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const order = require("./order");
const missing = require("./missing");
const B = () => lib("trade").books;
const CH = () => lib("trade").chests;
const INV = () => lib("trade").inventory;
const CI = () => lib("customItems");
const A = () => lib("anvil");
const fmt = p => `${p.x}, ${p.y}, ${p.z}`;
const roman = n => B().ROMAN[n] || String(n);
// "Critical", "Silk Touch" (one-level enchantments have no number), "Sharpness V".
function enchText(name, level, namer) {
  const k = B().key(name);
  const reg = (namer?.list || []).find(x => B().key(x.name) === k || B().key(x.id) === k);
  const vanilla = Object.entries(B().MAX || {}).find(([id]) => B().key(id) === k)?.[1];
  const max = reg?.max ?? vanilla ?? 1;
  return level === 1 && max <= 1 ? name : `${name} ${roman(level)}`;
}
const cancelled = () => Object.assign(new Error("Stopped"), { name: "CancelledError" });
const isShulker = it => !!it && /(^|_)shulker_box$/.test(it.name);
const strip = v => String(v ?? "").replace(/^minecraft:/, "");
// What a shulker box item holds (container component), [] when empty.
function contents(it) {
  const c = (it?.components || []).find(x => strip(x?.type) === "container");
  const d = c?.data; const list = Array.isArray(d) ? d : d?.contents || d?.items || d?.value || [];
  return Array.isArray(list) ? list.filter(x => x && (x.item || x.itemCount || x.count || x.name)) : [];
}

// What the kits bots share (index.js makes one for all of them): piece claims, and who is at the
// XP farm and at the anvil. alive(id) = that bot's runner is still going.
function newTeam() { return { claims: new Map(), farm: new Map(), anvil: new Map(), alive: () => true }; }

function createRunner({ bot, id, store, goals, walk, notify = () => {}, log = () => {}, online = () => true,
  shared = () => globalThis.TorikBotShared || {}, napScale = 1, now = Date.now, onBusy = async () => {}, onIdle = () => {},
  team = newTeam(), helper = false, name = `bot ${id}` }) {
  let active = false, wake = null, farming = null, busyNow = false, making = null;
  const state = { status: "starting", detail: "", order: null, piece: null, steps: [], levelsSpent: 0, combines: 0, made: 0, problems: [], since: now(), farmTo: null };
  let lastNote = "";
  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Kits: ${detail || status}`, kind); }
    if (kind === "alert") log("warn", `Kits: ${detail}`); else if (kind) log("info", `Kits: ${detail}`);
  }
  const say = (text, kind = "info") => set(state.status, text, kind);
  function problem(text) { if (!state.problems.includes(text)) state.problems.push(text); say(text, "alert"); }
  const check = () => {
    if (!active) throw cancelled();
    if (!online() || !bot.entity) throw new Error("the bot left the game");
    if (shared().combat?.isEscaping?.(id)) throw new Error("Combat & safety is escaping from a player");
  };
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); if (wake === done) wake = null; res(); } wake = done; });
  const level = () => bot.experience?.level ?? 0;

  // ---- What items are ----
  // 1.0.20: the namer is built from the saved server registry (a settings read + JSON parse),
  // and enchSet runs for every book in storage, so both are cached (the owner 2026-12-16: a survey
  // over all stored books froze the whole of TorikBot for minutes).
  let namerCache = null, namerAt = 0, enchMemo = new WeakMap();
  const namer = () => {
    if (!namerCache || now() - namerAt > 30000) { namerCache = B().enchantNamer(store.registry() || undefined); namerAt = now(); enchMemo = new WeakMap(); }
    return namerCache;
  };
  const ek = (name, lv) => `${B().key(name)}:${lv}`;
  // Enchantments the piece got beyond what it is crafted with (the owner's red matter pickaxe comes
  // with Efficiency VI, the helmet with Protection IV...; core customItems.builtIn).
  const builtInOf = it => { const k = it?.name === "enchanted_book" ? null : CI().keyOf?.(it); return k && CI().builtIn ? CI().builtIn(k) : {}; };
  const enchSetOf = it => { const bi = builtInOf(it); return B().storedEnchants(it, namer()).filter(e => bi[B().key(e.id ?? e.name).replace(/^minecraft/, "")] !== e.level && bi[B().key(e.name)] !== e.level).map(e => ek(e.name, e.level)).sort(); };
  // Same item object, same answer (items are replaced, not changed, when a slot updates).
  const enchSet = it => {
    if (!it || typeof it !== "object") return enchSetOf(it);
    namer();
    let v = enchMemo.get(it); if (!v) { v = enchSetOf(it); enchMemo.set(it, v); }
    return v.slice();
  };
  // A preset enchantment the piece already has at that level or higher from crafting.
  const covered = (g, e) => CI().isKey(g.item) && CI().builtIn && (CI().builtIn(g.item)[B().key(e.name)] || 0) >= e.level;
  const label = n => CI().isKey(n) ? CI().labelOf(n) : bot.registry?.itemsByName?.[n]?.displayName || n;
  const baseIs = (it, item) => !!it && (CI().isKey(item) ? CI().keyOf(it) === item : it.name === item && !it.customName && !CI().keyOf(it));
  const fresh = (it, item) => baseIs(it, item) && !enchSet(it).length;
  // A finished piece: the preset's item with every enchantment at least at the preset's level.
  const finished = (it, g) => {
    if (!baseIs(it, g.item)) return false;
    const have = new Map(B().storedEnchants(it, namer()).map(e => [B().key(e.name), e.level]));
    return g.enchants.length ? g.enchants.every(e => (have.get(B().key(e.name)) || 0) >= e.level) : !enchSet(it).length;
  };
  // The bot's own gear (the owner's XP Boost sword, its pickaxe) is never touched: a carried piece
  // counts as the order's only when the order recorded it (o.wip: "item|enchantments" of each
  // piece it worked on), and plain pieces only beyond what the bot carried when the unit began.
  const wipKey = it => `${CI().keyOf(it) || it.name}|${enchSet(it).join(",")}`;
  // 1.1.34: read from the store's read-only copy (parsed once per change), not a fresh parse per item.
  const NO_WIP = Object.freeze([]);
  const wipView = o => store.ordersView().find(x => x.id === o.id)?.wip || NO_WIP;
  const wipOf = o => [...wipView(o)];
  function swapWip(o, before, after) { const l = wipOf(o), i = l.indexOf(before); if (i >= 0) l.splice(i, 1); if (after) l.push(after); store.updateOrder(o.id, { wip: l }); }
  const ours = (o, it) => wipView(o).includes(wipKey(it));
  const wipOthers = o => store.ordersView().filter(x => x.id !== o.id && !["done", "failed"].includes(x.status)).flatMap(x => x.wip || []);
  let ownFresh = new Map();   // item -> plain pieces the bot carried when the unit began
  const freshCount = item => items().filter(it => fresh(it, item)).length;
  const spareFresh = item => freshCount(item) - (ownFresh.get(item) || 0);
  const bookIs = (it, e) => it?.name === "enchanted_book" && (s => s.length === 1 && s[0] === ek(e.name, e.level))(enchSet(it));
  const items = () => bot.inventory.items();
  const M = missing.create(store, { now });   // what no bot can get right now (1.1.40)
  const freeSlots = () => INV().emptyInventorySlots(bot);
  const api = () => shared().storage;

  // ---- Where things are (no walking) ----
  // During one survey the storage index is read once per item name (1.0.20).
  let rowsCache = null;
  // Index rows of an item. For a ProjectE key: every piece of it, enchanted ones too (core's
  // indexRows(key) lists only unenchanted ones, so finished and started red matter pieces in
  // storage were never found: a helper's finished sword sat there while the main bot waited).
  const rowsNow = item => CI().isKey(item) ? CI().basesOf(item).flatMap(b => CH().indexRows(store.db, b)).filter(r => CI().keyOf(r.item) === item) : CH().indexRows(store.db, item);
  // 1.1.34: outside a survey the rows are kept for the rest of the turn (the index only changes
  // between turns: every chest move awaits). makeRoom and buildPiece read the same item's rows
  // again for each slot they checked: 13% of the kits bot's one-second freezes on 12-27.
  let turnRows = null;
  const rowsOf = item => {
    let cache = rowsCache || turnRows;
    if (!cache) { cache = turnRows = new Map(); queueMicrotask(() => { turnRows = null; }); }
    if (!cache.has(item)) cache.set(item, rowsNow(item));
    return cache.get(item);
  };
  // Pieces inside compacted shulker boxes in storage (storage 1.22 shulker_contents), same shape.
  function boxedRows(item) {
    try {
      const bases = CI().isKey(item) ? CI().basesOf(item) : [item];
      return bases.flatMap(b => store.db.prepare("SELECT chest_id, count, item_json FROM shulker_contents WHERE item_name=?").all(b)).map(r => { let d = {}; try { d = JSON.parse(r.item_json) || {}; } catch {} return { chestId: r.chest_id, count: r.count, item: { ...d, components: Array.isArray(d.components) ? d.components : [] } }; })
        .filter(r => CI().isKey(item) ? CI().keyOf(r.item) === item : r.item.name === item);
    } catch { return []; }
  }
  const storageCount = (item, pick) => rowsOf(item).filter(r => pick(r.item)).reduce((n, r) => n + r.count, 0);
  // Loose in the index, or what storage counts with its shulker boxes (takeGear unpacks those).
  // 1.1.12: counted by kits' own "fresh" (no enchantments beyond the crafted ones, SuperEnchants
  // included). Storage's plain count calls a chestplate with only SuperEnchants plain, so the
  // order never asked crafting and kept failing "couldn't take a plain Red Matter Chestplate".
  // 1.1.32: during a survey or a helper's search, boxed rows are read once per item like the
  // loose ones (each check used to query shulker_contents and parse every row again).
  const boxedOf = item => { if (!rowsCache) return boxedRows(item); const k = `#box:${item}`; if (!rowsCache.has(k)) rowsCache.set(k, boxedRows(item)); return rowsCache.get(k); };
  const gearInStorage = item => storageCount(item, d => fresh(d, item)) + boxedOf(item).filter(r => fresh(r.item, item)).reduce((n, r) => n + r.count, 0);
  // A started (or finished) piece for preset g: its item with only enchantments g wants, at g's
  // levels (the owner: "see if there are any partial swords/tools/armor that has been made, then he
  // can take those and finish them"). Used before plain gear, most enchantments first.
  const startedFor = (it, g) => {
    if (!baseIs(it, g.item)) return false;
    const have = enchSet(it); if (!have.length) return false;
    const want = new Set(allOf(g).map(e => ek(e.name, e.level)));
    return have.every(x => want.has(x));
  };
  // Started pieces in storage for g, best first: [{ set: [enchantment keys], count }].
  // unfinished: leave out pieces that already have everything (a helper has nothing to do on those).
  // 1.1.43: pieces a helper stored for some order's piece (heldFor) aren't counted; own = the claim that
  // may have its own one.
  const doneSet = (g, set) => g.enchants.every(e => covered(g, e) || set.includes(ek(e.name, e.level)));
  function startedInStorage(g, { boxed = true, unfinished = false, own = null } = {}) {
    const m = new Map(), held = heldFor();
    for (const r of [...rowsOf(g.item), ...(boxed ? boxedOf(g.item) : [])]) if (startedFor(r.item, g)) { const k = enchSet(r.item).join(","); m.set(k, (m.get(k) || 0) + r.count); }
    for (const [k, n] of m) m.set(k, n - ahead(held.get(`${g.item}|${k}`), own));
    return [...m].map(([k, count]) => ({ set: k.split(","), count })).filter(x => x.count > 0).filter(x => !unfinished || !doneSet(g, x.set)).sort((a, b) => b.set.length - a.set.length);
  }
  // The finished pieces helpers stored for a piece of an order: "item|enchantments" -> the claims, in the
  // order they were stored. With fewer of them in storage than claims, the first ones have theirs.
  // Before 1.1.43 a piece was anyone's: one order took what was stored for another, which then waited for
  // it for ever, and with it every order behind it.
  function heldFor() {
    const m = new Map();
    for (const [key, c] of team.claims) if (c.state === "stored" && c.k) { if (!m.has(c.k)) m.set(c.k, []); m.get(c.k).push(key); }
    return m;
  }
  const ahead = (claims, own) => { const i = claims ? claims.indexOf(own) : 0; return !claims ? 0 : i < 0 ? claims.length : i; };
  // Is the piece stored for this claim in storage?
  const arrived = (key, c, g) => startedInStorage(g, { own: key }).some(x => c.k ? `${g.item}|${x.set.join(",")}` === c.k : doneSet(g, x.set));
  const finishedInStorage = g => startedInStorage(g).filter(x => doneSet(g, x.set)).reduce((n, x) => n + x.count, 0);
  // Books it looked for and didn't find aren't counted for 30 minutes, so the order waits for the
  // Auto anvil's book instead of trying the same chests again and again.
  // A new book (more than it counted when it missed) counts at once.
  const notFound = new Map();   // "enchant:level" -> { at, storage, chest }
  const missOf = e => { const m = notFound.get(ek(e.name, e.level)); return m && now() - m.at < 30 * 60000 ? m : null; };
  const rawInStorage = e => storageCount("enchanted_book", d => bookIs(d, e));
  const bookInStorage = e => { const n = rawInStorage(e), m = missOf(e); return m && n <= m.storage ? 0 : n; };
  const extraInStorage = item => { try { return api()?.stock?.(item, { plain: true }) || 0; } catch { return 0; } };
  // Books in the enchantment's chest: the newest of what any bot saw when it closed it (kits'
  // own record), and what the Auto anvil saw. Never seen: the librarian's fill of that chest,
  // for level I books (it buys at its minimum level). takeBook looks there and the record fixes itself.
  function bookInChest(e) { const n = rawInChest(e), m = missOf(e); return m && n <= m.chest ? 0 : n; }
  function rawInChest(e) {
    let seen = {}; try { seen = JSON.parse(store.db.prepare("SELECT value FROM settings WHERE key='anvil_chest_seen'").get()?.value || "{}") || {}; } catch {}
    const k = B().key(e.name), mine = store.bookChests?.()[k], anvil = seen[k];
    const fromMine = mine ? mine.books.filter(b => b === ek(e.name, e.level)).length : null;
    const fromAnvil = anvil ? (anvil.books || []).filter(b => b.level === e.level).length : null;
    if (mine && (!anvil || (mine.at || 0) >= (anvil.at || 0))) return fromMine;
    if (anvil) return fromAnvil;
    const lib = store.librarian?.(), fill = (() => { try { return JSON.parse(store.db.prepare("SELECT value FROM settings WHERE key='librarian_fill'").get()?.value || "{}")?.[k]; } catch { return null; } })();
    const want = (lib?.wanted || []).find(w => B().key(w.name) === k);
    return fill?.used > 0 && e.level === Math.max(1, want?.minLevel || 1) ? fill.used : 0;
  }
  const chestSpots = name => CH().namedSpots(store.db, name, store.chestSpotsOwn());

  // The pieces one unit of the order needs: [{ g: gear preset }].
  const presetsOf = o => o.type === "gear" ? [o.snapshot] : o.snapshot.gear.flatMap(x => { const g = o.snapshot.gearPresets.find(p => p.id === x.gearId); return g ? Array(x.count).fill(g) : []; });
  // 1.1.40: o.without = what the unit it works on now goes without: [{ g: preset id, k: "overload:3", what } |
  // { x: item, have, what }]. The pieces then ask for the rest only (g.all keeps the whole list: a
  // started piece that has the enchantment still fits).
  const trimmed = new WeakMap();
  const allOf = g => g.all || g.enchants;
  function trim(o, g) {
    const off = (o.without || []).filter(w => w.k && w.g === g.id).map(w => w.k).sort(); if (!off.length) return g;
    const sig = off.join(","); if (!trimmed.has(g)) trimmed.set(g, new Map());
    const m = trimmed.get(g);
    if (!m.has(sig)) m.set(sig, { ...g, enchants: g.enchants.filter(e => !off.includes(ek(e.name, e.level))), all: g.enchants });
    return m.get(sig);
  }
  const piecesOf = o => presetsOf(o).map(g => trim(o, g));
  const extrasOf = o => (o.type === "kit" ? o.snapshot.extras : []).map(x => { const w = (o.without || []).find(w => w.x === x.item); return w ? { ...x, count: Math.min(x.count, w.have) } : x; }).filter(x => x.count > 0);

  // ---- Several bots (the owner: "can i add another bot to the same job so they will split the work
  // load"): the Auto anvil's bot runs the orders; helper bots each take a piece whose gear and
  // books are ready, enchant it and put it in storage, where the main bot takes it finished.
  // team.claims "order:unit:piece" -> { by, name, state: working | holding | stored, k: the piece (wipKey) }.
  const pk = (o, unit, i) => `${o.id}:${unit}:${i}`;
  const claimedByOther = (o, unit, i) => { const c = team.claims.get(pk(o, unit, i)); return !!c && (c.by !== id || c.state === "stored"); };
  const releaseMine = () => { for (const [k, c] of team.claims) if (c.by === id && c.state === "working") team.claims.delete(k); };
  // 1.1.43: claims that lead nowhere go, so the piece is made again: those of orders that are gone or
  // kits that are packed, and what a bot that left had in its hands (10 minutes).
  const openOrder = o => ["queued", "running", "waiting"].includes(o.status);
  function tidyClaims() {
    if (!team.claims.size) return;
    const open = new Map(store.ordersView().filter(openOrder).map(o => [o.id, o]));
    for (const [key, c] of team.claims) {
      const [oid, unit] = key.split(":").map(Number), o = open.get(oid);
      if (c.state === "stored") { if (!o || unit < (o.made || 0)) team.claims.delete(key); continue; }
      if (c.by === id || team.alive(c.by)) { delete c.left; continue; }
      c.left = c.left || now();
      if (now() - c.left >= 10 * 60000) { team.claims.delete(key); log("warn", `Kits: ${c.name} left with a piece for order #${oid}; it is made again`); }
    }
  }
  // ...and what was stored for the kit it makes now and isn't in storage any more: after 5 minutes, 10 when
  // it wasn't seen there yet (the storage bot may still be sorting it), 30 while it lies in the drop-off chest.
  function dropGone(o) {
    const pieces = piecesOf(o);
    for (const [key, c] of team.claims) {
      const [oid, unit, i] = key.split(":").map(Number), g = pieces[i];
      if (oid !== o.id || unit !== (o.made || 0) || c.state !== "stored" || !g) continue;
      if (arrived(key, c, g)) { c.seen = true; delete c.gone; continue; }
      c.gone = c.gone || now();
      const min = Math.floor((now() - c.gone) / 60000);
      if (min < 5 || (min < 30 && inDropOff(g, c.k)) || (min < 10 && !c.seen)) continue;
      team.claims.delete(key);
      log("warn", `Kits: the ${g.name} ${c.name} put in storage for ${o.name} (#${o.id}) hasn't been there for ${min} minutes; it is made again`);
    }
  }
  const inDropOff = (g, k) => (CI().isKey(g.item) ? CI().basesOf(g.item) : [g.item]).some(b => CH().indexRows(store.db, b, { roles: ["dropoff"] }).some(r => k ? wipKey(r.item) === k : finished(r.item, g)));
  // One bot at a time at an XP farm stand spot (they'd fight over the mobs and the orbs) and at
  // the anvil. Bots with their own stand spot farm at the same time.
  function farmSpot() {
    try {
      const all = JSON.parse(store.db.prepare("SELECT value FROM settings WHERE key='xpfarm_jobs'").get()?.value || "{}") || {};
      const j = all[id] || all[String(id)] || {}, t = j.type || "infestation", sp = (j[t] || j).spot;
      return sp ? `${t}:${Math.floor(sp.x)},${Math.floor(sp.y)},${Math.floor(sp.z)}` : `bot:${id}`;
    } catch { return `bot:${id}`; }
  }
  // 1.1.22: a bot waiting for the XP farm stands well away from it. XP orbs fly to the nearest
  // player within ~8 blocks, and an anvil can be right by the farm spot: a bot waited
  // there and took the orbs while a bot farmed for 25 minutes and stayed at level 0.
  async function stepAwayFrom(key) {
    const m = /:(-?\d+),(-?\d+),(-?\d+)$/.exec(key); if (!m) return;
    const spot = new Vec3(+m[1], +m[2], +m[3]);
    if (!bot.entity || bot.entity.position.distanceTo(spot) > 12) return;
    let to = null; try { to = shared().storage?.dropoffChest?.(bot) || null; } catch {}
    if (!to || spot.distanceTo(new Vec3(to.x, to.y, to.z)) < 16) return;
    say(`stepping away from the XP farm while another bot farms (XP orbs go to the nearest player)`, "info");
    try { await walk(new goals.GoalNear(to.x, to.y, to.z, 3), "the dumpchest, away from the XP farm", 60000); } catch {}
  }
  async function lock(map, key, what) {
    let stepped = false;
    for (;;) {
      check();
      const h = map.get(key);
      if (!h || h.by === id || !team.alive(h.by)) { map.set(key, { by: id, name }); return () => { if (map.get(key)?.by === id) map.delete(key); }; }
      set(state.status === "farming XP" ? "waiting" : state.status, `waiting for ${what} (${h.name} is using it)`);
      if (!stepped && map === team.farm) { stepped = true; await stepAwayFrom(key); }
      await nap(3000);
    }
  }

  // Ask another plugin once per item; a failed ask is retried after 30 minutes.
  function ask(k, make) {
    const prev = store.asks()[k];
    const st = prev && make.status(prev.id);
    if (st && !["done", "failed", "cancelled"].includes(st.status)) return { open: true, st };
    // 1.1.17: a failure that was the server being slow ("the window closed") is asked again
    // after 2 minutes, not 30 (order 11 sat on a crafting order that stopped on a closed window).
    const pause = TRANSIENT.test(st?.message || "") ? 2 : 30;
    if (st?.status === "failed" && now() - prev.at < pause * 60000) return { failed: st.message || "failed" };
    try { const r = make.request(); store.setAsk(k, { id: r.id, at: now() }); return { asked: r.id }; }
    catch (e) { return { error: e.message }; }
  }
  // Everything one unit needs, and what is missing. Asks for missing things. Returns
  // { ready: true } or { ready: false, why: [text] }.
  function survey(o) {
    rowsCache = new Map();
    try { adoptCarried(o); return surveyNow(o); } finally { rowsCache = null; }
  }
  // 1.1.15: started or finished pieces the bot carries that no order owns (an order that ended
  // without packing them, or a lost record) become this order's before it works out what is
  // missing. Before, only buildPiece adopted them, so an order whose survey wanted a book it
  // couldn't make (Fortune VII) waited forever while the bot held a finished pickaxe.
  function adoptCarried(o) {
    if (helper) return;
    const others = new Set(wipOthers(o));
    const need = new Map(); for (const g of piecesOf(o)) need.set(g, (need.get(g) || 0) + 1);
    for (const [g, n] of need) {
      let have = items().filter(it => baseIs(it, g.item) && enchSet(it).length && ours(o, it)).length;
      for (const it of items()) {
        if (have >= n) break;
        if (!startedFor(it, g) || ours(o, it) || others.has(wipKey(it))) continue;
        swapWip(o, null, wipKey(it)); have++;
        say(`using the ${finished(it, g) ? "finished" : "started"} ${g.name} it carries`);
      }
    }
  }
  // The pieces of the kit being made that aren't finished and carried yet, nor a helper bot's.
  const piecesLeft = (o, pieces) => pieces.filter((g, i, all) => {
    if (claimedByOther(o, o.made || 0, i)) return false;   // a helper bot makes it
    const doneCarried = items().filter(it => finished(it, g) && ours(o, it)).length;
    return all.slice(0, i + 1).filter(x => x === g).length > doneCarried;
  });
  // The books those pieces lack: "protection:4" -> { e, n, who: [preset per book] }, only enchantments a
  // piece doesn't have yet. used: started pieces in storage already given to a piece ("item|enchantments"
  // -> how many), so several orders don't count on the same one.
  function booksFor(o, pieces, used = new Map()) {
    const needBook = new Map(), lists = new Map();
    for (const g of pieces) {
      const carriedPiece = items().find(it => baseIs(it, g.item) && enchSet(it).length && !finished(it, g) && ours(o, it));
      let fromStorage = null;
      if (!carriedPiece) {
        if (!lists.has(g)) lists.set(g, startedInStorage(g).map(x => ({ ...x, sig: `${g.item}|${x.set.join(",")}` })));
        const x = lists.get(g).find(x => (used.get(x.sig) || 0) < x.count);
        if (x) { used.set(x.sig, (used.get(x.sig) || 0) + 1); fromStorage = x.set; }
      }
      const on = new Set(carriedPiece ? enchSet(carriedPiece) : fromStorage || []);
      const lv = new Map(carriedPiece ? B().storedEnchants(carriedPiece, namer()).map(e => [B().key(e.name), e.level]) : []);
      for (const e of g.enchants) if (!on.has(ek(e.name, e.level)) && !covered(g, e) && !((lv.get(B().key(e.name)) || 0) >= e.level)) { const k = ek(e.name, e.level); if (!needBook.has(k)) needBook.set(k, { e, n: 0, who: [] }); const b = needBook.get(k); b.n++; b.who.push(g); }
    }
    return needBook;
  }
  // 1.1.42: the books really missing, for all open orders together and the kit each makes next (settings
  // kits_needs; the librarian buys these first). [{ name, level, n, ones, waited }]: n more books of that
  // level, after everything carried, in storage and in the enchantment's chest; ones = the same counted in
  // level I books (a book of level k is worth 2^(k-1) of them); waited false = the kits go without it for now.
  // again: the orders haven't changed since the last time, so only the books are counted anew (going through
  // all stored gear takes a third of a second in a big storage).
  let demand = null;
  function openNeeds({ again = false } = {}) {
    const mine = rowsCache; rowsCache = rowsCache || new Map();
    try {
      const keep = again && demand, want = demand = keep || new Map(), used = new Map();   // enchantment -> level -> { e, waited, other }
      if (!keep) for (const o of store.orders()) {
        if (!["queued", "running", "waiting"].includes(o.status)) continue;
        for (const { e, who } of booksFor(o, piecesLeft(o, presetsOf(o)), used).values()) {
          const k = B().key(e.name); if (!want.has(k)) want.set(k, new Map());
          const m = want.get(k); if (!m.has(e.level)) m.set(e.level, { e, waited: 0, other: 0 });
          for (const g of who) m.get(e.level)[(o.without || []).some(w => w.g === g.id && w.k === ek(e.name, e.level)) ? "other" : "waited"]++;
        }
      }
      const out = [];
      for (const m of want.values()) {
        const levels = [...m.keys()].sort((a, b) => a - b), top = levels.at(-1), name = m.get(top).e.name, stock = [];
        for (let lv = 1; lv <= top; lv++) { const b = { name, level: lv }; stock[lv] = items().filter(it => bookIs(it, b)).length + bookInStorage(b) + bookInChest(b); }
        const lowest = stock.findIndex(n => n > 0);
        // What is waited for gets the books that are there first. Two books of a level make the next one.
        for (const kind of ["waited", "other"]) for (const lv of levels) {
          let n = m.get(lv)[kind]; if (!n) continue;
          for (let l = lv; l >= 1; l--) { const t = Math.min(n, stock[l]); stock[l] -= t; n -= t; if (!n) break; if (l > 1) n *= 2; }
          if (n) out.push({ name: m.get(lv).e.name, level: lv, n: Math.ceil(n / 2 ** (lv - 1)), ones: n, waited: kind === "waited", at: lowest > 0 && lowest < lv ? lowest : lv });
        }
      }
      return out;
    } finally { rowsCache = mine; }
  }
  // "1 more Protection IV needed" in what the anvil says is for one book: put in the real number.
  const REAL = /(\d+) more (.+?) ([IVXLC]+|\d+) needed/;
  const realText = (text, need) => need ? text.replace(REAL, `${Math.ceil(need.ones / 2 ** (need.at - 1))} more ${need.name} ${roman(need.at)} needed`) : text;
  // Writes kits_needs, and drops the book jobs no open kit waits for any more, or whose books are there
  // (they stayed for good: the librarian went on buying Overload with 27 in its chest).
  let needsAt = 0, needsSig = "", needs = [];
  function reportNeeds({ idle = false } = {}) {
    if (helper) return;
    const sig = idle ? orderSig() : "";
    const again = idle && sig === needsSig;
    if (again && now() - needsAt < 60000) return;
    needsSig = sig; needsAt = now();
    try {
      needs = openNeeds({ again });
      store.setNeeds({ at: now(), books: needs.map(({ at, ...b }) => b) });
      const waited = new Map(needs.filter(b => b.waited).map(b => [`${id}:${ek(b.name, b.level)}`, b]));
      for (const [k, job] of Object.entries(store.bookJobs())) {
        const need = waited.get(k);
        if (!need) store.setBookJob(k, null);
        else { const message = realText(job.message || "", need); if (message !== job.message) store.setBookJob(k, { ...job, message }); }
      }
    } catch (e) { log("warn", `Kits: working out the missing books: ${e.message}`); }
  }
  function surveyNow(o) {
    const why = [], make = [], gaps = [], c = store.config(), cr = shared().crafting, an = shared().anvil;
    const pieces = piecesLeft(o, piecesOf(o));
    // Gear
    const needGear = new Map();
    for (const g of pieces) needGear.set(g.item, (needGear.get(g.item) || 0) + 1);
    for (const [item, n] of needGear) {
      const g0 = pieces.find(g => g.item === item);
      const started = g0 ? startedInStorage(g0).reduce((n, x) => n + x.count, 0) : 0;   // started pieces count as gear
      const carriedFresh = CI().isKey(item) ? freshCount(item) : 0;   // matter gear crafting left in the inventory
      const have = items().filter(it => baseIs(it, item) && enchSet(it).length && ours(o, it)).length + carriedFresh + gearInStorage(item) + started;
      if (have >= n) continue;
      const miss = n - have;
      if (!c.craftGear || !cr?.request) { why.push(`${miss} ${label(item)} not in storage${c.craftGear ? " (the crafting plugin isn't running)" : ""}`); continue; }
      const r = ask(`craft:${item}`, { request: () => cr.request(item, miss, { requester: "kits" }), status: i => cr.orderStatus?.(i) });
      why.push(r.open ? `crafting ${label(item)} (order #${store.asks()[`craft:${item}`].id}: ${r.st.made || 0}/${r.st.count} ${r.st.status})` : r.asked ? `asked crafting for ${miss} ${label(item)} (order #${r.asked})` : `${miss} ${label(item)} missing: crafting ${r.failed ? `failed (${r.failed})` : `can't make it (${r.error})`}`);
    }
    const needBook = booksFor(o, pieces);
    for (const [k, { e, n, who }] of needBook) {
      const have = items().filter(it => bookIs(it, e)).length + bookInStorage(e) + bookInChest(e);
      if (have >= n) { M.ok(k); continue; }
      const miss = n - have, what = enchText(e.name, e.level, namer());
      M.gap(k, { what, name: e.name, level: e.level, best: worth(e) });
      gaps.push({ k, what, e, who: who.slice(have) });
      if (e.level >= 2 && c.askAnvil && an?.makeOn) { make.push({ e, n: miss, must: who.some(g => M.gearMust(g, e)) }); why.push(`${miss} ${what} to make at the anvil`); }
      else if (e.level >= 2 && c.askAnvil && an?.request) {
        const r = ask(`book:${k}`, { request: () => an.request(e.name, e.level, miss, { requester: "Kits" }), status: i => an.orderStatus?.(i) });
        why.push(r.open ? `the Auto anvil is making ${what} (order #${store.asks()[`book:${k}`].id}: ${r.st.status}${r.st.message ? `, ${r.st.message}` : ""})${an.running?.() ? "" : "; the Auto anvil is off, start it"}` : r.asked ? `asked the Auto anvil for ${miss} ${what} (order #${r.asked})` : `${miss} ${what} book missing: the Auto anvil ${r.failed ? `failed (${r.failed})` : `can't (${r.error})`}`);
      } else {
        const lib0 = store.librarian(), wanted = (lib0?.wanted || []).some(w => B().key(w.name) === B().key(e.name));
        why.push(`${miss} ${what} book${miss === 1 ? "" : "s"} missing${wanted ? " (the librarian job buys more)" : `: nobody makes it (put one in storage${e.level === 1 ? `, or add ${e.name} to the librarian's list` : ", or turn on asking the Auto anvil"})`}`);
      }
    }
    // Extras and the shulker box
    for (const x of extrasOf(o)) {
      const have = items().filter(it => CI().matches(it, x.item)).reduce((a, it) => a + it.count, 0) + extraInStorage(x.item), k = `item:${x.item}`;
      if (have >= x.count) { M.ok(k); continue; }
      const miss = x.count - have;
      const gap = (made, note) => { M.gap(k, { what: label(x.item), item: x.item, best: have + made, note: `storage has ${have} of ${x.count}${note}` }); gaps.push({ k, what: label(x.item), x, have }); };
      if (cr?.request) {
        const r = ask(`craft:${x.item}`, { request: () => cr.request(x.item, miss, { requester: "kits" }), status: i => cr.orderStatus?.(i) });
        gap(r.open ? r.st.made || 0 : 0, r.open ? `, crafting order #${store.asks()[`craft:${x.item}`].id}: ${r.st.message || r.st.status}` : r.asked ? ", asked crafting for the rest" : `, crafting ${r.failed ? `failed (${r.failed})` : `can't make it (${r.error})`}`);
        if (r.open || r.asked) { why.push(`${r.open ? "crafting" : "asked crafting for"} ${miss} ${label(x.item)}`); continue; }
      } else gap(0, "");
      why.push(`${miss} ${label(x.item)} not in storage`);
    }
    if (o.type === "kit") {
      const names = shulkerNames(o), named = c.namedShulkers !== false;
      if (!items().some(it => names.includes(it.name) && !contents(it).length && (named || !it.customName)) && !names.some(n => emptyBoxRows(n, named).length)) {
        const want = names[0];
        if (c.craftShulkers && cr?.request) {
          const r = ask(`craft:${want}`, { request: () => cr.request(want, 1, { requester: "kits" }), status: i => cr.orderStatus?.(i) });
          why.push(r.open ? `crafting a ${label(want)}` : r.asked ? `asked crafting for a ${label(want)}` : `no empty ${label(want)}: crafting ${r.failed ? `failed (${r.failed})` : `can't (${r.error})`}`);
        } else why.push(`no empty ${label(want)} in storage`);
      }
    }
    return why.length ? { ready: false, why, make, gaps } : { ready: true };
  }
  // How far the books of this enchantment are toward one of e's level: two of a level make the next.
  function worth(e) {
    let n = 0;
    for (let lv = 1; lv <= e.level; lv++) { const b = { name: e.name, level: lv }; n += (items().filter(it => bookIs(it, b)).length + rawInStorage(b) + rawInChest(b)) * 2 ** (lv - 1); }
    return n;
  }
  // 1.1.40: what this unit goes without. From the full list each time, so a book that turned up goes in
  // after all; only a piece a helper bot is on, or has stored, stays as it was agreed.
  function agreed(o) {
    if (!o.without?.length) return [];
    const ids = new Set(), all = presetsOf(o);
    for (const k of team.claims.keys()) { const [oid, unit, i] = k.split(":").map(Number); if (oid === o.id && unit === (o.made || 0) && claimedByOther(o, unit, i) && all[i]) ids.add(all[i].id); }
    return o.without.filter(w => w.k && ids.has(w.g));
  }
  // Of the survey's gaps: the ones to leave out now (over = missing for long enough, not a must, and the
  // anvil didn't just get interrupted), and the minutes until the next one is due.
  function leaveOut(o, gaps, passing = new Set()) {
    const without = [...(o.without || [])]; let due = Infinity; const soon = [];
    if (store.config().leaveOut === false) return { without, due, soon };
    for (const gp of gaps) {
      const rec = M.get(gp.k); if (!rec) continue;
      const presets = gp.x ? [] : [...new Set(gp.who)].filter(g => !M.gearMust(g, gp.e));
      if (gp.x ? M.extraMust(o, gp.x) : !presets.length) continue;
      if (!M.over(rec) || passing.has(gp.k)) { due = Math.min(due, Math.max(1, Math.ceil((M.leaveAt(rec) - now()) / 60000))); soon.push(gp.what); continue; }
      if (gp.x) without.push({ x: gp.x.item, have: gp.have, what: gp.what });
      else for (const g of presets) without.push({ g: g.id, k: gp.k, what: gp.what });
    }
    // Never a piece without any enchantment left that should have some, nor an empty kit.
    const all = presetsOf(o), bare = new Set(all.filter(g => g.enchants.length && g.enchants.every(e => without.some(w => w.g === g.id && w.k === ek(e.name, e.level)))).map(g => g.id));
    let out = without.filter(w => !bare.has(w.g));
    if (!all.length && !extrasOf({ ...o, without: out }).length) out = out.filter(w => !w.x);
    return { without: out, due, soon };
  }
  const keyOfCut = w => w.k || `item:${w.x}`;
  // "Overload III (Bot Sword)", "34 of 64 Golden Apple" (34 too few)
  const withoutText = (o, list = o.without || []) => list.map(w => w.x ? (n => w.have > 0 && n > w.have ? `${n - w.have} of ${n} ${w.what}` : w.what)(o.snapshot.extras.find(x => x.item === w.x)?.count || 0)
    : o.type === "gear" ? w.what : `${w.what} (${presetsOf(o).find(g => g.id === w.g)?.name || "?"})`).filter((t, i, a) => a.indexOf(t) === i);
  const shulkerNames = o => { const s = o.snapshot.shulker || "any"; return s === "any" ? require("./store").SHULKERS : [s]; };
  // Empty shulker boxes in storage: no contents on the row, and no shulker_contents rows for that
  // chest slot (storage's record of what a box holds when the server hides it). Plain boxes only;
  // with named = true boxes that have a name too (1.1.37).
  function emptyBoxRows(n, named = false) {
    let full = new Set();
    try { full = new Set(store.db.prepare("SELECT DISTINCT chest_id, slot FROM shulker_contents").all().map(r => `${r.chest_id}:${r.slot}`)); } catch {}
    return rowsOf(n).filter(r => !contents(r.item).length && (named || !r.item.customName) && !full.has(`${r.chest.id}:${r.slot}`));
  }
  // 1.1.37: a box name with "kit" in it ("Starter Kit", fullwidth letters too). Those named boxes
  // are used before the others: a kit in a box called "Helmets" or "Food" reads oddly.
  const kitName = it => { const v = it?.customName; return /kit/i.test((typeof v === "string" ? v : JSON.stringify(v ?? "")).normalize("NFKC")); };

  // A book storage or its chest promised but the bot couldn't find: the Auto anvil makes one
  // (the owner: "in this case have it just go make its own fortune VII book"). Returns text for the message.
  function makeBook(e) {
    const an = shared().anvil, c = store.config();
    if (e.level >= 2 && c.askAnvil && an?.makeOn) return `; it makes one itself at the anvil`;
    if (e.level < 2 || !c.askAnvil || !an?.request) return "";
    const k = ek(e.name, e.level), what = enchText(e.name, e.level, namer());
    const r = ask(`book:${k}`, { request: () => an.request(e.name, e.level, 1, { requester: "Kits" }), status: i => an.orderStatus?.(i) });
    return r.open ? `; the Auto anvil is making a ${what} (order #${store.asks()[`book:${k}`].id})` : r.asked ? `; asked the Auto anvil to make a ${what} (order #${r.asked})` : r.error ? `; the Auto anvil can't make one (${r.error})` : "";
  }

  // ---- Taking things ----
  async function takeStarted(o, g, { unfinished = false, own = null } = {}) {
    const ok = it => startedFor(it, g) && (!unfinished || !finished(it, g));
    // Only in a shulker box (the owner: "yes", unpack those too): the storage bot unpacks a box of them.
    if (!startedInStorage(g, { boxed: false, unfinished, own }).length && startedInStorage(g, { unfinished, own }).length) await unpackFor(g.item, `a started ${g.name}`);
    const there = startedInStorage(g, { boxed: false, unfinished, own }), best = there[0]; if (!best) return false;
    const before = new Set(items().filter(it => startedFor(it, g)).map(it => it.slot));
    const sig = best.set.join(",");
    const chests = chestsWith(g.item, ok);
    // What the open chest really held of this item (shown when nothing matched).
    const seenLive = new Map();
    const look = it => { if (baseIs(it, g.item)) { const k = enchSet(it).join(",") || "plain"; seenLive.set(k, (seenLive.get(k) || 0) + 1); } return false; };
    // 1.1.10: by the base item (netherite_shovel), not the ProjectE key. Core's key match only
    // takes matter gear while it has no vanilla enchantments, so a started or finished piece with
    // Fortune, Protection or Sharpness was never taken: the bot opened the chest, saw "nothing",
    // and the order waited forever (or a new piece was made). baseIs() in ok() checks the key.
    const bases = CI().isKey(g.item) ? CI().basesOf(g.item) : [g.item];
    const takeBy = async pick => {
      let res = { got: 0, problems: [] };
      for (const base of bases) {
        if (res.got) break;
        const rr = await CH().takeFromNetwork(bot, { api: api(), item: base, need: 1, pick, chests, maxVisits: chests.length, goals, walk, say, check, by: "kits", keepFree: 0, exact: true });
        res = { got: res.got + rr.got, problems: [...res.problems, ...rr.problems] };
      }
      return res;
    };
    let r = await takeBy(it => (look(it), ok(it) && enchSet(it).join(",") === sig));
    // Another one that fits, but none stored for another piece (1.1.43).
    const held = heldFor(), free = new Set(there.map(x => x.set.join(",")));
    if (!r.got) r = await takeBy(it => ok(it) && (free.has(enchSet(it).join(",")) || !held.has(wipKey(it))));
    if (!r.got) say(`no started ${g.name} taken: wanted [${sig}]; the chests showed ${[...seenLive].map(([k, n]) => `${n}x [${k}]`).join(", ") || "none of that item"}; free slots ${freeSlots()}`, "alert");
    for (const p of r.problems) problem(p);
    const got = items().find(it => startedFor(it, g) && !before.has(it.slot));
    if (!got) { if (r.got) say(`took ${r.got} started ${g.name} but can't tell which carried piece it is (order record: ${wipOf(o).join(" ; ") || "empty"})`, "alert"); return false; }
    if (!ours(o, got)) swapWip(o, null, wipKey(got));   // already on record: the same kind of piece, put back earlier
    if (own) team.claims.set(own, { by: id, name, state: "working" });   // it has its piece
    say(`took a started ${g.name} from storage (${enchSet(got).length} of ${g.enchants.length} enchantments on)`);
    return true;
  }
  // Only the chests the index says hold a matching piece (the owner: a helper failed "couldn't take a
  // plain Red Matter Sword from storage" for hours: storage's own chest list for the key, plain
  // items only, didn't include the chests the index counted).
  const chestsWith = (item, pick) => [...new Map(rowsOf(item).filter(r => pick(r.item)).map(r => [r.chest.id, r.chest])).values()];
  // Has the storage bot unpack one more shulker box holding this item (any piece, enchanted too).
  async function unpackFor(item, what) {
    const a = api(); if (!a?.unpack) return false;
    const bases = CI().isKey(item) ? CI().basesOf(item) : [item];
    for (const base of bases) {
      if (!boxedRows(item).length) return false;
      const loose = (a.sources?.(base, { plain: false }) || []).reduce((n, r) => n + r.count, 0);
      let u; try { u = a.unpack(base, loose + 1, { plain: false, requester: "kits" }); } catch (e) { say(`couldn't ask storage to unpack ${what}: ${e.message}`, "alert"); continue; }
      if (!u?.task) continue;
      set("working", `asked the storage bot to unpack a shulker box with ${what}`, "info");
      const done = await Promise.race([u.wait(), new Promise(res => setTimeout(() => res({ status: "timeout" }), 5 * 60000))]);
      check();
      if (done?.status !== "completed") say(`unpacking ${what}: ${done?.error || done?.status}`, "alert");
      return true;
    }
    return false;
  }
  let gearWhy = "";
  async function takeGear(item) {
    let chests = chestsWith(item, d => fresh(d, item));
    // None loose: storage may have them packed in shulker boxes (the owner: "theres 26 redmatter swords
    // in the system"). The storage bot unpacks one box, then the index shows them.
    if (!chests.length && api()?.unpack) {
      try {
        const u = api().unpack(item, 1, { plain: true, requester: "kits" });
        if (u?.task) {
          set("working", `asked the storage bot to unpack a shulker box of ${label(item)}`, "info");
          const done = await Promise.race([u.wait(), new Promise(res => setTimeout(() => res({ status: "timeout" }), 5 * 60000))]);
          check();
          if (done?.status !== "completed") say(`unpacking ${label(item)}: ${done?.error || done?.status}`, "alert");
          chests = chestsWith(item, d => fresh(d, item));
        }
      } catch (e) { if (e?.name === "CancelledError") throw e; say(`couldn't ask storage to unpack ${label(item)}: ${e.message}`, "alert"); }
    }
    gearWhy = chests.length ? "" : `the storage index has no plain ${label(item)} in a storage chest${CI().isKey(item) ? ` (it lists ${rowsOf(item).length} ${label(item)} in all, ${rowsOf(item).filter(r => enchSet(r.item).length).length} of them enchanted)` : ""}`;
    if (!chests.length) return 0;
    const r = await CH().takeFromNetwork(bot, { api: api(), item, need: 1, pick: it => fresh(it, item), chests, maxVisits: chests.length, goals, walk, say, check, by: "kits", keepFree: 1, exact: true });
    for (const p of r.problems) problem(p);
    return r.got;
  }
  // Why the last takeBook got nothing (shown in the order's error).
  let bookWhy = "";
  async function takeBook(e) {
    const pick = it => bookIs(it, e), what = enchText(e.name, e.level, namer());
    const why = [];
    const shown = list => { const m = new Map(); for (const it of list) for (const x of (B().storedEnchants(it, namer()).length ? [B().storedEnchants(it, namer()).map(x => enchText(x.name, x.level, namer())).join(" + ")] : [it.name])) m.set(x, (m.get(x) || 0) + (it.count || 1)); return [...m].map(([k, n]) => `${n} ${k}`).join(", ") || "nothing"; };
    // From the enchantment's own chest (the librarian's, e.g. "Critical") and from the storage
    // network, in the order Settings say (the owner: "give us the option to prioritise one or the other").
    const fromChest = async () => {
      if (!bookInChest(e)) return 0;
      let got = 0, held = null;
      const r = await CH().withNamedChest(bot, { goals, walk, say, check, name: e.name, known: chestSpots(e.name), remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 }, async w => {
        held = w.slots.slice(0, w.inventoryStart).filter(Boolean);
        if (INV().emptyInWindow(w) < 1) { why.push(`no free slot in the bot's inventory at the "${e.name}" chest`); return { done: true }; }
        got += await INV().takeFromChest(bot, w, "enchanted_book", { keepFree: 0, check, max: 1, pick });
        return { done: true };
      });
      if (got) return got;
      if (held) why.push(`the "${e.name}" chest holds ${shown(held)}, no ${what}`);
      else why.push(r.problems[0] || `couldn't open the "${e.name}" chest`);
      say(`no ${what} from its chest (${why[why.length - 1]})`);
      return 0;
    };
    const fromStorage = async () => {
      if (!bookInStorage(e)) { why.push(`storage has no ${what}`); return 0; }
      // Only the chests the index says hold this very book, nearest first (the owner: "storage said it had
      // a Fortune VII but the bot found none": it tried the 20 nearest chests with any enchanted book).
      const chests = [...new Map(rowsOf("enchanted_book").filter(r => bookIs(r.item, e)).map(r => [r.chest.id, r.chest])).values()];
      const r = await CH().takeFromNetwork(bot, { api: api(), item: "enchanted_book", need: 1, pick, chests, maxVisits: chests.length, goals, walk, say, check, by: "kits", keepFree: 0 });
      for (const p of r.problems) problem(p);
      if (!r.got) why.push(r.problems[0] || `storage said it had a ${what} but the bot found none`);
      return r.got;
    };
    const order = store.config().bookFirst === "storage" ? [fromStorage, fromChest] : [fromChest, fromStorage];
    for (const f of order) { const got = await f(); if (got) { M.got(ek(e.name, e.level)); return got; } }
    bookWhy = why.join("; ");
    return 0;
  }
  async function takeExtra(x, n) {
    const r = await CH().takeFromNetwork(bot, { api: api(), item: x.item, need: n, goals, walk, say, check, by: "kits", keepFree: 1, exact: true });
    for (const p of r.problems) problem(p);
    return r.got;
  }

  // ---- The anvil (the Auto anvil's settings) ----
  // The Auto anvil plugin's settings (spare anvils, return command) with kits' own anvil spot.
  const anvilCfg = () => ({ ...(shared().anvil?.config?.() || {}), anvil: store.config().anvil || shared().anvil?.config?.()?.anvil || null });
  const anvilPos = () => { const a = anvilCfg().anvil; if (!a) throw new Error("set the kits anvil (Kits page)"); return new Vec3(a.x, a.y, a.z); };
  // 1.1.34 (12-27): no way to walk to the anvil twice in 10 minutes (a bot stood on a ledge
  // it could only drop onto, and kit orders failed for hours): the anvil return
  // command (or /home) once, at most every 10 minutes, then one more walk from where it lands.
  let noWayAt = [], noWayHomeAt = -Infinity;
  async function goNear(p, what) {
    const d = bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5));
    if (d <= 4) return;
    const c = anvilCfg();
    if (d > 200 && c.anvilReturnCommand) {
      say(`going back with ${c.anvilReturnCommand}`);
      try { await lib("teleport").teleportStill(bot, c.anvilReturnCommand, { waitMs: (c.returnWaitSeconds || 10) * 1000 + 15000, say, interrupted: () => !active }); } catch (e) { say(`${c.anvilReturnCommand}: ${e.message}`, "alert"); }
    }
    say(`walking to the ${what} at ${fmt(p)}`);
    try { await walk(new goals.GoalNear(p.x, p.y, p.z, 3), `the ${what}`, Math.max(60000, d * 1500)); if (what === "anvil") noWayAt = []; return; }
    catch (e) {
      if (what !== "anvil" || !/no path/i.test(String(e && e.message))) throw e;
      noWayAt = noWayAt.filter(t => now() - t < 10 * 60000); noWayAt.push(now());
      if (noWayAt.length < 2 || now() - noWayHomeAt < 10 * 60000) throw e;
    }
    noWayHomeAt = now(); noWayAt = [];
    const cmd = c.anvilReturnCommand || "/home";
    say(`no way to walk to the anvil from here, twice in 10 minutes; going back with ${cmd}`, "alert");
    try { await lib("teleport").teleportStill(bot, cmd, { waitMs: (c.returnWaitSeconds || 10) * 1000 + 15000, say, interrupted: () => !active }); } catch (e) { say(`${cmd}: ${e.message}`, "alert"); }
    const d2 = bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5));
    if (d2 <= 4) return;
    say(`walking to the ${what} at ${fmt(p)}`);
    await walk(new goals.GoalNear(p.x, p.y, p.z, 3), `the ${what}`, Math.max(60000, d2 * 1500));
  }
  // 1.1.19: a bot far from the kits area (the owner 2026-12-17: a bot respawned at an RTP
  // spot very far away and spent an hour failing to take pieces from storage chests
  // it couldn't see) goes back first. Returns false while it is still away.
  let homeTriedAt = 0;
  async function backHome() {
    let p; try { p = anvilPos(); } catch { return true; }
    const far = () => bot.entity.position.distanceTo(p) > 200;
    if (!far()) return true;
    // Just joined: the bot stands at a placeholder spot near 0, 0 until the server says where it is.
    const me = bot.entity.position;
    if (Math.abs(me.x) < 3 && Math.abs(me.z) < 3) { await nap(3000); if (!far()) return true; }
    const c = anvilCfg(), cmd = c.anvilReturnCommand || "/home";
    if (now() - homeTriedAt < 2 * 60000) return false;
    homeTriedAt = now();
    set("working", `the bot is at ${fmt(bot.entity.position)}, far from the kits area; going back with ${cmd}`, "alert");
    try { await lib("teleport").teleportStill(bot, cmd, { waitMs: (c.returnWaitSeconds || 10) * 1000 + 15000, say, interrupted: () => !active }); } catch (e) { say(`${cmd}: ${e.message}`, "alert"); }
    for (let i = 0; i < 20 && far(); i++) await nap(500);
    if (far()) { set("waiting", `still far from the kits area after ${cmd} (at ${fmt(bot.entity.position)}); trying again in 2 min`, "alert"); return false; }
    say(`back near the kits area`, "info");
    return true;
  }
  // 1.1.23: a small block that breaks in one hit on the anvil spot is broken first (a player_head
  // sat there from 16:54 UTC and no bot could place an anvil for 20+ minutes). Only blocks like
  // heads, flowers, torches, snow, carpets, buttons; never a real block.
  const SOFT = /(_head|_skull|_flower|_sapling|_carpet|_button|torch|_pressure_plate|_banner)$|^(snow|short_grass|tall_grass|grass|fern|large_fern|dead_bush|dandelion|poppy|cobweb|vine|moss_carpet|flower_pot|candle|lever|rail|redstone_wire|tripwire|string|scaffolding|sea_pickle|lily_pad)$/;
  async function clearSpot(p) {
    const b = bot.blockAt(p);
    if (!b || !SOFT.test(b.name)) return;
    say(`a ${b.name} is on the anvil spot ${fmt(p)}; breaking it`, "alert");
    try { await bot.lookAt(p.offset(0.5, 0.5, 0.5), true); await bot.dig(b, true); } catch (e) { say(`breaking the ${b.name}: ${e.message}`, "info"); }
    await nap(500);
  }
  async function ensureAnvil() {
    const p = anvilPos();
    await goNear(p, "anvil");
    if (A().isAnvil(bot.blockAt(p))) return;
    say(`no anvil at ${fmt(p)}; placing one`, "info");
    if (!items().some(i => A().ANVILS.includes(i.name))) {
      for (const n of A().ANVILS) { if (items().some(i => A().ANVILS.includes(i.name))) break; let st = 0; try { st = api()?.stock?.(n, { plain: false }) || 0; } catch {} if (st > 0) await CH().takeFromNetwork(bot, { api: api(), item: n, need: 1, goals, walk, say, check, by: "kits", keepFree: 1 }); }
      // 1.1.28: stored anvils are all renamed ("Repair Kit"), so the plain-only count saw none
      // and every broken anvil cost a failed piece. Another bot may also have placed one meanwhile.
      if (A().isAnvil(bot.blockAt(p))) return;
      if (!items().some(i => A().ANVILS.includes(i.name))) throw new Error(`no anvil at ${fmt(p)} and none to place (the Auto anvil job gets more when it runs)`);
      await goNear(p, "anvil");
    }
    await clearSpot(p);
    await A().placeAnvil(bot, p, { goals, walk, say, check });
  }
  let calmed = null;
  // Like the Auto anvil (1.0.11): Kill Aura off at the anvil and chests; while the XP farm
  // farms, no override of ours at all (the farm sets its own Kill Aura rules).
  function calm(mode) {   // "anvil" | "farm" | null
    const c = shared().combat;
    if (!c?.setOverride || calmed === mode) return;
    if (mode === "anvil") c.setOverride(id, "kits", { killAura: false, auraDefend: false });
    else c.clearOverride?.(id, "kits");
    calmed = mode;
  }
  async function farmTo(lv, why) {
    const xp = shared().xpfarm;
    if (!xp?.farmTo) throw new Error(`needs XP level ${lv} (has ${level()}) and the XP farm plugin isn't running`);
    const missing = xp.ready?.(id);
    if (missing) throw new Error(`needs XP level ${lv} for ${why}, and the XP farm isn't set up for this bot: ${missing}`);
    const unlock = await lock(team.farm, farmSpot(), "the XP farm");
    if (level() >= lv) { unlock(); return; }
    state.farmTo = lv; calm("farm");
    set("farming XP", `farming XP to level ${lv} for ${why} (started at level ${level()})`, "info");
    farming = xp.farmTo(id, lv, { owner: "Kits" });
    // What Kill Aura is doing while it farms (the owner: "hes not swinging his sword"), from Combat.
    const started = level(), base = `farming XP to level ${lv} for ${why} (started at level ${started})`;
    const watch = setInterval(() => {
      try {
        const c = shared().combat, st = c?.stats?.(id), f = c?.forced?.(id);
        const aura = !c ? "the Combat plugin is off: nothing gets killed" : [st?.aura ? `Kill Aura: ${st.aura}` : null, f ? `${f.killAura ? "on" : "OFF"}${f.by.length ? ` (set by ${f.by.join(", ")})` : ""}` : null, st ? `${st.hits || 0} hits` : null].filter(Boolean).join(", ");
        state.detail = `${base}; ${aura}`;
      } catch {}
    }, 2000);
    try { await farming.done; } finally { clearInterval(watch); unlock(); farming = null; state.farmTo = null; if (active) calm("anvil"); }
    check();
  }
  async function feed() {
    const ae = shared().autoeat;
    if (!ae?.safePoint || bot.currentWindow) return;
    try { await ae.safePoint(bot, { say: (t, kind) => notify(`Kits: ${t}`, kind) }); } catch (e) { log("warn", `Kits: auto eat: ${e.message}`); }
    check();
  }

  // ---- Enchanting one piece ----
  // books: the presets' enchantments still missing on the piece. Plans the cheapest order,
  // then runs it at the anvil step by step.
  async function enchant(o, g) {
    let piece = items().find(it => baseIs(it, g.item) && enchSet(it).length && !finished(it, g) && ours(o, it))
      || items().filter(it => fresh(it, g.item)).sort((a, b) => (B().repairCost(a) - B().repairCost(b)))[0];
    if (!piece) throw new Error(`the ${label(g.item)} isn't in the inventory`);
    if (!enchSet(piece).length && !ours(o, piece)) swapWip(o, null, wipKey(piece));
    const on = new Set(enchSet(piece));
    // The books it carries for enchantments the piece lacks (with many enchantments the books
    // come in batches that fit the inventory; buildUnit calls this again for the rest).
    // Whatever the piece really carries counts too (a level it has at or above the preset's).
    const lv = new Map(B().storedEnchants(piece, namer()).map(e => [B().key(e.name), e.level]));
    const todo = g.enchants.filter(e => !on.has(ek(e.name, e.level)) && !covered(g, e) && !((lv.get(B().key(e.name)) || 0) >= e.level) && items().some(x => bookIs(x, e)));
    if (!todo.length) return { done: finished(piece, g) };
    const bookList = todo.map(e => { const it = items().find(x => bookIs(x, e)); const info = it ? B().storedEnchants(it, namer())[0] : null; return { e, name: e.name, level: e.level, id: info?.id || e.name, rc: it ? B().repairCost(it) : 0 }; });
    const limit = store.config().limit;
    const p = order.plan({ rc: B().repairCost(piece) }, bookList, { limit, cap: store.config().costCap, merge: !!store.config().mergeBooks, bookMult: B().bookMult, points: B().pointsForLevel });
    if (!p) throw new Error(`no order keeps every anvil step at ${limit} levels or less for ${g.name}; raise "most levels for one step" or split the enchantments`);
    if (p.overLimit) throw new Error(`${g.name}: putting ${bookList.length} more books on one at a time needs ${p.maxStep} levels at the dearest step, over the ${limit} you allow (each trip through the anvil raises the piece's cost). If your server has no "Too Expensive!" cap, set "most levels for one step" to 0 in the Kits settings`);
    state.steps = p.steps.map(s => ({ ...s, done: false }));
    say(`${g.name}: ${p.steps.length} anvil steps, about ${p.levels} levels (${p.points} XP points), at most ${p.maxStep} at once`, "info");
    // The anvil slots of each step: the piece (with the books it already got) or a (merged) book.
    // (on = what the piece had before this plan; a side with the item lists the books already on it.)
    const sig = side => [...new Set([...(side.item ? on : []), ...side.books.map(i => ek(bookList[i].name, bookList[i].level))])].sort().join(",");
    const itemKey = books => `${CI().isKey(g.item) ? g.item : CI().baseOf(g.item)}|${sig({ item: true, books })}`;
    const find = (w, side) => {
      const want = sig(side);
      for (let s = w.inventoryStart; s < w.inventoryEnd; s++) {
        const it = w.slots[s]; if (!it) continue;
        if (side.item ? !baseIs(it, g.item) : it.name !== "enchanted_book") continue;
        if (enchSet(it).join(",") === want && (!side.item || ours(o, it))) return s;
      }
      return null;
    };
    // 1.1.33 (2026-12-27, the owner: a Red Matter Pickaxe on the ground): farming XP fills the inventory
    // with bones and arrows, and an anvil hands back what doesn't fit by dropping it. a bot's
    // step 2 of a Bot Pickaxe ran with a full inventory and the pickaxe ended on the ground. Before
    // every step: room first (what the order doesn't need goes to the dumpchest), never the anvil
    // with fewer free slots than core asks for, and a piece that isn't in the inventory any more,
    // or a result that didn't arrive, is looked for on the ground at once.
    const pieceThere = side => !side.item || items().some(it => baseIs(it, g.item) && enchSet(it).join(",") === sig(side) && ours(o, it));
    async function sweepFor(isItem, why) {
      say(`${why}; looking for it on the ground nearby`, "alert");
      let got = 0;
      try { if (typeof A().pickUpNearby === "function") got = await A().pickUpNearby(bot, { goals, walk, radius: 8, say, match: it => isItem ? baseIs(it, g.item) : it.name === "enchanted_book" }); }
      catch (e) { say(`looking on the ground: ${e.message}`, "alert"); }
      log("warn", `Kits: ${why}; walked to ${got} matching item${got === 1 ? "" : "s"} on the ground`);
      await lib.pace(bot, "window", 600);
    }
    const room = () => Math.max(2, A().ROOM || 0);   // kits carries matter gear: 2 free at least
    for (const [n, step] of p.steps.entries()) {
      check(); await feed();
      const what = `${g.name} step ${n + 1}/${p.steps.length}`;
      let swept = false;
      for (let tries = 0; ; tries++) {
        if (tries > 4) throw new Error(`${what}: the anvil kept asking for more levels`);
        if (level() < step.cost) await farmTo(step.cost, what);
        if (!swept && !pieceThere(step.left)) { swept = true; await sweepFor(true, `the ${label(g.item)} for ${what} isn't in the inventory`); }
        await makeRoom(o, room() + 1);
        if (freeSlots() < room()) throw new Error(`${what}: no room in the inventory for the anvil (${freeSlots()} free, even after emptying what it doesn't need); what doesn't fit would drop on the ground`);
        let r;
        const unlockAnvil = await lock(team.anvil, "anvil", "the anvil");
        try {
        await ensureAnvil(); calm("anvil");
        set("enchanting", `${what} at the anvil (XP level ${level()})`);
        const w = await A().openAnvil(bot, anvilPos(), { goals, walk, say });
        try {
          const a = find(w, step.left), b = find(w, step.right);
          if (a == null || b == null) throw new Error(`${what}: ${a == null ? (step.left.item ? `the ${label(g.item)}` : "a book") : "a book"} for this step isn't in the inventory`);
          const want = [sig(step.left), sig(step.right)].filter(Boolean).join(",").split(",").filter(Boolean).sort().join(",");
          r = await A().combine(bot, w, a, b, { expect: it => enchSet(it).join(",") === want && (step.left.item ? baseIs(it, g.item) : it.name === "enchanted_book"),
            level, maxCost: limit, check, say, log: (lvl, m) => log(lvl, `Kits: ${m}`) });
        } finally {
          if (bot.currentWindow === w) { try { bot.closeWindow(w); } catch {} }
          A().syncInventory(bot, w, (lvl, m) => log(lvl, `Kits: ${m}`));
          await lib.pace(bot, "window", 300);
        }
        } finally { unlockAnvil(); }   // between steps (farming, other bots) the anvil is free
        if (r && r.missing) await sweepFor(!!step.left.item, `${what}: the anvil's result didn't arrive in the inventory`);
        if (r.status === "done" || r.status === "broke") {
          state.combines++; state.levelsSpent += r.cost || 0; state.steps[n].done = true;
          log("info", `Kits: ${what} for ${r.cost} levels`);
          break;
        }
        if (r.status === "need-level") {
          // The anvil's real price. A price above the cap we assumed raises the cap for next time.
          if (r.cost) { step.cost = r.cost; const cap = store.config().costCap; if (cap > 0 && r.cost > cap) { store.setConfig({ costCap: r.cost }); log("info", `Kits: the server asked ${r.cost} levels for one step; estimates now use that as its highest price`); } }
          else step.cost += 1;
          continue;
        }
        if (r.status === "too-expensive") throw new Error(`${what}: the anvil ${r.limit ? `asks ${r.cost} levels, more than the most you allow (${r.limit})` : `says "Too Expensive!"${r.cost != null ? ` (${r.cost} levels)` : ""}`}`);
        if (step.left.item) { problem(`${g.name} step: the anvil won't put ${step.right.books.map(i => `${bookList[i].name} ${roman(bookList[i].level)}`).join(", ")} on the ${label(g.item)} (${r.status}) this time; it tries again after the other pieces, before packing`); return { done: false, skipped: true }; }
        throw new Error(`${what}: the anvil ${r.status === "wrong-result" ? "would make a different book" : "showed no result"} for those books`);
      }
      // The order's record of its piece (so it is never mistaken for the bot's own gear).
      if (step.left.item) swapWip(o, itemKey(step.left.books), itemKey([...step.left.books, ...step.right.books]));
    }
    const all = new Set([...on, ...bookList.map(b => ek(b.name, b.level))]);
    if (g.enchants.some(e => !all.has(ek(e.name, e.level)))) return { done: false };   // more books in the next batch
    piece = items().find(it => finished(it, g) && ours(o, it));
    if (!piece) throw new Error(`the ${g.name} isn't finished after all steps (check the bot's inventory)`);
    return { done: true };
  }

  // ---- Shulker box ----
  async function pack(o, want) {
    const c = store.config();
    if (!c.packSpot) throw new Error("set the packing spot on the Kits page (where it places the shulker box to fill it)");
    const names = shulkerNames(o);
    // 1.1.14: a full shulker box can look empty (the server doesn't send what's inside, so the
    // index row has no contents; storage keeps them in shulker_contents). Only boxes in slots
    // storage knows nothing about are taken, slot by slot. A placed box that turns out not to be
    // empty goes back to the dumpchest (checked below).
    // 1.1.37: with no plain empty box, an empty box
    // that has a name ("Starter Kit", "Food") is used, when the Kits page allows it. The kit keeps
    // that name; the regear, the kits count and the delivery all go by colour and contents.
    const named = c.namedShulkers !== false;
    const empty = it => names.includes(it.name) && !contents(it).length;
    const fresh = () => items().find(it => empty(it) && !it.customName) || (named ? items().find(it => empty(it) && it.customName) : undefined);
    if (!fresh()) {
      // Plain boxes first, then named ones with "kit" in the name, then the other named ones.
      const tiers = [{ row: r => !r.item.customName, live: it => !it.customName }];
      if (named) tiers.push({ row: r => !!r.item.customName && kitName(r.item), live: it => !!it.customName }, { row: r => !!r.item.customName && !kitName(r.item), live: it => !!it.customName });
      take: for (const tier of tiers) {
        for (const n of names) {
          const rows = emptyBoxRows(n, named).filter(tier.row); if (!rows.length) continue;
          const byChest = new Map(); for (const r of rows) { if (!byChest.has(r.chest.id)) byChest.set(r.chest.id, { chest: r.chest, slots: new Set() }); byChest.get(r.chest.id).slots.add(r.slot); }
          for (const { chest, slots } of byChest.values()) {
            const r = await CH().takeFromNetwork(bot, { api: api(), item: n, need: 1, pick: it => it.name === n && !contents(it).length && tier.live(it) && slots.has(it.slot), chests: [chest], maxVisits: 1, goals, walk, say, check, by: "kits", keepFree: 0 });
            for (const p of r.problems) problem(p);
            if (r.got || fresh()) break;
          }
          if (fresh()) break take;
        }
        if (fresh()) break;
      }
    }
    const box = fresh();
    if (!box) throw new Error(`no empty ${names.length === 1 ? label(names[0]) : "shulker box"} to pack the kit in`);
    const p = new Vec3(c.packSpot.x, c.packSpot.y, c.packSpot.z);
    await goNear(p, "packing spot");
    const placed = bot.blockAt(p);
    if (placed && /shulker_box$/.test(placed.name)) throw new Error(`there's already a shulker box at the packing spot ${fmt(p)}: break it or empty it first`);
    say(`placing the ${label(box.name)} at ${fmt(p)}`);
    await A().placeItemAt(bot, p, { names: [box.name], isPlaced: b => !!b && /shulker_box$/.test(b.name), what: "shulker box", goals, walk, say, check });
    // Fill it: by kind and count, so the bot's own food or tools stay with it.
    const w = await lib("open").openChest(bot, p, { goals, walk, say, label: `shulker box at ${fmt(p)}` });
    // Not empty after all (a full box that looked empty): close, break it, pick it up, hand it
    // to the dumpchest and try again later. Never pack into it or deliver it as the kit (1.1.14:
    // kit #4 went out as someone's full box while the bot kept all 8 pieces).
    const inside = w.slots.slice(0, w.inventoryStart).filter(Boolean);
    if (inside.length) {
      INV().closeWin(bot, w); await lib.pace(bot, "window", 300);
      say(`the shulker box wasn't empty (${inside.reduce((a, it) => a + it.count, 0)} items inside); putting it back`, "alert");
      const bl = bot.blockAt(p);
      if (bl && /shulker_box$/.test(bl.name)) {
        await lib("hands").holdSafe(bot);
        await bot.dig(bl, true);
        for (let t = 0; t < 30 && !items().some(it => isShulker(it) && contents(it).length); t++) { if (t === 3 || t === 15) { try { await walk(new goals.GoalBlock(p.x, p.y, p.z), "the dropped shulker box", 10000); } catch {} } await nap(300); }
      }
      // Its contents may not show in the inventory either, so every box of that colour goes that is
      // plain, or named when the one taken was (1.1.37); an empty one going back too is harmless.
      const full = it => isShulker(it) && (contents(it).length > 0 || (it.name === box.name && !it.customName === !box.customName));
      if (items().some(full) && api()) { try { await deliver(full, "the full shulker box", { dumpOnly: true }); } catch (e) { if (e?.name === "CancelledError") throw e; problem(`putting the full shulker box back: ${e.message}`); } }
      throw Object.assign(new Error("the shulker box it took wasn't empty; it went back to storage and the bot takes another"), { retry: true });
    }
    const left = want.map(x => ({ ...x }));
    try {
      for (let round = 0; round < 3 && left.some(x => x.n > 0); round++) {
        for (let s = w.inventoryStart; s < w.inventoryEnd; s++) {
          check();
          const it = w.slots[s]; if (!it) continue;
          const x = left.find(x => x.n > 0 && x.is(it) && it.count <= x.n); if (!x) continue;
          x.n -= it.count;   // before the click: topping up a stack in the box lowers it.count (1.1.43)
          await bot.clickWindow(s, 0, 1);
          await lib.pace(bot, "click", 150);
        }
        await INV().sync(bot, w);
        // Recount from the box itself (the server may have ignored a click).
        for (const x of left) { const inBox = w.slots.slice(0, w.inventoryStart).filter(it => it && x.is(it)).reduce((a, it) => a + it.count, 0); x.n = x.total - inBox; }
      }
    } finally { INV().closeWin(bot, w); await lib.pace(bot, "window", 300); }
    const short = left.filter(x => x.n > 0);
    if (short.length) problem(`didn't fit or wasn't carried: ${short.map(x => `${x.n} ${x.label}`).join(", ")}`);
    // Break it and pick it up.
    say("breaking the shulker box to pick it up");
    const pick = items().filter(i => /_pickaxe$/.test(i.name) && !i.customName && !CI().keyOf(i)).sort((a, b) => enchSet(a).length - enchSet(b).length)[0];
    if (pick) { try { await bot.equip(pick, "hand"); } catch {} } else await lib("hands").holdSafe(bot);
    const block = bot.blockAt(p);
    if (!block || !/shulker_box$/.test(block.name)) throw new Error(`the shulker box at ${fmt(p)} is gone`);
    // 1.1.24: the server can ignore a dig (order 17: the box was "broken" but never showed up).
    // It digs again while the box is still there, then walks to the dropped item itself (it
    // can roll off the spot), for up to ~25 seconds, before it gives up.
    const stillBox = () => /shulker_box$/.test(bot.blockAt(p)?.name || "");
    for (let d = 1; d <= 3; d++) {
      check();
      try { await bot.dig(bot.blockAt(p), true); } catch (e) { say(`breaking the shulker box (try ${d}): ${e.message}`, "info"); }
      for (let i = 0; i < 10 && stillBox(); i++) await nap(200);
      if (!stillBox()) break;
      await lib.pace(bot, "wait", 800 * d);
    }
    if (stillBox()) throw new Error(`the shulker box at ${fmt(p)} didn't break after 3 tries; the kit is still in it there`);
    const filled = () => items().find(it => isShulker(it) && contents(it).length);
    const dropped = () => Object.values(bot.entities).filter(e => e.name === "item" && e.position.distanceTo(p.offset(0.5, 0.5, 0.5)) < 8)
      .find(e => { try { return /shulker_box$/.test(e.getDroppedItem?.()?.name || ""); } catch { return false; } });
    for (let t = 0; t < 80 && !filled(); t++) {
      if (t % 8 === 2) {
        const e = dropped(), at = e ? e.position.floored() : p;
        try { await walk(new goals.GoalBlock(at.x, at.y, at.z), "the dropped shulker box", 8000); } catch {}
      }
      await nap(300);
    }
    if (!filled()) throw new Error(`broke the shulker box at ${fmt(p)} but didn't pick it up (look for it there)`);
    return filled();
  }

  // ---- Output ----
  // A pick that hands over exactly ONE item that match() says. Counted live (the open chest's
  // player slots while depositing), never with a flag: the deposit calls the pick several times
  // per item, and 1.0.x's "given" flag made it hand over nothing (the owner: "he never put the sword
  // in [the] chest" though the order said done).
  function one(match) {
    const held = () => { const w = bot.currentWindow; const list = w ? INV().playerSlots(w).map(sl => w.slots[sl]).filter(Boolean) : items(); return list.filter(match).length; };
    const start = held();
    return it => !!it && match(it) && held() > start - 1;
  }
  async function deliver(pick, what, { dumpOnly = false } = {}) {
    const c = store.config();
    if (c.output === "chest" && !dumpOnly) {
      say(`putting ${what} into the output chest at ${fmt(c.outputChest)}`);
      const r = await CH().useChest(bot, c.outputChest, { goals, walk, say, label: `output chest at ${fmt(c.outputChest)}` }, w => INV().putIntoChest(bot, w, pick, { check }));
      if (!r.value) throw new Error(`the output chest at ${fmt(c.outputChest)} didn't take ${what} (full?)`);
      return;
    }
    const dump = CH().dumpChestName(store.db);
    say(`putting ${what} into "${dump}" (the storage bot sorts it)`);
    const r = await CH().depositNamed(bot, { goals, walk, say, check, name: dump, known: chestSpots(dump), pick, remember: store.remember, forget: store.forget, probeRadius: 24, probeMax: 32 });
    if (r.left) throw new Error(`${what} didn't go into "${dump}"${r.problems.length ? `: ${r.problems.slice(0, 2).join("; ")}` : " (full?)"}`);
  }
  // Books it carries for presets but didn't use go back into storage (the dumpchest).
  async function putBackBooks(o) {
    const es = piecesOf(o).flatMap(allOf);
    const extra = it => es.some(e => bookIs(it, e)) || (it.name === "enchanted_book" && enchSet(it).length > 1);
    if (!items().some(extra) || !api()) return;
    await deliver(extra, "the books it didn't use", { dumpOnly: true }).catch(e => problem(`putting books back: ${e.message}`));
  }
  // A full inventory (the owner: "no room in the inventory for the Bot Sword and its books (0 free)
  // ... make it not do that"): everything the order doesn't need goes into the dumpchest first.
  // Kept: tools, weapons, armour and other gear, food, totems, anvils, shulker boxes, this
  // order's pieces, books and kit extras.
  const KEEP = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots|shulker_box)$|^(shears|bow|crossbow|trident|mace|shield|elytra|fishing_rod|turtle_helmet|totem_of_undying|anvil|chipped_anvil|damaged_anvil|flint_and_steel|brush)$/;
  // XP-stand loot counts as food in the registry, but nobody eats it: 20 stacks of rotten flesh
  // from the zombie farm filled the kits bot and failed kit #50 (1.1.31). It goes to the dumpchest.
  const JUNK_FOOD = new Set(["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish"]);
  function spare(o) {
    const es = piecesOf(o).flatMap(g => g.enchants), xs = extrasOf(o);
    return it => !!it && !KEEP.test(it.name) && !KEEP.test(CI().keyOf(it) ? CI().baseOf(CI().keyOf(it)) : it.name)
      && !(bot.registry?.foodsByName?.[it.name] && !JUNK_FOOD.has(it.name)) && !es.some(e => bookIs(it, e)) && !xs.some(x => CI().matches(it, x.item) || it.name === x.item);
  }
  // Unenchanted matter gear (red matter swords from crafting) beyond what this order still
  // needs: the slots it may hand in (the owner: the bot was full of red matter swords it kept as
  // "gear"). The bot's own gear is enchanted, so it's never among them.
  function spareMatter(o) {
    const need = new Map();
    for (const g of piecesOf(o)) if (CI().isKey(g.item) && !items().some(it => ours(o, it) && baseIs(it, g.item))) need.set(g.item, (need.get(g.item) || 0) + 1);
    const plainKey = it => { const k = it && CI().keyOf(it); return k && !CI().neverCraft?.(k) && !enchSet(it).length && !ours(o, it) ? k : null; };
    // Counted live (in the open chest window's player slots while depositing), so exactly the
    // surplus goes and the order's pieces stay.
    const held = k => { const w = bot.currentWindow; const list = w ? INV().playerSlots(w).map(sl => w.slots[sl]).filter(Boolean) : items(); return list.filter(x => plainKey(x) === k).length; };
    return it => { const k = plainKey(it); return !!k && held(k) > (need.get(k) || 0); };
  }
  async function makeRoom(o, want) {
    if (freeSlots() >= want) return;
    const extraGear = spareMatter(o), sp = spare(o);
    const pick = it => sp(it) || extraGear(it);
    if (!items().some(pick) || !api()) return;
    set("working", "emptying its inventory into the dumpchest to make room");
    await deliver(pick, "what it doesn't need for this order", { dumpOnly: true });
  }

  // ---- One piece: plain gear (or a started one) from storage, its books, the anvil ----
  async function buildPiece(o, g, pieces, i) {
    const c = store.config(), own = helper ? null : pk(o, o.made || 0, i);   // what a helper stored for this piece
    state.piece = `${g.name} (${i + 1}/${pieces.length})`;
    // Only the main bot writes the order's message: a helper's "1/2: Bot Sword" used to overwrite
    // the main bot's waiting reason, so the owner saw no reason at all (1.1.8).
    if (!helper) store.updateOrder(o.id, { message: `${o.made + 1}/${o.count}: ${g.name}` });
    await makeRoom(o, Math.max(3, c.keepFree + 2));
    const partial = () => items().find(it => baseIs(it, g.item) && enchSet(it).length && !finished(it, g) && ours(o, it));
    // Small batches are fine (the owner: "he doesn't need to collect all of the books at once, he can
    // apply them as he needs"): the piece plus one book is enough. Books other pieces of the
    // order carry go back to the dumpchest first if that's what it takes.
    const pieceHere = () => !!partial() || spareFresh(g.item) > 0;
    const forThis = it => g.enchants.some(e => bookIs(it, e));
    if (freeSlots() < (pieceHere() ? 1 : 2)) {
      const other = it => it.name === "enchanted_book" && !forThis(it) && piecesOf(o).some(p => p.enchants.some(e => bookIs(it, e)));
      if (items().some(other) && api()) await deliver(other, "books for the order's other pieces (taken again later)", { dumpOnly: true });
    }
    if (freeSlots() < (pieceHere() ? 1 : 2) && !(pieceHere() && items().some(forThis)))
      throw new Error(`no room in the inventory for the ${g.name} and one book (${freeSlots()} free, even after emptying what it doesn't need; it carries only gear, food, totems, anvils and this order's things)`);
    // A started piece it carries that the order lost track of (wip lost on a restart): it's this order's again.
    if (!partial() && !items().some(it => finished(it, g) && ours(o, it))) {
      const lost = items().find(it => startedFor(it, g) && !ours(o, it) && !wipOthers(o).includes(wipKey(it)));
      if (lost) { swapWip(o, null, wipKey(lost)); say(`using the started ${g.name} it carries`); }
    }
    // A helper takes only unfinished ones: a finished piece in storage is the main bot's to pack
    // (1.1.9: helpers took finished swords out and put them straight back, over and over).
    if (!partial() && !items().some(it => finished(it, g) && ours(o, it)) && startedInStorage(g, { unfinished: helper, own }).length) {
      set("working", `taking a started ${g.name} from storage`);
      try { await takeStarted(o, g, { unfinished: helper, own }); } catch (e) { if (e?.name === "CancelledError") throw e; problem(`taking a started ${g.name}: ${e.message}`); }
    }
    if (!partial() && !items().some(it => finished(it, g) && ours(o, it)) && spareFresh(g.item) < 1) {
      set("working", `taking a ${label(g.item)} from storage`);
      if (!(await takeGear(g.item))) throw Object.assign(new Error(`couldn't take a plain ${label(g.item)} from storage`), { retry: true });
    }
    // Books for what the piece lacks, as many as fit (no limit on enchantments: big presets go
    // in batches), then the anvil; again until the piece is finished.
    for (let batch = 0; ; batch++) {
      check();
      if (batch > 40) throw new Error(`${g.name}: too many batches of books`);
      const cur = partial() || items().find(it => finished(it, g) && ours(o, it));
      if (cur && finished(cur, g)) break;
      // Nothing to put on (a preset without enchantments, or what it is crafted with is all it needs): the
      // plain piece is the finished piece. Before 1.1.40 this ended in "no room for its books".
      if (!cur && g.enchants.every(e => covered(g, e))) {
        const it = items().find(it => fresh(it, g.item)); if (!it) throw Object.assign(new Error(`couldn't take a plain ${label(g.item)} from storage`), { retry: true });
        swapWip(o, null, wipKey(it)); break;
      }
      const on = new Set(cur ? enchSet(cur) : []);
      for (const e of g.enchants) {
        if (on.has(ek(e.name, e.level)) || items().some(it => bookIs(it, e))) continue;
        if (freeSlots() < 1) break;
        set("working", `taking a ${enchText(e.name, e.level, namer())} book`);
        if (!(await takeBook(e))) { notFound.set(ek(e.name, e.level), { at: now(), storage: rawInStorage(e), chest: rawInChest(e) }); throw Object.assign(new Error(`couldn't take a ${enchText(e.name, e.level, namer())} book${bookWhy ? `: ${bookWhy}` : ""}${makeBook(e)}`), { retry: true }); }
        notFound.delete(ek(e.name, e.level));
      }
      let carried = g.enchants.filter(e => !on.has(ek(e.name, e.level)) && items().some(it => bookIs(it, e))).length;
      if (!carried) { await makeRoom(o, Math.max(3, c.keepFree + 2)); for (const e of g.enchants) { if (on.has(ek(e.name, e.level)) || items().some(it => bookIs(it, e))) continue; if (freeSlots() < 1) break; if (await takeBook(e)) break; } carried = g.enchants.filter(e => !on.has(ek(e.name, e.level)) && items().some(it => bookIs(it, e))).length; }
      if (!carried) throw new Error(`no room in the inventory for ${g.name}'s books (${freeSlots()} free)`);
      if (carried < g.enchants.filter(e => !on.has(ek(e.name, e.level))).length) say(`${g.name}: ${carried} books fit now; the rest come in the next batch`);
      const r = await enchant(o, g);
      if (r.skipped) { await putBackBooks(o); break; }
      if (r.done) break;
    }
  }

  // ---- One unit (one kit or one piece) ----
  async function buildUnit(o) {
    const pieces = piecesOf(o), c = store.config();
    // Plain pieces the bot carries now that aren't the order's are its own.
    const wipFresh = new Map(); for (const k of wipOf(o)) if (k.endsWith("|")) wipFresh.set(k.slice(0, -1), (wipFresh.get(k.slice(0, -1)) || 0) + 1);
    // Matter gear is never the bot's own: crafting on this bot leaves what it made for the order
    // in the inventory (the owner: "stuck in a loop, he has a bunch of redmatter pics in his inventory").
    ownFresh = new Map([...new Set(pieces.map(g => g.item))].map(item => [item, CI().isKey(item) ? 0 : Math.max(0, freshCount(item) - (wipFresh.get(item) || 0))]));
    const skipped = [];
    for (const [i, g] of pieces.entries()) {
      check(); await feed();
      // Already finished and carried (an earlier try): count it.
      const done = items().filter(it => finished(it, g) && ours(o, it)).length, need = pieces.slice(0, i + 1).filter(x => x === g).length;
      if (done >= need) continue;
      // A helper bot's piece: wait while it works on it; once it is in storage, take it finished.
      const key = pk(o, o.made || 0, i), cl = team.claims.get(key);
      if (claimedByOther(o, o.made || 0, i)) {
        if (cl.state !== "stored" || !arrived(key, cl, g)) { skipped.push(`${g.name} (${cl.name} ${cl.state === "working" ? "is making it" : cl.state === "holding" ? "is putting it in storage" : "put it in storage; waiting for it to be sorted"})`); continue; }
        // The claim keeps the piece for this order until the bot has it (takeStarted). Three tries, then
        // it is made again.
        try { await buildPiece(o, g, pieces, i); }
        catch (e) { if (e.retry && team.claims.get(key) === cl && (cl.tries = (cl.tries || 0) + 1) >= 3) team.claims.delete(key); throw e; }
        team.claims.set(key, { by: id, name, state: "working" });
        continue;
      }
      team.claims.set(key, { by: id, name, state: "working" });
      await buildPiece(o, g, pieces, i);
    }
    if (skipped.length) throw Object.assign(new Error(`waiting for ${skipped.join(", ")}`), { retry: true, helper: true });
    // 1.1.26: a piece whose anvil step was refused ("tries again after the other pieces, before
    // packing") was packed unfinished: kit #33 went out with leggings missing Protection VI.
    // Try those pieces again now; if one still isn't finished, keep the order queued.
    const unfinished = () => [...new Set(pieces)].filter(g => g.enchants.length && items().filter(it => finished(it, g) && ours(o, it)).length < pieces.filter(x => x === g).length);
    for (let pass = 0; pass < 2 && unfinished().length; pass++) {
      for (const g of unfinished()) {
        check(); await feed();
        state.problems = state.problems.filter(m => !m.startsWith(`${g.name} step`));
        log("info", `Kits: ${g.name}: trying the refused anvil step again before packing (try ${pass + 1} of 2)`);
        await buildPiece(o, g, pieces, pieces.indexOf(g));
      }
    }
    const left = unfinished();
    if (left.length) throw Object.assign(new Error(`${left.map(g => g.name).join(", ")} isn't finished (the anvil refused a step); trying again shortly instead of packing it unfinished`), { retry: true });
    if (o.type === "gear") {
      const g = pieces[0];
      const it = items().find(x => baseIs(x, g.item) && ours(o, x) && (finished(x, g) || enchSet(x).length)) || (!g.enchants.length && items().find(x => fresh(x, g.item)));
      if (!it) throw new Error(`the ${g.name} isn't in the inventory`);
      const k = wipKey(it);
      await deliver(one(x => wipKey(x) === k && baseIs(x, g.item)), `the ${g.name}`);
      swapWip(o, k, null);
      return;
    }
    // Kit: extras, then the shulker box.
    for (const x of extrasOf(o)) {
      check();
      const carried = items().filter(it => CI().matches(it, x.item)).reduce((a, it) => a + it.count, 0);
      if (carried < x.count) {
        set("working", `taking ${x.count - carried} ${label(x.item)}`);
        const got = await takeExtra(x, x.count - carried);
        if (got < x.count - carried) throw Object.assign(new Error(`got only ${carried + got} of ${x.count} ${label(x.item)} from storage`), { retry: true });
      }
      if (!(o.without || []).some(w => w.x === x.item)) M.got(`item:${x.item}`);
    }
    const want = [];
    for (const g of new Set(pieces)) {
      const n = pieces.filter(x => x === g).length;
      const skipped = state.problems.some(p => p.startsWith(`${g.name} step`));
      want.push({ is: it => baseIs(it, g.item) && (g.enchants.length ? ours(o, it) && (skipped || finished(it, g)) : fresh(it, g.item)), n, total: n, label: g.name });
    }
    for (const x of extrasOf(o)) want.push({ is: it => CI().matches(it, x.item), n: x.count, total: x.count, label: label(x.item) });
    set("packing", `packing ${o.name} into a shulker box`, "info");
    const box = await pack(o, want);
    const boxSig = JSON.stringify(contents(items().find(x => x.slot === box.slot) || box).map(c => [c?.name, c?.count]));
    await deliver(one(x => isShulker(x) && contents(x).length && JSON.stringify(contents(x).map(c => [c?.name, c?.count])) === boxSig), `the ${o.name} kit`);
    store.updateOrder(o.id, { wip: [] });
  }

  async function runOrder(o) {
    state.order = o.id; state.problems = []; state.steps = [];
    for (let made = o.made || 0; made < o.count; ) {
      check();
      await api()?.refresh?.(bot, { goals, walk, say, check });   // no storage plugin: look into the picked chests
      const before = JSON.stringify(o.without || []);
      tidyClaims(); dropGone(o);
      o.without = agreed(o);
      let sv = survey(o);
      // Books of level II and up: this bot makes them itself with the Auto anvil plugin's code.
      let mk = null;   // (not "made": that is the unit counter of this loop)
      const toMake = (sv.make || []).filter(m => m.must || !M.rested(ek(m.e.name, m.e.level)));
      if (!sv.ready && toMake.length) { mk = await makeBooks(o, toMake); if (mk.made) sv = survey(o); }
      // 1.1.40: what no bot can get for a while and isn't a must is left out of this unit.
      let due = Infinity, soon = [];
      if (!sv.ready) {
        const cut = leaveOut(o, sv.gaps, mk?.passing); due = cut.due; soon = cut.soon;
        if (cut.without.length > o.without.length) { o.without = cut.without; sv = survey(o); }
      }
      if (JSON.stringify(o.without) !== before) {
        store.updateOrder(o.id, { without: o.without });   // the helper bots go by it too
        if (o.without.length) { const m = store.missing(); set("working", `${o.name}: making it without ${withoutText(o).join(", ")}: ${[...new Set(o.without.map(keyOfCut))].map(k => m[k] ? `${o.without.length > 1 ? `${m[k].what}: ` : ""}${M.why(k, m[k])}` : null).filter(Boolean).join("; ")}`, "info"); }
      }
      // What the book making said (the owner saw only "3 Protection VI to make at the anvil" while it sat idle).
      reportNeeds();
      if (!sv.ready && mk?.notes.length) { const open = new Set((sv.gaps || []).map(g => g.k)); sv.why = [...sv.why.filter(w => !/ to make at the anvil$/.test(w)), ...mk.notes.filter(n => open.has(n.k)).map(n => realText(n.text, needs.find(b => b.waited && ek(b.name, b.level) === n.k)))]; }
      if (!sv.ready) {
        // 1.1.21: book making stopped by passing trouble (the server didn't answer the anvil click)
        // tries again in a minute, not checkMinutes (it sat 10 min each time, 35 min at 4/10).
        const mins = mk?.notes.some(n => TRANSIENT.test(n.text)) ? 1 : Math.min(store.config().checkMinutes, due);
        const text = [...sv.why, ...(soon.length ? [`made without ${soon.join(" and ")} if ${soon.length > 1 ? "they aren't" : "it isn't"} there in ${due} min`] : []), ...(o.without.length ? [`goes without ${withoutText(o).join(", ")}`] : [])].join("; ");
        store.updateOrder(o.id, { status: "waiting", retryAt: now() + mins * 60000, message: `waiting: ${text}` });
        set("waiting", `${o.name}: ${text}`, "info");
        return "waiting";
      }
      // Borrow the anvil bot (between the Auto anvil's own orders).
      if (!busyNow) { busyNow = true; await onBusy(); }
      store.updateOrder(o.id, { status: "running", retryAt: null, message: `${made + 1}/${o.count}: starting` });
      try { await buildUnit(o); }
      // A retry keeps its claims: the pieces it started stay its own.
      catch (e) { if (e.retry) { if (!e.helper) problem(e.message); else set("waiting", `${o.name}: ${e.message}`); store.updateOrder(o.id, { status: "queued", message: `${e.message}; looking again` }); return "later"; } throw e; }
      for (const k of [...team.claims.keys()]) if (k.startsWith(`${o.id}:${made}:`)) team.claims.delete(k);   // this unit is packed
      made++; state.made++;
      M.countLeft([...new Set(o.without.map(keyOfCut))]);
      const leftOut = [...new Set([...(store.orders().find(x => x.id === o.id)?.leftOut || []), ...withoutText(o)])];
      o.made = made; o.without = [];   // (o.made: the claims and the survey of the next unit go by it)
      store.updateOrder(o.id, { made, without: [], leftOut, message: `made ${made} of ${o.count}` });
      set("working", `made ${o.name} (${made} of ${o.count})`, "info");
    }
    await putBackBooks(o);
    store.updateOrder(o.id, { status: "done", message: `made ${o.count} ${o.name}${(l => l?.length ? ` without ${l.join(", ")}` : "")(store.orders().find(x => x.id === o.id)?.leftOut)}${state.problems.length ? ` (${state.problems.slice(0, 2).join("; ")})` : ""}` });
    return "done";
  }

  // -> true when it made at least one book (look again), false when none could be made now.
  async function makeBooks(o, list) {
    const an = shared().anvil; if (!an?.makeOn) return { made: false, notes: [], passing: new Set() };
    let made = false; const notes = [], passing = new Set();   // passing: stopped by a restart or a slow server, says nothing about the books
    for (const { e, n } of list) {
      check();
      const what = enchText(e.name, e.level, namer());
      if (!busyNow) { busyNow = true; await onBusy(); }
      set("making books", `${o.name}: making ${n} ${what} at the anvil (Auto anvil plugin, on this bot)`, "info");
      store.updateOrder(o.id, { status: "running", message: `making ${n} ${what} at the anvil` });
      calm(null);
      // Kits keeps the job itself (settings kits_books); nothing goes into the Auto anvil's list.
      // count: what is missing now, not what was when the job began (1.1.42).
      const jk = `${id}:${ek(e.name, e.level)}`, old = store.bookJobs()[jk], record = old ? { ...old, count: (old.made || 0) + n } : null;
      const job = an.makeOn(bot, id, { name: e.name, level: e.level, count: n, record, save: rec => store.setBookJob(jk, rec),
        config: { anvil: anvilCfg().anvil, output: "keep", botId: id },
        notify: (t, k) => notify(t.replace(/^Auto anvil: /, "Kits: "), k), log });
      making = job;
      let r; try { r = await job.promise; } finally { making = null; }
      check();
      const have = items().filter(it => bookIs(it, e)).length;
      if (r?.status === "done") store.setBookJob(jk, null);
      const k = ek(e.name, e.level);
      if (r?.status === "done" && have > 0) { made = true; notFound.delete(k); if (have >= n) M.got(k); continue; }
      if (r?.status === "done") { passing.add(k); notes.push({ k, text: `${n} ${what}: the anvil job said done, but the bot carries none (looking again)` }); continue; }
      const text = `${n} ${what}: ${r?.message || r?.status || "not made yet"}`;
      if (r?.status === "queued" || TRANSIENT.test(text)) passing.add(k); else M.tried(k, r?.message);
      notes.push({ k, text });
      if (r?.status === "failed") problem(`making ${text}`); else say(text);
    }
    return { made, notes, passing };
  }
  function giveBack() { calm(null); if (busyNow) { busyNow = false; onIdle(); } }
  let laterStreak = 0;
  // 1.1.43: an order that can't go on now ("later") rests, 30 s and longer each time up to 5 minutes, and the
  // next one that can be made has its turn. With no other the bot goes on with it after the short pause below.
  const rest = new Map();   // order id -> { n, until }
  const resting = o => rest.get(o.id)?.until > now();
  const goRest = o => { const n = (rest.get(o.id)?.n || 0) + 1; rest.set(o.id, { n, until: now() + Math.min(300000, 30000 * n) * napScale }); };
  function pickOrder() {
    const due = store.dueOrders(now());
    return due.find(o => !resting(o)) || due.sort((a, b) => rest.get(a.id).until - rest.get(b.id).until)[0] || null;
  }
  const flakes = new Map();   // order id -> transient failures in a row
  const TRANSIENT = /didn't open|no reply to the click|window closed|closed by itself|Took to long to decide path|timed? ?out|EPIPE|ECONNRESET|invalid operation|refused the connection|disconnect|No path to the goal|path was stopped|goal (was )?changed|bot (died|respawned)/i;   // 1.1.20: a blocked walk (the owner's 10-kit order failed at 3/10 on "No path to the goal!" walking to the anvil)
  async function loop() {
    while (active) {
      await new Promise(r => setImmediate(r));   // never loop without letting the rest of TorikBot run
      try {
        if (!online() || !bot.entity) { set("waiting", "waiting for the bot to be in game"); await nap(3000); continue; }
        tidyClaims();
        const o = pickOrder();
        if (o && !(await backHome())) { await nap(30000); continue; }
        if (!o) {
          state.order = null; state.piece = null; giveBack(); reportNeeds({ idle: true });
          M.recheck((k, r) => r.item ? extraInStorage(r.item) > 0 : bookInStorage(r) + bookInChest(r) > 0);
          const w = store.orders().filter(x => x.status === "waiting");
          // Each waiting order with what it waits for (the owner saw only "waiting for Bot Kit, Bot Kit").
          const helping = o => [...team.claims.entries()].filter(([k, c]) => k.startsWith(`${o.id}:`) && c.by !== id)
            .map(([k, c]) => `${c.name} ${c.state === "working" ? "is making" : c.state === "holding" ? "finished and is storing" : "stored"} piece ${Number(k.split(":")[2]) + 1}`);
          const why = o => `#${o.id} ${o.name}: ${String(o.message || "").replace(/^waiting: /, "") || "waiting"}${(h => h.length ? ` (helpers: ${h.join(", ")})` : "")(helping(o))}`;
          set(w.length ? "waiting" : "idle", w.length ? `next look in ${Math.max(0, Math.ceil((Math.min(...w.map(x => x.retryAt || 0)) - now()) / 60000))} min; ${w.map(why).join(" | ")}` : "no orders; order a kit or a piece of gear on the Kits page");
          await nap(5000); continue;
        }
        set("working", `${o.name}: starting`);
        try {
          const r = await runOrder(o);
          if (r === "done") flakes.delete(o.id);
          // The anvil bot goes back unless another order is ready to run now: an order waiting
          // for books (often books the Auto anvil makes on this very bot) or retrying later must
          // not keep it (the owner: "the kitbot should be switching to anvil and then making those books").
          if (r !== "done" || !store.nextOrder(now())) giveBack();
          // 1.0.20: an order that gives up straight away ("later" with nothing to wait for) came
          // round again at once with no real pause, which starved TorikBot's event loop: the
          // dashboard and every other bot froze. Always pause before the next look.
          if (r === "later") {
            goRest(o);
            laterStreak++;
            const next = store.dueOrders(now()).find(x => !resting(x));
            if (next) say(`${o.name} (#${o.id}) can't go on now; ${next.name} (#${next.id}) has its turn`);
            else await nap(Math.min(60000, 5000 * laterStreak));
          } else { laterStreak = 0; rest.delete(o.id); }
        } catch (e) {
          if (e?.name === "CancelledError" || !active) { store.updateOrder(o.id, { status: "queued", message: "stopped; carries on when Kits starts again" }); break; }
          // 1.1.16: the server not answering a click (a chest or the anvil "didn't open", a window
          // that closed, a path that took too long) is the server being slow, not a reason to give
          // up the kit (order 8 failed on its last piece over one unanswered anvil click). Up to 8
          // in a row per order, then it fails as before.
          const flaky = TRANSIENT.test(e?.message || "") && (flakes.set(o.id, (flakes.get(o.id) || 0) + 1), flakes.get(o.id) <= 8);
          if (flaky || e?.name === "InterruptedError" || !online() || !bot.entity || store.INTERRUPTED?.test(e?.message || "")) {
            // Keeps its books and its piece; the order goes on where it was.
            if (flaky) log("warn", `Kits: ${o.name}: ${e.message}; trying again shortly (${flakes.get(o.id)} of 8)`);
            store.updateOrder(o.id, { status: "queued", message: `interrupted (${e.message}); picks up where it left off` });
            set("waiting", `${o.name} interrupted (${e.message}); carries on shortly`, "info");
            await nap(30000); continue;
          }
          // An order that only has its turn while another one rests: that one's pieces can take up the room.
          if (/no room in the inventory/.test(e?.message || "") && store.dueOrders(now()).some(x => x.id !== o.id && rest.has(x.id))) {
            goRest(o);
            store.updateOrder(o.id, { status: "queued", message: `${e.message}; looking again after the other order` });
            giveBack(); await nap(5000); continue;
          }
          releaseMine();
          store.updateOrder(o.id, { status: "failed", message: e.message });
          set("failed", `${o.name} failed: ${e.message}`, "alert");
          try { await putBackBooks(o); } catch {}
          giveBack();
        }
      } catch (e) {
        if (!active) break;
        set("retrying", e.message, "alert");
        await nap(10000);
      }
    }
  }
  // ---- A helper bot: one piece at a time, finished pieces into storage ----
  // A piece is taken only when its gear and books are already there (the main bot asks crafting
  // and the Auto anvil for what is missing), so helpers never order things twice.
  function readyPiece(o, g) {
    if (!g.enchants.some(e => !covered(g, e))) return false;   // nothing to put on: the main bot just takes it
    const best = startedInStorage(g, { unfinished: true })[0], carried = items().find(it => (startedFor(it, g) && !finished(it, g) || fresh(it, g.item)) && !ours(o, it));
    const on = new Set(carried ? enchSet(carried) : best ? best.set : []);
    if (!carried && !best && gearInStorage(g.item) + (CI().isKey(g.item) ? freshCount(g.item) : 0) < 1) return false;
    return g.enchants.every(e => covered(g, e) || on.has(ek(e.name, e.level)) || items().some(it => bookIs(it, e)) || bookInStorage(e) + bookInChest(e) > 0);
  }
  const cooldown = new Map();   // piece key -> until: a helper failed on it
  // 1.1.32: what the open orders look like (a new or retried order, a piece made, a claim taken
  // or given back changes it): an idle helper looks for work again at once when it changes.
  let looks = 0;
  const idle = { sig: "", gap: 0, until: 0 };
  const orderSig = () => store.orders().filter(x => ["queued", "running", "waiting"].includes(x.status))
    .map(x => `${x.id}:${x.status}:${x.made || 0}/${x.count}:${x.retryAt || 0}:${(x.wip || []).join(";")}:${(x.without || []).map(keyOfCut).join(",")}`).join("|") + `#${[...team.claims.keys()].join(",")}`;
  function findWork() {
    tidyClaims();
    rowsCache = new Map();
    try {
      for (const o of store.orders()) {
        if (!["queued", "running", "waiting"].includes(o.status)) continue;
        const pieces = piecesOf(o);
        // 1.1.9: finished pieces already in storage cover that many unclaimed pieces of the order;
        // a helper only makes what is still missing (it used to make or re-store them again).
        const open = new Map(), done = new Map();
        for (let u = o.made || 0; u < o.count; u++) pieces.forEach((g, i) => { if (!team.claims.has(pk(o, u, i))) open.set(g, (open.get(g) || 0) + 1); });
        for (const g of open.keys()) done.set(g, finishedInStorage(g));
        // ...and the finished pieces the main bot already carries for this order (its record;
        // 1.1.13: after a restart a helper made a second axe while the main bot held one).
        for (const k of o.wip || []) { const [it, set = ""] = k.split("|"); for (const g of open.keys()) if (g.item === it && set && doneSet(g, set.split(","))) { done.set(g, done.get(g) + 1); break; } }
        for (let u = o.made || 0; u < o.count; u++) for (const [i, g] of pieces.entries()) {
          if (team.claims.has(pk(o, u, i)) || (cooldown.get(pk(o, u, i)) || 0) > now()) continue;
          if ((done.get(g) || 0) > 0) { done.set(g, done.get(g) - 1); continue; }
          if (readyPiece(o, g)) return { o, u, i, g, pieces };
        }
      }
    } finally { rowsCache = null; }
    return null;
  }
  // Finished pieces it still holds go into the dumpchest; -> true when it holds none.
  async function handOver() {
    for (const [key, c] of team.claims) {
      if (c.by !== id || c.state !== "holding") continue;
      const o = store.orders().find(x => x.id === c.o);
      if (!o || !items().some(x => wipKey(x) === c.k && baseIs(x, c.g.item))) { team.claims.delete(key); continue; }
      try {
        await deliver(one(x => wipKey(x) === c.k && baseIs(x, c.g.item)), `the finished ${c.g.name} (for ${o.name})`, { dumpOnly: true });
        swapWip(o, c.k, null);
        team.claims.set(key, { by: id, name, state: "stored", k: c.k });   // k: kept for this piece (heldFor)
        set("working", `put the finished ${c.g.name} in storage for ${o.name}`, "info");
      } catch (e) {
        if (e?.name === "CancelledError") throw e;
        set("waiting", `holding the finished ${c.g.name} for ${o.name}: ${e.message}; trying again in 30 s`, "alert");
        return false;
      }
    }
    return true;
  }
  // 1.1.32: a started piece a helper carries with no claim on it went unseen by everyone. Claims
  // live in memory, so a restart (or a failed step) leaves the piece in the helper's inventory;
  // readyPiece skips it as the order's own, and the main bot can't see a helper's inventory, so
  // the order asked crafting for a new one (order #65's half-made Bot Sword sat in a helper's
  // inventory after the 23:42 Docker restart on 2026-12-26). Between pieces a helper puts such a
  // piece into the dumpchest: in storage the main bot or any helper finds it as a started piece.
  // Only unfinished pieces (a finished one may be the helper's own gear).
  function leftovers() {
    const mine = new Set([...team.claims.values()].filter(c => c.by === id && c.k).map(c => c.k));
    const out = [], used = new Set();
    for (const o of store.orders()) {
      if (!["queued", "running", "waiting"].includes(o.status)) continue;
      const pieces = piecesOf(o);
      for (const k of o.wip || []) {
        if (mine.has(k)) continue;
        const it = items().find(x => !used.has(x) && wipKey(x) === k && pieces.some(g => startedFor(x, g) && !finished(x, g)));
        if (it) { used.add(it); out.push({ o, k, it, g: pieces.find(g => startedFor(it, g) && !finished(it, g)) }); }
      }
    }
    return out;
  }
  let leftoverPause = 0;   // after a failed hand-back: tried again in 5 minutes, work goes on meanwhile
  async function returnLeftovers() {
    if (!helper || now() < leftoverPause) return;
    for (const { o, k, g } of leftovers()) {
      try {
        set("working", `putting the started ${g.name} back into storage for ${o.name} (nobody is working on it)`, "info");
        await deliver(one(x => wipKey(x) === k && startedFor(x, g) && !finished(x, g)), `the started ${g.name} (for ${o.name})`, { dumpOnly: true });
        swapWip(o, k, null);
      } catch (e) {
        if (e?.name === "CancelledError") throw e;
        leftoverPause = now() + 5 * 60000 * napScale;
        set("waiting", `couldn't put the started ${g.name} back into storage for ${o.name}: ${e.message}; trying again in 5 minutes`, "alert");
        return;
      }
    }
  }
  async function helperLoop() {
    while (active) {
      await new Promise(r => setImmediate(r));
      try {
        if (!online() || !bot.entity) { set("waiting", "waiting for the bot to be in game"); await nap(3000); continue; }
        if (!(await backHome())) { await nap(30000); continue; }
        if (!(await handOver())) { await nap(30000); continue; }
        await returnLeftovers();
        // 1.1.32: while nothing is ready it looks again after 10 s, then 20, 40 ... up to every
        // 2 minutes. Each look parses every stored red matter base item (about 1,500 netherite and
        // diamond gear rows, 12 MB of JSON): one look every 10 s was 3% of all CPU while it waited.
        const sig = orderSig();
        if (sig === idle.sig && now() < idle.until) { onIdle(); await nap(Math.min(10000, Math.max(1000, (idle.until - now()) / napScale))); continue; }
        looks++;
        const w = findWork();
        if (!w) {
          idle.gap = sig === idle.sig ? Math.min(120000, Math.max(10000, idle.gap * 2)) : 10000;
          idle.sig = sig; idle.until = now() + idle.gap * napScale;
          state.order = null; state.piece = null; onIdle(); set("idle", "helping: no piece is ready to work on (gear and books first)"); await nap(10000); continue;
        }
        idle.sig = ""; idle.gap = 0; idle.until = 0;
        const { o, u, i, g, pieces } = w, key = pk(o, u, i);
        team.claims.set(key, { by: id, name, state: "working" });
        state.order = o.id; state.problems = [];
        set("working", `helping with ${o.name}: the ${g.name}`, "info");
        try {
          await onBusy();
          ownFresh = new Map([[g.item, CI().isKey(g.item) ? 0 : freshCount(g.item)]]);
          await buildPiece(o, g, pieces, i);
          const it = items().find(x => finished(x, g) && ours(o, x));
          if (!it) throw new Error(`the ${g.name} isn't finished`);
          await putBackBooks(o);
          // Kept (and claimed) until it is in the dumpchest (the owner's was full): handOver() tries again.
          team.claims.set(key, { by: id, name, state: "holding", o: o.id, g, k: wipKey(it) });
          await handOver();
        } catch (e) {
          if (team.claims.get(key)?.by === id) team.claims.delete(key);
          if (e?.name === "CancelledError" || !active) break;
          cooldown.set(key, now() + 10 * 60000);   // other pieces (and the main bot) get a turn at this one
          set("waiting", `${o.name}, ${g.name}: ${e.message}; trying another piece shortly`, "alert");
          try { await putBackBooks(o); } catch {}
          onIdle();
          await nap(30000);
        }
      } catch (e) {
        if (!active) break;
        set("retrying", e.message, "alert");
        await nap(10000);
      }
    }
  }
  function start() {
    if (active) return; active = true; state.since = now();
    // After a restart or an update, waiting orders are looked at again straight away (the owner saw
    // the old reason until the 10-minute timer ran out).
    if (!helper) for (const o of store.orders()) if (o.status === "waiting") store.updateOrder(o.id, { retryAt: now() });
    reportNeeds();
    (helper ? helperLoop : loop)();
  }
  function stop() {
    active = false;
    releaseMine();
    try { farming?.stop(); } catch {}
    try { making?.stop(); } catch {}
    giveBack();
    wake?.();
    try { bot.pathfinder?.setGoal(null); } catch {}
    try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
    set("stopped");
  }
  const view = () => ({ ...state, id, name, helper, xp: bot.experience ? { level: bot.experience.level } : null, lent: false });
  return { start, stop, view, state, _goNear: goNear, _leftovers: leftovers, _looks: () => looks, _orderSig: () => orderSig(), _survey: survey, _missing: M, _openNeeds: openNeeds, _reportNeeds: reportNeeds, _piecesOf: piecesOf, _emptyBoxRows: emptyBoxRows, _enchant: enchant, _pack: pack, _buildUnit: buildUnit, _spare: spare, _spareMatter: spareMatter, _one: one, _enchSet: enchSet, _covered: covered, _finished: finished, _runOrder: runOrder, _findWork: findWork, _handOver: handOver, _pickOrder: pickOrder, _start: () => { active = true; } };
}
module.exports = { createRunner, contents, newTeam };
