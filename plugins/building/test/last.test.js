const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { createWorld } = require("./support/world"), { runBuild } = require("./support/build"), { build } = require("../src/planner"), place = require("../src/place");
const reg = require("prismarine-registry")("26.1");
// A base over nothing that stands but for what missing() leaves out, with helper blocks here and there.
async function almost(temps, bots, missing = () => false, ms = 70000) {
  const bp = build({ site: "end", rooms: [{ type: "bedroom" }, { type: "bedroom" }], proof: "both" }, reg), e = bp.entrance, o = { x: 5 - e.x, y: 65 - e.y, z: -e.z };
  const w = await createWorld({ ground: null, size: 5, build: ({ set }) => { for (let x = 0; x <= 4; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); if (b.name !== "air" && !missing(b)) set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } for (const t of temps(bp, o)) set(...t, "dirt"); } });
  try { const l = []; for (const [k, v] of bots(bp, o).entries()) l.push(await w.join(`bot${k}`, new Vec3(...v))); const r = await runBuild(w, { bp, origin: o, bots: l, temps: temps(bp, o), ms }); return { r, w, l }; } finally { w.close(); }
}
test("the way in is shut before the last helper blocks are gone, and bots get through it with its button", { timeout: 90000 }, async () => {
  let hung = null; const out = [[2, 65, 2], [2, 66, 2], [1, 65, -2]], { r, w } = await almost(() => out, () => [[8.5, 65, 0.5], [9.5, 65, 0.5]], b => b.name === "iron_door");
  assert.ok(r.project.finished(), "not finished"); assert.deepEqual(r.wrong, []); assert.ok(w.log.doors > 0, "nobody used the door"); for (const t of out) assert.ok(w.at(...t).air);
});
test("while core gets a bot out of a fall it starts nothing, and far away it waits for the way home", { timeout: 60000 }, async () => {
  const w = await createWorld({ ground: 64, size: 14 }), bp = build({ site: "ground", rooms: [{ type: "bedroom" }], proof: "both" }, reg), e = bp.entrance, bot = await w.join("bot0", new Vec3(0.5, 65, 0.5));
  const t0 = Date.now(), seen = {}, on = (ms, name, what = () => {}) => setTimeout(() => { what(); seen[name] = w.log.placed; }, ms), far = new Vec3(90.5, 65, 90.5); let moved = 0;
  const all = [on(3000, "a", () => { bot.torikSaving = true; }), on(4000, "still"), on(5500, "b", () => { w.teleport("bot0", far); bot.torikSaving = false; }), on(6000, "c", () => { moved = bot.entity.position.distanceTo(far); }), on(9000, "d", () => { moved = Math.max(moved, bot.entity.position.distanceTo(far)); w.teleport("bot0", new Vec3(0.5, 65, 0.5)); })];
  try { await runBuild(w, { bp, origin: { x: 5 - e.x, y: 65 - e.y, z: -e.z }, bots: [bot], ms: 14000 }); } finally { all.forEach(clearTimeout); w.close(); }
  assert.ok(seen.still > 3, JSON.stringify(seen)); assert.equal(seen.d, seen.still); assert.ok(moved < 1, `it walked ${moved}`); assert.ok(w.log.placed > seen.d + 3, "went on");
});
test("a rail put out to climb on goes again too, though one can walk through it", { timeout: 60000 }, async () => {
  const out = [[2, 65, 2]], bp = build({ site: "end", rooms: [{ type: "bedroom" }, { type: "bedroom" }], proof: "both" }, reg), e = bp.entrance, o = { x: 5 - e.x, y: 65 - e.y, z: -e.z };
  const w = await createWorld({ ground: null, size: 5, build: ({ set }) => { for (let x = 0; x <= 4; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); if (b.name !== "air") set(p.x + o.x, p.y + o.y, p.z + o.z, b.name, b.props); } set(2, 65, 2, "rail"); } });
  try { const r = await runBuild(w, { bp, origin: o, bots: [await w.join("bot0", new Vec3(2.5, 65, -0.5))], temps: out, ms: 25000 }); assert.ok(r.project.finished(), "not finished"); assert.ok(w.at(2, 65, 2).air); } finally { w.close(); }
});
test("a bot outside goes in by the door before it walks to a chest", { timeout: 60000 }, async () => {
  const bp = build({ site: "end", rooms: [{ type: "bedroom" }, { type: "bedroom" }], proof: "both" }, reg), e = bp.entrance, o = { x: 5 - e.x, y: 65 - e.y, z: -e.z }, b = bp.areas[1].box, spots = []; let left = 1;
  const w = await createWorld({ ground: null, size: 5, build: ({ set }) => { for (let x = 0; x <= 4; x++) for (let z = -3; z <= 3; z++) set(x, 64, z, "cobblestone"); for (const [i, c] of bp.blocks()) { const p = bp.xyz(i); if (c.name !== "air" && !(c.name === "ender_chest" && bp.group[i] === 2 && left-- > 0)) set(p.x + o.x, p.y + o.y, p.z + o.z, c.name, c.props); } } });
  try {
    const bot = await w.join("bot0", new Vec3(2.5, 65, 0.5)); let spot = null; for (let x = b.x1 + 1; x < b.x2 && !spot; x++) for (let z = b.z1 + 1; z < b.z2 && !spot; z++) for (const y of [b.y1 + 1, b.y1 + 2]) { const c = [x + o.x, y + o.y, z + o.z]; if (place.stand((...q) => w.at(...q), ...c)) { spot = c; break; } }
    assert.ok(spot); assert.equal(left, 0);
    const r = await runBuild(w, { bp, origin: o, bots: [bot], ms: 30000, toChest: async (x, q) => { await q.walk(new w.goals.GoalNear(...spot, 0), "a chest"); spots.push(x.entity.position.distanceTo(new Vec3(spot[0] + 0.5, spot[1], spot[2] + 0.5))); } });
    assert.ok(r.project.finished(), "not finished"); assert.ok(spots.length && spots.every(d => d < 1.5), spots.join(" ")); assert.ok(w.log.doors > 0, "not by the door"); assert.deepEqual(r.wrong, []);
  } finally { w.close(); }
});
