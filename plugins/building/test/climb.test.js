// Going up right beside a wall over a door: a bit off the middle, a jump ends at the block over the door.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { createWorld } = require("./support/world"), { middle, hopOut } = require("../src/climb"), place = require("../src/place"), { facts } = require("../src/blocks"), { viewOf: view } = require("../src/world");
test("with its shoulder under a block it first goes to the middle, and then gets up", { timeout: 30000 }, async () => {
  const w = await createWorld({ ground: null, size: 4, build: ({ set }) => { for (let x = 3; x <= 5; x++) for (let z = -1; z <= 1; z++) set(x, 64, z, "cobblestone"); for (let z = -1; z <= 1; z++) set(5, 67, z, "cobblestone"); } });
  try {
    const bot = await w.join("climber", new Vec3(4.72, 65, 0.5)), ticks = async (n = 1) => { for (let i = 0; i < n; i++) await new Promise(done => bot.once("physicsTick", done)); };
    let top = 0; const see = () => { top = Math.max(top, bot.entity.position.y); }; bot.on("physicsTick", see);
    await ticks(10); bot.setControlState("jump", true); await ticks(24); assert.ok(top < 65.5, `the test itself: it got up to ${top}`);
    assert.ok(await middle(bot, 4.5, 0.5, { ticks }), bot.entity.position.toString()); top = 0; await ticks(24); assert.ok(top > 66, `only up to ${top}`); assert.ok(bot.entity.position.y >= 65);
    assert.equal(bot.getControlState("forward"), false); assert.equal(bot.getControlState("sneak"), false); bot.setControlState("jump", false);
  } finally { w.close(); }
});
test("dropped into a composter: a jump gets it out, and nobody plans to stand on one", { timeout: 30000 }, async () => {
  const w = await createWorld({ ground: null, size: 4, build: ({ set }) => { for (let x = 3; x <= 5; x++) for (let z = -1; z <= 1; z++) set(x, 64, z, "cobblestone"); set(4, 65, 0, "composter"); for (const [x, z] of [[5, 0], [4, 1], [4, -1]]) for (const y of [65, 66, 67]) set(x, y, z, "cobblestone"); } });
  try {
    const bot = await w.join("hopper", new Vec3(4.5, 65.2, 0.5)), ticks = async (n = 1) => { for (let i = 0; i < n; i++) await new Promise(done => bot.once("physicsTick", done)); }, at = view(bot, facts(bot.registry));
    await ticks(10); assert.ok(bot.entity.position.y < 65.5, "the test itself"); assert.equal(place.stand(at, 4, 66, 0), null);
    assert.ok(await hopOut(bot, at, { ticks, stand: place.stand })); const p = bot.entity.position; assert.ok(Math.floor(p.x) === 3 && p.y === 65, p.toString());
  } finally { w.close(); }
});
