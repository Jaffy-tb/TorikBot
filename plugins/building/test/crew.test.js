// Crews: new accounts that join, get to the build, save their home there and build. Real bots, a small server.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew");
const SITE = new Vec3(-1.5, 65, 0.5);
async function base(t, more = {}) {
  const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { floors: 0, rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id;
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

// Stopped by hand before it was in, it started all the same as soon as the crew had its turn.
test("a bot that somebody stops while it is still joining the crew stays stopped", { timeout: 60000 }, async () => {
  const t = await setup();
  try {
    const lead = t.add(), mate = t.add(), other = t.add(); for (const x of [lead, mate, other]) await t.enter(x.id, SITE); const bid = await base(t, { returnWaitSeconds: 0 });
    await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id }); const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id, other.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error);
    assert.equal((await t.call("post", "/building/bots/:id/stop", { id: mate.id })).code, 200); assert.ok(await t.until(async () => (await build(t, bid)).crew.on === false, 20000), "the crew never got complete"); await t.wait(1500);
    const now = await build(t, bid); assert.equal(now.crew.note, "all 1 bots are in"); assert.deepEqual(now.crew.members.map(m => m.id), [other.id]); assert.ok(!t.logs.some(l => /error/i.test(l)), t.logs.join("\n")); assert.equal((await t.view()).bots.find(b => b.id === mate.id).build, null);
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
    // Homes saved outside in the open moved indoors once there was a roof: nobody arrives among endermen, or in front of a shut door.
    const inside = Object.entries(t.homes).filter(([n]) => n !== keeper.name).map(([n, h]) => [n, [2, 3, 4].some(d => { const b = t.w.at(Math.floor(h.at.x), Math.ceil(h.at.y - 0.2) + d, Math.floor(h.at.z)); return b && !b.empty; })]);
    assert.ok(inside.length === 3 && inside.every(([, ok]) => ok), JSON.stringify([inside, t.homes]));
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
// the crew's homes were on a floor in the open in front of the way in, and strong endermen killed whoever came back.
test("a home saved in the open in front of the build moves indoors once the tunnel has its roof", { timeout: 200000 }, async () => {
  const chest = { x: 55, y: 65, z: -60 }, t = await setup({ chest, build: ({ set }) => set(55, 65, -60, "chest") }); try {
    const lead = t.add(), two = t.add(), three = t.add(), bid = await base(t); await t.enter(lead.id, SITE, "the_end"); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    for (const [b, z] of [[lead, 0], [two, 1], [three, 2]]) { if (b !== lead) await t.enter(b.id, SITE.offset(-6, 0, z), "the_end"); else t.w.warp(b.username, SITE.offset(-6, 0, z), "the_end"); } await t.wait(500);
    for (const b of [lead, two, three]) { t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["cobbled_deepslate", 256], ["cobbled_deepslate_slab", 192], ["glass", 192], ["diamond_pickaxe", 1], ["torch", 16]]) t.w.give(b.username, n, c); }
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [two.id, three.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const inside = n => t.homes[n].at.x - SITE.x > 2; assert.ok(await t.until(async () => [lead, two, three].every(b => inside(b.name)), 180000), JSON.stringify(t.homes));
    assert.ok(await t.until(async () => t.logs.filter(l => /has its home indoors now/.test(l)).length === 3, 10000)); assert.equal(t.said.filter(m => /sethome/.test(m)).length, 3, "once is enough");
  } finally { await t.close(); }
});
// One bot goes for what the base needs, brings the raw things home, makes them at the base's furnaces, puts
// them into the crew's own storage, and the others take them from there.
test("a crew with its own storage: one fetches sand for all, it becomes glass at the base's furnace, and nothing is set up in the wild", { timeout: 240000 }, async () => {
  const { addBenches } = require("./support/benches"), hand = require("../src/handmade"), planner = require("../src/planner"), mined = [], cooked = [], lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map([["coal", 40]]), ovens = []; let t = null, back = 0;   // back: when the sand came. Somebody cooks in every furnace for a while then: it waits for one, and doesn't make things out there
  const own = { stock: n => box.get(n) || 0, sources: n => [{ count: box.get(n) || 0, chest: { id: 1, x: 0, y: 65, z: 0 } }], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { storages: { of: () => own }, autoeat: { ovens: () => back && Date.now() < back + 15000 ? ovens : [], cook: async (bot, o) => { assert.ok(Array.isArray(o.skip())); const n = t.w.take(bot.username, "beef", 32) ?? 32; cooked.push(bot.username); t.w.give(bot.username, "cooked_beef", 32); await t.wait(100); return { cooked: n }; } }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); if (q.item === "sand") back ||= Date.now(); mined.push({ id, item: q.item, count: q.count, world: b.game.dimension }); await t.wait(200); return { ok: true, got: t.w.give(b.username, q.item, q.count) }; } } } });
  require("../index")._handmade(hand);   // an earlier test may have left it without
  const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest, put = [];
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(150); return { got, problems: [] }; };
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; put.push(i.name); } await t.wait(200); return n; };
  try {
    const benches = addBenches(t.w, null, { ms: 30 }); hand._test.fast(30); const bots = [t.add(), t.add(), t.add(), t.add()]; for (const [k, b] of bots.entries()) { await t.enter(b.id, SITE.offset(k % 2, 0, k > 1 ? 1 : 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["cobbled_deepslate", 128], ["cobblestone", 128], ["beef", 32]]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { floors: 0, rooms: [{ type: "workshop", options: {} }, { type: "bedroom", options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const b = await build(t, bid), bp = planner.build(b.plan, t.w.registry), o = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }; let glass = 0;
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); if (w.name === "furnace") ovens.push([p.x + o.x, p.y + o.y, p.z + o.z]); if (/glass/.test(w.name) && glass++ >= 0 || bp.late.has(i)) continue; t.w.set(p.x + o.x, p.y + o.y, p.z + o.z, w.name, w.props); } assert.ok(glass > 10);
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2, 3, 4], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const left = () => { let n = 0; for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] && /glass/.test(bp.palette[bp.cells[i]].name) && !bp.late.has(i)) { const p = bp.xyz(i); if (!/glass/.test(t.w.at(p.x + o.x, p.y + o.y, p.z + o.z).name)) n++; } return n; };
    assert.ok(await t.until(async () => left() === 0, 200000), `${left()} of ${glass} still missing, ${JSON.stringify((await t.view()).bots.map(x => x.work))}`);
    const sand = mined.filter(m => m.item === "sand"); assert.equal(new Set(sand.map(m => m.id)).size, 1, JSON.stringify(mined)); assert.ok(sand.reduce((n, m) => n + m.count, 0) <= glass + 8, "no more than what is needed");
    assert.ok(ovens.length && t.logs.some(l => /has to wait with the glass, every furnace is in use/.test(l)), "the furnaces were taken"); assert.ok(!mined.some(m => /_log$|cobblestone/.test(m.item)), `nothing for furnaces of its own: ${JSON.stringify(mined)}`); assert.ok(t.logs.some(l => /made \d+ glass at the base/.test(l)) && put.includes("glass"), "made at the base, and shared"); assert.equal(benches.left, 0);
    assert.ok(new Set(cooked).size >= 3 && cooked.length === new Set(cooked).size, `raw meat gets cooked at the base, once: ${cooked}`);
  } finally { C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; await t.close(); }
});
test("the crew's storage bot: from the way in and from the roof it gets into the storage room, and has its home there", { timeout: 120000 }, async () => {
  const planner = require("../src/planner"), t = await setup({}); try {
    const lead = t.add(), keeper = t.add(); for (const b of [lead, keeper]) { await t.enter(b.id, SITE, "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { floors: 0, rooms: [{ type: "storage", options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: lead.id });
    const b = await build(t, bid), bp = planner.build(b.plan, t.w.registry), o = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }; for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); t.w.set(p.x + o.x, p.y + o.y, p.z + o.z, w.name, w.props); }
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [keeper.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const B = t.shared.building, bot = t.live.get(keeper.id); assert.ok(await t.until(async () => B.rooms().some(x => x.type === "storage" && x.done), 30000)); const room = B.rooms().find(x => x.type === "storage"), box = room.box, inside = p => p.x > box.x1 && p.x < box.x2 + 1 && p.z > box.z1 && p.z < box.z2 + 1 && p.y >= box.y1 && p.y <= box.y2;
    await B.release?.(keeper.id, "it looks after the storage now"); const homes = () => t.said.filter(m => /sethome/.test(m)).length, said = homes();
    assert.equal(await B.crew.toRoom(keeper.id), true, t.logs.slice(-6).join("\n")); assert.ok(inside(bot.entity.position)); assert.ok(inside(t.homes[keeper.name].at), "its home is in there"); assert.equal(homes(), said + 1); assert.equal(await B.crew.toRoom(keeper.id), true); assert.equal(homes(), said + 1, "once is enough");
    let top = box.y2 + 3; const x = Math.floor((box.x1 + box.x2) / 2), z = Math.floor((box.z1 + box.z2) / 2); while (t.w.at(x, top - 1, z).empty) top--; t.w.warp(bot.username, new Vec3(x + 0.5, top, z + 0.5), "the_end"); await t.wait(800); assert.ok(!inside(bot.entity.position), "on the roof");
    assert.equal(await B.crew.toRoom(keeper.id), true, t.logs.slice(-6).join("\n")); assert.ok(inside(bot.entity.position));
  } finally { await t.close(); }
});
// everybody went out for twelve cobblestone, over and over, with stacks of it in their bags.
// And later that day: helper blocks (andesite there, dirt here) went from bag to storage because another bot asked, and new ones were bought.
for (const full of [true, false, "none", "shop", "roof"]) test(full === "roof" ? "no way on foot to the storage: a bot goes there by its /home, and once is enough" : full === "none" ? "helper blocks: each bot gets its own once, and nobody gives them away" : full === "shop" ? "helper blocks that lie in the storage are not bought, also when a bot just couldn't take any" : full ? "cobblestone in one bot's bag serves the whole crew: nobody goes out for any" : "nobody has any: one trip brings what the whole build lacks, not a dozen for one bot", { timeout: 260000 }, async () => {
  const { addBenches } = require("./support/benches"), hand = require("../src/handmade"), planner = require("../src/planner"), mined = [], lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map([["coal", 40]]), ROCK = /^cobblestone(_slab)?$/, bare = /none|shop/.test(full), shops = full === "shop" && require("../../shop/test/support/shop"), given = []; let t = null, gone = 0, shop = null;
  const own = { stock: n => box.get(n) || 0, sources: n => [{ count: box.get(n) || 0, chest: { id: 1, x: 0, y: 65, z: 0 } }], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); mined.push({ id, item: q.item, count: q.count }); await t.wait(1500); return { ok: true, got: t.w.give(b.username, q.item, q.count) }; } } } });
  require("../index")._handmade(hand); const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest;
  const roof = full === "roof", walks = []; if (roof) for (const [n, c] of [["cobblestone", 400], ["coal", 16], ["iron_door", 4], ["torch", 32], ["cobblestone_slab", 500], ["glass", 300], ["white_bed", 4]]) box.set(n, c); if (shops) box.set("dirt", 900); C.takeFromNetwork = async (bot, q) => { if (roof) { try { await q.walk(new t.w.goals.GoalNear(0, 65, 0, 3), "the chest", 8000); walks.push(true); } catch (e) { walks.push(e.message); return { got: 0, problems: [e.message] }; } } const got = shops && q.item === "dirt" ? 0 : t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(150); return { got, problems: [] }; };
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); given.push(`${bot.username} ${i.count} ${i.name}`); n += i.count; } await t.wait(200); return n; };
  try {
    addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
    if (shops) { t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('building_pace',?)").run(JSON.stringify({ dirt: { s: 60, n: 100 } })); shop = shops.addShop(t.w, { money: 5000, goods: { ...shops.GOODS, Blocks: { ...shops.GOODS.Blocks, dirt: [0.5, 0.1] } } }); await require("../../shop").init({ ...t.ctx, bots: { ...t.ctx.bots, client: id => t.live.get(id), get: id => t.list.find(x => x.id === id) } }); }
    const bots = [t.add(), t.add(), t.add(), t.add()];
    if (roof) for (let y = 64; y <= 75; y++) t.w.set(-16, y, -16, "glass");
    for (const [k, b] of bots.entries()) { const door = SITE.offset(k % 2, 0, k > 1 ? 1 : 0); await t.enter(b.id, roof && !k ? new Vec3(-15.5, 76, -15.5) : door, "the_end"); t.homes[b.name] = { at: roof ? door : t.live.get(b.id).entity.position.clone(), world: "the_end" }; if (roof && k > 1) continue; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["bread", 32], ...(bare ? [] : [["dirt", 64], ["dirt", 64]]), ...(full === true && !k ? Array(10).fill(["cobblestone", 64]) : [])]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { floors: 0, rooms: [{ type: "workshop", options: {} }, { type: "bedroom", options: {} }], site: "ground", wall: "cobblestone" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, shop: !!shop }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: roof ? 2 : 1 });
    const b = await build(t, bid), bp = planner.build(b.plan, t.w.registry), o = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }, want = [];
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); if (bp.late.has(i)) continue; if (ROCK.test(w.name) && (p.y + o.y > 64 || w.name !== "cobblestone") && p.x > 4 && i % 2 === 0 && w.props.type !== "double" && gone < 240) { gone++; want.push([p.x + o.x, p.y + o.y, p.z + o.z, w.name]); continue; } t.w.set(p.x + o.x, p.y + o.y, p.z + o.z, w.name, w.props); }
    const lack = n => want.filter(q => q[3] === n && t.w.at(...q.slice(0, 3)).name !== n).length, blocks = lack("cobblestone"), slabs = lack("cobblestone_slab"); assert.ok(blocks > 30 && slabs > 30, `${blocks} ${slabs}`);
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: roof ? 2 : 1, bots: roof ? [1] : [2, 3, 4], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error); const t0 = Date.now();
    assert.ok(await t.until(async () => !lack("cobblestone") && !lack("cobblestone_slab"), 160000), `${lack("cobblestone")} of ${blocks} and ${lack("cobblestone_slab")} of ${slabs} still missing, ${JSON.stringify(want.filter(q => t.w.at(...q.slice(0, 3)).name !== q[3]).slice(0, 5).map(q => [...q, t.w.at(...q.slice(0, 3)).name]))} ${JSON.stringify(mined)} ${JSON.stringify((await t.view()).bots.map(x => x.work))}`);
    if (process.env.VERBOSE && shop) console.log("market", JSON.stringify((await t.view()).builds[0].market), JSON.stringify(shop.bought), t.shared.shop.state());
    if (process.env.VERBOSE) console.log("after", Date.now() - t0, blocks, slabs, JSON.stringify(mined), [...box]);
    if (roof) { assert.deepEqual(walks.filter(w => w !== true), [], String(walks)); assert.ok(walks.length); assert.equal(t.logs.filter(l => /goes by \/home instead/.test(l)).length, 1, t.logs.join("\n")); assert.equal(t.said.filter(x => x === "bot1 /home").length, 1, JSON.stringify(t.said)); return; }
    if (bare) { assert.ok(!given.some(g => / dirt/.test(g)), String(given)); const dirt = mined.filter(m => m.item === "dirt"); assert.ok(dirt.length <= 4 && new Set(dirt.map(m => m.id)).size === dirt.length, JSON.stringify(dirt)); if (shop) assert.equal(shop.bought.dirt, undefined, JSON.stringify(shop.bought)); else assert.ok(dirt.length); return; }
    const rock = mined.filter(m => m.item === "cobblestone"); if (full === true) assert.deepEqual(rock, [], "it had plenty"); else { assert.ok(rock.length <= 3 && rock[0].count > 60, JSON.stringify(rock)); assert.ok(rock.reduce((n, m) => n + m.count, 0) <= blocks + slabs / 2 + 140, JSON.stringify(rock)); }
  } finally { C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; shop?.close(); if (shop) await require("../../shop").shutdown?.(); await t.close(); }
});
