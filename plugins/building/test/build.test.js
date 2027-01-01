// Real bots building small things on a small Minecraft server that runs inside the test.
// Each takes up to a minute or two. One at a time: node --test --test-name-pattern="in the sky" test/build.test.js
const test = require("node:test"), assert = require("node:assert");
const { createWorld } = require("./support/world"), { runBuild } = require("./support/build");
const { build } = require("../src/planner"), { Blueprint } = require("../src/blueprint");
const { facts } = require("../src/blocks"), world = require("../src/world"), { Vec3 } = require("vec3");

// The way in is at x 5 in the sky: at 2 (and 32) a rounding error lets a bot walk into a block and drop through it.
async function run({ site = "ground", rooms, bp, bots = 2, at = [2, 65, -3], ...more }) {
  const w = await createWorld({ ground: /sky|end/.test(site) ? null : 64, size: 4, build: ({ set }) => { if (/sky|end/.test(site)) for (let x = 0; x <= 3; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); } });
  try {
    const plan = bp || build({ site, rooms: rooms.map(r => typeof r === "string" ? { type: r } : r), proof: "both" }, w.registry), e = plan.entrance, y = site === "ground" ? 65 : 64;
    const far = /sky|end/.test(site) ? 4 : 0, origin = bp ? { x: at[0], y: at[1], z: at[2] } : { x: 1 + far - e.x, y: y - (e.y - 1), z: -e.z }, list = [];
    for (let k = 0; k < bots; k++) list.push(await w.join(`bot${k}`, new Vec3(far - 1.5, 65, 0.5 + (k % 3) - 1)));
    return { ...await runBuild(w, { bp: plan, origin, bots: list, ms: 170000, ...more }), log: w.log, world: w, origin };
  } finally { w.close(); }
}
const right = r => { assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), "not finished in time"); assert.equal(r.project.tempCount(), 0, "helper blocks left behind"); assert.ok(!r.log.fell, "a bot fell"); };
const small = (floor = "stone_bricks") => { const bp = new Blueprint(5, 6, 5); bp.fill(0, 0, 0, 4, 0, 4, floor).fill(0, 1, 0, 4, 5, 0, "oak_planks").set(2, 1, 2, "chest", { facing: "north", type: "single" }).set(2, 3, 1, "wall_torch", { facing: "south" }).set(4, 1, 4, "oak_stairs", { facing: "west", half: "bottom", shape: "straight" }); return bp; };

test("a bedroom on the ground, two bots", { timeout: 200000 }, async () => right(await run({ rooms: ["bedroom"] })));
test("a bedroom in the sky, three bots", { timeout: 200000 }, async () => right(await run({ rooms: ["bedroom"], site: "sky", bots: 3 })));
// Field, fence and beds under a low ceiling: soil goes in with the floor, and bots leave through the gates, which end up shut.
for (const beds of [9, 15]) test(`the breeding room in the End with ${beds} beds, five bots`, { timeout: 260000 }, async () => right(await run({ rooms: [{ type: "breeder", options: { beds } }], site: "end", bots: 5, ms: 230000 })));
test("a schematic without a plan of its own", { timeout: 200000 }, async () => right(await run({ bp: small() })));
test("nothing goes up without materials, and it says what is missing", { timeout: 60000 }, async () => {
  const r = await run({ bp: small(), ms: 12000, stockOf: n => /planks/.test(n) ? 0 : 1000 });
  assert.ok(!r.project.finished()); assert.ok(r.views.some(v => /plank/.test(JSON.stringify(v))), JSON.stringify(r.views));
});
// They ran from one end to the other for single blocks. Every bot takes a part of it and stays until that is done.
test("each bot keeps to its own part of a big floor until that is done", { timeout: 100000 }, async () => {
  const bp = new Blueprint(48, 1, 6); bp.fill(0, 0, 0, 47, 0, 5, "stone_bricks"); const ends = [], keys = new Map(), on = new Map();
  const track = { begin: (id, { key }) => { on.set(id, key); if (/^room/.test(key)) (keys.get(id) || keys.set(id, []).get(id)).push(key); }, end: (id, why) => ends.push([on.get(id), why]), pause: (id, why) => ends.push([on.get(id), why]) };
  const r = await run({ bp, bots: 3, ms: 80000, track }); right(r); const first = [...keys.values()].map(l => l[0]);
  assert.ok(new Set(first).size >= 2, `all at the same part: ${first}`); for (const l of keys.values()) { const parts = l.filter((k, n) => k !== l[n - 1]); assert.ok(parts.length <= 3, `ran about: ${parts}`); }
  assert.ok(ends.filter(([k, why]) => /^room/.test(k) && why === "noway").length <= 1, JSON.stringify(ends));
});
// They harvest and sow, people open the trapdoors and swap the job blocks: a bot that puts that right is only in the way.
test("a finished room for villagers is theirs: nobody walks in and nothing in it is changed", { timeout: 150000 }, async () => {
  const reg = require("prismarine-registry")("26.1"), bp = build({ site: "end", rooms: ["breeder", "trading", "bedroom"].map(type => ({ type, options: type === "breeder" ? { crop: "wheat" } : {} })), proof: "both" }, reg), g = type => bp.areas.findIndex(a => a.kind === type) + 1, e = bp.entrance, o = { x: 5 - e.x, y: 65 - e.y, z: -e.z };
  const as = new Map(), left = new Map(), away = { wheat: 6, lectern: 1, farmland: 2 }, box = k => { const b = bp.areas[g(k) - 1].box; return { x1: b.x1 + o.x, x2: b.x2 + o.x, y1: b.y1 + o.y, y2: b.y2 + o.y, z1: b.z1 + o.z, z2: b.z2 + o.z }; };
  const w = await createWorld({ ground: null, size: 5, build: ({ set }) => {
    for (let x = 0; x <= 3; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone");
    for (const [i, b] of bp.blocks()) { if (b.name === "air") continue; const p = bp.xyz(i), at = [p.x + o.x, p.y + o.y, p.z + o.z], room = bp.group[i]; if (room === g("bedroom") && /bed$|torch|chest/.test(b.name)) continue;
      let is = [b.name, b.props]; if (room === g("breeder") || room === g("trading")) { if (/_trapdoor$/.test(b.name) && left.size < 3) is = [b.name, { ...b.props, open: "true" }]; else if (away[b.name] > 0) { away[b.name]--; is = b.name === "farmland" ? ["dirt", {}] : null; } if (!is || is[0] !== b.name || is[1] !== b.props) left.set(at.join(), is ? is[0] : "air"); }
      if (is) { set(...at, ...is); as.set(at.join(), is[0]); } }
  } });
  try {
    const rooms = [box("breeder"), box("trading")], inside = p => rooms.some(b => p.x > b.x1 && p.x < b.x2 + 1 && p.z > b.z1 && p.z < b.z2 + 1 && p.y >= b.y1 && p.y < b.y2), b = rooms[0], bots = [await w.join("bot0", new Vec3((b.x1 + b.x2 + 1) / 2, 65, bp.doors[g("breeder") - 1].z + o.z < (b.z1 + b.z2) / 2 ? b.z1 + 2.5 : b.z2 - 1.5))];
    assert.ok(inside(bots[0].entity.position)); for (let k = 1; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(2.5, 65, k - 0.5)));
    let out = false; const went = [], look = setInterval(() => { bots.forEach((x, k) => { const p = x.entity?.position; if (!p) return; if (!inside(p)) { if (!k) out = true; } else if (k || out) went.push(`${x.username} ${p}`); }); }, 50);
    let r; try { r = await runBuild(w, { bp, origin: o, bots, ms: 100000, given: [g("breeder"), g("trading")] }); } finally { clearInterval(look); }
    assert.ok(r.project.finished(), "not finished in time"); assert.ok(out, "still in the villagers' room"); assert.deepEqual(went, []); assert.ok(left.size >= 9, `${left.size}`);
    for (const [k, name] of left) assert.equal(w.at(...k.split(",").map(Number)).name, name, k); assert.ok(![...left.keys()].some(k => w.log.dug.includes(k)));
  } finally { w.close(); }
});
// The bots started on heaps of them and left the rest standing, for as long as anything near was missing.
test("without materials, the helper blocks go meanwhile, and no heap stays half done", { timeout: 90000 }, async () => {
  const temps = []; for (let k = 0; k < 12; k++) for (let y = 65; y < 66 + k % 4; y++) temps.push([-4 - 2 * (k % 4), y, -6 + 5 * Math.floor(k / 4)]);
  const w = await createWorld({ ground: 64, size: 4, build: ({ set }) => { for (const t of temps) set(...t, "dirt"); } });
  try {
    const bots = []; for (let k = 0; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(-1.5, 65, 0.5 + k)));
    const r = await runBuild(w, { bp: small(), origin: { x: 2, y: 65, z: -3 }, bots, temps, ms: 40000, stockOf: () => 0 });
    assert.ok(!r.project.finished()); assert.deepEqual(temps.filter(t => !w.at(...t).air), []);
  } finally { w.close(); }
});
test("what storage lacks is crafted, or gathered by a bot of the build", { timeout: 120000 }, async () => {
  let made = 0, asked = 0, dug = null; const orders = new Map();
  const crafting = { request: (item, n) => { if (!/planks/.test(item)) throw new Error("no recipe"); asked++; orders.set("a", { status: "crafting", message: "crafting" }); setTimeout(() => { made = n; orders.get("a").status = "done"; }, 2000); return { id: "a" }; }, orderStatus: id => orders.get(id) };
  const w = await createWorld({ ground: 64, size: 4, build() {} });
  const gathering = { canGather: n => n === "cobblestone", cancelCollect() {}, collect: async (id, { item, count }) => { dug = item; await new Promise(r => setTimeout(r, 1000)); return { got: w.give(`bot${id - 1}`, item, count) }; } };
  try {
    const bots = [await w.join("bot0", new Vec3(-1.5, 65, 0.5)), await w.join("bot1", new Vec3(-1.5, 65, 1.5))];
    right({ ...await runBuild(w, { bp: small("cobblestone"), origin: { x: 2, y: 65, z: -3 }, bots, ms: 100000, stockOf: n => /planks/.test(n) ? made : n === "cobblestone" ? 0 : 1000, others: { crafting, gathering } }), log: w.log });
    assert.equal(asked, 1); assert.equal(dug, "cobblestone");
  } finally { w.close(); }
});
test("what a player puts down right beside the bots while they build stays", { timeout: 100000 }, async () => {
  const w = await createWorld({ ground: 64, size: 4, build() {} }), bp = small(), path = [3, 4, 5].map(x => [x, 65, bp.sz - 1]); let done = false;
  try {
    const bots = [await w.join("bot0", new Vec3(-1.5, 65, 0.5)), await w.join("bot1", new Vec3(-1.5, 65, 1.5))]; for (const b of bots) b.players.visitor = { username: "visitor", entity: { position: new Vec3(4.5, 65, bp.sz + 0.5) } };
    const lay = setTimeout(() => { for (const p of path) w.set(...p, "cobblestone", {}); done = true; }, 3000);
    const r = await runBuild(w, { bp, origin: { x: 2, y: 65, z: -3 }, bots, before: { cols: [], had: [] }, ms: 90000 }); clearTimeout(lay); assert.ok(done); assert.ok(r.project.finished()); const at = r.project.viewOf(bots[0]); assert.equal(await r.project.strays(at), 0); assert.equal(r.project.tempCount(), 0);
    for (const p of path) assert.equal(w.at(...p).name, "cobblestone"); const l = (await r.project.extras(at)).list; assert.ok(path.every(p => l.find(x => String(x.at) === String(p))?.whose === "others"), JSON.stringify(l));
  } finally { w.close(); }
});
// The spot a click goes to and the spot the block lands in aren't always the same.
test("a block of the bots that lands beside where it was meant to go is taken away again", { timeout: 100000 }, async () => {
  const w = await createWorld({ ground: 64, size: 4, build() {} }), bp = small(), stray = []; let n = 0;
  try {
    const bots = [await w.join("bot0", new Vec3(-1.5, 65, 0.5))], look = setInterval(() => {
      const p = bots[0].entity?.position, h = bots[0].heldItem?.name; if (!p || !h || w.log.placed <= n || stray.length >= 3 || !/^cobbled|slab$|planks$/.test(h)) return;
      const t = [-3, -4, -5].flatMap(x => [-2, -1, 0, 1, 2].map(z => [x, 65, Math.floor(p.z) + z])).find(q => Math.hypot(q[0] - p.x, q[2] - p.z) < 5 && w.at(...q).name === "air"); if (!t) return; n = w.log.placed + 5; stray.push([...t, h]); w.set(...t, h, {});
    }, 60);
    let r; try { r = await runBuild(w, { bp, origin: { x: 0, y: 65, z: -5 }, bots, before: { cols: [], had: [], over: true }, ms: 90000 }); } finally { clearInterval(look); }
    assert.ok(stray.length, "one landed there"); assert.ok(r.project.finished()); for (const [x, y, z, h] of stray) assert.equal(w.at(x, y, z).name, "air", h);
  } finally { w.close(); }
});
test("a waiting bot that stands a hair's breadth in the spot of the next block steps into the middle of its own", { timeout: 60000 }, async () => {
  const w = await createWorld({ ground: 64, size: 4, build() {} }), { Blueprint } = require("../src/blueprint"), bp = new Blueprint(1, 1, 1); bp.set(0, 0, 0, "ender_chest", { facing: "north" });
  try {
    const bots = [await w.join("bot0", new Vec3(7.5, 65, 7.5)), await w.join("bot1", new Vec3(4.74, 65, 6.79))]; w.give("bot0", "ender_chest", 1); for (const b of bots) for (const [n, c] of [["cobblestone", 128], ["diamond_pickaxe", 1], ["diamond_shovel", 1]]) w.give(b.username, n, c);
    const r = await runBuild(w, { bp, origin: { x: 5, y: 65, z: 7 }, bots, stockOf: () => 0, ms: 30000 }); assert.ok(r.project.finished(), JSON.stringify(r.views)); assert.equal(w.at(5, 65, 7).name, "ender_chest");
  } finally { w.close(); }
});
test("somebody else's block is left alone and reported", { timeout: 100000 }, async () => {
  const w = await createWorld({ ground: 64, size: 3, build: ({ set }) => set(4, 66, -1, "gold_block") });
  try {
    const bot = await w.join("bot0", new Vec3(-1.5, 65, 0.5)), r = await runBuild(w, { bp: small(), origin: { x: 2, y: 65, z: -3 }, bots: [bot], ms: 90000 });
    assert.equal(w.at(4, 66, -1).name, "gold_block"); assert.match(JSON.stringify(r.project.progress().problems), /gold block is in the way/);
  } finally { w.close(); }
});
test("carries on after a restart, helper blocks included", { timeout: 200000 }, async () => {
  const w = await createWorld({ ground: null, size: 4, build: ({ set }) => { for (let x = 0; x <= 3; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); } });
  try {
    const bp = build({ site: "sky", rooms: [{ type: "bedroom" }], proof: "both" }, w.registry), e = bp.entrance, origin = { x: 5 - e.x, y: 64 - (e.y - 1), z: -e.z }, bots = [];
    for (let k = 0; k < 2; k++) bots.push(await w.join(`bot${k}`, new Vec3(2.5, 65, k + 0.5)));
    const first = await runBuild(w, { bp, origin, bots, ms: 35000 }); assert.ok(!first.project.finished());
    right({ ...await runBuild(w, { bp, origin, bots, ms: 140000, temps: first.project.tempList() }), log: w.log });
  } finally { w.close(); }
});
test("only lights in a room that is there already", { timeout: 100000 }, async () => {
  const w = await createWorld({ ground: 64, size: 4, build: ({ set }) => { for (let x = 2; x <= 14; x++) for (let z = -6; z <= 6; z++) { set(x, 69, z, "stone_bricks"); if (x === 2 || x === 14 || z === -6 || z === 6) for (let y = 65; y < 69; y++) if (!(x === 2 && z === 0 && y < 67)) set(x, y, z, "stone_bricks"); } } });
  try {
    const bot = await w.join("bot0", new Vec3(-1.5, 65, 0.5)), box = { x1: 2, y1: 64, z1: -6, x2: 14, y2: 69, z2: 6 }, f = facts(w.registry), bp = world.read((x, y, z) => w.at(x, y, z), box), { plan } = world.lights(bp, f, {});
    const n = w.log.placed, r = await runBuild(w, { bp: plan, origin: { x: box.x1, y: box.y1, z: box.z1 }, bots: [bot], ms: 60000, clear: false, settings: { noHelpers: true } });
    right({ ...r, log: w.log }); assert.equal(w.log.placed - n, plan.count()); assert.ok(plan.count() > 0);
  } finally { w.close(); }
});
// A server where a plain /home only works with one home, like EssentialsX.
function homeServer(w, homes) {
  let asked = null; const said = [], here = n => w.players.get(n).pos.clone();
  w.onChat((name, m) => {
    said.push(`${name} ${m}`); const at = q => setTimeout(() => w.players.has(name) && w.teleport(name, q), 200), mine = homes[name] ||= {};
    if (m === "/home") { const l = Object.values(mine); if (l.length === 1) at(l[0]); } else if (m.startsWith("/home ")) { if (mine[m.slice(6)]) at(mine[m.slice(6)]); } else if (m.startsWith("/sethome")) mine[m.slice(9) || "home"] = here(name);
    else if (m === "/warp build") at(homes.warp); else if (m.startsWith("/tpa ")) asked = { from: name, to: m.slice(5) }; else if (m.startsWith("/tpaccept") && asked?.to === name) { const a = asked; asked = null; setTimeout(() => w.players.has(name) && w.players.has(a.from) && w.teleport(a.from, here(name)), 200); }
  });
  return said;
}
const HOME = new Vec3(-60.5, 65, -60.5), SITE = new Vec3(-1.5, 65, 0.5), FAR = { home: true, chest: { x: -58, y: 65, z: -58 } };
const room = reg => { const bp = build({ site: "ground", rooms: [{ type: "bedroom" }], proof: "both" }, reg), e = bp.entrance; return { bp, origin: { x: 1 - e.x, y: 65 - (e.y - 1), z: -e.z } }; };
test("far from storage: /tpa brings bots in, one always stays, and nobody saves a second home", { timeout: 200000 }, async () => {
  const w = await createWorld({ ground: 64, size: 6, build() {} }), homes = { bot0: { home: HOME }, bot1: { home: HOME }, bot2: { home: HOME } }, said = homeServer(w, homes);
  try {
    const bots = [await w.join("bot0", SITE), await w.join("bot1", HOME), await w.join("bot2", HOME.offset(1, 0, 0))]; let empty = 0, seen = 0;
    const watch = setInterval(() => { seen++; if (!bots.some(b => b.entity && b.entity.position.distanceTo(SITE) < 45)) empty++; }, 100);
    const r = await runBuild(w, { ...room(w.registry), bots, ms: 170000, ...FAR, settings: { walkMax: 40 } }); clearInterval(watch);
    right({ ...r, log: w.log }); assert.ok(seen > 50); assert.equal(empty, 0, "nobody was at the build"); assert.ok(said.some(m => m === "bot0 /home"), "the first bot never got its turn to fetch");
    assert.deepEqual(said.filter(m => /sethome|delhome/.test(m)), []); assert.deepEqual(Object.values(homes).map(h => Object.keys(h)), [["home"], ["home"], ["home"]]);
  } finally { w.close(); }
});
test("a bot alone, far from storage: it stays put without a way back, and works with a command", { timeout: 200000 }, async () => {
  const w = await createWorld({ ground: 64, size: 6, build() {} }), said = homeServer(w, { bot0: { home: HOME }, warp: SITE });
  try {
    const bots = [await w.join("bot0", SITE)], stuck = await runBuild(w, { ...room(w.registry), bots, ms: 8000, ...FAR, settings: { walkMax: 40, hikeMax: 0 } });
    assert.match(stuck.views[0].detail, /can't get back here/); assert.deepEqual(said, []);
    right({ ...await runBuild(w, { ...room(w.registry), bots, ms: 170000, ...FAR, settings: { walkMax: 40, returnCommand: "/warp build" } }), log: w.log }); assert.ok(said.includes("bot0 /warp build"));
  } finally { w.close(); }
});
// Bots with nothing else to do looked through everything around them again and again, and opened walls that didn't help.
test("work that nobody can get to: the bots don't keep looking for a way", { timeout: 90000 }, async () => {
  const w = await createWorld({ ground: null, size: 4, build: ({ set }) => { for (let x = 0; x <= 30; x++) for (let z = 0; z <= 30; z++) { set(x, 64, z, "cobblestone"); if (x > 7 && x < 25 && z > 7 && z < 25) for (let y = 65; y < 70; y++) if (x === 8 || x === 24 || z === 8 || z === 24 || y === 69) set(x, y, z, "bedrock"); } } });
  const place = require("../src/place"), stand = place.stand, bots = []; let looked = 0; place.stand = (...a) => { looked++; return stand(...a); };
  try {
    for (let k = 0; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(3.5 + k, 65, 3.5)));
    const bp = new Blueprint(26, 5, 26); bp.set(14, 1, 14, "chest", { facing: "north", type: "single" }).set(0, 1, 0, "oak_planks").set(25, 1, 25, "oak_planks");
    const r = await runBuild(w, { bp, origin: { x: 2, y: 64, z: 2 }, bots, clear: false, ms: 40000 }); assert.equal(r.wrong.length, 1, "everything else gets built"); assert.ok(looked < 1500000, `looked at ${looked} places`);
  } finally { place.stand = stand; w.close(); }
});

// The base stands and is in use; its bots open the end of the tunnel and leave the rest alone.
for (const [site, ms] of [["end", 200000], ["sky", 200000]]) test(`a compact storage room added to a base that stands (${site})`, { timeout: ms + 40000 }, async () => {
  const planner = require("../src/planner"), store = require("../src/store"), reg = require("prismarine-registry")("26.1"), conf = planner.validate({ site, rooms: [{ type: "bedroom" }] }, planner.DEFAULTS, reg), old = store.unpack(store.pack(build(conf, reg)));
  const bp = store.unpack(store.pack(planner.addRoom(old, { type: "storage", options: { length: 2, aisles: 2, tiers: 2 } }, conf, reg).bp)), at = p => ({ x: 5 - p.entrance.x, y: 64 - (p.entrance.y - 1), z: -p.entrance.z }), a = at(old), stood = new Map();
  const w = await createWorld({ ground: null, size: 5, build: ({ set }) => { for (let x = 0; x <= 3; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); for (const [i, b] of old.blocks()) if (b.name !== "air") { const p = old.xyz(i); set(p.x + a.x, p.y + a.y, p.z + a.z, b.name, b.props); stood.set([p.x + a.x, p.y + a.y, p.z + a.z].join(), b.name); } } });
  try {
    const o = at(bp), bots = []; for (let k = 0; k < 3; k++) bots.push(await w.join(`bot${k}`, new Vec3(2.5, 65, k - 0.5)));
    const r = await runBuild(w, { bp, origin: o, bots, ms, opened: bp.openings }); right({ ...r, log: w.log });
    const open = new Set(bp.openings.map(([x, y, z]) => [x + o.x, y + o.y, z + o.z].join())), dug = w.log.dug.filter(k => stood.has(k) && !open.has(k)); assert.ok(dug.length <= 6 && dug.every(k => /^(cobbled_deepslate|glass)$/.test(stood.get(k))), `dug up: ${dug.map(k => `${k} ${stood.get(k)}`).slice(0, 8)}`);   // coming from outside they may go through the wall beside the shut door, and close it again
  } finally { w.close(); }
});
