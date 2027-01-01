// Walks in a base to where the server doesn't show it from here.
const test = require("node:test"), assert = require("node:assert"), { EventEmitter } = require("node:events"), { Vec3 } = require("vec3"), { stages } = require("../src/shared/hike");
const goals = { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
// A tunnel along x, open up to `end`. The bot sees `sight` blocks.
function tunnel({ sight = 112, end = 1000 } = {}) {
  const bot = new EventEmitter(), went = []; bot.entity = { position: new Vec3(0.5, 65, 0.5) }; bot.world = { getColumn: x => Math.abs(x * 16 + 8 - bot.entity.position.x) <= sight ? {} : null };
  const go = async g => { went.push(g.x); const reach = Math.min(end, Math.floor(bot.entity.position.x + sight - 8)); if (g.x > reach) { bot.emit("path_update", { status: "noPath", path: [{ x: reach + 0.5, y: 65, z: 0.5 }] }); throw new Error("no way there"); } bot.entity.position = new Vec3(g.x + 0.5, 65, 0.5); return "there"; };
  return { bot, go, went };
}
test("a place further off than it sees: to the closest spot first, then on", async () => { const t = tunnel(); assert.equal(await stages(t.bot, { x: 300, y: 65, z: 0 }, t.go, { goals }), "there"); assert.equal(Math.floor(t.bot.entity.position.x), 300); assert.ok(t.went.length <= 8); assert.equal(t.bot.listenerCount("path_update"), 0); });
test("a place it sees but can't get to: that is said at once", async () => { const t = tunnel({ end: 40 }); await assert.rejects(stages(t.bot, { x: 60, y: 65, z: 0 }, t.go, { goals }), /no way there/); assert.deepEqual(t.went, [60]); });
test("the way ends halfway: it doesn't try forever", async () => { const t = tunnel({ end: 60 }); await assert.rejects(stages(t.bot, { x: 300, y: 65, z: 0 }, t.go, { goals }), /no way there/); assert.ok(t.went.length <= 4, String(t.went)); assert.equal(t.bot.listenerCount("path_update"), 0); });
test("called off on the way: nothing goes on", async () => { const t = tunnel(); let n = 0; await assert.rejects(stages(t.bot, { x: 300, y: 65, z: 0 }, async () => { n++; throw Object.assign(new Error("stopped"), { cancelled: true }); }, { goals }), /stopped/); assert.equal(n, 1); });
