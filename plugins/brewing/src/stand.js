// The brewing stand window and the water source.
//
// Brewing stand window (26.1, minecraft:brewing_stand): slots 0-2 = the three bottles,
// 3 = ingredient, 4 = fuel (blaze powder), 5-40 = the player's inventory. Window property 0 =
// brew time left (ticks, 400 at the start), property 1 = fuel left (one blaze powder = 20 brews).
//
// a test server runs a newer version than the bot speaks, through a translator, and the server
// sometimes ignores clicks. Every move goes through core's checked clicks (re-read the window
// from the server after each one, retry what was ignored):
//   - bottles: shift-click (a potion can only go into a bottle slot),
//   - ingredient and fuel: clicks.fill with exactly ONE item (a number-key swap when a stack of
//     one exists, else pick up, one right-click, put the rest back). NOT a shift-click: vanilla
//     shift-clicks blaze powder into the fuel slot and whole stacks into the ingredient slot.
//   - results: shift-click out.
const lib = require("./core-lib");
const P = require("./potion");
const BOTTLES = [0, 1, 2], INGREDIENT = 3, FUEL = 4;
const STANDS = ["brewing_stand"];
const isStand = b => !!b && STANDS.includes(b.name);

// Window properties the server sends (brew time, fuel), caught from before a window opens.
function watchProps(bot) {
  const all = new Map();
  const onProp = p => { if (!p) return; const id = Number(p.windowId); const o = all.get(id) || {}; o[Number(p.property)] = Number(p.value); o.at = Date.now(); all.set(id, o); };
  const onOpen = p => { if (p) all.delete(Number(p.windowId)); };
  bot._client?.on?.("craft_progress_bar", onProp);
  bot._client?.on?.("open_window", onOpen);
  return { of: w => all.get(Number(w?.id)) || {}, stop() { bot._client?.removeListener?.("craft_progress_bar", onProp); bot._client?.removeListener?.("open_window", onOpen); } };
}

function create(bot, w, { check = () => {}, log = () => {}, learned = () => ({}), props = null } = {}) {
  const clicks = lib("clicks").create(bot, w, { delayMs: 200, check, log });
  const prop = () => props ? props.of(w) : {};
  const playerSlots = () => { const out = []; for (let s = w.inventoryStart; s < w.inventoryEnd; s++) out.push(s); return out; };
  // What's in the three bottle slots: [{ slot, item, potion } | null].
  const bottles = () => BOTTLES.map(s => { const it = w.slots[s]; if (!it) return null; const r = P.read(it, learned()); return { slot: s, name: it.name, item: r?.item || it.name, potion: r?.potion || null, plain: !!r }; });
  const filled = () => BOTTLES.filter(s => w.slots[s]).length;

  // Shift-click potions that pick(item) says into the empty bottle slots, up to n in the stand.
  async function loadBottles(pick, n) {
    for (let guard = 0; guard < 12 && filled() < n; guard++) {
      check();
      const src = playerSlots().find(s => w.slots[s] && pick(w.slots[s]));
      if (src == null) break;
      const before = filled();
      await clicks.click(src, 0, 1); await clicks.sync();
      if (w.selectedItem) await clicks.clearCursor();
      lib.report(bot, filled() > before ? "click-ok" : "click-ignored", `bottle into the brewing stand from slot ${src}`);
    }
    return filled();
  }
  // Exactly one `name` in the ingredient slot (whatever else was there comes out first).
  async function putIngredient(name) {
    for (let tries = 0; tries < 3; tries++) {
      check();
      const cur = w.slots[INGREDIENT];
      if (cur && (cur.name !== name || !P.plain(cur))) { await clicks.shift(INGREDIENT); continue; }
      if (cur) return true;
      await clicks.fill(INGREDIENT, [name], 1, 1);
      if (w.slots[INGREDIENT]?.name === name) return true;
    }
    return w.slots[INGREDIENT]?.name === name;
  }
  // Fuel: one blaze powder when the slot is empty and the stand has none left (or we can't tell).
  const fuelLeft = () => prop()[1];
  // The fuel bar arrives AFTER the window's items: wait for it (the owner, 1.1.1: a stand with fuel
  // left looked empty before the gunpowder step, and the bot carried no spare powder).
  async function ensureFuel() {
    if (w.slots[FUEL]) return true;
    for (let t = 0; t < 8 && fuelLeft() == null; t++) await lib.pace(bot, "verify", 250);
    if (fuelLeft() > 0) return true;
    const have = playerSlots().some(s => w.slots[s]?.name === "blaze_powder" && P.plain(w.slots[s]));
    // Still no fuel bar from the server: try without; the brew check after the ingredient tells.
    if (!have) return fuelLeft() == null;
    await clicks.fill(FUEL, ["blaze_powder"], 1, 1);
    return !!w.slots[FUEL] || fuelLeft() > 0;
  }
  // Take everything out of the bottle slots. Returns how many came out.
  async function collect(slots = BOTTLES) {
    let n = 0;
    for (const s of slots) if (w.slots[s]) { const before = filled(); await clicks.shift(s); if (filled() < before) n++; }
    return n;
  }
  const takeIngredient = async () => { if (w.slots[INGREDIENT]) await clicks.shift(INGREDIENT); return !w.slots[INGREDIENT]; };
  // Brewing right now: the brew time property counts down from 400 while the ingredient is in.
  const brewing = () => (prop()[0] || 0) > 0;
  return { clicks, bottles, filled, loadBottles, putIngredient, ensureFuel, collect, takeIngredient, brewing, fuelLeft, ingredient: () => w.slots[INGREDIENT], sync: () => clicks.sync() };
}

// Fill glass bottles at the water: a water source block (use the bottle on it) or a water
// cauldron (use it on the cauldron). Stops at `n` water bottles carried, or when out of bottles.
// Returns how many it filled.
async function fillBottles(bot, pos, n, { goals, walk, say = () => {}, check = () => {}, learned = () => ({}), onLearn = () => {} }) {
  const { Vec3 } = require("vec3");
  const p = new Vec3(pos.x, pos.y, pos.z);
  const isWaterBottle = it => { const r = P.read(it, learned()); return !!r && r.item === "potion" && r.potion === "water"; };
  const waterNow = () => bot.inventory.items().filter(it => it.name === "potion" && P.plainPotion(it) && (P.read(it, learned())?.potion === "water")).length;
  const anyPotions = () => bot.inventory.items().filter(it => it.name === "potion").length;
  const bottleStack = () => bot.inventory.items().find(P.plainOf("glass_bottle"));
  if (bot.entity.position.distanceTo(p.offset(0.5, 0.5, 0.5)) > 3.5) await walk(new goals.GoalNear(p.x, p.y, p.z, 2), `the water at ${p.x}, ${p.y}, ${p.z}`, 60000);
  let made = 0, misses = 0;
  while (made < n) {
    check();
    const b = bot.blockAt(p);
    const cauldron = b?.name === "water_cauldron";
    if (!b || !(cauldron || b.name === "water")) throw new Error(`no water at ${p.x}, ${p.y}, ${p.z} (found ${b ? b.name : "an unloaded block"}); set the water spot again`);
    if (!cauldron && Number(b.getProperties?.().level || 0) !== 0) throw new Error(`the water at ${p.x}, ${p.y}, ${p.z} is flowing water; bottles only fill from a still source block`);
    const stack = bottleStack();
    if (!stack) break;
    if (bot.heldItem?.slot !== stack.slot || bot.heldItem?.name !== "glass_bottle") await bot.equip(stack, "hand");
    try { await bot.lookAt(p.offset(0.5, cauldron ? 0.9 : 0.85, 0.5), lib("speed").mode() !== "vanilla"); } catch {}
    const before = anyPotions(), snap = new Map(bot.inventory.items().filter(it => it.name === "potion").map(it => [it.slot, P.rawId(it)]));
    if (cauldron) await bot.activateBlock(b); else await bot.activateItem();
    await lib.pace(bot, "click", 250);
    let got = anyPotions() > before;
    for (let t = 0; !got && t < 4; t++) { await lib.pace(bot, "verify", 200); got = anyPotions() > before; }
    if (!got) {
      lib.report(bot, "click-ignored", "filling a glass bottle");
      if (++misses >= 4) throw new Error(`using a glass bottle on the water at ${p.x}, ${p.y}, ${p.z} filled nothing (4 tries): is the water within reach and in sight?`);
      continue;
    }
    lib.report(bot, "click-ok");
    misses = 0; made++;
    // The id the server uses for water (the translator may number potions differently).
    const fresh = bot.inventory.items().find(it => it.name === "potion" && P.plainPotion(it) && !snap.has(it.slot));
    if (fresh && typeof P.rawId(fresh) === "number" && learned().water !== P.rawId(fresh)) onLearn("water", P.rawId(fresh));
  }
  if (made) say(`filled ${made} bottle${made === 1 ? "" : "s"} with water (${waterNow()} carried)`);
  return made;
}

// Brewing stands within `radius` of each point (the water, the bot), nearest first: [{ x, y, z }].
function findStands(bot, points, radius = 16) {
  const id = bot.registry?.blocksByName?.brewing_stand?.id;
  if (id == null) return [];
  const out = new Map();
  for (const pt of points.filter(Boolean)) {
    const { Vec3 } = require("vec3");
    let found = [];
    try { found = lib("finder").findBlocks(bot, { matching: [id], point: new Vec3(pt.x, pt.y, pt.z), maxDistance: radius, count: 32 }); } catch {}
    for (const q of found) out.set(`${q.x},${q.y},${q.z}`, { x: q.x, y: q.y, z: q.z });
  }
  const me = bot.entity?.position;
  return [...out.values()].sort((a, b) => !me ? 0 : Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z));
}

module.exports = { create, fillBottles, findStands, watchProps, isStand, BOTTLES, INGREDIENT, FUEL };
