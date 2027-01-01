// Digging out a whole box between two corners, on the little test server with a real bot.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");

const KIT = [[36, "diamond_shovel"], [37, "diamond_pickaxe"], [38, "cobblestone", 64]];
const LOOSE = { homeCommand: "", chestRadius: 16 };
async function setUp(t, { world = {}, plugin = {}, box = {}, start = true } = {}) {
  const w = await createWorld({ physics: true, fallDamage: true, spawn: new Vec3(4, 65, 4), items: KIT, ...world });
  const p = loadPlugin({ jobs: { 1: LOOSE }, ...plugin });
  t.after(async () => { await p.close(); w.close(); });
  p.join(w.bot);
  const saved = await p.call("POST", "/gathering/boxes", { name: "Pit", corner1: "8 64 8", corner2: "11 61 11", bots: [1], ...box }); assert.equal(saved.status, 200, saved.body?.error);
  if (start) { const s = await p.call("POST", "/gathering/boxes/1/start"); assert.equal(s.status, 200, s.body?.error); }
  const view = async () => (await p.call("GET", "/gathering")).body.boxes[0];
  return { w, p, view, done: (ms = 100000) => until(async () => { const v = await view(); return !v.on && v; }, ms, "the end of the box").catch(async e => { throw new Error(`${e.message}: ${JSON.stringify((await view()).progress)} ${JSON.stringify(await p.job())} at ${w.log.pos} ${JSON.stringify(p.lines)}`); }) };
}
// What still stands in the box.
function rest(w, [x0, y0, z0], [x1, y1, z1]) { const out = []; for (let y = y1; y >= y0; y--) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) { const n = w.get(x, y, z); if (n !== "air") out.push(`${n} ${x} ${y} ${z}`); } return out; }
const outside = (w, was, [x0, y0, z0], [x1, y1, z1]) => { const out = []; for (let x = x0 - 6; x <= x1 + 6; x++) for (let z = z0 - 6; z <= z1 + 6; z++) for (let y = y0 - 3; y <= y1 + 3; y++) if (!(x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1)) { const n = w.get(x, y, z); if (n !== was(x, y, z)) out.push(`${n} ${x} ${y} ${z}`); } return out; };
const flat = (x, y) => y === 40 ? "bedrock" : y > 64 ? "air" : y === 64 ? "grass_block" : y > 60 ? "dirt" : "stone";
const plain = (x, y) => flat(x, y);

test("a pit is dug to the last block, the stairs stay and nothing around it is touched", { timeout: 120000 }, async t => {
  const { w, done } = await setUp(t);
  const v = await done();
  assert.deepEqual(v.progress.stays, { stairs: 3 }); assert.equal(rest(w, [8, 61, 8], [11, 64, 11]).length, 3);
  assert.deepEqual(outside(w, plain, [8, 61, 8], [11, 64, 11]), []); assert.equal(w.log.health, 20);
});

test("with a home the stairs go as well, and everything lands in the chest", { timeout: 150000 }, async t => {
  const chests = { "4,65,-88": Array(27).fill(null) };
  const { w, done } = await setUp(t, { world: { size: 7, chests, home: new Vec3(4, 65, -90), build: ({ set }) => set(4, 65, -88, "chest") }, plugin: { jobs: { 1: { homeCommand: "/home", chestRadius: 16 } }, chests: [{ x: 4, y: 65, z: -88, role: "dropoff" }] },
    box: { takeStairs: true, corner1: "8 64 20", corner2: "11 61 23" } });
  const v = await done(140000);
  assert.deepEqual(rest(w, [8, 61, 20], [11, 64, 23]), []); assert.deepEqual(v.progress.stays, {});
  const got = chests["4,65,-88"].filter(Boolean).reduce((n, i) => n + i.count, 0); assert.ok(got >= 60, `${got} in the chest`);
});

test("sand on top and beside it: the box ends up empty and the bot unhurt", { timeout: 150000 }, async t => {
  const { w, done } = await setUp(t, { world: { build: ({ fill }) => { fill([7, 62, 7], [13, 66, 10], "sand"); fill([9, 61, 9], [10, 63, 10], "gravel"); } } });
  await done(140000);
  assert.deepEqual(rest(w, [8, 61, 8], [11, 64, 11]).filter(b => /sand|gravel/.test(b)), []); assert.equal(w.log.smothered || 0, 0);
});

test("water in the box is filled and dug, water beside it stays behind its wall", { timeout: 150000 }, async t => {
  const { w, done } = await setUp(t, { world: { build: ({ fill, set }) => { fill([9, 63, 9], [10, 63, 10], "water"); set(12, 62, 9, "water"); } } });
  const v = await done(140000), left = rest(w, [8, 61, 8], [11, 64, 11]);
  assert.ok(left.includes("dirt 11 62 9") || left.includes("cobblestone 11 62 9"), left.join(", ")); assert.ok(!left.some(b => b.startsWith("water")), left.join(", "));
  assert.equal(v.progress.stays.water, 1); assert.equal(w.get(12, 62, 9), "water");
});

test("lava in the box is filled, lava below and beside it stays shut in", { timeout: 150000 }, async t => {
  const { w, done } = await setUp(t, { world: { build: ({ set }) => { set(9, 62, 9, "lava"); set(10, 62, 9, "lava"); set(7, 62, 10, "lava"); set(10, 60, 10, "lava"); } } });
  const v = await done(140000), left = rest(w, [8, 61, 8], [11, 64, 11]);
  assert.ok(!left.some(b => b.startsWith("lava"))); assert.equal(v.progress.stays.lava, 2); assert.notEqual(w.get(8, 62, 10), "air"); assert.notEqual(w.get(10, 61, 10), "air"); assert.equal(w.log.health, 20);
});

test("a chest and a keep-out zone in the box are never touched", { timeout: 150000 }, async t => {
  const zone = { at: p => p.x === 11 && p.y <= 63 ? { name: "Halls" } : null, boxes: () => [{ name: "Halls", x1: 11, y1: 0, z1: 0, x2: 11, y2: 63, z2: 20 }] };
  const { w, p, view, done } = await setUp(t, { plugin: { shared: { zones: zone } }, world: { build: ({ set }) => set(9, 62, 10, "chest") }, start: false });
  assert.deepEqual((await view()).zones, ["Halls"]);
  assert.equal((await p.call("POST", "/gathering/boxes/1/start")).status, 200);
  const v = await done(140000), left = rest(w, [8, 61, 8], [11, 64, 11]);
  assert.equal(left.filter(b => / 11 6[123] /.test(b)).length, 12, left.join(", ")); assert.equal(w.get(9, 62, 10), "chest");
  assert.equal(v.progress.stays["zone:Halls"], 12); assert.equal(v.progress.stays["kept:chest"], 1);
});

test("a room under rock", { timeout: 150000 }, async t => {
  const { w, done } = await setUp(t, { world: { spawn: new Vec3(4, 55, 9), build: ({ fill }) => fill([3, 55, 8], [7, 57, 10], "air") }, box: { corner1: "8 57 8", corner2: "12 54 12" } });
  await done(140000);
  assert.deepEqual(rest(w, [8, 54, 8], [12, 57, 12]), []); assert.equal(w.log.smothered || 0, 0);
});

test("a full bag goes home and the bot comes back to dig on", { timeout: 150000 }, async t => {
  const junk = Array.from({ length: 30 }, (_, i) => [9 + i, "netherrack", 64]).filter(([s]) => s < 36), chests = { "4,65,-88": Array(27).fill(null), "6,65,-88": Array(27).fill(null) };
  const { w, done } = await setUp(t, { world: { size: 7, items: [...KIT, ...junk, [39, "netherrack", 64], [40, "netherrack", 64], [41, "netherrack", 64], [42, "netherrack", 64]], chests, home: new Vec3(4, 65, -90), build: ({ set }) => { set(4, 65, -88, "chest"); set(6, 65, -88, "chest"); } },
    plugin: { jobs: { 1: { homeCommand: "/home", chestRadius: 16 } }, chests: [4, 6].map(x => ({ x, y: 65, z: -88, role: "dropoff" })) }, box: { corner1: "8 64 20", corner2: "11 62 23" } });
  await done(140000);
  assert.ok(w.log.chat.filter(c => c === "/home").length >= 2, w.log.chat.join()); assert.ok(rest(w, [8, 62, 20], [11, 64, 23]).length <= 2);
});

test("a box near the base needs the tick", { timeout: 60000 }, async t => {
  const { w, p, view } = await setUp(t, { plugin: { jobs: { 1: LOOSE }, chests: [{ x: 60, y: 65, z: 8, role: "dropoff" }] }, start: false });
  assert.ok((await view()).nearBase);
  const no = await p.call("POST", "/gathering/boxes/1/start"); assert.equal(no.status, 409); assert.match(no.body.error, /Dig here even though it's at my base/);
  assert.equal(w.log.broken.length, 0);
  assert.equal((await p.call("POST", "/gathering/boxes", { ...(await view()), corner1: "8 64 8", corner2: "11 61 11", atBase: true })).status, 200);
  assert.equal((await p.call("POST", "/gathering/boxes/1/start")).status, 200);
  await until(() => w.log.broken.length > 3, 30000, "digging at the base");
});

test("the bot goes back to its own gathering afterwards, and a stop is a stop", { timeout: 60000 }, async t => {
  const { w, p, view } = await setUp(t, { plugin: { jobs: { 1: { ...LOOSE, resources: ["dirt"], where: "here" } }, running: { 1: true } } });
  await until(() => w.log.broken.length > 2, 30000, "digging");
  assert.equal((await p.job()).box.id, 1);
  assert.equal((await p.call("POST", "/gathering/boxes/1/stop")).status, 200);
  await until(async () => { const j = await p.job(); return j && !j.box; }, 15000, "its own gathering"); assert.equal((await view()).on, false);
  assert.equal((await p.call("POST", "/gathering/1/stop")).status, 200); assert.equal(await p.job(), null);
});

test("after a restart the box goes on by itself", { timeout: 60000 }, async t => {
  const w = await createWorld({ physics: true, spawn: new Vec3(4, 65, 4), items: KIT }), p = loadPlugin({ jobs: { 1: LOOSE }, running: { 1: true } }); t.after(async () => { await p.close(); w.close(); });
  p.put("gathering_boxes", { last: 1, list: [{ id: 1, name: "Pit", min: { x: 8, y: 63, z: 8 }, max: { x: 10, y: 64, z: 10 }, dimension: "overworld", bots: [1], command: "", takeStairs: false, atBase: false, on: true, stairs: null, progress: null, before: {} }] });
  p.join(w.bot);
  await until(async () => !(await p.call("GET", "/gathering")).body.boxes[0].on, 50000, "the end"); assert.equal(rest(w, [8, 63, 8], [10, 64, 10]).length, 1, "one step");
});

test("without a pickaxe it asks for one and digs on once it has it", { timeout: 90000 }, async t => {
  const { w, p, done } = await setUp(t, { world: { items: [[36, "diamond_shovel"]] }, box: { corner1: "8 61 8", corner2: "10 60 10" } });
  await until(() => p.lines.some(l => /pickaxe/.test(l.text)), 50000, "the question");
  w.slots[37] = new w.Item(w.registry.itemsByName.diamond_pickaxe.id, 1); w.sendSlots();
  await done(60000); assert.deepEqual(rest(w, [8, 60, 8], [10, 61, 10]), []);
});

test("a restart while the stairs are taken away doesn't build them again", { timeout: 60000 }, async t => {
  const w = await createWorld({ physics: true, spawn: new Vec3(4, 65, 4), items: KIT, build: ({ fill, set }) => { fill([8, 61, 8], [11, 64, 11], "air"); set(10, 61, 8, "dirt"); set(9, 62, 8, "dirt"); } }), p = loadPlugin({ jobs: { 1: { ...LOOSE, homeCommand: "/home" } }, running: { 1: true } }); t.after(async () => { await p.close(); w.close(); });
  p.put("gathering_boxes", { last: 1, list: [{ id: 1, name: "Pit", min: { x: 8, y: 61, z: 8 }, max: { x: 11, y: 64, z: 11 }, dimension: "overworld", bots: [1], command: "", takeStairs: true, atBase: true, on: true, stairs: { from: 0 }, ending: true, progress: null, before: {} }] });
  p.join(w.bot);
  await until(() => !rest(w, [8, 61, 8], [11, 64, 11]).length, 40000, "the last steps"); assert.equal(w.log.placed || 0, 0);
});

test("home turns out to be close only on the way: nothing is dug", { timeout: 60000 }, async t => {
  const { w, p, view } = await setUp(t, { world: { size: 10, spawn: new Vec3(4, 65, -110), home: new Vec3(8, 65, 60) }, plugin: { jobs: { 1: { homeCommand: "/home" } } } });
  await until(async () => !(await view()).on, 50000, "the stop"); assert.ok(w.log.chat.includes("/home")); assert.equal(w.log.broken.length, 0); assert.ok(p.lines.some(l => /blocks of home/.test(l.text)));
});

test("sand in a keep-out zone keeps what it lies on, and so does gravel that holds lava back", { timeout: 90000 }, async t => {
  const zone = { at: q => q.y > 64 ? { name: "Garden" } : null, boxes: () => [] };
  const { w, done } = await setUp(t, { plugin: { shared: { zones: zone } }, world: { build: ({ fill, set }) => { fill([8, 65, 8], [8, 66, 8], "sand"); set(11, 63, 10, "gravel"); set(12, 63, 10, "lava"); } } });
  await done(80000);
  for (const y of [65, 66]) assert.equal(w.get(8, y, 8), "sand"); assert.equal(w.get(11, 63, 10), "gravel"); assert.notEqual(w.get(11, 62, 10), "air"); assert.equal(w.log.health, 20);
});

test("a box right at the base: /home brings the bot out of the pit before and after the stairs go", { timeout: 90000 }, async t => {
  const chests = { "24,65,20": Array(27).fill(null) };
  const { w, done } = await setUp(t, { world: { chests, home: new Vec3(24, 65, 22), build: ({ set }) => set(24, 65, 20, "chest") }, plugin: { jobs: { 1: { homeCommand: "/home", chestRadius: 16 } }, chests: [{ x: 24, y: 65, z: 20, role: "dropoff" }] }, box: { atBase: true, takeStairs: true } });
  await done(80000);
  assert.deepEqual(rest(w, [8, 61, 8], [11, 64, 11]), []); assert.ok(w.log.pos.y >= 65, `at ${w.log.pos}`); assert.ok(chests["24,65,20"].some(Boolean));
});

test("at the base nothing outside the box is dug, whatever kind of chest shows that it is the base", { timeout: 60000 }, async t => {
  const { w, p } = await setUp(t, { plugin: { chests: [{ x: 30, y: 65, z: 8, role: "storage" }] }, box: { atBase: true, corner1: "8 58 8", corner2: "11 54 11" } });
  await until(() => p.lines.some(l => /digs nothing outside/.test(l.text)), 50000, "the message"); assert.equal(w.log.broken.length, 0);
});

test("a change of a running box counts at once, also when it comes from another thread, and a wrong one changes nothing", { timeout: 90000 }, async t => {
  const { w, p, view } = await setUp(t, { box: { corner1: "8 64 8", corner2: "15 55 15" } });
  await until(() => w.log.broken.length > 3, 30000, "digging");
  const bad = await p.call("POST", "/gathering/boxes", { id: 1, corner1: "8 64 8", corner2: "900 0 9" }); assert.equal(bad.status, 400); assert.equal((await view()).on, true);
  const b = p.stored("gathering_boxes").list[0]; p.put("gathering_boxes", { last: 1, list: [{ ...b, min: { x: -12, y: 62, z: 8 }, max: { x: -9, y: 64, z: 11 }, startedAt: b.startedAt + 1, stairs: null }] });
  await new Promise(r => setTimeout(r, 3000)); const was = rest(w, [8, 55, 8], [15, 64, 15]).length;
  await until(() => rest(w, [-12, 62, 8], [-9, 64, 11]).length < 30, 40000, "the new place"); assert.ok(was - rest(w, [8, 55, 8], [15, 64, 15]).length <= 1); assert.equal((await view()).on, true);
});

test("a finished box started again builds no stairs, and a bot stopped by hand stays stopped", { timeout: 60000 }, async t => {
  const { w, p, view } = await setUp(t, { world: { build: ({ fill }) => fill([8, 61, 8], [11, 64, 11], "air") }, plugin: { jobs: { 1: { ...LOOSE, resources: ["dirt"], where: "here" } }, running: { 1: true } }, start: false });
  p.put("gathering_boxes", { last: 1, list: p.stored("gathering_boxes").list.map(b => ({ ...b, stairs: { from: 0 }, doneAt: 1 })) }); await new Promise(r => setTimeout(r, 1100));
  assert.equal((await p.call("POST", "/gathering/boxes/1/start")).status, 200);
  await until(async () => !(await view()).on, 30000, "the end"); assert.equal(w.log.placed || 0, 0); await until(async () => { const j = await p.job(); return j && !j.box; }, 10000, "its own gathering");
  assert.equal((await p.call("POST", "/gathering/boxes", { corner1: "-12 64 8", corner2: "-5 55 15", bots: [1] })).status, 200); assert.equal((await p.call("POST", "/gathering/boxes/2/start")).status, 200);
  await until(async () => (await p.job())?.box, 10000, "digging"); assert.equal((await p.call("POST", "/gathering/1/stop")).status, 200);
  await new Promise(r => setTimeout(r, 1500)); assert.equal(await p.job(), null); assert.ok((await p.call("GET", "/gathering")).body.boxes.every(b => !b.on));
});
