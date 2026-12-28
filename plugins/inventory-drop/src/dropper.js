// Empties a bot's inventory: first into chests within reach (radius), then, for what
// is left, onto the ground next to a trusted player the bot can see.
const CONTAINERS = ["chest", "trapped_chest", "barrel"];
const wait = ms => new Promise(r => setTimeout(r, ms));
const { pace, report } = require("./core-lib");   // bot speed (Settings → General)

// The keep list holds item ids ("diamond_sword", "minecraft:totem_of_undying") and may
// use * as a wildcard ("*_pickaxe", "shulker_box*"). Matching ignores case and "minecraft:".
const normId = s => String(s || "").trim().toLowerCase().replace(/^minecraft:/, "");
function keepMatcher(list) {
  const res = (list || []).map(normId).filter(Boolean)
    .map(p => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
  return name => res.some(re => re.test(normId(name)));
}
function itemsToDrop(bot, keepFood, keep = []) {
  const foods = bot.registry?.foodsByName || {};
  const kept = typeof keep === "function" ? keep : keepMatcher(keep);
  return bot.inventory.items().filter(i => !(keepFood && foods[i.name]) && !kept(i.name));
}
const count = items => items.reduce((n, i) => n + i.count, 0);

function nearbyContainers(bot, radius, skip) {
  const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id != null);
  if (!ids.length) return [];
  const me = bot.entity.position;
  return bot.findBlocks({ matching: ids, maxDistance: radius, count: 32 })
    .filter(p => !skip(p))
    .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
    .map(p => bot.blockAt(p)).filter(Boolean);
}

function trustedPlayerNearby(bot, isTrusted, preferred) {
  const me = bot.entity.position;
  const seen = Object.values(bot.players || {})
    .filter(p => p.entity && p.username !== bot.username && isTrusted(p.username));
  if (preferred) { const p = seen.find(x => x.username.toLowerCase() === preferred.toLowerCase()); return p || null; }
  return seen.sort((a, b) => a.entity.position.distanceTo(me) - b.entity.position.distanceTo(me))[0] || null;
}

// opts: { mode: auto|chest|player, radius, keepFood, isTrusted, skipChest(pos), player,
//         walk(goal, description), goals, check() }
async function dropInventory(bot, opts) {
  const { mode = "auto", radius = 10, keepFood: food = true, keep: keepList = [], isTrusted = () => false, skipChest = () => false,
          walk, goals, check = () => {} } = opts;
  if (!bot?.entity) throw new Error("Bot is not in the world");
  const kept = keepMatcher(keepList);
  const keepFood = food;
  const itemsToDrop = (b, f) => itemsToDropFn(b, f, kept);
  const start = count(itemsToDrop(bot, keepFood));
  const result = { before: start, toChests: 0, chests: [], tossed: 0, player: null, left: start, problems: [] };
  if (!start) return { ...result, message: "Inventory is already empty" };

  // Named dump chest rule (Drop inventory setting): only that chest, never the nearest one.
  if (mode !== "player" && opts.dumpChest) {
    try { const r = await opts.dumpChest(); if (r.stored) { result.toChests += r.stored; result.chests.push(r.where); } }
    catch (e) { result.problems.push(e.message); }
  }
  if (mode !== "player" && !opts.dumpChest) {
    const shouldDrop = dropFilter(bot, keepFood, kept);
    for (const block of nearbyContainers(bot, radius, skipChest)) {
      check();
      const items = itemsToDrop(bot, keepFood);
      if (!items.length) break;
      if (bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > 4) {
        await walk(new goals.GoalGetToBlock(block.position.x, block.position.y, block.position.z), `chest at ${block.position}`);
      }
      const had = count(items);
      const at = `${block.position.x}, ${block.position.y}, ${block.position.z}`;
      // Hold plain food or nothing: right-clicking a chest with a custom item can trigger it.
      try { await holdSafeItem(bot, { relaxed: !!opts.relaxedHand }); } catch (e) { result.problems.push(e.message); break; }
      let box;
      try {
        await bot.lookAt?.(block.position.offset(0.5, 0.5, 0.5), true);
        box = await withTimeout(bot.openContainer(block), 10000, `the chest at ${at} did not open`);
      } catch (e) { result.problems.push(e.message); continue; }
      try { await shiftAll(bot, box, shouldDrop, check); }
      catch (e) { result.problems.push(`chest at ${at}: ${e.message}`); }
      finally { try { if (bot.closeWindow) bot.closeWindow(box); else box.close(); } catch {} }
      await pace(bot, "window", 150);
      const moved = had - count(itemsToDrop(bot, keepFood));
      if (moved > 0) { result.toChests += moved; result.chests.push(at); }
    }
  }

  let left = itemsToDrop(bot, keepFood);
  if (left.length && mode !== "chest") {
    const target = trustedPlayerNearby(bot, isTrusted, opts.player);
    if (target) {
      result.player = target.username;
      const p = target.entity.position;
      if (bot.entity.position.distanceTo(p) > 3) await walk(new goals.GoalNear(p.x, p.y, p.z, 2), `trusted player ${target.username}`);
      await bot.lookAt(target.entity.position.offset(0, target.entity.height ?? 1.6, 0), true);
      for (const item of left) { check(); const n = item.count; await bot.tossStack(item); result.tossed += n; await pace(bot, "click", 150); }
    }
  }
  left = itemsToDrop(bot, keepFood);
  result.left = count(left);
  const parts = [];
  if (result.toChests) parts.push(`put ${result.toChests} items in ${result.chests.length > 1 ? `${result.chests.length} chests` : result.chests[0].startsWith('"') ? result.chests[0] : `the chest at ${result.chests[0]}`}`);
  if (result.tossed) parts.push(`dropped ${result.tossed} items next to ${result.player}`);
  if (result.left) parts.push(`${result.left} items still in the inventory (${!result.toChests && !result.tossed ? noTargetReason(mode, radius) : "no more room or no trusted player in sight"})`);
  if (result.problems.length) parts.push(`problems: ${[...new Set(result.problems)].slice(0, 3).join("; ")}`);
  result.message = parts.join("; ") || "Nothing to drop";
  return result;
}
// Shift-click every stack to drop into the open chest: the server moves each stack (as
// much as fits) in one click, with nothing on the cursor. This is what a player does, and
// it is far more reliable than Mineflayer's deposit() (left-click pick up and put down per
// stack, which loses track on servers that translate the bot's version). After each round,
// ask the server for the real window contents. Stops when nothing more goes in (chest full).
async function shiftAll(bot, w, shouldDrop, check, gapMs = 80) {
  const mine = () => { const out = []; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const it = w.slots[s]; if (it && shouldDrop(it, s - w.inventoryStart + 9)) out.push(s); } return out; };
  const total = () => mine().reduce((n, s) => n + w.slots[s].count, 0);
  let moved = 0;
  for (let round = 0; round < 3; round++) {
    const slots = mine(); if (!slots.length) break;
    const before = total();
    for (const s of slots) { check(); if (w.slots[s] && shouldDrop(w.slots[s], s - w.inventoryStart + 9)) { await bot.clickWindow(s, 0, 1); await pace(bot, "click", gapMs); } }
    await sync(bot, w);
    const after = total(); moved += before - after;
    if (after < before) report(bot, "click-ok");
    if (after >= before) break;          // the chest is full, or the server ignored the clicks
  }
  if (w.selectedItem) await sync(bot, w); // a leftover cursor item goes back when the chest closes
  return moved;
}
async function sync(bot, w) {
  if (typeof bot._syncWindow === "function" && bot.supportFeature?.("stateIdUsed")) {
    try { await withTimeout(bot._syncWindow(w), 3000, "sync"); } catch { await wait(300); }
  } else await wait(600);
  await pace(bot, "click", 100);
}
function withTimeout(promise, ms, message) {
  let t; return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms); })]).finally(() => clearTimeout(t));
}
function dropFilter(bot, keepFood, kept) {
  const foods = bot.registry?.foodsByName || {};
  return i => !(keepFood && foods[i.name]) && !kept(i.name);
}
// An item that does nothing special when used on a chest: plain food with no custom data.
function plainFood(bot, i) {
  if (!i || !bot.registry?.foodsByName?.[i.name] || i.customName || i.customLore?.length) return false;
  const ok = new Set(["food", "consumable", "max_stack_size", "use_remainder", "use_cooldown"]);
  return (i.components || []).every(c => ok.has(String(c?.type).replace(/^minecraft:/, "")));
}
// relaxed (bots dumping their inventory, not the storage bot; the owner): an empty hand, plain
// food, an enchanted book or a tool are all fine to hold. If none is in the hotbar, one is
// swapped in from the inventory (number-key swap, no cursor), else any item without a
// custom name or lore. The storage bot keeps the strict rule (plain food or empty hand).
const TOOL = /(_pickaxe|_axe|_shovel|_hoe|_sword)$|^(shears|fishing_rod|flint_and_steel|brush)$/;
async function holdSafeItem(bot, { relaxed = false } = {}) {
  const slots = bot.inventory?.slots;
  if (!slots || typeof bot.setQuickBarSlot !== "function") return;
  const hot = q => slots[36 + q];
  const ok = i => !i || plainFood(bot, i) || (relaxed && (i.name === "enchanted_book" || TOOL.test(i.name)));
  if (ok(hot(bot.quickBarSlot))) return;
  const Q = [...Array(9).keys()];
  let q = Q.find(q => plainFood(bot, hot(q))) ?? Q.find(q => !hot(q)) ?? Q.find(q => ok(hot(q)));
  if (q === undefined && relaxed) {
    const from = slots.findIndex((it, i) => i >= 9 && i < 36 && it && ok(it));
    if (from >= 0 && typeof bot.clickWindow === "function") {
      q = bot.quickBarSlot;
      try { await bot.clickWindow(from, q, 2); await pace(bot, "verify", 250); } catch {}   // number-key swap into the held slot
      if (ok(hot(q))) return;
    }
    q = Q.find(q => hot(q) && !hot(q).customName && !(hot(q).customLore?.length));
  }
  if (q === undefined) throw new Error(relaxed ? "nothing safe to hold while opening a chest (every hotbar item has a custom name)" : "no plain food or empty hotbar slot to hold while opening a chest");
  if (q !== bot.quickBarSlot) { bot.setQuickBarSlot(q); await pace(bot, "click", 100); }
}
function noTargetReason(mode, radius) {
  if (mode === "chest") return `no usable chest within ${radius} blocks`;
  if (mode === "player") return "no trusted player in sight";
  return `no chest within ${radius} blocks and no trusted player in sight`;
}
const itemsToDropFn = itemsToDrop;
module.exports = { dropInventory, shiftAll, holdSafeItem, itemsToDrop, keepMatcher, normId, nearbyContainers, trustedPlayerNearby, CONTAINERS };
