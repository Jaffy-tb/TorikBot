// Bases on several floors around their storage room.
const test = require("node:test"), assert = require("node:assert"), registry = require("prismarine-registry")(process.env.TEST_VERSION || "26.1");
const planner = require("../src/planner"), floors = require("../src/floors"), landing = require("../src/landing"), store = require("../src/store"), spawn = require("../src/spawn"), { facts } = require("../src/blocks"), { createProject } = require("../src/project"), { rank } = require("../src/order");
const f = facts(registry), whole = (site, more = {}) => planner.build(planner.validate({ site, rooms: planner.everything(site, [], 4), ...more }, planner.DEFAULTS, registry), registry);
// Every cell a player can walk to from the way in, over steps of one block and through gates and doors.
function walk(b) {
  const free = (x, y, z) => { const g = b.get(x, y, z); if (!g) return false; const d = f.of(g.name, g.props); return /_door$|_fence_gate$/.test(g.name) || !d.boxes.length && !d.fluid; };
  const stand = (x, y, z) => { const g = b.get(x, y - 1, z); return free(x, y, z) && free(x, y + 1, z) && !!g && g.name !== "air" && f.of(g.name, g.props).boxes.length > 0 && !/_fence|_wall$|_door$|trapdoor/.test(g.name); };
  const from = [b.entrance.x + 1, b.entrance.y, b.entrance.z], seen = new Map([[from.join(), 0]]), q = [from];
  for (let k = 0; k < q.length; k++) { const [x, y, z] = q[k], n = seen.get(q[k].join()); for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const h of [0, 1, -1]) { const t = [x + a, y + h, z + c]; if (seen.has(t.join()) || !stand(...t) || h === 1 && !free(x, y + 2, z) || h === -1 && !free(t[0], y + 1, t[2])) continue; seen.set(t.join(), n + 1); q.push(t); } }
  return seen;
}
const crowd = b => { const l = b.frame.rooms.flatMap(r => r.spots); let most = 0; for (const [x] of l) for (const [, z] of l) most = Math.max(most, l.filter(p => p[0] >= x && p[0] < x + 16 && p[1] >= z && p[1] < z + 16).length); return most; };
function sound(b, what) {
  for (const k of ["unsafe", "thirsty"]) assert.deepEqual(b.report[k], [], `${what}: ${k}`);
  const seen = walk(b); b.doors.forEach((d, i) => assert.ok(seen.has([d.x, d.y, d.z].join()), `${what}: no way to the ${b.groups[i + 1].name}`)); if (b.middle) assert.ok(seen.has([b.middle.x, b.middle.y, b.middle.z].join()), `${what}: no way to the middle`);
  assert.equal(b.areas.length, b.groups.length - 1); assert.equal(b.doors.length, b.areas.length); assert.ok(crowd(b) <= 15, `${what}: ${crowd(b)} villagers in a chunk`);
}
for (const site of ["end", "sky", "ground", "underground"]) test(`a whole base on several floors (${site}): safe, every room can be walked to, close to the storage room, 15 villagers in a chunk at most`, () => {
  const b = whole(site); sound(b, site); assert.ok(b.floors > 1);
  for (const a of b.areas) if (a.kind !== "endgrinder") assert.ok(Math.max(Math.abs(a.box.x1 - b.middle.x), Math.abs(a.box.x2 - b.middle.x), Math.abs(a.box.z1 - b.middle.z), Math.abs(a.box.z2 - b.middle.z)) <= 8 * 16 + 2, a.name);
  // What lies hidden between two floors belongs to no room: mobs can't appear there either when it is taken for air, in the dark.
  const c = store.unpack(store.pack(b)); for (let i = 0; i < c.cells.length; i++) if (!c.cells[i]) c.cells[i] = 1; const grid = spawn.gridOf(c, f), wide = ([x, y, z]) => y + 1 < c.sy && grid.d(x, y + 1, z)?.empty !== false && c.xyz(0) && b.isAny(x, y, z);
  assert.deepEqual(spawn.check(c, f, { blocks: true, light: false }).open.filter(wide), []);
  if (site === "end") for (const [x, y, z] of spawn.landings(b, f)) assert.ok(/dirt|_stairs$|deepslate$/.test(b.get(x, y - 1, z).name), `${x},${y},${z}`);
});
test("rooms that belong together lie close, and the numbers a whole base promises are right", () => {
  const b = whole("end"), of = t => b.frame.rooms.filter(r => r.type === t), near = (a, c) => Math.min(...of(a).flatMap(p => of(c).map(q => Math.abs(p.door - q.door) + 5 * Math.abs(p.f - q.f))));
  assert.ok(near("storage", "furnace") <= 6 && near("storage", "workshop") <= 14 && near("anvil", "enchanting") <= 14 && near("crops", "trading") <= 12);
  assert.equal(of("librarians").reduce((n, r) => n + r.spots.length, 0), 42); assert.equal(of("trading").reduce((n, r) => n + r.spots.length, 0), 50); assert.equal(of("crops").length, 3);
  assert.equal(new Set(["librarians", "trading", "breeder"].flatMap(t => of(t).map(r => r.f))).size, 1, "villagers all on one floor"); assert.equal(b.entrance.y, of("breeder")[0].f * floors.PITCH + 2);
  const [hall, rest] = b.areas.filter(a => a.kind === "storage"); assert.ok(hall.box.x2 - hall.box.x1 === 31 && hall.box.z2 - hall.box.z1 === 31); assert.ok(rest.chests.length === 1 && hall.chests.length > 5);
});
test("every way a base can be turned: the middle, the feeding spot and the doors turn along, and it survives being saved", () => {
  const b = whole("end"); for (let t = 0; t < 4; t++) {
    const c = store.unpack(store.pack(b.rotated(t))); assert.ok(c.isAir(c.middle.x, c.middle.y, c.middle.z) && !c.isAir(c.middle.x, c.middle.y - 1, c.middle.z)); assert.equal(c.floors, b.floors); assert.deepEqual(c.frame, JSON.parse(JSON.stringify(b.frame)));
    const { feed } = c.areas.find(a => a.kind === "breeder"); assert.ok(c.isAir(feed.x, feed.y, feed.z) && c.isAir(feed.to.x, feed.to.y + 1, feed.to.z)); assert.equal(Math.abs(feed.x - feed.to.x) + Math.abs(feed.z - feed.to.z), 3); const seen = walk(c); for (const d of c.doors) assert.ok(seen.has([d.x, d.y, d.z].join()));
  }
});
for (const [site, turn] of [["end", 0], ["end", 3], ["sky", 1], ["underground", 2]]) test(`rooms added later to a base on floors (${site}, turned ${turn}): nothing that stands moves, all of it is safe and can be walked to`, () => {
  const conf = planner.validate({ site, rooms: planner.everything(site, [], 4) }, planner.DEFAULTS, registry); let b = planner.build(conf, registry).rotated(turn);
  for (const type of ["pumpkin", "melon", "cactus", "bedroom", "librarians", "crops", "storage", "trading"]) {
    b = store.unpack(store.pack(b)); const { bp: n } = planner.addRoom(b, { type, options: {} }, conf, registry, turn), d = ["x", "y", "z"].map(k => n.middle[k] - b.middle[k]), open = new Set(n.openings.map(String)); sound(n, type); assert.equal(n.areas.length, b.areas.length + 1);
    for (const [i, w] of b.blocks()) { const p = b.xyz(i), q = [p.x + d[0], p.y + d[1], p.z + d[2]], v = n.get(...q); if (!open.has(q.join())) assert.ok(v?.name === w.name && JSON.stringify(v.props) === JSON.stringify(w.props), `${type}: ${q} was ${w.name}, is ${v?.name}`); }
    b = n;
  }
});
test("no place left: said so, instead of a base that reaches further than allowed", () => {
  assert.throws(() => whole("end", { chunks: 1 }), /no place left/); const conf = planner.validate({ site: "sky", chunks: 2, floors: 1, rooms: [{ type: "storage" }] }, planner.DEFAULTS, registry); let b = planner.build(conf, registry);
  assert.throws(() => { for (let n = 0; n < 12; n++) b = planner.addRoom(b, { type: "crops", options: { strips: 3, plots: 3 } }, conf, registry, 0).bp; }, /no place left/);
});
test("a plan from before there were floors stays as it is, and saving it again plans nothing anew", () => {
  const old = { site: "end", rooms: [{ type: "storage", options: {} }, { type: "crops", options: {} }] }, b = planner.build(old, registry); assert.ok(!b.floors && !b.middle && !b.frame);
  const again = planner.validate({ rooms: old.rooms }, old, registry); assert.equal(again.floors, 0); assert.deepEqual(planner.known(again, registry), planner.known(old, registry)); assert.equal(planner.validate({}, planner.DEFAULTS, registry).floors, 4);
});
test("the bots start on the storage room's floor and work outward from it", async () => {
  const b = whole("end"), p = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry }); await p.survey(() => f.of("air", {})); const first = p.frontier().filter(i => p.phase(i) === 1), hub = b.middle.y - 1; assert.ok(first.some(i => b.xyz(i).y === hub)); assert.ok(first.every(i => p.group(i) !== 0 || Math.abs(b.xyz(i).y - hub) <= 3), "the tunnel on another floor comes first");
});
test("the floor to land on: made over the void, not on the ground, and glass that stands there may stay", () => {
  const b = landing.adopt(whole("end")), o = { x: 10, y: 60, z: -5 }, set = new Set(), at = (x, y, z) => ({ empty: !set.has(`${x},${y},${z}`) }), all = landing.cells(b, o); assert.equal(all.length, 49 + 24); assert.equal(landing.missing(b, o, at).length, 73); assert.equal(landing.missing(b, o, () => null), null);
  for (const c of all.slice(0, 40)) set.add(c.p.join()); assert.equal(landing.missing(b, o, at).length, 0, "most of a floor is there already"); assert.equal(landing.missing(b, o, at, true).length, 33, "but once begun it gets finished");
  const p = createProject({ id: 1, name: "t", bp: b, origin: o, registry }), i = b.at(b.middle.x, b.middle.y - 1, b.middle.z); p.look(i, f.of("glass", {}), () => f.of("air", {})); assert.equal(p.status[i], 1); p.look(i, f.of("dirt", {}), () => f.of("air", {})); assert.notEqual(p.status[i], 1);
});
test("the floor to land on: all of the floor before the rim, and rim that is in the way of it comes off first", () => {
  const b = landing.adopt(whole("end")), o = { x: 10, y: 60, z: -5 }, set = new Set(), at = (x, y, z) => ({ empty: !set.has(`${x},${y},${z}`), name: "dirt" }), all = landing.cells(b, o), m = [b.middle.x + 10, b.middle.y + 59, b.middle.z - 5], left = () => landing.missing(b, o, at, true);
  assert.ok(landing.next(left()).every(c => !c.rim)); for (const c of all) if (!c.rim) set.add(c.p.join()); assert.equal(landing.next(left()).length, 24); assert.equal(landing.over(b, o, at).length, 0);
  // As it stood live: one outer row missing, with the rim over it. And a corner that can only be laid from under the rim.
  for (const c of all) set.add(c.p.join()); for (let k = -3; k <= 3; k++) set.delete([m[0] + 3, m[1], m[2] + k].join()); assert.equal(landing.over(b, o, at).length, 9, "seven over the gap, and one beside each corner that is left"); assert.equal(landing.next(left()).length, 7);
  const p = { bp: b, origin: o, isTemp: () => true, wantAt: () => ({ name: "stone" }) }; assert.ok(landing.half(p, at)); assert.ok(!landing.half({ ...p, isTemp: () => false }, at)); assert.ok(!landing.half({ ...p, isTemp: (x, y, z) => x !== m[0], wantAt: () => ({ name: "dirt" }) }, at), "the real floor has begun");
});
for (const [gx, gz, side] of [[0, 0, ""], [-1, -1, ""], [0, 0, "e"], [0, 0, "w"], [-1, -1, "s"], [-1, -1, "n"]]) test(`one bot on four blocks of glass lays the floor to land on${side ? `, and finishes one with a row missing under its rim (${side})` : ""}, on a server that takes no clicks on hidden sides (${gx} ${gz})`, { timeout: 130000 }, async () => {
  const { buildBase } = require("./support/base"), on = (a, b) => ({ e: a === 3, w: a === -3, s: b === 3, n: b === -3 })[side], stands = [];
  if (side) for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) { if (!on(a, b) && !(a >= gx && a <= gx + 1 && b >= gz && b <= gz + 1)) stands.push([a, -1, b]); if (on(a, b)) stands.push([a, 0, b]); }
  const r = await buildBase({ rooms: [{ type: "storage" }], floors: 3, only: true, ms: 100000, glass: [gx, gz], strict: true, stands }); assert.ok(r.pad.stands, JSON.stringify(r.pad)); assert.ok(r.broken <= (side ? 8 : 0), `${r.broken} blocks were taken away again`); assert.ok([...r.low.values()][0] >= 79, "it fell");
});
test("which room comes next: one storage room and one field first, the rest of them later", () => {
  const room = (g, type, left, blocks = 300) => ({ g, type, name: type, left: new Map(Object.entries(left)), blocks }), l = [room(1, "storage", { chest: 100 }), room(2, "furnace", { furnace: 16 }), room(3, "crops", { dirt: 700 }), room(4, "crops", { dirt: 700 }), room(5, "breeder", { white_bed: 20 }), room(6, "librarians", { glass: 40 }), room(7, "trading", { glass: 40 }), room(8, "storage", { chest: 900 })];
  const order = rank(l, { ovens: false }).map(r => r.g); assert.deepEqual(order.slice(0, 2), [1, 2]); assert.ok(order.indexOf(3) < order.indexOf(5) && order.indexOf(4) > order.indexOf(7) && order.at(-1) === 8, order.join()); assert.ok(rank(l.slice(3), { storage: true, fields: 1 }).findIndex(r => r.g === 4) > 1);
});

test("built up from the starting spot: storage on the lowest floor, nothing below it over the void, and the XP farm starts beside the anvils", () => {
  for (const site of ["end", "sky"]) {
    const b = whole(site), F = b.frame.rooms, of = t => F.find(r => r.type === t); sound(b, site); assert.equal(of("storage").f, 0); assert.equal(b.middle.y, 2);
    for (let i = 0; i < b.sx * b.sz; i++) assert.ok(b.cells[i] <= 1, `${Object.values(b.xyz(i))} hangs below`);
    assert.equal(of("anvil").f, F.find(r => /grinder|mobtower/.test(r.type)).f); assert.equal(of("enchanting").f, of("anvil").f);
  }
  const both = whole("end", { grow: "both" }); sound(both, "both"); assert.ok(both.middle.y >= 2); assert.throws(() => whole("end", { grow: "sideways" }), /Build up/);
});
test("a crew brings what can be laid next: not thousands of slabs while the walls under them have no blocks, and no trip for one stack", async () => {
  const { createBoard } = require("../src/board"), b = whole("end"), p = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry }); await p.survey(() => f.of("air", {})); p.setOrder(rank(p.rooms(), {}).map(x => x.g), 11);
  const team = { carrying: new Map(Array.from({ length: 11 }, (_, k) => [k + 1, new Map()])), making: new Map() }; let t = 1e6; const board = createBoard({ project: p, team, pace: () => 1.5, now: () => t }), can = n => /^cobbled_deepslate/.test(n);
  const all = p.needs(true).reduce((m, x) => m.set(x.item, (m.get(x.item) || 0) + x.count), new Map()), sum = p.steps().reduce((m, x) => m.set(x.item, (m.get(x.item) || 0) + x.count), new Map()); assert.deepEqual([...sum].sort(), [...all].sort());
  const got = new Map(); for (let k = 1; k <= 4; k++) { const l = board.next(k, { can }); const n = l.reduce((a, x) => a + x.count, 0); assert.ok(n >= 512, `trip ${k}: ${JSON.stringify(l)}`); assert.ok(l.reduce((a, x) => a + Math.ceil(x.count / 64), 0) <= 14); team.making.set(k, new Map(l.map(x => [x.item, x.count]))); for (const x of l) got.set(x.item, (got.get(x.item) || 0) + x.count); }
  assert.ok(got.get("cobbled_deepslate") > 1000, JSON.stringify([...got])); assert.ok(got.get("cobbled_deepslate_slab") > 300);
  // One bot has all the slabs it could want with it: the next trips are for the blocks between them.
  team.making.clear(); team.carrying.get(1).set("cobbled_deepslate_slab", 1500); assert.equal(board.next(2, { can })[0].item, "cobbled_deepslate");
});
test("what has no place in the first room yet goes into the next ones", async () => {
  const b = whole("end"), p = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry }); await p.survey(() => f.of("air", {})); p.setOrder(rank(p.rooms(), {}).map(x => x.g), 4);
  const now_ = p.frontier(), more = p.further(); assert.ok(more.length > 0); assert.ok(!more.some(i => now_.includes(i))); assert.equal(p.frontier(), now_); assert.deepEqual(p.further(), more);
  const p2 = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry }); await p2.survey(() => f.of("air", {})); assert.deepEqual(p2.further(), [], "without an order everything is open already");
});
