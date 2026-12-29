// Crews: new accounts that join, get to the build, save their home there and build. Real bots, a small server.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew");
const SITE = new Vec3(-1.5, 65, 0.5);
async function base(t, more = {}) {
  const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
  assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, ...more })).code, 200); return bid;
}
const build = async (t, bid) => (await t.view()).builds.find(b => b.id === bid);

test("a crew in the End: accounts are made, they get in, save their home, fetch from storage and build; the server's limit stops it", { timeout: 260000 }, async () => {
  const chest = { x: 55, y: 65, z: -60 }, t = await setup({ limit: 2, chest, build: ({ set }) => set(55, 65, -60, "chest") });
  try {
    const keeper = t.add(), lead = t.add(); await t.enter(keeper.id, new Vec3(57.5, 65, -59.5)); await t.enter(lead.id, SITE, "the_end");
    const bid = await base(t); assert.equal((await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id })).code, 200); assert.equal((await build(t, bid)).dimension, "the_end");
    const no = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 4, homeHere: true }); assert.equal(no.code, 409); assert.match(no.out.error, /what the build will use/);
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 4, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    assert.ok(await t.until(async () => (await build(t, bid)).done, 230000), JSON.stringify((await t.view()).bots.map(b => b.work)));
    const b = await build(t, bid); assert.equal(b.crew.limit, "Too many accounts registered from this IP address."); assert.match(b.crew.note, /^2 of 4 bots got in\. .*Too many accounts/); assert.equal(t.list.length, 5, "it went on making accounts");
    assert.deepEqual(Object.keys(t.homes).sort(), ["bot2", "bot3", "bot4"]); assert.ok(Object.values(t.homes).every(h => h.world === "the_end" && h.at.distanceTo(SITE) < 6), JSON.stringify(t.homes));
    assert.ok(t.said.some(m => /^bot[234] \/tpa bot1$/.test(m)), "nobody went to storage"); assert.ok(t.said.some(m => /^bot[234] \/home$/.test(m)), "nobody came back with /home");
    assert.ok(t.said.filter(m => /\/tpaccept/.test(m)).every(m => /tpaccept bot\d$/.test(m)), "an accept without a name"); assert.ok(!t.said.some(m => /-?\d+\.?\d* \d+\.?\d* -?\d+/.test(m)), "coordinates in the chat"); assert.ok(!t.said.includes("bot1 /sethome"));
  } finally { await t.close(); }
});

test("a server without /home, /tpa and the like: the bots walk to the build, to the chests and back", { timeout: 200000 }, async () => {
  const chest = { x: 55, y: 65, z: 55 }, t = await setup({ no: ["/home", "/sethome", "/tpa", "/tpaccept", "/rtp", "/spawn", "/warp"], chest, build: ({ set }) => { set(55, 65, 55, "chest"); for (let z = 5; z < 50; z++) for (let y = 65; y < 69; y++) set(30, y, z, "stone_bricks"); } });
  try {
    const lead = t.add(); await t.enter(lead.id, SITE); const bid = await base(t, { hikeMax: 500 }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 1, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    assert.ok(await t.until(async () => (await build(t, bid)).done, 180000), JSON.stringify((await t.view()).bots.map(b => b.work)));
    assert.match((await build(t, bid)).crew.note, /all 1 bots are in/); assert.ok((await t.view()).bots.every(b => b.home === "none")); assert.ok(t.said.filter(m => /\/tpa /.test(m)).length <= 4, "it kept trying a command the server doesn't have");
  } finally { await t.close(); }
});

test("a crew on its own never goes near storage or other bots: it crafts from what it mined", { timeout: 380000 }, async () => {
  const plugin = require("../index"), chest = { x: 55, y: 65, z: -60 }, mined = [], crafted = []; let t = null;
  // Stand-ins for crafting by hand and for Gathering: what matters here is who goes where, and when.
  plugin._handmade({ tools: b => b.inventory.items().some(i => /_pickaxe$/.test(i.name)) ? null : { item: "stone_pickaxe", raw: b.inventory.items().some(i => i.name === "oak_log") ? [] : [{ item: "oak_log", count: 2 }] }, raw: (reg, list, have = {}) => [{ item: "cobbled_deepslate", count: list.reduce((n, x) => n + x.count, 0) - (have.get?.("cobbled_deepslate") || 0) }].filter(x => x.count > 0), make: async (b, item, count, { check }) => { check(); assert.equal(b.game.dimension, "overworld", "crafted at the build"); crafted.push(item); if (!["cobbled_deepslate", "oak_log"].includes(item)) t.w.take(b.username, "cobbled_deepslate", count); return t.w.give(b.username, item, count); } });
  t = await setup({ chest, build: ({ set }) => set(55, 65, -60, "chest"), others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); mined.push({ ...q, world: b.game.dimension }); await t.wait(200); return { ok: true, got: t.w.give(b.username, q.item, Math.min(q.count, 256)) }; } }, crafting: { request() { throw new Error("asked Crafting"); } }, controller: { supply() { throw new Error("asked the Controller"); } } } });
  try {
    const keeper = t.add(), lead = t.add(); await t.enter(keeper.id, new Vec3(57.5, 65, -59.5)); await t.enter(lead.id, SITE, "the_end");
    const fed = setInterval(() => { for (const [id, b] of t.live) if (id !== keeper.id && t.w.players.has(b.username) && !b.inventory.items().some(i => i.name === "beef")) t.w.give(b.username, "beef", 32); }, 500); fed.unref();
    const bid = await base(t, { alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 2, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    assert.ok(await t.until(async () => (await build(t, bid)).done, 360000), JSON.stringify((await t.view()).bots.map(b => b.work)));
    assert.ok(mined.length && mined.every(m => m.world === "overworld" && m.keep && m.there)); assert.ok(crafted.length); assert.deepEqual(t.said.filter(m => /^bot1 |bot1$/.test(m)), [], "it talked to a bot outside the crew");
    assert.ok(t.said.some(m => /\/rtp/.test(m))); assert.ok(t.live.get(lead.id).torikAlone(), "on its own after the build too");
  } finally { plugin._handmade(null); await t.close(); }
});

test("bots the user has already: their home moves only when that is allowed, and their job waits until it's undone", { timeout: 200000 }, async () => {
  const events = [], job = { label: "Fishing", kind: "ongoing", has: id => id === 3, pause: async () => { events.push("pause"); }, resume: () => { events.push("resume"); } };
  const chest = { x: 55, y: 65, z: -60 }, t = await setup({ chest, build: ({ set }) => set(55, 65, -60, "chest"), others: { jobs: { fishing: job } } });
  try {
    const keeper = t.add(), lead = t.add(), old = t.add(); await t.enter(keeper.id, new Vec3(57.5, 65, -59.5)); await t.enter(lead.id, SITE, "the_end"); await t.enter(old.id, new Vec3(40.5, 65, 40.5));
    t.homes.bot3 = { at: new Vec3(40.5, 65, 40.5), world: "overworld" }; const bid = await base(t); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    const none = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: 0, agreed: true }); assert.equal(none.code, 400);
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [old.id], moveHomes: true, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error); assert.equal(t.list.length, 3);
    assert.ok(await t.until(() => t.homes.bot3.world === "the_end", 40000), "its home didn't move"); assert.ok(events.includes("pause"));
    await t.call("post", "/building/builds/:bid/stop", { bid }); await t.wait(3000); assert.ok(!events.includes("resume"), "it went back to a job its /home no longer leads to");
    const moved = t.said.filter(m => /sethome/.test(m)).length; assert.equal(await globalThis.TorikBotShared.building.crew.saveHome(old.id), true); assert.ok(t.said.filter(m => /sethome/.test(m)).length > moved);
    assert.equal(await globalThis.TorikBotShared.building.crew.saveHome(keeper.id), false, "a second home for a bot that has one elsewhere");
    assert.equal((await t.view()).bots.find(b => b.id === old.id).home, "build"); await t.call("post", "/building/bots/:id/home/forget", { id: old.id }); assert.ok(await t.until(() => events.includes("resume"), 5000));
  } finally { await t.close(); }
});

test("homes that are there already: one where a wall will stand is saved again, further in", { timeout: 100000 }, async () => {
  const t = await setup({}); try {
    const lead = t.add(), good = t.add(), bad = t.add(); await t.enter(lead.id, SITE, "the_end"); const bid = await base(t); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    await t.enter(good.id, SITE.offset(2, 0, 1), "the_end"); await t.enter(bad.id, SITE.offset(3, 0, 2), "the_end"); for (const b of [lead, good, bad]) t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" };
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [good.id, bad.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const home = async id => (await t.view()).bots.find(b => b.id === id).home; assert.equal(await home(good.id), "build"); assert.equal(await home(bad.id), "soon");
    assert.ok(await t.until(async () => await home(bad.id) === "build", 40000), "it kept a home in a wall"); const h = t.homes[bad.name].at, off = h.minus(SITE);
    assert.ok(Math.abs(off.z) < 1.5 && off.x > 0.5 && off.x < 6 && Math.abs(off.y) < 0.6, `its home is at ${off}`); assert.deepEqual(t.said.filter(m => /sethome/.test(m)), [`${bad.name} /sethome`]);
  } finally { await t.close(); }
});

test("long walks: round a wall, through a hill, not over nothing, and not when it's too far", { timeout: 120000 }, async () => {
  const { createWorld } = require("./support/world"), { lib } = require("./support/build");
  const w = await createWorld({ size: 8, build: ({ set }) => { for (let z = -60; z <= 20; z++) for (let y = 65; y < 70; y++) set(20, y, z, "stone_bricks"); for (let x = 60; x < 66; x++) for (let z = -120; z < 120; z++) for (let y = 65; y < 75; y++) set(x, y, z, "dirt"); } });
  try {
    const b = await w.join("walker", new Vec3(0.5, 65, 0.5)); w.give("walker", "stone_pickaxe", 1);
    assert.match((await lib.hike.hike(b, { x: 9000, y: 65, z: 0 }, { limit: 5000 })).why, /further than it walks/);
    const r = await lib.hike.hike(b, { x: 100, y: 65, z: 0 }, { quiet: 20 }); assert.ok(r.ok, r.why); assert.ok(b.entity.position.distanceTo(new Vec3(100, 65, 0)) < 7); assert.ok(!w.log.broken.includes("stone_bricks"), "it broke somebody's wall");
  } finally { w.close(); }
});

test("out of food and on its own: it hunts, but leaves animals with a name alone", { timeout: 60000 }, async () => {
  const { createWorld } = require("./support/world"), { lib } = require("./support/build"), { createAlone } = require("../src/alone"), { createTravel } = require("../src/travel"), w = await createWorld({ size: 5 }), L = n => lib[n];
  try {
    const b = await w.join("hunter", new Vec3(0.5, 65, 0.5)); for (let i = 0; i < 6; i++) w.spawnMob("hunter", i % 2 ? "cow" : "sheep", new Vec3(12.5 + i * 4, 65, -4.5 + i), i % 2 ? "beef" : "mutton", 8); w.spawnMob("hunter", "cow", new Vec3(5.5, 65, 0.5), "beef"); await new Promise(r => setTimeout(r, 500));
    const pet = Object.values(b.entities).find(e => e.position.distanceTo(new Vec3(5.5, 65, 0.5)) < 1); pet.getCustomName = () => "Bessie";
    const a = createAlone({ bot: b, id: 1, settings: () => ({ hikeMax: 0 }), team: {}, travel: createTravel({ lib: L, goals: w.goals }), lib: L, goals: w.goals, shared: () => ({}), box: { x1: 500, x2: 510, z1: 500, z2: 510 }, carried: n => b.inventory.items().filter(i => i.name === n).reduce((t, i) => t + i.count, 0), canReturn: () => true, scale: 0.02 });
    await a.hunt({ check() {}, interrupted: () => false, say() {} }, 60000 * 40); const left = Object.values(b.entities).filter(e => /cow|sheep/.test(e.name)); assert.deepEqual(left.map(e => e.id), [pet.id]); assert.equal(a.points() > 0, true);
  } finally { w.close(); }
});
