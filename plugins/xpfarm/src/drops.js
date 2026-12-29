// What counts as a mob drop at the grinder (the owner, 2026-12-27: skeletons next to the zombies,
// "make sure the bots dump all the drops of those mobs"). Two kinds:
//   - loose items: the ids typed on the page, plus everything the farm's mobs drop. What the bot
//     brought along (food, an order's iron) is its own (`own`) and stays;
//   - worn-out mob gear (bows, swords, armor). Never the bot's own things: see junkGear.
// Loose items other than the typed ones, flesh, bones and arrows only go down to what the bot brought.
const lib = require("./core-lib");
const swordLib = require("./sword");
const norm = s => String(s || "").trim().toLowerCase().replace(/^minecraft:/, "");
const ZOMBIE = ["rotten_flesh", "iron_ingot", "carrot", "potato", "baked_potato"], SKELETON = ["bone", "arrow"];
const DROPS = { zombie: ZOMBIE, husk: ZOMBIE, zombie_villager: ZOMBIE, skeleton: SKELETON, stray: SKELETON, bogged: SKELETON };
const NEVER_OWN = new Set(["rotten_flesh", "bone", "arrow"]);   // farm bots fight with a sword
// 1.5.6: what a new tracker's first look (after a restart or a reconnect) counts as the bot's own, at
// most, of each item: a bag of old drops can't pass for things it brought along.
const OWN_CAP = 64;
const MOB_GEAR = /^((leather|golden|chainmail|copper|iron)_(helmet|chestplate|leggings|boots)|iron_(sword|shovel|spear)|bow)$/;
const ARMOR_SLOT = { helmet: 5, chestplate: 6, leggings: 7, boots: 8 };
const GEAR_PIECES = 6;   // this many pieces of mob gear are worth a /trash of their own

// The farm's mobs whose drops are known (an empty list = the Hostile mobs group).
const mobs = c => c.type !== "grinder" || c.mobDrops === false ? [] : (c.targets?.length ? c.targets.filter(m => DROPS[m]) : c.hostile ? Object.keys(DROPS) : []);
const listed = c => new Set((c.trashItems || []).map(norm));
const loose = c => new Set(mobs(c).flatMap(m => DROPS[m]));

// Same piece, whatever its wear.
const sign = (it, reg) => `${it.name}|${swordLib.enchList(it, reg).map(e => `${e.name}:${e.lvl}`).sort().join(",")}`;
const damageOf = it => Number(it.durabilityUsed ?? (Array.isArray(it.components) ? it.components.find(x => norm(x?.type) === "damage")?.data : 0)) || 0;
const vanillaOnly = it => !it.customName && !(it.customLore || []).some(l => l && String(l).trim())
  && Array.isArray(it.components || []) && (it.components || []).every(x => ["damage", "repair_cost", "enchantments"].includes(norm(x?.type)))
  && !(it.nbt && !Array.isArray(it.components));
// Gear a zombie or skeleton died with: used, a kind they wear, nothing custom on it. Diamond and
// netherite are never junk. An enchanted piece must also have come in at the farm, with levels a
// mob can have.
function junkGear(it, own, reg) {
  if (!MOB_GEAR.test(norm(it.name)) || !vanillaOnly(it) || !(damageOf(it) > 0)) return false;
  const e = swordLib.enchList(it, reg);
  return !e.length || (e.every(x => x.lvl <= 5) && !own.gear.has(sign(it, reg)));
}

const nothing = () => ({ items: {}, gear: new Set() });
const counts = items => { const n = {}; for (const it of items) if (it) n[norm(it.name)] = (n[norm(it.name)] || 0) + it.count; return n; };

// The stacks to get rid of, out of `items` (the inventory, or its copy in an open window).
function pick(bot, c, items, own = nothing(), making = () => false) {
  const typed = listed(c), known = loose(c), reg = bot.registry, out = [];
  const list = items.filter(Boolean), have = counts(list), plain = lib("clicks").plain;
  for (const it of [...list].sort((a, b) => a.count - b.count)) {   // small stacks first: more of them fit above what is its own
    const n = norm(it.name);
    if (!plain(it)) continue;
    if (typed.has(n) || (known.has(n) && NEVER_OWN.has(n))) out.push(it);
    else if (known.has(n) && have[n] - it.count >= (own.items[n] || 0)) { have[n] -= it.count; out.push(it); }
  }
  if (!mobs(c).length) return out;
  const sword = swordLib.best(list, reg)?.item;
  for (const it of list) {
    if (out.includes(it) || it === sword || !junkGear(it, own, reg) || making(it)) continue;
    const slot = ARMOR_SLOT[norm(it.name).split("_").pop()];
    if (slot && !bot.inventory.slots[slot]) continue;   // better than nothing: ensureArmor wears it
    out.push(it);
  }
  return out;
}
const isGear = it => MOB_GEAR.test(norm(it.name));

// Keeps track of what is the bot's own: what it has when it arrives at the stand spot, minus the
// drops it still had from the last stint there. Call at(items) every round at the spot, away()
// whenever it leaves for anything.
// 1.5.6: seen(name, count) hears what is left of an item while the bot is elsewhere (trackerFor), so
// old drops it used up or put away meanwhile aren't held against what it fetches. The first look can't
// tell its own things from old drops: there at most cap() of each item count as its own.
function tracker(reg = () => undefined, cap = () => OWN_CAP) {
  let own = nothing(), last = null, arrived = false;
  const most = () => { let m = 0; try { m = Number(cap()); } catch {} return m > 0 ? m : OWN_CAP; };
  return {
    own: () => own,
    ready: () => arrived,
    away() { arrived = false; },
    seen(n, k) { if (last && k < (last.items[n] || 0)) last.items[n] = k; },
    at(items) {
      const now = counts(items);
      if (!arrived) {
        const top = last ? Infinity : most();
        for (const [n, k] of Object.entries(now)) own.items[n] = Math.min(top, (own.items[n] || 0) + Math.max(0, k - (last?.items[n] || 0)));
        for (const it of items) if (it && isGear(it)) { const s = sign(it, reg()); if (!last?.gear.has(s)) own.gear.add(s); }
        arrived = true;
      }
      for (const n of Object.keys(own.items)) { own.items[n] = Math.min(own.items[n], now[n] || 0); if (!own.items[n]) delete own.items[n]; }
      last = { items: now, gear: new Set(items.filter(it => it && isGear(it)).map(it => sign(it, reg()))) };
    }
  };
}
// 1.5.6: one tracker per bot (its Mineflayer bot object), not per runner. Every farmTo for the Auto anvil
// or Kits makes a new runner, and a new tracker took the drops left from the last stint (a borrowed turn
// that ended, a stop) for things the bot brought along, so they were never dumped and the bags filled up.
// It hears of every change to the inventory. A reconnect is a new bot object, so it starts afresh.
const TRACKERS = new WeakMap();
function trackerFor(bot, reg = () => undefined, cap = () => OWN_CAP) {
  if (!bot || typeof bot !== "object") return tracker(reg, cap);
  let t = TRACKERS.get(bot);
  if (!t) {
    t = tracker(reg, cap); TRACKERS.set(bot, t);
    const inv = bot.inventory;
    if (typeof inv?.on === "function") inv.on("updateSlot", (slot, before) => {
      if (!before?.name) return;
      try { const n = norm(before.name); t.seen(n, counts(inv.items())[n] || 0); } catch {}
    });
  }
  return t;
}
module.exports = { sign, pick, tracker, trackerFor, isGear, junkGear, mobs, DROPS, GEAR_PIECES, OWN_CAP, nothing };
