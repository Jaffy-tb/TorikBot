// Core rc.48: openChest opens brewing stands (the brewing plugin), with openBlock like a crafting table.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const open = require("../src/shared/open");
speed.useMode?.("exact");

test("canOpen knows brewing stands, chests and anvils", () => {
  for (const n of ["brewing_stand", "chest", "barrel", "anvil", "crafting_table"]) assert.ok(open.canOpen(n), n);
  assert.ok(!open.canOpen("furnace"));
});
test("a brewing stand opens with openBlock", async () => {
  const p = new Vec3(1, 64, 0);
  let used = null;
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) },
    blockAt: q => ({ name: q.equals(p) ? "brewing_stand" : "air", position: q, getProperties: () => ({}) }),
    lookAt: async () => {}, clearControlStates() {}, pathfinder: { setGoal() {} },
    openBlock: async () => { used = "openBlock"; return { type: "minecraft:brewing_stand" }; },
    openContainer: async () => { used = "openContainer"; return { type: "chest" }; } };
  const w = await open.openChest(bot, p, {});
  assert.strictEqual(used, "openBlock");
  assert.strictEqual(w.type, "minecraft:brewing_stand");
});
