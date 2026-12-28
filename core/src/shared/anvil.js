// The anvil itself: open it, combine two items (two books, or gear + a book), read the
// price, place a new anvil. Shared by the auto anvil and kits plugins (moved into core
// rc.50 from the anvil plugin).
//
// a test server runs a newer version than the bot speaks, through a translator, and the server
// sometimes ignores clicks. So every move is a shift-click (no cursor), and after each one
// the window is re-read from the server (core clicks: sync) before the next step:
//   - shift-click book A from the inventory: the anvil puts it in the first input slot (0),
//   - shift-click book B: it goes into slot 1,
//   - the server then fills the result slot (2) and sends the price as window property 0,
//   - shift-click the result: the server takes the levels and empties both inputs.
// No rename packet is sent at all: books have no custom name, so the server prices no rename.
// Mineflayer's own anvil.combine works out the price from old-style NBT and refuses books it
// doesn't understand (custom enchantments, levels past the maximum), so it isn't used.
const { Vec3 } = require("vec3");
const speed = require("../bot/speed");
const report = (bot, signal, detail) => { try { speed.report(bot, signal, detail); } catch {} };
const ANVILS = ["anvil", "chipped_anvil", "damaged_anvil"];
const isAnvil = b => !!b && ANVILS.includes(b.name);
const fmt = p => `${p.x}, ${p.y}, ${p.z}`;
const wait = ms => new Promise(r => setTimeout(r, ms));

// rc.97 (2026-12-27, a Red Matter Pickaxe on the ground): an anvil hands back what it holds when its
// window closes, and what doesn't fit in the inventory drops at the bot's feet. A kits bot used
// the anvil standing on the XP farm's drop spot with an inventory full of bones and arrows; the
// step said "done" and the pickaxe lay on the ground. So: no anvil work with a full inventory
// (nothing is touched), a free slot is checked again before taking the result, the result
// must really be in the inventory afterwards (moved off the cursor if the server left it there;
// otherwise the answer says missing: true so the caller can pick it up), and openAnvil first steps
// off an XP farm stand spot, where the grinder's drops land.
const ROOM = 1;
const freeIn = w => { let n = 0; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) if (!w.slots[s]) n++; return n; };
const safeTest = (f, it) => { try { return !!f(it); } catch { return false; } };
const countIn = (w, f) => { let n = 0; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const it = w.slots[s]; if (it && safeTest(f, it)) n += it.count || 1; } return n; };
const noRoom = free => Object.assign(new Error(`not enough room in the inventory for the anvil (${free} free slot${free === 1 ? "" : "s"}, needs ${ROOM}): what the anvil holds when it closes would drop on the ground`), { code: "NO_ROOM" });

// Window property 0 of an anvil = the price in levels. Listen from before the books go in.
function watchCost(bot, w) {
  let cost = null, at = 0;
  const h = p => { if (p && Number(p.windowId) === Number(w.id) && Number(p.property) === 0) { cost = Number(p.value); at = Date.now(); } };
  bot._client?.on?.("craft_progress_bar", h);
  return { get: () => cost, at: () => at, reset() { cost = null; at = 0; }, stop: () => bot._client?.removeListener?.("craft_progress_bar", h) };
}

// Combine the two books in window slots `slotA` and `slotB` (player part of the window).
// expect(item) says whether the result is the book wanted (the next level). level() = the
// bot's XP level now. Returns one of:
//   { status: "done", cost, result, missing }       the new book is in the inventory (missing: it isn't, see above)
//   { status: "need-level", cost }                  too few levels: both books are back in the inventory
//   { status: "too-expensive", cost }               the anvil shows no result (vanilla stops at 40 levels)
//   { status: "wrong-result", cost, result }        the anvil would make something else (nothing taken)
//   { status: "no-result" }                         the server never showed a result
//   { status: "broke", cost }                       the window closed after paying: the anvil broke
// Throws when clicks fail (both books are put back first where possible), and with code NO_ROOM
// when the inventory has too little room (rc.97).
async function combine(bot, w, slotA, slotB, { expect, level, maxCost = 0, check = () => {}, say = () => {}, log = () => {} }) {
  const clicks = require("./clicks").create(bot, w, { delayMs: 200, check, log });
  const cost = watchCost(bot, w);
  const IN = [0, 1], OUT = 2;
  const putBack = async () => { for (const s of IN) if (bot.currentWindow === w && w.slots[s]) await clicks.shift(s); };
  try {
    // Anything left in the inputs goes back into the inventory first (never touch the result
    // slot here: taking it would pay for whatever was left in the anvil).
    for (const s of IN) if (w.slots[s]) await clicks.shift(s);
    const free0 = freeIn(w);
    if (free0 < ROOM) throw noRoom(free0);
    if (!w.slots[slotA] || !w.slots[slotB]) throw new Error("a book to combine isn't where it was in the inventory");
    // Book A into slot 0, then book B into slot 1 (a shift-click fills the first empty input).
    for (const [input, slot] of [[0, slotA], [1, slotB]]) {
      for (let tries = 0; !w.slots[input]; tries++) {
        if (tries >= 3) { await putBack(); throw new Error("the server ignored the click that puts a book into the anvil (3 tries)"); }
        if (!w.slots[slot]) { await putBack(); throw new Error("a book to combine isn't where it was in the inventory"); }
        await clicks.click(slot, 0, 1); await clicks.sync();
        report(bot, w.slots[input] ? "click-ok" : "click-ignored", `anvil input from slot ${slot}`);
      }
    }
    if (!w.slots[0] || !w.slots[1]) { await putBack(); throw new Error("both books didn't end up in the anvil"); }
    // The server works out the result and price: wait for both (the price may come first).
    const end = Date.now() + Math.max(1500, speed.delay(bot, "verify", 2500));
    while (Date.now() < end && !(w.slots[OUT] && cost.get() != null)) { check(); await wait(100); }
    if (!w.slots[OUT]) { await clicks.sync(); }
    const price = cost.get(), result = w.slots[OUT];
    if (!result) {
      await putBack();
      if (price != null && price >= 40) return { status: "too-expensive", cost: price };
      return { status: "no-result", cost: price };
    }
    if (!expect(result)) { await putBack(); return { status: "wrong-result", cost: price, result }; }
    if (price != null && maxCost > 0 && price > maxCost) { await putBack(); return { status: "too-expensive", cost: price, limit: maxCost }; }
    if (price != null && level() < price) { await putBack(); return { status: "need-level", cost: price }; }
    // Take the new book. Paying can break the anvil, and then the server closes the window.
    if (freeIn(w) < 1) { await putBack(); throw noRoom(freeIn(w)); }
    const before = level(), booksBefore = countBooks(w), bookPair = w.slots[0]?.name === "enchanted_book", had = countIn(w, expect);
    try { await clicks.click(OUT, 0, 1); await clicks.sync(); }
    catch (e) { if (bot.currentWindow !== w) return { status: "broke", cost: price ?? before - level() }; throw e; }
    for (let i = 0; i < 3 && w.slots[OUT] && bot.currentWindow === w; i++) {
      report(bot, "click-ignored", "anvil result");
      await clicks.click(OUT, 0, 1); await clicks.sync();
    }
    if (w.slots[OUT] && level() < (price ?? 0)) { await putBack(); return { status: "need-level", cost: price }; }
    if (w.slots[OUT]) { await putBack(); throw new Error("the server didn't hand over the new book (3 clicks on the result)"); }
    report(bot, "click-ok");
    let missing = countIn(w, expect) <= had;
    if (missing && w.selectedItem && safeTest(expect, w.selectedItem)) {
      try { await clicks.clearCursor(); } catch (e) { log("warn", `Anvil: the result stayed on the cursor: ${e.message}`); }
      missing = countIn(w, expect) <= had;
    }
    if (missing) log("warn", "Anvil: the result isn't in the inventory after taking it (it may be on the ground next to the bot)");
    if (bookPair && countBooks(w) < booksBefore - 1) log("warn", `Anvil: book count went from ${booksBefore} to ${countBooks(w)} after taking the result`);
    return { status: "done", cost: price ?? Math.max(0, before - level()), result, missing };
  } finally { cost.stop(); }
}
const countBooks = w => { let n = 0; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) if (w.slots[s]?.name === "enchanted_book") n++; return n; };

// Open the anvil at `pos` (core's openChest: a visible face, a click within reach; core rc.46+).
async function openAnvil(bot, pos, { goals, walk, say = () => {} }) {
  const p = new Vec3(pos.x, pos.y, pos.z);
  if (!isAnvil(bot.blockAt(p))) throw Object.assign(new Error(`there's no anvil at ${fmt(p)}`), { code: "NO_ANVIL" });
  await offDropSpots(bot, p, { goals, walk, say });
  await require("./hands").holdSafe(bot);
  const w = await require("./open").openChest(bot, p, { goals, walk, say, label: `anvil at ${fmt(p)}` });
  if (!/anvil/.test(String(w.type))) { try { bot.closeWindow(w); } catch {} throw new Error(`the block at ${fmt(p)} opened a ${w.type} window, not an anvil`); }
  return w;
}

// rc.97: the XP farm's stand spots (settings xpfarm_jobs), where the grinder's drops land.
function dropSpots(read = () => require("../database/database").prepare("SELECT value FROM settings WHERE key='xpfarm_jobs'").get()?.value) {
  try {
    const all = JSON.parse(read() || "{}") || {}, out = [];
    for (const j of Object.values(all)) {
      const sp = j && ((j.type && j[j.type] && j[j.type].spot) || j.spot);
      if (sp && [sp.x, sp.y, sp.z].every(v => Number.isFinite(Number(v)))) out.push(new Vec3(Math.floor(sp.x), Math.floor(sp.y), Math.floor(sp.z)));
    }
    return out;
  } catch { return []; }
}
const onSpot = (me, spots) => !!me && spots.some(s => Math.hypot(me.x - (s.x + 0.5), me.z - (s.z + 0.5)) < 2 && Math.abs(me.y - s.y) <= 2);
// Standing on one next to the anvil: walk to a spot by the anvil at least 2 blocks from them first.
async function offDropSpots(bot, p, { goals, walk, say = () => {}, spots = dropSpots() } = {}) {
  const near = spots.filter(s => s.distanceTo(p) < 12);
  if (!near.length || !onSpot(bot.entity?.position, near) || !walk || !goals?.GoalCompositeAll || !goals?.GoalInvert) return false;
  say("stepping off the XP farm's drop spot before using the anvil (drops picked up there could fill the inventory)", "info");
  const goal = new goals.GoalCompositeAll([new goals.GoalNear(p.x, p.y, p.z, 3), ...near.map(s => new goals.GoalInvert(new goals.GoalNear(s.x, s.y, s.z, 2)))]);
  try { await walk(goal, "a spot by the anvil away from the XP farm's drops", 20000); } catch (e) { say(`couldn't step off the drop spot (${e.message}); using the anvil from here`, "info"); }
  return true;
}
// rc.97: walk onto items lying within `radius` blocks that match(item) wants, so the server hands
// them to the bot (an anvil result that dropped). Returns how many it walked to.
async function pickUpNearby(bot, { goals, walk, radius = 8, match = () => true, say = () => {} } = {}) {
  const me = bot.entity?.position;
  if (!me || !walk || !goals) return 0;
  const lying = Object.values(bot.entities || {}).filter(e => e && e !== bot.entity && e.position && (e.name === "item" || e.objectType === "Item") && e.position.distanceTo(me) <= radius);
  let n = 0;
  for (const e of lying) {
    let it = null; try { it = typeof e.getDroppedItem === "function" ? e.getDroppedItem() : null; } catch {}
    if (!it || !safeTest(match, it)) continue;
    const q = e.position.floored();
    try { await walk(new goals.GoalBlock(q.x, q.y, q.z), `the ${it.name} on the ground at ${fmt(q)}`, 15000); n++; }
    catch (err) { say(`couldn't get to the ${it.name} on the ground at ${fmt(q)}: ${err.message}`, "alert"); }
    await wait(500);
  }
  return n;
}

// Place a block item from the inventory at `pos` (on top of the block below it): an anvil,
// or a shulker box (kits). names: the items it may place, best first; isPlaced(block).
async function placeItemAt(bot, pos, { names, isPlaced, what = "block", goals, walk, say = () => {}, check = () => {} }) {
  const p = new Vec3(pos.x, pos.y, pos.z);
  const here = bot.blockAt(p), below = bot.blockAt(p.offset(0, -1, 0));
  if (isPlaced(here)) return { placed: false, already: true };
  if (!below || below.boundingBox !== "block") throw new Error(`can't place a${/^[aeiou]/.test(what) ? "n" : ""} ${what} at ${fmt(p)}: the block under it is ${below ? below.name : "not loaded"}, not a solid block`);
  if (here && here.boundingBox !== "empty") throw new Error(`can't place a${/^[aeiou]/.test(what) ? "n" : ""} ${what} at ${fmt(p)}: ${here.name} is there`);
  const item = names.map(n => bot.inventory.items().find(i => i.name === n)).find(Boolean);
  if (!item) throw Object.assign(new Error(`no ${what} in the inventory`), { code: "NO_ITEM" });
  // Stand within reach, but not in the spot itself.
  const me = () => bot.entity.position, inSpot = () => { const f = me().floored(); return f.x === p.x && f.z === p.z && Math.abs(f.y - p.y) <= 1; };
  if (me().distanceTo(p.offset(0.5, 0.5, 0.5)) > 4 || inSpot()) {
    const G = goals;
    const goal = G.GoalCompositeAll && G.GoalInvert ? new G.GoalCompositeAll([new G.GoalNear(p.x, p.y, p.z, 3), new G.GoalInvert(new G.GoalNear(p.x, p.y, p.z, 1))]) : new G.GoalNear(p.x, p.y, p.z, 3);
    try { await walk(goal, `the ${what} spot ${fmt(p)}`, 60000); } catch (e) { say(`walking to the ${what} spot: ${e.message}; trying from here`, "info"); }
  }
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    check();
    await bot.equip(item, "hand");
    await speed.wait(bot, "click", 150);
    try { await bot.lookAt(p.offset(0.5, 0, 0.5), speed.mode() !== "vanilla"); } catch {}
    try { await bot.placeBlock(bot.blockAt(p.offset(0, -1, 0)), new Vec3(0, 1, 0)); } catch (e) { last = e.message; }
    for (let i = 0; i < 10 && !isPlaced(bot.blockAt(p)); i++) await wait(100);
    if (isPlaced(bot.blockAt(p))) { report(bot, "click-ok"); return { placed: true }; }
    report(bot, "click-ignored", `placing a ${what}`);
    await speed.wait(bot, "wait", 600 * attempt);
  }
  throw new Error(`placing the ${what} at ${fmt(p)} didn't work (3 tries${last ? `: ${last}` : ""})`);
}
// Place an anvil from the inventory at `pos` (on top of the block below it).
async function placeAnvil(bot, pos, opts) {
  try { return await placeItemAt(bot, pos, { ...opts, names: ANVILS, isPlaced: isAnvil, what: "anvil" }); }
  catch (e) { if (e.code === "NO_ITEM") e.code = "NO_ANVIL_ITEM"; throw e; }
}
// Mineflayer copies a window's player slots into bot.inventory only when IT closes the window,
// and only slots whose type or count changed (Item.equal ignores 1.20.5+ components): a book
// or a sword that changed enchantments in place stays stale. Call after every anvil window.
function syncInventory(bot, w, log = () => {}) {
  try { for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const slot = s - w.inventoryStart + 9, it = w.slots[s]; if (it) it.slot = slot; bot.inventory.updateSlot ? bot.inventory.updateSlot(slot, it || null) : (bot.inventory.slots[slot] = it || null); } } catch (e) { log("warn", `inventory sync after the anvil: ${e.message}`); }
}
module.exports = { syncInventory, combine, openAnvil, placeAnvil, placeItemAt, watchCost, isAnvil, ANVILS, ROOM, freeIn, dropSpots, offDropSpots, pickUpNearby };
