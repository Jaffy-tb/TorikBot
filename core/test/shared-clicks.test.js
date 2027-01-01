// core/src/shared/clicks.js: a cursor the server clears late must not crash clearCursor
// (the owner, crafting diamond blocks: "Cannot read properties of null (reading 'name')").
const test = require("node:test");
const assert = require("node:assert");
const speed = require("../src/bot/speed");
const clicks = require("../src/shared/clicks");

test("clearCursor: the cursor empties during the retry wait", async () => {
  speed.useMode?.("exact");
  const w = { inventoryStart: 10, inventoryEnd: 46, slots: Array(46).fill(null), selectedItem: { name: "diamond", count: 5 } };
  // The inventory is full (like a crafting bot loaded with diamonds); one stack has room...
  for (let s = 10; s < 46; s++) w.slots[s] = { name: "diamond", count: 64, stackSize: 64 };
  w.slots[45] = { name: "diamond", count: 60, stackSize: 64 };
  let clicksSent = 0;
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: {} }, supportFeature: () => false,
    async clickWindow() { clicksSent++; } };   // ...the server ignores the click
  const c = clicks.create(bot, w, { delayMs: 30 });
  // ...and its late update clears the cursor while clearCursor waits to retry (the second
  // 30 ms pause: the first is the click's own).
  const orig = speed.wait; let pauses = 0;
  speed.wait = async (b, kind, ms) => { if (ms === 30 && ++pauses === 2) w.selectedItem = null; return orig.call(speed, b, kind, ms); };
  try { await c.clearCursor(); } finally { speed.wait = orig; }
  assert.strictEqual(w.selectedItem, null);
  assert.ok(clicksSent >= 1);
});

test("clearCursor: a phantom cursor item (server's window shows none) doesn't stop the order", async () => {
  speed.useMode?.("exact");
  const w = { inventoryStart: 10, inventoryEnd: 46, slots: Array(46).fill(null), selectedItem: { name: "paper", count: 1 } };
  w.slots[12] = { name: "paper", count: 4, stackSize: 64 };
  const logs = [];
  // Clicks change nothing locally (the server has no cursor item), and a sync re-reads the window.
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: {} }, supportFeature: () => true,
    async clickWindow() {}, async _syncWindow() {} };
  const c = clicks.create(bot, w, { delayMs: 1, log: (l, m) => logs.push(m) });
  await c.clearCursor();
  assert.strictEqual(w.selectedItem, null);
  assert.ok(logs.some(m => /server's window shows no cursor item/.test(m)));
});

test("clearCursor: a real stuck cursor still throws CURSOR_STUCK", async () => {
  speed.useMode?.("exact");
  const w = { inventoryStart: 10, inventoryEnd: 46, slots: Array(46).fill(null), selectedItem: { name: "paper", count: 1 } };
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: {} }, supportFeature: () => true,
    async clickWindow() {}, async _syncWindow() { w.selectedItem = { name: "paper", count: 1 }; } };   // the server says it's on the cursor
  const c = clicks.create(bot, w, { delayMs: 1 });
  await assert.rejects(c.clearCursor(), e => e.code === "CURSOR_STUCK");
});

test("plain: reskinned items (extra item components) aren't plain; damage is fine", () => {
  assert.equal(clicks.plain({ name: "paper", count: 5, components: [] }), true);
  assert.equal(clicks.plain({ name: "paper", count: 5, components: [{ type: "item_model", data: "server:coin" }] }), false);
  assert.equal(clicks.plain({ name: "paper", count: 5, components: [{ type: "custom_data", data: {} }] }), false);
  assert.equal(clicks.plain({ name: "iron_pickaxe", count: 1, components: [{ type: "damage", data: 3 }] }), true);
});

// The owner (core rc.54): "ran out of Red Matter after 0 Red Matter Sword". Red and dark matter are
// both paper (Oraxen items); taking 2 of a stack of 4 red matter right-clicked them onto the
// dark matter stack, which swaps different items. takeExact now only merges the same item.
test("takeExact: red matter never lands on dark matter (both paper)", async () => {
  speed.useMode?.("exact");
  const ox = (id, count) => ({ name: "paper", count, stackSize: 64, components: [{ type: "item_model", data: `oraxen:${id}` }, { type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": id } } }] });
  const same = (a, b) => a && b && a.name === b.name && JSON.stringify(a.components) === JSON.stringify(b.components);
  const w = { inventoryStart: 27, inventoryEnd: 63, slots: Array(63).fill(null), selectedItem: null };
  w.slots[0] = ox("red_matter", 4);
  w.slots[30] = ox("dark_matter", 1);
  const inv = () => Array.from({ length: 36 }, (_, i) => 27 + i);
  // A small server: left/right click pick up, place, merge or swap; shift moves to the inventory.
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: { paper: { stackSize: 64 } } }, supportFeature: () => false,
    async clickWindow(slot, button, mode) {
      const it = w.slots[slot], cur = w.selectedItem;
      if (mode === 1) { if (!it) return; const t = inv().find(s => same(w.slots[s], it)) ?? inv().find(s => !w.slots[s]); if (t == null) return; if (w.slots[t]) w.slots[t].count += it.count; else w.slots[t] = { ...it }; w.slots[slot] = null; return; }
      if (mode !== 0) throw new Error("unexpected mode " + mode);
      if (!cur) { if (!it) return; const n = button === 1 ? Math.ceil(it.count / 2) : it.count; w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; return; }
      if (!it) { const n = button === 1 ? 1 : cur.count; w.slots[slot] = { ...cur, count: n }; cur.count -= n; if (!cur.count) w.selectedItem = null; return; }
      if (same(it, cur)) { const n = button === 1 ? 1 : cur.count; it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; return; }
      w.slots[slot] = cur; w.selectedItem = it;   // different items swap
    } };
  const c = clicks.create(bot, w, { delayMs: 0 });
  const got = await c.takeExact(0, 2);
  assert.strictEqual(got, 2);
  const red = inv().filter(s => w.slots[s]?.components[0].data === "oraxen:red_matter").reduce((n, s) => n + w.slots[s].count, 0);
  assert.strictEqual(red, 2);
  assert.deepStrictEqual([w.slots[30].components[0].data, w.slots[30].count], ["oraxen:dark_matter", 1]);
  assert.deepStrictEqual([w.slots[0].components[0].data, w.slots[0].count], ["oraxen:red_matter", 2]);
  assert.strictEqual(w.selectedItem, null);
});

// A red matter sword at the table: 2 red matter in one stack, 1 dark matter, both Oraxen paper.
test("craftStep: red matter sword from Oraxen paper (network NBT)", async () => {
  speed.useMode?.("exact");
  const CI = require("../src/shared/custom-items");
  const ox = (id, count) => ({ name: "paper", count, stackSize: 64, components: [{ type: "item_model", data: `oraxen:${id}` },
    { type: "custom_data", data: { type: "compound", name: "", value: { PublicBukkitValues: { type: "compound", value: { "oraxen:id": { type: "string", value: id } } } } } }] });
  const same = (a, b) => a && b && a.name === b.name && JSON.stringify(a.components) === JSON.stringify(b.components);
  const w = { inventoryStart: 10, inventoryEnd: 46, slots: Array(46).fill(null), selectedItem: null };
  w.slots[20] = ox("red_matter", 2); w.slots[21] = ox("dark_matter", 1);
  const inv = () => Array.from({ length: 36 }, (_, i) => 10 + i);
  const result = () => { const g = [1, 4, 7].map(s => w.slots[s] && CI.keyOf(w.slots[s])); w.slots[0] = g.join() === "projecte:red_matter,projecte:red_matter,projecte:dark_matter" ? { name: "netherite_sword", count: 1, stackSize: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "red_matter_sword" } } }] } : null; };
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: { paper: { stackSize: 64 } } }, supportFeature: () => false,
    async clickWindow(slot, button, mode) {
      const it = w.slots[slot], cur = w.selectedItem;
      if (mode === 2) { const h = 37 + button, a = w.slots[slot]; w.slots[slot] = w.slots[h]; w.slots[h] = a; return result(); }
      if (mode === 1) {
        if (!it) return;
        if (slot === 0) { for (const s of [1, 4, 7]) { w.slots[s].count--; if (!w.slots[s].count) w.slots[s] = null; } }
        const t = inv().find(s => same(w.slots[s], it)) ?? inv().find(s => !w.slots[s]);
        if (w.slots[t]) w.slots[t].count += it.count; else w.slots[t] = { ...it }; if (slot !== 0) w.slots[slot] = null; else w.slots[0] = null;
        return result();
      }
      if (!cur) { if (!it) return; const n = button === 1 ? Math.ceil(it.count / 2) : it.count; w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; return result(); }
      if (!it) { const n = button === 1 ? 1 : cur.count; w.slots[slot] = { ...cur, count: n }; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
      if (same(it, cur)) { const n = button === 1 ? 1 : cur.count; it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
      w.slots[slot] = cur; w.selectedItem = it; result();
    } };
  const step = CI.tableRecipes().find(r => r.result === "projecte:red_matter_sword");
  const n = await clicks.craftStep(bot, w, { ...step, times: 1 }, 1, { delayMs: 0 });
  assert.strictEqual(n, 1);
  assert.ok(inv().some(s => w.slots[s] && CI.keyOf(w.slots[s]) === "projecte:red_matter_sword"));
  // Unrecognised paper: the error says what the bot holds and how it reads it.
  w.slots[20] = { name: "paper", count: 2, components: [{ type: "item_name", data: "Weird" }] }; w.slots[21] = ox("dark_matter", 1);
  for (const s of inv()) if (w.slots[s]?.name === "netherite_sword") w.slots[s] = null;
  await assert.rejects(clicks.craftStep(bot, w, { ...step, times: 1 }, 1, { delayMs: 0 }), /holds 2 paper = not recognised "weird", 1 paper = projecte:dark_matter/);
});

// The owner (core rc.56): the sword was crafted but the bot couldn't name it, so it crafted again and
// "ran out of Red Matter after 0". A result the bot can't name still counts; short Oraxen ids work.
test("craftStep: an unnamed custom result still counts; rm_sword ids are known", async () => {
  speed.useMode?.("exact");
  const CI = require("../src/shared/custom-items");
  const id = v => ({ name: "netherite_sword", count: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": v } } }] });
  assert.strictEqual(CI.keyOf(id("rm_sword")), "projecte:red_matter_sword");
  assert.strictEqual(CI.keyOf(id("dm_pickaxe")), "projecte:dark_matter_pickaxe");
  assert.strictEqual(CI.keyOf({ name: "netherite_sword", count: 1, components: [{ type: "item_model", data: "example:rm_sword" }] }), "projecte:red_matter_sword");
  const ox = (v, count) => ({ name: "paper", count, stackSize: 64, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": v } } }] });
  const w = { inventoryStart: 10, inventoryEnd: 46, slots: Array(46).fill(null), selectedItem: null };
  w.slots[20] = ox("red_matter", 2); w.slots[21] = ox("dark_matter", 1);
  const inv = () => Array.from({ length: 36 }, (_, i) => 10 + i);
  const result = () => { const g = [1, 4, 7].map(s => w.slots[s] && CI.keyOf(w.slots[s])); w.slots[0] = g.join() === "projecte:red_matter,projecte:red_matter,projecte:dark_matter" ? { name: "netherite_sword", count: 1, stackSize: 1, components: [{ type: "unbreakable", data: {} }] } : null; };
  const bot = { currentWindow: w, quickBarSlot: 0, registry: { itemsByName: { paper: { stackSize: 64 } } }, supportFeature: () => false,
    async clickWindow(slot, button, mode) {
      const it = w.slots[slot];
      if (mode === 2) { const h = 37 + button, a = w.slots[slot]; w.slots[slot] = w.slots[h]; w.slots[h] = a; return result(); }
      if (mode === 1) { if (!it) return; if (slot === 0) for (const s of [1, 4, 7]) { w.slots[s].count--; if (!w.slots[s].count) w.slots[s] = null; } w.slots[inv().find(s => !w.slots[s])] = { ...it }; w.slots[slot] = null; return result(); }
      const cur = w.selectedItem;
      if (!cur) { if (!it) return; const n = button === 1 ? Math.ceil(it.count / 2) : it.count; w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; return result(); }
      if (!it) { const n = button === 1 ? 1 : cur.count; w.slots[slot] = { ...cur, count: n }; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
      if (it.name === cur.name && JSON.stringify(it.components) === JSON.stringify(cur.components)) { const n = button === 1 ? 1 : cur.count; it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
      w.slots[slot] = cur; w.selectedItem = it; result();
    } };
  const step = CI.tableRecipes().find(r => r.result === "projecte:red_matter_sword");
  assert.strictEqual(await clicks.craftStep(bot, w, { ...step, times: 1 }, 1, { delayMs: 0 }), 1);
  assert.ok(inv().some(s => w.slots[s]?.name === "netherite_sword"));
});

// the owner's red matter sword NBT (2026-12-15): oraxen:id "rm_sword", item_model "oraxen:rm_sword",
// a gradient item_name nested deep in network NBT. Both the id and the name alone find it.
test("custom items: the owner's red matter sword by id, and by its deep NBT name alone", () => {
  const CI = require("../src/shared/custom-items");
  const L = w => [...w].map(c => ({ color: { type: "string", value: "#FF9A9A" }, text: { type: "string", value: c } }));
  const name = { type: "item_name", data: { type: "compound", name: "", value: { extra: { type: "list", value: { type: "compound", value: [{ extra: { type: "list", value: { type: "compound", value: L("Red Matter Sword") } }, text: { type: "string", value: "" } }] } }, text: { type: "string", value: "" } } } };
  const sword = { name: "netherite_sword", count: 1, components: [name, { type: "item_model", data: "oraxen:rm_sword" }, { type: "unbreakable", data: {} },
    { type: "custom_data", data: { type: "compound", name: "", value: { PublicBukkitValues: { type: "compound", value: { "oraxen:id": { type: "string", value: "rm_sword" } } } } } }] };
  assert.strictEqual(CI.keyOf(sword), "projecte:red_matter_sword");
  assert.strictEqual(CI.keyOf({ name: "netherite_sword", count: 1, components: [name] }), "projecte:red_matter_sword");
});

// Trading 1.4.0 (the owner 2026-12-17: "craft them itself"): sticks in the player's own 2x2 grid.
test("craftStep in the bot's own inventory: planks -> sticks, armor slots untouched", async () => {
  speed.useMode?.("exact");
  const w = { inventoryStart: 9, inventoryEnd: 45, slots: Array(46).fill(null), selectedItem: null };
  w.slots[6] = { name: "iron_chestplate", count: 1, stackSize: 1 };          // armor
  w.slots[20] = { name: "oak_planks", count: 64, stackSize: 64 };
  w.slots[21] = { name: "spruce_planks", count: 10, stackSize: 64 };
  const inv = () => Array.from({ length: 36 }, (_, i) => 9 + i);
  const isPlank = it => it && /_planks$/.test(it.name);
  const result = () => { w.slots[0] = isPlank(w.slots[1]) && isPlank(w.slots[3]) && !w.slots[2] && !w.slots[4] ? { name: "stick", count: 4, stackSize: 64 } : null; };
  const put = (it, avoid) => { const t = inv().find(s => s !== avoid && w.slots[s] && w.slots[s].name === it.name && w.slots[s].count < 64) ?? inv().find(s => s !== avoid && !w.slots[s]); if (t == null) return false; if (w.slots[t]) w.slots[t].count += it.count; else w.slots[t] = { ...it }; return true; };
  const bot = { quickBarSlot: 0, registry: { itemsByName: { stick: { stackSize: 64, displayName: "Stick" }, oak_planks: { stackSize: 64 } } }, supportFeature: () => false, currentWindow: null,
    async clickWindow(slot, button, mode) {
      if (slot >= 5 && slot <= 8) throw new Error("touched an armor slot");
      const it = w.slots[slot], cur = w.selectedItem;
      if (mode === 1) {
        if (!it) return;
        if (slot === 0) { // craft as many as the grid allows
          while (w.slots[0]) { put(w.slots[0]); for (const g of [1, 3]) { w.slots[g].count--; if (!w.slots[g].count) w.slots[g] = null; } result(); }
          return;
        }
        if (put(it, slot)) w.slots[slot] = null; result(); return;
      }
      if (mode === 2) { const hb = 36 + button; const a = w.slots[slot]; w.slots[slot] = w.slots[hb]; w.slots[hb] = a; result(); return; }
      if (mode !== 0) throw new Error("unexpected mode " + mode);
      if (!cur) { if (!it) return; const n = button === 1 ? Math.ceil(it.count / 2) : it.count; w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; result(); return; }
      if (!it) { const n = button === 1 ? 1 : cur.count; w.slots[slot] = { ...cur, count: n }; cur.count -= n; if (!cur.count) w.selectedItem = null; result(); return; }
      if (it.name === cur.name) { const n = button === 1 ? 1 : cur.count; it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; result(); return; }
      w.slots[slot] = cur; w.selectedItem = it; result();
    } };
  bot.inventory = w;
  const PL = ["oak_planks", "spruce_planks"];
  const made = await clicks.craftStep(bot, w, { cells: [{ slot: 1, names: PL }, { slot: 3, names: PL }], count: 4, result: "stick" }, 30, { gridSlots: [1, 2, 3, 4], delayMs: 0 });
  const sticks = inv().reduce((n, s) => n + (w.slots[s]?.name === "stick" ? w.slots[s].count : 0), 0);
  assert.ok(made >= 30 && sticks >= 120, `made ${made}, sticks ${sticks}`);
  assert.equal(w.slots[6].name, "iron_chestplate");
  assert.ok(![1, 2, 3, 4].some(s => w.slots[s]), "grid emptied afterwards");
});

// Builders, 2026-12-31: "ran out of Paper after 0 Book", ten times in ten minutes, with enough paper in the bag. A server's own item
// that is paper too was counted as paper for the book.
test("craftStep: a book gets made with a server's own paper item in the bag too", async () => {
  speed.useMode?.("exact");
  for (const own of [0, 1, 13]) {
    const w = { inventoryStart: 9, inventoryEnd: 45, slots: Array(46).fill(null), selectedItem: null }, inv = () => Array.from({ length: 36 }, (_, i) => 9 + i);
    w.slots[20] = { name: "paper", count: 3, stackSize: 64 }; w.slots[21] = { name: "leather", count: 1, stackSize: 64 }; if (own) w.slots[36] = { name: "paper", count: own, stackSize: 64, components: [{ type: "item_model", data: "server:menu" }] };
    const same = (a, b) => a && b && a.name === b.name && JSON.stringify(a.components) === JSON.stringify(b.components);
    const result = () => { const g = [1, 2, 3, 4].map(s => w.slots[s]); w.slots[0] = g.filter(x => x?.name === "paper" && !x.components).length === 3 && g.some(x => x?.name === "leather") ? { name: "book", count: 1, stackSize: 64 } : null; };
    const put = it => { const t = inv().find(s => same(w.slots[s], it)) ?? inv().find(s => !w.slots[s]); if (w.slots[t]) w.slots[t].count += it.count; else w.slots[t] = { ...it }; };
    const bot = { quickBarSlot: 0, registry: { itemsByName: { paper: { stackSize: 64, displayName: "Paper" }, book: { stackSize: 64 }, leather: { stackSize: 64 } } }, supportFeature: () => false, currentWindow: null,
      async clickWindow(slot, button, mode) {
        const it = w.slots[slot], cur = w.selectedItem;
        if (mode === 1) { if (!it) return; if (slot === 0) for (const s of [1, 2, 3, 4]) if (w.slots[s] && !--w.slots[s].count) w.slots[s] = null; w.slots[slot] = null; put(it); return result(); }
        if (mode === 2) { const h = 36 + button, a = w.slots[slot]; w.slots[slot] = w.slots[h]; w.slots[h] = a; return result(); }
        if (!cur) { if (!it) return; const n = button === 1 ? Math.ceil(it.count / 2) : it.count; w.selectedItem = { ...it, count: n }; it.count -= n; if (!it.count) w.slots[slot] = null; return result(); }
        if (!it) { const n = button === 1 ? 1 : cur.count; w.slots[slot] = { ...cur, count: n }; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
        if (same(it, cur)) { const n = button === 1 ? 1 : cur.count; it.count += n; cur.count -= n; if (!cur.count) w.selectedItem = null; return result(); }
        w.slots[slot] = cur; w.selectedItem = it; result();
      } };
    bot.inventory = w; const cells = ["paper", "paper", "paper", "leather"].map((n, i) => ({ slot: i + 1, names: [n] }));
    assert.strictEqual(await clicks.craftStep(bot, w, { cells, count: 1, result: "book" }, 1, { gridSlots: [1, 2, 3, 4], delayMs: 0 }), 1, `${own} of its own`);
    assert.strictEqual(inv().reduce((n, s) => n + (w.slots[s]?.name === "paper" ? w.slots[s].count : 0), 0), own, "its own paper stays as it is");
  }
});
