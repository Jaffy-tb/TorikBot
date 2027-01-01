// A bot of a crew dies far out on a trip for materials and /home puts it back on a small platform with
// nothing below. It may do anything there but walk off.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), plugin = require("../index");
const PAD = 8, HOME = new Vec3(3.5, 65, 3.5);
async function place(o = {}) {
  let t = null; const b = { asked: [] };
  plugin._handmade({ tools: () => null, raw: (reg, list) => list.map(x => ({ item: "cobblestone", count: x.count })), make: async (bot, item, n) => { throw new Error("nothing here"); }, bench: () => ({}), plan: () => ({ steps: [] }) });
  t = await setup({ rtp: { at: new Vec3(-70.5, 65, 60.5), world: "overworld" }, build: ({ set }) => { for (let x = -32; x < 48; x++) for (let z = -32; z < 48; z++) for (let y = 40; y <= 64; y++) if (y !== 64 || x < 0 || z < 0 || x >= PAD || z >= PAD) set(x, y, z, "air"); else set(x, y, z, "glass"); },
    others: { gathering: { canGather: () => true, cancelCollect(id, why) { b.stopped = why; b.end?.({ ok: false, got: 0, message: why }); }, collect: async (id, q) => { b.asked.push(q); if (b.long) return new Promise(done => { b.end = done; }); await t.wait(1000); return { ok: false, got: 0, message: "nothing here" }; } } } });
  b.t = t; const lead = b.lead = t.add(); await t.enter(lead.id, HOME, "the_end"); const mate = t.add(); await t.enter(mate.id, HOME.offset(1, 0, 1), "the_end"); for (const x of [lead, mate]) t.homes[x.name] = { at: HOME, world: "the_end" };
  const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = b.bid = r.out.result.id;
  assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end", ...o })).code, 200);
  const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error);
  await t.wait(2500); await t.call("post", "/building/bots/:id/stop", { id: mate.id });
  b.bot = t.live.get(lead.id); b.low = Infinity; b.bot.on("physicsTick", () => { if (b.bot.game.dimension.includes("end")) b.low = Math.min(b.low, b.bot.entity.position.y); });
  b.close = async () => { plugin._handmade(null); await t.close(); }; return b;
}
// It dies: everything is gone, it wakes up at the spawn, and Combat & safety sends it home and lets go of it right away.
async function die(b, left = 50) {
  const { t, bot, lead } = b, p = t.w.players.get(lead.name); bot.torikHold = "gear";
  p.slots.fill(null); p.c.write("update_health", { health: 0, food: 20, foodSaturation: 5 }); await t.wait(400); p.world = "gone"; t.w.warp(lead.name, new Vec3(60.5, 65, 60.5), "overworld"); await t.wait(1200);
  bot.chat("/home"); assert.ok(await t.until(() => bot.game.dimension.includes("end"), 5000), "didn't get home"); await t.wait(left); bot.torikHold = null;
}
for (const left of [50, 300, 1200]) test(`dying while it walks about: back home it stays on the platform (${left} ms)`, { timeout: 90000 }, async () => {
  const b = await place(); try {
    const { t, bot } = b, out = () => bot.game.dimension === "overworld" && bot.entity.position.distanceTo(new Vec3(-70.5, 65, 60.5)) > 6;
    assert.ok(await t.until(out, 40000), JSON.stringify((await t.view()).bots)); await die(b, left);
    const end = Date.now() + 15000; while (Date.now() < end) { assert.ok(b.low > 60, `it fell to ${b.low}`); await t.wait(200); }
    assert.ok(!t.logs.some(l => /fell past/.test(l)));
  } finally { await b.close(); }
});
test("dying while Gathering has it, or being taken home by something else: that trip is over, and a new one starts", { timeout: 90000 }, async () => {
  const b = await place(); try {
    const { t, bot } = b, fed = setInterval(() => { if (t.w.players.has(b.lead.name) && !bot.inventory.items().some(i => i.name === "bread")) t.w.give(b.lead.name, "bread", 32); }, 200); fed.unref(); b.long = true;
    for (const how of ["died", "brought back"]) {
      assert.ok(await t.until(() => b.asked.length, 40000), JSON.stringify((await t.view()).bots)); b.asked.length = 0; b.stopped = null;
      if (how === "died") await die(b, 50); else bot.chat("/home"); assert.ok(await t.until(() => b.stopped, 5000), "Gathering went on"); assert.match(b.stopped, new RegExp(how)); await t.wait(1500); assert.ok(b.low > 60);
    }
    assert.ok(await t.until(() => b.asked.length, 40000), "it didn't go out again"); clearInterval(fed);
  } finally { await b.close(); }
});
// one /home that didn't go through, and from then on the bot asked the others to let it in, trip after trip.
test("a /home that doesn't go through is tried again, and nobody else is asked", { timeout: 150000 }, async () => {
  const HOME = new Vec3(3.5, 65, 3.5); let n = 0, t = null; plugin._handmade({ tools: () => null, raw: (reg, list, have) => have?.get("cobblestone") >= 64 ? [] : list.slice(0, 1).map(x => ({ item: "cobblestone", count: 64 })), isRaw: i => i === "cobblestone", make: async (b, item, c) => t.w.give(b.username, item, c), plan: () => ({ steps: [], raw: new Map() }) });
  t = await setup({ others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { n++; await t.wait(300); return { ok: true, got: t.w.give(t.live.get(id).username, "cobblestone", q.count) }; } } } });
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; for (const [i, c] of [["bread", 32], ["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1]]) t.w.give(x.name, i, c); }
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id; t.deaf[lead.name] = 2;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    assert.equal((await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true })).code, 200); await t.wait(500); await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    const bot = t.live.get(lead.id), mine = () => t.said.filter(s => s.startsWith(`${lead.name} `)).map(s => s.slice(lead.name.length + 1)), state = async () => JSON.stringify([n, bot.game.dimension, mine(), t.logs.slice(-8), (await t.view()).bots.map(x => x.work)]);
    assert.ok(await t.until(() => n > 0, 40000), await state()); assert.ok(await t.until(() => mine().filter(s => s === "/home").length >= 3 && bot.game.dimension === "the_end", 90000), await state());
    assert.ok(!mine().some(s => s.startsWith("/tpa")), await state()); assert.ok(t.logs.some(l => /\/home didn't bring it back, the server said: Teleport cancelled, you moved at # #, trying again/.test(l)), await state());
  } finally { plugin._handmade(null); await t.close(); }
});
// a bot was out for its gear and for food with 426 blocks in its bag, and the whole crew waited for those.
test("with stacks the build waits for it goes home and lays them before it sees to its gear", { timeout: 120000 }, async () => {
  const HOME = new Vec3(3.5, 65, 3.5), asked = []; let t = null;
  t = await setup({ others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); asked.push(q.item); await t.wait(300); return { ok: true, got: t.w.give(b.username, q.item, q.count) }; } } } });
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: true, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    assert.equal((await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true })).code, 200); await t.wait(500); for (const x of [mate, lead]) await t.call("post", "/building/bots/:id/stop", { id: x.id });
    t.w.warp(lead.name, new Vec3(60.5, 65, 60.5), "overworld"); await t.wait(1000); for (const [i, c] of [["cobbled_deepslate", 320], ["cobbled_deepslate_slab", 128], ["glass", 64], ["bread", 32], ["iron_pickaxe", 1], ["iron_sword", 1]]) t.w.give(lead.name, i, c); await t.wait(500); asked.length = 0;
    assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [lead.id], agreed: true })).code, 200);
    const placed = async () => (await t.view()).bots.find(x => x.id === lead.id).work?.placed || 0, ok = await t.until(async () => asked.length > 0 || await placed() >= 60, 90000), work = JSON.stringify([asked, (await t.view()).bots.map(x => x.work), t.said.slice(-6)]);
    assert.ok(ok, work); assert.deepEqual(asked, [], "it went out with them: " + work);
  } finally { await t.close(); }
});
// After a restart the builder is there before its bot is in the world.
test("started before the bot has joined: it stops at the edge just the same", { timeout: 60000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), { Blueprint } = require("../src/blueprint");
  const w = await createWorld({ ground: null, size: 3, build: ({ set }) => { for (let x = 4; x < 12; x++) for (let z = 4; z < 12; z++) set(x, 64, z, "glass"); } });
  try {
    const bp = new Blueprint(12, 6, 12); bp.fill(0, 5, 0, 11, 5, 11, "stone_bricks"); let run; const bot = await w.join("early", new Vec3(8.5, 65, 8.5), b => { run = runBuild(w, { bp, origin: { x: 2, y: 64, z: 2 }, bots: [b], ms: 14000, stockOf: () => 0 }); run.catch(() => {}); });
    let low = Infinity; bot.on("physicsTick", () => { low = Math.min(low, bot.entity.position.y); }); await new Promise(r => setTimeout(r, 1500));
    for (const yaw of [0, Math.PI / 2, Math.PI]) { bot.torikHold = "test"; await bot.look(yaw, 0, true); bot.setControlState("forward", true); bot.setControlState("sprint", true); bot.setControlState("jump", yaw > 2); await new Promise(r => setTimeout(r, 3000)); assert.ok(low > 60, `it fell to ${low}`); bot.clearControlStates(); }
    await run;
  } finally { w.close(); }
});
// The page asks what a bot is up to and what gear it lacks, also while the bot is still logging in.
test("the page can look at a bot that hasn't logged in yet", () => {
  const { createProject } = require("../src/project"), { createRunner } = require("../src/runner"), { Blueprint } = require("../src/blueprint"), registry = require("prismarine-registry")("26.1");
  const bp = new Blueprint(3, 3, 3); bp.fill(0, 0, 0, 2, 0, 2, "stone_bricks"); const project = createProject({ id: 1, name: "Test", bp, origin: { x: 4, y: 64, z: 4 }, clear: true, temps: [], registry });
  const bot = Object.assign(new (require("node:events"))(), { username: "early", registry }), log = [];
  const team = { carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, size: () => 1 };
  const r = createRunner({ bot, id: 1, name: "early", project, settings: () => ({ ...require("../src/store").DEFAULTS, alone: true, gear: true }), team, supplies: require("../src/supplies").createSupplies({ registry }), handmade: require("../src/handmade"), goals: {}, online: () => false, notify: () => {}, log: (l, t) => log.push(t) });
  assert.ok(!r.view().gear, "not known yet"); r.start(); assert.equal(r.view().detail, "for the bot to connect"); r.stop(); assert.deepEqual(log, []);
});
// Whatever else moves the bot there (an old goal, another plugin): the runner doesn't let it over the edge.
for (const [x, z] of [[-100, 3], [60, 70], [3, 110]]) test(`walking off towards ${x} ${z}: it stops at the edge`, { timeout: 90000 }, async () => {
  const b = await place(); try {
    const { t, bot } = b; bot.torikHold = "gear"; bot.chat("/home"); assert.ok(await t.until(() => bot.game.dimension.includes("end"), 5000)); await t.wait(1500); b.low = Infinity;
    const { goals } = require("mineflayer-pathfinder"), end = Date.now() + 20000; let n = 0;
    while (Date.now() < end) { if (n++ % 3 === 0) bot.pathfinder.setGoal(new goals.GoalNearXZ(x, z, 4)); else { bot.pathfinder.setGoal(null); await bot.look(Math.atan2(bot.entity.position.x - x, bot.entity.position.z - z), 0, true); bot.setControlState("forward", true); bot.setControlState("sprint", true); bot.setControlState("jump", n % 3 === 2); } await t.wait(2500); assert.ok(b.low > 60, `it fell to ${b.low}`); bot.clearControlStates(); bot.pathfinder.setGoal(null); if (n % 3 === 0) { bot.chat("/home"); await t.wait(700); } }
  } finally { await b.close(); }
});

// killed while it cleared room for its table, a bot stood there until its work was stopped by hand.
test("a dig that never ends, as the bot died or was taken elsewhere, is over all the same", { timeout: 30000 }, async () => {
  const { digBlock } = require("../src/dig"), E = require("node:events"), make = dig => Object.assign(new E(), { entity: {}, digTime: () => 50, stopped: 0, stopDigging() { this.stopped++; }, dig });
  const dead = make(() => new Promise(() => {})), t0 = Date.now(); setTimeout(() => dead.emit("death"), 100); await assert.rejects(digBlock(dead, {}, true), /died/); assert.ok(Date.now() - t0 < 2000); assert.equal(dead.listenerCount("death"), 0); assert.equal(dead.stopped, 1);
  const gone = make(() => new Promise(() => {})); setTimeout(() => { gone.entity = {}; }, 100); await assert.rejects(digBlock(gone, {}, true), /somewhere else/); assert.equal(await digBlock(make(async () => 7), {}, true), 7);
});
// one bad moment, and a bot waited at the build with a full bag for somebody to let it back in.
test("that a bot's way back doesn't work is forgotten after a few minutes, and with a new connection", () => {
  const { createProject } = require("../src/project"), { createRunner } = require("../src/runner"), { Blueprint } = require("../src/blueprint"), { EventEmitter } = require("node:events"), registry = require("prismarine-registry")("26.1");
  const bp = new Blueprint(3, 3, 3); bp.fill(0, 0, 0, 2, 0, 2, "stone_bricks"); const project = createProject({ id: 1, name: "Test", bp, origin: { x: 4, y: 64, z: 4 }, clear: true, temps: [], registry });
  const team = { sites: new Map(), carrying: new Map(), paths: new Map(), size: () => 2, ways: new Map([[1, false]]) }, bot = Object.assign(new EventEmitter(), { registry, entity: { position: new Vec3(4, 65, 4) }, entities: {}, inventory: { items: () => [], slots: [], emptySlotCount: () => 30 }, game: { dimension: "overworld" }, health: 20, food: 20 });
  const r = createRunner({ bot, id: 1, name: "a", project, team, settings: () => ({ bringBots: true, homeCommand: "/home", hikeMax: 0, walkMax: 40 }), supplies: { stock: () => 0 }, online: () => true, goals: {}, home: { own: () => true, has: () => true, homeless: () => false }, storageClose: () => false });
  assert.equal(r.mayLeave(), true, "remembered from the connection before"); team.ways.set(1, false); team.refused.set(1, Date.now()); assert.equal(r.mayLeave(), false);
  team.refused.set(1, Date.now() - 6 * 60000); assert.equal(r.mayLeave(), true, "still remembered after six minutes");
});
