// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// Villager trading, done the way a player does it and checked against the server:
//  1. right-click the villager and read the offers the server sends (trade_list);
//  2. pick the offer (select_trade): the server fills the payment slots from the inventory;
//  3. shift-click the result slot: the server repeats the trade while the payment covers
//     the price and the villager has stock;
//  4. count the output in the inventory (after asking the server for the real contents).
// Mineflayer's own bot.trade() is not used: it moves items with left-click pick/place and
// trusts its local copy, which goes wrong when the server runs a newer version than the bot.
const { villagerProfession } = require("./professions");
const { titleText } = require("../chest-title");
const inv = require("./inventory");
const extraComponents = it => require("../clicks").extraComponents(it);
const speed = require("../../bot/speed");   // bot speed (Settings → General)
const { wait } = inv;
const REACH = 3.2;

const nameOf = (bot, id) => bot.registry?.items?.[id]?.name || (id == null ? null : `item #${id}`);
// An offer from the raw trade_list packet (26.1 shape; older shapes have the same names).
function parseOffers(bot, packet) {
  return (packet?.trades || []).map((t, index) => {
    const in1 = t.inputItem1 ? { name: nameOf(bot, t.inputItem1.itemId), count: t.inputItem1.itemCount ?? 0 } : null;
    const r2 = t.inputItem2 && t.inputItem2.itemId != null ? t.inputItem2 : null;
    const in2 = r2 && r2.itemCount ? { name: nameOf(bot, r2.itemId), count: r2.itemCount } : null;
    const out = t.outputItem && t.outputItem.itemCount ? { name: nameOf(bot, t.outputItem.itemId), count: t.outputItem.itemCount, raw: t.outputItem } : null;
    const stack = (in1 && bot.registry?.itemsByName?.[in1.name]?.stackSize) || 64;
    let price = in1 ? in1.count : 0;
    if (in1 && t.demand !== undefined && t.specialPrice !== undefined) {
      const demandDiff = Math.max(0, Math.floor(in1.count * t.demand * (t.priceMultiplier || 0)));
      price = Math.min(Math.max(in1.count + t.specialPrice + demandDiff, 1), stack);
    }
    return { index, in1, in2, out, price, disabled: !!t.tradeDisabled, uses: t.nbTradeUses || 0, maxUses: t.maximumNbTradeUses || 0 };
  });
}
const soldOut = o => o.disabled || (o.maxUses > 0 && o.uses >= o.maxUses);
const describe = o => `${o.price}${o.in2 ? `+${o.in2.count}` : ""} ${o.in1?.name}${o.in2 ? ` + ${o.in2.name}` : ""} → ${o.out?.count} ${o.out?.name} (${Math.max(0, o.maxUses - o.uses)} left)`;

// RealisticVillagers (a server plugin) shows every villager as a fake
// PLAYER: its spawn packet is swapped for a player spawn with a random UUID, the tab-list
// entry is unlisted, creative, ping 20, and the villager data (profession) is stripped from
// its metadata. Right-clicking it opens the plugin's menu (a chest window) whose "Trade"
// item opens the real trading window. Players with a listed tab entry are real people.
const HIDDEN_NAME = "abcdefghijklmnño";   // RealisticVillagers' name for villagers without a nametag
function isRealisticVillager(bot, e) {
  if (!e || e.type !== "player" || e === bot.entity || !e.position) return false;
  if (e.username && e.username === bot.username) return false;
  const info = e.username ? bot.players?.[e.username] : null;
  if (!info) return true;                            // a player entity nobody is listed for
  if (e.username === HIDDEN_NAME) return true;
  return info.listed === false || (info.gamemode === 1 && info.ping === 20);
}
// Villagers near `center`, nearest-first along a walking route. Babies can't trade.
// kind "vanilla" (a real villager entity) or "realistic" (RealisticVillagers' fake player,
// profession unknown: its offers decide).
function findVillagers(bot, { center, radius = 32, profession = null } = {}) {
  const c = center || bot.entity.position;
  const near = e => e && e.position && e.position.distanceTo(c) <= radius;
  const list = Object.values(bot.entities || {}).filter(near)
    .map(e => e.name === "villager" && !isBaby(bot, e) ? { entity: e, kind: "vanilla", profession: villagerProfession(e) }
      : isRealisticVillager(bot, e) ? { entity: e, kind: "realistic", profession: null, name: e.username === HIDDEN_NAME ? null : e.username } : null)
    .filter(Boolean)
    // Unknown profession (metadata not readable): keep it, its offers decide.
    .filter(v => !profession || !v.profession || v.profession === profession);
  const out = []; let from = bot.entity.position;
  while (list.length) {
    list.sort((a, b) => a.entity.position.distanceTo(from) - b.entity.position.distanceTo(from));
    const v = list.shift(); out.push(v); from = v.entity.position;
  }
  return out;
}
// What the bot sees around `center` (for the console when no villager is found):
// "4 realistic villagers (Bob, Alice, ...), 2 players (Steve), 3 item_frame, ...".
function describeNearby(bot, { center, radius = 32 } = {}) {
  const c = center || bot.entity.position, counts = new Map(), rv = [], players = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.position.distanceTo(c) > radius) continue;
    if (isRealisticVillager(bot, e)) { rv.push(e.username === HIDDEN_NAME ? "(no name)" : e.username || "?"); continue; }
    if (e.type === "player") { const i = bot.players?.[e.username]; players.push(`${e.username || "?"}${i ? ` gm${i.gamemode} ping${i.ping}${i.listed === false ? " unlisted" : ""}` : " no tab entry"}`); continue; }
    const n = e.name || e.type || "unknown"; counts.set(n, (counts.get(n) || 0) + 1);
  }
  const parts = [];
  if (rv.length) parts.push(`${rv.length} RealisticVillagers villager${rv.length > 1 ? "s" : ""} (${rv.slice(0, 8).join(", ")}${rv.length > 8 ? ", ..." : ""})`);
  if (players.length) parts.push(`${players.length} player${players.length > 1 ? "s" : ""} (${players.slice(0, 6).join(", ")})`);
  for (const [n, k] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10)) parts.push(`${k} ${n}`);
  return parts.length ? parts.join(", ") : "no entities at all";
}
// The RealisticVillagers menu's Trade button: the item tagged ItemID "trade" in its
// custom data (Bukkit PublicBukkitValues), else an item named "Trade". "no-trades" means
// the villager is sold out of everything. Returns { slot, kind } or null.
function customId(item) {
  try {
    const s = JSON.stringify(item?.components || item?.nbt || null);
    const m = /itemid"\s*:\s*(?:\{[^{}]*?"value"\s*:\s*)?"([^"]+)"/i.exec(s);
    return m ? m[1].toLowerCase() : null;
  } catch { return null; }
}
function itemLabel(item) {
  let n = null;
  try { n = item.customName ? titleText(item.customName) : null; } catch {}
  return n || item.displayName || item.name;
}
function findTradeButton(w) {
  const top = w.inventoryStart ?? w.slots.length;
  let byName = null;
  for (let s = 0; s < top; s++) {
    const it = w.slots[s]; if (!it) continue;
    const id = customId(it);
    if (id === "trade" || id === "no-trades") return { slot: s, kind: id };
    const label = String(itemLabel(it) || "").replace(/§[0-9a-fk-or]/gi, "").trim();
    if (!byName && /^trade$/i.test(label)) byName = { slot: s, kind: "trade" };
    if (!byName && /^empty trades$/i.test(label)) byName = { slot: s, kind: "no-trades" };
  }
  return byName;
}
// What the menu's information item says about the villager, in the plugin's own wording (an owner may have
// changed it, then this stays empty): { job: "farmer", "none", "nitwit"..., baby }.
const MENU_JOBS = new Set(["armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman", "fletcher", "leatherworker", "librarian", "mason", "nitwit", "shepherd", "toolsmith", "weaponsmith"]);
function menuFacts(w) {
  const top = w.inventoryStart ?? w.slots.length;
  for (let s = 0; s < top; s++) {
    const lore = (Array.isArray(w.slots[s]?.components) ? w.slots[s].components : []).find(c => /^(minecraft:)?lore$/.test(c?.type))?.data; if (!Array.isArray(lore)) continue;
    const text = lore.map(l => { try { return titleText(l) || ""; } catch { return ""; } }).join("\n"), job = /^\s*profession:\s*([a-z]+)/im.exec(text)?.[1].toLowerCase(); if (!job) continue;
    return { job: job === "unemployed" || job === "none" ? "none" : MENU_JOBS.has(job) ? job : null, baby: /^\s*age stage:\s*(kid|baby)\b/im.test(text) };
  }
  return { job: null, baby: false };
}
function isBaby(bot, e) {
  const keys = bot.registry?.entitiesByName?.villager?.metadataKeys;
  const i = keys ? keys.indexOf("baby") : -1;
  return i >= 0 && (e.metadata || [])[i] === true;
}

// Distance from the bot's eyes to the villager's hitbox: what the game measures for a
// right-click (a player reaches 3 blocks; the server accepts a bit more).
function boxDistance(bot, e) {
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0), p = e.position, w = (e.width || .6) / 2, h = e.height || 1.95;
  const d = (v, lo, hi) => v < lo ? lo - v : v > hi ? v - hi : 0;
  return Math.hypot(d(eye.x, p.x - w, p.x + w), d(eye.y, p.y, p.y + h), d(eye.z, p.z - w, p.z + w));
}
const CLOSE = 2.8, MAX_REACH = 4;
// The villager's entity as the bot sees it NOW. RealisticVillagers sends its villagers again
// as new fake players (new entity id), for example after a skin change, so the entity found
// earlier goes away while the villager still stands there (the owner, 2026-12-16: "the villager is
// gone" for all 31 librarians). A removed entity is looked up again at the same spot: the
// nearest villager or RealisticVillagers player within `within` blocks. null = really gone.
function current(bot, entity, within = 2.5) {
  if (!entity) return null;
  if (entity.isValid !== false) return entity;
  const again = bot.entities?.[entity.id]; if (again?.position && again.isValid !== false && (again.name === "villager" || isRealisticVillager(bot, again))) return again;   // sent again as the same one
  const at = entity.position;
  if (!at) return null;
  let best = null, bestD = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e === bot.entity || e.isValid === false || !e.position) continue;
    if (!(e.name === "villager" || isRealisticVillager(bot, e))) continue;
    const d = e.position.distanceTo(at);
    if (d <= within && d < bestD) { best = e; bestD = d; }
  }
  return best;
}
// current(), waiting up to waitMs for the server to send the villager again. In a hall its neighbour stands two blocks away: in the
// moment a villager was away because its job changed, the bot read and used the neighbour's trades. So first only
// one at the same place counts, and one a few steps off only when nobody came back there.
async function live(bot, entity, waitMs = 3000) {
  const end = Date.now() + waitMs, wide = Date.now() + waitMs / 2;
  for (;;) {
    const e = current(bot, entity, Date.now() < wide ? .9 : 2.5);
    if (e || Date.now() >= end) return e;
    await wait(250);
  }
}
// Walk close enough to right-click the villager. Villagers wander, so look again after.
// Villagers in trading-hall cells often can't be reached by the pathfinder: when it doesn't
// move the bot, walk straight at the villager (stops at the cell wall).
async function approach(bot, entity, { goals, walk }) {
  const { straightWalk } = require("../open");
  const gone = () => new Error("the villager is gone (no villager at its spot any more)");
  entity = await live(bot, entity);
  if (!entity) throw gone();
  for (let i = 0; i < 3 && boxDistance(bot, entity) > CLOSE; i++) {
    entity = await live(bot, entity);
    if (!entity) throw gone();
    const p = entity.position, from = bot.entity.position.clone();
    try { await walk(new goals.GoalNear(p.x, p.y, p.z, 2), "a villager", 45000); } catch {}
    if (boxDistance(bot, entity) <= CLOSE) break;
    if (bot.entity.position.distanceTo(from) < .5) {
      const me = bot.entity.position, dir = me.minus(p), d = Math.hypot(dir.x, dir.z) || 1;
      const target = p.offset(dir.x / d * 1.2, 0, dir.z / d * 1.2);
      try { await straightWalk(bot, { x: target.x, y: me.y, z: target.z }, 6000); } catch {}
      if (bot.entity.position.distanceTo(from) < .3) break;   // can't get any closer
    }
  }
  entity = current(bot, entity) || entity;
  const dist = boxDistance(bot, entity);
  if (dist > MAX_REACH) throw new Error(`couldn't get within reach (${dist.toFixed(1)} blocks from its hitbox; a right-click reaches about ${MAX_REACH})`);
  return entity;   // the live entity (it may have been sent again with a new id)
}

// Right-click the villager and wait for its window and offers. Returns { window, offers }.
async function openMerchant(bot, entity, { timeoutMs = 8000, alsoHold = () => false } = {}) {
  entity = await live(bot, entity);
  if (!entity) throw new Error("the villager is gone (no villager at its spot any more)");
  await inv.holdSafeItem(bot, { alsoOk: alsoHold });
  const c = bot._client;
  const offersBy = new Map(); let opened = null;
  const onTrades = p => offersBy.set(p.windowId, p);
  const onOpen = p => { opened = p; };
  c.on("trade_list", onTrades); c.on("open_window", onOpen);
  try {
    try { await bot.lookAt(entity.position.offset(0, (entity.height || 1.95) * 0.85, 0), true); } catch {}
    // Two tries: a plain right-click, then a right-click at a point on the villager
    // (what the vanilla client sends first), in case the server wants that one.
    let w = null, about = null;
    for (let attempt = 1; attempt <= 2 && !w; attempt++) {
      const got = new Promise(res => bot.once("windowOpen", res));
      let t;
      const aim = entity.position.offset(0, (entity.height || 1.95) * 0.6, 0);
      Promise.resolve(attempt === 1 || typeof bot.activateEntityAt !== "function" ? bot.activateEntity(entity) : bot.activateEntityAt(entity, aim)).catch(() => {});
      w = await Promise.race([got, new Promise(res => { t = setTimeout(() => res(null), timeoutMs / 2); })]).finally(() => clearTimeout(t));
      if (!w && opened) break;   // it opened but the contents never came: a second click won't help
    }
    if (!w && opened && bot.currentWindow) inv.closeWin(bot, bot.currentWindow);
    if (!w) throw new Error(opened ? "the villager's window opened but its contents never arrived" : "the villager didn't open its trades (no reply to the right-click)");
    if (!/merchant|villager/i.test(String(w.type))) {
      // RealisticVillagers: its menu opened. Click its Trade button; the server swaps the
      // menu for the real trading window.
      const btn = findTradeButton(w); about = menuFacts(w);
      const title = titleText(w.title) || String(w.type);
      if (!btn) {
        const items = []; for (let s = 0; s < (w.inventoryStart ?? 0); s++) if (w.slots[s]) items.push(`${s}: ${itemLabel(w.slots[s])}${customId(w.slots[s]) ? ` [${customId(w.slots[s])}]` : ""}`);
        inv.closeWin(bot, w);
        throw new Error(`a "${title}" window opened instead of the villager's trades, with no Trade button (items: ${items.slice(0, 12).join("; ") || "none"})`);
      }
      if (btn.kind === "no-trades") { inv.closeWin(bot, w); throw Object.assign(new Error("has no trades left (the menu shows Empty trades)"), { code: "NO_TRADES", about }); }
      const got = new Promise(res => bot.once("windowOpen", res));
      let t;
      await speed.wait(bot, "click", 250);
      try { await bot.clickWindow(btn.slot, 0, 0); } catch {}
      const next = await Promise.race([got, new Promise(res => { t = setTimeout(() => res(null), 6000); })]).finally(() => clearTimeout(t));
      if (!next) { if (bot.currentWindow) inv.closeWin(bot, bot.currentWindow); throw new Error(`clicked Trade in the "${title}" menu, but no trading window opened`); }
      w = next;
      if (!/merchant|villager/i.test(String(w.type))) { inv.closeWin(bot, w); throw new Error(`clicked Trade in the "${title}" menu, but a ${w.type} window opened`); }
    }
    const end = Date.now() + 3000;
    while (!offersBy.has(w.id) && Date.now() < end) await wait(100);
    const packet = offersBy.get(w.id);
    if (!packet) { inv.closeWin(bot, w); throw new Error("the villager opened but its offers never arrived (they may not decode on this version)"); }
    return { window: w, offers: parseOffers(bot, packet), about };
  } finally { c.removeListener("trade_list", onTrades); c.removeListener("open_window", onOpen); }
}

// Do one offer as many times as the stock, the payment items and the inventory allow.
// match(offer) picks the offer. Returns { status, trades, gained, offer, offers, message }.
// status: done (sold out now), sold-out (already), no-trade, no-input, full, ignored.
// The enchantments an item carries, as a comparable key ("" = none or unreadable).
function dataKey(item) {
  const comps = item?.components || item?.raw?.components || [];
  const parts = [];
  for (const c of Array.isArray(comps) ? comps : []) {
    const t = String(c?.type || "").replace(/^minecraft:/, "");
    if (t !== "stored_enchantments" && t !== "enchantments") continue;
    const list = c.data?.enchantments || c.data || [];
    for (const e of Array.isArray(list) ? list : []) parts.push(`${String(e.id ?? e.name).toLowerCase().replace(/^minecraft:/, "")}:${e.level ?? e.lvl ?? 1}`);
  }
  return parts.sort().join(",");
}
async function tradeVillager(bot, entity, { match, check = () => {}, maxTrades = Infinity, alsoHold, roomFor } = {}) {
  let opened;
  try { opened = await openMerchant(bot, entity, { alsoHold }); }
  catch (e) { if (e.code === "NO_TRADES") return { status: "sold-out", trades: 0, gained: 0, offer: null, offers: [], message: e.message }; throw e; }
  const { window: w, offers } = opened;
  const result = { status: "done", trades: 0, gained: 0, offer: null, offers };
  try {
    const offer = offers.find(o => o.in1 && o.out && match(o));
    if (!offer) return { ...result, status: "no-trade", message: "doesn't have that trade" };
    result.offer = offer;
    if (soldOut(offer)) return { ...result, status: "sold-out", message: "is sold out of that trade" };
    // The bought item must be THIS offer's item. The owner (2026-12-14): once the chosen book
    // trade was used up, the server's result slot moved on to another book trade with the
    // same payment (emeralds + book) and the shift-click kept buying it (4 Healthsteal I).
    const sameOut = it => !!it && it.name === offer.out.name && (!outKey || dataKey(it) === outKey);
    const outKey = dataKey(offer.out.raw);
    const countOut = () => { let n = 0; for (const s of inv.playerSlots(w)) if (sameOut(w.slots[s])) n += w.slots[s].count; return n; };
    // Another open offer that takes the same payment: then one trade per click, each one checked.
    const shared = offers.some(o => o !== offer && !soldOut(o) && o.in1?.name === offer.in1.name && (o.in2?.name ?? null) === (offer.in2?.name ?? null));
    // What the bot has to pay with (payment slots count too, the server put them there).
    const have = name => inv.countInWindow(w, name) + [0, 1].reduce((n, s) => n + (w.slots[s]?.name === name ? w.slots[s].count : 0), 0);
    // Room checks. The owner (2026-12-14): the bot sometimes dropped its leftover books. Closing
    // the window gives the payment slots (0, 1) back to the inventory, and whatever has no
    // room falls on the ground, so every trade keeps room for them.
    const stackMax = it => it?.stackSize || bot.registry?.itemsByName?.[it?.name]?.stackSize || 64;
    const extra = it => JSON.stringify(extraComponents(it));
    const mergeRoom = (it, like = (a, b) => a.name === b.name && extra(a) === extra(b)) => {
      let n = 0; for (const s of inv.playerSlots(w)) { const x = w.slots[s]; if (x && like(x, it)) n += Math.max(0, stackMax(x) - x.count); } return n;
    };
    const slotsFor = it => { if (!it) return 0; const left = it.count - mergeRoom(it); return left > 0 ? Math.ceil(left / stackMax(it)) : 0; };
    const reserve = () => slotsFor(w.slots[0]) + slotsFor(w.slots[1]) + slotsFor(w.selectedItem);
    // How many more trades fit in the inventory, keeping room for the payment.
    const tradesFit = () => {
      const spare = inv.emptyInWindow(w) - reserve();
      const out = w.slots[2] || offer.out.raw || offer.out;
      const fits = Math.max(0, spare) * stackMax(out) + mergeRoom(out, x => sameOut(x));
      return Math.floor(fits / Math.max(1, offer.out.count || 1));
    };
    // Mineflayer's click code reads window.selectedTrade (set only by its own trade(),
    // The owner: "reading 'tradeDisabled'") and waits for slot updates with no time limit, so
    // give it a stand-in that skips the trade-specific waits, and cap the wait.
    const click = (slot, mode) => {
      w.selectedTrade = { tradeDisabled: true, inputItem1: null, inputItem2: null, hasItem2: !!offer.in2 };
      let t; return Promise.race([Promise.resolve(bot.clickWindow(slot, 0, mode)).catch(() => {}), new Promise(r => { t = setTimeout(r, 3000); })]).finally(() => clearTimeout(t));
    };
    result.giveBack = async () => {
      if (bot.currentWindow && bot.currentWindow !== w) return;
      for (let i = 0; i < 2 && (w.slots[0] || w.slots[1] || w.selectedItem); i++) {
        if (w.selectedItem) {
          const spot = inv.playerSlots(w).find(s => !w.slots[s]);
          if (spot != null) { await click(spot, 0); await speed.wait(bot, "click", 150); }
        }
        for (const s of [0, 1]) if (w.slots[s]) { await click(s, 1); await speed.wait(bot, "click", 150); }
        await inv.sync(bot, w);
      }
      const left = [0, 1].map(s => w.slots[s]).filter(Boolean);
      if (left.length) result.leftInSlots = left.map(it => `${it.count} ${it.name}`).join(", ");
    };
    let misses = 0;
    while (result.trades < maxTrades) {
      check();
      if (soldOut(offer)) { result.status = "done"; break; }
      if (have(offer.in1.name) < offer.price || (offer.in2 && have(offer.in2.name) < offer.in2.count)) { result.status = "no-input"; break; }
      if (roomFor && roomFor(w, offer) <= 0) { result.status = "full"; break; }
      const before = countOut();
      // Pick the offer: the server moves the payment into slots 0 and 1.
      bot._client.write("select_trade", { slot: offer.index });
      const fillEnd = Date.now() + 2000;
      while (!(w.slots[0]?.name === offer.in1.name && w.slots[0].count >= offer.price) && Date.now() < fillEnd) await wait(80);
      if (!w.slots[2]) await wait(250);
      // The result slot shows another trade's item: this one is used up.
      if (w.slots[2] && !sameOut(w.slots[2])) { result.status = "done"; result.otherResult = w.slots[2].name; break; }
      // No room for one more result next to the payment that comes back on close.
      const fit = tradesFit();
      if (fit < 1) { result.status = "full"; break; }
      // Shift-click the result: the server trades again while the payment still covers it.
      // Take ONE result with a plain click (and put it in an empty slot) when fewer trades are
      // wanted than the payment covers, or when another offer takes the same payment.
      const covers = Math.min(Math.floor(have(offer.in1.name) / offer.price), offer.in2 ? Math.floor(have(offer.in2.name) / offer.in2.count) : Infinity, offer.maxUses > 0 ? offer.maxUses - offer.uses : Infinity);
      // Also one at a time when the inventory can't hold every trade the payment covers:
      // a shift-click would fill it and leave payment that drops when the window closes.
      if (shared || maxTrades - result.trades < covers || fit < covers) {
        // Onto a stack of the same first: an empty slot for each one filled a bag with 24 single emeralds (2026-12-31).
        const own = inv.playerSlots(w), it = w.slots[2] || offer.out.raw || offer.out, free = own.find(s => sameOut(w.slots[s]) && extra(w.slots[s]) === extra(it) && w.slots[s].count + (offer.out.count || 1) <= stackMax(w.slots[s])) ?? own.find(s => !w.slots[s]);
        if (free == null) { result.status = "full"; break; }
        await click(2, 0);
        await speed.wait(bot, "click", 150);
        await click(free, 0);
      } else await click(2, 1);
      const end = Date.now() + 1500;
      while (countOut() <= before && Date.now() < end) await wait(80);
      await inv.sync(bot, w);
      const gained = countOut() - before;
      if (gained <= 0) {
        speed.report(bot, "click-ignored", "trade result");
        if (++misses >= 2) { result.status = "ignored"; break; }
        await speed.wait(bot, "wait", 500); continue;
      }
      misses = 0; speed.report(bot, "click-ok");
      const n = Math.max(1, Math.round(gained / offer.out.count));
      result.trades += n; result.gained += gained; offer.uses += n;
    }
    result.message = result.otherResult ? "that trade is used up (the result slot showed another trade, so it stopped)" : { done: "sold out now", "no-input": `ran out of ${offer.in1.name}`, full: "inventory full", ignored: "the server ignored the trade clicks" }[result.status] || "";
    return result;
  } finally {
    // Put the leftover payment (and anything on the cursor) back in the inventory BEFORE
    // closing: the server drops what it can't fit when the window closes.
    if (result.giveBack) await result.giveBack().catch(() => {});
    delete result.giveBack;
    inv.closeWin(bot, w); await speed.wait(bot, "window", 250);
  }
}
module.exports = { current, live, dataKey, parseOffers, findVillagers, describeNearby, isRealisticVillager, findTradeButton, boxDistance, approach, openMerchant, tradeVillager, soldOut, describe, REACH };
