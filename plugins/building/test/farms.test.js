// The farm rooms: rails that join up the way they are planned, room for the fruit, and only the farms somebody has a use for.
const test = require("node:test"), assert = require("node:assert");
const { createWorld } = require("./support/world"), planner = require("../src/planner"), { ROOMS, lean } = require("../src/rooms"), wants = require("../src/wants"), store = require("../src/store");
const { crooked, sightOn } = require("../src/carts"), place = require("../src/place"), { facts, DIRS } = require("../src/blocks"), { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint");
const registry = require("prismarine-registry")("26.1"), f = facts(registry), plan = (type, options = {}, site = "sky", turn = 0) => planner.build({ site, rooms: [{ type, options }], proof: "both" }, registry).rotated(turn);
const count = (bp, re, inside = () => true) => { let n = 0; for (const [i, c] of bp.blocks()) if (re.test(c.name) && inside(c, i)) n++; return n; };

test("rails laid in the order of the plan join up as planned, in all four turns", async () => {
  for (const turn of [0, 1, 2, 3]) {
    const bp = plan("pumpkin", { plots: 2 }, "sky", turn), w = await createWorld({ ground: null, size: 5 });
    try {
      const at = (x, y, z) => w.at(x - 20, y + 64, z - 20), wantAt = (x, y, z) => bp.get(x, y, z); assert.equal(bp.carts.length, 2);
      for (const [i, c] of bp.blocks()) if (!/rail$/.test(c.name) && f.of(c.name, c.props)?.boxes.length) { const p = bp.xyz(i); w.set(p.x - 20, p.y + 64, p.z - 20, c.name, c.props); }
      for (const cart of bp.carts) {
        cart.rails.forEach(([x, y, z], k) => { const first = bp.after.get(bp.at(x, y, z)); if (k) assert.ok(first.includes(bp.at(...cart.rails[k - 1])), "each rail waits for the one before"); w.lay(x - 20, y + 64, z - 20, wantAt(x, y, z).name); });
        assert.deepEqual(crooked(cart, { wantAt }, at), []); assert.equal(cart.rails.length, 84);
        // A cart is 0.7 high. Coming down the slope it hangs over the next rail before it is level, so that one needs open space above it too.
        for (const [x, y, z] of cart.rails.slice(0, 3)) assert.equal(bp.get(x, y + 1, z)?.name, "air", "room for the cart on the slope and the rail behind it");
      }
    } finally { w.close(); }
  }
});
test("the rail a cart is put on can be clicked from where a bot can stand", () => {
  for (const site of ["sky", "underground", "end"]) for (const plots of [1, 3]) {
    const bp = plan("melon", { plots }, site), at = (x, y, z) => { const g = bp.get(x, y, z); return g ? f.of(g.name, g.props) : f.of("air"); };
    for (const c of bp.carts) {
      let ok = 0; for (let x = c.x - 5; x <= c.x + 5; x++) for (let z = c.z + 2; z <= c.z + 5; z++) for (const y of [c.y - 1, c.y]) { const s = bp.inside(x, y, z) && place.stand(at, x, y, z); if (s && sightOn(at, s, [c.x, c.y, c.z])) ok++; }
      assert.ok(ok, `${site}, ${plots} plots`);
    }
  }
});
test("every stem has a free place beside it, every fruit falls to a piston, and few observers do for all of it", () => {
  for (const kind of ["pumpkin", "melon"]) {
    const bp = plan(kind, {}, "end"), near = (p, re) => ["north", "south", "east", "west"].filter(k => re.test(bp.get(p.x + DIRS[k][0], p.y, p.z + DIRS[k][2])?.name)); let stems = 0, spots = 0;
    for (const [i, c] of bp.blocks()) if (c.name === `${kind}_stem`) { const p = bp.xyz(i); stems++; assert.equal(bp.get(p.x, p.y - 1, p.z).name, "farmland"); assert.ok(near(p, /^air$/).length >= 2, "room for the fruit"); }
    for (const [i, c] of bp.blocks()) if (c.name === "piston") { const p = bp.xyz(i); spots++; assert.equal(bp.get(p.x, p.y - 1, p.z).name, "air"); assert.equal(bp.get(p.x, p.y - 2, p.z).name, "dirt"); assert.ok(near({ ...p, y: p.y + 1 }, /redstone_wire/).length, "something fires it"); }
    assert.equal(stems, 36); assert.equal(count(bp, /^observer$/), 28); assert.equal(spots, 40); assert.equal(bp.materials(registry).hopper_minecart, 1); assert.equal(count(bp, /^(pumpkin|melon)$/), 0, "it is grown, not placed");
  }
  assert.equal(count(plan("cactus", { across: 2, deep: 2 }), /^observer$/), 0); assert.equal(count(plan("sugarcane"), /^observer$/), 4);
});
test("cactus has nothing beside it but the fence above, and each pool runs to its own hopper", () => {
  const bp = plan("cactus", { across: 2, deep: 2 }); let n = 0;
  for (const [i, c] of bp.blocks()) if (c.name === "cactus") {
    const p = bp.xyz(i), side = y => ["north", "south", "east", "west"].map(k => bp.get(p.x + DIRS[k][0], y, p.z + DIRS[k][2])?.name); n++;
    assert.ok(side(p.y).every(x => /^(air|water)$/.test(x)), "free sides"); assert.equal(side(p.y + 1).filter(x => /_fence$/.test(x)).length, 1, "one fence beside the next piece");
  }
  assert.equal(n, 64); assert.equal(count(bp, /^water$/, c => c.props.level === "0"), 16);
});
test("the plan with its order and carts survives being saved", () => {
  const bp = plan("pumpkin", {}, "end", 1), got = store.unpack(store.pack(bp)); assert.deepEqual([...got.after], [...bp.after]); assert.deepEqual(got.carts, bp.carts);
});
test("a farm comes with every room only when a bot trades what it grows", () => {
  const settings = {}, get = k => settings[k] ?? null, types = only => planner.everything("end", wants.unwanted(get, only)).map(r => r.type);
  assert.ok(!types().some(t => /pumpkin|melon|cactus/.test(t))); assert.ok(types().includes("sugarcane"));
  settings.trading_config = { inputItem: "pumpkin", trades: [{ id: "t1", inputItem: "melon" }] }; assert.ok(!types().includes("pumpkin"), "set up, but no bot has the job");
  settings.trading_bots = { 4: { trades: ["t1"] } }; assert.deepEqual(types().filter(t => /pumpkin|melon/.test(t)), ["melon"]);
  settings.trading_bots[5] = { trades: null }; assert.ok(types().includes("pumpkin") && types().includes("melon")); assert.ok(!types([9]).includes("pumpkin"), "somebody else's trade is no use to a crew on its own");
});
test("older sugar cane plans ask for fewer observers, and one that stands may stay", () => {
  const bp = new Blueprint(4, 3, 8); for (let z = 0; z < 8; z++) bp.set(1, 1, z, "observer", { facing: "east", powered: "false" }); bp.areas = [{ name: "Sugar cane farm", kind: "sugarcane", box: { x1: 0, y1: 0, z1: 0, x2: 3, y2: 2, z2: 7 } }];
  assert.equal(lean(bp, "stone_bricks"), 6); assert.equal(lean(bp, "stone_bricks"), 0); assert.equal(count(bp, /^observer$/), 2);
  const p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 64, z: 0 }, registry }), at = () => f.of("observer", { facing: "east", powered: "false" }); assert.equal(p.look(bp.at(1, 1, 0), at(), at), 1);
  assert.equal(p.look(bp.at(1, 1, 1), f.of("air"), () => f.of("air")), 2);
});

// Once the soil is nearly closed, a bot under it can only get out through the last two cells, and there a helper block of somebody else was in the way.
test("a bot under the last soil isn't shut in: the block before the way in comes last, and it may clear its way out", { timeout: 90000 }, async () => {
  const { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), bp = plan("pumpkin", {}, "end", 1), o = { x: 3, y: 63, z: 4 }, near = [16, 3, 8], last = [16, 3, 9], step = [15, 3, 9], to = p => [p[0] + o.x, p[1] + o.y, p[2] + o.z];
  assert.equal(bp.get(step[0], step[1] - 1, step[2]).name, "cobbled_deepslate", "the step in the way in"); assert.ok(bp.after.get(bp.at(...last)).includes(bp.at(...near)));
  const pr = createProject({ id: 1, name: "Test", bp, origin: o, clear: true, temps: [], registry });
  const w = await createWorld({ ground: null, size: 6, build: ({ raw, set }) => { for (const [i, c] of bp.blocks()) { const p = Object.values(bp.xyz(i)); if ([near, last].some(q => q.join() === p.join()) || pr.phase(i) > 1 && c.name !== "farmland") continue; if (c.name === "farmland") set(...to(p), "dirt"); else raw(...to(p), c.name, c.props); } set(...to(step), "cobblestone"); } });
  try {
    const bots = []; for (const [k, p] of [[16.5, 2, 8.55], [12.5, 1.5, 9.5], [20.6, 4, 9.5]].entries()) bots.push(await w.join(`bot${k}`, new Vec3(...to(p))));
    const soil = p => /dirt|farmland/.test(w.at(...to(p)).name), order = [], look = setInterval(() => { for (const p of [near, last]) if (soil(p) && !order.includes(p)) order.push(p); }, 20);
    await runBuild(w, { bp, origin: o, temps: [to(step)], trails: new Map([[2, new Set([to(step).join()])]]), bots, ms: 80000, until: () => order.length === 2 }); clearInterval(look);
    assert.deepEqual(order, [near, last]);
  } finally { w.close(); }
});

test("the door is hung only once the minecart rides, else whoever carries it is left outside", async () => {
  const bp = plan("pumpkin", {}, "end"), o = { x: 0, y: 64, z: 0 }, w = await createWorld({ ground: null, size: 4, build: ({ raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (c.name !== "iron_door") raw(p.x, p.y + 64, p.z, c.name, c.props); } } });
  try {
    const p = createProject({ id: 1, name: "Test", bp, origin: o, clear: true, temps: [], registry }); await p.survey((x, y, z) => w.at(x, y, z)); assert.equal(p.cartsDue().length, 1); assert.deepEqual(p.frontier(), []); assert.equal(p.finished(), false);
    p.riding(p.cartsDue()[0]); assert.deepEqual([...new Set(p.frontier().map(i => p.want(i).name))], ["iron_door"]);
  } finally { w.close(); }
});

test("a bot in a niche of a wall that was opened digs itself out, and the wall is mended", { timeout: 90000 }, async () => {
  const { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), bp = plan("pumpkin", {}, "end", 1), o = { x: 3, y: 63, z: 4 }, niche = ["15,3,11", "15,4,11"]; for (const n of niche) assert.equal(bp.get(...n.split(",").map(Number)).name, "cobbled_deepslate");
  const w = await createWorld({ ground: null, size: 6, build: ({ raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (c.name !== "iron_door" && !niche.includes(Object.values(p).join())) raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } } });
  try {
    const bots = []; for (const [k, p] of [[13.34, 4.5, 7.55], [14.48, 4.5, 12.43], [15.5, 3, 11.64]].entries()) bots.push(await w.join(`bot${k}`, new Vec3(p[0] + o.x, p[1] + o.y, p[2] + o.z)));
    w.give("bot2", "hopper_minecart", 1); const r = await runBuild(w, { bp, origin: o, bots, ms: 80000 }); assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.deepEqual(r.wrong, []); assert.equal(w.carts.length, 1);
  } finally { w.close(); }
});

test("two bots that lean on the last helper block step back from it, or each would wait for the other for ever", { timeout: 60000 }, async () => {
  const { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), { Blueprint } = require("../src/blueprint"), bp = new Blueprint(4, 3, 3); for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) bp.set(x, 0, z, "cobblestone");
  const w = await createWorld({ ground: null, size: 4, build: ({ raw }) => { for (let x = 3; x < 6; x++) for (let z = 3; z < 6; z++) raw(x, 64, z, "cobblestone"); raw(6, 64, 4, "cobblestone"); } });
  try {
    const bots = []; for (const [k, z] of [4.5, 4.4].entries()) bots.push(await w.join(`bot${k}`, new Vec3(5.8, 65, z)));
    const r = await runBuild(w, { bp, origin: { x: 3, y: 64, z: 3 }, temps: [[6, 64, 4]], bots, ms: 20000 }); assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.equal(w.at(6, 64, 4).name, "air");
  } finally { w.close(); }
});

test("a bot held up by the edge of a slab that has to be made anew goes to the middle of its own block first", { timeout: 60000 }, async () => {
  const { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), { Blueprint } = require("../src/blueprint"), bp = new Blueprint(4, 3, 3), slab = type => ["cobblestone_slab", { type, waterlogged: "false" }]; for (let x = 0; x < 4; x++) for (let z = 0; z < 3; z++) bp.set(x, 0, z, ...slab("bottom"));
  const w = await createWorld({ ground: null, size: 4, build: ({ raw }) => { for (let x = 3; x < 7; x++) for (let z = 3; z < 6; z++) raw(x, 64, z, ...slab(x === 5 && z === 4 ? "double" : "bottom")); } });
  try {
    const r = await runBuild(w, { bp, origin: { x: 3, y: 64, z: 3 }, opened: [[2, 0, 1]], bots: [await w.join("bot0", new Vec3(4.71, 65, 4.5))], ms: 20000 }); assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.equal(w.at(5, 64, 4).props.type, "bottom");
  } finally { w.close(); }
});

test("a bot that can't get out of a farm that is nearly closed digs itself out, and the farm gets finished", { timeout: 160000 }, async () => {
  const { runBuild } = require("./support/build"), { Vec3 } = require("vec3"), bp = plan("sugarcane", {}, "end", 1), o = { x: 3, y: 63, z: 4 }, open = ["12,4,7", "12,5,7", "12,6,5", "12,7,4", "12,7,5", "12,7,6", "12,7,7", "12,7,8"]; for (const n of open) assert.equal(bp.get(...n.split(",").map(Number)).name, "glass");
  const w = await createWorld({ ground: null, size: 6, build: ({ raw }) => { for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (c.name !== "iron_door" && !open.includes(Object.values(p).join())) raw(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } } });
  try {
    const bots = []; for (const [k, p] of [[2.5, 2, 4.5], [14.4, 4, 7.5]].entries()) bots.push(await w.join(`bot${k}`, new Vec3(p[0] + o.x, p[1] + o.y, p[2] + o.z)));
    const r = await runBuild(w, { bp, origin: o, bots, ms: 140000 }); assert.ok(r.project.finished(), JSON.stringify(r.project.progress())); assert.deepEqual(r.wrong, []);
  } finally { w.close(); }
});

test("a big crop farm: strips side by side with a lamp wall between them, lit, watered and with nowhere for monsters", () => {
  const reg = require("prismarine-registry")("26.1"), make = (options, turn = 0) => planner.build({ site: "end", rooms: [{ type: "crops", options }], proof: "both" }, reg).rotated(turn);
  for (const turn of [0, 1, 2, 3]) {
    const bp = make({ plots: 4, strips: 2, crops: ["potatoes", "carrots"] }, turn), R = bp.report, m = bp.materials(reg);
    assert.deepEqual([R.unsafe.length, R.dim.length, R.thirsty.length], [0, 0, 0]); assert.deepEqual([m.get?.("potato") ?? m.potato, m.get?.("carrot") ?? m.carrot, m.get?.("water_bucket") ?? m.water_bucket], [320, 320, 8]);
  }
  const plain = make({ plots: 2 }), one = make({ plots: 2, strips: 1 }); assert.deepEqual([...plain.blocks()], [...one.blocks()], "a farm of one strip is what it always was");
});
