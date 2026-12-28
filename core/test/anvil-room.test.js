"use strict";
// rc.97: the anvil never works with a full inventory, checks the result arrived, and steps off XP farm drop spots.
process.env.DB_PATH = process.env.DB_PATH || require("path").join(require("os").tmpdir(), `anvil-room-${process.pid}.db`);
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const { Vec3 } = require("vec3");
const anvil = require("../src/shared/anvil");

// A fake anvil window: slots 0-2 the anvil, 3..38 the inventory (27 + 9 hotbar).
function setup({ fill = 0, take = "normal", priceLevels = 3 } = {}) {
  const w = { id: 7, type: "minecraft:anvil", inventoryStart: 3, inventoryEnd: 39, slots: new Array(39).fill(null), selectedItem: null };
  const client = new EventEmitter();
  let level = 30, clicks = 0;
  const bot = { currentWindow: w, _client: client, experience: { level }, supportFeature: () => false, entity: { position: new Vec3(0, 64, 0) }, entities: {},
    async clickWindow(slot, button, mode) {
      clicks++;
      if (mode === 1 && slot >= w.inventoryStart) {
        const to = !w.slots[0] ? 0 : !w.slots[1] ? 1 : null;
        if (to == null) return;
        w.slots[to] = w.slots[slot]; w.slots[slot] = null;
        if (w.slots[0] && w.slots[1]) { w.slots[2] = { name: "netherite_pickaxe", count: 1, tag: "result" }; client.emit("craft_progress_bar", { windowId: 7, property: 0, value: priceLevels }); }
      } else if (mode === 1 && slot === 2 && w.slots[2]) {
        const res = w.slots[2];
        w.slots[0] = w.slots[1] = w.slots[2] = null; level -= priceLevels; bot.experience.level = level;
        if (take === "normal") { const free = w.slots.findIndex((x, i) => i >= w.inventoryStart && !x); if (free >= 0) w.slots[free] = res; }
        else if (take === "cursor") w.selectedItem = res;
        // take === "lost": the server dropped it
      } else if (mode === 1 && slot < 2 && w.slots[slot]) {
        const free = w.slots.findIndex((x, i) => i >= w.inventoryStart && !x); if (free >= 0) { w.slots[free] = w.slots[slot]; w.slots[slot] = null; }
      } else if (mode === 0 && w.selectedItem && !w.slots[slot]) { w.slots[slot] = w.selectedItem; w.selectedItem = null; }
    } };
  w.slots[10] = { name: "netherite_pickaxe", count: 1, tag: "piece" };
  w.slots[11] = { name: "enchanted_book", count: 1 };
  let k = 0;
  for (let s = w.inventoryStart; s < w.inventoryEnd && k < fill; s++) if (!w.slots[s]) { w.slots[s] = { name: "bone", count: 64 }; k++; }
  const opts = { expect: it => it.tag === "result", level: () => level, log: () => {} };
  return { w, bot, opts, clicks: () => clicks };
}

test("a full inventory: no anvil work at all, nothing moved (NO_ROOM) (rc.97)", async () => {
  const { w, bot, opts, clicks } = setup({ fill: 34 });   // 36 - 2 items - 34 bones = 0 free slots
  assert.strictEqual(anvil.freeIn(w), 0);
  await assert.rejects(anvil.combine(bot, w, 10, 11, opts), e => e.code === "NO_ROOM" && /0 free slots, needs 1/.test(e.message));
  assert.strictEqual(clicks(), 0);
  assert.strictEqual(w.slots[10].tag, "piece");
});

test("room enough: done, the result is in the inventory (rc.97)", async () => {
  const { w, bot, opts } = setup({ fill: 30 });
  const r = await anvil.combine(bot, w, 10, 11, opts);
  assert.strictEqual(r.status, "done");
  assert.strictEqual(r.missing, false);
  assert.ok(w.slots.some((x, i) => i >= w.inventoryStart && x?.tag === "result"));
});

test("the server leaves the result on the cursor: it goes into a free slot (rc.97)", async () => {
  const { w, bot, opts } = setup({ take: "cursor" });
  const r = await anvil.combine(bot, w, 10, 11, opts);
  assert.strictEqual(r.status, "done");
  assert.strictEqual(r.missing, false);
  assert.strictEqual(w.selectedItem, null);
});

test("the result never arrives: done with missing: true, so the caller looks on the ground (rc.97)", async () => {
  const { w, bot, opts } = setup({ take: "lost" });
  const warns = [];
  const r = await anvil.combine(bot, w, 10, 11, { ...opts, log: (lvl, m) => warns.push(m) });
  assert.strictEqual(r.status, "done");
  assert.strictEqual(r.missing, true);
  assert.ok(warns.some(m => /isn't in the inventory after taking it/.test(m)));
});

test("drop spots: read from the XP farm jobs; standing on one next to the anvil walks off first (rc.97)", async () => {
  const jobs = JSON.stringify({ 10: { type: "grinder", grinder: { spot: { x: 100.5, y: 64, z: 200.5 } } }, 12: { spot: { x: 5, y: 1, z: 5 } }, 3: { type: "grinder" } });
  const spots = anvil.dropSpots(() => jobs);
  assert.deepStrictEqual(spots.map(String), ["(100, 64, 200)", "(5, 1, 5)"]);
  const goals = require("mineflayer-pathfinder").goals;
  const walked = [];
  const bot = { entity: { position: new Vec3(100.5, 64, 200.5) } };
  const walk = async goal => { walked.push(goal); bot.entity.position = new Vec3(97.5, 64, 203.5); };
  const anvilAt = new Vec3(98, 64, 203);
  assert.strictEqual(await anvil.offDropSpots(bot, anvilAt, { goals, walk, spots }), true);
  assert.strictEqual(walked.length, 1);
  assert.strictEqual(walked[0].isEnd(new Vec3(100, 64, 200)), false, "the drop spot itself is no place to stand");
  assert.strictEqual(walked[0].isEnd(new Vec3(97, 64, 203)), true);
  assert.strictEqual(await anvil.offDropSpots(bot, anvilAt, { goals, walk, spots }), false, "already off it");
  bot.entity.position = new Vec3(100.5, 64, 200.5);
  assert.strictEqual(await anvil.offDropSpots(bot, new Vec3(500, 64, 500), { goals, walk, spots }), false, "an anvil far from the farm");
});

test("pickUpNearby walks only to the items it's asked for (rc.97)", async () => {
  const goals = require("mineflayer-pathfinder").goals;
  const item = (name, x, z) => ({ name: "item", position: new Vec3(x, 64, z), getDroppedItem: () => ({ name, count: 1 }) });
  const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: { 1: item("bone", 1, 1), 2: item("netherite_pickaxe", 2, 0), 3: item("netherite_pickaxe", 30, 0), 4: { name: "zombie", position: new Vec3(1, 64, 0) } } };
  const to = [];
  const n = await anvil.pickUpNearby(bot, { goals, walk: async g => to.push(`${g.x},${g.y},${g.z}`), match: it => it.name === "netherite_pickaxe" });
  assert.strictEqual(n, 1);
  assert.deepStrictEqual(to, ["2,64,0"]);
});
