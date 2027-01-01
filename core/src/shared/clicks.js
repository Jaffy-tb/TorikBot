// Window clicks for the crafting bot, each checked against the server.
//
// a test server runs a newer version than the bot speaks, and it sometimes ignores
// clicks (cursor clicks most of all). So after every move the bot asks the server for the
// real window contents (mineflayer _syncWindow) and plans the next click from that, never
// from what the click was supposed to do. Shift-clicks and number-key swaps need no
// cursor, so they are used wherever they can be.
// Shared by the crafting, smelting and autoeat plugins (core/src/shared, via ctx.lib).
// Every pause follows the bot speed setting (Settings → General): `delayMs` is the
// written pace, and fast mode shortens it until the server starts ignoring clicks.
const speed = require("../bot/speed");
const wait = ms => new Promise(r => setTimeout(r, ms));

function withTimeout(p, ms, msg) {
  let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t));
}

// Plain = no custom name, lore or enchantments (the owner's custom items run actions when used),
// and no extra item components at all: a test server has custom items that are reskinned
// vanilla ones (paper with its own model and data, no name), which recipes and stacks treat
// as a different item ("1 paper is stuck on the cursor" when it wouldn't merge, 2026-12-14).
const HARMLESS = new Set(["damage", "repair_cost"]);
const extraComponents = item => (Array.isArray(item?.components) ? item.components : []).filter(c => !HARMLESS.has(String(c?.type || "").replace(/^minecraft:/, "")));
function plain(item) {
  if (!item) return false;
  try {
    if (item.customName) return false;
    if ((item.customLore || []).some(l => l && String(l).trim())) return false;
    if ((item.enchants || []).length) return false;
    if (extraComponents(item).length) return false;
    if (item.nbt && !Array.isArray(item.components)) return false;   // pre-1.20.5 custom data
  } catch { return false; }
  return true;
}

// A grid cell or count may name a custom item by key ("projecte:red_matter", see
// custom-items.js) instead of a plain item name.
const custom = () => require("./custom-items");
const isMatch = (item, want) => custom().matches(item, want);
const stackOf = (bot, want) => bot.registry?.itemsByName?.[custom().baseOf(want)]?.stackSize || 64;

function create(bot, w, { delayMs = 250, check = () => {}, log = () => {} } = {}) {
  const invStart = w.inventoryStart, invEnd = w.inventoryEnd;
  const hotStart = invEnd - 9;
  const inv = () => Array.from({ length: invEnd - invStart }, (_, i) => invStart + i);
  // The player's own inventory (2x2 crafting grid, slots 1-4) is never bot.currentWindow:
  // it counts as open while no other window is.
  const isOpen = () => bot.currentWindow === w || (w === bot.inventory && !bot.currentWindow);
  const live = () => { if (!isOpen()) throw new Error(w === bot.inventory ? "another window opened" : "the window closed"); check(); };

  async function sync() {
    live();
    if (typeof bot._syncWindow === "function" && bot.supportFeature?.("stateIdUsed")) {
      try { await withTimeout(bot._syncWindow(w), 5000, "no answer"); bot.__syncMiss = 0; }
      catch (e) {
        log("warn", `Window sync: ${e.message}`);
        // rc.73 (a gathering bot, 2026-12-23: after the server dropped and re-sent it, no window click
        // was answered for 5+ minutes and it starved to half a heart with food in the chest):
        // 8 unanswered syncs in a row within 3 minutes means the connection is broken; log in again.
        const t = Date.now();
        bot.__syncMiss = (bot.__syncMissAt && t - bot.__syncMissAt < 180000 ? (bot.__syncMiss || 0) : 0) + 1; bot.__syncMissAt = t;
        if (bot.__syncMiss >= 8) {
          bot.__syncMiss = 0;
          try { require("../bot/connection").resetSession(bot, "the server stopped answering window clicks"); } catch {}
          throw new Error("the server stopped answering window clicks; logging in again");
        }
      }
    }
    await speed.wait(bot, "click", 80);
    live();
  }
  // Single right-clicks that drop one item from the cursor into the same slot go fast: the
  // sync afterwards checks the count and fill() tops up anything the server ignored
  // (the owner: 5+ minutes at the table with 250 ms per item).
  const quickMs = Math.min(delayMs, 50);
  async function click(slot, button, mode, pause = delayMs) {
    live();
    await speed.wait(bot, "click", pause);
    try { await withTimeout(bot.clickWindow(slot, button, mode), 5000, "click timed out"); } catch (e) { if (!/timed out/.test(e.message)) throw e; }
  }
  // Plain names count every stack of that name (as before); a custom key counts that item only.
  const count = (name, slots = inv()) => slots.reduce((n, s) => n + (w.slots[s] && (custom().isKey(name) ? isMatch(w.slots[s], name) : w.slots[s].name === name) ? w.slots[s].count : 0), 0);
  const emptyInv = () => inv().filter(s => !w.slots[s]);
  const stackMax = item => item?.stackSize || bot.registry?.itemsByName?.[item?.name]?.stackSize || 64;

  // Only stacks with the same data merge; a click on a different one swaps them instead.
  const sameData = (a, b) => JSON.stringify(extraComponents(a)) === JSON.stringify(extraComponents(b)) && !!a.customName === !!b.customName;
  // Put whatever the server says is on the cursor back into the inventory.
  async function clearCursor(prefer) {
    for (let i = 0; i < 8 && w.selectedItem; i++) {
      if (i) { speed.report(bot, "click-ignored", "cursor still holding items"); await speed.wait(bot, "click", delayMs * Math.min(i, 3)); }
      // Re-read after the wait: a late server update may have cleared the cursor meanwhile
      // (the owner: "Cannot read properties of null (reading 'name')" crafting diamond blocks).
      const c = w.selectedItem;
      if (!c) break;
      const spot = [prefer, ...inv()].find(s => s != null && (s >= invStart || s === prefer) && (!w.slots[s] || (w.slots[s].name === c.name && sameData(w.slots[s], c) && w.slots[s].count < stackMax(w.slots[s]))));
      if (spot == null) break;
      await click(spot, 0, 0); await sync();
    }
    if (w.selectedItem && await phantomCursor()) return;
    if (w.selectedItem) { const e = new Error(`${w.selectedItem.count} ${w.selectedItem.name} is stuck on the cursor`); e.code = "CURSOR_STUCK"; throw e; }
  }
  // The owner (2026-12-14, crafting books): "1 paper is stuck on the cursor" while the inventory
  // had room. Mineflayer ignores the 1.21.2+ set_cursor_item packet, so after fast single
  // right-clicks through a version translator its cursor can show an item the server no
  // longer has there. Test it: forget the local cursor and re-read the window. When the
  // server's answer puts nothing back on the cursor, it was a phantom; otherwise it's real
  // (the caller closes the window, which hands a real cursor item back to the inventory).
  async function phantomCursor() {
    const c = w.selectedItem; if (!c) return true;
    w.selectedItem = null;
    await sync();
    if (w.selectedItem) return false;
    log("warn", `The cursor showed ${c.count} ${c.name} that wouldn't go anywhere; the server's window shows no cursor item, so carrying on`);
    return true;
  }

  // Shift-click a slot. Returns how many items of that kind arrived in the inventory.
  async function shift(slot) {
    const item = w.slots[slot]; if (!item) return 0;
    const before = count(item.name);
    for (let attempt = 0; attempt < 3; attempt++) {
      await click(slot, 0, 1); await sync();
      if (w.selectedItem) await clearCursor();
      const got = count(item.name) - before;
      if (got > 0 || !w.slots[slot] || w.slots[slot].name !== item.name) { speed.report(bot, "click-ok"); return Math.max(0, got); }
      log("warn", `The server ignored a shift-click at slot ${slot}; trying again`);
      speed.report(bot, "click-ignored", `shift-click at slot ${slot}`);
      await wait(Math.max(delayMs, speed.delay(bot, "click", delayMs)) * (attempt + 1));
    }
    return 0;
  }

  // Make grid `slot` hold at least k of one of `names` (only plain items), and at most `max`
  // (whole stacks go in with one number-key swap when they fit under max). Returns what it holds.
  async function fill(slot, names, k, max = k) {
    for (let step = 0; step < 14; step++) {
      live();
      const cur = w.slots[slot];
      const own = cur && names.find(n => custom().isKey(n) ? isMatch(cur, n) : cur.name === n);
      if (cur && !own) { await shift(slot); continue; }
      const have = cur?.count || 0;
      if (have >= k) return have;
      const stacksOf = n => inv().filter(s => isMatch(w.slots[s], n));
      const name = own || [...names].sort((a, b) => count(b) - count(a)).find(n => stacksOf(n).length);
      if (!name) return have;
      const stacks = stacksOf(name);
      if (!stacks.length) return have;
      const r = k - have;
      const room = Math.max(r, max - have);
      const fits = stacks.filter(s => w.slots[s].count <= room).sort((a, b) => w.slots[b].count - w.slots[a].count)[0];
      if (fits != null && !cur) {
        // Number-key swap: no cursor involved.
        const src = fits;
        if (src >= hotStart) await click(slot, src - hotStart, 2);
        else {
          const q = [...Array(9).keys()].find(i => !w.slots[hotStart + i] && i !== bot.quickBarSlot) ?? [...Array(9).keys()].find(i => !w.slots[hotStart + i]);
          if (q === undefined) { await click(src, 0, 0); await click(slot, 0, 0); }
          else { await click(src, q, 2); await sync(); if (isMatch(w.slots[hotStart + q], name)) await click(slot, q, 2); }
        }
      } else if (fits != null) {
        await click(fits, 0, 0); await click(slot, 0, 0);
        await sync(); await clearCursor(fits); continue;
      } else {
        // Only bigger stacks: pick one up, right-click r single items in, put the rest back.
        const src = stacks.sort((a, b) => w.slots[a].count - w.slots[b].count)[0];
        await click(src, 0, 0);
        await sync();
        if (!w.selectedItem) { log("warn", `Picking up ${name} at slot ${src} did nothing; trying again`); speed.report(bot, "click-ignored", `pick up at slot ${src}`); continue; }
        speed.report(bot, "click-ok");
        const n = Math.min(r, w.selectedItem.count);
        for (let i = 0; i < n && w.selectedItem; i++) await click(slot, 1, 0, i ? quickMs : delayMs);
        await sync(); await clearCursor(src); continue;
      }
      await sync(); await clearCursor();
    }
    return w.slots[slot]?.count || 0;
  }

  // Take exactly r items from a container slot into the inventory, never more (so a big order
  // doesn't fill the bot up with one ingredient). Halves the stack with right-clicks, places
  // single items for the last few, and puts the rest back. Returns how many arrived.
  // Counts and merges only stacks that are the same item as the source, data included: red
  // and dark matter are both paper, and a right-click onto the other one swaps them (the owner:
  // "ran out of Red Matter" at the table after the take had swapped them around).
  async function takeExact(src, r) {
    const ref = w.slots[src]; if (!ref) return 0;
    const same = x => !!x && x.name === ref.name && sameData(x, ref);
    const mine = () => inv().reduce((n, s) => n + (same(w.slots[s]) ? w.slots[s].count : 0), 0);
    const before = mine();
    for (let guard = 0; guard < 10; guard++) {
      const it = w.slots[src], left = r - (mine() - before);
      if (left <= 0 || !same(it)) break;
      if (left >= it.count) { await shift(src); continue; }
      const half = Math.ceil(it.count / 2), moving = left >= half ? half : left;
      const target = inv().find(s => same(w.slots[s]) && w.slots[s].count + moving <= stackMax(w.slots[s])) ?? emptyInv()[0];
      if (target == null) break;
      await click(src, 1, 0); await sync();          // right-click: half the stack onto the cursor
      if (!w.selectedItem) continue;                  // ignored: try again
      if (left >= half) await click(target, 0, 0);    // all of it
      else { const n = Math.min(left, w.selectedItem.count); for (let i = 0; i < n && w.selectedItem; i++) await click(target, 1, 0, i ? quickMs : delayMs); }   // one at a time
      await sync(); await clearCursor(src);           // the rest goes back where it came from
    }
    return Math.max(0, mine() - before);
  }

  // Empty the grid back into the inventory.
  async function clearGrid(slots) {
    for (const s of slots) if (w.slots[s]) await shift(s);
  }

  return { sync, click, shift, takeExact, fill, clearGrid, clearCursor, count, emptyInv, inv, plain };
}

// Craft `times` of a planned step in an open crafting table window, or in the player's own
// 2x2 grid with w = bot.inventory and opts.gridSlots = [1, 2, 3, 4] (cells use slots 1-4:
// 1 2 / 3 4). Returns how many crafts were made. Throws when the grid can't be filled.
async function craftStep(bot, w, step, times, opts = {}) {
  const c = create(bot, w, opts);
  const say = opts.say || (() => {});
  const label = n => custom().isKey(n) ? custom().labelOf(n) : bot.registry?.itemsByName?.[n]?.displayName || n;
  const grid = step.cells.map(x => x.slot);
  const held = cell => {
    const ci = custom(), bases = new Set(cell.names.flatMap(n => ci.basesOf(n)));
    const desc = it => `${it.count} ${it.name} = ${ci.keyOf(it) || "not recognised"}${ci.namesOf(it).length ? ` "${ci.namesOf(it).join('" / "')}"` : ""}`;
    const inInv = c.inv().map(s => w.slots[s]).filter(it => it && bases.has(it.name)).map(desc);
    const inCell = w.slots[cell.slot] ? `; grid slot ${cell.slot} holds ${desc(w.slots[cell.slot])}` : "";
    return ` (the bot holds ${inInv.length ? inInv.join(", ") : `no ${[...bases].join(" or ")}`}${inCell})`;
  };
  // The bot's own small grid: the server may still think another window is open (one that was
  // closed badly, or that opened late), and then it ignores or doesn't work out this grid.
  // Closing window 0, as a player does after looking at the inventory, puts that right and
  // hands back what lies in the grid and on the cursor (with a full bag it lands on the ground).
  let reopened = w !== bot.inventory;
  const reopen = async why => {
    reopened = true;
    say(`${why}; closing the inventory and trying again`);
    bot._client.write("close_window", { windowId: 0 });
    await speed.wait(bot, "wait", 400); await c.sync(); await c.clearCursor();
  };
  // Anything left in the grid from before is put back first.
  await c.sync();
  if (!reopened && bot.__syncMiss) await reopen("the server doesn't answer clicks in the inventory");
  // With a full bag it has nowhere to go and spoils the recipe (2 planks from a
  // button in slot 3, so a log gave no planks, over and over).
  const others = (opts.gridSlots || [1, 2, 3, 4, 5, 6, 7, 8, 9]).filter(s => !grid.includes(s)), leftOver = () => others.some(s => w.slots[s]);
  await c.clearGrid(others);
  let crafted = 0, stalls = 0;
  while (crafted < times) {
    const perCell = Math.min(times - crafted, ...step.cells.map(x => Math.min(...x.names.map(n => stackOf(bot, n)))));
    let k = perCell;
    // Speed (the owner: 5+ minutes at the table): only the first cell is filled to exactly k, which
    // caps how many one shift-click crafts. The other cells may take whole stacks with a single
    // swap, as long as enough of that item stays for the later cells that use it too. Extra
    // items left in the grid are used next time or put back at the end.
    // Only what goes into a cell: with one paper of the server's own in the bag as well, the second cell took both that were left and the
    // third got none, so no book was ever made ("ran out of Paper after 0 Book", 2026-12-31).
    const inInv = names => c.inv().reduce((n, s) => n + (names.some(x => isMatch(w.slots[s], x)) ? w.slots[s].count : 0), 0);
    for (const [ci, cell] of step.cells.entries()) {
      let max = k;
      if (ci > 0) {
        const later = step.cells.slice(ci + 1).filter(o => o.names.some(n => cell.names.includes(n))).length;
        const have = cell.names.some(n => isMatch(w.slots[cell.slot], n)) ? w.slots[cell.slot].count : 0;
        max = Math.max(k, have + inInv(cell.names) - k * later);
      }
      const got = await c.fill(cell.slot, cell.names, k, max);
      if (got < k) k = got;
      if (!k) {
        // What the bot holds of that kind, and how it reads it (the owner: "ran out of Red Matter"
        // with red matter on hand): a custom item that isn't recognised shows up here.
        const seen = cell.names.some(n => custom().isKey(n)) ? held(cell) : "";
        await c.clearGrid(grid);
        throw Object.assign(new Error(`ran out of ${cell.names.length > 1 ? `${label(cell.names[0])} (or similar)` : label(cell.names[0])} after ${crafted * step.count} ${label(step.result)}${seen}`), { ranOut: cell.names[0] });
      }
    }
    await c.sync();
    const res = w.slots[0];
    // A custom result (red matter sword) is its base item with the server's data on it.
    // A custom result may not be the base item or carry the data we expect (the table only
    // shows a result for a real recipe): anything counts, and what it looks like is learned
    // so the counts below recognise it.
    const isResult = it => !!it && (custom().isKey(step.result) ? true : it.name === step.result);
    if (!res || !isResult(res)) {
      // The bag may have room by now: what this recipe took out of it left a slot free.
      if (++stalls === 1 && leftOver()) { await c.clearGrid(others); if (!leftOver()) continue; }
      if (stalls === 2 && !reopened) { await reopen(`the inventory shows no ${label(step.result)}`); continue; }
      if (stalls >= 3) {
        const shown = [...grid, ...others.filter(s => w.slots[s])].map(s => `${s}:${w.slots[s] ? `${w.slots[s].count} ${w.slots[s].name}` : "empty"}`).join(", ");
        await c.clearGrid(grid);
        throw new Error(`the table doesn't show ${label(step.result)} as the result (it shows ${res ? res.name : "nothing"}; grid ${shown})`);
      }
      await speed.wait(bot, "wait", 400); continue;
    }
    if (custom().isKey(step.result)) custom().learnBuiltIn?.(step.result, res);
    if (custom().isKey(step.result) && !custom().matches(res, step.result) && custom().learn(step.result, res)) say(`learned what ${label(step.result)} looks like (${res.name})`);
    // Counted as the result (by key) and as the very item the table showed, so a custom result
    // the bot can't name still counts as crafted (the owner: the red matter sword was made, not counted,
    // and the next round "ran out of Red Matter").
    const ref = res, sameAs = it => !!it && it.name === ref.name && JSON.stringify(extraComponents(it)) === JSON.stringify(extraComponents(ref));
    const sameCount = () => c.inv().reduce((n, s) => n + (sameAs(w.slots[s]) ? w.slots[s].count : 0), 0);
    const before = c.count(step.result), beforeSame = sameCount();
    await c.shift(0);
    const gained = Math.max(c.count(step.result) - before, custom().isKey(step.result) ? sameCount() - beforeSame : 0);
    if (gained <= 0) {
      if (++stalls < 4) continue;
      await c.clearGrid(grid);
      throw new Error(`taking ${label(step.result)} out of the table did nothing (is the inventory full?)`);
    }
    stalls = 0;
    crafted += Math.floor(gained / step.count) || 1;
    say(`crafted ${Math.min(crafted, times) * step.count} of ${times * step.count} ${label(step.result)}`);
  }
  await c.clearGrid(grid);
  return crafted;
}

module.exports = { extraComponents, create, craftStep, plain };
