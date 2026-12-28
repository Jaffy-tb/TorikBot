const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const R = require("../src/recipes");
const P = require("../src/potion");
const store = require("../src/store");
const { createRunner } = require("../src/runner");

// ---- Items (26.1 components; potion ids by the vanilla registry order) ----
const potion = (name, item = "potion", extra = []) => ({ name: item, count: 1, stackSize: 1, components: [{ type: "potion_contents", data: { potionId: R.IDS.indexOf(name), customEffects: [] } }, ...extra] });
const stack = (name, count = 1, components = []) => ({ name, count, stackSize: name === "turtle_helmet" ? 1 : 64, components });
const contentsOf = it => R.IDS[it?.components?.find(c => c.type === "potion_contents")?.data.potionId];

// Vanilla mixes, as a 26.1 server applies them.
function mix(it, ing) {
  if (!it) return null;
  if (it.trueContents) it = potion(it.trueContents, it.name);
  if (ing === "gunpowder" && it.name === "potion") return { ...it, name: "splash_potion" };
  if (ing === "dragon_breath" && it.name === "splash_potion") return { ...it, name: "lingering_potion" };
  const m = R.MIXES.find(x => x[0] === contentsOf(it) && x[1] === ing);
  return m ? potion(m[2], it.name) : null;
}
const isIngredient = name => R.INGREDIENTS.includes(name);
const bottleOk = it => ["potion", "splash_potion", "lingering_potion", "glass_bottle"].includes(it.name);

// ---- A fake 26.1 bot with brewing stands, water and chests ----
function fakeBot({ items = [], stands = [new Vec3(3, 64, 0)], water = new Vec3(0, 64, 4), chests = {}, ignoreEvery = 0, brewMs = 1200, standFuel = 0, cauldron = false, propDelay = 1, brewExtra = null, renamed = {} } = {}) {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) };
  bot.registry = { itemsByName: {}, foodsByName: {}, blocksByName: {} };
  bot.supportFeature = () => false;
  const inv = new Array(46).fill(null);
  let k = 9;
  for (const it of items) inv[k++] = { ...it, slot: k - 1 };
  bot.inventory = { slots: inv, items: () => inv.filter((x, i) => x && i >= 9 && i <= 44).map((x, i) => x), inventoryStart: 9, inventoryEnd: 45 };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  Object.defineProperty(bot, "heldItem", { get: () => inv[36 + bot.quickBarSlot] });
  const blocks = new Map();
  const standState = new Map();
  for (const p of stands) { blocks.set(p.toString(), "brewing_stand"); standState.set(p.toString(), { slots: [null, null, null, null, null], fuel: standFuel, timer: null, left: 0, pos: p }); }
  blocks.set(water.toString(), cauldron ? "water_cauldron" : "water");
  const chestMap = new Map();
  for (const [key, c] of Object.entries(chests)) { blocks.set(key, "chest"); const sl = new Array(27).fill(null); c.items.forEach((it, i) => { sl[i] = { ...it, slot: i }; }); chestMap.set(key, { title: c.title ? JSON.stringify({ text: c.title }) : null, slots: sl }); }
  bot.blockAt = p => {
    const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    const name = blocks.get(q.toString()) || (q.y < 64 ? "stone" : "air");
    return { name, position: q, boundingBox: name === "air" || name === "water" ? "empty" : "block", getProperties: () => (name === "water" ? { level: 0 } : {}) };
  };
  bot.lookAt = async () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 1.5); } };
  bot.stats = { clicks: 0, ignored: 0, brews: 0, fills: 0 };
  let current = null, clickNo = 0;

  // Windows: the player part mirrors the inventory (9..44) at inventoryStart..inventoryStart+35.
  function openWindow(type, size, src) {
    const w = { id: 7 + Math.floor(Math.random() * 50), type, slots: new Array(size + 36).fill(null), inventoryStart: size, inventoryEnd: size + 36, selectedItem: null, src };
    for (let s = 9; s <= 44; s++) w.slots[s - 9 + size] = inv[s] ? { ...inv[s], slot: s - 9 + size } : null;
    for (let s = 0; s < size; s++) w.slots[s] = src.slots[s] ? { ...src.slots[s], slot: s } : null;
    if (type === "chest") w.title = src.title;
    bot.currentWindow = current = w;
    bot._client.emit("open_window", { windowId: w.id });
    if (type === "minecraft:brewing_stand") setTimeout(() => props(src), propDelay);
    return w;
  }
  const props = st => { if (current?.src !== st) return; bot._client.emit("craft_progress_bar", { windowId: current.id, property: 0, value: st.left }); bot._client.emit("craft_progress_bar", { windowId: current.id, property: 1, value: st.fuel }); };
  function writeBack(w) {
    for (let s = 0; s < w.inventoryStart; s++) w.src.slots[s] = w.slots[s] ? { ...w.slots[s] } : null;
    for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const it = w.slots[s]; inv[s - w.inventoryStart + 9] = it ? { ...it, slot: s - w.inventoryStart + 9 } : null; }
  }
  bot.closeWindow = w => {
    if (bot.currentWindow !== w) return;
    if (w.selectedItem) { const e = w.slots.findIndex((x, i) => i >= w.inventoryStart && !x); if (e >= 0) w.slots[e] = w.selectedItem; w.selectedItem = null; }
    writeBack(w);
    bot.currentWindow = current = null;
  };
  // The stand brews by itself: fuel from the fuel slot, starts when the ingredient fits a bottle.
  function tick(st) {
    if (st.timer) return;
    const ing = st.slots[3];
    if (!ing || ![0, 1, 2].some(s => mix(st.slots[s], ing.name))) return;
    if (st.fuel <= 0 && st.slots[4]?.name === "blaze_powder") { st.fuel = 20; st.slots[4] = st.slots[4].count > 1 ? { ...st.slots[4], count: st.slots[4].count - 1 } : null; if (current?.src === st) current.slots[4] = st.slots[4] && { ...st.slots[4], slot: 4 }; }
    if (st.fuel <= 0) return;
    st.fuel--; st.left = 400;
    props(st);
    st.timer = setTimeout(() => {
      st.timer = null; st.left = 0;
      const now = current?.src === st ? current.slots : st.slots;
      for (const s of [0, 1, 2]) { const m = mix(now[s], st.slots[3]?.name); if (m) { const ren = renamed[`${m.name}:${contentsOf(m) ?? contentsOf(now[s])}`] || renamed[contentsOf(m)]; now[s] = ren ? { ...m, trueContents: contentsOf(m), customName: ren, components: [{ type: "potion_contents", data: { potionId: 1, customColor: 9145227, customEffects: [{ effect: 37, details: { amplifier: 0, duration: 3600, ambient: false, showParticles: true, showIcon: true } }] } }, { type: "custom_name", data: ren }], slot: s } : { ...m, components: brewExtra ? [...m.components, ...brewExtra] : m.components, slot: s }; } }
      const left = (now[3]?.count || 1) - 1;
      now[3] = left > 0 ? { ...now[3], count: left } : null;
      if (current?.src === st) writeBack(current); else st.slots = now;
      bot.stats.brews++;
      props(st);
      tick(st);
    }, brewMs);
  }
  bot.openBlock = async b => { const st = standState.get(b.position.toString()); if (!st) throw new Error("not a brewing stand"); return openWindow("minecraft:brewing_stand", 5, st); };
  bot.openContainer = async b => { const c = chestMap.get(b.position.toString()); if (!c) throw new Error("not a chest"); return openWindow("chest", 27, c); };
  const maxOf = (w, s, it) => w.type === "minecraft:brewing_stand" && s < 3 ? 1 : (it.stackSize || 64);
  const accepts = (w, s, it) => w.type !== "minecraft:brewing_stand" || s >= 5 || (s < 3 ? bottleOk(it) : s === 3 ? isIngredient(it.name) : it.name === "blaze_powder");
  const same = (a, b) => a && b && a.name === b.name && JSON.stringify(a.components) === JSON.stringify(b.components);
  function moveTo(w, from, range, reverse = false) {
    const it = w.slots[from]; if (!it) return;
    const order = reverse ? [...range].reverse() : range;
    for (const s of order) { const t = w.slots[s]; if (t && same(t, it) && accepts(w, s, it)) { const n = Math.min(it.count, maxOf(w, s, t) - t.count); if (n > 0) { t.count += n; it.count -= n; } if (!it.count) { w.slots[from] = null; return; } } }
    for (const s of order) { if (!w.slots[s] && accepts(w, s, it)) { const n = Math.min(it.count, maxOf(w, s, it)); w.slots[s] = { ...it, count: n, slot: s }; it.count -= n; if (!it.count) { w.slots[from] = null; return; } } }
  }
  const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow; if (!w) throw new Error("no window");
    bot.stats.clicks++;
    if (ignoreEvery && ++clickNo % ignoreEvery === 0) { bot.stats.ignored++; return; }
    const brew = w.type === "minecraft:brewing_stand", start = w.inventoryStart, end = w.inventoryEnd;
    if (mode === 1) {
      const it = w.slots[slot]; if (!it) return;
      if (slot < start) moveTo(w, slot, range(start, end), true);
      else if (brew) {
        if (it.name === "blaze_powder") { moveTo(w, slot, [4]); if (w.slots[slot]) moveTo(w, slot, [3]); }
        else if (isIngredient(it.name)) moveTo(w, slot, [3]);
        else if (bottleOk(it)) moveTo(w, slot, [0, 1, 2]);
      } else moveTo(w, slot, range(0, start));
    } else if (mode === 2) {
      const hot = end - 9 + button, a = w.slots[slot], b = w.slots[hot];
      if (b && !accepts(w, slot, b)) return;
      if (b && b.count > maxOf(w, slot, b)) return;
      w.slots[slot] = b ? { ...b, slot } : null; w.slots[hot] = a ? { ...a, slot: hot } : null;
    } else if (mode === 0) {
      const cur = w.selectedItem, it = w.slots[slot];
      if (button === 0) {
        if (!cur) { w.selectedItem = it; w.slots[slot] = null; }
        else if (!it) { if (!accepts(w, slot, cur)) return; const n = Math.min(cur.count, maxOf(w, slot, cur)); w.slots[slot] = { ...cur, count: n, slot }; w.selectedItem = cur.count - n ? { ...cur, count: cur.count - n } : null; }
        else if (same(cur, it)) { const n = Math.min(cur.count, maxOf(w, slot, it) - it.count); it.count += n; w.selectedItem = cur.count - n ? { ...cur, count: cur.count - n } : null; }
        else if (accepts(w, slot, cur)) { w.slots[slot] = { ...cur, slot }; w.selectedItem = it; }
      } else {
        if (!cur) { if (!it) return; const half = Math.ceil(it.count / 2); w.selectedItem = { ...it, count: half }; w.slots[slot] = it.count - half ? { ...it, count: it.count - half } : null; }
        else if (!it) { if (!accepts(w, slot, cur)) return; w.slots[slot] = { ...cur, count: 1, slot }; w.selectedItem = cur.count > 1 ? { ...cur, count: cur.count - 1 } : null; }
        else if (same(cur, it) && it.count < maxOf(w, slot, it)) { it.count++; w.selectedItem = cur.count > 1 ? { ...cur, count: cur.count - 1 } : null; }
      }
    }
    if (brew) { for (let s = 0; s < 5; s++) w.src.slots[s] = w.slots[s] ? { ...w.slots[s] } : null; tick(w.src); }
  };
  // Glass bottle on water (or a water cauldron) = one water bottle.
  bot.equip = async (item, where) => {
    const from = inv.indexOf(inv.find(x => x && x.slot === item.slot && x.name === item.name));
    const hot = 36 + bot.quickBarSlot;
    if (from !== hot) { const t = inv[hot]; inv[hot] = { ...inv[from], slot: hot }; inv[from] = t ? { ...t, slot: from } : null; }
  };
  const fill = () => {
    const h = inv[36 + bot.quickBarSlot];
    if (!h || h.name !== "glass_bottle") return;
    bot.stats.fills++;
    h.count--; if (!h.count) inv[36 + bot.quickBarSlot] = null;
    const e = inv.findIndex((x, i) => i >= 9 && i <= 44 && !x);
    if (e >= 0) inv[e] = { ...potion("water"), slot: e };
  };
  bot.activateItem = async () => { if (!cauldron && ignoreEvery && ++clickNo % ignoreEvery === 0) return; fill(); };
  bot.activateBlock = async b => { if (b.name === "water_cauldron") fill(); };
  bot.stands = standState; bot.chestMap = chestMap; bot.inv = inv;
  return bot;
}
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const walkOf = bot => async goal => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 1.5); };
function freshDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  return db;
}
// The storage plugin's shared API over the fake chests (sources, stock, reportContents).
function fakeStorage(bot, storageKeys) {
  const ids = new Map(storageKeys.map((k, i) => [k, i + 1]));
  const chestOf = k => { const [x, y, z] = k.slice(1, -1).split(",").map(Number); return { id: ids.get(k), x, y, z, name: `storage ${ids.get(k)}` }; };
  const rows = name => storageKeys.flatMap(k => bot.chestMap.get(k).slots.filter(it => it && it.name === name && P.plain(it)).map(it => ({ chest: chestOf(k), count: it.count })));
  return { reportContents: () => {}, stock: name => rows(name).reduce((n, r) => n + r.count, 0), sources: name => rows(name) };
}
async function runUntil(r, cond, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise(res => setTimeout(res, 50)); }
  return false;
}
function setup(bot, cfg, sharedObj = {}) {
  const s = store.create(freshDb());
  s.setConfig({ botId: 1, ...cfg });
  return s;
}

// ---- Recipes ----
test("plans: strength II splash = wart, blaze powder, glowstone, gunpowder", () => {
  const p = R.plan({ potion: "strength", variant: "strong", form: "splash" });
  assert.deepStrictEqual(p.steps.map(s => s.ingredient), ["nether_wart", "blaze_powder", "glowstone_dust", "gunpowder"]);
  assert.deepStrictEqual(p.target, { item: "splash_potion", potion: "strong_strength" });
});
test("plans: long invisibility, lingering harming, weakness straight from water", () => {
  const inv = R.plan({ potion: "invisibility", variant: "long" }).steps.map(s => s.ingredient);
  assert.strictEqual(inv[0], "nether_wart"); assert.strictEqual(inv[1], "golden_carrot"); assert.strictEqual(inv.length, 4);
  assert.ok(inv.includes("redstone") && inv.includes("fermented_spider_eye"));
  assert.deepStrictEqual(R.plan({ potion: "harming", form: "lingering" }, n => (n === "spider_eye" ? 10 : 0)).steps.map(s => s.ingredient), ["nether_wart", "spider_eye", "fermented_spider_eye", "gunpowder", "dragon_breath"]);
  assert.deepStrictEqual(R.plan({ potion: "harming" }, n => (n === "glistering_melon_slice" ? 10 : 0)).steps.map(s => s.ingredient), ["nether_wart", "glistering_melon_slice", "fermented_spider_eye"]);
  assert.deepStrictEqual(R.plan({ potion: "weakness" }).steps.map(s => s.ingredient), ["fermented_spider_eye"]);
  assert.throws(() => R.plan({ potion: "healing", variant: "long" }), /no longer version/);
  assert.throws(() => R.plan({ potion: "fire_resistance", variant: "strong" }), /no stronger/);
});
test("every orderable potion has a recipe from water", () => {
  for (const [name, p] of Object.entries(R.POTIONS)) for (const v of ["base", ...(p.long ? ["long"] : []), ...(p.strong ? ["strong"] : [])]) assert.ok(R.plan({ potion: name, variant: v, form: "lingering" }).steps.length >= 3, `${name} ${v}`);
});
test("plain potions only: custom names, lore, extra data and custom effects don't count", () => {
  assert.ok(P.plainPotion(potion("water")));
  assert.strictEqual(P.read(potion("strength", "splash_potion")).potion, "strength");
  assert.ok(!P.plainPotion({ ...potion("water"), customName: "Holy water" }));
  assert.ok(!P.plainPotion(potion("water", "potion", [{ type: "custom_model_data", data: {} }])));
  assert.ok(!P.plainPotion({ name: "potion", count: 1, components: [{ type: "potion_contents", data: { potionId: 0, customEffects: [{ id: 1 }] } }] }));
  assert.ok(!P.plainOf("nether_wart")(stack("nether_wart", 3, [{ type: "custom_model_data", data: {} }])));
  assert.strictEqual(P.nameOf(5, { water: 5 }), "water");
});
test("store: orders validate potion, strength and bottle", () => {
  const s = store.create(freshDb());
  assert.throws(() => s.addOrder({ potion: "flying" }), /isn't a potion/);
  assert.throws(() => s.addOrder({ potion: "healing", variant: "long" }), /no longer/);
  const o = s.addOrder({ potion: "Potion of Strength", variant: "strong", form: "splash", count: 6 });
  assert.strictEqual(o.potion, "strength");
  assert.strictEqual(store.missing(s.config()), "Pick the bot that brews.");
  s.setConfig({ botId: 2, stands: "1 64 1\n1 64 1\n2 64 1", water: "0 64 4" });
  assert.strictEqual(s.config().stands.length, 2);
  assert.strictEqual(store.missing(s.config()), null);
});

// ---- Whole runs on the fake server ----
test("brews 3 Strength II from carried ingredients, fuels the stand, fills water, into the output chest", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ items: [stack("glass_bottle", 3), stack("nether_wart", 5), stack("blaze_powder", 4), stack("glowstone_dust", 2)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: { x: out.x, y: out.y, z: out.z } });
  s.addOrder({ potion: "strength", variant: "strong", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done"), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.strictEqual(got.length, 3);
  assert.ok(got.every(it => it.name === "potion" && contentsOf(it) === "strong_strength"));
  assert.strictEqual(bot.stats.brews, 3);
  assert.strictEqual(bot.stats.fills, 3);
  // Blaze powder went in once as fuel (shift-click would have put the ingredient one there too).
  assert.strictEqual(bot.stands.get(new Vec3(3, 64, 0).toString()).fuel, 17);
});

test("two stands, splash, ingredients and bottles taken from storage, 20% of clicks ignored", async () => {
  const st1 = new Vec3(3, 64, 0), st2 = new Vec3(3, 64, 2), out = new Vec3(-4, 64, 0), s1 = new Vec3(10, 64, 10), s2 = new Vec3(12, 64, 10);
  const bot = fakeBot({ stands: [st1, st2], ignoreEvery: 5, standFuel: 0, items: [stack("bread", 8)],
    chests: { [out.toString()]: { title: "dumpchest", items: [] }, [s1.toString()]: { items: [stack("glass_bottle", 16), stack("nether_wart", 64), stack("nether_wart", 3, [{ type: "custom_model_data", data: {} }])] }, [s2.toString()]: { items: [stack("sugar", 20), stack("gunpowder", 10), stack("blaze_powder", 6)] } } });
  const s = setup(bot, { stands: [st1, st2], water: { x: 0, y: 64, z: 4 }, output: "storage" });
  // Drop inventory remembers where "dumpchest" is.
  s.db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("inventory_drop_named_chests", JSON.stringify({ dumpchest: [{ x: out.x, y: out.y, z: out.z }] }));
  s.addOrder({ potion: "swiftness", form: "splash", count: 5 });
  const storage = fakeStorage(bot, [s1.toString(), s2.toString()]);
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({ storage }) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 120000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  assert.ok(await runUntil(r, () => r.view().status === "idle" && !bot.inventory.items().some(i => i.name !== "bread"), 30000), JSON.stringify(bot.inventory.items().map(i => i.name)));
  const got = bot.chestMap.get(out.toString()).slots.filter(it => it && it.name === "splash_potion");
  assert.strictEqual(got.length, 5, JSON.stringify(got.map(i => [i.name, contentsOf(i)])) + JSON.stringify(bot.stats) + JSON.stringify(r.view().problems));
  assert.ok(got.every(it => it.name === "splash_potion" && contentsOf(it) === "swiftness"), JSON.stringify(got));
  r.stop();
  assert.ok(bot.stats.ignored > 0);
  // The reskinned nether wart stayed in storage.
  assert.ok(bot.chestMap.get(s1.toString()).slots.some(it => it && it.name === "nether_wart" && it.components.length));
});

test("missing fermented spider eye: asks crafting, waits, then brews when storage has it", async () => {
  const out = new Vec3(-4, 64, 0), s1 = new Vec3(10, 64, 10);
  const bot = fakeBot({ items: [stack("glass_bottle", 3), stack("blaze_powder", 2)], chests: { [out.toString()]: { items: [] }, [s1.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, shortCheckMinutes: 1 });
  s.addOrder({ potion: "weakness", count: 3 });
  const storage = fakeStorage(bot, [s1.toString()]);
  const asked = [];
  const crafting = { request: (item, n, o) => { asked.push([item, n, o.requester]); return { id: 9 }; }, orderStatus: () => ({ id: 9, status: "queued", made: 0, count: 3 }) };
  let t = Date.now();
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, now: () => t, shared: () => ({ storage, crafting }) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "waiting"));
  assert.deepStrictEqual(asked, [["fermented_spider_eye", 1, "brewing"]]);
  assert.match(s.orders()[0].message, /crafting order #9/);
  // The crafted eye arrives in storage; a minute later it looks again and brews.
  bot.chestMap.get(s1.toString()).slots[0] = { ...stack("fermented_spider_eye", 1), slot: 0 };
  t += 61000; r.poke();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done"), JSON.stringify(s.orders()[0]));
  r.stop();
  assert.strictEqual(bot.chestMap.get(out.toString()).slots.filter(it => it && contentsOf(it) === "weakness").length, 3);
});

test("a stand that won't brew (no fuel anywhere) is reported, the order fails cleanly", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ items: [stack("glass_bottle", 3), stack("nether_wart", 1)], chests: { [out.toString()]: { items: [] }, "(-6, 64, 0)": { title: "dumpchest", items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out });
  s.addOrder({ potion: "awkward", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => ["failed", "waiting"].includes(s.orders()[0].status)), JSON.stringify(s.orders()[0]));
  r.stop();
  assert.match(JSON.stringify(r.view().problems) + s.orders()[0].message, /fuel|blaze powder/);
});

test("water cauldron works too; learned water id is kept", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ cauldron: true, items: [stack("glass_bottle", 2), stack("nether_wart", 1), stack("blaze_powder", 1)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out });
  s.addOrder({ potion: "awkward", count: 2 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done"), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  assert.strictEqual(bot.chestMap.get(out.toString()).slots.filter(it => it && contentsOf(it) === "awkward").length, 2);
  assert.strictEqual(s.potionIds().water, 0);
});

test("1.1.0: no stands set: finds the brewing stands near the water and uses both; a broken one comes off the list", async () => {
  const st1 = new Vec3(3, 64, 0), st2 = new Vec3(3, 64, 2), out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ stands: [st1, st2], items: [stack("glass_bottle", 6), stack("nether_wart", 2), stack("blaze_powder", 2)], chests: { [out.toString()]: { items: [] } } });
  bot.registry.blocksByName.brewing_stand = { id: 99 };
  bot.findBlocks = ({ matching, point, maxDistance }) => matching.includes(99) ? [st1, st2].filter(p => p.distanceTo(point) <= maxDistance) : [];
  const s = setup(bot, { water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, stands: [{ x: 9, y: 64, z: 9 }] });
  assert.strictEqual(store.missing({ ...s.config(), stands: [] }), null);
  s.addOrder({ potion: "awkward", count: 6 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  assert.deepStrictEqual(s.config().stands.map(p => `${p.x},${p.z}`).sort(), ["3,0", "3,2"]);
  assert.strictEqual(bot.chestMap.get(out.toString()).slots.filter(it => it && contentsOf(it) === "awkward").length, 6);
  assert.strictEqual(bot.stats.brews, 2);   // both stands at once, one round
});

test("1.1.0: keep rule: tops the chest up to 4 Splash Healing, looks again every 10 minutes", async () => {
  const keepAt = new Vec3(-4, 64, 0);
  const bot = fakeBot({ items: [stack("glass_bottle", 6), stack("nether_wart", 2), stack("glistering_melon_slice", 2), stack("gunpowder", 2), stack("blaze_powder", 2)],
    chests: { [keepAt.toString()]: { items: [potion("healing", "splash_potion"), stack("cobblestone", 5)] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, findStands: false });
  assert.throws(() => s.addRule({ potion: "healing", form: "splash", keep: 0, chest: keepAt }), /How many to keep/);
  const rule = s.addRule({ potion: "healing", form: "splash", keep: 4, chest: `${keepAt.x} ${keepAt.y} ${keepAt.z}` });
  let t = Date.now();
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, now: () => t, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0]?.status === "done", 60000), JSON.stringify(s.orders()) + JSON.stringify(r.view()));
  const o = s.orders()[0];
  assert.strictEqual(o.count, 3); assert.strictEqual(o.rule, rule.id);
  const healing = () => bot.chestMap.get(keepAt.toString()).slots.filter(it => it && it.name === "splash_potion" && contentsOf(it) === "healing").length;
  assert.strictEqual(healing(), 4);
  // Ten minutes later: 4 in the chest, nothing new ordered. Someone takes 2: it brews 2 more... next time.
  t += 10 * 60000 + 1000; r.poke();
  assert.ok(await runUntil(r, () => s.rules()[0].lastCheck >= t, 10000));
  assert.strictEqual(s.orders().length, 1);
  assert.match(s.rules()[0].note, /4 in the chest of 4/);
  r.stop();
});
test("1.1.0: keep rule 'full' fills every empty slot", () => {
  const s = store.create(freshDb());
  const r = s.addRule({ potion: "harming", variant: "strong", form: "splash", full: true, chest: "1 2 3" });
  assert.strictEqual(r.full, true); assert.strictEqual(r.everyMinutes, 10);
  assert.strictEqual(s.dueRules(Date.now()).length, 1);
  s.updateRule(r.id, { lastCheck: Date.now() });
  assert.strictEqual(s.dueRules(Date.now()).length, 0);
});

test("1.1.2: a lagging server (brews take 2x longer, brew time arrives late) still gets the gunpowder step: Splash Healing", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ brewMs: 2600, propDelay: 600, items: [stack("glass_bottle", 3), stack("nether_wart", 1), stack("glistering_melon_slice", 1), stack("gunpowder", 1), stack("blaze_powder", 1)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, findStands: false });
  s.addOrder({ potion: "healing", form: "splash", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.strictEqual(got.length, 3);
  assert.ok(got.every(it => it.name === "splash_potion" && contentsOf(it) === "healing"), JSON.stringify(got));
});

test("1.1.3: brewed potions with extra server components (not custom ones) still count: Splash Infestation", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ brewExtra: [{ type: "potion_duration_scale", data: 1 }, { type: "consumable", data: {} }], items: [stack("glass_bottle", 3), stack("nether_wart", 1), stack("stone", 1), stack("gunpowder", 1), stack("blaze_powder", 1)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, findStands: false });
  s.addOrder({ potion: "infested", form: "splash", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.ok(got.length === 3 && got.every(it => it.name === "splash_potion" && contentsOf(it) === "infested"), JSON.stringify(got));
  assert.ok(!P.plainPotion({ ...potion("infested"), components: [...potion("infested").components, { type: "custom_model_data", data: {} }] }));
});

test("1.1.4: the server renames Infestation (stand-in id #1 + a custom name): learned, gunpowder goes in, splash delivered", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ renamed: { infested: "Potion of Infestation" }, items: [stack("glass_bottle", 3), stack("nether_wart", 1), stack("stone", 1), stack("gunpowder", 1), stack("blaze_powder", 1)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, findStands: false });
  s.addOrder({ potion: "infested", form: "splash", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({}) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.ok(got.length === 3 && got.every(it => it.name === "splash_potion" && it.customName === "Potion of Infestation"), JSON.stringify(got));
  assert.ok(Object.keys(s.potionIds()).some(k => k.startsWith("sig:")));
});

test("1.2.0: plans from part-made potions: drinkable Fire Resistance -> splash, Strength -> Strength II splash", () => {
  const o = { potion: "fire_resistance", form: "splash" };
  assert.deepStrictEqual(R.stepsFrom(o, { item: "potion", potion: "fire_resistance" }).map(s => s.ingredient), ["gunpowder"]);
  assert.deepStrictEqual(R.stepsFrom(o, { item: "potion", potion: "awkward" }).map(s => s.ingredient), ["magma_cream", "gunpowder"]);
  assert.deepStrictEqual(R.stepsFrom(o, { item: "splash_potion", potion: "fire_resistance" }), []);
  assert.strictEqual(R.stepsFrom(o, { item: "lingering_potion", potion: "fire_resistance" }), null);
  assert.strictEqual(R.stepsFrom(o, { item: "potion", potion: "strength" }), null);
  const st = R.stepsFrom({ potion: "strength", variant: "strong", form: "splash" }, { item: "splash_potion", potion: "strength" });
  assert.deepStrictEqual(st.map(s => [s.ingredient, s.to.item, s.to.potion]), [["glowstone_dust", "splash_potion", "strong_strength"]]);
});

test("1.2.0: takes 3 drinkable Fire Resistance from storage and only adds gunpowder (no wart, no magma cream)", async () => {
  const out = new Vec3(-4, 64, 0), s1 = new Vec3(10, 64, 10);
  const fr = potion("fire_resistance");
  const bot = fakeBot({ items: [stack("gunpowder", 1), stack("blaze_powder", 1)], chests: { [out.toString()]: { items: [] }, [s1.toString()]: { items: [fr, fr, fr, potion("strength")] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, findStands: false });
  // The storage index (storage plugin tables) knows the chest's potions.
  s.db.exec("CREATE TABLE chests(id INTEGER, x INT, y INT, z INT, name TEXT, detected_name TEXT, role TEXT, enabled INT); CREATE TABLE chest_contents(chest_id INT, slot INT, item_name TEXT, count INT, item_json TEXT)");
  s.db.prepare("INSERT INTO chests VALUES(1,?,?,?,'s1',NULL,'storage',1)").run(s1.x, s1.y, s1.z);
  bot.chestMap.get(s1.toString()).slots.forEach((it, i) => { if (it) s.db.prepare("INSERT INTO chest_contents VALUES(1,?,?,1,?)").run(i, it.name, JSON.stringify({ components: it.components })); });
  s.addOrder({ potion: "fire_resistance", form: "splash", count: 3 });
  const storage = { ...fakeStorage(bot, [s1.toString()]), stock: () => 0 };
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => ({ storage }) });
  r.start();
  assert.ok(await runUntil(r, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  r.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.ok(got.length === 3 && got.every(it => it.name === "splash_potion" && contentsOf(it) === "fire_resistance"), JSON.stringify(got));
  assert.strictEqual(bot.stats.fills, 0);
  assert.strictEqual(bot.stats.brews, 1);
  assert.ok(bot.chestMap.get(s1.toString()).slots.some(it => it && contentsOf(it) === "strength"));   // the Strength stayed
});

test("1.3.0: the bot leaves mid-brew: the order pauses (not failed) and the next login finishes the potions in the stand", async () => {
  const out = new Vec3(-4, 64, 0);
  const bot = fakeBot({ items: [stack("glass_bottle", 3), stack("nether_wart", 1), stack("blaze_powder", 2), stack("glowstone_dust", 1)], chests: { [out.toString()]: { items: [] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, output: "chest", outputChest: out, findStands: false });
  s.addOrder({ potion: "strength", variant: "strong", count: 3 });
  let on = true;
  const r1 = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, online: () => on, shared: () => ({}) });
  r1.start();
  // Leave once the second step (blaze powder) is brewing.
  assert.ok(await runUntil(r1, () => bot.stats.brews >= 1 && bot.stands.get(new Vec3(3, 64, 0).toString()).slots[3]?.name === "blaze_powder", 30000));
  on = false;
  assert.ok(await runUntil(r1, () => s.orders()[0].status === "queued", 10000), JSON.stringify(s.orders()[0]));
  assert.ok(s.orders()[0].resumed);
  r1.stop();
  await new Promise(res => setTimeout(res, 1500));   // the blaze powder brew finishes while it's away
  on = true;
  const r2 = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, online: () => on, shared: () => ({}) });
  r2.start();
  assert.ok(await runUntil(r2, () => s.orders()[0].status === "done", 60000), JSON.stringify(s.orders()[0]) + JSON.stringify(r2.view()));
  r2.stop();
  const got = bot.chestMap.get(out.toString()).slots.filter(Boolean);
  assert.ok(got.length === 3 && got.every(it => contentsOf(it) === "strong_strength"), JSON.stringify(got));
  assert.strictEqual(bot.stats.fills, 3);    // no new water bottles: it finished the same three
  assert.strictEqual(bot.stats.brews, 3);
});

test("1.3.2: started before auto-login finished (bot not 'online' yet): waits, then checks the keep chest", async () => {
  const keepAt = new Vec3(-4, 64, 0);
  const bot = fakeBot({ chests: { [keepAt.toString()]: { items: [potion("healing", "splash_potion")] } } });
  const s = setup(bot, { stands: [{ x: 3, y: 64, z: 0 }], water: { x: 0, y: 64, z: 4 }, findStands: false });
  s.addRule({ potion: "healing", form: "splash", keep: 1, chest: keepAt });
  let on = false;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, napScale: 0.2, online: () => on, shared: () => ({}) });
  r.start();
  await new Promise(res => setTimeout(res, 1500));
  assert.ok(r.alive());
  assert.strictEqual(s.rules()[0].lastCheck, 0);
  on = true;
  assert.ok(await runUntil(r, () => s.rules()[0].lastCheck > 0, 10000), JSON.stringify(r.view()));
  assert.match(s.rules()[0].note, /1 in the chest of 1/);
  r.stop();
});

test("1.3.4: without the storage plugin: ingredients from the chest you picked, potions into the other one", async t => {
  const Database = require("better-sqlite3");
  const st = new Vec3(3, 64, 0), take = new Vec3(10, 64, 10), put = new Vec3(-4, 64, 0);
  const bot = fakeBot({ stands: [st], chests: { [take.toString()]: { items: [stack("glass_bottle", 16), stack("nether_wart", 16), stack("sugar", 16), stack("blaze_powder", 8)] }, [put.toString()]: { title: "Potions", items: [] } } });
  bot.registry = { ...require("prismarine-registry")("1.21.4") };
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const chests = require("../../../core/src/standalone/chests").create({ db, goals, bots: { list: () => [{ id: 1 }], get: () => ({ getBot: () => bot }) } });
  const before = globalThis.TorikBotShared; globalThis.TorikBotShared = { ...before, storage: chests.api };
  t.after(() => { globalThis.TorikBotShared = before; chests.stop(); });
  chests.add({ x: take.x, y: take.y, z: take.z, use: "take" }); chests.add({ x: put.x, y: put.y, z: put.z, use: "put" });
  const s = store.create(db);
  s.setConfig({ botId: 1, stands: [st], water: { x: 0, y: 64, z: 4 }, output: "storage" });
  s.addOrder({ potion: "swiftness", count: 3 });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), brewMs: 1200, shared: () => globalThis.TorikBotShared });
  r.start();
  const done = await runUntil(r, () => s.orders()[0].status === "done", 60000); r.stop();
  assert.ok(done, JSON.stringify(s.orders()[0]) + JSON.stringify(r.view()));
  const got = bot.chestMap.get(put.toString()).slots.filter(it => it?.name === "potion");
  assert.strictEqual(got.length, 3); assert.ok(got.every(it => contentsOf(it) === "swiftness"));
  assert.deepStrictEqual(chests.contents(1), [], "it took whole stacks and knows the chest is empty now");
});
