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
    const plan = bp || build({ site, rooms: rooms.map(type => ({ type })), proof: "both" }, w.registry), e = plan.entrance, y = site === "ground" ? 65 : 64;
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
test("the breeding room in the End, five bots", { timeout: 200000 }, async () => right(await run({ rooms: ["breeder"], site: "end", bots: 5 })));
test("a schematic without a plan of its own", { timeout: 200000 }, async () => right(await run({ bp: small() })));
test("nothing goes up without materials, and it says what is missing", { timeout: 60000 }, async () => {
  const r = await run({ bp: small(), ms: 12000, stockOf: n => /planks/.test(n) ? 0 : 1000 });
  assert.ok(!r.project.finished()); assert.ok(r.views.some(v => /plank/.test(JSON.stringify(v))), JSON.stringify(r.views));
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
