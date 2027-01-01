// The fields in the base of a crew on its own: who harvests, when, and what happens to its other work.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { create, partsOf } = require("../src/base-farms");
const NAMES = ["air", "stone", "farmland", "water", "wheat", "carrots", "potatoes", "beetroots"], ID = Object.fromEntries(NAMES.map((n, i) => [n, i]));

function setup({ strips = 1, ages = () => 7, alone = true, chests = 1, on = () => true, busy = () => false } = {}) {
  const box = { x1: 0, y1: 64, z1: 0, x2: strips * 10, y2: 68, z2: 11 }, field = {}, calls = [], bots = new Map(); let t = 1000000, room = { build: 5, type: "crops", name: "Crop farm", done: true, dimension: "the_end", box }; const rooms = [room];
  for (let x = 0; x <= strips * 10; x++) for (let z = 0; z <= 11; z++) { const wall = x % 10 === 0 || z === 0; field[`${x},65,${z}`] = [wall || z === 11 ? "stone" : x % 10 === 5 && z === 5 ? "water" : "farmland"]; if (!wall && z < 11 && !(x % 10 === 5 && z === 5)) field[`${x},66,${z}`] = [["carrots", "potatoes"][x % 2], x, z]; }
  const at = p => { const c = field[`${p.x},${p.y},${p.z}`]; return c ? { name: c[0], getProperties: () => ({ age: c[0] === "carrots" || c[0] === "potatoes" ? ages(c[1], c[2]) : 0 }) } : { name: "air", getProperties: () => ({}) }; };
  const add = (id, pos, { dim = "the_end", inv = [] } = {}) => { const bot = { registry: { blocksByName: Object.fromEntries(NAMES.map(n => [n, { id: ID[n] }])) }, game: { dimension: dim }, entity: { position: new Vec3(...pos) }, blockAt: at,
    findBlocks: ({ matching }) => Object.entries(field).filter(([, c]) => matching.includes(ID[c[0]])).map(([k]) => new Vec3(...k.split(",").map(Number))), inventory: { items: () => inv, emptySlotCount: () => 20 } }; bots.set(id, bot); return bot; };
  const work = new Set(), S = { building: { rooms: () => rooms, crew: () => ({ alone, bots: [...bots.keys()] }) }, storages: { list: () => [{ id: 1, build: 5, storageBotId: 9, helpers: [], members: [...bots.keys()] }], dumpOf: () => ({ putChests: () => Array(chests).fill({}) }) },
    jobs: { building: { has: id => work.has(id), pause: async id => { calls.push(`pause ${id}`); }, resume: id => calls.push(`resume ${id}`) } } }, runs = [];
  const farms = create({ shared: () => S, live: id => bots.get(id) || null, on, busy, now: () => t, finder: bot => o => bot.findBlocks(o), runner: o => { const r = { ...o, start: () => calls.push(`start ${o.id}`), stop: () => calls.push(`stop ${o.id}`), view: () => ({}) }; runs.push(r); return r; } });
  return { farms, field, add, calls, runs, work, S, room, rooms, bots, pass: ms => { t += ms; }, settle: () => new Promise(r => setTimeout(r, 5)) };
}

test("the crew bot closest by harvests, gets back to its build afterwards, and keeps what was its own", async () => {
  const t = setup(); t.add(1, [60, 65, 5]); t.add(2, [5, 65, 14], { inv: [{ name: "carrot", count: 12 }, { name: "stone", count: 3 }] }); t.add(3, [5, 65, 13], { dim: "overworld" }); t.add(9, [5, 65, 12]); t.work.add(2);
  t.farms.check(); await t.settle(); assert.deepEqual(t.calls, ["pause 2", "start 2"]); const farm = t.runs[0].farm();
  assert.deepEqual([farm.corner1, farm.corner2], [{ x: 1, y: 65, z: 1 }, { x: 9, y: 65, z: 10 }]); assert.deepEqual(farm.keep, { carrot: 12 }); assert.equal(farm.layout, "same"); assert.ok(t.farms.has(2));
  t.farms.check(); await t.settle(); assert.equal(t.runs.length, 1, "a second bot on the same field");
  t.runs[0].once({ ok: true, message: "harvested 89" }); assert.deepEqual(t.calls.slice(2), ["stop 2", "resume 2"]); assert.equal(t.farms.has(2), false);
  t.farms.check(); await t.settle(); assert.equal(t.runs.length, 1, "right again"); t.pass(4 * 60000); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 2);
});
test("it waits until enough is ripe, or a little has been ripe for a while", async () => {
  const t = setup({ ages: (x, z) => z === 1 || z === 2 ? 7 : 3 }); t.add(2, [5, 65, 14]); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0); assert.equal(t.farms.view()[0].ripe, 18);
  t.pass(13 * 60000); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 1);
  const u = setup({ ages: (x, z) => z === 1 && x < 6 ? 7 : 3 }); u.add(2, [5, 65, 14]); for (let k = 0; k < 9; k++) { u.farms.check(); u.pass(13 * 60000); } await u.settle(); assert.equal(u.runs.length, 0, "a walk for five plants");
});
test("while a crew only takes its last helper blocks away, its builders aren't called to the field; a bot without a build is, and after a while anybody", async () => {
  const t = setup(), crew = t.S.building.crew; t.S.building.crew = b => ({ ...crew(b), ending: true }); t.add(2, [5, 65, 14]); t.work.add(2);
  t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0); assert.equal(t.farms.view()[0].why, "the builders clear up first"); t.pass(41 * 60000); t.farms.check(); await t.settle(); assert.deepEqual(t.calls, ["pause 2", "start 2"]);
  const u = setup(), c = u.S.building.crew; u.S.building.crew = b => ({ ...c(b), ending: true }); u.add(2, [5, 65, 14]); u.work.add(2); u.add(3, [40, 65, 14]); u.farms.check(); await u.settle(); assert.equal(u.runs[0].id, 3);
});
test("called away for something urgent: the shift is over, and the build goes on only after that", async () => {
  const t = setup(); t.add(2, [5, 65, 14]); t.work.add(2); t.farms.check(); await t.settle();
  t.farms.pause(2); assert.deepEqual(t.calls.slice(2), ["stop 2"]); assert.ok(t.farms.has(2)); t.farms.resume(2); assert.deepEqual(t.calls.slice(3), ["resume 2"]); assert.equal(t.farms.has(2), false);
  t.pass(4 * 60000); t.farms.check(); await t.settle(); t.farms.gone(2); assert.equal(t.farms.has(2), false); assert.equal(t.calls.at(-1), "resume 2");
});
test("nobody harvests in a base that isn't a crew's own, without chests for it, when it's off, or when the bots are busy", async () => {
  for (const o of [{ alone: false }, { chests: 0 }, { on: () => false }, { busy: () => true }]) { const t = setup(o); t.add(2, [5, 65, 14]); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0, JSON.stringify(o)); }
  const t = setup(); t.add(2, [5, 65, 14]); t.S.otherThreads = { build: () => true }; t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0); t.room.done = false; delete t.S.otherThreads; t.farms.check(); assert.deepEqual(t.farms.view(), []);
});
test("a field that is only partly loaded isn't measured yet", () => {
  assert.equal(partsOf((x) => x > 3 ? null : "farmland", { x1: 0, y1: 0, z1: 0, x2: 5, y2: 3, z2: 5 }), null);
});
test("a big field is cut into parts of two plots, whichever way it lies", () => {
  const soil = (u, v, y) => y === 65 && u % 10 !== 0 && u < 20 && v >= 2 && v < 38 ? "farmland" : "stone", ends = p => p.map(([a, b]) => [a.x, a.z, b.x, b.z]);
  assert.deepEqual(ends(partsOf((x, y, z) => soil(x, z, y), { x1: 0, y1: 64, z1: 0, x2: 20, y2: 68, z2: 38 })), [[1, 2, 9, 19], [1, 20, 9, 37], [11, 2, 19, 19], [11, 20, 19, 37]]);
  assert.deepEqual(ends(partsOf((x, y, z) => soil(z, x, y), { x1: 0, y1: 64, z1: 0, x2: 38, y2: 68, z2: 20 })), [[2, 1, 19, 9], [2, 11, 19, 19], [20, 1, 37, 9], [20, 11, 37, 19]]);
});
test("several bots work on a big field, but never more than half of the crew", async () => {
  const t = setup({ strips: 3 }); for (const id of [1, 2, 3, 4]) t.add(id, [id * 6, 65, 14]); t.farms.check(); await t.settle();
  assert.equal(t.runs.length, 2); assert.equal(new Set(t.runs.map(r => r.id)).size, 2); assert.notDeepEqual(t.runs[0].farm().corner1, t.runs[1].farm().corner1); assert.equal(t.farms.view().filter(f => f.why).length, 1);
  t.runs[0].once({ ok: true, message: "harvested 89" }); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 3); assert.match(t.farms.view()[2].name, /part 3 of 3/);
});
test("a bot that can't get to the field isn't sent again and again: the next one goes", async () => {
  const t = setup(); t.add(2, [5, 65, 14]); t.add(4, [5, 65, 20]); t.farms.check(); await t.settle(); assert.equal(t.runs[0].id, 2);
  t.runs[0].once({ ok: false, message: "no path" }); t.pass(30000); t.farms.check(); await t.settle(); assert.equal(t.runs[1].id, 4); t.runs[1].once({ ok: true, message: "harvested 89" });
  t.pass(16 * 60000); t.farms.check(); await t.settle(); assert.equal(t.runs[2].id, 2);
});
test("it says what a crew's own fields give, so that nobody buys it", async () => {
  let on = true; const t = setup({ on: () => on, ages: () => 3 }); t.add(2, [5, 65, 14]); assert.deepEqual(t.farms.grows(5), []); t.farms.check(); await t.settle();
  assert.deepEqual(t.farms.grows(5).sort(), ["carrot", "potato"]); assert.deepEqual(t.farms.grows(6), []); on = false; assert.deepEqual(t.farms.grows(5), []); on = true; t.pass(3600000); assert.deepEqual(t.farms.grows(5), [], "nobody has seen it for an hour");
});
test("in a field that is still being filled it harvests a few plants too, and empty soil only gets the crop the plan has for it", async () => {
  const t = setup({ ages: (x, z) => z < 3 ? 7 : 0, strips: 1 }); t.add(2, [5, 65, 14]); Object.assign(t.room, { done: false }); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0, "nothing stands there yet");
  t.room.growing = true; t.S.building.planAt = (b, x, y, z) => b === 5 && y === 66 ? ["carrots", "potatoes"][x % 2] : "farmland"; for (let z = 3; z < 11; z++) for (let x = 1; x < 10; x++) delete t.field[`${x},66,${z}`]; for (let x = 4; x < 10; x++) for (const z of [1, 2]) delete t.field[`${x},66,${z}`];
  t.farms.check(); await t.settle(); assert.equal(t.runs.length, 1, "six ripe plants are worth it now"); const farm = t.runs[0].farm(), bot = t.bots.get(2), crops = require("../src/crops");
  const jobs = crops.scan(bot, { area: crops.box(farm.corner1, farm.corner2), enabled: new Set(["carrots", "potatoes", "wheat"]), want: () => true, layout: "same", plan: farm.plan }).jobs.filter(j => j.type === "plant"); assert.ok(jobs.length > 60); assert.ok(jobs.every(j => j.crop === ["carrots", "potatoes"][j.pos.x % 2] && !j.alts.length));
});
test("a field nobody is near doesn't grow: one bot goes and stays there, and harvests it when it's ripe", async () => {
  let age = 3; const t = setup({ ages: () => age }); t.add(1, [5, 65, 130]); t.add(2, [5, 65, 120]); t.add(3, [5, 65, 140]); for (const id of [1, 2, 3]) t.work.add(id);
  t.farms.check(); await t.settle(); assert.equal(t.runs.length, 0, "not right away"); t.pass(61000); t.farms.check(); await t.settle();
  assert.deepEqual(t.calls, ["pause 2", "start 2"]); assert.equal(t.runs[0].guard, true); t.pass(120000); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 1, "one is enough");
  t.bots.get(2).entity.position = new Vec3(5, 65, 5); age = 7; t.farms.check(); await t.settle(); assert.deepEqual(t.runs.map(r => [r.id, !!r.guard]), [[2, true], [2, false]]); assert.ok(!t.calls.some(c => /resume/.test(c)));
  t.pass(120000); t.farms.check(); await t.settle(); assert.equal(t.runs.length, 2, "somebody harvests, so somebody is there"); t.bots.get(2).entity.position = new Vec3(5, 65, 125); age = 0; t.runs[1].once({ ok: true, message: "harvested 89" }); assert.equal(t.calls.at(-1), "resume 2");
  t.farms.check(); t.pass(61000); t.farms.check(); await t.settle(); assert.deepEqual([t.runs[2].id, t.runs[2].guard], [2, true]);
  // It can't get there: the next one goes. Somebody else comes by for other work: nobody has to.
  t.runs[2].once({ ok: false, message: "no path" }); t.farms.check(); t.pass(61000); t.farms.check(); await t.settle(); assert.deepEqual([t.runs[3].id, t.runs[3].guard], [1, true]);
  const u = setup({ ages: () => 3 }); u.add(1, [5, 65, 130]); u.add(2, [5, 65, 30]); for (let k = 0; k < 4; k++) { u.farms.check(); u.pass(61000); } await u.settle(); assert.equal(u.runs.length, 0);
  // Two more fields close by, one of them a floor higher: one bot is enough for all three, also while it is on its way.
  const w = setup({ ages: () => 3 }); for (const [dy, dx] of [[0, 14], [10, 0]]) w.rooms.push({ ...w.room, name: `Crop farm ${dy}`, box: { ...w.room.box, x1: w.room.box.x1 + dx, x2: w.room.box.x2 + dx, y1: w.room.box.y1 + dy, y2: w.room.box.y2 + dy } });
  for (const id of [1, 2, 3, 4]) w.add(id, [5, 65, 110 + id]); for (let k = 0; k < 4; k++) { w.farms.check(); w.pass(61000); await w.settle(); } assert.equal(w.runs.length, 1); assert.ok(w.runs[0].guard);
  // Two bots that still build aren't enough to spare one.
  const v = setup({ ages: () => 3 }); for (const id of [1, 2]) { v.add(id, [5, 65, 100 + id]); v.work.add(id); } for (let k = 0; k < 3; k++) { v.farms.check(); v.pass(61000); } await v.settle(); assert.equal(v.runs.length, 0); v.work.clear(); v.farms.check(); await v.settle(); assert.equal(v.runs.length, 1);
});

// In a thread of its own the crew had no Farming at all, and the one that is to stay at a field left right away: the plugin didn't
// pass on that it is there to stay (2026-12-31).
test("the plugin looks after a crew's fields in the thread its bots run in, and one bot stays there while nothing is ripe", async () => {
  const t = setup({ ages: () => 2 }), made = [], timers = [], told = [], db = new (require("better-sqlite3"))(":memory:"), was = globalThis.TorikBotShared, R = require("../src/runner"), create_ = R.createRunner, at = require.resolve("../index"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  for (const id of [1, 2, 3]) t.add(id, [90 + id, 65, 5]); R.createRunner = o => { made.push(o); return { start() {}, stop() {}, view: () => ({}) }; }; globalThis.TorikBotShared = t.S; delete require.cache[at]; const now = Date.now; let later = 0; Date.now = () => now() + later;
  try {
    const plugin = require("../index"), on = []; plugin.tend({ db, log() {}, schedule: { every: (ms, fn) => timers.push(fn) }, bot: { goals: {} }, threads: { tell: (k, v) => told.push([k, v]) }, bots: { list: () => [1, 2, 3].map(id => ({ id, name: `bot${id}`, state: { status: "online" } })), onConnect: fn => on.push(fn), notify() {} } });
    for (const id of [1, 2, 3]) { const bot = t.bots.get(id); bot.once = () => {}; on[0](bot, { id }); } assert.equal(t.S.farming.tends(), true); assert.equal(t.S.jobs.farming.has(1), false);
    timers[0](); await t.settle(); assert.equal(made.length, 0); later = 90000; timers[0](); await t.settle(); assert.deepEqual(made.map(o => [o.id, o.guard]), [[1, true]]); assert.ok(t.S.jobs.farming.has(1)); assert.equal(told.at(-1)[0], "fields"); assert.equal(told.at(-1)[1].fields[0].plants, 89);
    db.prepare("INSERT INTO settings VALUES('farming_bases',?)").run(JSON.stringify({ on: false })); timers[0](); assert.equal(t.S.jobs.farming.has(1), false); plugin.shutdown();
  } finally { Date.now = now; R.createRunner = create_; globalThis.TorikBotShared = was; delete require.cache[at]; }
});
