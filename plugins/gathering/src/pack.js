// What each stack in the bot's inventory is for, and getting things in and out of the hand
// or out of the inventory.
const { jsonOf } = require("./util");

const FIRST = 9, LAST = 44, HOTBAR = 36;   // inventory slots, hotbar included
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots|shulker_box|_arrow)$|^(elytra|shield|shears|flint_and_steel|fishing_rod|bow|crossbow|trident|mace|totem_of_undying|bucket|water_bucket|lava_bucket|ender_pearl|arrow|firework_rocket|ender_chest|experience_bottle|enchanted_book)$/;
const BUILDING = new Set(["dirt", "cobblestone", "netherrack", "stone", "cobbled_deepslate"]);
const BAD_FOOD = new Set(["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish"]);
const RISKY_FOOD = new Set([...BAD_FOOD, "chicken", "suspicious_stew", "chorus_fruit"]);
const GOLDEN = new Set(["golden_apple", "enchanted_golden_apple"]);

// Is this item name on the junk list? "*" in an entry stands for any text.
const matchers = new WeakMap();
function onList(list, name) {
  if (!list) return false;
  let m = matchers.get(list);
  if (!m) matchers.set(list, m = { plain: new Set(list), wild: list.filter(n => n.includes("*")).map(n => new RegExp(`^${n.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*")}$`)) });
  return m.plain.has(name) || m.wild.some(r => r.test(name));
}
// Named or otherwise special items are never junk, whatever they are made of.
const special = i => !!(i.customName || i.nbt || i.components?.length);

const stackLimit = i => i.stackSize || 64;
function stacks(bot) {
  const slots = bot.inventory?.slots || [], out = [];
  for (let s = FIRST; s <= LAST; s++) if (slots[s]) out.push(slots[s]);
  return out;
}
const freeSlots = bot => { let n = 0; const slots = bot.inventory?.slots || []; for (let s = FIRST; s <= LAST; s++) if (!slots[s]) n++; return n; };
const countOf = (bot, pick) => stacks(bot).reduce((n, i) => n + (pick(i) ? i.count : 0), 0);

// "key" in the id, a shown name or the item's data: server crate keys and the like.
function isKeyItem(item) {
  if (/key/i.test(item.name)) return true;
  const plainName = item.displayName;
  if (plainName && /key/i.test(plainName)) return true;
  const data = item.customName || item.components?.length || item.nbt;
  if (!data) return false;
  return /key/i.test(jsonOf([item.customName, (item.components || []).map(c => c.data ?? c), item.nbt]));
}

// One pass over the inventory. Returns a Map slot -> "keep" | "haul" | "secured" | "key" | "find" | "filler" | "junk":
//   keep: stays with the bot · haul: wanted, goes home · secured: an older or requested haul
//   key: never thrown away, does go into the chest · find: not asked for, but worth taking home
//   filler: storage is still short of it, so it goes home if there is room left over
//   junk: on the junk list, or storage has so much of it that it would throw it away
// rules: { cfg, wanted, secured (Sets of item names), deliver (names a request needs in full),
//   room(name): how many more storage would keep, null when it has no limit for that item }
function sortOut(bot, { cfg, wanted, secured, deliver = new Set(), room = () => null }) {
  const out = new Map(), all = stacks(bot), foods = bot.registry?.foodsByName || {};
  const extra = new Set(cfg.keepItems);
  const biggestFirst = (a, b) => b.count - a.count;
  const blocks = all.filter(i => BUILDING.has(i.name) && !deliver.has(i.name) && !extra.has(i.name)).sort(biggestFirst);
  let need = cfg.keepBlocks;
  for (const i of blocks.slice(0, Math.ceil(cfg.keepBlocks / 64))) { if (need <= 0) break; out.set(i.slot, "keep"); need -= i.count; }
  const food = all.filter(i => foods[i.name] && !BAD_FOOD.has(i.name) && !wanted.has(i.name) && !deliver.has(i.name)).sort(biggestFirst);
  for (const i of food.slice(0, cfg.keepFoodSlots ?? 4)) out.set(i.slot, "keep");
  const left = new Map();
  const leftover = i => {
    if (special(i)) return "find";
    if (!left.has(i.name)) left.set(i.name, room(i.name));
    const more = left.get(i.name);
    if (more === null) return onList(cfg.junkItems, i.name) ? "junk" : "find";
    if (more <= 0) return "junk";
    left.set(i.name, more - i.count); return "filler";
  };
  for (const i of all) {
    if (out.has(i.slot)) continue;
    out.set(i.slot, deliver.has(i.name) ? "haul"
      : extra.has(i.name) || (GEAR.test(i.name) && !wanted.has(i.name)) ? "keep"
      : wanted.has(i.name) ? "haul"
      : secured.has(i.name) ? "secured"
      : isKeyItem(i) ? "key" : leftover(i));
  }
  return out;
}

// Full = no empty slot, and no stack that can take more of what comes next. Give only the names of
// that: a cherry log that could be joined by 63 others is no room for spruce.
function isFull(bot, coming) {
  return freeSlots(bot) === 0 && !stacks(bot).some(i => coming.has(i.name) && i.count < stackLimit(i));
}
function describe(bot) {
  const by = new Map();
  for (const i of stacks(bot)) { const e = by.get(i.name) || { slots: 0, count: 0 }; e.slots++; e.count += i.count; by.set(i.name, e); }
  const list = [...by].sort((a, b) => b[1].slots - a[1].slots).slice(0, 6).map(([n, e]) => `${n} ${e.slots} slot${e.slots > 1 ? "s" : ""} (${e.count})`);
  return `${36 - freeSlots(bot)} of 36 slots: ${list.join(", ")}`;
}

// The direction with the most open space at throwing height, behind the bot when equal.
// null when the surroundings can't be read. next: where the bot goes from here. Three open
// blocks on another side are better than any number on that one (then `inTheWay` is false).
function openSide(bot, next = null) {
  const me = bot.entity.position; let best = null;
  if (!bot.blockAt(me)) return null;
  for (const turn of [4, 3, 5, 2, 6, 1, 7, 0]) {
    // Along the grid, the way tunnels run: a thrown item needs some width, and catches on corners.
    const yaw = (Math.round(bot.entity.yaw / (Math.PI / 4)) + turn) * Math.PI / 4, dx = -Math.sin(yaw), dz = -Math.cos(yaw);
    const free = (d, up) => [-0.2, 0.2].every(w => { const b = bot.blockAt(me.offset(dx * d - dz * w, up, dz * d + dx * w), false); return b && b.boundingBox === "empty"; });
    let room = 0;
    for (let d = 1; d <= 6; d++) {
      if (!free(d - 0.5, 1.3) || !free(d, 1.3) || (d <= 3 && !(free(d - 0.5, 0.2) && free(d, 0.2)))) break;
      room = d;
    }
    const x = next ? next.x + 0.5 - me.x : 0, z = next ? next.z + 0.5 - me.z : 0, l = Math.hypot(x, z);
    const inTheWay = l > 1.5 && (dx * x + dz * z) / l > 0.6, worth = room >= 3 && !inTheWay ? room + 10 : room;
    if (!best || worth > best.worth) best = { yaw, room, worth, inTheWay };
  }
  return best;
}

// Moves inside the bot's own inventory. `env` has { bot, speed, say }.
function createHandling({ bot, speed, say }) {
  let slowTosses = false, fillRestUntil = 0, fillRefusals = 0;
  const window = () => bot.inventory;
  const click = async (slot, button, mode) => {
    await bot.clickWindow(slot, button, mode);
    await speed.wait(bot, "click", 120);
  };
  const cursorEmpty = () => !window().selectedItem;
  async function clearCursor(home) {
    if (cursorEmpty()) return true;
    for (let i = 0; i < 3 && !cursorEmpty(); i++) {
      const held = window().selectedItem, slots = window().slots;
      let to = home !== undefined && !slots[home] ? home : -1;
      for (let s = FIRST; to < 0 && s <= LAST; s++) if (slots[s]?.name === held.name && slots[s].count < stackLimit(held)) to = s;
      for (let s = FIRST; to < 0 && s <= LAST; s++) if (!slots[s]) to = s;
      if (to < 0) break;
      await click(to, 0, 0);
    }
    return cursorEmpty();
  }

  return {
    clearCursor,
    // Put this stack in the hand: pick its hotbar slot, or swap it into the hotbar with the
    // number-key click (no cursor). True only when it is really held.
    async hold(item) {
      if (!item) {
        const q = [...Array(9).keys()].find(n => !window().slots[HOTBAR + n]);
        if (q === undefined) return false;
        if (q !== bot.quickBarSlot) bot.setQuickBarSlot(q);
        return true;
      }
      // Two pickaxes of one kind can differ in enchantments, so compare everything about them.
      const marks = i => jsonOf([i.type, i.count, i.components, i.nbt, i.enchants]), wanted = marks(item);
      const isIt = i => !!i && (i === item || (i.type === item.type && marks(i) === wanted));
      for (let tries = 0; tries < 3; tries++) {
        if (isIt(bot.heldItem)) return true;
        const slots = window().slots;
        let slot = isIt(slots[item.slot]) ? item.slot : -1;
        for (let s = FIRST; slot < 0 && s <= LAST; s++) if (isIt(slots[s])) slot = s;
        if (slot < 0) return false;
        if (slot >= HOTBAR) { bot.setQuickBarSlot(slot - HOTBAR); if (isIt(bot.heldItem)) return true; }
        else {
          const q = [...Array(9).keys()].find(n => !slots[HOTBAR + n]) ?? bot.quickBarSlot;
          await bot.clickWindow(slot, q, 2);
          if (bot.quickBarSlot !== q) bot.setQuickBarSlot(q);
        }
        await speed.wait(bot, "verify", 150);
      }
      return isIt(bot.heldItem);
    },

    // Merge split stacks (never food): lift the small one and set it down on a bigger one.
    async mergeStacks(check) {
      const foods = bot.registry?.foodsByName || {};
      const before = freeSlots(bot), open = new Map();
      for (const i of stacks(bot)) {
        if (foods[i.name] || i.count >= stackLimit(i) || i.nbt || i.customName) continue;
        const k = jsonOf([i.name, i.components]); if (!open.has(k)) open.set(k, []); open.get(k).push(i);
      }
      for (const group of open.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => a.count - b.count);
        for (const small of group.slice(0, -1)) { check(); 
          const big = group.find(g => g !== small && window().slots[g.slot]?.name === small.name && window().slots[g.slot].count < stackLimit(small));
          if (!big || window().slots[small.slot]?.name !== small.name) continue;
          try { await click(small.slot, 0, 0); await click(big.slot, 0, 0); } finally { await clearCursor(small.slot); }
        }
      }
      await speed.wait(bot, "verify", 200);
      return freeSlots(bot) > before;
    },

    // Throw stacks away toward the most open side, all in one go: a thrown item can be picked up
    // again after two seconds. Returns { gone, why }: why is set when nothing was thrown.
    async toss(items, check, pickups = () => 0, next = null) {
      if (!items.length || !bot.entity) return { gone: 0 };
      const names = new Set(items.map(i => i.name)), have = () => countOf(bot, i => names.has(i.name));
      const before = have(), planned = items.reduce((n, i) => n + i.count, 0);
      const { yaw, pitch } = bot.entity, side = openSide(bot, next);
      if (side && side.room < 3) return { gone: 0, why: `no side is open far enough here (${side.room} blocks at most)` };
      const way = side ? side.yaw : yaw + Math.PI;
      // The server has to know where the bot looks before the first stack flies. Looking where it
      // already looks does nothing, even while the server is still told of a turn bit by bit, so
      // glance aside first. Twice, because a teleport or push-back from the server undoes the first.
      try {
        bot.clearControlStates?.();
        for (let i = 0; i < 2; i++) { await bot.look?.(way + 0.1, 0, true); await bot.look?.(way, 0, true); await speed.wait(bot, "verify", 120); }
      } catch {}
      const picked = pickups();
      const round = async pause => {
        for (const i of items) {
          check();
          if (window().slots[i.slot]?.name !== i.name) continue;
          await bot.clickWindow(i.slot, 1, 4);   // Ctrl+Q on the slot: the whole stack, no cursor
          await speed.wait(bot, "click", pause);
        }
        await speed.wait(bot, "verify", 600);
      };
      await round(slowTosses ? 400 : 50);
      let gone = Math.max(0, before - have()), why;
      if (gone < planned && pickups() === picked) { await round(300); gone = Math.max(0, before - have()); }
      if (gone < planned / 2) {
        if (pickups() > picked) { slowTosses = false; why = `picked most of it up again (${side ? `${side.room} open blocks` : "unknown space"} that way)`; }
        else if (!slowTosses) { slowTosses = true; speed.report?.(bot, "click-ignored", "thrown items came back"); }
      }
      try { await bot.look?.(yaw, pitch ?? 0, true); } catch {}
      return { gone, why, side };
    },

    // Put single items of what the bot keeps anyway into empty slots, so junk can't get in.
    async reserveSlots(classes, wanted, check, coming = wanted) {
      if (Date.now() < fillRestUntil || fillRefusals >= 3) return 0;
      const slots = window().slots, foods = bot.registry?.foodsByName || {};
      const source = stacks(bot).filter(i => ["keep", "haul"].includes(classes.get(i.slot)) && !foods[i.name] && stackLimit(i) > 1 && i.count > 1 && !i.nbt && !i.customName)
        .sort((a, b) => (coming.has(b.name) - coming.has(a.name)) || (wanted.has(b.name) - wanted.has(a.name)) || b.count - a.count)[0];
      if (!source) return 0;
      const empty = []; for (let s = FIRST; s <= LAST; s++) if (!slots[s]) empty.push(s);
      const carried = new Set(stacks(bot).map(i => i.name));
      const spare = [...wanted].some(n => !carried.has(n)) ? 1 : 0;
      const fill = empty.slice(0, Math.max(0, Math.min(empty.length - spare, source.count - 1)));
      if (!fill.length) return 0;
      try {
        await click(source.slot, 0, 0);
        for (const s of fill) { check(); if (cursorEmpty()) break; await click(s, 1, 0); }
      } finally { await clearCursor(source.slot); }
      await speed.wait(bot, "verify", 200);
      const done = fill.filter(s => window().slots[s]).length;
      if (done < fill.length / 2) {
        fillRestUntil = Date.now() + 10 * 60000;
        if (++fillRefusals === 3) say("the server refuses the clicks that keep junk out of free slots; not trying again until the next login", "info");
      } else fillRefusals = 0;
      return done;
    }
  };
}

// Own eating, for when the Auto eat plugin isn't there.
function pickFood(bot, { lowHealth = false } = {}) {
  const foods = bot.registry?.foodsByName || {};
  const worth = i => foods[i.name].foodPoints ?? 1;
  const list = stacks(bot).filter(i => foods[i.name]);
  if (lowHealth) { const gold = list.find(i => GOLDEN.has(i.name)); if (gold) return gold; }
  return list.filter(i => !RISKY_FOOD.has(i.name) && !GOLDEN.has(i.name)).sort((a, b) => worth(b) - worth(a))[0]
    || list.filter(i => RISKY_FOOD.has(i.name)).sort((a, b) => worth(b) - worth(a))[0] || null;
}

module.exports = { FIRST, LAST, GEAR, BUILDING, GOLDEN, RISKY_FOOD, onList, stacks, freeSlots, countOf, isKeyItem, sortOut, isFull, describe, createHandling, pickFood, openSide };
