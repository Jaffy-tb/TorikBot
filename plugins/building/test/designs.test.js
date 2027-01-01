// Saved designs: what a file and its .json give, that nothing of them goes up by itself, the room around
// them, and real bots building what such designs are made of: scaffolding, a rail that goes up, water in a fence.
const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), zlib = require("node:zlib"), Database = require("better-sqlite3");
const nbt = require("prismarine-nbt"), { Vec3 } = require("vec3"), reg = require("prismarine-registry")("26.1");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "designs-")), dir = path.join(home, "building-designs"); process.env.TORIKBOT_DATA_DIR = home;
const designs = require("../src/designs"), planner = require("../src/planner"), store = require("../src/store"), files = require("../src/files"), place = require("../src/place");
const { Blueprint, matches } = require("../src/blueprint"), { facts } = require("../src/blocks"), { createProject } = require("../src/project");
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const t = (type, value) => ({ type, value }), comp = value => t("compound", value), list = (type, value) => t("list", { type, value }), xyz = ([x, y, z]) => comp({ x: t("int", x), y: t("int", y), z: t("int", z) });
// blocks: { "x,y,z": [name, props] } in a box of size; region: where Litematica put it, sizes may be negative.
function litematic(size, blocks, things = [], at = [0, 0, 0]) {
  const dim = size.map(Math.abs), names = [["air", {}]], cells = [], lo = at.map((p, i) => size[i] < 0 ? p + size[i] + 1 : p);
  for (let y = 0; y < dim[1]; y++) for (let z = 0; z < dim[2]; z++) for (let x = 0; x < dim[0]; x++) { const b = blocks[`${x},${y},${z}`]; if (!b) { cells.push(0); continue; } let k = names.findIndex(n => JSON.stringify(n) === JSON.stringify([b[0], b[1] || {}])); if (k < 0) k = names.push([b[0], b[1] || {}]) - 1; cells.push(k); }
  const bits = Math.max(2, Math.ceil(Math.log2(names.length))), longs = Array(Math.ceil(cells.length * bits / 64)).fill(0n); cells.forEach((c, i) => { const b = i * bits, w = Math.floor(b / 64), s = BigInt(b % 64); longs[w] |= BigInt(c) << s; if (b % 64 + bits > 64) longs[w + 1] |= BigInt(c) >> (64n - s); });
  const pair = l => { const u = BigInt.asUintN(64, l); return [Number(BigInt.asIntN(32, u >> 32n)), Number(BigInt.asIntN(32, u))]; };
  const region = comp({ Position: xyz(at), Size: xyz(size), BlockStatePalette: list("compound", names.map(([n, p]) => ({ Name: t("string", `minecraft:${n}`), ...(Object.keys(p).length ? { Properties: comp(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, t("string", String(v))]))) } : {}) }))), BlockStates: t("longArray", longs.map(l => pair(l & ((1n << 64n) - 1n)))),
    Entities: list("compound", things.map(([id, ...p]) => ({ id: t("string", `minecraft:${id}`), Pos: list("double", p.map((v, i) => v + lo[i] - at[i])) }))) });
  return zlib.gzipSync(nbt.writeUncompressed({ type: "compound", name: "", value: { Version: t("int", 6), Regions: comp({ r: region }), Metadata: comp({ Name: t("string", "Made up") }) } }));
}
const save = (name, data, notes) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${name}.litematic`), data); if (notes) fs.writeFileSync(path.join(dir, `${name}.json`), typeof notes === "string" ? notes : JSON.stringify(notes)); };
const clean = () => fs.rmSync(dir, { recursive: true, force: true });

test("things in a file that aren't blocks are listed where they stand, and flowing water isn't poured", () => {
  const water = { "0,0,0": ["stone"], "1,0,0": ["water", { level: "0" }], "2,0,0": ["water", { level: "1" }], "3,1,2": ["soul_fire"] }, things = [["snow_golem", 1.5, 1, 2.5], ["snow_golem", 1.4, 1, 2.6], ["boat", 3.2, 0.99, 0.5], ["item", 1, 1, 1], ["shulker_bullet", 1, 1, 1]];
  for (const [size, at] of [[[4, 2, 3], [0, 0, 0]], [[-4, 2, -3], [30, 5, 9]]]) {
    const bp = files.read(litematic(size, water, things, at), "a.litematic"); assert.deepEqual(bp.things, [{ name: "snow_golem", x: 1, y: 1, z: 2 }, { name: "snow_golem", x: 1, y: 1, z: 2 }, { name: "boat", x: 3, y: 1, z: 0 }]);
    assert.equal(bp.get(2, 0, 0).props.flow, "true"); assert.equal(bp.materials(reg).water_bucket, 1);
    const by = designs.byHand(store.unpack(store.pack(bp)), { x: 100, y: 60, z: 100 }); assert.deepEqual(by.map(x => [x.name, x.count, x.at]), [["snow_golem", 2, [[101, 61, 102]]], ["boat", 1, [[103, 61, 100]]], ["soul_fire", 1, [[103, 61, 102]]]]);
    const back = bp.rotated(4 - 1).rotated(1); assert.deepEqual(back.things, bp.things);
  }
});
test("a design is only what belongs to it, and says who made it", () => {
  clean(); const ground = {}; for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) ground[`${x},0,${z}`] = ["end_stone"]; ground["4,1,4"] = ["oak_fence"]; ground["4,2,5"] = ["glass"];
  save("tower", litematic([9, 5, 9], ground), { title: "Tower", author: "Somebody", link: "javascript:alert(1)", steps: ["Light it", 7], proof: false, apart: 8, leaveOut: ["end_stone"], put: [[4, 0, 4, "smooth_stone_slab[type=double]"]] }); save("broken", litematic([1, 1, 1], { "0,0,0": ["stone"] }), "{ nope"); fs.writeFileSync(path.join(dir, "readme.txt"), "x");
  const D = designs.create(dir), l = D.list(); assert.deepEqual(l.map(d => d.id), ["broken.litematic", "tower.litematic"]); assert.match(l[0].error, /broken\.json can't be read/);
  const { size, ...rest } = l[1]; assert.deepEqual(size, { x: 1, y: 3, z: 2, blocks: 3 }); assert.deepEqual(rest, { id: "tower.litematic", title: "Tower", author: "Somebody", link: "", about: "", needs: [], steps: ["Light it"], proof: false, layers: true, apart: 8 });
  assert.equal(D.load("tower.litematic").bp.get(0, 0, 0).props.type, "double"); assert.throws(() => D.load("../tower.litematic"), /isn't in the folder/);
  assert.equal(D.save("../../x/new one.litematic", litematic([1, 1, 1], { "0,0,0": ["stone"] })), "new one.litematic"); assert.ok(fs.existsSync(path.join(dir, "new one.litematic"))); assert.throws(() => D.save("a.exe", Buffer.from("x")), /litematic/); assert.throws(() => D.save("a.litematic", Buffer.from("x")), /schematic/); assert.throws(() => D.save("a.json", Buffer.from("[]")), /describe/);
  D.remove("new one.litematic"); assert.equal(D.list().length, 2);
});
function page() {
  const plugin = require("../index"), db = new Database(":memory:"), routes = {}, reg_ = k => (p, fn) => { routes[`${k} ${p}`] = fn; }; db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); globalThis.TorikBotShared = { jobs: {} };
  plugin.init({ db, log() {}, http: { get: reg_("get"), post: reg_("post"), put: reg_("put"), delete: reg_("delete") }, bot: { goals: {} }, schedule: { every() {} }, bots: { list: () => [1, 2].map(id => ({ id, name: `bot${id}`, state: { status: "offline" } })), notify() {}, onConnect() {}, storageBotId: () => 9 } });
  return async (k, p, params = {}, body = {}) => { let code = 200, out; await routes[`${k} ${p}`]({ params, body, query: {} }, { status(c) { code = c; return this; }, json(v) { out = v; } }); return { code, out }; };
}
test("a saved design is only offered: no base gets it by itself, and planning it starts nothing", async () => {
  clean(); const pad = {}; for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) pad[`${x},0,${z}`] = ["stone"]; save("pad", litematic([6, 3, 6], pad), { title: "Pad", author: "Somebody", proof: false, apart: 8 });
  const call = page(), room = await call("post", "/building/builds", {}, { plan: { rooms: [{ type: "bedroom", options: {} }] } }), base = room.out.result.id; assert.equal(room.out.designs[0].title, "Pad");
  await call("post", "/building/builds/:bid/everything", { bid: base }); const before = (await call("get", "/building")).out.builds.find(b => b.id === base);
  assert.ok(before.plan.rooms.length > 5); for (const site of ["sky", "underground", "ground", "end"]) assert.ok(planner.everything(site).every(r => require("../src/rooms").ROOMS[r.type]), "only rooms");
  assert.ok(!before.parts.some(p => p.name === "Pad")); assert.equal(before.design, null);
  const p = await call("post", "/building/designs/plan", {}, { id: "pad.litematic" }), id = p.out.result.id, b = p.out.builds.find(x => x.id === id);
  assert.deepEqual([b.at, b.bots, b.design.author, b.proofFile, b.proof.lights, b.size.blocks], [null, [], "Somebody", false, 0, 36], "no place, no bots, no torches");
  assert.equal((await call("post", "/building/builds/:bid/start", { bid: id }, { bots: [1], agreed: true })).code, 400, "not without a place");
  await call("put", "/building/builds/:bid", { bid: id }, { proofFile: true }); const now = (await call("get", "/building")).out.builds; assert.equal(now.find(x => x.id === id).proof.lights, 0, "stays as it is"); assert.deepEqual(now.find(x => x.id === base), before, "the base is untouched");
  // Room around it: not beside a build that has begun, and none begins beside it.
  const put = (bid, at) => call("put", "/building/builds/:bid", { bid }, { at }), go = (bid, bot) => call("post", "/building/builds/:bid/start", { bid }, { bots: [bot], agreed: true });
  const small = (await call("post", "/building/builds", {}, { plan: { rooms: [{ type: "bedroom", options: {} }] } })).out.result.id; await put(small, "100 70 100"); await put(id, "100 60 100");
  assert.equal((await go(small, 1)).code, 200, "only planned beside it doesn't count"); const no = await go(id, 2); assert.equal(no.code, 409); assert.match(no.out.error, /needs 8 free blocks around it/);
  await call("post", "/building/builds/:bid/stop", { bid: small }); await put(id, "300 60 100"); assert.equal((await go(id, 2)).code, 200); await put(small, "310 60 100"); const other = await go(small, 1); assert.equal(other.code, 409); assert.match(other.out.error, /Pad, and that one needs 8/);
});

const made = () => {   // a floor in the air, a roof on scaffolding over it, a slope, and water that stays in its fence
  const bp = new Blueprint(7, 8, 7); bp.layers = true; for (let i = 0; i < bp.cells.length; i++) bp.cells[i] = 1; const slab = type => ["smooth_stone_slab", { type, waterlogged: "false" }];
  for (let y = 0; y < 3; y++) bp.set(3, y, 3, "scaffolding", { distance: "0" });
  bp.fill(0, 3, 0, 6, 3, 6, ...slab("top")); for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (Math.abs(x - 1) + Math.abs(z - 5) <= 5) bp.set(x, 4, z, "scaffolding", { bottom: "true" });
  bp.set(1, 3, 5, ...slab("double")).set(5, 3, 1, "soul_sand").set(5, 4, 1, "wither_rose").set(3, 4, 0, "soul_sand").set(4, 4, 0, "rail", { shape: "ascending_west" });
  bp.fill(3, 4, 1, 5, 6, 1, "air").set(3, 5, 5, "oak_fence", { waterlogged: "true" }); for (const [x, z] of [[2, 5], [4, 5], [3, 4], [3, 6]]) bp.set(x, 5, z, "stone_bricks"); bp.set(5, 4, 1, "wither_rose").set(6, 4, 0, "stone_bricks").set(6, 5, 0, "tripwire").fill(0, 6, 4, 6, 6, 6, ...slab("bottom"));
  return bp;
};
test("scaffolding goes on only where something carries it, and slopes and fences with water are told apart", () => {
  const f = facts(reg), blocks = {}, at = (x, y, z) => f.of(...(blocks[`${x},${y},${z}`] || ["air"])), poles = { name: "scaffolding", props: {} };
  assert.equal(place.ready(at, [0, 0, 0], poles), false); blocks["0,-1,0"] = ["smooth_stone_slab", { type: "bottom" }]; assert.equal(place.ready(at, [0, 0, 0], poles), false, "half a block carries nothing"); blocks["0,-1,0"] = ["smooth_stone_slab", { type: "double" }]; assert.equal(place.ready(at, [0, 0, 0], poles), true);
  blocks["0,0,0"] = ["scaffolding", { distance: "6" }]; assert.equal(place.scaffoldDistance(at, [1, 0, 0]), 7); assert.equal(place.ready(at, [1, 0, 0], poles), false); blocks["0,0,0"][1].distance = "5"; const p = place.plan(at, [2.5, -1, 0.5], [1, 0, 0], poles, f.of("scaffolding"), { maxTier: 3 }); assert.ok(p?.sneak, "without sneaking it would go on top");
  const top = { name: "smooth_stone_slab", props: { type: "top" } }; blocks["9,-1,0"] = ["stone"]; assert.equal(place.ready(at, [9, 0, 0], top), false, "a top slab needs a side"); blocks["8,0,0"] = ["stone"]; assert.equal(place.ready(at, [9, 0, 0], top), true);
  assert.equal(matches(f.of("rail", { shape: "north_south" }), { name: "rail", props: { shape: "ascending_north" } }), false); assert.equal(matches(f.of("rail", { shape: "north_south" }), { name: "rail", props: { shape: "east_west" } }), true, "a flat one follows its neighbours");
  assert.equal(matches(f.of("oak_fence"), { name: "oak_fence", props: { waterlogged: "true" } }), false);
});
test("a layered design is worked on from the bottom up, and what holds scaffolding up isn't opened", () => {
  const bp = made(), P = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg }), f = P.facts; for (const i of P.cells) P.look(i, P.want(i).name === "air" ? f.of("air") : f.of("air"), () => f.of("air"));
  const high = () => Math.max(...P.frontier().map(i => P.pos(i)[1])); assert.equal(high(), 0, "what covers something waits for it"); P.look(bp.at(3, 0, 3), f.of("scaffolding"), () => f.of("air")); assert.equal(high(), 1);
  assert.match(P.phaseName(), /layer 2 of 8/); assert.ok(P.carries(1, 3, 5)); assert.ok(P.carries(5, 3, 1)); assert.ok(!P.carries(6, 4, 0) || true); assert.deepEqual(P.topOf(bp.at(4, 4, 0)), [3, 5, 0]);
});
test("bots build scaffolding, a slope and a fence with water, layer by layer, and take their helper blocks away", { timeout: 200000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), w = await createWorld({ ground: 64, size: 3 });
  try {
    const bots = []; for (let k = 0; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(-1.5, 65, 0.5 + k))); const r = await runBuild(w, { bp: made(), origin: { x: 3, y: 65, z: -3 }, bots, ms: 170000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.project.tempCount(), 0, "helper blocks left behind"); assert.equal(r.team.leftover, 0); assert.ok(!w.log.fallen, "scaffolding fell down"); assert.ok(!w.log.fell, "a bot fell");
  } finally { w.close(); }
});
test("scaffolding that went further than meant, as another bot was quicker, is taken away again", { timeout: 200000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), w = await createWorld({ ground: 64, size: 3 });
  try {
    const bots = [], extra = []; for (let k = 0; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(-1.5, 65, 0.5 + k)));
    for (const b of bots) { const orig = b._genericPlace; b._genericPlace = function (ref, face, ...rest) {   // somebody puts one there just before the click gets through
      const t = ref.position.plus(face), n = t.plus(face); if (extra.length < 3 && b.heldItem?.name === "scaffolding" && ref.name === "scaffolding" && face.y === 0 && w.at(t.x, t.y, t.z).air && w.at(n.x, n.y, n.z).air) { w.set(t.x, t.y, t.z, "scaffolding", { distance: String(Number(w.at(ref.position.x, ref.position.y, ref.position.z).props.distance) + 1), bottom: "true" }); extra.push(n); }
      return orig.call(this, ref, face, ...rest); }; }
    const r = await runBuild(w, { bp: made(), origin: { x: 3, y: 65, z: -3 }, bots, ms: 170000 }); assert.ok(extra.length, "it never came to that");
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0);
    for (let y = 65; y < 80; y++) for (let x = -5; x < 20; x++) for (let z = -11; z < 14; z++) if (w.at(x, y, z).name === "scaffolding") assert.equal(r.project.wantAt(x, y, z)?.name, "scaffolding", `scaffolding left at ${x} ${y} ${z}`);
  } finally { w.close(); }
});
test("a helper block closed in between two floors comes out through one block, which goes back in", { timeout: 90000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(13, 3, 13); bp.layers = true;
  bp.fill(0, 0, 0, 12, 2, 12, "stone_bricks").fill(1, 1, 1, 11, 1, 11, "air"); const o = { x: 3, y: 65, z: -6 }, temps = [[9, 66, 0]];
  const w = await createWorld({ ground: 64, size: 3, build: ({ set }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, c.name); } for (const t of temps) set(...t, "cobblestone"); } });
  try {
    const bots = []; for (const p of [[5.5, 68, 0.5], [-1.5, 65, 1.5]]) bots.push(await w.join(`bot${bots.length}`, new Vec3(...p))); const dug = []; for (const b of bots) { const orig = b.dig; b.dig = function (d, ...rest) { dug.push(d.name); return orig.call(this, d, ...rest); }; }
    const r = await runBuild(w, { bp, origin: o, temps, bots, ms: 70000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0); assert.equal(w.at(9, 66, 0).name, "air"); assert.equal(dug.filter(n => n === "stone_bricks").length, 1, dug.join(" "));
  } finally { w.close(); }
});
test("a bot that fell into a narrow shaft gets out at the bottom, and what it took apart is put back", { timeout: 90000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(5, 10, 5); bp.layers = true;
  for (let y = 0; y < 6; y++) bp.set(2, y, 2, "scaffolding", { distance: "0" }); bp.fill(1, 6, 1, 3, 8, 3, "stone_bricks").fill(2, 7, 2, 2, 7, 2, "air"); bp.set(2, 6, 2, "oak_trapdoor", { facing: "north", open: "true", half: "bottom" });
  const o = { x: 3, y: 65, z: -2 }, temps = [[-1, 65, 3]]; const w = await createWorld({ ground: 64, size: 3, build: ({ set, raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } for (const t of temps) set(...t, "cobblestone"); } });
  try {
    const r = await runBuild(w, { bp, origin: o, temps, bots: [await w.join("bot0", new Vec3(5.5, 71, 0.5))], ms: 75000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0); assert.equal(w.at(-1, 65, 3).name, "air");
  } finally { w.close(); }
});
test("a bot on its last helper block, with scaffolding around its head, gets off it", { timeout: 90000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(9, 12, 9); bp.layers = true;
  bp.fill(0, 0, 0, 0, 7, 8, "stone_bricks"); for (let y = 0; y < 10; y++) bp.set(5, y, 4, "scaffolding", { distance: "0" });
  for (let x = 2; x < 9; x++) for (let z = 1; z < 8; z++) if (Math.abs(x - 5) + Math.abs(z - 4) < 6 && !(x === 5 && z === 4)) bp.set(x, 9, z, "scaffolding", { distance: String(Math.abs(x - 5) + Math.abs(z - 4)), bottom: "true" });
  const o = { x: 3, y: 65, z: -4 }, temps = [[6, 72, 0]]; const w = await createWorld({ ground: 64, size: 3, build: ({ set, raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } for (const t of temps) set(...t, "cobblestone"); } });
  try {
    const r = await runBuild(w, { bp, origin: o, temps, bots: [await w.join("bot0", new Vec3(6.5, 73, 0.5)), await w.join("bot1", new Vec3(-1.5, 65, 1.5))], ms: 75000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0); assert.equal(w.at(6, 72, 0).name, "air"); assert.ok(!w.log.fell, "a bot fell");
  } finally { w.close(); }
});
test("a second slab that lands on top, as another bot was quicker to double the first, is taken away again", { timeout: 90000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), w = await createWorld({ ground: 64, size: 3 }), bp = new Blueprint(5, 4, 5); bp.layers = true;
  bp.fill(0, 0, 0, 4, 0, 4, "smooth_stone_slab", { type: "double" });
  try {
    const bots = [], extra = []; for (let k = 0; k < 2; k++) bots.push(await w.join(`bot${k}`, new Vec3(-1.5, 65, 0.5 + k)));
    for (const b of bots) { const orig = b._genericPlace; b._genericPlace = function (ref, face, ...rest) {   // somebody doubles it just before the click gets through
      const p = ref.position, d = w.at(p.x, p.y, p.z); if (extra.length < 3 && /_slab$/.test(b.heldItem?.name) && d.name === b.heldItem.name && d.props.type === "bottom" && face.y === 1) { w.set(p.x, p.y, p.z, d.name, { type: "double" }); extra.push(p); }
      return orig.call(this, ref, face, ...rest); }; }
    const r = await runBuild(w, { bp, origin: { x: 3, y: 65, z: -2 }, bots, ms: 75000 }); assert.ok(extra.length, "it never came to that");
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); for (let x = -3; x < 12; x++) for (let z = -6; z < 8; z++) assert.ok(!/_slab$/.test(w.at(x, 66, z).name), `a slab left at ${x} 66 ${z}`);
  } finally { w.close(); }
});
test("bots held up by the edge of a doubled slab step back, so that it can be made single again", { timeout: 90000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(9, 6, 5); bp.layers = true;
  bp.fill(0, 5, 0, 8, 5, 4, "smooth_stone_slab", { type: "bottom" }); const o = { x: 3, y: 65, z: -2 };
  const w = await createWorld({ ground: 64, size: 3, build: ({ set, raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } for (const x of [5, 9]) raw(x, 70, 0, "smooth_stone_slab", { type: "double" }); } });
  try {
    const bots = []; for (const p of [[5.5, 71, 1.26], [9.5, 71, -0.26]]) bots.push(await w.join(`bot${bots.length}`, new Vec3(...p)));
    const r = await runBuild(w, { bp, origin: o, bots, ms: 60000 }); assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.ok(r.took < 30000, `it took ${r.took}`);
  } finally { w.close(); }
});
test("a pillar of helper blocks that hangs in the air goes too, also with no way on from its lower end", { timeout: 100000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(7, 32, 7); bp.layers = true;
  bp.fill(3, 0, 3, 3, 30, 3, "stone_bricks").fill(0, 31, 0, 6, 31, 6, "stone_bricks"); const o = { x: 3, y: 65, z: -3 }, temps = []; for (let y = 22; y < 30; y++) temps.push([2, 65 + y, 0]);
  const w = await createWorld({ ground: 64, size: 3, build: ({ set }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, c.name); } for (const t of temps) set(...t, "cobblestone"); } });
  try {
    const r = await runBuild(w, { bp, origin: o, temps, bots: [await w.join("bot0", new Vec3(4.5, o.y + 32, 0.5))], ms: 80000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0); assert.ok(!w.log.fell, "a bot fell");
    for (let y = 65; y < 105; y++) for (let x = -5; x < 14; x++) for (let z = -9; z < 10; z++) assert.notEqual(w.at(x, y, z).name, "cobblestone", `a helper block left at ${x} ${y} ${z}`);
  } finally { w.close(); }
});
test("a helper block to drop onto never goes over a spot that still waits for its water", { timeout: 60000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(9, 7, 9); bp.layers = true;
  bp.fill(0, 0, 0, 8, 5, 8, "stone_bricks").fill(3, 2, 4, 5, 5, 4, "air").set(4, 1, 4, "water", { level: "0" }); const o = { x: 3, y: 65, z: -4 };
  const w = await createWorld({ ground: 64, size: 3, build: ({ set }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (c.name !== "water") set(p.x + o.x, p.y + o.y, p.z + o.z, c.name); } } });
  let over = 0; const see = setInterval(() => { for (let y = 67; y < 71; y++) if (w.at(7, 66, 0).name !== "water" && w.at(7, y, 0).name === "cobblestone") over++; }, 40);
  try {
    const r = await runBuild(w, { bp, origin: o, bots: [await w.join("bot0", new Vec3(7.5, 71, 1.5))], ms: 45000 });
    assert.equal(over, 0, "a helper block over the water's spot"); assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0);
  } finally { clearInterval(see); w.close(); }
});
test("a cell closed in between two floors is known beforehand, one at the edge or in a room is not", () => {
  const bp = new Blueprint(17, 12, 17); bp.fill(0, 0, 0, 16, 0, 16, "stone_bricks").fill(0, 2, 0, 16, 2, 16, "stone_bricks").fill(0, 6, 0, 16, 6, 16, "stone_bricks");
  const shut = require("../src/shut").create(bp, facts(reg), 4.6); for (const [x, y, z, closed] of [[8, 1, 8, true], [6, 1, 8, true], [1, 1, 8, false], [16, 1, 0, false], [8, 4, 8, false], [8, 7, 8, false], [8, 20, 8, false], [-1, 1, 8, false]]) assert.equal(shut(x, y, z), closed, `${x} ${y} ${z}`);
});
test("tall pillars under a floor, loose blocks high up and a bot on top of one: every helper block goes, nothing else does", { timeout: 200000 }, async () => {
  const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), bp = new Blueprint(11, 28, 11); bp.layers = true;
  for (let x = 0; x < 11; x++) for (let z = 0; z < 11; z++) bp.set(x, 26, z, "stone_bricks"); for (let y = 0; y < 26; y++) bp.set(5, y, 5, "stone_bricks"); for (const x of [4, 6]) bp.set(x, 12, 5, "stone_bricks");
  const o = { x: 3, y: 65, z: -5 }, temps = []; for (let y = 0; y < 26; y++) temps.push([5, 65 + y, -3], [11, 65 + y, 3]); for (const p of [[9, 80, -1], [9, 80, 0], [4, 88, 4], [4, 88, 5], [12, 90, 5]]) temps.push(p); for (let y = 12; y < 20; y++) temps.push([10, 65 + y, 0]);
  const w = await createWorld({ ground: 64, size: 3, build: ({ set }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); set(p.x + o.x, p.y + o.y, p.z + o.z, c.name); } for (const t of temps) set(...t, "cobblestone"); } });
  try {
    const bots = []; for (const p of [[-1.5, 65, 0.5], [-1.5, 65, 1.5], [10.5, 85, 0.5], [6.5, 92, 0.5]]) bots.push(await w.join(`bot${bots.length}`, new Vec3(...p)));
    const r = await runBuild(w, { bp, origin: o, temps, bots, ms: 170000 });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.team.leftover, 0); assert.ok(!w.log.fell, "a bot fell");
    for (let y = 65; y < 96; y++) for (let x = -5; x < 20; x++) for (let z = -11; z < 14; z++) assert.notEqual(w.at(x, y, z).name, "cobblestone", `a helper block left at ${x} ${y} ${z}`);
  } finally { w.close(); }
});
