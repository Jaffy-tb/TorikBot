// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// Inventory and chest-window helpers. Every move is a shift-click (what a player does;
// the most reliable click on a test server), and every result is counted from
// the window after asking the server for its real contents, so nothing is assumed.
const wait = ms => new Promise(r => setTimeout(r, ms));
const speed = require("../../bot/speed");   // bot speed (Settings → General)
// Plain = what crafting uses too: no name, lore, enchantments or extra item components
// (a test server has reskinned custom items with their own data).
const plain = i => require("../clicks").plain(i);

// Player-inventory part of an open window (or the bot's own inventory when none is open).
function playerSlots(w) { const out = []; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) out.push(s); return out; }
// name may be a custom item key ("projecte:red_matter"): then any base item that is that item.
const ci = () => require("../custom-items");
const isNamed = (it, name) => !!it && (ci().isKey(name) ? ci().matches(it, name) : it.name === name);
function countInWindow(w, name) { let n = 0; for (const s of playerSlots(w)) { const it = w.slots[s]; if (isNamed(it, name)) n += it.count; } return n; }
function emptyInWindow(w) { let n = 0; for (const s of playerSlots(w)) if (!w.slots[s]) n++; return n; }
function countInInventory(bot, name) { return bot.inventory.items().filter(i => isNamed(i, name)).reduce((n, i) => n + i.count, 0); }
function emptyInventorySlots(bot) {
  const slots = bot.inventory?.slots; if (!slots) return 0;
  let n = 0; for (let s = 9; s <= 44; s++) if (!slots[s]) n++; return n;
}
// Room for more of an item: empty slots times the stack size, plus room on partial stacks.
function roomFor(bot, name, stack = 64) {
  let n = emptyInventorySlots(bot) * stack;
  for (const i of bot.inventory.items()) if (i.name === name && i.slot >= 9 && i.slot <= 44) n += Math.max(0, (i.stackSize || stack) - i.count);
  return n;
}

async function sync(bot, w) {
  if (typeof bot._syncWindow === "function" && bot.supportFeature?.("stateIdUsed")) {
    try { await withTimeout(bot._syncWindow(w), 3000, "sync"); } catch { await wait(300); }
  } else await wait(600);
  await speed.wait(bot, "click", 100);
}
function withTimeout(promise, ms, message) {
  let t; return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms); })]).finally(() => clearTimeout(t));
}

// Take `name` out of an open chest with shift-clicks, while more than keepFree inventory
// slots stay empty (room for the emeralds). Returns how many arrived (counted after a sync).
// Only plain items, unless pick(item) says which ones (the anvil plugin: books of one enchantment).
// exact (core rc.50, kits): never more than `max`; the last stack is split with core clicks' takeExact.
async function takeFromChest(bot, w, name, { keepFree = 3, check = () => {}, gapMs = 120, max = Infinity, pick = null, exact = false } = {}) {
  const start = countInWindow(w, name);
  for (let round = 0; round < 4; round++) {
    const before = countInWindow(w, name);
    if (before - start >= max) break;
    // Each stack lands in at most one new slot: click no more stacks than the slots we may fill.
    let allowed = emptyInWindow(w) - keepFree, clicked = 0, planned = 0;
    for (let s = 0; s < w.inventoryStart && clicked < allowed; s++) {
      check();
      const it = w.slots[s];
      if (!isNamed(it, name) || !(pick ? pick(it) : plain(it))) continue;
      // rc.176: counted by the clicks, and by what lies in the bag by now (late answers come in between the clicks).
      const have = Math.max(before - start + planned, countInWindow(w, name) - start), n = it.count;
      if (have >= max) break;
      const left = max - have;
      if (exact && it.count > left) {
        await sync(bot, w);
        const moved = await require("../clicks").create(bot, w, { delayMs: gapMs, check }).takeExact(s, left);
        clicked++; planned += moved;
        continue;
      }
      // n from before the click: the click tops up a part stack in the bag out of `it` itself, down to 0. Read
      // afterwards, a bot with some wheat on it that wanted 4 stacks took all that fitted (19, 2026-12-30).
      await bot.clickWindow(s, 0, 1); clicked++; planned += n;
      await speed.wait(bot, "click", gapMs);
    }
    if (!clicked) break;
    await sync(bot, w);
    // Less than it clicked: the answer may be to an earlier click, with the others still on their way. Ask until two agree.
    for (let i = 0, last = -1; i < 4 && countInWindow(w, name) < before + planned && countInWindow(w, name) !== last; i++) { last = countInWindow(w, name); await wait(300); await sync(bot, w); }
    if (countInWindow(w, name) <= before) break;       // the server ignored the clicks, or the chest ran out
  }
  return countInWindow(w, name) - start;
}
// Shift-click every player stack that `pick(item)` says into the open chest. Stops when
// nothing more goes in (full). Returns how many items left the inventory (after a sync).
async function putIntoChest(bot, w, pick, { check = () => {}, gapMs = 100 } = {}) {
  const mine = () => playerSlots(w).filter(s => w.slots[s] && pick(w.slots[s]));
  const total = () => mine().reduce((n, s) => n + w.slots[s].count, 0);
  const start = total();
  for (let round = 0; round < 3; round++) {
    const slots = mine(); if (!slots.length) break;
    const before = total();
    for (const s of slots) { check(); if (w.slots[s] && pick(w.slots[s])) { await bot.clickWindow(s, 0, 1); await speed.wait(bot, "click", gapMs); } }
    await sync(bot, w);
    if (total() >= before) break;
  }
  return start - total();
}

// Puts stacks of the same item in the bot's own bag together (no window may be open): 24 slots with an emerald
// each become one. Only where that frees a slot. Returns how many slots it freed.
async function mergeStacks(bot, { check = () => {}, gapMs = 120, most = 60 } = {}) {
  const w = bot.inventory, { extraComponents } = require("../clicks"), done = new Set(), begun = new Set(), empty = emptyInventorySlots(bot); if (bot.currentWindow || !w?.slots) return 0;
  const size = it => it.stackSize || 64, click = async s => { await withTimeout(bot.clickWindow(s, 0, 0), 3000, "click").catch(() => {}); await speed.wait(bot, "click", gapMs); };
  for (let n = 0; n < most && !w.selectedItem; n++) {
    check(); const groups = new Map();
    for (let s = 9; s <= 44; s++) { const it = w.slots[s]; if (!it || it.count >= size(it)) continue; const k = `${it.name} ${JSON.stringify(extraComponents(it))}`; if (!done.has(k)) groups.set(k, [...(groups.get(k) || []), s]); }
    const g = [...groups].find(([, l]) => l.length > Math.ceil(l.reduce((a, s) => a + w.slots[s].count, 0) / size(w.slots[l[0]]))); if (!g) break;
    const [k, l] = g; l.sort((a, b) => w.slots[b].count - w.slots[a].count); const from = l.at(-1), before = w.slots[from].count;
    await click(from); await click(l[0]); if (w.selectedItem) await click(from);
    // The server has the last word: it may tell them apart by something the bot can't see.
    if (!begun.has(k)) { begun.add(k); await sync(bot, w); }
    if ((w.slots[from]?.count || 0) >= before) done.add(k);
  }
  if (begun.size) await sync(bot, w); return emptyInventorySlots(bot) - empty;
}

// An item that does nothing when used on a chest or a villager: plain food without custom data.
function plainFood(bot, i) {
  if (!i || !bot.registry?.foodsByName?.[i.name] || i.customName || i.customLore?.length) return false;
  const ok = new Set(["food", "consumable", "max_stack_size", "use_remainder", "use_cooldown"]);
  return (i.components || []).every(c => ok.has(String(c?.type).replace(/^minecraft:/, "")));
}
// the owner's rule: the server's custom items run actions when used on a block or entity, so
// hold plain food, an empty hand, an enchanted book, a tool, or the trade item itself
// (a plain resource) while right-clicking a chest or a villager.
const TOOL = /(_pickaxe|_axe|_shovel|_hoe|_sword)$|^(shears|fishing_rod|flint_and_steel|brush)$/;
async function holdSafeItem(bot, { alsoOk = () => false } = {}) {
  const slots = bot.inventory?.slots;
  if (!slots || typeof bot.setQuickBarSlot !== "function") return;
  const hot = q => slots[36 + q];
  const ok = i => !i || plainFood(bot, i) || i.name === "enchanted_book" || TOOL.test(i.name) || (plain(i) && alsoOk(i));
  if (ok(hot(bot.quickBarSlot))) return;
  const Q = [...Array(9).keys()];
  let q = Q.find(q => plainFood(bot, hot(q))) ?? Q.find(q => !hot(q)) ?? Q.find(q => ok(hot(q)));
  if (q === undefined) {
    const from = slots.findIndex((it, i) => i >= 9 && i < 36 && it && ok(it));
    if (from >= 0 && typeof bot.clickWindow === "function") {
      q = bot.quickBarSlot;
      try { await bot.clickWindow(from, q, 2); await speed.wait(bot, "verify", 250); } catch {}   // number-key swap into the held slot
      if (ok(hot(q))) return;
    }
    q = Q.find(q => hot(q) && plain(hot(q)));
  }
  if (q === undefined) throw new Error("nothing safe to hold while right-clicking (every hotbar item has a custom name)");
  if (q !== bot.quickBarSlot) { bot.setQuickBarSlot(q); await speed.wait(bot, "click", 100); }
}
function closeWin(bot, w) { try { if (w) { if (bot.closeWindow) bot.closeWindow(w); else w.close?.(); } } catch {} }
module.exports = { plain, playerSlots, countInWindow, emptyInWindow, countInInventory, emptyInventorySlots, roomFor, sync, withTimeout,
  takeFromChest, putIntoChest, mergeStacks, holdSafeItem, plainFood, closeWin, wait };
